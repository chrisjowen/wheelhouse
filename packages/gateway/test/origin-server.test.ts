// The machine's own origin server (protocol.md §12.4–§12.6): a browser reaches it through the
// gateway's TLS listener over TLS the machine terminates, signs in with a passkey the machine pinned,
// signed on the machine's own origin, and only then reaches Wheelhouse and its previews.
import crypto, { X509Certificate } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http2 from 'node:http2';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OriginCertificate } from '../src/connector/origin-cert.js';
import { CHALLENGES_PER_IP, MAX_WAITING, OriginServer, ROTATE_MS } from '../src/connector/origin-server.js';
import { loadConfig } from '../src/config.js';
import { VERIFIED_IDLE_MS, isChallengeFor, type PinnedPasskey } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, pairMachine, type Flow } from './flow.js';
import { Authenticator, fakePreview, fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';
import { localCa, until, type LocalCa } from './origin-ca.js';

const GATEWAY_HOST = 'whc-term.test';
const DOMAIN = `m.${GATEWAY_HOST}`;
const UPLOAD = 25 * 1024 * 1024;

let gateway: Gateway;
let gatewayOrigin: string;
let ca: LocalCa;
let certDir: string;
let certificate: OriginCertificate;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let preview: Awaited<ReturnType<typeof fakePreview>>;
let flow: Flow;
let machine: Awaited<ReturnType<typeof pairMachine>>;
let routerPort: number;
let appHost: string;

beforeAll(async () => {
	const port = await freePort();
	gatewayOrigin = `http://${GATEWAY_HOST}:${port}`;
	ca = await localCa();
	gateway = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: gatewayOrigin, PORT: String(port) }), {
		sealedOrigin: { host: '127.0.0.1' },
		certificateAuthority: ca,
		localLookup: loopbackLookup
	});
	await gateway.listen(port, '127.0.0.1');
	routerPort = (gateway.tlsRouter!.server.address() as net.AddressInfo).port;
	app = await fakeWheelhouse();
	preview = await fakePreview();
	flow = newFlow(gatewayOrigin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'origin' });
	await acceptInvite(flow, `${gatewayOrigin}/invite/${token}`, 'Origin test');
	certDir = await mkdtemp(path.join(os.tmpdir(), 'whc-origin-server-'));
	certificate = new OriginCertificate({ dir: certDir, trust: [ca.root], log: () => {} });
	machine = await pairMachine(flow, { app: app.url, allowedPorts: [preview.port], lookup: loopbackLookup, checkWrongPick: false, protocol: 3, sealedOrigin: certificate, name: 'Sealed' });
	await until(() => !!certificate.current());
	appHost = `${certificate.label}.${DOMAIN}`;
}, 90_000);

afterAll(async () => {
	machine?.connector.stop();
	await gateway?.close();
	await app?.close();
	await preview?.close();
	await ca?.close();
	if (certDir) await rm(certDir, { recursive: true, force: true });
});

interface Res {
	status: number;
	headers: http2.IncomingHttpHeaders;
	body: Buffer;
	text: string;
}

/**
 * A browser on a machine's names: TLS to `port` (the gateway's listener, or a bare origin server),
 * trusting only the test CA, one HTTP/2 connection per host, and a host-only cookie jar.
 */
class MachineBrowser {
	readonly jar = new Map<string, Map<string, string>>();
	private readonly conns = new Map<string, http2.ClientHttp2Session>();
	constructor(private readonly port: number) {}

	origin(host: string): string {
		return `https://${host}:${this.port}`;
	}

	cookies(host: string): string {
		return [...(this.jar.get(host) ?? new Map()).entries()].map(([k, v]) => `${k}=${v}`).join('; ');
	}

	session(host: string): http2.ClientHttp2Session {
		let s = this.conns.get(host);
		if (!s || s.closed || s.destroyed) {
			s = http2.connect(this.origin(host), { ca: ca.root, lookup: loopbackLookup } as http2.SecureClientSessionOptions);
			s.on('error', () => {});
			this.conns.set(host, s);
		}
		return s;
	}

	/** Sends a request; `cookie` overrides the jar. Keeps any cookies the answer sets. */
	request(host: string, path: string, o: { method?: string; headers?: Record<string, string>; body?: Buffer | string; cookie?: string } = {}): Promise<Res> {
		return new Promise((resolve, reject) => {
			const cookie = o.cookie ?? this.cookies(host);
			const req = this.session(host).request({ ':method': o.method ?? 'GET', ':path': path, ...(cookie ? { cookie } : {}), ...o.headers });
			let headers: http2.IncomingHttpHeaders = {};
			const chunks: Buffer[] = [];
			req.on('response', (h) => {
				headers = h;
				this.keep(host, h['set-cookie']);
			});
			req.on('data', (c: Buffer) => chunks.push(c));
			req.on('end', () => {
				const body = Buffer.concat(chunks);
				resolve({ status: Number(headers[':status']), headers, body, text: body.toString('utf8') });
			});
			req.on('error', reject);
			req.end(o.body);
		});
	}

	private keep(host: string, setCookies: string[] | undefined) {
		const jar = this.jar.get(host) ?? new Map<string, string>();
		for (const c of setCookies ?? []) {
			const [pair] = c.split(';');
			const i = pair!.indexOf('=');
			const name = pair!.slice(0, i);
			if (/max-age=0\b/i.test(c)) jar.delete(name);
			else jar.set(name, pair!.slice(i + 1));
		}
		this.jar.set(host, jar);
	}

	close() {
		for (const s of this.conns.values()) s.close();
		this.conns.clear();
	}
}

const appOrigin = (b: MachineBrowser) => b.origin(appHost);
/** The user's passkeys, used in a browser on `origin`. */
const authenticatorOn = (origin: string) => Object.assign(new Authenticator(origin), { creds: flow.authenticator.creds });
const navigate = { 'sec-fetch-mode': 'navigate', accept: 'text/html' };
const json = (b: MachineBrowser, host = appHost) => ({ origin: b.origin(host), 'content-type': 'application/json' });

/** §12.5: asks for a challenge on the app host and signs it with `auth`. */
async function signIn(b: MachineBrowser, auth: Authenticator, host = appHost): Promise<Res> {
	const c = await b.request(host, '/__whm/challenge', { method: 'POST', headers: json(b, host), body: '{}' });
	expect(c.status).toBe(200);
	const { challenge, credentials } = JSON.parse(c.text);
	const assertion = auth.get({ challenge, allowCredentials: credentials.map((id: string) => ({ id })) });
	return b.request(host, '/__whm/signin', { method: 'POST', headers: json(b, host), body: JSON.stringify({ assertion }) });
}

/** A browser signed in on the machine's own origin. */
async function signedIn(): Promise<MachineBrowser> {
	const b = new MachineBrowser(routerPort);
	expect((await signIn(b, authenticatorOn(appOrigin(b)))).status).toBe(200);
	return b;
}

describe('the TLS the machine terminates', () => {
	it('is the machine\'s own certificate, TLS 1.3, offering HTTP/2', async () => {
		const socket = tls.connect({ host: '127.0.0.1', port: routerPort, servername: appHost, ca: ca.root, ALPNProtocols: ['h2', 'http/1.1'] });
		await new Promise<void>((resolve, reject) => socket.once('secureConnect', resolve).once('error', reject));
		const leaf = new X509Certificate(certificate.current()!.chain);
		expect(socket.getPeerX509Certificate()!.fingerprint256).toBe(leaf.fingerprint256);
		expect(socket.alpnProtocol).toBe('h2');
		expect(socket.getProtocol()).toBe('TLSv1.3');
		socket.destroy();
	});

	it('refuses TLS 1.2 without a forward-secret AEAD suite', async () => {
		const socket = tls.connect({ host: '127.0.0.1', port: routerPort, servername: appHost, ca: ca.root, maxVersion: 'TLSv1.2', ciphers: 'ECDHE-ECDSA-AES128-SHA' });
		await expect(new Promise((resolve, reject) => socket.once('secureConnect', resolve).once('error', reject))).rejects.toThrow();
		socket.destroy();
	});
});

describe('before sign-in', () => {
	it('serves only its sign-in page and its own endpoints; nothing of Wheelhouse', async () => {
		const b = new MachineBrowser(routerPort);
		const seen = app.seen.length;
		const page = await b.request(appHost, '/tasks?x=1', { headers: navigate });
		expect(page.status).toBe(200);
		expect(page.text).toContain('Sign in to this machine');
		expect(page.headers['content-security-policy']).toBe(
			`default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' ${gatewayOrigin}`
		);
		expect(page.headers['cache-control']).toBe('no-store');
		const script = await b.request(appHost, '/__whm/signin.js');
		expect(script.status).toBe(200);
		expect(script.headers['content-type']).toMatch(/^text\/javascript/);
		expect((await b.request(appHost, '/api/status', { headers: { 'sec-fetch-mode': 'cors' } })).status).toBe(401);
		expect((await b.request(appHost, '/api/x', { method: 'POST', headers: json(b), body: '{}' })).status).toBe(401);
		expect((await b.request(appHost, '/__whm/session')).text).toBe('{"live":false}');
		expect(app.seen.length).toBe(seen);
		b.close();
	});

	it('hands out a challenge for its own purpose, bound to a short-lived cookie', async () => {
		const b = new MachineBrowser(routerPort);
		const c = await b.request(appHost, '/__whm/challenge', { method: 'POST', headers: json(b), body: '{}' });
		expect(c.status).toBe(200);
		const body = JSON.parse(c.text);
		expect(isChallengeFor(body.challenge, 'originSession')).toBe(true);
		expect(body.rpId).toBe(GATEWAY_HOST);
		expect(body.credentials).toEqual(machine.connector.pins.map((p) => p.id));
		expect(c.headers['set-cookie']![0]).toMatch(/^__Host-whm_pre=[^;]+; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=360$/);
		b.close();
	});
});

describe('signing in (§12.5)', () => {
	it('refuses an assertion signed on the gateway\'s origin, a preview origin, or with no live challenge', async () => {
		const b = new MachineBrowser(routerPort);
		const onGateway = await signIn(b, flow.authenticator);
		expect(onGateway.status).toBe(403);
		expect(JSON.parse(onGateway.text).error).toBe('signed for another origin');
		const onPreview = await signIn(b, authenticatorOn(b.origin(`p${preview.port}.${appHost}`)));
		expect(onPreview.status).toBe(403);
		expect(b.cookies(appHost)).not.toContain('__Host-whm_session');

		// A challenge is good once: the same assertion again finds none.
		const c = await b.request(appHost, '/__whm/challenge', { method: 'POST', headers: json(b), body: '{}' });
		const { challenge, credentials } = JSON.parse(c.text);
		const assertion = authenticatorOn(appOrigin(b)).get({ challenge, allowCredentials: credentials.map((id: string) => ({ id })) });
		const pre = b.cookies(appHost);
		expect((await b.request(appHost, '/__whm/signin', { method: 'POST', headers: json(b), body: JSON.stringify({ assertion }) })).status).toBe(200);
		const again = await b.request(appHost, '/__whm/signin', { method: 'POST', headers: json(b), body: JSON.stringify({ assertion }), cookie: pre });
		expect(again.status).toBe(403);
		expect(JSON.parse(again.text).error).toMatch(/no live sign-in challenge/);
		b.close();
	});

	it('signs in with a pinned passkey signed on its own origin, and sets its own session cookie', async () => {
		const b = new MachineBrowser(routerPort);
		const before = machine.connector.machineSessions.length;
		const r = await signIn(b, authenticatorOn(appOrigin(b)));
		expect(r.status).toBe(200);
		const set = ([] as string[]).concat(r.headers['set-cookie'] ?? []);
		expect(set).toContainEqual(expect.stringMatching(/^__Host-whm_session=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax; Max-Age=2592000$/));
		expect(set).toContainEqual(expect.stringMatching(/^__Host-whm_pre=; .*Max-Age=0$/));
		const sessions = machine.connector.machineSessions;
		expect(sessions).toHaveLength(before + 1);
		expect(sessions.at(-1)!.credential).toBe(machine.connector.pins[0]!.id);
		const state = JSON.parse((await b.request(appHost, '/__whm/session')).text);
		expect(state.live).toBe(true);
		expect(state.expiresAt).toBeGreaterThan(Date.now());
		b.close();
	});
});

describe('signed in', () => {
	let b: MachineBrowser;
	beforeAll(async () => {
		b = await signedIn();
	});
	afterAll(() => b.close());

	it('proxies to the local Wheelhouse under §6.3\'s rules, with its own X-Wheelhouse-Remote headers', async () => {
		const r = await b.request(appHost, '/api/hello?x=1', {
			cookie: `${b.cookies(appHost)}; wh=1`,
			headers: { 'x-wheelhouse-remote-user': 'forged', 'x-forwarded-for': '198.51.100.9', origin: gatewayOrigin }
		});
		expect(r.status).toBe(200);
		const seen = app.seen.at(-1)!;
		expect(seen.path).toBe('/api/hello?x=1');
		expect(seen.headers.host).toBe(`127.0.0.1:${app.port}`);
		expect(seen.headers.origin).toBeUndefined();
		expect(seen.headers.cookie).toBe('wh=1');
		expect(seen.headers['x-forwarded-for']).toBeUndefined();
		const session = machine.connector.machineSessions.at(-1)!;
		expect(seen.headers['x-wheelhouse-remote']).toBe('1');
		expect(seen.headers['x-wheelhouse-remote-user']).toBe(session.credential);
		expect(seen.headers['x-wheelhouse-remote-session']).toBe(session.id);
		expect(seen.headers['x-wheelhouse-remote-origin']).toBe(appOrigin(b));
		expect(seen.headers['x-wheelhouse-remote-preview']).toBe(`https://p{port}.${appHost}:${routerPort}`);
		expect(r.headers['content-security-policy']).toBe(`frame-ancestors 'self' ${gatewayOrigin}`);
	});

	it('keeps redirects on its own host and cookies host-only', async () => {
		const redirect = await b.request(appHost, '/redirect');
		expect(redirect.status).toBe(302);
		expect(redirect.headers.location).toBe('/landed');
		const cookie = await b.request(appHost, '/cookie');
		expect(cookie.headers['set-cookie']).toContain('wh=1; Path=/');
	});

	it('refuses a cross-origin POST, and passes a same-origin one with a checked Origin', async () => {
		const seen = app.seen.length;
		for (const headers of [
			{ origin: gatewayOrigin },
			{ origin: b.origin(`p${preview.port}.${appHost}`) },
			{ origin: 'null' },
			{ 'sec-fetch-site': 'cross-site' },
			{ 'sec-fetch-site': 'same-site' }
		]) {
			const r = await b.request(appHost, '/api/x', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' });
			expect(r.status, JSON.stringify(headers)).toBe(403);
		}
		expect(app.seen.length).toBe(seen);
		const ok = await b.request(appHost, '/api/x', { method: 'POST', headers: json(b), body: '{}' });
		expect(ok.status).toBe(200);
		expect(app.seen.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${app.port}`);
	});

	it('refuses what §6.4 refuses', async () => {
		expect((await b.request(appHost, '/api/wheelhouse/restart', { method: 'POST', headers: json(b), body: '{}' })).status).toBe(403);
		expect((await b.request(appHost, '/api/%77heelhouse/restart')).status).toBe(403);
		expect((await b.request(appHost, '/__whm/nothing')).status).toBe(404);
	});

	it('enters a preview host with a grant from the app host', async () => {
		const host = `p${preview.port}.${appHost}`;
		const first = await b.request(host, '/page?x=1', { headers: navigate });
		expect(first.status).toBe(302);
		expect(first.headers.location).toBe(`${appOrigin(b)}/__whm/preview?port=${preview.port}&next=%2Fpage%3Fx%3D1`);
		expect((await b.request(host, '/page?x=1')).status).toBe(401);

		const mint = await b.request(appHost, `/__whm/preview?port=${preview.port}&next=%2Fpage%3Fx%3D1`, { headers: navigate });
		expect(mint.status).toBe(302);
		const enter = new URL(mint.headers.location!);
		expect(enter.origin).toBe(b.origin(host));
		expect(enter.pathname).toBe('/__whm/enter');

		const entered = await b.request(host, `${enter.pathname}${enter.search}`, { headers: navigate });
		expect(entered.status).toBe(302);
		expect(entered.headers.location).toBe('/page?x=1');
		expect(b.cookies(host)).toMatch(/^__Host-whm_session=/);
		expect(b.cookies(host)).not.toBe(b.cookies(appHost));

		const page = await b.request(host, '/page?x=1');
		expect(page.status).toBe(200);
		expect(page.text).toBe(`preview /page?x=1 host=localhost:${preview.port}`);
		expect(page.headers['content-security-policy']).toBe(`frame-ancestors 'self' ${appOrigin(b)}`);

		// One use only, for one host.
		const stranger = new MachineBrowser(routerPort);
		expect((await stranger.request(host, `${enter.pathname}${enter.search}`)).status).toBe(403);
		stranger.close();
	});

	it('re-entering a preview host replaces its old cookie rather than leaving it live alongside a new one', async () => {
		const host = `p${preview.port}.${appHost}`;
		const enterAgain = async () => {
			const mint = await b.request(appHost, `/__whm/preview?port=${preview.port}&next=%2Fpage`, { headers: navigate });
			expect(mint.status).toBe(302);
			const enter = new URL(mint.headers.location!);
			const entered = await b.request(host, `${enter.pathname}${enter.search}`, { headers: navigate });
			expect(entered.status).toBe(302);
			return b.cookies(host);
		};
		const first = await enterAgain();
		expect((await b.request(host, '/page', { cookie: first })).status).toBe(200);
		const second = await enterAgain();
		expect(second).not.toBe(first);
		expect((await b.request(host, '/page', { cookie: second })).status).toBe(200);
		// The earlier cookie for this same host was replaced, not left live alongside the new one.
		expect((await b.request(host, '/page', { cookie: first })).status).toBe(401);
	});

	it('mints no grant for a port that isn\'t a current preview, or for the Wheelhouse port', async () => {
		for (const port of [preview.port + 1, app.port]) {
			expect((await b.request(appHost, `/__whm/preview?port=${port}&next=%2F`, { headers: navigate })).status).toBe(403);
		}
		expect((await b.request(appHost, '/__whm/preview?port=0&next=%2F', { headers: navigate })).status).toBe(400);
		expect((await b.request(appHost, `/__whm/preview?port=${preview.port}&next=%2F%2Fevil.example`, { headers: navigate })).status).toBe(400);
	});

	it('streams SSE as it comes, without waiting for the end', async () => {
		const req = b.session(appHost).request({ ':path': '/sse', cookie: b.cookies(appHost) });
		const chunks: string[] = [];
		const first = new Promise<string>((resolve) => req.once('data', (c: Buffer) => resolve(c.toString())));
		req.on('data', (c: Buffer) => chunks.push(c.toString()));
		const ended = new Promise<void>((resolve) => req.on('end', resolve));
		req.end();
		const head = await first;
		expect(head).toContain('data: one');
		expect(head).not.toContain('two');
		await ended;
		expect(chunks.join('')).toBe('data: one\n\ndata: two\n\n');
	});

	it('carries a 25 MB upload, streamed through', async () => {
		const body = crypto.randomBytes(UPLOAD);
		const r = await b.request(appHost, '/api/firstmate/uploads', { method: 'POST', headers: { ...json(b), 'content-type': 'application/octet-stream' }, body });
		expect(r.status).toBe(200);
		expect(JSON.parse(r.text).bodyLength).toBe(UPLOAD);
		expect(app.seen.at(-1)!.bodyLength).toBe(UPLOAD);
	}, 60_000);

	it('carries the terminal WebSocket from its own origin only', async () => {
		const open = (origin: string) =>
			new WebSocket(`wss://${appHost}:${routerPort}/api/firstmate/terminal`, ['wheelhouse.terminal.v1'], { ca: ca.root, lookup: loopbackLookup, origin, headers: { cookie: b.cookies(appHost) } } as never);
		const ws = open(appOrigin(b));
		await new Promise<void>((resolve, reject) => ws.once('open', resolve).once('error', reject));
		expect(ws.protocol).toBe('wheelhouse.terminal.v1');
		const echo = new Promise<string>((resolve) => ws.once('message', (d) => resolve(d.toString())));
		ws.send('hello machine');
		expect(await echo).toBe('hello machine');
		expect(app.seen.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${app.port}`);
		ws.close();

		const foreign = open(gatewayOrigin);
		foreign.on('error', () => {});
		const status = await new Promise<number>((resolve) =>
			foreign.once('unexpected-response', (req, res) => {
				req.destroy();
				resolve(res.statusCode!);
			})
		);
		expect(status).toBe(403);
	});

	it('signs out, and the session ends on every host it entered', async () => {
		const host = `p${preview.port}.${appHost}`;
		expect((await b.request(host, '/page')).status).toBe(200);
		expect((await b.request(appHost, '/api/who')).status).toBe(200);
		const id = app.seen.at(-1)!.headers['x-wheelhouse-remote-session'];
		expect(machine.connector.machineSessions.map((s) => s.id)).toContain(id);
		const out = await b.request(appHost, '/__whm/signout', { method: 'POST', headers: json(b), body: '{}' });
		expect(out.status).toBe(200);
		expect(JSON.parse((await b.request(appHost, '/__whm/session')).text)).toEqual({ live: false });
		expect((await b.request(host, '/page')).status).toBe(401);
		expect(machine.connector.machineSessions.map((s) => s.id)).not.toContain(id);
		expect((await b.request(appHost, '/', { headers: navigate })).text).toContain('Sign in to this machine');
	});
});

describe('a machine session on a bare origin server', () => {
	// The origin server without a gateway in front, on a clock the test moves.
	let clock = Date.now();
	let pins: PinnedPasskey[];
	let server: OriginServer;
	let listener: net.Server;
	let ip = '203.0.113.7';
	let port: number;

	beforeAll(async () => {
		pins = machine.connector.pins;
		server = new OriginServer({ app: app.url, allowedPorts: () => [preview.port], pins: () => pins, gateway: gatewayOrigin, now: () => clock });
		const current = certificate.current()!;
		listener = net.createServer((socket) => server.serve(socket, { host: appHost, ip }, { label: certificate.label!, domain: DOMAIN, key: current.key, chain: current.chain }));
		await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
		port = (listener.address() as net.AddressInfo).port;
	});
	afterAll(async () => {
		server.close();
		await new Promise<void>((r) => listener.close(() => r()));
	});

	const browser = () => new MachineBrowser(port);
	const signedInHere = async () => {
		const b = browser();
		expect((await signIn(b, authenticatorOn(b.origin(appHost)))).status).toBe(200);
		return b;
	};
	const sessionCookie = (r: Res) => ([] as string[]).concat(r.headers['set-cookie'] ?? []).find((c) => c.startsWith('__Host-whm_session='))?.split(';')[0];

	it('rotates a token once it is an hour old; the old one works until the new one is used, and a minute more', async () => {
		const b = await signedInHere();
		const a = b.cookies(appHost);
		clock += ROTATE_MS + 1000;
		const rotated = await b.request(appHost, '/api/one', { cookie: a });
		expect(rotated.status).toBe(200);
		expect(rotated.headers['cache-control']).toBe('no-store');
		const fresh = sessionCookie(rotated)!;
		expect(fresh).toBeDefined();
		expect(fresh).not.toBe(a);
		// Before the new token comes back, the old one still works and doesn't rotate again.
		const racing = await b.request(appHost, '/api/two', { cookie: a });
		expect(racing.status).toBe(200);
		expect(sessionCookie(racing)).toBeUndefined();
		expect((await b.request(appHost, '/api/three', { cookie: fresh })).status).toBe(200);
		clock += 30_000;
		expect((await b.request(appHost, '/api/four', { cookie: a })).status).toBe(200);
		clock += 31_000;
		expect((await b.request(appHost, '/api/five', { cookie: a })).status).toBe(401);
		expect((await b.request(appHost, '/api/six', { cookie: fresh })).status).toBe(200);
		b.close();
	});

	it('ends a session after 12 hours unused, and when its passkey is no longer pinned', async () => {
		const idle = await signedInHere();
		clock += VERIFIED_IDLE_MS + 1000;
		expect((await idle.request(appHost, '/api/x')).status).toBe(401);
		idle.close();

		const b = await signedInHere();
		expect((await b.request(appHost, '/api/x')).status).toBe(200);
		expect(server.list().length).toBeGreaterThan(0);
		const kept = pins;
		pins = [{ ...kept[0]!, id: 'another-credential' }];
		try {
			expect((await b.request(appHost, '/api/x')).status).toBe(401);
			expect(server.list()).toEqual([]);
		} finally {
			pins = kept;
		}
		b.close();
	});

	it('limits challenges to 16 waiting, and to 30 per client IP in 10 minutes', async () => {
		clock += 60 * 60_000;
		const ask = (b: MachineBrowser) => b.request(appHost, '/__whm/challenge', { method: 'POST', headers: json(b), body: '{}' });
		const from = (address: string) => {
			ip = address;
			return browser();
		};
		const one = from('198.51.100.1');
		for (let i = 0; i < MAX_WAITING; i++) expect((await ask(one)).status).toBe(200);
		expect((await ask(one)).status).toBe(429);
		clock += 7 * 60_000; // all of them expired, though still within the IP's window
		for (let i = MAX_WAITING; i < CHALLENGES_PER_IP; i++) expect((await ask(one)).status).toBe(200);
		expect((await ask(one)).status).toBe(429);
		const two = from('198.51.100.2');
		clock += 7 * 60_000; // the waiting ones expired; the first IP's earliest asks are 14 minutes old
		expect((await ask(two)).status).toBe(200);
		expect((await ask(one)).status).toBe(200);
		one.close();
		two.close();
	});
});
