import {
	createHash,
	createPublicKey,
	generateKeyPairSync,
	randomBytes,
	randomUUID,
	sign,
	verify,
	type KeyObject
} from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';

/**
 * A Wheelhouse Cloud gateway for tests, speaking the connector protocol
 * (wheelhouse-cloud docs/protocol.md, version 2, or 1 when a test sets
 * `protocol`) on loopback: pairing that a test approves with the captain's
 * passkeys, the device socket with a real signature check, sessions the test
 * opens (signed by a passkey, or not, as a compromised gateway would), and
 * streams the test opens as if a browser had asked. It checks what a real
 * gateway would (the credit window, frames for unknown streams) and records it.
 *
 * With `protocol` 3 and `sealedOrigin` set it also takes the `sealed-origin`
 * feature (§12) from a connector that signs protocol 3: it names the
 * machine's label in `ready`, answers `cert.request` with `issue`, and carries
 * a browser's TLS connection to one of the machine's names as a `tls` stream
 * (`openTls`), reading none of it.
 */

const SPKI = Buffer.from('302a300506032b6570032100', 'hex');
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function fingerprintOf(publicKey: string): string {
	const d = createHash('sha256')
		.update(Buffer.from(publicKey, 'base64url'))
		.digest()
		.subarray(0, 10);
	let bits = 0;
	let value = 0;
	let out = '';
	for (const b of d) {
		value = (value << 8) | b;
		bits += 8;
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	return out.match(/.{4}/g)!.join('-');
}

function verified(publicKey: string, message: string, sig: string): boolean {
	try {
		const key = createPublicKey({
			key: Buffer.concat([SPKI, Buffer.from(publicKey, 'base64url')]),
			format: 'der',
			type: 'spki'
		});
		return verify(null, Buffer.from(message, 'utf8'), key, Buffer.from(sig, 'base64url'));
	} catch {
		return false;
	}
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();

/** The DER of a PEM block. */
const derOf = (pem: string) =>
	Buffer.from(pem.replace(/-----[^-]+-----/g, '').replace(/\s+/g, ''), 'base64');

/** What a browser's navigator.credentials.get() returns, as JSON. */
export interface Assertion {
	id: string;
	type: 'public-key';
	response: { clientDataJSON: string; authenticatorData: string; signature: string };
}

/** One of the captain's passkeys, held in software, that signs as a browser would. */
export class SoftPasskey {
	readonly id = randomBytes(16).toString('base64url');
	readonly publicKey: string;
	private key: KeyObject;

	constructor(
		readonly name: string,
		readonly alg: -7 | -8 | -257 = -7
	) {
		const pair =
			alg === -7
				? generateKeyPairSync('ec', { namedCurve: 'P-256' })
				: alg === -8
					? generateKeyPairSync('ed25519')
					: generateKeyPairSync('rsa', { modulusLength: 2048 });
		this.key = pair.privateKey;
		this.publicKey = pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
	}

	/** As the gateway hands it to a machine to pin (§2.1). */
	get pin() {
		return { id: this.id, publicKey: this.publicKey, alg: this.alg, name: this.name };
	}

	/**
	 * Sign `challenge` at `origin` (its host name the RP ID), the user present
	 * and verified; `tamper` changes what is signed, as a forger might.
	 */
	sign(
		challenge: string,
		origin: string,
		tamper: {
			flags?: number;
			origin?: string;
			rpId?: string;
			type?: string;
			crossOrigin?: boolean;
		} = {}
	): Assertion {
		const rpId = tamper.rpId ?? new URL(origin).hostname;
		const authData = Buffer.concat([
			sha256(rpId),
			Buffer.from([tamper.flags ?? 0x05]),
			Buffer.alloc(4)
		]);
		const clientData = Buffer.from(
			JSON.stringify({
				type: tamper.type ?? 'webauthn.get',
				challenge,
				origin: tamper.origin ?? origin,
				crossOrigin: tamper.crossOrigin ?? false
			})
		);
		const signed = Buffer.concat([authData, sha256(clientData)]);
		const signature = sign(this.alg === -8 ? null : 'sha256', signed, this.key);
		return {
			id: this.id,
			type: 'public-key',
			response: {
				clientDataJSON: clientData.toString('base64url'),
				authenticatorData: authData.toString('base64url'),
				signature: signature.toString('base64url')
			}
		};
	}
}

export interface Pairing {
	id: string;
	publicKey: string;
	name: string;
	platform: string;
	code: string;
	status: 'pending' | 'approved' | 'denied' | 'expired';
	deviceId: string | null;
	/** The challenge the approval signs (version 2), or null. */
	pinChallenge: string | null;
	/** What the approved poll hands over to pin. */
	pins: { passkeys: unknown[]; assertion: unknown } | null;
}

/** What a session's opening, or a pins update, came to (§6.6). */
export interface Signed {
	/** The machine's challenge, or null when it issued none. */
	challenge: string | null;
	credentials: string[];
	error?: string;
	ok: boolean;
	reason?: string;
	/** The change of pins waits for the captain's approval on the machine. */
	pending?: boolean;
}

export const LIMITS = {
	maxStreams: 256,
	window: 64 * 1024,
	maxFrame: 16 * 1024,
	maxBody: 1024 * 1024,
	maxWsMessage: 256 * 1024
};

/** A `tls` stream's window (§12.3), sent only to a connector the gateway took `sealed-origin` from. */
export const TLS_WINDOW = 128 * 1024;

/** A browser's TLS connection to the machine, as the gateway carries it (§12.3). */
export interface TlsStream {
	id: number;
	/** The browser's side: what is written goes to the machine, what it sends comes out. */
	socket: Duplex;
	/** Resolves true once the machine accepts, false once it resets. */
	accepted: Promise<boolean>;
	reset: { code: string; message?: string } | null;
	/** The most bytes ever outstanding (sent by the machine, not credited) on the stream. */
	maxOutstanding: number;
}

export const RELAY = {
	sessionId: '7b0c1d2e-0000-4000-8000-000000000001',
	user: { id: 'u-1', name: 'Captain' },
	origin: 'https://abcdefghijklmnopqrst.cloud.test',
	previewOrigin: 'https://abcdefghijklmnopqrst-p{port}.cloud.test'
};

export interface HttpAnswer {
	status: number;
	headers: [string, string][];
	body: Buffer;
	/** The most payload bytes ever outstanding (sent, not credited) on the stream. */
	maxOutstanding: number;
	reset: { code: string; message?: string; status?: number } | null;
}

export interface WsStream {
	accepted: { protocol: string | null } | null;
	reset: { code: string; status?: number } | null;
	messages: { binary: boolean; data: Buffer }[];
	closed: { code: number; reason: string } | null;
	send(data: string | Buffer): void;
	close(code?: number, reason?: string): void;
	/** Resolves once accepted or reset. */
	ready: Promise<void>;
	next(n?: number): Promise<void>;
}

export class DeviceSocket {
	private nextId = 1;
	/** Waiting for the machine's answer, by reply type and session id or ref. */
	private answers = new Map<string, (m: Record<string, unknown>) => void>();
	private http = new Map<number, { answer: HttpAnswer; outstanding: number; done: () => void }>();
	private ws = new Map<number, WsStream & { notify: () => void }>();
	private tls = new Map<
		number,
		TlsStream & {
			settle: (ok: boolean) => void;
			out: number;
			outstanding: number;
			wake: () => void;
		}
	>();
	readonly controls: Record<string, unknown>[] = [];
	closedWith: number | null = null;
	pongs = 0;
	/** Hold credits back (to test the connector's window), or give them at once. */
	holdCredit = false;
	private held = new Map<number, number>();

	constructor(
		readonly ws_: WebSocket,
		readonly deviceId: string,
		/** The version agreed in `ready`. */
		readonly protocol = 2,
		/** The gateway's origin, where the browser signs. */
		readonly origin = '',
		/** Answers the machine's `cert.request` with a PEM chain, or null to refuse it. */
		readonly issue: ((req: { csr: string; sig: string }) => Promise<string | null>) | null = null
	) {
		ws_.on('message', (data: Buffer, binary: boolean) =>
			binary ? this.frame(data) : this.control(data)
		);
		ws_.on('close', (code) => (this.closedWith = code));
	}

	/** Request body bytes sent per stream and not credited yet. */
	private sentOut = new Map<number, number>();
	private credits: (() => void)[] = [];

	/** Send a request body as a gateway does: frames only while the window has room (§6.1). */
	private async upload(id: number, body: Buffer) {
		this.sentOut.set(id, 0);
		for (let at = 0; at < body.length; at += LIMITS.maxFrame) {
			while ((this.sentOut.get(id) ?? 0) >= LIMITS.window) {
				await new Promise<void>((r) => this.credits.push(r));
			}
			const piece = body.subarray(at, at + LIMITS.maxFrame);
			this.sentOut.set(id, (this.sentOut.get(id) ?? 0) + piece.length);
			this.sendFrame(1, id, piece);
		}
		this.send({ t: 'req.end', id });
	}

	private control(data: Buffer) {
		const m = JSON.parse(data.toString('utf8')) as Record<string, unknown> & { id: number };
		this.controls.push(m);
		if (m.t === 'pong') this.pongs++;
		const key = `${String(m.t)}:${String(m.sessionId ?? m.ref)}`;
		const answer = this.answers.get(key);
		if (answer) {
			this.answers.delete(key);
			answer(m);
		}
		if (m.t === 'cert.request') void this.certificate(m);
		const t = this.tls.get(m.id);
		if (t) {
			if (m.t === 'tcp.accept') t.settle(true);
			else if (m.t === 'tcp.end') t.socket.push(null);
			else if (m.t === 'credit') {
				t.out -= m.bytes as number;
				t.wake();
			} else if (m.t === 'reset') {
				t.reset = m as never;
				this.tls.delete(m.id);
				t.settle(false);
				t.socket.destroy();
			}
		}
		if (m.t === 'credit' && this.sentOut.has(m.id)) {
			this.sentOut.set(m.id, this.sentOut.get(m.id)! - (m.bytes as number));
			for (const w of this.credits.splice(0)) w();
		}
		const h = this.http.get(m.id);
		if (h) {
			if (m.t === 'res') {
				h.answer.status = m.status as number;
				h.answer.headers = m.headers as [string, string][];
			} else if (m.t === 'res.end') {
				this.http.delete(m.id);
				h.done();
			} else if (m.t === 'reset') {
				h.answer.reset = m as never;
				this.http.delete(m.id);
				h.done();
			}
		}
		const w = this.ws.get(m.id);
		if (w) {
			if (m.t === 'ws.accept') w.accepted = { protocol: (m.protocol as string | null) ?? null };
			else if (m.t === 'reset') {
				w.reset = m as never;
				this.ws.delete(m.id);
			} else if (m.t === 'ws.close') {
				w.closed = { code: m.code as number, reason: m.reason as string };
				this.ws.delete(m.id);
			}
			w.notify();
		}
	}

	private frame(data: Buffer) {
		const kind = data[0];
		const id = data.readUInt32BE(1);
		const payload = data.subarray(5);
		const t = this.tls.get(id);
		if (t && kind === 1) {
			t.outstanding += payload.length;
			t.maxOutstanding = Math.max(t.maxOutstanding, t.outstanding);
			t.socket.push(Buffer.from(payload));
			this.credit(id, payload.length, () => (t.outstanding -= payload.length));
			return;
		}
		const h = this.http.get(id);
		if (h && kind === 1) {
			h.answer.body = Buffer.concat([h.answer.body, payload]);
			h.outstanding += payload.length;
			h.answer.maxOutstanding = Math.max(h.answer.maxOutstanding, h.outstanding);
			this.credit(id, payload.length, () => (h.outstanding -= payload.length));
			return;
		}
		const w = this.ws.get(id);
		if (w && (kind === 2 || kind === 3)) {
			w.messages.push({ binary: kind === 3, data: Buffer.from(payload) });
			this.credit(id, payload.length);
			w.notify();
		}
	}

	private credit(id: number, n: number, after?: () => void) {
		if (this.holdCredit) {
			this.held.set(id, (this.held.get(id) ?? 0) + n);
			if (after) this.afters.push(after);
			return;
		}
		after?.();
		this.send({ t: 'credit', id, bytes: n });
	}
	private afters: (() => void)[] = [];

	/** Give back every credit held so far. */
	release() {
		this.holdCredit = false;
		for (const a of this.afters.splice(0)) a();
		for (const [id, n] of this.held) this.send({ t: 'credit', id, bytes: n });
		this.held.clear();
	}

	send(m: Record<string, unknown>) {
		this.ws_.send(JSON.stringify(m));
	}

	sendFrame(kind: number, id: number, payload: Buffer) {
		const head = Buffer.alloc(5);
		head[0] = kind;
		head.writeUInt32BE(id, 1);
		this.ws_.send(Buffer.concat([head, payload]), { binary: true });
	}

	ping() {
		this.send({ t: 'ping', ts: Date.now() });
	}

	/** Send a control message and wait for the machine's answer of type `reply` about the same id. */
	ask(msg: Record<string, unknown>, reply: string, ms = 3000): Promise<Record<string, unknown>> {
		const key = `${reply}:${String(msg.sessionId ?? msg.ref)}`;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.answers.delete(key);
				reject(new Error(`no ${reply} from the machine`));
			}, ms);
			this.answers.set(key, (m) => {
				clearTimeout(timer);
				resolve(m);
			});
			this.send(msg);
		});
	}

	/** The relay context of one session, for requests and sockets in it. */
	relayFor(sessionId: string) {
		return { ...RELAY, sessionId };
	}

	/**
	 * Open a relay session as the gateway does when the captain opens the
	 * machine (§6.6): ask the machine for a challenge, have `signer` sign it
	 * (a passkey, or anything a forger hands over), and ask it to verify.
	 */
	async openSession(
		signer: SoftPasskey | ((challenge: string) => unknown) | null,
		sessionId: string = randomUUID()
	): Promise<Signed & { sessionId: string; assertion: unknown }> {
		const c = await this.ask({ t: 'session.challenge', sessionId }, 'session.challenge');
		const challenge = typeof c.challenge === 'string' ? c.challenge : null;
		const assertion =
			signer instanceof SoftPasskey
				? signer.sign(challenge ?? '', this.origin)
				: signer
					? signer(challenge ?? '')
					: undefined;
		const v = await this.verifySession(sessionId, assertion);
		return {
			sessionId,
			assertion,
			challenge,
			credentials: (c.credentials as string[]) ?? [],
			...(c.error ? { error: String(c.error) } : {}),
			ok: v.ok === true,
			...(typeof v.reason === 'string' ? { reason: v.reason } : {})
		};
	}

	/** Hand the machine a signature for a session, as `session.verify` does. */
	verifySession(sessionId: string, assertion: unknown) {
		return this.ask({ t: 'session.verify', sessionId, assertion }, 'session.verified');
	}

	/** The sessions the machine said it no longer serves (`session.expired`, §6.6), in order. */
	get expired(): string[] {
		return this.controls.filter((m) => m.t === 'session.expired').map((m) => String(m.sessionId));
	}

	/** The relay session ended (§6.6). */
	endSession(sessionId: string) {
		this.send({ t: 'session.end', sessionId });
	}

	/** Change the machine's pins to `passkeys`, signed by `signer` (§6.6, "Changing pins"). */
	async updatePins(
		passkeys: unknown[],
		signer: SoftPasskey | ((challenge: string) => unknown),
		ref: string = randomUUID()
	): Promise<Signed & { ref: string }> {
		const c = await this.ask({ t: 'pins.challenge', ref }, 'pins.challenge');
		const challenge = typeof c.challenge === 'string' ? c.challenge : null;
		const assertion =
			signer instanceof SoftPasskey
				? signer.sign(challenge ?? '', this.origin)
				: signer(challenge ?? '');
		const u = await this.ask({ t: 'pins.update', ref, passkeys, assertion }, 'pins.updated');
		return {
			ref,
			challenge,
			credentials: (c.credentials as string[]) ?? [],
			ok: u.ok === true,
			...(typeof u.reason === 'string' ? { reason: u.reason } : {}),
			...(u.pending === true ? { pending: true } : {})
		};
	}

	/** The machine's `pins.decided` about the change `ref`, once it sends it. */
	decided(ref: string, ms = 3000): Promise<Record<string, unknown>> {
		const had = this.controls.find((m) => m.t === 'pins.decided' && m.ref === ref);
		if (had) return Promise.resolve(had);
		return new Promise((resolve, reject) => {
			const key = `pins.decided:${ref}`;
			const timer = setTimeout(() => {
				this.answers.delete(key);
				reject(new Error(`no pins.decided for ${ref}`));
			}, ms);
			this.answers.set(key, (m) => {
				clearTimeout(timer);
				resolve(m);
			});
		});
	}

	/** Relay one HTTP request, as a browser on the relay host would make it. */
	request(o: {
		method?: string;
		path: string;
		target?: { kind: 'app' } | { kind: 'port'; port: number };
		headers?: [string, string][];
		body?: Buffer;
		originChecked?: boolean;
		relay?: unknown;
		id?: number;
	}): Promise<HttpAnswer> & { id: number; answer: HttpAnswer } {
		const id = o.id ?? this.nextId++;
		const answer: HttpAnswer = {
			status: 0,
			headers: [],
			body: Buffer.alloc(0),
			maxOutstanding: 0,
			reset: null
		};
		const done = new Promise<HttpAnswer>((resolve) =>
			this.http.set(id, { answer, outstanding: 0, done: () => resolve(answer) })
		);
		this.send({
			t: 'req',
			id,
			target: o.target ?? { kind: 'app' },
			method: o.method ?? 'GET',
			path: o.path,
			headers: o.headers ?? [],
			body: !!o.body,
			originChecked: o.originChecked ?? false,
			relay: o.relay ?? RELAY
		});
		if (o.body) void this.upload(id, o.body);
		// The answer so far is readable while it streams (server-sent events never end).
		return Object.assign(done, { id, answer });
	}

	/** Relay one WebSocket, as a browser's upgrade on the relay host would. */
	socket(o: {
		path: string;
		protocols?: string[];
		headers?: [string, string][];
		target?: { kind: 'app' } | { kind: 'port'; port: number };
		originChecked?: boolean;
		relay?: unknown;
	}): WsStream {
		const id = this.nextId++;
		let wake: () => void = () => {};
		let changed = new Promise<void>((r) => (wake = r));
		const stream: WsStream & { notify: () => void } = {
			accepted: null,
			reset: null,
			messages: [],
			closed: null,
			send: (data) =>
				this.sendFrame(
					typeof data === 'string' ? 2 : 3,
					id,
					typeof data === 'string' ? Buffer.from(data) : data
				),
			close: (code = 1000, reason = '') => this.send({ t: 'ws.close', id, code, reason }),
			ready: Promise.resolve(),
			next: async (n = 1) => {
				while (stream.messages.length < n && !stream.closed && !stream.reset) await changed;
			},
			notify: () => {
				wake();
				changed = new Promise<void>((r) => (wake = r));
			}
		};
		stream.ready = (async () => {
			while (!stream.accepted && !stream.reset) await changed;
		})();
		this.ws.set(id, stream);
		this.send({
			t: 'ws',
			id,
			target: o.target ?? { kind: 'app' },
			path: o.path,
			headers: o.headers ?? [],
			protocols: o.protocols ?? [],
			originChecked: o.originChecked ?? false,
			relay: o.relay ?? RELAY
		});
		return stream;
	}

	/** §12.2: the machine's request for its origin certificate, answered as the gateway's CA does. */
	private async certificate(m: Record<string, unknown>) {
		const req = { csr: String(m.csr), sig: String(m.sig) };
		const chain = this.issue ? await this.issue(req).catch(() => null) : null;
		this.send(
			chain
				? { t: 'cert.issued', ref: m.ref, ok: true, chain }
				: { t: 'cert.issued', ref: m.ref, ok: false, reason: 'refused' }
		);
	}

	/**
	 * A browser's TLS connection to `host`, one of the machine's names (§12.3):
	 * the bytes go both ways unchanged under the stream's window, as the
	 * gateway's TLS listener carries them once it has read the SNI.
	 */
	openTls(host: string, ip = '203.0.113.7'): TlsStream {
		const id = this.nextId++;
		let settle: (ok: boolean) => void = () => {};
		const accepted = new Promise<boolean>((r) => (settle = r));
		let wake: () => void = () => {};
		const waitCredit = () => new Promise<void>((r) => (wake = r));
		const send = (m: Record<string, unknown>) => {
			if (this.ws_.readyState === this.ws_.OPEN) this.send(m);
		};
		const socket = new Duplex({
			read() {},
			write: (chunk: Buffer, _encoding, callback) => {
				void (async () => {
					if (!(await accepted)) return callback(new Error('the machine refused the connection'));
					for (let at = 0; at < chunk.length; at += LIMITS.maxFrame) {
						while (stream.out >= TLS_WINDOW && this.tls.has(id)) await waitCredit();
						if (!this.tls.has(id)) return callback(new Error('the stream ended'));
						const piece = chunk.subarray(at, at + LIMITS.maxFrame);
						stream.out += piece.length;
						this.sendFrame(1, id, piece);
					}
					callback();
				})();
			},
			final: (callback) => {
				if (this.tls.has(id)) send({ t: 'tcp.end', id });
				callback();
			},
			destroy: (err, callback) => {
				if (this.tls.delete(id)) send({ t: 'reset', id, code: 'cancelled' });
				callback(err);
			}
		});
		const stream = {
			id,
			socket,
			accepted,
			reset: null,
			maxOutstanding: 0,
			settle: (ok: boolean) => settle(ok),
			out: 0,
			outstanding: 0,
			wake: () => wake()
		};
		this.tls.set(id, stream);
		this.send({ t: 'tcp', id, target: { kind: 'tls', host }, client: { ip } });
		return stream;
	}

	/** The browser went away: the stream is cancelled. */
	cancel(id: number) {
		this.http.delete(id);
		this.send({ t: 'reset', id, code: 'cancelled' });
	}

	close(code: number) {
		this.ws_.close(code);
	}

	/** Sends `knowledge.access` with these grants (§6.13); returns its ref. */
	grantKnowledge(grants: Record<string, unknown>[]): string {
		const ref = randomBytes(8).toString('hex');
		this.send({ t: 'knowledge.access', ref, schema: 'fleetyard-knowledge.v1', grants });
		return ref;
	}
}

/** A knowledge grant (§6.13) for `team` on the gateway at `origin`, with `token`. */
export function knowledgeGrant(
	origin: string,
	team: string,
	token: string,
	o: { scopes?: string[]; now?: number; role?: string } = {}
): Record<string, unknown> {
	const now = o.now ?? Date.now();
	return {
		team: { slug: team, name: `${team} team`, role: o.role ?? 'member' },
		mcp: {
			url: `${origin}/v1/knowledge/mcp/${team}`,
			transport: 'streamable-http',
			headers: { authorization: `Bearer ${token}` }
		},
		tokenId: `id-${createHash('sha256').update(token).digest('hex').slice(0, 12)}`,
		scopes: o.scopes ?? ['knowledge:read', 'knowledge:write', 'ontology:propose'],
		issuedAt: now,
		expiresAt: now + 3_600_000,
		refreshAt: now + 1_800_000
	};
}

export class FakeGateway {
	readonly pairings = new Map<string, Pairing>();
	readonly devices = new Map<string, { publicKey: string; name: string; revoked: boolean }>();
	readonly unpaired: string[] = [];
	readonly connects: {
		deviceId: string;
		ok: boolean;
		protocolHeader: string | undefined;
		protocol?: unknown;
		pins?: unknown;
		features?: unknown;
		/** A protocol-3 connect signed the version it announced. */
		protocolSigned?: boolean;
		/** It named an encryption key its device key signed (§11.1). */
		e2eKeySigned?: boolean;
	}[] = [];
	/**
	 * Takes `sealed-origin` from a connector that signs protocol 3 (§12.7),
	 * naming this label; null for a gateway without the feature.
	 */
	sealedOrigin: { label: string } | null = null;
	/** Answers a machine's `cert.request` with a PEM chain (§12.2), or null to refuse it. */
	issue: ((csrPem: string) => Promise<string | null>) | null = null;
	/** The certificate requests machines sent, with whether their device key signed them. */
	readonly certRequests: { deviceId: string; csr: string; signed: boolean }[] = [];
	sockets: DeviceSocket[] = [];
	/** The highest version it speaks: 2, or 1 to act as a gateway from before verified sessions. */
	protocol = 2;
	/** The captain's passkeys on their account. */
	passkeys: SoftPasskey[] = [new SoftPasskey('MacBook Touch ID')];
	/** How an approval signs the machine's pin challenge; by default with the first passkey. */
	approvalSignature = (challenge: string): unknown => this.passkeys[0].sign(challenge, this.origin);
	/** What pair/start reports as the fingerprint; by default the real one. */
	lieAboutFingerprint = false;
	/** The page pair/start names for typing the code; a test can make it carry the code. */
	verificationUri = (_code: string) => `${this.origin}/pair`;
	/**
	 * One-time pairing keys handed out on the Connect a computer page, and what became of each:
	 * used (by the machine with `publicKey`, as `deviceId`), expired or cancelled.
	 */
	readonly pairingKeys = new Map<
		string,
		{
			used: boolean;
			expired?: boolean;
			cancelled?: boolean;
			publicKey?: string;
			deviceId?: string;
			name?: string;
		}
	>();
	/** The fleets pair/redeem says a key joined (one from a fleet invite's welcome page does). */
	redeemFleets: { id: string; slug: string; name: string }[] = [];
	/**
	 * Each ship's fleet document (§6.11), by device id, as `GET /v1/fleet` answers it; with
	 * none set the gateway has no fleets, answers 404 and never takes the `fleet` feature.
	 */
	fleet: ((deviceId: string) => Record<string, unknown>) | null = null;
	/** The signed fleet requests it answered, and how. */
	readonly fleetRequests: { deviceId: string; status: number }[] = [];
	/**
	 * Each ship's knowledge grants (§6.13), by device id, sent as `knowledge.access` right after
	 * `ready` to a connector that asks for `knowledge`; with none set it never takes the feature.
	 */
	knowledge: ((deviceId: string) => Record<string, unknown>[]) | null = null;
	/** Takes `comms` (§6.15) from a connector that asks for it; the test then speaks it on the socket. */
	comms = false;
	/** Takes `notify` beside `comms` from a connector that asks for both. */
	notify = false;
	private fleetNonces = new Set<string>();
	/**
	 * The dev portal's reads (§6.12), by the signing ship and the path with its query as signed;
	 * with none set every portal request is 404.
	 */
	portal: ((deviceId: string, pathAndQuery: string) => { status: number; body: unknown }) | null =
		null;
	/** The signed portal requests it answered, and how. */
	readonly portalRequests: { pathAndQuery: string; status: number }[] = [];
	private waiters: ((s: DeviceSocket) => void)[] = [];
	private wss = new WebSocketServer({ noServer: true });

	private constructor(
		private server: Server,
		readonly origin: string
	) {}

	/**
	 * Listening on 127.0.0.1, at an origin named `hostname`: `localhost` gives it
	 * a machine domain (§12.1, `m.localhost`) a browser's URL parser takes.
	 */
	static async start(hostname = '127.0.0.1'): Promise<FakeGateway> {
		const server = createServer();
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
		const a = server.address();
		const gw = new FakeGateway(
			server,
			`http://${hostname}:${typeof a === 'object' && a ? a.port : 0}`
		);
		server.on('request', (req, res) => void gw.http(req, res));
		server.on('upgrade', (req, socket, head) => {
			if (req.url !== '/v1/connect') return socket.destroy();
			gw.wss.handleUpgrade(req, socket, head, (ws) => gw.connect(ws, req));
		});
		return gw;
	}

	async stop() {
		for (const s of this.sockets) s.ws_.terminate();
		this.wss.close();
		await new Promise<void>((r) => this.server.close(() => r()));
		this.server.closeAllConnections();
	}

	/** The pairing the connector started, once it has. */
	async pending(): Promise<Pairing> {
		for (let i = 0; i < 200; i++) {
			const p = [...this.pairings.values()].find((x) => x.status === 'pending');
			if (p) return p;
			await new Promise((r) => setTimeout(r, 10));
		}
		throw new Error('no pairing started');
	}

	/** The captain typed the code and approved. */
	approve(code: string): string {
		const p = [...this.pairings.values()].find(
			(x) => x.code.replace('-', '') === code.replace('-', '').toUpperCase()
		);
		if (!p) throw new Error(`no pairing with code ${code}`);
		p.status = 'approved';
		p.deviceId = randomUUID();
		if (p.pinChallenge) {
			p.pins = {
				passkeys: this.passkeys.map((k) => k.pin),
				assertion: this.approvalSignature(p.pinChallenge)
			};
		}
		this.devices.set(p.deviceId, { publicKey: p.publicKey, name: p.name, revoked: false });
		return p.deviceId;
	}

	/**
	 * The captain signed in on the Connect a computer page with their passkey: a one-time
	 * pairing key (§3.7), whose sign-in signed its challenge (the pair-key tag and the SHA-256
	 * of the key). As Fleetyard does, making one cancels the keys not used yet.
	 */
	issuePairingKey(): string {
		for (const k of this.pairingKeys.values()) if (!k.used) k.cancelled = true;
		const key = `whpk_${randomBytes(24).toString('base64url')}`;
		this.pairingKeys.set(key, { used: false });
		return key;
	}

	/** The code ran out before anyone typed it. */
	expire(code: string) {
		for (const p of this.pairings.values()) if (p.code === code) p.status = 'expired';
	}

	/** The next authenticated device socket. */
	nextSocket(): Promise<DeviceSocket> {
		return new Promise((r) => this.waiters.push(r));
	}

	revoke(deviceId: string) {
		const d = this.devices.get(deviceId);
		if (d) d.revoked = true;
		for (const s of this.sockets) if (s.deviceId === deviceId) s.close(4403);
	}

	/** §6.11: the signing ship's own fleet document. */
	private fleetAnswer(req: IncomingMessage): { status: number; body: unknown } {
		if (!this.fleet) return { status: 404, body: { error: 'not_found' } };
		const h = (name: string) => {
			const v = req.headers[name];
			return typeof v === 'string' ? v : '';
		};
		const deviceId = h('x-whc-device');
		const ts = Number(h('x-whc-ts'));
		const nonce = h('x-whc-nonce');
		if (!deviceId || !Number.isSafeInteger(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce))
			return { status: 400, body: { error: 'bad_request' } };
		const d = this.devices.get(deviceId);
		if (!d || !verified(d.publicKey, `whc-fleet-v1\n${deviceId}\n${ts}\n${nonce}`, h('x-whc-sig')))
			return {
				status: 401,
				body: { error: 'unknown_device', message: 'This ship is not paired.' }
			};
		if (d.revoked)
			return {
				status: 403,
				body: { error: 'not_allowed', message: 'This ship was removed from its fleet. Join again.' }
			};
		if (Math.abs(Date.now() - ts) > 5 * 60_000 || this.fleetNonces.has(nonce))
			return { status: 400, body: { error: 'bad_request' } };
		this.fleetNonces.add(nonce);
		return { status: 200, body: this.fleet(deviceId) };
	}

	/** §6.12: a dev portal read, signed over its method, path with query and empty body. */
	private portalAnswer(req: IncomingMessage): { status: number; body: unknown } {
		const h = (name: string) => {
			const v = req.headers[name];
			return typeof v === 'string' ? v : '';
		};
		const deviceId = h('x-whc-device');
		const ts = Number(h('x-whc-ts'));
		const nonce = h('x-whc-nonce');
		const pathAndQuery = req.url ?? '';
		if (!deviceId || !Number.isSafeInteger(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce))
			return { status: 400, body: { error: 'bad_request' } };
		const empty = sha256('').toString('base64url');
		const message = `whc-portal-v1\n${deviceId}\n${ts}\n${nonce}\nGET\n${pathAndQuery}\n${empty}`;
		const d = this.devices.get(deviceId);
		if (!d || !verified(d.publicKey, message, h('x-whc-sig')))
			return { status: 401, body: { error: 'unknown_device', message: 'Not this request.' } };
		if (Math.abs(Date.now() - ts) > 5 * 60_000 || this.fleetNonces.has(nonce))
			return { status: 400, body: { error: 'bad_request' } };
		this.fleetNonces.add(nonce);
		return this.portal
			? this.portal(deviceId, pathAndQuery)
			: { status: 404, body: { error: 'not_found', message: 'There is nothing here.' } };
	}

	private async http(req: IncomingMessage, res: import('node:http').ServerResponse) {
		if (req.url?.startsWith('/v1/portal') && req.method === 'GET') {
			const { status, body } = this.portalAnswer(req);
			this.portalRequests.push({ pathAndQuery: req.url, status });
			res.writeHead(status, { 'content-type': 'application/json' });
			return res.end(JSON.stringify(body));
		}
		if (req.url === '/v1/fleet' && req.method === 'GET') {
			const { status, body } = this.fleetAnswer(req);
			this.fleetRequests.push({ deviceId: String(req.headers['x-whc-device'] ?? ''), status });
			res.writeHead(status, { 'content-type': 'application/json' });
			return res.end(JSON.stringify(body));
		}
		const chunks: Buffer[] = [];
		for await (const c of req) chunks.push(c as Buffer);
		const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<
			string,
			unknown
		>;
		const send = (status: number, v?: unknown) => {
			res.writeHead(status, { 'content-type': 'application/json' });
			res.end(v === undefined ? '' : JSON.stringify(v));
		};
		if (req.method !== 'POST') return send(405);
		if (req.url === '/v1/pair/start') {
			if (typeof body.protocol !== 'number' || body.protocol < 1) return send(426);
			if (typeof body.publicKey !== 'string') return send(400, { error: 'invalid_request' });
			const pin = body.pin as { challenge?: unknown } | undefined;
			const pinChallenge =
				Math.min(body.protocol, this.protocol) >= 2 && typeof pin?.challenge === 'string'
					? pin.challenge
					: null;
			// As the gateway does: a pairing's challenge is its tag and 32 random bytes (§2.1).
			const tag = Buffer.from('whc-pair-v2\n');
			const raw = pinChallenge === null ? null : Buffer.from(pinChallenge, 'base64url');
			if (raw && (raw.length !== tag.length + 32 || !raw.subarray(0, tag.length).equals(tag))) {
				return send(400, { error: 'invalid_request', message: 'pin.challenge' });
			}
			const id = randomUUID();
			const alphabet = '23456789BCDFGHJKLMNPQRSTVWXZ';
			const letters = [...randomBytes(8)].map((b) => alphabet[b % alphabet.length]).join('');
			const code = `${letters.slice(0, 4)}-${letters.slice(4)}`;
			this.pairings.set(id, {
				id,
				publicKey: body.publicKey,
				name: String(body.name),
				platform: String(body.platform),
				code,
				status: 'pending',
				deviceId: null,
				pinChallenge,
				pins: null
			});
			return send(201, {
				pairingId: id,
				userCode: code,
				verificationUri: this.verificationUri(code),
				fingerprint: this.lieAboutFingerprint
					? 'AAAA-AAAA-AAAA-AAAA'
					: fingerprintOf(body.publicKey),
				expiresIn: 600,
				interval: 0.01
			});
		}
		if (req.url === '/v1/pair/redeem') {
			// As Fleetyard answers it (wheelhouse-cloud docs/protocol.md §3.7, src/api.ts redeem).
			if (typeof body.protocol !== 'number' || body.protocol < 1) return send(426);
			const key = typeof body.key === 'string' ? body.key.trim() : '';
			if (
				!/^whpk_[A-Za-z0-9_-]{32}$/.test(key) ||
				typeof body.publicKey !== 'string' ||
				Buffer.from(body.publicKey, 'base64url').length !== 32 ||
				typeof body.sig !== 'string' ||
				typeof body.name !== 'string' ||
				!body.name
			) {
				return send(400, {
					error: 'invalid_request',
					message: 'key, publicKey, sig, name, platform or agent is invalid'
				});
			}
			if (!verified(body.publicKey, `whc-pair-redeem-v1\n${key}`, body.sig))
				return send(401, { error: 'unauthorized' });
			const issued = this.pairingKeys.get(key);
			if (!issued) return send(401, { error: 'invalid_key' });
			const challenge = Buffer.concat([
				Buffer.from('whc-pair-key-v2\n'),
				createHash('sha256').update(key).digest()
			]).toString('base64url');
			const approved = (status: number) =>
				send(status, {
					status: 'approved',
					deviceId: issued.deviceId,
					name: issued.name,
					user: { name: 'Captain' },
					fleets: this.redeemFleets,
					...(Math.min(body.protocol as number, this.protocol) >= 2
						? {
								pins: {
									passkeys: this.passkeys.map((k) => k.pin),
									assertion: this.approvalSignature(challenge)
								}
							}
						: {})
				});
			if (issued.used) {
				// The same machine asking again, its answer lost, gets the same answer.
				return issued.publicKey === body.publicKey && issued.deviceId
					? approved(200)
					: send(410, { error: 'key_used' });
			}
			if (issued.cancelled) return send(410, { error: 'key_cancelled' });
			if (issued.expired) return send(410, { error: 'key_expired' });
			issued.used = true;
			issued.publicKey = body.publicKey;
			issued.deviceId = randomUUID();
			issued.name = body.name;
			this.devices.set(issued.deviceId, {
				publicKey: body.publicKey,
				name: body.name,
				revoked: false
			});
			return approved(201);
		}
		if (req.url === '/v1/pair/poll') {
			const p = this.pairings.get(String(body.pairingId));
			if (!p || !verified(p.publicKey, `whc-pair-poll-v1\n${p.id}`, String(body.sig)))
				return send(401);
			if (p.status === 'expired') return send(410, { status: 'expired' });
			if (p.status === 'approved') {
				return send(200, {
					status: 'approved',
					deviceId: p.deviceId,
					name: p.name,
					user: { name: 'Captain' },
					...(p.pins ? { pins: p.pins } : {})
				});
			}
			return send(200, { status: p.status });
		}
		if (req.url === '/v1/device/unpair') {
			const d = this.devices.get(String(body.deviceId));
			const msg = `whc-unpair-v1\n${String(body.deviceId)}\n${String(body.ts)}`;
			if (!d || !verified(d.publicKey, msg, String(body.sig))) return send(401);
			this.unpaired.push(String(body.deviceId));
			this.revoke(String(body.deviceId));
			return send(204);
		}
		send(404);
	}

	private connect(ws: WebSocket, req: IncomingMessage) {
		const nonce = randomBytes(32).toString('base64url');
		ws.send(
			JSON.stringify({ t: 'hello', protocol: this.protocol, nonce, server: 'fake-gateway/0' })
		);
		ws.once('message', (data: Buffer) => {
			const m = JSON.parse(data.toString('utf8')) as Record<string, string>;
			const features = (m as Record<string, unknown>).features;
			const d = this.devices.get(m.deviceId);
			const ok =
				m.t === 'auth' &&
				!!d &&
				verified(d.publicKey, `whc-connect-v1\n${nonce}\n${m.deviceId}`, m.sig);
			const announced = Number(m.protocol);
			const protocolSigned =
				!!d &&
				typeof m.protocolSig === 'string' &&
				verified(
					d.publicKey,
					`whc-connect-v2\n${nonce}\n${m.deviceId}\n${announced}`,
					m.protocolSig
				);
			const e2e = (m as Record<string, unknown>).e2eKey as Record<string, unknown> | undefined;
			const e2eKeySigned =
				!!d &&
				!!e2e &&
				e2e.deviceId === m.deviceId &&
				verified(
					d.publicKey,
					`wheelhouse-e2e-key-v1\n${String(e2e.deviceId)}\n${String(e2e.keyId)}\n${String(e2e.publicKey)}\n${String(e2e.createdAt)}`,
					String(e2e.signature)
				);
			this.connects.push({
				deviceId: m.deviceId,
				ok,
				protocolHeader: req.headers['x-whc-protocol'] as string,
				protocol: m.protocol,
				pins: (m as Record<string, unknown>).pins,
				features,
				...(announced >= 3 ? { protocolSigned, e2eKeySigned } : {})
			});
			if (typeof m.protocol !== 'number' || m.protocol < 1) return ws.close(4426);
			if (!ok) return ws.close(4401);
			// As the gateway does: protocol 3 must be signed, with an encryption key the device key signed.
			if (Math.min(announced, this.protocol) >= 3 && (!protocolSigned || !e2eKeySigned)) {
				return ws.close(4400);
			}
			if (d!.revoked) return ws.close(4403);
			// One socket per device: the newer wins.
			for (const s of this.sockets)
				if (s.deviceId === m.deviceId && s.closedWith === null) s.close(4409);
			const protocol = Math.min(m.protocol, this.protocol);
			const s = new DeviceSocket(ws, m.deviceId, protocol, this.origin, async ({ csr, sig }) => {
				const digest = createHash('sha256').update(derOf(csr)).digest('base64url');
				const signed = verified(d!.publicKey, `whc-cert-request-v1\n${m.deviceId}\n${digest}`, sig);
				this.certRequests.push({ deviceId: m.deviceId, csr, signed });
				return signed && this.issue ? this.issue(csr) : null;
			});
			this.sockets.push(s);
			// A gateway with fleets takes `fleet` and tells the ship its version at once (§6.11).
			const fleet = !!this.fleet && Array.isArray(features) && features.includes('fleet');
			const knowledge =
				!!this.knowledge && Array.isArray(features) && features.includes('knowledge');
			const comms = this.comms && Array.isArray(features) && features.includes('comms');
			const notify = comms && this.notify && (features as unknown[]).includes('notify');
			const sealed =
				!!this.sealedOrigin &&
				protocol >= 3 &&
				Array.isArray(features) &&
				features.includes('sealed-origin');
			ws.send(
				JSON.stringify({
					t: 'ready',
					protocol,
					deviceId: m.deviceId,
					heartbeatMs: 20000,
					limits: sealed ? { ...LIMITS, tlsWindow: TLS_WINDOW } : LIMITS,
					features: [
						...(fleet ? ['fleet'] : []),
						...(knowledge ? ['knowledge'] : []),
						...(comms ? ['comms'] : []),
						...(notify ? ['notify'] : []),
						...(sealed ? ['sealed-origin'] : [])
					],
					...(sealed
						? {
								origin: {
									label: this.sealedOrigin!.label,
									domain: `m.${new URL(this.origin).hostname}`
								}
							}
						: {})
				})
			);
			if (fleet) {
				const version = (this.fleet!(m.deviceId) as { version?: unknown }).version;
				ws.send(JSON.stringify({ t: 'fleet.changed', version }));
			}
			if (knowledge) s.grantKnowledge(this.knowledge!(m.deviceId));
			for (const w of this.waiters.splice(0)) w(s);
		});
	}
}
