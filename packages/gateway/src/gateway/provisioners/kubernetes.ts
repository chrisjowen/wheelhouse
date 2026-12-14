import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import type { TargetProvisioner } from '../spi.js';

export interface KubernetesProvisionerConfig {
	apiServer: string;
	namespace: string;
	image: string;
	tokenEnv?: string;
	tokenFile?: string;
	caFile?: string;
	storageClass?: string;
	storageSize?: string;
	homeMountPath?: string;
	cpuRequest?: string;
	memoryRequest?: string;
	cpuLimit?: string;
	memoryLimit?: string;
}

export interface KubernetesTargetSpec {
	targetId: string;
	name: string;
	/** Opaque first-boot data consumed by the trusted Wheelhouse image; never log it. */
	bootstrapData: string;
}

export type KubernetesTargetState = 'starting' | 'running' | 'stopping' | 'stopped' | 'failed';

export interface KubernetesApiResponse {
	status: number;
	body: Record<string, unknown>;
}

export interface KubernetesApi {
	request(path: string, method: string, body?: unknown): Promise<KubernetesApiResponse>;
}

export interface KubernetesProvisionerOptions {
	api?: KubernetesApi;
	env?: NodeJS.ProcessEnv;
}

const MAX_BOOTSTRAP_BYTES = 128 * 1024;

/** Kubernetes StatefulSet adapter: scale to zero to stop while preserving its home PVC. */
export class KubernetesProvisioner implements TargetProvisioner<KubernetesTargetSpec, string, KubernetesTargetState> {
	readonly spiVersion = 1 as const;
	private readonly api: KubernetesApi;

	constructor(private readonly config: KubernetesProvisionerConfig, options: KubernetesProvisionerOptions = {}) {
		this.api = options.api ?? new KubernetesHttpApi(config, options.env ?? process.env);
		validateConfig(config);
	}

	async create(spec: KubernetesTargetSpec): Promise<string> {
		validateSpec(spec);
		const name = resourceName(spec.targetId);
		const labels = targetLabels(spec.targetId, name);
		const secretName = `${name}-bootstrap`;
		const secret = {
			apiVersion: 'v1',
			kind: 'Secret',
			metadata: { name: secretName, namespace: this.config.namespace, labels },
			type: 'Opaque',
			data: { 'provision.json': Buffer.from(spec.bootstrapData, 'utf8').toString('base64') }
		};
		let secretCreated = false;
		try {
			const secretResult = await this.api.request(`/api/v1/namespaces/${this.namespace()}/secrets`, 'POST', secret);
			if (secretResult.status === 409) {
				await this.assertOwned(`/api/v1/namespaces/${this.namespace()}/secrets/${secretName}`, spec.targetId);
			} else {
				assertSuccess(secretResult, 'create Kubernetes bootstrap Secret');
				secretCreated = true;
			}

			const statefulSet = this.statefulSet(name, labels, secretName);
			const result = await this.api.request(`/apis/apps/v1/namespaces/${this.namespace()}/statefulsets`, 'POST', statefulSet);
			if (result.status === 409) await this.assertOwned(this.statefulSetPath(name), spec.targetId);
			else assertSuccess(result, 'create Kubernetes target');
			return name;
		} catch (error) {
			// A transport failure may mean the StatefulSet was created but its response was lost.
			// Preserve bootstrap data in that ambiguous case; only clean up after a definite API error.
			if (secretCreated && (error instanceof KubernetesApiError || error instanceof KubernetesOwnershipError)) {
				await this.ignoreNotFound(`/api/v1/namespaces/${this.namespace()}/secrets/${secretName}`, 'DELETE').catch(() => {});
			}
			throw error;
		}
	}

	async start(target: string): Promise<void> {
		await this.scale(target, 1);
	}

	async stop(target: string): Promise<void> {
		await this.scale(target, 0);
	}

	async destroy(target: string): Promise<void> {
		this.assertTargetRef(target);
		const statefulSet = await this.getOwnedStatefulSet(target);
		const secretPath = `/api/v1/namespaces/${this.namespace()}/secrets/${target}-bootstrap`;
		const secretResult = await this.api.request(secretPath, 'GET');
		let targetId: string | undefined;
		if (statefulSet) targetId = resourceTargetId(statefulSet);
		if (secretResult.status !== 404) {
			assertSuccess(secretResult, 'read Kubernetes bootstrap Secret');
			const secretTargetId = resourceTargetId(secretResult.body);
			if (targetId && secretTargetId !== targetId) throw new Error('Kubernetes bootstrap Secret does not belong to this target');
			targetId = secretTargetId;
		}
		if (!statefulSet && !targetId) return;
		if (statefulSet) {
			await this.ignoreNotFound(this.statefulSetPath(target), 'DELETE', {
				apiVersion: 'apps/v1',
				kind: 'DeleteOptions',
				propagationPolicy: 'Foreground'
			});
		}
		const selector = encodeURIComponent(`app.kubernetes.io/instance=${target}`);
		const claims = await this.api.request(`/api/v1/namespaces/${this.namespace()}/persistentvolumeclaims?labelSelector=${selector}`, 'GET');
		assertSuccess(claims, 'list Kubernetes target storage');
		const items = Array.isArray(claims.body.items) ? claims.body.items as Array<{ metadata?: { name?: unknown; labels?: Record<string, unknown> } }> : [];
		for (const claim of items) {
			if (
				typeof claim.metadata?.name === 'string' &&
				claim.metadata.labels?.['app.kubernetes.io/managed-by'] === 'wheelhouse-gateway' &&
				claim.metadata.labels?.['app.kubernetes.io/instance'] === target &&
				claim.metadata.labels?.['wheelhouse.dev/target-id'] === targetId
			) {
				await this.ignoreNotFound(`/api/v1/namespaces/${this.namespace()}/persistentvolumeclaims/${encodeURIComponent(claim.metadata.name)}`, 'DELETE');
			}
		}
		if (targetId) await this.ignoreNotFound(secretPath, 'DELETE');
	}

	async state(target: string): Promise<KubernetesTargetState | undefined> {
		this.assertTargetRef(target);
		const result = await this.getOwnedStatefulSet(target);
		if (!result) return undefined;
		const status = result.status && typeof result.status === 'object' ? result.status as Record<string, unknown> : {};
		const spec = result.spec && typeof result.spec === 'object' ? result.spec as Record<string, unknown> : {};
		const desired = typeof spec.replicas === 'number' ? spec.replicas : 1;
		const current = typeof status.replicas === 'number' ? status.replicas : 0;
		const ready = typeof status.readyReplicas === 'number' ? status.readyReplicas : 0;
		const conditions = Array.isArray(status.conditions) ? status.conditions as Array<{ type?: unknown; status?: unknown }> : [];
		if (conditions.some((condition) => condition.type === 'Failed' && condition.status === 'True')) return 'failed';
		if (desired === 0) return current > 0 ? 'stopping' : 'stopped';
		return ready >= desired ? 'running' : 'starting';
	}

	private statefulSet(name: string, labels: Record<string, string>, secretName: string) {
		const resources = {
			requests: { cpu: this.config.cpuRequest ?? '500m', memory: this.config.memoryRequest ?? '1Gi' },
			limits: { cpu: this.config.cpuLimit ?? '2', memory: this.config.memoryLimit ?? '4Gi' }
		};
		const templateLabels = { ...labels, 'app.kubernetes.io/name': 'wheelhouse-worker' };
		const storageRequest = this.config.storageSize ?? '20Gi';
		return {
			apiVersion: 'apps/v1',
			kind: 'StatefulSet',
			metadata: { name, namespace: this.config.namespace, labels },
			spec: {
				serviceName: name,
				replicas: 1,
				selector: { matchLabels: { 'app.kubernetes.io/instance': labels['app.kubernetes.io/instance'] } },
				volumeClaimTemplates: [
					{
						metadata: { name: 'home', labels },
						spec: {
							accessModes: ['ReadWriteOnce'],
							...(this.config.storageClass ? { storageClassName: this.config.storageClass } : {}),
							resources: { requests: { storage: storageRequest } }
						}
					}
				],
				template: {
					metadata: { labels: templateLabels },
					spec: {
						automountServiceAccountToken: false,
						securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, fsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
						containers: [
							{
								name: 'wheelhouse',
								image: this.config.image,
								imagePullPolicy: 'IfNotPresent',
								resources,
								securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: false, capabilities: { drop: ['ALL'] } },
								env: [{ name: 'WHC_BOOTSTRAP_PATH', value: '/run/wheelhouse/bootstrap/provision.json' }],
								volumeMounts: [
									{ name: 'home', mountPath: this.config.homeMountPath ?? '/home/captain' },
									{ name: 'bootstrap', mountPath: '/run/wheelhouse/bootstrap', readOnly: true }
								]
							}
						],
						volumes: [{ name: 'bootstrap', secret: { secretName, defaultMode: 256 } }]
					}
				}
			}
		};
	}

	private async scale(target: string, replicas: 0 | 1): Promise<void> {
		this.assertTargetRef(target);
		if (!(await this.getOwnedStatefulSet(target))) throw new Error('Kubernetes target does not exist');
		const path = `/apis/apps/v1/namespaces/${this.namespace()}/statefulsets/${encodeURIComponent(target)}/scale`;
		const current = await this.api.request(path, 'GET');
		assertSuccess(current, 'read Kubernetes target scale');
		const metadata = current.body.metadata && typeof current.body.metadata === 'object' ? current.body.metadata as Record<string, unknown> : {};
		const result = await this.api.request(path, 'PUT', {
			apiVersion: 'autoscaling/v1',
			kind: 'Scale',
			metadata: { name: target, namespace: this.config.namespace, ...(typeof metadata.resourceVersion === 'string' ? { resourceVersion: metadata.resourceVersion } : {}) },
			spec: { replicas }
		});
		assertSuccess(result, replicas ? 'start Kubernetes target' : 'stop Kubernetes target');
	}

	private async assertOwned(path: string, expectedTargetId: string): Promise<void> {
		const result = await this.api.request(path, 'GET');
		assertSuccess(result, 'verify existing Kubernetes target');
		if (resourceTargetId(result.body) !== expectedTargetId) throw new Error('Kubernetes target name is already in use by another resource');
	}

	private async getOwnedStatefulSet(target: string): Promise<Record<string, unknown> | undefined> {
		const result = await this.api.request(this.statefulSetPath(target), 'GET');
		if (result.status === 404) return undefined;
		assertSuccess(result, 'read Kubernetes target');
		resourceTargetId(result.body);
		return result.body;
	}

	private async ignoreNotFound(path: string, method: string, body?: unknown): Promise<void> {
		const result = await this.api.request(path, method, body);
		if (result.status !== 404) assertSuccess(result, `${method === 'DELETE' ? 'delete' : 'read'} Kubernetes target resource`);
	}

	private namespace(): string {
		return encodeURIComponent(this.config.namespace);
	}

	private statefulSetPath(name: string): string {
		return `/apis/apps/v1/namespaces/${this.namespace()}/statefulsets/${encodeURIComponent(name)}`;
	}

	private assertTargetRef(target: string): void {
		if (!/^[a-z][a-z0-9-]{0,62}$/.test(target)) throw new Error('invalid Kubernetes target reference');
	}
}

class KubernetesHttpApi implements KubernetesApi {
	private readonly base: URL;
	private readonly env: NodeJS.ProcessEnv;

	constructor(private readonly config: KubernetesProvisionerConfig, env: NodeJS.ProcessEnv) {
		this.base = new URL(config.apiServer);
		this.env = env;
	}

	async request(path: string, method: string, body?: unknown): Promise<KubernetesApiResponse> {
		const token = this.env[this.config.tokenEnv ?? 'KUBERNETES_SERVICE_ACCOUNT_TOKEN'] ?? (this.config.tokenFile ? await readTokenFile(this.config.tokenFile) : undefined);
		if (!token) throw new Error('Kubernetes API token is unavailable; configure tokenEnv or tokenFile');
		let ca: string | undefined;
		if (this.config.caFile) {
			try {
				ca = await readFile(this.config.caFile, 'utf8');
			} catch {
				throw new Error('could not read Kubernetes CA certificate');
			}
		}
		const target = new URL(path, this.base);
		const transport = target.protocol === 'https:' ? https : http;
		return new Promise((resolve, reject) => {
			const request = transport.request(
				target,
				{
					method,
					headers: {
						authorization: `Bearer ${token}`,
						accept: 'application/json',
					...(body ? { 'content-type': 'application/json' } : {})
					},
					...(ca ? { ca } : {}),
					rejectUnauthorized: target.protocol === 'https:'
				},
				(response) => {
					const chunks: Buffer[] = [];
					response.on('data', (chunk: Buffer) => chunks.push(chunk));
					response.on('end', () => {
						let parsed: Record<string, unknown> = {};
						try {
							parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
						} catch {
							// Kubernetes may return an empty body for deletes.
						}
						resolve({ status: response.statusCode ?? 0, body: parsed });
					});
				}
			);
			request.setTimeout(30_000, () => request.destroy(new Error('Kubernetes API request timed out')));
			request.on('error', () => reject(new Error('Kubernetes API request failed')));
			if (body !== undefined) request.write(JSON.stringify(body));
			request.end();
		});
	}
}

async function readTokenFile(file: string): Promise<string | undefined> {
	try {
		return (await readFile(file, 'utf8')).trim() || undefined;
	} catch {
		throw new Error('could not read Kubernetes API token file');
	}
}

function assertSuccess(result: KubernetesApiResponse, operation: string): void {
	if (result.status < 200 || result.status >= 300) throw new KubernetesApiError(result.status, `${operation} failed (HTTP ${result.status})`);
}

class KubernetesApiError extends Error {
	constructor(readonly status: number, message: string) {
		super(message);
	}
}

class KubernetesOwnershipError extends Error {}

function validateConfig(config: KubernetesProvisionerConfig): void {
	const server = new URL(config.apiServer);
	if (server.protocol !== 'https:' && !(server.protocol === 'http:' && isLoopback(server.hostname))) {
		throw new Error('Kubernetes apiServer must use HTTPS (or loopback HTTP for development)');
	}
	if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(config.namespace)) throw new Error('Kubernetes namespace must be a DNS label');
	if (server.username || server.password || server.pathname !== '/' || server.search || server.hash) throw new Error('Kubernetes apiServer must be an origin without credentials or a path');
	if (!config.image || config.image.length > 255) throw new Error('Kubernetes image is required');
	if (config.homeMountPath && (!config.homeMountPath.startsWith('/') || config.homeMountPath.includes('..'))) throw new Error('homeMountPath must be an absolute path without traversal');
}

function validateSpec(spec: KubernetesTargetSpec): void {
	if (!spec || typeof spec.targetId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(spec.targetId)) throw new Error('targetId must be a lowercase DNS label');
	if (typeof spec.name !== 'string' || !spec.name.trim() || spec.name.length > 128) throw new Error('target name must be 1 to 128 characters');
	if (typeof spec.bootstrapData !== 'string' || !spec.bootstrapData) throw new Error('first-boot bootstrap data is required');
	if (Buffer.byteLength(spec.bootstrapData, 'utf8') > MAX_BOOTSTRAP_BYTES) throw new Error('first-boot bootstrap data exceeds 128 KiB');
}

function resourceName(targetId: string): string {
	return targetId.length <= 48 ? `wh-${targetId}` : `wh-${targetId.slice(0, 37)}-${crypto.createHash('sha256').update(targetId).digest('hex').slice(0, 8)}`;
}

function resourceTargetId(resource: Record<string, unknown>): string {
	const metadata = resource.metadata && typeof resource.metadata === 'object' ? resource.metadata as Record<string, unknown> : {};
	const labels = metadata.labels && typeof metadata.labels === 'object' ? metadata.labels as Record<string, unknown> : {};
	const targetId = labels['wheelhouse.dev/target-id'];
	if (labels['app.kubernetes.io/managed-by'] !== 'wheelhouse-gateway' || typeof targetId !== 'string' || !/^[a-z][a-z0-9-]{0,62}$/.test(targetId)) {
		throw new KubernetesOwnershipError('Kubernetes resource is not managed by this Gateway');
	}
	return targetId;
}

function targetLabels(targetId: string, name: string): Record<string, string> {
	return {
		'app.kubernetes.io/managed-by': 'wheelhouse-gateway',
		'app.kubernetes.io/instance': name,
		'wheelhouse.dev/target-id': targetId
	};
}

function isLoopback(host: string): boolean {
	return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}
