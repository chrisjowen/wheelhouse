// Test doubles: a virtual passkey authenticator, a cookie-keeping browser, and a fake Wheelhouse.
import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { WebSocket, WebSocketServer } from 'ws';
import type { Store } from '../src/store.js';

// ---- minimal CBOR (just what attestation objects and COSE keys need) ----

function cborHead(major: number, n: number): Buffer {
	if (n < 24) return Buffer.from([(major << 5) | n]);
	if (n < 256) return Buffer.from([(major << 5) | 24, n]);
	if (n < 65536) return Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
	const b = Buffer.alloc(5);
	b[0] = (major << 5) | 26;
	b.writeUInt32BE(n, 1);
	return b;
}
type Cbor = number | string | Buffer | Map<Cbor, Cbor>;
function cbor(v: Cbor): Buffer {
	if (typeof v === 'number') return v >= 0 ? cborHead(0, v) : cborHead(1, -1 - v);
	if (typeof v === 'string') {
		const b = Buffer.from(v, 'utf8');
		return Buffer.concat([cborHead(3, b.length), b]);
	}
	if (Buffer.isBuffer(v)) return Buffer.concat([cborHead(2, v.length), v]);
	const parts: Buffer[] = [cborHead(5, v.size)];
	for (const [k, val] of v) parts.push(cbor(k), cbor(val));
	return Buffer.concat(parts);
}

const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();
const b64u = (b: Buffer) => b.toString('base64url');

interface Credential {
	id: Buffer;
	key: crypto.KeyObject;
	userHandle: string;
	rpId: string;
	counter: number;
}

/** A platform authenticator that always verifies the user. */
export class Authenticator {
	creds: Credential[] = [];
	constructor(public origin: string) {}

	create(options: any) {
		const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
		const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
		const id = crypto.randomBytes(16);
		const rpId: string = options.rp.id;
		this.creds.push({ id, key: privateKey, userHandle: options.user.id, rpId, counter: 0 });
		const cose = cbor(
			new Map<Cbor, Cbor>([
				[1, 2],
				[3, -7],
				[-1, 1],
				[-2, Buffer.from(jwk.x, 'base64url')],
				[-3, Buffer.from(jwk.y, 'base64url')]
			])
		);
		const lenBuf = Buffer.alloc(2);
		lenBuf.writeUInt16BE(id.length);
		const authData = Buffer.concat([sha256(rpId), Buffer.from([0x45]), Buffer.alloc(4), Buffer.alloc(16), lenBuf, id, cose]);
		const clientData = Buffer.from(
			JSON.stringify({ type: 'webauthn.create', challenge: options.challenge, origin: this.origin, crossOrigin: false })
		);
		const attestation = cbor(new Map<Cbor, Cbor>([['fmt', 'none'], ['attStmt', new Map()], ['authData', authData]]));
		return {
			id: b64u(id),
			rawId: b64u(id),
			type: 'public-key',
			authenticatorAttachment: 'platform',
			clientExtensionResults: {},
			response: { clientDataJSON: b64u(clientData), attestationObject: b64u(attestation), transports: ['internal'] }
		};
	}

	get(options: any, which = 0) {
		const allowed: string[] = (options.allowCredentials ?? []).map((c: { id: string }) => c.id);
		const cred = allowed.length ? this.creds.find((c) => allowed.includes(b64u(c.id))) : this.creds[which];
		if (!cred) throw new Error('no matching credential');
		cred.counter++;
		const counter = Buffer.alloc(4);
		counter.writeUInt32BE(cred.counter);
		const authData = Buffer.concat([sha256(cred.rpId), Buffer.from([0x05]), counter]);
		const clientData = Buffer.from(
			JSON.stringify({ type: 'webauthn.get', challenge: options.challenge, origin: this.origin, crossOrigin: false })
		);
		const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientData)]), cred.key);
		return {
			id: b64u(cred.id),
			rawId: b64u(cred.id),
			type: 'public-key',
			authenticatorAttachment: 'platform',
			clientExtensionResults: {},
			response: {
				clientDataJSON: b64u(clientData),
				authenticatorData: b64u(authData),
				signature: b64u(signature),
				userHandle: cred.userHandle
			}
		};
	}
}

// ---- a browser with a host-only cookie jar ----

export interface Res {
	status: number;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
	text: string;
	location?: string;
}

export const loopbackLookup: http.RequestOptions['lookup'] = ((_host: string, opts: any, cb: any) => {
	if (typeof opts === 'function') cb = opts;
	if (opts && opts.all) cb(null, [{ address: '127.0.0.1', family: 4 }]);
	else cb(null, '127.0.0.1', 4);
}) as never;

export class Browser {
	jar = new Map<string, Map<string, string>>();
	constructor(public lookup?: http.RequestOptions['lookup']) {}

	cookieHeader(host: string): string | undefined {
		const c = this.jar.get(host);
		if (!c || !c.size) return undefined;
		return [...c].map(([k, v]) => `${k}=${v}`).join('; ');
	}

	private store(host: string, setCookie: string[] | undefined) {
		for (const line of setCookie ?? []) {
			const [pair, ...attrs] = line.split(';');
			const i = pair!.indexOf('=');
			const name = pair!.slice(0, i).trim();
			const value = pair!.slice(i + 1).trim();
			const jar = this.jar.get(host) ?? new Map();
			this.jar.set(host, jar);
			if (attrs.some((a) => /^\s*max-age=0\s*$/i.test(a)) || value === '') jar.delete(name);
			else jar.set(name, value);
		}
	}

	request(
		url: string,
		opts: { method?: string; headers?: Record<string, string>; body?: string | Buffer; json?: unknown; form?: Record<string, string>; origin?: string | null } = {}
	): Promise<Res> {
		const u = new URL(url);
		const method = opts.method ?? (opts.json !== undefined || opts.form ? 'POST' : 'GET');
		const headers: Record<string, string> = { 'user-agent': 'whc-test', ...opts.headers };
		let body = opts.body;
		if (opts.json !== undefined) {
			body = JSON.stringify(opts.json);
			headers['content-type'] = 'application/json';
		}
		if (opts.form) {
			body = new URLSearchParams(opts.form).toString();
			headers['content-type'] = 'application/x-www-form-urlencoded';
		}
		if (method !== 'GET' && method !== 'HEAD' && opts.origin !== null) headers.origin = opts.origin ?? u.origin;
		const cookie = this.cookieHeader(u.hostname);
		if (cookie) headers.cookie = cookie;
		if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
		const mod = u.protocol === 'https:' ? https : http;
		const send = (again: boolean): Promise<Res> => new Promise((resolve, reject) => {
			const req = mod.request(u, { method, headers, lookup: this.lookup }, (res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () => {
					this.store(u.hostname, res.headers['set-cookie']);
					const b = Buffer.concat(chunks);
					const location = res.headers.location ? new URL(res.headers.location, u).toString() : undefined;
					resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b, text: b.toString('utf8'), location });
				});
				res.on('error', reject);
			});
			// A kept-alive socket the server closed as idle while a test held the event loop (a PGlite
			// migration, say) resets as it is reused: the server never read the request, so send it once
			// more on a fresh one (Node's http docs, "request.reusedSocket").
			req.on('error', (error: NodeJS.ErrnoException) => (again && req.reusedSocket && error.code === 'ECONNRESET' ? send(false).then(resolve, reject) : reject(error)));
			req.end(body);
		});
		return send(true);
	}

	/** GETs, following redirects. */
	async follow(url: string, max = 8): Promise<Res & { url: string }> {
		let r = await this.request(url);
		while (r.location && max-- > 0 && r.status >= 300 && r.status < 400) {
			url = r.location;
			r = await this.request(url);
		}
		return { ...r, url };
	}

	websocket(url: string, protocols: string[], origin: string): WebSocket {
		const u = new URL(url);
		const headers: Record<string, string> = {};
		const cookie = this.cookieHeader(u.hostname);
		if (cookie) headers.cookie = cookie;
		return new WebSocket(url, protocols, { headers, origin, lookup: this.lookup } as never);
	}

	/** JSON POST that returns the parsed body, failing loudly. */
	async postJson(url: string, json: unknown): Promise<any> {
		const r = await this.request(url, { json });
		if (r.status !== 200) throw new Error(`${url}: ${r.status} ${r.text}`);
		return JSON.parse(r.text);
	}
}

// ---- a fake Wheelhouse: the same Host and Origin checks as the real one ----

export interface Seen {
	method: string;
	path: string;
	headers: http.IncomingHttpHeaders;
	bodyLength: number;
}

export async function fakeWheelhouse() {
	const seen: Seen[] = [];
	let port = 0;
	const server = http.createServer(async (req, res) => {
		let bodyLength = 0;
		for await (const c of req) bodyLength += (c as Buffer).length;
		seen.push({ method: req.method!, path: req.url!, headers: req.headers, bodyLength });
		if (req.headers.host !== `127.0.0.1:${port}`) {
			res.writeHead(403);
			return res.end('bad host');
		}
		if (req.method !== 'GET' && req.headers.origin !== `http://127.0.0.1:${port}`) {
			res.writeHead(403);
			return res.end('bad origin');
		}
		const url = new URL(req.url!, 'http://x');
		if (url.pathname === '/big') {
			const size = Number(url.searchParams.get('size') ?? 2 * 1024 * 1024);
			res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': size });
			const chunk = Buffer.alloc(16 * 1024, 7);
			let left = size;
			const pump = () => {
				while (left > 0) {
					const n = Math.min(left, chunk.length);
					left -= n;
					if (!res.write(chunk.subarray(0, n))) return res.once('drain', pump);
				}
				res.end();
			};
			return pump();
		}
		if (url.pathname === '/sse') {
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			res.write('data: one\n\n');
			setTimeout(() => res.end('data: two\n\n'), 50);
			return;
		}
		if (url.pathname === '/redirect') {
			res.writeHead(302, { location: `http://127.0.0.1:${port}/landed` });
			return res.end();
		}
		if (url.pathname === '/cookie') {
			res.writeHead(200, { 'set-cookie': ['wh=1; Domain=example.net; Path=/', '__Host-whc_relay=evil; Path=/; Secure'] });
			return res.end('ok');
		}
		res.writeHead(200, { 'content-type': 'application/json' });
		res.end(JSON.stringify({ method: req.method, path: req.url, bodyLength }));
	});
	const wss = new WebSocketServer({
		noServer: true,
		handleProtocols: (protocols) => (protocols.has('wheelhouse.terminal.v1') ? 'wheelhouse.terminal.v1' : false)
	});
	server.on('upgrade', (req, socket, head) => {
		if (req.headers.origin !== `http://127.0.0.1:${port}` || req.headers.host !== `127.0.0.1:${port}`) {
			socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
			return;
		}
		seen.push({ method: 'WS', path: req.url!, headers: req.headers, bodyLength: 0 });
		wss.handleUpgrade(req, socket, head, (ws) => {
			ws.on('message', (data, isBinary) => {
				if (!isBinary && data.toString() === 'close-me') return ws.close(4000, 'asked to');
				ws.send(data, { binary: isBinary });
			});
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	port = (server.address() as net.AddressInfo).port;
	return {
		port,
		url: `http://127.0.0.1:${port}`,
		seen,
		close: () => {
			for (const c of wss.clients) c.terminate();
			server.closeAllConnections();
			return new Promise<void>((r) => server.close(() => r()));
		}
	};
}

/** A dev server standing in for a task preview. */
export async function fakePreview() {
	const server = http.createServer((req, res) => {
		res.writeHead(200, { 'content-type': 'text/plain' });
		res.end(`preview ${req.url} host=${req.headers.host}`);
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	const port = (server.address() as net.AddressInfo).port;
	return {
		port,
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((r) => server.close(() => r()));
		}
	};
}

export async function freePort(): Promise<number> {
	const s = net.createServer();
	await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()));
	const port = (s.address() as net.AddressInfo).port;
	await new Promise<void>((r) => s.close(() => r()));
	return port;
}

export function once<T = unknown>(emitter: { once(ev: string, cb: (...a: any[]) => void): unknown }, ev: string): Promise<T[]> {
	return new Promise((resolve) => emitter.once(ev, (...a: T[]) => resolve(a)));
}

// ---- a fake GitHub: the OAuth App web flow with PKCE, /user, and token revocation ----

export interface FakeGithubUser {
	id: number;
	login: string;
	name: string;
}

export interface FakeGithub {
	url: string;
	/** The gateway's environment for signing in with this GitHub. */
	env: Record<string, string>;
	users: Map<string, FakeGithubUser>;
	/** Live tokens, to the login they belong to. */
	tokens: Map<string, string>;
	revoked: string[];
	/** Every token given, live or revoked since, latest last, with the scopes GitHub granted it. */
	issued: { token: string; login: string; scopes: string }[];
	/** The scopes each authorize asked for, latest last. */
	scopes: string[];
	/** Verified email addresses GET /user/emails reports for a login; none until a test sets some. */
	emails: Map<string, string[]>;
	/** Signs a browser in to this GitHub as `login`: authorize sends it straight back, as GitHub does once the app is authorized. */
	signInAs(browser: Browser, login: string): void;
	close(): Promise<void>;
}

export async function fakeGithub(): Promise<FakeGithub> {
	const clientId = 'Iv1.fakeclientid';
	const clientSecret = 'fake-client-secret-0123456789';
	const users = new Map<string, FakeGithubUser>();
	const tokens = new Map<string, string>();
	const emails = new Map<string, string[]>();
	const codes = new Map<string, { login: string; challenge: string; redirect: string; scope: string }>();
	const revoked: string[] = [];
	const issued: { token: string; login: string; scopes: string }[] = [];
	const scopes: string[] = [];
	const user = (login: string) => {
		let u = users.get(login);
		if (!u) users.set(login, (u = { id: 1000 + users.size, login, name: `${login[0]!.toUpperCase()}${login.slice(1)}` }));
		return u;
	};
	const body = async (req: http.IncomingMessage) => {
		let text = '';
		for await (const c of req) text += c;
		return text ? JSON.parse(text) : {};
	};
	const json = (res: http.ServerResponse, status: number, v: unknown) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(JSON.stringify(v));
	};
	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url!, 'http://x');
		if (req.method === 'GET' && url.pathname === '/login/oauth/authorize') {
			const q = url.searchParams;
			const login = /(?:^|; )gh_login=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
			const back = new URL(q.get('redirect_uri')!);
			back.searchParams.set('state', q.get('state') ?? '');
			scopes.push(q.get('scope') ?? '');
			if (q.get('client_id') !== clientId || q.get('code_challenge_method') !== 'S256' || !login) back.searchParams.set('error', 'access_denied');
			else {
				const code = crypto.randomBytes(10).toString('hex');
				codes.set(code, { login, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, scope: q.get('scope') ?? '' });
				back.searchParams.set('code', code);
			}
			res.writeHead(302, { location: back.href });
			return res.end();
		}
		if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
			const b = await body(req);
			const c = codes.get(b.code);
			codes.delete(b.code);
			const verified = c && crypto.createHash('sha256').update(String(b.code_verifier)).digest('base64url') === c.challenge;
			if (b.client_id !== clientId || b.client_secret !== clientSecret || !c || !verified || b.redirect_uri !== c.redirect) {
				return json(res, 200, { error: 'bad_verification_code' });
			}
			const token = `gho_${crypto.randomBytes(18).toString('hex')}`;
			tokens.set(token, c.login);
			// The token gets the scopes this authorize asked for, comma-separated as GitHub sends them.
			const scope = c.scope.split(' ').filter(Boolean).join(',');
			issued.push({ token, login: c.login, scopes: scope });
			return json(res, 200, { access_token: token, token_type: 'bearer', scope });
		}
		if (req.method === 'GET' && url.pathname === '/user') {
			const login = tokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
			return login ? json(res, 200, user(login)) : json(res, 401, { message: 'Bad credentials' });
		}
		if (req.method === 'GET' && url.pathname === '/user/emails') {
			const login = tokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
			if (!login) return json(res, 401, { message: 'Bad credentials' });
			return json(res, 200, (emails.get(login) ?? []).map((email) => ({ email, primary: true, verified: true })));
		}
		if (req.method === 'DELETE' && url.pathname === `/applications/${clientId}/token`) {
			if (req.headers.authorization !== `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`) return json(res, 401, {});
			const { access_token } = await body(req);
			if (!tokens.delete(access_token)) return json(res, 404, {});
			revoked.push(access_token);
			res.writeHead(204);
			return res.end();
		}
		json(res, 404, { message: 'Not Found' });
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	server.unref();
	const url = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
	return {
		url,
		env: { WHC_GITHUB_CLIENT_ID: clientId, WHC_GITHUB_CLIENT_SECRET: clientSecret, WHC_GITHUB_URL: url, WHC_GITHUB_API: url },
		users,
		tokens,
		revoked,
		issued,
		scopes,
		emails,
		signInAs(browser, login) {
			user(login);
			browser.jar.set('127.0.0.1', new Map([['gh_login', login]]));
		},
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((r) => server.close(() => r()));
		}
	};
}

let sharedGithub: Promise<FakeGithub> | undefined;
/** One fake GitHub for a whole test file. */
export function github(): Promise<FakeGithub> {
	return (sharedGithub ??= fakeGithub());
}

// ---- a fake OpenID Connect provider: discovery, the code flow with PKCE, RS256 ID tokens ----

export interface FakeOidcUser {
	sub: string;
	email?: string;
	email_verified?: boolean | string;
	name?: string;
}

export interface FakeOidc {
	/** The issuer: an http loopback origin, as a development provider is. */
	issuer: string;
	clientId: string;
	clientSecret: string;
	/** The control plane's environment for signing in with this provider. */
	env: Record<string, string>;
	users: Map<string, FakeOidcUser>;
	/** Each authorize request's query, latest last. */
	authorizes: URLSearchParams[];
	/** How each token request authenticated the client, latest last. */
	clientAuth: string[];
	/** Changes the next ID token's claims or header before it is signed (or replaces the token). */
	tamper?: (claims: Record<string, unknown>, header: Record<string, unknown>) => string | void;
	/** Leaves the email out of ID tokens, giving it only from userinfo. */
	emailOnlyFromUserinfo: boolean;
	/** Replaces the signing key, under a new key id. */
	rotateKey(): void;
	/** Signs `claims` with the current key, or with `key` under `kid`. */
	sign(claims: Record<string, unknown>, header?: Record<string, unknown>, key?: crypto.KeyObject): string;
	/** Signs a browser in to this provider as `login`: authorize sends it straight back. */
	signInAs(browser: Browser, login: string, user?: Partial<FakeOidcUser>): void;
	close(): Promise<void>;
}

export async function fakeOidc(): Promise<FakeOidc> {
	const clientId = 'wheelhouse-gateway';
	const clientSecret = 'fake-oidc-secret-0123456789';
	const users = new Map<string, FakeOidcUser>();
	const codes = new Map<string, { login: string; challenge: string; redirect: string; nonce: string }>();
	const accessTokens = new Map<string, string>();
	const authorizes: URLSearchParams[] = [];
	const clientAuth: string[] = [];
	let key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
	let kid = 'k1';
	const json = (res: http.ServerResponse, status: number, v: unknown) => {
		res.writeHead(status, { 'content-type': 'application/json' });
		res.end(JSON.stringify(v));
	};
	const sign = (claims: Record<string, unknown>, header: Record<string, unknown> = {}, signer = key.privateKey) => {
		const part = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
		const data = `${part({ alg: 'RS256', typ: 'JWT', kid, ...header })}.${part(claims)}`;
		return `${data}.${crypto.sign('sha256', Buffer.from(data), signer).toString('base64url')}`;
	};
	let issuer = '';
	const fake: FakeOidc = {
		issuer: '',
		clientId,
		clientSecret,
		env: {},
		users,
		authorizes,
		clientAuth,
		emailOnlyFromUserinfo: false,
		rotateKey() {
			key = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
			kid = `k${Number(kid.slice(1)) + 1}`;
		},
		sign,
		signInAs(browser, login, user = {}) {
			if (!users.has(login)) users.set(login, { sub: `sub-${login}`, email: `${login}@example.net`, email_verified: true, name: login, ...user });
			else Object.assign(users.get(login)!, user);
			const jar = browser.jar.get('127.0.0.1') ?? new Map<string, string>();
			jar.set('oidc_login', login);
			browser.jar.set('127.0.0.1', jar);
		},
		close: () => {
			server.closeAllConnections();
			return new Promise<void>((r) => server.close(() => r()));
		}
	};
	const server = http.createServer(async (req, res) => {
		const url = new URL(req.url!, 'http://x');
		if (url.pathname === '/.well-known/openid-configuration') {
			return json(res, 200, {
				issuer,
				authorization_endpoint: `${issuer}/authorize`,
				token_endpoint: `${issuer}/token`,
				jwks_uri: `${issuer}/jwks`,
				userinfo_endpoint: `${issuer}/userinfo`,
				token_endpoint_auth_methods_supported: ['client_secret_basic']
			});
		}
		if (url.pathname === '/jwks') return json(res, 200, { keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' }] });
		if (url.pathname === '/authorize') {
			const q = url.searchParams;
			authorizes.push(q);
			const login = /(?:^|; )oidc_login=([^;]+)/.exec(req.headers.cookie ?? '')?.[1];
			const back = new URL(q.get('redirect_uri')!);
			back.searchParams.set('state', q.get('state') ?? '');
			const ok = q.get('client_id') === clientId && q.get('response_type') === 'code' && q.get('code_challenge_method') === 'S256' && q.get('scope')?.split(' ').includes('openid');
			if (!ok || !login || !users.has(login)) back.searchParams.set('error', 'access_denied');
			else {
				const code = crypto.randomBytes(10).toString('hex');
				codes.set(code, { login, challenge: q.get('code_challenge')!, redirect: q.get('redirect_uri')!, nonce: q.get('nonce') ?? '' });
				back.searchParams.set('code', code);
			}
			res.writeHead(302, { location: back.href });
			return res.end();
		}
		if (req.method === 'POST' && url.pathname === '/token') {
			let text = '';
			for await (const c of req) text += c;
			const b = new URLSearchParams(text);
			const basic = Buffer.from(String(req.headers.authorization ?? '').replace(/^Basic /, ''), 'base64').toString();
			clientAuth.push(req.headers.authorization ? 'basic' : b.get('client_secret') ? 'post' : 'none');
			const c = codes.get(b.get('code') ?? '');
			codes.delete(b.get('code') ?? '');
			const verified = c && crypto.createHash('sha256').update(b.get('code_verifier') ?? '').digest('base64url') === c.challenge;
			if (basic !== `${clientId}:${clientSecret}` || !c || !verified || b.get('redirect_uri') !== c.redirect || b.get('grant_type') !== 'authorization_code') {
				return json(res, 400, { error: 'invalid_grant' });
			}
			const u = users.get(c.login)!;
			const now = Math.floor(Date.now() / 1000);
			const claims: Record<string, unknown> = { iss: issuer, aud: clientId, sub: u.sub, iat: now, exp: now + 300, nonce: c.nonce, name: u.name };
			if (!fake.emailOnlyFromUserinfo) Object.assign(claims, { email: u.email, email_verified: u.email_verified });
			const header: Record<string, unknown> = {};
			const replaced = fake.tamper?.(claims, header);
			fake.tamper = undefined;
			const accessToken = crypto.randomBytes(16).toString('hex');
			accessTokens.set(accessToken, c.login);
			return json(res, 200, { access_token: accessToken, token_type: 'Bearer', id_token: replaced ?? sign(claims, header) });
		}
		if (url.pathname === '/userinfo') {
			const login = accessTokens.get(String(req.headers.authorization ?? '').replace(/^Bearer /, ''));
			const u = login ? users.get(login) : undefined;
			return u ? json(res, 200, { sub: u.sub, email: u.email, email_verified: u.email_verified, name: u.name }) : json(res, 401, {});
		}
		json(res, 404, {});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
	server.unref();
	issuer = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
	fake.issuer = issuer;
	fake.env = { WHC_OIDC_ISSUER: issuer, WHC_OIDC_CLIENT_ID: clientId, WHC_OIDC_CLIENT_SECRET: clientSecret, WHC_OIDC_NAME: 'Example SSO' };
	return fake;
}

/**
 * Connects each of these ships to every organisation fleet its person is in, as ticking them all on its
 * pairing's approval would (docs/design.md, "Machines as grants"): for a ship made before its person
 * joined the fleets it is to serve.
 */
export async function connectShips(store: Store, deviceIds: string[]): Promise<void> {
	for (const id of deviceIds) {
		const device = (await store.getDevice(id))!;
		for (const org of await store.orgsOf(device.user_id)) if (org.kind === 'company') await store.grants.connect(org.id, [id], device.user_id);
	}
}
