// The gateway's TLS listener for machines' own origins (protocol.md §12.3, §12.9, §12.10): a real
// browser-like TLS client reaches the machine's own TLS server through it, the gateway reading only
// the server name and holding no key, and every connection it can't route is closed with nothing sent.
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import tls from 'node:tls';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SealedOriginHandler } from '../src/connector/connector.js';
import { loadConfig } from '../src/config.js';
import { TlsRouter, readClientHello, readProxyHeader, type TlsRouterLimits } from '../src/relay/tls-router.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

const DOMAIN = 'm.whc-router.test';

let gateway: Gateway;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let flow: Flow;
let sealed: Awaited<ReturnType<typeof pairMachine>>;
let plain: Awaited<ReturnType<typeof pairMachine>>;
let gone: Awaited<ReturnType<typeof pairMachine>>;
let goneLabel: string;
let userId: string;
let orgId: string;
let dir: string;
/** The machine's TLS key and certificate, made on the machine's side only. */
let machineKey: string;
let machineCert: string;
let label: string;
/** What the machine's own TLS server was handed: the browser's address, its name, its first bytes. */
const served: { host: string; ip?: string; head: Promise<Buffer> }[] = [];
let machineServer: https.Server;
const routers: TlsRouter[] = [];

const handler: SealedOriginHandler = {
	hasCertificate: () => !!machineCert,
	serve: (stream: Duplex, info) => {
		served.push({ ...info, head: new Promise((r) => stream.once('data', (b: Buffer) => r(b))) });
		machineServer.emit('connection', stream);
	}
};

beforeAll(async () => {
	const port = await freePort();
	const origin = `http://whc-router.test:${port}`;
	gateway = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		sealedOrigin: { host: '127.0.0.1' },
		localLookup: loopbackLookup
	});
	await gateway.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'router' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'Router test');
	userId = (await gateway.store.listUsers())[0]!.id;
	orgId = (await gateway.store.personalOrg(userId)).id;
	sealed = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, sealedOrigin: handler, name: 'Sealed' });
	plain = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, name: 'Plain' });
	gone = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, sealedOrigin: handler, name: 'Gone' });
	goneLabel = gateway.hub.link(gone.deviceId)!.origin!.label;
	gone.connector.stop();
	await until(() => !gateway.hub.connected(gone.deviceId));

	// The machine makes its own key and certificate for its two names (§12.2); the gateway never sees either.
	label = gateway.hub.link(sealed.deviceId)!.origin!.label;
	dir = mkdtempSync(path.join(os.tmpdir(), 'whc-router-'));
	execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', `/CN=${label}.${DOMAIN}`, '-addext', `subjectAltName=DNS:${label}.${DOMAIN},DNS:*.${label}.${DOMAIN}`, '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
	machineKey = readFileSync(path.join(dir, 'key.pem'), 'utf8');
	machineCert = readFileSync(path.join(dir, 'cert.pem'), 'utf8');
	machineServer = https.createServer({ key: machineKey, cert: machineCert, minVersion: 'TLSv1.2' }, (req, res) => {
		res.writeHead(200, { 'content-type': 'text/plain' });
		res.end(`machine ${req.headers.host} ${req.url}`);
	});
}, 90_000);

afterEach(async () => {
	vi.restoreAllMocks();
	for (const router of routers.splice(0)) await router.close();
});

afterAll(async () => {
	sealed?.connector.stop();
	plain?.connector.stop();
	gone?.connector.stop();
	await gateway?.close();
	await app?.close();
	machineServer?.close();
	if (dir) rmSync(dir, { recursive: true, force: true });
});

const until = async (check: () => boolean, ms = 5000) => {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 10));
	}
};

const appHost = () => `${label}.${DOMAIN}`;
const routerPort = (router: TlsRouter | undefined = gateway.tlsRouter) => (router!.server.address() as net.AddressInfo).port;

/** Another router on the gateway's hub, with its own limits or entitlement check. */
async function router(o: { limits?: Partial<TlsRouterLimits>; entitled?: (userId: string) => Promise<boolean>; proxyProtocol?: boolean }): Promise<TlsRouter> {
	const r = new TlsRouter(gateway.store, gateway.hub, { domain: DOMAIN, ...o });
	routers.push(r);
	await new Promise<void>((resolve) => r.server.listen(0, '127.0.0.1', resolve));
	return r;
}

/**
 * A GET over a real TLS connection, through the router, to `host`, trusting only the machine's
 * certificate; `proxy` is sent first, as a PROXY protocol passthrough in front would.
 */
function get(host: string, port = routerPort(), proxy?: Buffer): Promise<{ status: number; body: string; peer: tls.PeerCertificate }> {
	return new Promise((resolve, reject) => {
		// An agent would make its own connection: only a request without one uses createConnection.
		const createConnection = proxy
			? () => {
					const raw = net.connect(port, '127.0.0.1');
					raw.write(proxy);
					return tls.connect({ socket: raw, servername: host, ca: machineCert });
				}
			: undefined;
		const req = https.request({ host: '127.0.0.1', port, servername: host, headers: { host }, path: '/hello', ca: machineCert, ...(createConnection ? { createConnection } : { agent: false }) }, (res) => {
			const peer = (res.socket as tls.TLSSocket).getPeerCertificate();
			let body = '';
			res.setEncoding('utf8');
			res.on('data', (c: string) => (body += c));
			res.on('end', () => resolve({ status: res.statusCode!, body, peer }));
		});
		req.on('error', reject);
		req.end();
	});
}

/**
 * Connects to the router, sends `bytes` (a real ClientHello for `servername` when it is a string),
 * and reports what came back before the connection closed.
 */
function closedOn(send: string | Buffer | undefined, port = routerPort()): Promise<{ received: number }> {
	return new Promise((resolve) => {
		let received = 0;
		const finish = () => resolve({ received });
		if (typeof send === 'string' || send === undefined) {
			// The router closes before any ServerHello, so the TLS client fails; only bytes matter here.
			const raw = net.connect(port, '127.0.0.1', () => {
				const socket = tls.connect({ socket: raw, servername: send, rejectUnauthorized: false });
				socket.on('error', () => {});
			});
			raw.on('data', (b: Buffer) => (received += b.length));
			raw.on('error', () => {});
			raw.on('close', finish);
			return;
		}
		const socket = net.connect(port, '127.0.0.1', () => socket.write(send));
		socket.on('data', (b: Buffer) => (received += b.length));
		socket.on('error', () => {});
		socket.on('close', finish);
	});
}

/** A real ClientHello, as Node's TLS client sends it, for `servername`. */
function clientHello(servername?: string): Promise<Buffer> {
	return new Promise((resolve) => {
		const server = net.createServer((s) => {
			s.once('data', (b: Buffer) => {
				resolve(b);
				s.destroy();
				server.close();
			});
		});
		server.listen(0, '127.0.0.1', () => {
			const socket = tls.connect({ host: '127.0.0.1', port: (server.address() as net.AddressInfo).port, servername, rejectUnauthorized: false });
			socket.on('error', () => {});
		});
	});
}

async function audits() {
	return (await gateway.store.listAudit(userId)).filter((a) => a.kind === 'origin.tls');
}

describe('reading the ClientHello', () => {
	it('takes the server name from a real ClientHello, however it arrives', async () => {
		const hello = await clientHello(appHost().toUpperCase());
		expect(readClientHello(hello)).toEqual({ sni: appHost() });
		for (const cut of [0, 1, 4, 5, 40, hello.length - 1]) expect(readClientHello(hello.subarray(0, cut)), String(cut)).toEqual({ more: true });
	});

	it('refuses what isn\'t a ClientHello with a host name', async () => {
		expect(readClientHello(Buffer.from('GET / HTTP/1.1\r\n'))).toHaveProperty('refuse');
		expect(readClientHello(await clientHello(undefined))).toEqual({ refuse: 'no server name' });
		// A first record over 16 KiB, whatever follows.
		expect(readClientHello(Buffer.from([0x16, 0x03, 0x01, 0x40, 0x01]))).toEqual({ refuse: 'first record too large' });
		// A ClientHello that claims to run past its record.
		const hello = await clientHello(appHost());
		const long = Buffer.from(hello);
		long.writeUIntBE(long.readUIntBE(6, 3) + 1, 6, 3);
		expect(readClientHello(long)).toHaveProperty('refuse');
	});
});

describe('a browser\'s TLS to a machine\'s own origin', () => {
	it('reaches the machine\'s TLS server through the gateway, which carries the records unchanged', async () => {
		const before = served.length;
		const r = await get(appHost());
		expect(r).toMatchObject({ status: 200, body: `machine ${appHost()} /hello` });
		// The certificate the browser checked is the machine's own: the gateway terminated nothing.
		expect(r.peer.fingerprint256).toBe(new crypto.X509Certificate(machineCert).fingerprint256);
		const s = served[before]!;
		expect(s).toMatchObject({ host: appHost(), ip: '127.0.0.1' });
		// The first bytes the machine got are the browser's own ClientHello, naming its host.
		expect(readClientHello(await s.head)).toEqual({ sni: appHost() });
	});

	it('reaches a preview host under the machine\'s label', async () => {
		const host = `p5173.${appHost()}`;
		expect(await get(host)).toMatchObject({ status: 200, body: `machine ${host} /hello` });
	});

	it('never loads a key or certificate on the gateway: only the machine\'s TLS server does', async () => {
		expect(gateway.tlsRouter!.server).toBeInstanceOf(net.Server);
		expect(gateway.tlsRouter!.server).not.toBeInstanceOf(tls.Server);
		// The machine's server made its own context before this; during a whole connection through the
		// gateway, only the browser's side makes one, and none is made with a key or certificate.
		const contexts = vi.spyOn(tls, 'createSecureContext');
		expect((await get(appHost())).status).toBe(200);
		expect(contexts).toHaveBeenCalled();
		expect(contexts.mock.calls.filter(([o]) => o?.key || o?.pfx || o?.cert)).toEqual([]);
	});

	it('keeps only who, from where, for how long and how many bytes', async () => {
		const before = (await audits()).length;
		await get(appHost());
		let rows = await audits();
		const deadline = Date.now() + 5000;
		while (rows.length === before && Date.now() < deadline) {
			await new Promise((r) => setTimeout(r, 20));
			rows = await audits();
		}
		const row = rows[0]!;
		expect(row.device_id).toBe(sealed.deviceId);
		expect(row.ip).toBe('127.0.0.1');
		const detail = JSON.parse(row.detail);
		expect(Object.keys(detail).sort()).toEqual(['bytesIn', 'bytesOut', 'end', 'seconds', 'start']);
		expect(detail.bytesIn).toBeGreaterThan(0);
		expect(detail.bytesOut).toBeGreaterThan(0);
		expect(row.detail).not.toContain('/hello');
	});
});

describe('connections it can\'t route are closed, with nothing sent', () => {
	it('a name under no machine\'s label', async () => {
		expect(await closedOn(`${'a'.repeat(20)}.${DOMAIN}`)).toEqual({ received: 0 });
		expect(await closedOn(`p5173.${'a'.repeat(20)}.${DOMAIN}`)).toEqual({ received: 0 });
	});

	it('a name that isn\'t a machine name, or no name at all', async () => {
		for (const name of ['whc-router.test', DOMAIN, `x.${appHost()}`, `p0.${appHost()}`]) expect(await closedOn(name), name).toEqual({ received: 0 });
		expect(await closedOn(undefined)).toEqual({ received: 0 });
	});

	it('what isn\'t TLS', async () => {
		expect(await closedOn(Buffer.from('GET / HTTP/1.1\r\nHost: x\r\n\r\n'))).toEqual({ received: 0 });
	});

	it('a machine that is offline', async () => {
		expect((await gateway.store.getDevice(gone.deviceId))!.machine_label).toBe(goneLabel);
		expect(await closedOn(`${goneLabel}.${DOMAIN}`)).toEqual({ received: 0 });
	});

	it('a machine connected without sealed-origin', async () => {
		expect(gateway.hub.link(plain.deviceId)!.origin).toBeUndefined();
		// It has no label to be reached by; nor does the label of another device reach it.
		expect(await closedOn(`${'b'.repeat(20)}.${DOMAIN}`)).toEqual({ received: 0 });
	});

	it('a machine whose fleet has remotes.sealed turned off', async () => {
		const policy = (enabled: boolean) => ({ enabled, limits: {}, why: 'fixture', by: userId });
		await gateway.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(false));
		try {
			expect(await closedOn(appHost())).toEqual({ received: 0 });
		} finally {
			await gateway.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(true));
		}
		expect((await get(appHost())).status).toBe(200);
	});

	it('a browser that sends no ClientHello in time', async () => {
		const r = await router({ limits: { helloMs: 200 } });
		const started = Date.now();
		expect(await closedOn(Buffer.from([0x16, 0x03, 0x01]), routerPort(r))).toEqual({ received: 0 });
		expect(Date.now() - started).toBeGreaterThanOrEqual(150);
	});
});

describe('limits', () => {
	it('closes new connections past the per-IP limit', async () => {
		const r = await router({ limits: { perIp: 2 } });
		expect((await get(appHost(), routerPort(r))).status).toBe(200);
		expect((await get(appHost(), routerPort(r))).status).toBe(200);
		expect(await closedOn(appHost(), routerPort(r))).toEqual({ received: 0 });
		// Every connection counts, routed or not.
		expect(await closedOn(`${'a'.repeat(20)}.${DOMAIN}`, routerPort(r))).toEqual({ received: 0 });
	});

	it('closes new connections past the per-machine limit', async () => {
		const r = await router({ limits: { perMachine: 2 } });
		// Connections that reach no machine don't count toward one.
		await closedOn(`${'a'.repeat(20)}.${DOMAIN}`, routerPort(r));
		expect((await get(appHost(), routerPort(r))).status).toBe(200);
		expect((await get(`p5173.${appHost()}`, routerPort(r))).status).toBe(200);
		expect(await closedOn(appHost(), routerPort(r))).toEqual({ received: 0 });
	});

	it('resets a stream that carries nothing for the idle limit', async () => {
		const r = await router({ limits: { idleMs: 300 } });
		const before = (await audits()).length;
		const closed = await new Promise<number>((resolve, reject) => {
			const socket = tls.connect({ host: '127.0.0.1', port: routerPort(r), servername: appHost(), ca: machineCert }, () => {
				const opened = Date.now();
				socket.on('close', () => resolve(Date.now() - opened));
			});
			socket.on('error', (err) => (err as NodeJS.ErrnoException).code === 'ECONNRESET' ? undefined : reject(err));
		});
		expect(closed).toBeGreaterThanOrEqual(250);
		const deadline = Date.now() + 5000;
		let rows = await audits();
		while (rows.length === before && Date.now() < deadline) {
			await new Promise((res) => setTimeout(res, 20));
			rows = await audits();
		}
		expect(JSON.parse(rows[0]!.detail).end).toBe('timeout');
	});

	it('refuses a machine the entitlement check turns away', async () => {
		const r = await router({ entitled: async () => false });
		expect(await closedOn(appHost(), routerPort(r))).toEqual({ received: 0 });
	});
});

/** A PROXY protocol version 2 header naming the browser's IPv4 address (haproxy.org's proxy-protocol.txt §2.2). */
function proxyV2(ip: string, command = 0x21): Buffer {
	const head = Buffer.from('0d0a0d0a000d0a515549540a', 'hex');
	const addresses = Buffer.from([...ip.split('.').map(Number), 10, 0, 0, 1, 0xc7, 0x38, 0x01, 0xbb]);
	return Buffer.concat([head, Buffer.from([command, 0x11, 0, addresses.length]), addresses]);
}

describe('behind a PROXY protocol passthrough (deploy.md, "Machine origins")', () => {
	it('reads the browser\'s address from a version 1 or 2 header, however it arrives', () => {
		const v2 = proxyV2('203.0.113.7');
		expect(readProxyHeader(v2)).toEqual({ ip: '203.0.113.7', length: v2.length });
		for (const cut of [0, 1, 12, 15, v2.length - 1]) expect(readProxyHeader(v2.subarray(0, cut)), String(cut)).toEqual({ more: true });
		// LOCAL: the proxy's own connection, a health check, names nobody.
		expect(readProxyHeader(proxyV2('203.0.113.7', 0x20))).toEqual({ length: v2.length });
		const v6 = Buffer.concat([Buffer.from('0d0a0d0a000d0a515549540a', 'hex'), Buffer.from([0x21, 0x21, 0, 36]), Buffer.from('20010db8000000000000000000000001', 'hex'), Buffer.alloc(20)]);
		expect(readProxyHeader(v6)).toEqual({ ip: '2001:db8::1', length: v6.length });
		const v1 = Buffer.from('PROXY TCP4 198.51.100.9 10.0.0.1 51000 443\r\n');
		expect(readProxyHeader(Buffer.concat([v1, Buffer.from([0x16])]))).toEqual({ ip: '198.51.100.9', length: v1.length });
		expect(readProxyHeader(v1.subarray(0, 20))).toEqual({ more: true });
		expect(readProxyHeader(Buffer.from('PROXY TCP6 2001:db8::2 2001:db8::1 51000 443\r\n'))).toMatchObject({ ip: '2001:db8::2' });
		expect(readProxyHeader(Buffer.from('PROXY UNKNOWN\r\n'))).toEqual({ length: 15 });
	});

	it('refuses what doesn\'t start with a header', async () => {
		expect(readProxyHeader(await clientHello(appHost()))).toEqual({ refuse: 'no PROXY header' });
		expect(readProxyHeader(Buffer.from('PROXY TCP4 not-an-address 10.0.0.1 1 2\r\n'))).toHaveProperty('refuse');
		expect(readProxyHeader(Buffer.from(`PROXY ${'x'.repeat(120)}`))).toHaveProperty('refuse');
	});

	it('routes the browser\'s TLS after the header, and gives the machine and the audit the browser\'s address', async () => {
		const r = await router({ proxyProtocol: true });
		const before = served.length;
		expect(await get(appHost(), routerPort(r), proxyV2('203.0.113.7'))).toMatchObject({ status: 200, body: `machine ${appHost()} /hello` });
		expect(served[before]).toMatchObject({ host: appHost(), ip: '203.0.113.7' });
		// The machine still gets the browser's own bytes first: the header isn't passed on.
		expect(readClientHello(await served[before]!.head)).toEqual({ sni: appHost() });
		expect(await get(appHost(), routerPort(r), Buffer.from('PROXY TCP4 198.51.100.9 10.0.0.1 51000 443\r\n'))).toMatchObject({ status: 200 });
		expect(served.at(-1)!.ip).toBe('198.51.100.9');
		await vi.waitFor(async () => expect((await audits()).map((a) => a.ip)).toContain('203.0.113.7'));
	});

	it('closes a connection that comes without a header', async () => {
		const r = await router({ proxyProtocol: true });
		expect(await closedOn(appHost(), routerPort(r))).toEqual({ received: 0 });
	});

	it('counts the per-IP limit by the browser\'s address, not the passthrough\'s', async () => {
		const r = await router({ proxyProtocol: true, limits: { perIp: 1 } });
		expect((await get(appHost(), routerPort(r), proxyV2('203.0.113.7'))).status).toBe(200);
		await expect(get(appHost(), routerPort(r), proxyV2('203.0.113.7'))).rejects.toThrow();
		expect((await get(appHost(), routerPort(r), proxyV2('203.0.113.8'))).status).toBe(200);
	});
});
