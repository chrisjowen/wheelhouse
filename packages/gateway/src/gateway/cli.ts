#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { BRAND } from '../brand.js';
import type { Config, NativeMtlsConfig } from '../config.js';
import { domainList, sourceUrl, VERSION } from '../config.js';
import { GOOGLE_ISSUER, oidcIssuer } from '../oidc.js';
import { LocalProvisioner } from '../hosted/local.js';
import { GCloudProvisioner, type GCloudProvisionerConfig } from './provisioners/gcloud.js';
import { KubernetesProvisioner, type KubernetesProvisionerConfig } from './provisioners/kubernetes.js';
import type { CrewTargetConfig } from './crew-dispatcher.js';
import { createGatewayRuntime } from './runtime.js';
import { handleDeviceMtls } from './device-mtls.js';
import { MtlsAuthority } from './mtls.js';
import type { TargetProvisioner } from './spi.js';
import type { LocalAuthOptions } from './local-auth.js';
import type { OidcAuthOptions } from './oidc-auth.js';

export type TargetProvisionerConfig =
	| { kind: 'local' }
	| ({ kind: 'gcloud' } & GCloudProvisionerConfig)
	| ({ kind: 'kubernetes' } & KubernetesProvisionerConfig);

export interface CrewDispatcherConfig {
	tokenEnv?: string;
	targets: CrewTargetConfig[];
	leaseDurationMs?: number;
}

export interface GatewayConfigFile {
	version: 1;
	publicUrl: string;
	relayDomain?: string;
	listen?: { host?: string; port?: number };
	storage?: { kind?: 'pglite' | 'postgres'; directory?: string; databaseUrlEnv?: string };
	modules?: string[];
	targetProvisioner?: TargetProvisionerConfig;
	crewDispatcher?: CrewDispatcherConfig;
	trustProxy?: boolean;
	nativeMtls?: {
		enabled?: boolean;
		caDirectory?: string;
		listen?: { host?: string; port?: number };
		serverCertificate?: string;
		serverKey?: string;
	};
	auth?:
		| { provider: 'local'; username: string; passwordEnv?: string; allowRemote?: boolean }
		| {
				provider: 'oidc';
				issuer: string;
				clientId: string;
				clientSecretEnv?: string;
				name?: string;
				signupDomains?: string[];
				allowAnyAccount?: boolean;
		  }
		/** Google: OpenID Connect at accounts.google.com, with its client secret from the environment. */
		| { provider: 'google'; clientId: string; clientSecretEnv?: string; signupDomains?: string[]; allowAnyAccount?: boolean };
}

export interface GatewayRuntimeConfig {
	config: Config;
	host: string;
	port: number;
	modules: string[];
	configPath?: string;
	targetProvisioner?: TargetProvisionerConfig;
	crewDispatcher?: CrewDispatcherConfig;
	localAuth?: LocalAuthOptions;
	allowRemoteLocalAuth?: boolean;
	oidcAuth?: OidcAuthOptions;
}

const usage = `wheelhouse-gateway start --config <file>
wheelhouse-gateway start --init-ca [--ca-dir <directory>]
wheelhouse-gateway dev

Config files are JSON with version: 1, publicUrl, optional listen/storage/modules, optional targetProvisioner (local, gcloud or kubernetes), optional crewDispatcher, optional trustProxy, optional nativeMtls and optional auth: { provider: "local", username, passwordEnv, allowRemote }, { provider: "oidc", issuer, clientId, clientSecretEnv, name, signupDomains, allowAnyAccount } or { provider: "google", clientId, clientSecretEnv, signupDomains, allowAnyAccount }.
Provider credentials, local-owner passwords and OpenID Connect client secrets are loaded from the environment, credential files or platform identity; do not put secrets in the config file. Local sign-in is loopback-only unless allowRemote: true is explicitly set, and remote use requires HTTPS. Single sign-on needs signupDomains or allowAnyAccount: true to say who gets an account.
The dev command binds to 127.0.0.1, uses PGlite and enables the local target adapter.`;

function isLoopback(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function localAuthConfig(auth: GatewayConfigFile['auth'], env: NodeJS.ProcessEnv): (LocalAuthOptions & { allowRemote: boolean }) | undefined {
	if (auth === undefined) return undefined;
	if (!auth || typeof auth !== 'object' || Array.isArray(auth)) throw new Error('auth must be an object');
	if (auth.provider === 'oidc' || auth.provider === 'google') return undefined;
	if (auth.provider !== 'local') throw new Error('auth.provider must be "local", "oidc" or "google" for the headless Gateway');
	if (typeof auth.username !== 'string' || !auth.username.trim() || auth.username.trim().length > 80) {
		throw new Error('auth.username must be 1–80 characters');
	}
	if (auth.allowRemote !== undefined && typeof auth.allowRemote !== 'boolean') throw new Error('auth.allowRemote must be a boolean');
	const passwordEnv = auth.passwordEnv ?? 'WHC_LOCAL_PASSWORD';
	if (typeof passwordEnv !== 'string' || !ENV_NAME.test(passwordEnv)) throw new Error('auth.passwordEnv must be an environment variable name');
	const password = env[passwordEnv];
	if (!password) throw new Error(`environment variable ${passwordEnv} is required for local sign-in`);
	if (password.length < 12 || password.length > 1024) throw new Error(`${passwordEnv} must be 12–1024 characters`);
	return { username: auth.username.trim(), password, allowRemote: auth.allowRemote ?? false };
}

/**
 * Single sign-on (`auth.provider: "oidc"`), with its client secret, if any, from the environment;
 * `"google"` is the same at Google's issuer, whose web clients always have a secret (WHC_GOOGLE_CLIENT_SECRET).
 */
function oidcAuthConfig(auth: GatewayConfigFile['auth'], env: NodeJS.ProcessEnv): OidcAuthOptions | undefined {
	if (!auth || (auth.provider !== 'oidc' && auth.provider !== 'google')) return undefined;
	const google = auth.provider === 'google';
	if (google && 'issuer' in auth) throw new Error('auth.issuer is Google\'s own with provider "google": leave it out');
	if (!google && typeof auth.issuer !== 'string') throw new Error('auth.issuer is required for single sign-on');
	const issuer = google ? GOOGLE_ISSUER : oidcIssuer(auth.issuer, 'auth.issuer');
	if (typeof auth.clientId !== 'string' || !auth.clientId.trim() || auth.clientId.length > 255) throw new Error('auth.clientId must be 1–255 characters');
	const name = google ? 'Google' : auth.name;
	if (name !== undefined && (typeof name !== 'string' || !name.trim() || name.trim().length > 40)) throw new Error('auth.name must be 1–40 characters');
	const secretEnv = auth.clientSecretEnv ?? (google ? 'WHC_GOOGLE_CLIENT_SECRET' : 'WHC_OIDC_CLIENT_SECRET');
	if (typeof secretEnv !== 'string' || !ENV_NAME.test(secretEnv)) throw new Error('auth.clientSecretEnv must be an environment variable name');
	const clientSecret = env[secretEnv]?.trim();
	if ((google || auth.clientSecretEnv !== undefined) && !clientSecret) throw new Error(`environment variable ${secretEnv} is required for ${google ? 'Google sign-in' : 'single sign-on'}`);
	if (auth.signupDomains !== undefined && (!Array.isArray(auth.signupDomains) || auth.signupDomains.some((d) => typeof d !== 'string'))) {
		throw new Error('auth.signupDomains must be an array of domain names');
	}
	const signupDomains = domainList(auth.signupDomains ?? [], 'auth.signupDomains');
	if (auth.allowAnyAccount !== undefined && typeof auth.allowAnyAccount !== 'boolean') throw new Error('auth.allowAnyAccount must be a boolean');
	if (!signupDomains.length && !auth.allowAnyAccount) {
		throw new Error('single sign-on needs auth.signupDomains, or auth.allowAnyAccount: true when the provider itself limits who may sign in');
	}
	return {
		issuer,
		clientId: auth.clientId.trim(),
		...(clientSecret ? { clientSecret } : {}),
		...(name ? { name: name.trim() } : {}),
		...(google ? { issuerAliases: ['accounts.google.com'] } : {}),
		...(signupDomains.length ? { signupDomains } : {}),
		...(auth.allowAnyAccount ? { allowAnyAccount: true } : {})
	};
}

export function buildRuntimeConfig(file: GatewayConfigFile, baseDirectory: string, databaseUrl?: string, env: NodeJS.ProcessEnv = process.env): GatewayRuntimeConfig {
	if (file.version !== 1) throw new Error('config version must be 1');
	if (typeof file.publicUrl !== 'string') throw new Error('publicUrl is required');
	const publicUrl = new URL(file.publicUrl);
	if ((publicUrl.protocol !== 'https:' && publicUrl.protocol !== 'http:') || publicUrl.username || publicUrl.password || publicUrl.pathname !== '/' || publicUrl.search || publicUrl.hash) {
		throw new Error('publicUrl must be an HTTPS origin (or loopback HTTP origin)');
	}
	if (publicUrl.protocol === 'http:' && !isLoopback(publicUrl.hostname)) {
		throw new Error('plain HTTP is allowed only for loopback development');
	}
	const localAuth = localAuthConfig(file.auth, env);
	const oidcAuth = oidcAuthConfig(file.auth, env);
	if (localAuth?.allowRemote && publicUrl.protocol !== 'https:') throw new Error('remote local sign-in requires an HTTPS publicUrl');
	const port = file.listen?.port ?? (publicUrl.port ? Number(publicUrl.port) : 3000);
	if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('listen.port must be an integer from 0 to 65535');
	const host = file.listen?.host ?? (localAuth && !localAuth.allowRemote ? '127.0.0.1' : '0.0.0.0');
	if (typeof host !== 'string' || !host) throw new Error('listen.host must be a non-empty hostname');
	if (publicUrl.protocol === 'http:' && !isLoopback(host)) throw new Error('plain HTTP development must bind to a loopback address');
	if (localAuth) {
		const allowRemote = localAuth.allowRemote;
		if (!allowRemote && (!isLoopback(publicUrl.hostname) || !isLoopback(host))) {
			throw new Error('local sign-in is loopback-only; set auth.allowRemote true explicitly for an HTTPS deployment');
		}
	}
	const relayDomain = file.relayDomain ?? publicUrl.hostname;
	if (!/^(?=.{1,253}$)(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)(?:\.(?:[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?))*$/.test(relayDomain)) {
		throw new Error('relayDomain must be a hostname');
	}
	const storage = file.storage ?? {};
	let databaseConfig: Pick<Config, 'databaseUrl' | 'pgliteDir'>;
	if (storage.kind === 'postgres') {
		if (!databaseUrl) throw new Error(`environment variable ${storage.databaseUrlEnv ?? 'DATABASE_URL'} is required for postgres storage`);
		databaseConfig = { databaseUrl, pgliteDir: undefined };
	} else if (storage.kind === undefined || storage.kind === 'pglite') {
		databaseConfig = {
			databaseUrl: undefined,
			pgliteDir: path.resolve(baseDirectory, storage.directory ?? '.data/wheelhouse-gateway')
		};
	} else {
		throw new Error('storage.kind must be "pglite" or "postgres"');
	}
	const targetProvisioner = file.targetProvisioner === undefined ? undefined : validateTargetProvisioner(file.targetProvisioner);
	if (file.modules !== undefined && (!Array.isArray(file.modules) || file.modules.some((module) => typeof module !== 'string'))) {
		throw new Error('modules must be an array of module ids');
	}
	const modules = file.modules ?? ['remote-access'];
	const crewDispatcher = file.crewDispatcher === undefined ? undefined : validateCrewDispatcher(file.crewDispatcher);
	if (modules.includes('crew-dispatcher') && !crewDispatcher) throw new Error('modules includes crew-dispatcher but crewDispatcher config is missing');
	if (file.trustProxy !== undefined && typeof file.trustProxy !== 'boolean') throw new Error('trustProxy must be a boolean');
	let nativeMtls: NativeMtlsConfig | undefined;
	if (file.nativeMtls !== undefined) {
		const mtls = file.nativeMtls;
		if (!mtls || typeof mtls !== 'object' || typeof mtls.enabled !== 'boolean') throw new Error('nativeMtls.enabled must be a boolean');
		if (mtls.enabled) {
			const mtlsPort = mtls.listen?.port ?? 3443;
			const mtlsHost = mtls.listen?.host ?? '0.0.0.0';
			if (!Number.isInteger(mtlsPort) || mtlsPort < 1 || mtlsPort > 65535 || typeof mtlsHost !== 'string' || !mtlsHost) throw new Error('nativeMtls.listen must include a valid host and port');
			if (mtlsPort === port) throw new Error('nativeMtls.listen.port must differ from listen.port');
			if (!mtls.caDirectory || !mtls.serverCertificate || !mtls.serverKey) throw new Error('nativeMtls.enabled requires caDirectory, serverCertificate and serverKey');
			nativeMtls = {
				caDirectory: path.resolve(baseDirectory, mtls.caDirectory),
				host: mtlsHost,
				port: mtlsPort,
				serverCertificate: path.resolve(baseDirectory, mtls.serverCertificate),
				serverKey: path.resolve(baseDirectory, mtls.serverKey)
			};
		} else if (mtls.listen !== undefined || mtls.caDirectory !== undefined || mtls.serverCertificate !== undefined || mtls.serverKey !== undefined) {
			throw new Error('nativeMtls options must be omitted while nativeMtls.enabled is false');
		}
	}
	return {
		config: {
			deploymentMode: 'self-hosted',
			port,
			scheme: publicUrl.protocol === 'https:' ? 'https' : 'http',
			controlHost: publicUrl.hostname.toLowerCase(),
			portSuffix: publicUrl.port ? `:${publicUrl.port}` : '',
			relayDomain: relayDomain.toLowerCase(),
			rpId: publicUrl.hostname.toLowerCase(),
			rpName: BRAND.name,
			...databaseConfig,
			trustProxy: file.trustProxy ?? false,
			nativeMtls,
			sourceUrl: sourceUrl(env),
			provisioner: undefined,
			version: VERSION,
			hosted: undefined,
			hostedLimits: {},
			github: undefined,
			passwordSignin: false,
			signup: 'invite',
			passkeys: 'required',
			demo: false,
			comingSoon: new Set()
		},
		host,
		port,
		modules,
		targetProvisioner,
		crewDispatcher,
		localAuth: localAuth ? { username: localAuth.username, password: localAuth.password } : undefined,
		allowRemoteLocalAuth: localAuth?.allowRemote,
		oidcAuth
	};
}

function validateTargetProvisioner(value: TargetProvisionerConfig): TargetProvisionerConfig {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('targetProvisioner must be an object');
	if (value.kind === 'local') return { kind: 'local' };
	if (value.kind === 'gcloud') {
		for (const key of ['project', 'zone', 'machineType', 'image'] as const) requireString(value[key], `targetProvisioner.${key}`);
		if (value.diskGb !== undefined && (!Number.isInteger(value.diskGb) || value.diskGb < 10 || value.diskGb > 65_536)) throw new Error('targetProvisioner.diskGb must be an integer from 10 to 65536');
		for (const key of ['network', 'subnetwork'] as const) if (value[key] !== undefined) requireString(value[key], `targetProvisioner.${key}`);
		if (value.tags !== undefined && (!Array.isArray(value.tags) || value.tags.some((tag) => typeof tag !== 'string' || !tag))) throw new Error('targetProvisioner.tags must be an array of non-empty strings');
		return { ...value };
	}
	if (value.kind === 'kubernetes') {
		for (const key of ['apiServer', 'namespace', 'image'] as const) requireString(value[key], `targetProvisioner.${key}`);
		if (value.tokenEnv !== undefined && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(value.tokenEnv)) throw new Error('targetProvisioner.tokenEnv must be an environment variable name');
		for (const key of ['tokenFile', 'caFile', 'storageClass', 'storageSize', 'homeMountPath', 'cpuRequest', 'memoryRequest', 'cpuLimit', 'memoryLimit'] as const) {
			if (value[key] !== undefined) requireString(value[key], `targetProvisioner.${key}`);
		}
		return { ...value };
	}
	throw new Error('targetProvisioner.kind must be "local", "gcloud" or "kubernetes"');
}

function validateCrewDispatcher(value: CrewDispatcherConfig): CrewDispatcherConfig {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('crewDispatcher must be an object');
	const tokenEnv = value.tokenEnv ?? 'WHC_CREW_DISPATCHER_TOKEN';
	if (typeof tokenEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(tokenEnv)) throw new Error('crewDispatcher.tokenEnv must be an environment variable name');
	if (!Array.isArray(value.targets) || value.targets.length === 0) throw new Error('crewDispatcher.targets must be a non-empty array');
	if (value.leaseDurationMs !== undefined && (!Number.isInteger(value.leaseDurationMs) || value.leaseDurationMs < 60_000 || value.leaseDurationMs > 7 * 24 * 60 * 60 * 1000)) {
		throw new Error('crewDispatcher.leaseDurationMs must be between one minute and seven days');
	}
	return { ...value, tokenEnv };
}

function requireString(value: unknown, field: string): asserts value is string {
	if (typeof value !== 'string' || !value.trim()) throw new Error(`${field} is required`);
}

async function loadRuntimeConfig(configPath: string): Promise<GatewayRuntimeConfig> {
	const absolutePath = path.resolve(configPath);
	let parsed: unknown;
	try {
		parsed = JSON.parse(await readFile(absolutePath, 'utf8'));
	} catch {
		throw new Error(`could not read valid JSON from ${absolutePath}`);
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('config must be a JSON object');
	const file = parsed as GatewayConfigFile;
	const databaseUrl = file.storage?.kind === 'postgres' ? process.env[file.storage.databaseUrlEnv ?? 'DATABASE_URL'] : undefined;
	return { ...buildRuntimeConfig(file, path.dirname(absolutePath), databaseUrl, process.env), configPath: absolutePath };
}

function devRuntimeConfig(): GatewayRuntimeConfig {
	return buildRuntimeConfig(
		{
			version: 1,
			publicUrl: 'http://cloud.localhost:8787',
			relayDomain: 'cloud.localhost',
			listen: { host: '127.0.0.1', port: 8787 },
			storage: { kind: 'pglite', directory: '.data/wheelhouse-gateway' },
			modules: ['remote-access'],
			targetProvisioner: { kind: 'local' }
		},
		process.cwd()
	);
}

function createTargetProvisioner(config?: TargetProvisionerConfig): TargetProvisioner<any, any, any> | undefined {
	if (!config) return undefined;
	if (config.kind === 'local') return new LocalProvisioner();
	if (config.kind === 'gcloud') return new GCloudProvisioner(config);
	return new KubernetesProvisioner(config);
}

async function serve(runtimeConfig: GatewayRuntimeConfig): Promise<void> {
	const dispatcher = runtimeConfig.crewDispatcher;
	const apiToken = dispatcher ? process.env[dispatcher.tokenEnv ?? 'WHC_CREW_DISPATCHER_TOKEN'] : undefined;
	if (dispatcher && !apiToken) throw new Error(`environment variable ${dispatcher.tokenEnv} is required for the Crew Dispatcher`);
	const gateway = await createGatewayRuntime(runtimeConfig.config, {
		targetProvisioner: createTargetProvisioner(runtimeConfig.targetProvisioner),
		crewDispatcher: dispatcher && apiToken ? { apiToken, targets: dispatcher.targets, leaseDurationMs: dispatcher.leaseDurationMs } : undefined,
		enabledModules: runtimeConfig.modules,
		serverName: 'wheelhouse-gateway',
		handlers: {
			handleRequest: (req, res, ip, path) => handleDeviceMtls(gateway, req, res, path, ip)
		},
		localAuth: runtimeConfig.localAuth,
		allowRemoteLocalAuth: runtimeConfig.allowRemoteLocalAuth,
		oidcAuth: runtimeConfig.oidcAuth
	});
	let closing: Promise<void> | undefined;
	const close = () => {
		closing ??= gateway.close();
		return closing;
	};
	try {
		const actualPort = await gateway.listen(runtimeConfig.port, runtimeConfig.host);
		const address = `${runtimeConfig.host}:${actualPort}`;
		console.log(`wheelhouse-gateway listening on ${address}; public origin ${runtimeConfig.config.scheme}://${runtimeConfig.config.controlHost}${runtimeConfig.config.portSuffix}`);
		console.log(`enabled modules: ${gateway.modules.list().filter((module) => module.enabled).map((module) => `${module.id} (${module.state})`).join(', ') || 'none'}`);
		await new Promise<void>((resolve) => {
			const stop = () => {
				void close().finally(resolve);
			};
			process.once('SIGINT', stop);
			process.once('SIGTERM', stop);
		});
	} finally {
		await close();
	}
}

export async function runGatewayCli(argv = process.argv.slice(2)): Promise<number> {
	if (argv.includes('--help') || argv.includes('-h')) {
		console.log(usage);
		return 0;
	}
	const [command, ...args] = argv;
	if (command === 'dev' && args.length === 0) {
		await serve(devRuntimeConfig());
		return 0;
	}
	if (command === 'start' && args.includes('--init-ca')) {
		const allowed = new Set(['--init-ca', '--ca-dir']);
		if (args.some((arg) => arg.startsWith('--') && !allowed.has(arg)) || args.filter((arg) => arg === '--init-ca').length !== 1) {
			console.error('usage: wheelhouse-gateway start --init-ca [--ca-dir <directory>]');
			return 2;
		}
		const caIndex = args.indexOf('--ca-dir');
		const caDirectory = caIndex >= 0 ? args[caIndex + 1] : path.join(os.homedir(), '.config', 'wheelhouse-gateway', 'ca');
		if (!caDirectory || (caIndex >= 0 && args.length !== 3)) {
			console.error('usage: wheelhouse-gateway start --init-ca [--ca-dir <directory>]');
			return 2;
		}
		const initialized = await MtlsAuthority.initialize(caDirectory);
		console.log(`Gateway root CA fingerprint (SHA-256): ${initialized.fingerprint}`);
		console.log(`CA files created in ${path.resolve(caDirectory)}; keep root.key offline after bootstrap.`);
		return 0;
	}
	if (command === 'start') {
		const configIndex = args.indexOf('--config');
		const configPath = configIndex >= 0 ? args[configIndex + 1] : undefined;
		if (!configPath || args.length !== 2 || configIndex !== 0) {
			console.error('usage: wheelhouse-gateway start --config <file>');
			return 2;
		}
		const runtimeConfig = await loadRuntimeConfig(configPath);
		await serve(runtimeConfig);
		return 0;
	}
	console.error(usage);
	return 2;
}

export function startupErrorMessage(err: unknown): string {
	const message = err instanceof Error ? err.message : String(err);
	return `wheelhouse-gateway could not start: ${message.replace(/\/\/[^\s/@]+@/g, '//[redacted]@')}`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
	try {
		process.exitCode = await runGatewayCli();
	} catch (err) {
		console.error(startupErrorMessage(err));
		process.exitCode = 1;
	}
}
