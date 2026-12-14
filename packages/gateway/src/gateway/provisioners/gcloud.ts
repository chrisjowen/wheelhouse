import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import type { TargetProvisioner } from '../spi.js';

export interface GCloudProvisionerConfig {
	project: string;
	zone: string;
	machineType: string;
	image: string;
	diskGb?: number;
	network?: string;
	subnetwork?: string;
	tags?: string[];
}

/** Inputs are deliberately provider-neutral apart from the selected target name. */
export interface GCloudTargetSpec {
	targetId: string;
	name: string;
	/** Opaque first-boot data consumed by the trusted Wheelhouse image; never log it. */
	bootstrapData: string;
}

export type GCloudInstanceState =
	| 'PROVISIONING'
	| 'STAGING'
	| 'RUNNING'
	| 'STOPPING'
	| 'SUSPENDING'
	| 'SUSPENDED'
	| 'RESUMING'
	| 'TERMINATED'
	| 'REPAIRING'
	| 'UNKNOWN';

export interface AccessTokenSource {
	getAccessToken(): Promise<string>;
}

export interface GCloudProvisionerOptions {
	fetch?: typeof fetch;
	tokens?: AccessTokenSource;
}

const MAX_BOOTSTRAP_BYTES = 128 * 1024;

interface ServiceAccountCredentials {
	client_email: string;
	private_key: string;
	token_uri?: string;
}

/** ADC support for service-account key files and the GCE metadata identity. */
export class GoogleAccessTokenSource implements AccessTokenSource {
	private cached?: { token: string; expiresAt: number };
	private pending?: Promise<string>;

	constructor(
		private env: NodeJS.ProcessEnv = process.env,
		private request: typeof fetch = fetch,
		private now: () => number = Date.now
	) {}

	getAccessToken(): Promise<string> {
		if (this.cached && this.cached.expiresAt > this.now() + 60_000) return Promise.resolve(this.cached.token);
		this.pending ??= this.fetchToken().finally(() => {
			this.pending = undefined;
		});
		return this.pending;
	}

	private async fetchToken(): Promise<string> {
		const credentialsPath = this.env.GOOGLE_APPLICATION_CREDENTIALS;
		if (credentialsPath) {
			let credentials: ServiceAccountCredentials;
			try {
				credentials = JSON.parse(await readFile(credentialsPath, 'utf8')) as ServiceAccountCredentials;
			} catch {
				throw new Error('could not read Google service-account credentials');
			}
			if (!credentials.client_email || !credentials.private_key) throw new Error('Google credentials file is not a service account');
			return this.exchangeServiceAccount(credentials);
		}

		try {
			const response = await this.request('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token', {
				headers: { 'Metadata-Flavor': 'Google' },
				signal: AbortSignal.timeout(5_000)
			});
			if (!response.ok) throw new Error();
			const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
			if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') throw new Error();
			this.cached = { token: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
			return body.access_token;
		} catch {
			throw new Error('Google credentials unavailable; set GOOGLE_APPLICATION_CREDENTIALS or run on a Google Cloud service account');
		}
	}

	private async exchangeServiceAccount(credentials: ServiceAccountCredentials): Promise<string> {
		const tokenUri = credentials.token_uri || 'https://oauth2.googleapis.com/token';
		const issuedAt = Math.floor(this.now() / 1000);
		const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
		const unsigned = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({
			iss: credentials.client_email,
			scope: 'https://www.googleapis.com/auth/compute',
			aud: tokenUri,
			iat: issuedAt,
			exp: issuedAt + 3600
		})}`;
		const signer = crypto.createSign('RSA-SHA256');
		signer.update(unsigned);
		const assertion = `${unsigned}.${signer.sign(credentials.private_key, 'base64url')}`;
		let response: Response;
		try {
			response = await this.request(tokenUri, {
				method: 'POST',
				headers: { 'content-type': 'application/x-www-form-urlencoded' },
				body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
				signal: AbortSignal.timeout(10_000)
			});
		} catch {
			throw new Error('Google service-account token exchange failed');
		}
		if (!response.ok) throw new Error(`Google service-account token exchange failed (HTTP ${response.status})`);
		const body = (await response.json()) as { access_token?: unknown; expires_in?: unknown };
		if (typeof body.access_token !== 'string' || typeof body.expires_in !== 'number') throw new Error('Google token response was invalid');
		this.cached = { token: body.access_token, expiresAt: this.now() + body.expires_in * 1000 };
		return body.access_token;
	}
}

/** Compute Engine adapter. No SDK or cloud account is required until an operation is called. */
export class GCloudProvisioner implements TargetProvisioner<GCloudTargetSpec, string, GCloudInstanceState> {
	readonly spiVersion = 1 as const;
	private readonly request: typeof fetch;
	private readonly tokens: AccessTokenSource;

	constructor(private readonly config: GCloudProvisionerConfig, options: GCloudProvisionerOptions = {}) {
		this.request = options.fetch ?? fetch;
		this.tokens = options.tokens ?? new GoogleAccessTokenSource();
	}

	async create(spec: GCloudTargetSpec, idempotencyKey?: string): Promise<string> {
		validateSpec(spec);
		const instanceName = resourceName(spec.targetId);
		const labels = {
			'wh-managed': 'true',
			'wh-target-id': labelValue(spec.targetId),
			'wh-target-name': labelValue(spec.name)
		};
		const networkInterface: Record<string, unknown> = { network: this.config.network ?? 'global/networks/default' };
		if (this.config.subnetwork) networkInterface.subnetwork = this.config.subnetwork;
		const body = {
			name: instanceName,
			machineType: `zones/${this.config.zone}/machineTypes/${this.config.machineType}`,
			disks: [
				{
					boot: true,
					autoDelete: true,
					initializeParams: {
						sourceImage: this.config.image,
						diskSizeGb: this.config.diskGb ?? 40,
						diskType: `zones/${this.config.zone}/diskTypes/pd-balanced`
					}
				}
			],
			networkInterfaces: [networkInterface],
			metadata: { items: [{ key: 'startup-script', value: startupScript(spec.bootstrapData) }] },
			labels,
			tags: { items: [...new Set(['wh-managed', ...(this.config.tags ?? [])])] },
			...(idempotencyKey ? { requestId: requestUuid(idempotencyKey) } : {})
		};
		// instances.insert returns an operation name, not the created instance name. The resource
		// name is deterministic so an idempotent retry returns the same lifecycle reference.
		await this.api(
			`/projects/${encodeURIComponent(this.config.project)}/zones/${encodeURIComponent(this.config.zone)}/instances`,
			'POST',
			body,
			'create Compute Engine target'
		);
		return instanceName;
	}

	async start(instance: string): Promise<void> {
		if (!(await this.ownedInstance(instance))) throw new Error('Compute Engine target does not exist');
		await this.api(this.instancePath(instance, '/start'), 'POST', {}, 'start Compute Engine target');
	}

	async stop(instance: string): Promise<void> {
		if (!(await this.ownedInstance(instance))) throw new Error('Compute Engine target does not exist');
		await this.api(this.instancePath(instance, '/stop'), 'POST', {}, 'stop Compute Engine target');
	}

	async destroy(instance: string): Promise<void> {
		if (!(await this.ownedInstance(instance))) return;
		await this.api(this.instancePath(instance), 'DELETE', undefined, 'delete Compute Engine target');
	}

	async state(instance: string): Promise<GCloudInstanceState | undefined> {
		const result = await this.ownedInstance(instance);
		if (!result) return undefined;
		return typeof result.status === 'string' ? result.status as GCloudInstanceState : 'UNKNOWN';
	}

	private async ownedInstance(instance: string): Promise<Record<string, unknown> | undefined> {
		let result: Record<string, unknown>;
		try {
			result = await this.api(this.instancePath(instance), 'GET', undefined, 'read Compute Engine target');
		} catch (error) {
			if (error instanceof ProviderHttpError && error.status === 404) return undefined;
			throw error;
		}
		const labels = result.labels && typeof result.labels === 'object' ? result.labels as Record<string, unknown> : {};
		if (labels['wh-managed'] !== 'true') throw new Error('Compute Engine target is not managed by this Gateway');
		return result;
	}

	private instancePath(instance: string, suffix = ''): string {
		if (!/^[a-z][a-z0-9-]{0,62}$/.test(instance)) throw new Error('invalid Compute Engine target reference');
		return `/projects/${encodeURIComponent(this.config.project)}/zones/${encodeURIComponent(this.config.zone)}/instances/${encodeURIComponent(instance)}${suffix}`;
	}

	private async api(path: string, method: string, body: unknown, operation: string): Promise<Record<string, unknown>> {
		const token = await this.tokens.getAccessToken();
		let response: Response;
		try {
			response = await this.request(`https://compute.googleapis.com/compute/v1${path}`, {
				method,
				headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
				...(body ? { body: JSON.stringify(body) } : {}),
				signal: AbortSignal.timeout(30_000)
			});
		} catch {
			throw new Error(`${operation} request failed`);
		}
		if (!response.ok) throw new ProviderHttpError(response.status, `${operation} failed (HTTP ${response.status})`);
		if (response.status === 204 || method === 'DELETE') return {};
		try {
			return (await response.json()) as Record<string, unknown>;
		} catch {
			return {};
		}
	}
}

class ProviderHttpError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

function validateSpec(spec: GCloudTargetSpec): void {
	if (!spec || typeof spec.targetId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(spec.targetId)) throw new Error('targetId must be a lowercase DNS label');
	if (typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 128) throw new Error('target name must be 1 to 128 characters');
	if (typeof spec.bootstrapData !== 'string' || !spec.bootstrapData) throw new Error('first-boot bootstrap data is required');
	if (Buffer.byteLength(spec.bootstrapData, 'utf8') > MAX_BOOTSTRAP_BYTES) throw new Error('first-boot bootstrap data exceeds 128 KiB');
}

function resourceName(targetId: string): string {
	return targetId.length <= 63 ? targetId : `${targetId.slice(0, 52)}-${crypto.createHash('sha256').update(targetId).digest('hex').slice(0, 10)}`;
}

function labelValue(value: string): string {
	const safe = value.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^[^a-z0-9]+|[^a-z0-9_-]+$/g, '').slice(0, 63);
	return safe || 'target';
}

function requestUuid(key: string): string {
	const bytes = crypto.createHash('sha256').update(key).digest().subarray(0, 16);
	bytes[6] = (bytes[6]! & 0x0f) | 0x50;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The image reads this one-use payload, pairs its device key, then removes the file. */
function startupScript(bootstrapData: string): string {
	const encoded = Buffer.from(bootstrapData, 'utf8').toString('base64');
	return [
		'#!/bin/bash',
		'set -eu',
		'install -d -m 0700 -o captain -g captain /var/lib/whc-hosted',
		`printf '%s' '${encoded}' | base64 -d > /var/lib/whc-hosted/provision.json`,
		'chown captain:captain /var/lib/whc-hosted/provision.json',
		'chmod 0600 /var/lib/whc-hosted/provision.json',
		'systemctl enable --now whc-connector.service',
		''
	].join('\n');
}
