import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import type net from 'node:net';
import { readFile, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import type { Duplex } from 'node:stream';
import { PairingApi, type ApiHooks } from '../api.js';
import { classifyHost, controlOrigin, type Config } from '../config.js';
import { openPglite, openPostgres, type Db } from '../db.js';
import { Hub } from '../relay/hub.js';
import { Relay } from '../relay/relay.js';
import { TlsRouter, type TlsRouterLimits } from '../relay/tls-router.js';
import { AcmeAuthority, OriginCertificates, type CertificateAuthority } from '../relay/origin-certs.js';
import { Store } from '../store.js';
import { MtlsAuthority, normalizeSerial, type MtlsCertificateRecord } from './mtls.js';
import { GatewayModuleRegistry, type GatewayModule } from './modules.js';
import { CrewDispatcherModule, type CrewDispatcherOptions } from './crew-dispatcher.js';
import { LocalAuthProvider, LocalOwnerAuthorizationPolicy, isLoopbackHost, localOwnerIsLoopback, type LocalAuthOptions } from './local-auth.js';
import { AccountPairingPolicy, OidcAuthProvider, oidcAccounts, type OidcAuthOptions } from './oidc-auth.js';
import { LocalPairingApproval } from './local-pairing.js';
import type { AuthProvider, AuthorizationPolicy, TargetProvisioner } from './spi.js';
import { AcmeClient } from './acme.js';
import { Route53Dns } from './dns.js';
import type { UsageMetrics } from '../usage-metrics.js';

export function clientIp(config: Config, req: http.IncomingMessage): string {
	if (config.trustProxy) {
		const xff = String(req.headers['x-forwarded-for'] ?? '')
			.split(',')
			.map((s) => s.trim())
			.filter(Boolean);
		if (xff.length) return xff[xff.length - 1]!;
	}
	return (req.socket.remoteAddress ?? '').replace(/^::ffff:/, '');
}

/** The ACME CA and Route 53 writer for machine origin certificates; makes the account key the first time. */
async function acmeAuthority(config: Config): Promise<CertificateAuthority> {
	const o = config.originCerts!;
	let pem: string;
	try {
		pem = await readFile(o.acmeAccountKeyFile, 'utf8');
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
		const generated = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }) as string;
		try {
			await writeFile(o.acmeAccountKeyFile, generated, { mode: 0o600, flag: 'wx' });
			pem = generated;
		} catch (writeErr) {
			if ((writeErr as NodeJS.ErrnoException).code !== 'EEXIST') throw writeErr;
			pem = await readFile(o.acmeAccountKeyFile, 'utf8');
		}
	}
	const acme = new AcmeClient({ directory: o.acmeDirectory, accountKey: crypto.createPrivateKey(pem), ...(o.acmeContact ? { contact: [o.acmeContact] } : {}) });
	return new AcmeAuthority(acme, new Route53Dns(o.route53ZoneId), `m.${config.controlHost}`);
}

export interface GatewayRuntimeHandlers {
	onDeviceStatus?(deviceId: string, online: boolean): void;
	allowSealedRelay?(userId: string): Promise<boolean>;
	onDeviceRevoked?(deviceId: string, userId: string): Promise<void>;
	handleRequest?(req: http.IncomingMessage, res: http.ServerResponse, ip: string, path: string): Promise<boolean>;
	handleUpgrade?(req: http.IncomingMessage, socket: Duplex, head: Buffer, ip: string, path: string): Promise<boolean>;
	/** A request to the capture host (docs/events.md), which serves nothing else. */
	handleHooks?(req: http.IncomingMessage, res: http.ServerResponse, ip: string, path: string): Promise<void>;
	sweep?(): void;
	sweepHosted?(meter: boolean): Promise<void>;
	onListen?(): void;
	close?(): Promise<void>;
	provisionHostedMachine?: ApiHooks['provision'];
	pairingRefused?: ApiHooks['pairingRefused'];
	pairedWithKey?: ApiHooks['pairedWithKey'];
}

export interface GatewayRuntimeOptions {
	db?: Db;
	heartbeatMs?: number;
	protocol?: number;
	/**
	 * Takes `sealed-origin` from protocol-v3 connectors (protocol.md §12): they then serve their own
	 * origins under `m.<GATEWAY host>`, and `listen` also starts the TLS listener that routes browsers'
	 * TLS to them over `tls` streams (§12.3), on `port` (any free one when unset) and `host` (the
	 * HTTP listener's when unset), each connection starting with a PROXY protocol header when
	 * `proxyProtocol`. Off unless set.
	 */
	sealedOrigin?: boolean | { port?: number; host?: string; limits?: Partial<TlsRouterLimits>; proxyProtocol?: boolean };
	targetProvisioner?: TargetProvisioner<any, any, any>;
	handlers?: GatewayRuntimeHandlers;
	modules?: readonly GatewayModule[];
	enabledModules?: readonly string[];
	crewDispatcher?: CrewDispatcherOptions;
	serverName?: string;
	/** Selects the built-in single-owner provider and its pairing pages. */
	localAuth?: LocalAuthOptions;
	/** Explicitly permits local-owner authentication on a non-loopback public origin. */
	allowRemoteLocalAuth?: boolean;
	/** Selects single sign-on with an OpenID Connect provider and the same pairing pages; not with localAuth. */
	oidcAuth?: OidcAuthOptions;
	authorizationPolicy?: AuthorizationPolicy;
	/** Issues machine origin certificates (protocol.md §12.2) in place of `config.originCerts`' ACME CA; for tests. */
	certificateAuthority?: CertificateAuthority;
	/** Fleet usage aggregates; absent unless an OTLP metrics endpoint is configured. */
	usageMetrics?: UsageMetrics;
}

export interface GatewayRuntime {
	server: http.Server;
	store: Store;
	hub: Hub;
	relay: Relay;
	api: PairingApi;
	modules: GatewayModuleRegistry;
	mtlsAuthority?: MtlsAuthority;
	/** Browsers' TLS to machines' own origins (protocol.md §12.3), with `sealedOrigin`. */
	tlsRouter?: TlsRouter;
	/** Immediately terminates live native TLS sockets authenticated by this certificate serial. */
	revokeMtls(serial: string): void;
	authProvider?: AuthProvider;
	targetProvisioner?: TargetProvisioner<any, any, any>;
	listen(port?: number, host?: string): Promise<number>;
	close(): Promise<void>;
}

/**
 * Compose the protocol, connector hub, relay, storage and configured modules without product pages.
 * Product listeners can add routes through handlers while the Gateway retains transport ownership.
 */
export async function createGatewayRuntime(config: Config, opts: GatewayRuntimeOptions = {}): Promise<GatewayRuntime> {
	const mtlsAuthority = config.nativeMtls ? await MtlsAuthority.open(config.nativeMtls.caDirectory) : undefined;
	const nativeTlsOptions = config.nativeMtls && mtlsAuthority ? {
		key: await readFile(config.nativeMtls.serverKey),
		cert: await readFile(config.nativeMtls.serverCertificate),
		ca: await mtlsAuthority.rootCertificate()
	} : undefined;
	const db = opts.db ?? (config.databaseUrl ? await openPostgres(config.databaseUrl) : await openPglite(config.pgliteDir));
	const store = new Store(db, Date.now, opts.usageMetrics ? () => opts.usageMetrics!.signup() : undefined);
	const handlers = opts.handlers ?? {};
	if (opts.localAuth && !opts.allowRemoteLocalAuth && !localOwnerIsLoopback(config)) {
		throw new Error('local sign-in on a non-loopback public origin needs explicit allowRemote authorization');
	}
	if (opts.localAuth && opts.allowRemoteLocalAuth && config.scheme !== 'https') {
		throw new Error('remote local sign-in requires an HTTPS public origin');
	}
	if (opts.localAuth && opts.oidcAuth) throw new Error('choose one sign-in: local or single sign-on');
	if (opts.oidcAuth && config.scheme !== 'https' && !localOwnerIsLoopback(config)) throw new Error('single sign-on requires an HTTPS public origin');
	const localProvider = opts.localAuth ? new LocalAuthProvider(opts.localAuth) : undefined;
	const oidcProvider = opts.oidcAuth ? new OidcAuthProvider(opts.oidcAuth, `${controlOrigin(config)}/auth/oidc/callback`, oidcAccounts(store, opts.oidcAuth)) : undefined;
	const authProvider: AuthProvider | undefined = localProvider ?? oidcProvider;
	const localPairing = localProvider
		? new LocalPairingApproval(config, store, {
				provider: localProvider,
				authorizationPolicy: opts.authorizationPolicy ?? new LocalOwnerAuthorizationPolicy(localProvider.ownerId)
			})
		: oidcProvider
			? new LocalPairingApproval(config, store, { provider: oidcProvider, authorizationPolicy: opts.authorizationPolicy ?? new AccountPairingPolicy() })
			: undefined;
	await localPairing?.initialize();
	let relay: Relay;
	const hub = new Hub(
		store,
		{
			onOfflineTooLong: (deviceId) => void relay.endSessions({ deviceId }, 'machine_offline').catch(() => {}),
			// Only a session of that very machine: the gateway ends it, and Sign in again opens a new one.
			onSessionExpired: (deviceId, sessionId) => void relay.endSessions({ id: sessionId, deviceId }, 'machine_expired').catch(() => {}),
			onStatus: (deviceId, online) => handlers.onDeviceStatus?.(deviceId, online)
		},
		opts.heartbeatMs,
		`${opts.serverName ?? 'wheelhouse-cloud'}/${config.version}`
	);
	relay = new Relay(config, store, hub, undefined, handlers.allowSealedRelay, opts.usageMetrics);
	const certificateAuthority = opts.certificateAuthority ?? (config.originCerts ? await acmeAuthority(config) : undefined);
	if (certificateAuthority) {
		hub.origins = new OriginCertificates(store, certificateAuthority, config.controlHost, (userId) => handlers.allowSealedRelay?.(userId) ?? Promise.resolve(true));
	}
	const api = new PairingApi(config, store, {
		onRevoked: async (deviceId, userId) => {
			hub.revoke(deviceId);
			try {
				for (const serial of await mtlsAuthority?.revokeDevice(deviceId) ?? []) revokeMtls(serial);
			} finally {
				try {
					await relay.endSessions({ deviceId }, 'device_revoked');
				} finally {
					await handlers.onDeviceRevoked?.(deviceId, userId);
				}
			}
		},
		provision: handlers.provisionHostedMachine,
		pairingRefused: handlers.pairingRefused,
		pairedWithKey: handlers.pairedWithKey
	});
	if (opts.protocol) hub.protocol = api.protocol = opts.protocol;
	const sealedOrigin = opts.sealedOrigin === true ? {} : opts.sealedOrigin || undefined;
	let tlsRouter: TlsRouter | undefined;
	if (sealedOrigin) {
		hub.sealedOrigin = { domain: `m.${config.controlHost}` };
		tlsRouter = new TlsRouter(store, hub, { domain: hub.sealedOrigin.domain, entitled: handlers.allowSealedRelay, limits: sealedOrigin.limits, proxyProtocol: sealedOrigin.proxyProtocol });
	}

	const moduleOverrides = [...(opts.modules ?? [])];
	if (opts.crewDispatcher) moduleOverrides.push(new CrewDispatcherModule(db, opts.crewDispatcher));
	const modules = new GatewayModuleRegistry(moduleOverrides);
	modules.configure(opts.enabledModules ?? ['remote-access', 'second-mate-ssh-tunnel']);
	let started = false;
	const sweeper = setInterval(() => {
		void relay.sweep().catch(() => {});
		void api.sweep().catch(() => {});
		tlsRouter?.sweep();
		handlers.sweep?.();
	}, 60_000);
	sweeper.unref();
	let ticks = 0;
	const hostedSweeper = setInterval(() => {
		void handlers.sweepHosted?.(++ticks % 30 === 0).catch(() => {});
	}, 2000);
	hostedSweeper.unref();

	const nativeTlsSockets = new WeakSet<TLSSocket>();
	const activeMtlsSockets = new Map<string, Set<TLSSocket>>();
	const handleRequest: http.RequestListener = async (req, res) => {
		const tlsSocket = req.socket as TLSSocket;
		if (nativeTlsSockets.has(tlsSocket)) {
			const cert = tlsSocket.getPeerCertificate();
			const serial = normalizeSerial(cert.serialNumber ?? '');
			const record = cert.raw && mtlsAuthority ? await mtlsAuthority.certificate(serial).catch(() => undefined) : undefined;
			const san = String(cert.subjectaltname ?? '');
			const deviceId = /URI:urn:wheelhouse:device:([0-9a-f-]{36})/i.exec(san)?.[1];
			const role = /URI:urn:wheelhouse:role:(wheelhouse-client|machine-connector)/i.exec(san)?.[1] as MtlsCertificateRecord['role'] | undefined;
			if (!tlsSocket.authorized || !record || record.revokedAt || record.expiresAt <= Date.now() || record.deviceId !== deviceId || record.role !== role) {
				res.writeHead(401, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
				return res.end('Native client certificate revoked or invalid\n');
			}
			const identity = req as http.IncomingMessage & { mtlsDeviceId?: string; mtlsRole?: string };
			identity.mtlsDeviceId = record.deviceId;
			identity.mtlsRole = record.role;
		}
		const ip = clientIp(config, req);
		try {
			const path = (req.url ?? '/').split('?', 1)[0]!;
			const nativeRole = (req as http.IncomingMessage & { mtlsRole?: string }).mtlsRole;
			if (nativeRole === 'machine-connector' && path !== '/healthz') {
				res.writeHead(403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
				return res.end('Machine-connector certificate is only valid on the native connector socket.\n');
			}
			if (path === '/healthz' && req.method === 'GET') {
				res.writeHead(200, { 'content-type': 'text/plain' });
				return res.end('ok\n');
			}
			const host = classifyHost(config, req.headers.host);
			if (host.kind === 'relay') {
				if (modules.isEnabled('remote-access')) return await relay.handleRequest(req, res, host.label, host.port, ip);
				res.writeHead(404, { 'content-type': 'text/plain' });
				return res.end('Remote access module is disabled\n');
			}
			if (host.kind === 'hooks') {
				if (handlers.handleHooks) return await handlers.handleHooks(req, res, ip, path);
				res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
				return res.end('Not found\n');
			}
			if (host.kind !== 'control') {
				res.writeHead(421, { 'content-type': 'text/plain' });
				return res.end('Misdirected request\n');
			}
			if (path === '/source' && (req.method === 'GET' || req.method === 'HEAD')) {
				// AGPL-3.0 section 13: every user can get the Corresponding Source of the build they use.
				if (config.sourceUrl) {
					res.writeHead(302, { location: config.sourceUrl, 'cache-control': 'no-store' });
					return res.end();
				}
				res.writeHead(404, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
				return res.end('The operator has not set this gateway\'s source link (WHC_SOURCE_URL). Ask them for its source code.\n');
			}
			if (path === '/v1/machines') {
				if (!modules.isEnabled('second-mate-ssh-tunnel')) {
					res.writeHead(404, { 'content-type': 'text/plain' });
					return res.end('Second-mate SSH tunnel module is disabled\n');
				}
				if (await handlers.handleRequest?.(req, res, ip, path)) return;
			}
			if (await modules.handleRequest(req, res, ip, path)) return;
			if (path.startsWith('/v1/') && (await api.handle(req, res, path, ip))) return;
			if (await localPairing?.handleRequest(req, res, ip, path)) return;
			if (await handlers.handleRequest?.(req, res, ip, path)) return;
			res.writeHead(404, { 'content-type': 'text/plain' });
			res.end('Not found\n');
		} catch (err) {
			console.error('request failed:', (err as Error).message);
			if (!res.headersSent) {
				res.writeHead(500, { 'content-type': 'text/plain' });
				res.end('Internal error\n');
			} else res.destroy();
		}
	};
	const server = http.createServer({ requestTimeout: 0, headersTimeout: 30_000, maxHeaderSize: 64 * 1024 }, handleRequest);
	const nativeServer = config.nativeMtls && nativeTlsOptions
		? https.createServer({
				...nativeTlsOptions,
				requestCert: true,
				rejectUnauthorized: true,
				requestTimeout: 0,
				headersTimeout: 30_000,
				maxHeaderSize: 64 * 1024
			}, handleRequest)
		: undefined;
	if (nativeServer) {
		nativeServer.on('secureConnection', (socket) => {
			nativeTlsSockets.add(socket);
			const serial = normalizeSerial(socket.getPeerCertificate().serialNumber ?? '');
			const sockets = activeMtlsSockets.get(serial) ?? new Set<TLSSocket>();
			sockets.add(socket);
			activeMtlsSockets.set(serial, sockets);
			socket.once('close', () => {
				sockets.delete(socket);
				if (!sockets.size) activeMtlsSockets.delete(serial);
			});
		});
	}
	const revokeMtls = (serial: string) => {
		const normalized = normalizeSerial(serial);
		for (const socket of activeMtlsSockets.get(normalized) ?? []) socket.destroy();
		activeMtlsSockets.delete(normalized);
	};

	const handleUpgrade = async (req: http.IncomingMessage, socket: Duplex, head: Buffer) => {
		const tlsSocket = req.socket as TLSSocket;
		if (nativeTlsSockets.has(tlsSocket)) {
			const cert = tlsSocket.getPeerCertificate();
			const serial = normalizeSerial(cert.serialNumber ?? '');
			const record = cert.raw && mtlsAuthority ? await mtlsAuthority.certificate(serial).catch(() => undefined) : undefined;
			const san = String(cert.subjectaltname ?? '');
			const deviceId = /URI:urn:wheelhouse:device:([0-9a-f-]{36})/i.exec(san)?.[1];
			const role = /URI:urn:wheelhouse:role:(wheelhouse-client|machine-connector)/i.exec(san)?.[1] as MtlsCertificateRecord['role'] | undefined;
			if (!tlsSocket.authorized || !record || record.revokedAt || record.expiresAt <= Date.now() || record.deviceId !== deviceId || record.role !== role) {
				socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
				return;
			}
			const identity = req as http.IncomingMessage & { mtlsDeviceId?: string; mtlsRole?: string };
			identity.mtlsDeviceId = record.deviceId;
			identity.mtlsRole = record.role;
		}
		const ip = clientIp(config, req);
		socket.on('error', () => socket.destroy());
		try {
			const host = classifyHost(config, req.headers.host);
			const path = (req.url ?? '/').split('?', 1)[0]!;
			const nativeRole = (req as http.IncomingMessage & { mtlsRole?: string }).mtlsRole;
			if (nativeRole === 'machine-connector' && (host.kind !== 'control' || path !== '/v1/connect')) {
				socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
				return;
			}
			if (nativeRole === 'wheelhouse-client' && host.kind === 'control' && path === '/v1/connect') {
				socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
				return;
			}
			if (host.kind === 'control' && path === '/v1/connect') return hub.handleUpgrade(req, socket, head, ip);
			// The composition gates its own sockets: the second mate's dial on its module.
			if (host.kind === 'control' && (await handlers.handleUpgrade?.(req, socket, head, ip, path))) return;
			if (host.kind === 'relay' && modules.isEnabled('remote-access')) return await relay.handleUpgrade(req, socket, head, host.label, host.port);
			socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
		} catch (err) {
			console.error('upgrade failed:', (err as Error).message);
			socket.destroy();
		}
	};
	server.on('upgrade', handleUpgrade);
	nativeServer?.on('upgrade', handleUpgrade);

	return {
		server,
		store,
		hub,
		relay,
		api,
		modules,
		mtlsAuthority,
		tlsRouter,
		revokeMtls,
		authProvider,
		targetProvisioner: opts.targetProvisioner,
		async listen(port = config.port, host = localProvider && !opts.allowRemoteLocalAuth ? '127.0.0.1' : '0.0.0.0') {
			if (localProvider && !opts.allowRemoteLocalAuth && !isLoopbackHost(host)) {
				throw new Error('local sign-in must bind to a loopback address unless allowRemote is explicitly enabled');
			}
			const listenOne = (target: http.Server | https.Server | net.Server, targetPort: number, targetHost: string) => new Promise<number>((resolve, reject) => {
				target.once('error', reject);
				target.listen(targetPort, targetHost, () => {
					target.removeListener('error', reject);
					resolve((target.address() as AddressInfo).port);
				});
			});
			const actualPort = await listenOne(server, port, host);
			try {
				if (nativeServer && config.nativeMtls) await listenOne(nativeServer, config.nativeMtls.port, config.nativeMtls.host);
				if (tlsRouter && sealedOrigin && !tlsRouter.server.listening) await listenOne(tlsRouter.server, sealedOrigin.port ?? 0, sealedOrigin.host ?? host);
				if (!started) {
					await modules.start();
					started = true;
				}
				handlers.onListen?.();
				return actualPort;
			} catch (error) {
				server.close();
				nativeServer?.close();
				await tlsRouter?.close();
				throw error;
			}
		},
		async close() {
			clearInterval(sweeper);
			clearInterval(hostedSweeper);
			await handlers.close?.().catch(() => {});
			await modules.close().catch(() => {});
			await opts.targetProvisioner?.close?.().catch(() => {});
			hub.close();
			await relay.flush().catch(() => {});
			relay.close();
			await opts.usageMetrics?.shutdown().catch(() => {});
			await tlsRouter?.close();
			server.closeAllConnections();
			nativeServer?.closeAllConnections();
			await new Promise<void>((resolve) => {
				if (!server.listening) return resolve();
				server.close(() => resolve());
			});
			if (nativeServer?.listening) await new Promise<void>((resolve) => nativeServer.close(() => resolve()));
			await db.close();
		}
	};
}

export { controlOrigin };
