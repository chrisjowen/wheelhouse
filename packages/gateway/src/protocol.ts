// Shared pieces of the connector <-> gateway protocol, version 3 (docs/protocol.md).
// Both the gateway and the reference connector use these.
import crypto from 'node:crypto';

/** The highest version this code speaks; v3 adds target-key-bound E2E relay streams. */
export const PROTOCOL_VERSION = 3;
/** The oldest version the gateway still speaks. */
export const MIN_PROTOCOL_VERSION = 1;

export const FRAME_HTTP = 0x01;
export const FRAME_WS_TEXT = 0x02;
export const FRAME_WS_BINARY = 0x03;
/** Opaque E2E WebSocket envelopes; only protocol v3 connectors may use this frame kind. */
export const FRAME_E2E = 0x04;

export const LIMITS = {
	maxStreams: 256,
	window: 256 * 1024,
	maxFrame: 64 * 1024,
	maxBody: 32 * 1024 * 1024,
	maxWsMessage: 4 * 1024 * 1024,
	maxControl: 256 * 1024,
	maxHeaderBytes: 64 * 1024,
	maxHeaderEntries: 200,
	maxPath: 8 * 1024
} as const;

/** A path we will redirect to: absolute, not protocol-relative, no backslashes (design.md, "safe path"). */
export function safeNext(next: unknown): string {
	if (typeof next !== 'string' || next.length > LIMITS.maxPath) return '/';
	if (!/^\/(?![/\\])[^\\\x00-\x1f\x7f]*$/.test(next)) return '/';
	return next;
}

export type Limits = {
	maxStreams: number;
	window: number;
	maxFrame: number;
	maxBody: number;
	maxWsMessage: number;
	/** A `tls` stream's credit window (§12.3); sent only to a connector the gateway took `sealed-origin` from. */
	tlsWindow?: number;
};

/** A `tls` stream's credit window when `ready.limits` has none (§12.3): one stream carries a whole HTTP/2 connection. */
export const TLS_WINDOW = 1024 * 1024;

export const HEARTBEAT_MS = 20_000;
/** How often a connector that reports its machine's activity sends it (protocol.md §4.3). */
export const ACTIVITY_MS = 60_000;

/** The names a Firstmate home may report under (§4.3): no hidden directories. */
export const HOME_NAME = /^[A-Za-z0-9_-][A-Za-z0-9._-]{0,99}$/;

/** A Firstmate home's name and task count, with no task names or content (§4.3). */
export interface HomeActivity {
	name: string;
	tasks: number;
}

/** What a connector reports about its machine (§4.3): CPU busy and Firstmate tasks in flight. */
export interface Activity {
	cpu: number;
	tasks: number;
	homes?: HomeActivity[];
}

export const CREDIT_BATCH = 64 * 1024;

/** Headers that only make sense on one hop. */
export const HOP_BY_HOP = new Set([
	'connection',
	'keep-alive',
	'proxy-authenticate',
	'proxy-authorization',
	'proxy-connection',
	'te',
	'trailer',
	'trailers',
	'transfer-encoding',
	'upgrade'
]);

export type HeaderList = [string, string][];

export type ResetCode =
	| 'refused'
	| 'unreachable'
	| 'timeout'
	| 'too_large'
	| 'limit'
	| 'cancelled'
	| 'session_ended'
	| 'protocol'
	| 'internal';

export type Target = { kind: 'app' } | { kind: 'port'; port: number };

/**
 * A raw byte stream's target: the machine's own SSH server (§6.8), or the TLS server for its own web
 * origin (§12.3), `host` being the browser's SNI.
 */
export type TcpTarget = { kind: 'ssh' } | { kind: 'tls'; host: string };

/** A machine label (§12.1): 20 random base32 characters, drawn by the gateway once per device. */
export const MACHINE_LABEL = /^[a-z2-7]{20}$/;

/**
 * One of a machine's own names under the machine domain (§12.1): its app host `<label>.<domain>`
 * (port 0), or a preview host `p<port>.<label>.<domain>`; undefined for any other name.
 */
export function machineHost(host: string, domain: string): { label: string; port: number } | undefined {
	const suffix = `.${domain.toLowerCase()}`;
	if (!host.endsWith(suffix)) return undefined;
	const m = /^(?:p([1-9]\d{0,4})\.)?([a-z2-7]{20})$/.exec(host.slice(0, -suffix.length));
	if (!m) return undefined;
	const port = m[1] ? Number(m[1]) : 0;
	if (port > 65535) return undefined;
	return { label: m[2]!, port };
}

export interface RelayContext {
	sessionId: string;
	user: { id: string; name: string };
	origin: string;
	previewOrigin: string;
}

export function b64u(buf: Uint8Array): string {
	return Buffer.from(buf).toString('base64url');
}

export function fromB64u(s: string): Buffer {
	return Buffer.from(s, 'base64url');
}

export function encodeFrame(kind: number, id: number, payload: Uint8Array): Buffer {
	const out = Buffer.allocUnsafe(5 + payload.length);
	out[0] = kind;
	out.writeUInt32BE(id, 1);
	out.set(payload, 5);
	return out;
}

export function decodeFrame(buf: Buffer): { kind: number; id: number; payload: Buffer } | null {
	if (buf.length < 5) return null;
	return { kind: buf[0]!, id: buf.readUInt32BE(1), payload: buf.subarray(5) };
}

// Ed25519 keys travel as the raw 32 bytes; Node wants SPKI DER around them.
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export function rawPublicKey(key: crypto.KeyObject): Buffer {
	return key.export({ format: 'der', type: 'spki' }).subarray(12);
}

export function publicKeyFromRaw(raw: Buffer): crypto.KeyObject {
	return crypto.createPublicKey({
		key: Buffer.concat([SPKI_ED25519_PREFIX, raw]),
		format: 'der',
		type: 'spki'
	});
}

export function sign(privateKey: crypto.KeyObject, message: string): string {
	return b64u(crypto.sign(null, Buffer.from(message, 'utf8'), privateKey));
}

export function verify(publicKeyB64u: string, message: string, sigB64u: string): boolean {
	try {
		const raw = fromB64u(publicKeyB64u);
		const sig = fromB64u(sigB64u);
		if (raw.length !== 32 || sig.length !== 64) return false;
		return crypto.verify(null, Buffer.from(message, 'utf8'), publicKeyFromRaw(raw), sig);
	} catch {
		return false;
	}
}

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf: Uint8Array): string {
	let bits = 0;
	let value = 0;
	let out = '';
	for (const byte of buf) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += BASE32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits > 0) out += BASE32[(value << (5 - bits)) & 31];
	return out;
}

/** First 10 bytes of SHA-256(raw public key), base32, grouped in fours: ABCD-EFGH-IJKL-MNOP. */
export function fingerprint(publicKeyB64u: string): string {
	const digest = crypto.createHash('sha256').update(fromB64u(publicKeyB64u)).digest();
	return base32(digest.subarray(0, 10)).match(/.{4}/g)!.join('-');
}

/** Upper-case and drop everything that is not a letter or digit, for comparing typed codes. */
export function normalizeCode(s: string): string {
	return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

// ---- passkeys the connector pins, and the assertions it checks itself (§2.1) ----

/** COSE algorithms a pinned passkey may use: ES256, EdDSA, RS256. */
export const PASSKEY_ALGS = [-7, -8, -257] as const;
export const MAX_PINS = 20;
/** A challenge the connector issued is good this long: the passkey prompt's 5 minutes, and one more. */
export const CHALLENGE_TTL_MS = 6 * 60_000;
/**
 * The connector serves a verified session at most this long after it was signed, and stops once it
 * has gone this long without a stream, whatever the gateway says (§6.6). The gateway's relay
 * session lasts no longer (store.ts RELAY_ABSOLUTE, RELAY_IDLE).
 */
export const VERIFIED_SESSION_MS = 30 * 24 * 60 * 60_000;
export const VERIFIED_IDLE_MS = 12 * 60 * 60_000;
/** A signed pins change waits this long for the user to approve it on the machine (§6.6). */
export const PENDING_PINS_MS = 60 * 60_000;

/**
 * What a challenge is for, written into its first bytes (§2.1), so a signature made for one
 * purpose can never count for another.
 */
export const CHALLENGE_TAGS = {
	pair: 'whc-pair-v2\n',
	session: 'whc-session-v2\n',
	boundSession: 'whc-session-v3\n',
	/** Signing in on a machine's own origin (§12.5). */
	originSession: 'whc-origin-session-v3\n',
	pins: 'whc-pins-v2\n',
	mates: 'whc-mates-v2\n',
	/** Making a one-time pairing key (§3.7): signed when the key is made, checked by the machine that redeems it. */
	pairKey: 'whc-pair-key-v2\n'
} as const;
export type ChallengePurpose = keyof typeof CHALLENGE_TAGS;

/** A fresh challenge for one purpose: b64u(tag ‖ 32 random bytes). */
export function newChallenge(purpose: ChallengePurpose): string {
	return b64u(Buffer.concat([Buffer.from(CHALLENGE_TAGS[purpose], 'utf8'), crypto.randomBytes(32)]));
}

/** Whether a b64u challenge is the tag of `purpose` followed by exactly 32 bytes. */
export function isChallengeFor(challenge: unknown, purpose: ChallengePurpose): challenge is string {
	if (typeof challenge !== 'string' || challenge.length > 128) return false;
	const bytes = fromB64u(challenge);
	const tag = Buffer.from(CHALLENGE_TAGS[purpose], 'utf8');
	return bytes.length === tag.length + 32 && bytes.subarray(0, tag.length).equals(tag);
}

/** A one-time pairing key (§3.7): `whpk_` and 24 random bytes, b64u. */
export const PAIRING_KEY = /^whpk_[A-Za-z0-9_-]{32}$/;

export function newPairingKey(): string {
	return `whpk_${b64u(crypto.randomBytes(24))}`;
}

/** What the gateway keeps of a pairing key: never the key itself. */
export function pairingKeyHash(key: string): string {
	return crypto.createHash('sha256').update(key, 'utf8').digest('hex');
}

/**
 * The challenge a pairing key's passkey signs when the key is made (§3.7): its 32 bytes are SHA-256
 * of the key, so the machine that redeems the key can work it out and check the signature itself.
 */
export function pairingKeyChallenge(key: string): string {
	return b64u(Buffer.concat([Buffer.from(CHALLENGE_TAGS.pairKey, 'utf8'), crypto.createHash('sha256').update(key, 'utf8').digest()]));
}

/** A passkey as the gateway hands it to the connector to pin. */
export interface PinnedPasskey {
	/** The credential id, b64u. */
	id: string;
	/** b64u of the public key as SPKI DER. */
	publicKey: string;
	alg: number;
	name: string;
}

/** What a browser's navigator.credentials.get() returns, as JSON. */
export interface Assertion {
	id: string;
	response: { clientDataJSON: string; authenticatorData: string; signature: string; userHandle?: string };
}

/** First 10 bytes of SHA-256(SPKI DER), grouped like a device fingerprint. */
export function passkeyFingerprint(publicKeyB64u: string): string {
	return fingerprint(publicKeyB64u);
}

const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** A list of passkeys to pin, or undefined when any entry is malformed. */
export function parsePasskeys(v: unknown): PinnedPasskey[] | undefined {
	if (!Array.isArray(v) || v.length < 1 || v.length > MAX_PINS) return undefined;
	const out: PinnedPasskey[] = [];
	for (const p of v) {
		if (!p || typeof p !== 'object') return undefined;
		const { id, publicKey, alg, name } = p as Record<string, unknown>;
		if (!isStr(id, 1024) || !isStr(publicKey, 4096) || typeof alg !== 'number' || !(PASSKEY_ALGS as readonly number[]).includes(alg)) {
			return undefined;
		}
		try {
			crypto.createPublicKey({ key: fromB64u(publicKey), format: 'der', type: 'spki' });
		} catch {
			return undefined;
		}
		out.push({ id, publicKey, alg, name: typeof name === 'string' ? name.slice(0, 60) : '' });
	}
	return out;
}

/**
 * Checks a passkey assertion the way the connector must (§2.1): one of `passkeys` signed
 * `challenge`, made for `purpose`, for `origin`, with the user present and verified. The RP ID is
 * `origin`'s host unless `rpId` names another (a machine's own origin signs for GATEWAY's, §12.5).
 * Returns why not, or undefined.
 */
export function assertionProblem(
	assertion: unknown,
	expected: { challenge: string; purpose: ChallengePurpose; origin: string; rpId?: string; passkeys: PinnedPasskey[] }
): string | undefined {
	if (!assertion || typeof assertion !== 'object') return 'no assertion';
	const a = assertion as Partial<Assertion>;
	const r = a.response;
	if (typeof a.id !== 'string' || !r || typeof r !== 'object') return 'malformed assertion';
	const passkey = expected.passkeys.find((p) => p.id === a.id);
	if (!passkey) return 'signed with a passkey this machine does not trust';
	if (typeof r.clientDataJSON !== 'string' || typeof r.authenticatorData !== 'string' || typeof r.signature !== 'string') {
		return 'malformed assertion';
	}
	const clientData = fromB64u(r.clientDataJSON);
	let c: Record<string, unknown>;
	try {
		c = JSON.parse(clientData.toString('utf8'));
	} catch {
		return 'malformed client data';
	}
	if (c.type !== 'webauthn.get') return 'not a passkey sign-in';
	if (!isChallengeFor(c.challenge, expected.purpose)) return 'signed a challenge for another purpose';
	if (c.challenge !== expected.challenge) return 'signed another challenge';
	if (c.origin !== expected.origin || c.crossOrigin === true) return 'signed for another origin';
	const authData = fromB64u(r.authenticatorData);
	if (authData.length < 37) return 'malformed authenticator data';
	const rpIdHash = crypto.createHash('sha256').update(expected.rpId ?? new URL(expected.origin).hostname).digest();
	if (!authData.subarray(0, 32).equals(rpIdHash)) return 'signed for another RP ID';
	const flags = authData[32]!;
	if (!(flags & 0x01) || !(flags & 0x04)) return 'the user was not verified';
	const signed = Buffer.concat([authData, crypto.createHash('sha256').update(clientData).digest()]);
	try {
		const key = crypto.createPublicKey({ key: fromB64u(passkey.publicKey), format: 'der', type: 'spki' });
		const ok =
			passkey.alg === -8
				? crypto.verify(null, signed, key, fromB64u(r.signature))
				: crypto.verify('sha256', signed, key, fromB64u(r.signature));
		return ok ? undefined : 'bad signature';
	} catch {
		return 'bad signature';
	}
}

export const pairPollMessage = (pairingId: string) => `whc-pair-poll-v1\n${pairingId}`;
/** A computer redeeming a pairing key proves it holds the device key it names (§3.7). */
export const pairRedeemMessage = (key: string) => `whc-pair-redeem-v1\n${key}`;
export const connectMessage = (nonce: string, deviceId: string) =>
	`whc-connect-v1\n${nonce}\n${deviceId}`;
/**
 * Binds the protocol version a protocol-v3-capable connector announces into its connect proof
 * (protocol.md §4), so a party that can tamper with the pre-auth handshake cannot force a downgrade
 * to plaintext relay: the gateway refuses a connect whose `protocolSig` does not match `protocol`.
 */
export const connectProtocolMessage = (nonce: string, deviceId: string, protocol: number) =>
	`whc-connect-v2\n${nonce}\n${deviceId}\n${protocol}`;
export const unpairMessage = (deviceId: string, ts: number) => `whc-unpair-v1\n${deviceId}\n${ts}`;
/** A hosted machine proves it holds its new key when it uses its provisioning token (§3.6). */
export const provisionMessage = (token: string) => `whc-provision-v1\n${token}`;
/** A paired computer asks the gateway for a byte stream to one of its owner's machines (§6.9). */
export const dialMessage = (nonce: string, deviceId: string, machine: string) => `whc-dial-v1\n${nonce}\n${deviceId}\n${machine}`;
/**
 * …and proves to the machine itself that it asked (§6.8): signed for that machine's id, at `ts`, once.
 * The machine checks it against the computers its owner's passkey approved, whatever the gateway says.
 */
export const mateDialMessage = (machineId: string, deviceId: string, ts: number, nonce: string) => `whc-mate-dial-v1\n${machineId}\n${deviceId}\n${ts}\n${nonce}`;
/** How far a mate dial's `ts` may be from the machine's clock. */
export const MATE_DIAL_SKEW_MS = 5 * 60_000;
/** A paired computer's request to the machines API (§6.10): the request is a JSON string, signed as it is sent. */
export const machinesMessage = (request: string) => `whc-machines-v1\n${request}`;
/** A paired ship asks for its fleet and what it may use there (§6.11), at `ts`, once. */
export const fleetMessage = (deviceId: string, ts: number, nonce: string) => `whc-fleet-v1\n${deviceId}\n${ts}\n${nonce}`;
/** A machine's request for its origin certificate (§12.2), signed over the request's DER. */
export const certRequestMessage = (deviceId: string, csrDer: Uint8Array) =>
	`whc-cert-request-v1\n${deviceId}\n${b64u(crypto.createHash('sha256').update(csrDer).digest())}`;

// ---- the computers an owner lets reach their machines over SSH (§6.8) ----

/** One computer in a mate list: its device key, which signs its dials, and its SSH key. */
export interface MateComputer {
	/** Its device id. */
	id: string;
	name: string;
	/** b64u of its raw Ed25519 device key. */
	key: string;
	/** '<type> <base64>'. */
	ssh: string;
}

/**
 * A mate list: the whole set of computers allowed into one machine, named by its id so it can't be
 * handed to another, and numbered so an older one can't come back.
 */
export interface MateList {
	/** The hosted machine's id. */
	machine: string;
	version: number;
	computers: MateComputer[];
}

export const MAX_MATE_COMPUTERS = 20;

/** The JSON a mate list is signed as: exactly these bytes travel, so nothing is re-serialized. */
export function mateListContent(l: MateList): string {
	return JSON.stringify({ v: 1, machine: l.machine, version: l.version, computers: l.computers.map((c) => ({ id: c.id, name: c.name, key: c.key, ssh: c.ssh })) });
}

/** A mate list's signed content, or undefined when it is malformed. */
export function parseMateList(content: unknown): MateList | undefined {
	if (typeof content !== 'string' || content.length > 64 * 1024) return undefined;
	let v: Record<string, unknown>;
	try {
		v = JSON.parse(content);
	} catch {
		return undefined;
	}
	if (!v || v.v !== 1 || typeof v.machine !== 'string' || !/^[0-9a-f-]{36}$/.test(v.machine) || !Number.isSafeInteger(v.version) || (v.version as number) < 1 || !Array.isArray(v.computers) || v.computers.length > MAX_MATE_COMPUTERS) return undefined;
	const computers: MateComputer[] = [];
	for (const c of v.computers as Record<string, unknown>[]) {
		const ssh = parseSshKey(c?.ssh);
		if (!c || typeof c.id !== 'string' || !/^[0-9a-f-]{36}$/.test(c.id) || typeof c.key !== 'string' || fromB64u(c.key).length !== 32 || !ssh) return undefined;
		computers.push({ id: c.id, name: typeof c.name === 'string' ? c.name.slice(0, 60) : '', key: c.key, ssh });
	}
	return { machine: v.machine, version: v.version as number, computers };
}

/**
 * The challenge an owner's passkey signs to approve a mate list: the `mates` tag, then SHA-256 of
 * the content, so the signature covers exactly that list (§2.1, §6.8).
 */
export function mateListChallenge(content: string): string {
	return b64u(Buffer.concat([Buffer.from(CHALLENGE_TAGS.mates, 'utf8'), crypto.createHash('sha256').update(content, 'utf8').digest()]));
}

/**
 * A pins change bound to its list (§6.6): the `pins` tag, then SHA-256 of the machine's challenge
 * and the new passkeys, so the passkey that signs it signs exactly those passkeys.
 */
export function pinsListChallenge(challenge: string, passkeys: PinnedPasskey[]): string {
	const list = JSON.stringify(passkeys.map((p) => [p.id, p.alg, p.publicKey]));
	return b64u(Buffer.concat([Buffer.from(CHALLENGE_TAGS.pins, 'utf8'), crypto.createHash('sha256').update(`${challenge}\n${list}`, 'utf8').digest()]));
}

/**
 * A session bound to the client that will use it (§11.2): the `whc-session-v3` tag, then SHA-256 of
 * the machine's challenge and the client's X25519 session key, so the passkey that opens the session
 * names the only key that may seal into it.
 */
export function sessionBindingChallenge(challenge: string, clientKey: string): string {
	return b64u(Buffer.concat([Buffer.from(CHALLENGE_TAGS.boundSession, 'utf8'), crypto.createHash('sha256').update(`${challenge}\n${clientKey}`, 'utf8').digest()]));
}

/** A hosted machine vouches for its SSH host keys with its device key (§6.8), for that machine's id. */
export const hostKeysMessage = (machineId: string, hostKeys: string[]) => `whc-host-keys-v1\n${machineId}\n${hostKeys.join('\n')}`;

/**
 * A machine's name as an SSH host alias's tail (`fy-<slug>`): lower case, every run of anything but
 * letters and digits one dash.
 */
export function machineSlug(name: string): string {
	return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'machine';
}

// ---- SSH public keys (§6.8) ----

/** The OpenSSH public key types a mate key may be. */
const SSH_KEY_TYPES = [
	'ssh-ed25519',
	'ecdsa-sha2-nistp256',
	'ecdsa-sha2-nistp384',
	'ecdsa-sha2-nistp521',
	'sk-ssh-ed25519@openssh.com',
	'sk-ecdsa-sha2-nistp256@openssh.com',
	'ssh-rsa'
] as const;

/**
 * An OpenSSH public key line (`<type> <base64> [comment]`) as `<type> <base64>`, with the comment
 * dropped, or undefined when it is not one: an unknown type, bad base64, a blob that names another
 * type, or an RSA key under 3072 bits.
 */
export function parseSshKey(line: unknown): string | undefined {
	if (typeof line !== 'string' || line.length > 16 * 1024) return undefined;
	const [type, data] = line.trim().split(/\s+/);
	if (!type || !data || !(SSH_KEY_TYPES as readonly string[]).includes(type) || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return undefined;
	const blob = Buffer.from(data, 'base64');
	if (blob.toString('base64') !== data) return undefined;
	// The blob starts with its own type as an SSH string: uint32 length, then the name.
	if (blob.length < 4) return undefined;
	const n = blob.readUInt32BE(0);
	if (n !== type.length || blob.subarray(4, 4 + n).toString('latin1') !== type) return undefined;
	if (type === 'ssh-rsa') {
		// string e, then string n: the modulus's length gives the key's size.
		if (blob.length < 8 + n) return undefined;
		const at = 8 + n + blob.readUInt32BE(4 + n);
		if (blob.length < at + 4) return undefined;
		const mod = blob.subarray(at + 4, at + 4 + blob.readUInt32BE(at));
		if ((mod.length - (mod[0] === 0 ? 1 : 0)) * 8 < 3072) return undefined;
	}
	return `${type} ${data}`;
}

/** An SSH key's fingerprint as `ssh-keygen -l` shows it: SHA256:<base64 without padding>. */
export function sshFingerprint(key: string): string {
	const data = key.split(/\s+/)[1] ?? '';
	return `SHA256:${crypto.createHash('sha256').update(Buffer.from(data, 'base64')).digest('base64').replace(/=+$/, '')}`;
}

/** Eight-character code for comparing a computer's link on two screens. */
export function sshShortCode(key: string): string {
	const data = key.split(/\s+/)[1] ?? '';
	return base32(crypto.createHash('sha256').update(Buffer.from(data, 'base64')).digest().subarray(0, 5)).replace(/(.{4})/, '$1 ');
}

/** Lower-cased [name, value] pairs from Node's rawHeaders. */
export function headerPairs(rawHeaders: string[]): HeaderList {
	const out: HeaderList = [];
	for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
		out.push([rawHeaders[i]!.toLowerCase(), rawHeaders[i + 1]!]);
	}
	return out;
}

export function headerBytes(headers: HeaderList): number {
	let n = 0;
	for (const [k, v] of headers) n += k.length + v.length + 4;
	return n;
}

export function isValidHeaderList(v: unknown): v is HeaderList {
	return (
		Array.isArray(v) &&
		v.length <= LIMITS.maxHeaderEntries &&
		v.every(
			(p) => Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' && typeof p[1] === 'string'
		) &&
		headerBytes(v as HeaderList) <= LIMITS.maxHeaderBytes
	);
}

/** Full-jitter backoff: random(0, min(60 s, 1 s x 2^attempt)). */
export function backoffMs(attempt: number, random = Math.random): number {
	return Math.floor(random() * Math.min(60_000, 1000 * 2 ** Math.min(attempt, 16)));
}

/** WebSocket close codes that may not be sent on the wire map to ones that can. */
export function wireCloseCode(code: number): number {
	if (code === 1005) return 1000;
	if (code === 1006 || code === 1015) return 1011;
	if (code < 1000 || code >= 5000 || (code > 1014 && code < 3000) || code === 1004) return 1011;
	return code;
}

export function truncateReason(reason: string): string {
	const buf = Buffer.from(reason, 'utf8');
	if (buf.length <= 123) return reason;
	return buf.subarray(0, 123).toString('utf8').replace(/�+$/, '');
}
/**
 * A paired ship's request to its team's dev portal (§6.12): the method, the path with its query and
 * the body's SHA-256 are signed with who and when, so a signature can't be lifted onto another request.
 */
export const portalMessage = (deviceId: string, ts: number, nonce: string, method: string, pathAndQuery: string, bodySha256: string) =>
	`whc-portal-v1\n${deviceId}\n${ts}\n${nonce}\n${method}\n${pathAndQuery}\n${bodySha256}`;
/**
 * A paired ship's request to act on its person's fleets (§6.14): signed exactly as a dev portal
 * request is, under its own context, so a portal signature can't be replayed as a fleet change.
 */
export const fleetsMessage = (deviceId: string, ts: number, nonce: string, method: string, pathAndQuery: string, bodySha256: string) =>
	`whc-fleets-v1\n${deviceId}\n${ts}\n${nonce}\n${method}\n${pathAndQuery}\n${bodySha256}`;
