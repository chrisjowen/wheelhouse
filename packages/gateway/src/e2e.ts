import crypto from 'node:crypto';
import { b64u, fromB64u, sign, verify } from './protocol.js';

const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const KEY_CONTEXT = 'wheelhouse-e2e-key-v1';
const PAYLOAD_CONTEXT = 'wheelhouse-e2e-payload-v1';
const MAX_CONTEXT_PART = 256;
export const E2E_MAX_HTTP_BODY = 20 * 1024 * 1024;
export const E2E_MAX_WS_MESSAGE = 2 * 1024 * 1024;

export type E2EDirection = 'client-to-target' | 'target-to-client';

/** Device-key-signed binding for a connector's dedicated X25519 encryption key. */
export interface E2EKeyBinding {
	version: 1;
	deviceId: string;
	keyId: string;
	publicKey: string;
	createdAt: number;
	signature: string;
}

/** An authenticated ciphertext. All routing context is also supplied as AES-GCM AAD. */
export interface E2EEnvelope {
	version: 1;
	keyId: string;
	clientKey: string;
	sequence: number;
	nonce: string;
	ciphertext: string;
}

export interface E2EContext {
	deviceId: string;
	sessionId: string;
	streamId: string;
	direction: E2EDirection;
}

export interface E2EIdentity {
	privateKey: crypto.KeyObject;
	binding: E2EKeyBinding;
}

function rawX25519PublicKey(key: crypto.KeyObject): Buffer {
	const der = key.export({ format: 'der', type: 'spki' });
	if (!der.subarray(0, X25519_SPKI_PREFIX.length).equals(X25519_SPKI_PREFIX)) throw new Error('not an X25519 public key');
	return der.subarray(X25519_SPKI_PREFIX.length);
}

function x25519PublicKey(raw: string): crypto.KeyObject {
	const bytes = fromB64u(raw);
	if (bytes.length !== 32) throw new Error('invalid X25519 public key');
	return crypto.createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, bytes]), format: 'der', type: 'spki' });
}

function bindingMessage(binding: Pick<E2EKeyBinding, 'deviceId' | 'keyId' | 'publicKey' | 'createdAt'>): string {
	return `${KEY_CONTEXT}\n${binding.deviceId}\n${binding.keyId}\n${binding.publicKey}\n${binding.createdAt}`;
}

/** Creates an encryption identity separate from the device's signing key. */
export function createE2EIdentity(deviceId: string, devicePrivateKey: crypto.KeyObject, privateKey?: crypto.KeyObject): E2EIdentity {
	if (!/^[0-9a-f-]{36}$/i.test(deviceId)) throw new Error('invalid device id');
	const key = privateKey ?? crypto.generateKeyPairSync('x25519').privateKey;
	const publicKey = b64u(rawX25519PublicKey(crypto.createPublicKey(key)));
	const unsigned = { version: 1 as const, deviceId, keyId: crypto.randomUUID(), publicKey, createdAt: Date.now() };
	return { privateKey: key, binding: { ...unsigned, signature: sign(devicePrivateKey, bindingMessage(unsigned)) } };
}

/** Check the connector's encryption-key binding against the device key pinned by the client. */
export function verifyE2EKeyBinding(binding: unknown, deviceId: string, pinnedDevicePublicKey: string): binding is E2EKeyBinding {
	if (!binding || typeof binding !== 'object') return false;
	const b = binding as Partial<E2EKeyBinding>;
	if (
		b.version !== 1 || b.deviceId !== deviceId || typeof b.keyId !== 'string' || !/^[0-9a-f-]{36}$/i.test(b.keyId) ||
		typeof b.publicKey !== 'string' || typeof b.signature !== 'string' || typeof b.createdAt !== 'number' ||
		!Number.isSafeInteger(b.createdAt) || Math.abs(Date.now() - b.createdAt) > 365 * 24 * 60 * 60_000
	) return false;
	try {
		x25519PublicKey(b.publicKey);
	} catch {
		return false;
	}
	return verify(pinnedDevicePublicKey, bindingMessage(b as E2EKeyBinding), b.signature);
}

function contextBytes(context: E2EContext, keyId: string, sequence: number): Buffer {
	const parts = [context.deviceId, context.sessionId, context.streamId, context.direction, keyId];
	if (parts.some((p) => typeof p !== 'string' || !p.length || p.length > MAX_CONTEXT_PART || /[\r\n]/.test(p))) {
		throw new Error('invalid end-to-end encryption context');
	}
	if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > 0xffffffff) throw new Error('invalid end-to-end sequence');
	return Buffer.from(`${PAYLOAD_CONTEXT}\n${parts.join('\n')}\n${sequence}`, 'utf8');
}

function deriveKey(shared: Buffer, context: E2EContext, keyId: string): Buffer {
	const aadContext = contextBytes(context, keyId, 0);
	const salt = crypto.createHash('sha256').update(`${context.deviceId}\n${context.sessionId}\n${context.streamId}`).digest();
	return Buffer.from(crypto.hkdfSync('sha256', shared, salt, aadContext.subarray(0, aadContext.lastIndexOf(10)), 32));
}

function sharedKey(privateKey: crypto.KeyObject, publicKey: crypto.KeyObject, context: E2EContext, keyId: string): Buffer {
	return deriveKey(crypto.diffieHellman({ privateKey, publicKey }), context, keyId);
}

function clientPublicKey(clientPrivateKey: crypto.KeyObject): string {
	return b64u(rawX25519PublicKey(crypto.createPublicKey(clientPrivateKey)));
}

function sealWithKey(key: Buffer, keyId: string, clientKey: string, context: E2EContext, sequence: number, plaintext: Uint8Array): E2EEnvelope {
	if (plaintext.byteLength > 32 * 1024 * 1024) throw new Error('end-to-end payload is too large');
	const nonce = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
	cipher.setAAD(contextBytes(context, keyId, sequence));
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
	return { version: 1, keyId, clientKey, sequence, nonce: b64u(nonce), ciphertext: b64u(ciphertext) };
}

function openWithKey(key: Buffer, envelope: E2EEnvelope, context: E2EContext): Buffer {
	if (envelope.version !== 1 || !Number.isSafeInteger(envelope.sequence) || envelope.sequence < 0) throw new Error('unsupported end-to-end envelope');
	const nonce = fromB64u(envelope.nonce);
	const ciphertext = fromB64u(envelope.ciphertext);
	if (nonce.length !== 12 || ciphertext.length < 16 || ciphertext.length > 32 * 1024 * 1024 + 16) throw new Error('invalid end-to-end ciphertext');
	const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
	decipher.setAAD(contextBytes(context, envelope.keyId, envelope.sequence));
	decipher.setAuthTag(ciphertext.subarray(-16));
	return Buffer.concat([decipher.update(ciphertext.subarray(0, -16)), decipher.final()]);
}

/** Whether `value` is a b64u raw X25519 public key, as a client's session key is sent (§11.2). */
export function isE2EClientKey(value: unknown): value is string {
	return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value);
}

/**
 * A trusted client's key for one relay session (§11.2): the passkey that opens the session signs its
 * public half, and the client seals every stream of the session with it.
 */
export function createE2ESessionKey(privateKey = crypto.generateKeyPairSync('x25519').privateKey): { privateKey: crypto.KeyObject; publicKey: string } {
	return { privateKey, publicKey: clientPublicKey(privateKey) };
}

/** A trusted local Wheelhouse client keeps this object for one session/stream. */
export class E2EClientSession {
	readonly privateKey: crypto.KeyObject;
	readonly publicKey: string;
	private readonly targetKey: crypto.KeyObject;
	private readonly sharedSecret: Buffer;
	private inboundSequence = 0;

	constructor(readonly binding: E2EKeyBinding, pinnedDevicePublicKey: string, context: Omit<E2EContext, 'direction'>, clientPrivateKey?: crypto.KeyObject) {
		if (!verifyE2EKeyBinding(binding, context.deviceId, pinnedDevicePublicKey)) throw new Error('target E2E key is not signed by the pinned device key');
		this.privateKey = clientPrivateKey ?? crypto.generateKeyPairSync('x25519').privateKey;
		this.publicKey = clientPublicKey(this.privateKey);
		this.targetKey = x25519PublicKey(binding.publicKey);
		this.context = context;
		this.sharedSecret = crypto.diffieHellman({ privateKey: this.privateKey, publicKey: this.targetKey });
	}

	private readonly context: Omit<E2EContext, 'direction'>;

	seal(direction: E2EDirection, sequence: number, plaintext: Uint8Array): E2EEnvelope {
		const context = { ...this.context, direction };
		return sealWithKey(deriveKey(this.sharedSecret, context, this.binding.keyId), this.binding.keyId, this.publicKey, context, sequence, plaintext);
	}

	open(direction: E2EDirection, envelope: E2EEnvelope): Buffer {
		if (envelope.keyId !== this.binding.keyId || envelope.clientKey !== this.publicKey) throw new Error('end-to-end envelope key mismatch');
		if (direction === 'target-to-client' && envelope.sequence !== this.inboundSequence) throw new Error('end-to-end response is replayed or out of order');
		const context = { ...this.context, direction };
		const plaintext = openWithKey(deriveKey(this.sharedSecret, context, this.binding.keyId), envelope, context);
		if (direction === 'target-to-client') this.inboundSequence++;
		return plaintext;
	}
}

/** Decrypts a client envelope at the connector, requiring this connector's active key id. */
export function openAtTarget(identity: E2EIdentity, context: E2EContext, envelope: E2EEnvelope): Buffer {
	if (!isE2EEnvelope(envelope) || envelope.keyId !== identity.binding.keyId) throw new Error('end-to-end key has rotated or envelope is malformed');
	const clientKey = x25519PublicKey(envelope.clientKey);
	const key = sharedKey(identity.privateKey, clientKey, context, envelope.keyId);
	return openWithKey(key, envelope, context);
}

/** Encrypts a target response for the same client key. */
export function sealAtTarget(identity: E2EIdentity, context: E2EContext, request: E2EEnvelope, sequence: number, plaintext: Uint8Array): E2EEnvelope {
	if (!isE2EEnvelope(request) || request.keyId !== identity.binding.keyId) throw new Error('end-to-end key has rotated or request is malformed');
	const clientKey = x25519PublicKey(request.clientKey);
	const key = sharedKey(identity.privateKey, clientKey, context, request.keyId);
	return sealWithKey(key, request.keyId, request.clientKey, context, sequence, plaintext);
}

/** Shape-check the transport envelope without attempting to read its ciphertext. */
export function isE2EEnvelope(value: unknown): value is E2EEnvelope {
	if (!value || typeof value !== 'object') return false;
	const e = value as Partial<E2EEnvelope>;
	return e.version === 1 && typeof e.keyId === 'string' && /^[0-9a-f-]{36}$/i.test(e.keyId) &&
		isE2EClientKey(e.clientKey) &&
		typeof e.sequence === 'number' && Number.isSafeInteger(e.sequence) && e.sequence >= 0 && e.sequence <= 0xffffffff &&
		typeof e.nonce === 'string' && /^[A-Za-z0-9_-]{16}$/.test(e.nonce) &&
		typeof e.ciphertext === 'string' && e.ciphertext.length <= 44 * 1024 * 1024;
}

/** Bounds replay state by expiry and entry count; streams are strictly ordered. */
export class E2EReplayGuard {
	private readonly seen = new Map<string, { sequence: number; expires: number }>();
	constructor(private readonly ttlMs = 8 * 60 * 60_000, private readonly maxEntries = 100_000) {}

	endSession(deviceId: string, sessionId: string): void {
		const prefix = `${deviceId}\n${sessionId}\n`;
		for (const key of this.seen.keys()) if (key.startsWith(prefix)) this.seen.delete(key);
	}

	accept(context: E2EContext, sequence: number, now = Date.now()): boolean {
		if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence > 0xffffffff) return false;
		const key = `${context.deviceId}\n${context.sessionId}\n${context.streamId}\n${context.direction}`;
		const previous = this.seen.get(key);
		const live = previous && previous.expires > now ? previous : undefined;
		if (live && sequence <= live.sequence) return false;
		if (!live && this.seen.size >= this.maxEntries) {
			for (const [stale, value] of this.seen) if (value.expires <= now) this.seen.delete(stale);
			if (this.seen.size >= this.maxEntries) return false;
		}
		this.seen.set(key, { sequence, expires: now + this.ttlMs });
		return true;
	}
}
