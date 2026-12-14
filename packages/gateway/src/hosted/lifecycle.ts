import crypto from 'node:crypto';
import { fingerprint, fromB64u, verify } from '../protocol.js';

export type HomeRuntime = {
	harness: string;
	agent: string;
	model: string;
	effort: string;
	provider: string;
};

export type LaunchRuntimeName = 'claude' | 'codex' | 'pi' | 'opencode';

/** Authentication JSON keyed by its allowlisted runtime; Vault values remain keyed by Vault name. */
export type HomeLaunchCredentials = {
	version: 1;
	targetId: string;
	homeId: string;
	requestId: string;
	selectedSecretNames: string[];
	runtimeAuth: Partial<Record<LaunchRuntimeName, Record<string, unknown>>>;
	vaultEntries: Record<string, string>;
};

export type HomeLaunchIntent = {
	action: 'launch';
	targetId: string;
	homeId: string;
	allowedProjectRefs: string[];
	runtime: HomeRuntime;
	selectedSecretNames: string[];
	/** Optional ciphertext only; clients include it in the signed intent when transferring sign-ins or Vault values. */
	credentialEnvelope?: SealedLaunchEnvelope;
	targetFingerprint: string;
	expiresAt: number;
	requestId: string;
};

export type HomeDrainIntent = {
	action: 'drain';
	targetId: string;
	homeId: string;
	targetFingerprint: string;
	expiresAt: number;
	requestId: string;
};

export type HomeStopIntent = {
	action: 'stop';
	targetId: string;
	homeId: string;
	targetFingerprint: string;
	expiresAt: number;
	requestId: string;
};

export type HomeIntent = HomeLaunchIntent | HomeDrainIntent | HomeStopIntent;

export type DrainReport = {
	safe: boolean;
	checkedAt: number;
	inFlightWork: number;
	openWorkerEndpoints: number;
	pendingRemoteReplies: number;
	uncommittedWorktrees: number;
	unbackedUpWorktrees: number;
};

export type HomeLifecycleResult = {
	ok: boolean;
	state: 'provisioning' | 'running' | 'connecting' | 'reachable' | 'draining' | 'stopped' | 'refused';
	requestId: string;
	message?: string;
	drain?: DrainReport;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FINGERPRINT = /^(?:[A-Z2-7]{4}-){3}[A-Z2-7]{4}$/;
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const PROJECT_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/;
const RUNTIME_VALUE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
const SECRET_NAME = /^[A-Z_][A-Z0-9_]{0,127}$/;
const LAUNCH_RUNTIME_NAMES = ['claude', 'codex', 'pi', 'opencode'] as const;
export const MAX_LAUNCH_CREDENTIAL_BYTES = 128 * 1024;
export const HOME_INTENT_TTL_MS = 10 * 60_000;
export const HOME_COMMAND_TIMEOUT_MS = 30_000;

/** The signed bytes use a fixed field order and domain tag; callers sign exactly this payload. */
export function homeIntentMessage(intent: HomeIntent): string {
	return `whc-home-intent-v1\n${JSON.stringify(intent)}`;
}

export function validHomeIntent(value: unknown, now = Date.now()): value is HomeIntent {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const i = value as Record<string, unknown>;
	if (
		!['launch', 'drain', 'stop'].includes(String(i.action)) ||
		typeof i.targetId !== 'string' || !UUID.test(i.targetId) ||
		typeof i.homeId !== 'string' || !IDENTIFIER.test(i.homeId) ||
		typeof i.targetFingerprint !== 'string' || !FINGERPRINT.test(i.targetFingerprint) ||
		typeof i.expiresAt !== 'number' || !Number.isSafeInteger(i.expiresAt) || i.expiresAt < now || i.expiresAt > now + HOME_INTENT_TTL_MS ||
		typeof i.requestId !== 'string' || !UUID.test(i.requestId)
	) return false;
	if (i.action !== 'launch') return Object.keys(i).sort().join(',') === 'action,expiresAt,homeId,requestId,targetFingerprint,targetId';
	const launchKeys = 'action,allowedProjectRefs,expiresAt,homeId,requestId,runtime,selectedSecretNames,targetFingerprint,targetId';
	const launchKeysWithEnvelope = 'action,allowedProjectRefs,credentialEnvelope,expiresAt,homeId,requestId,runtime,selectedSecretNames,targetFingerprint,targetId';
	const keys = Object.keys(i).sort().join(',');
	if (keys !== launchKeys && keys !== launchKeysWithEnvelope) return false;
	if (!Array.isArray(i.allowedProjectRefs) || i.allowedProjectRefs.length > 20) return false;
	const projects = i.allowedProjectRefs;
	if (!projects.every((p) => typeof p === 'string' && PROJECT_REF.test(p) && !p.includes('..') && !p.includes('//') && !p.endsWith('/'))) return false;
	if (new Set(projects).size !== projects.length) return false;
	if (!Array.isArray(i.selectedSecretNames) || i.selectedSecretNames.length > 50 || !i.selectedSecretNames.every((name) => typeof name === 'string' && SECRET_NAME.test(name))) return false;
	if (new Set(i.selectedSecretNames).size !== i.selectedSecretNames.length) return false;
	if (i.selectedSecretNames.length > 0 && !('credentialEnvelope' in i)) return false;
	if ('credentialEnvelope' in i && !validSealedLaunchEnvelope(i.credentialEnvelope, i.targetId as string)) return false;
	if (!i.runtime || typeof i.runtime !== 'object' || Array.isArray(i.runtime)) return false;
	const runtime = i.runtime as Record<string, unknown>;
	if (Object.keys(runtime).sort().join(',') !== 'agent,effort,harness,model,provider') return false;
	return ['harness', 'agent', 'model', 'effort', 'provider'].every((key) => typeof runtime[key] === 'string' && RUNTIME_VALUE.test(runtime[key] as string));
}

export function verifyHomeIntent(intent: HomeIntent, signerKey: string, signature: string, now = Date.now()): boolean {
	return validHomeIntent(intent, now) && verify(signerKey, homeIntentMessage(intent), signature);
}

export function homeIntentSignerAllowed(intent: HomeIntent, signerDeviceId: string, signerKey: string, mates: { machine: string; computers: { id: string; key: string }[] } | undefined): boolean {
	return !!mates && mates.machine === intent.targetId && mates.computers.some((computer) => computer.id === signerDeviceId && computer.key === signerKey);
}

export function homeLifecycleResultMessage(targetId: string, requestId: string, result: HomeLifecycleResult): string {
	return `whc-home-result-v1\n${targetId}\n${requestId}\n${JSON.stringify(result)}`;
}

export function homeDrainReportMessage(targetId: string, requestId: string, report: DrainReport): string {
	return `whc-home-drain-report-v1\n${targetId}\n${requestId}\n${JSON.stringify(report)}`;
}

function validDrainReport(report: unknown): report is DrainReport {
	if (!report || typeof report !== 'object' || Array.isArray(report)) return false;
	const r = report as Record<string, unknown>;
	const fields = ['inFlightWork', 'openWorkerEndpoints', 'pendingRemoteReplies', 'uncommittedWorktrees', 'unbackedUpWorktrees'];
	return Object.keys(r).sort().join(',') === 'checkedAt,inFlightWork,openWorkerEndpoints,pendingRemoteReplies,safe,unbackedUpWorktrees,uncommittedWorktrees' &&
		typeof r.safe === 'boolean' && typeof r.checkedAt === 'number' && Number.isSafeInteger(r.checkedAt) &&
		fields.every((k) => typeof r[k] === 'number' && Number.isSafeInteger(r[k]) && (r[k] as number) >= 0);
}

export function isSafeDrainReport(report: unknown, now = Date.now()): report is DrainReport {
	return validDrainReport(report) && report.safe && report.checkedAt <= now && now - report.checkedAt <= 15_000 &&
		[report.inFlightWork, report.openWorkerEndpoints, report.pendingRemoteReplies, report.uncommittedWorktrees, report.unbackedUpWorktrees].every((count) => count === 0);
}

export function validHomeLifecycleResult(value: unknown, targetId: string, requestId: string): value is HomeLifecycleResult {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const result = value as Record<string, unknown>;
	const keys = Object.keys(result).sort().join(',');
	if (!['ok,requestId,state', 'drain,ok,requestId,state', 'message,ok,requestId,state', 'drain,message,ok,requestId,state'].includes(keys)) return false;
	if (result.requestId !== requestId || typeof result.ok !== 'boolean' || !['provisioning', 'running', 'connecting', 'reachable', 'draining', 'stopped', 'refused'].includes(String(result.state))) return false;
	if (result.message !== undefined && (typeof result.message !== 'string' || result.message.length > 200 || /[\u0000-\u001f]/.test(result.message))) return false;
	if (result.drain !== undefined && !validDrainReport(result.drain)) return false;
	return UUID.test(targetId);
}

export interface SealedLaunchEnvelope {
	version: 1;
	targetId: string;
	targetKeyFingerprint: string;
	ephemeralPublicKey: string;
	nonce: string;
	ciphertext: string;
	tag: string;
}

export function validSealedLaunchEnvelope(value: unknown, targetId?: string): value is SealedLaunchEnvelope {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const envelope = value as Record<string, unknown>;
	if (Object.keys(envelope).sort().join(',') !== 'ciphertext,ephemeralPublicKey,nonce,tag,targetId,targetKeyFingerprint,version') return false;
	return envelope.version === 1 && typeof envelope.targetId === 'string' && UUID.test(envelope.targetId) && (!targetId || envelope.targetId === targetId) &&
		typeof envelope.targetKeyFingerprint === 'string' && /^(?:[A-F0-9]{4}-){7}[A-F0-9]{4}$/.test(envelope.targetKeyFingerprint) &&
		typeof envelope.ephemeralPublicKey === 'string' && /^[A-Za-z0-9_-]{58,64}$/.test(envelope.ephemeralPublicKey) &&
		typeof envelope.nonce === 'string' && /^[A-Za-z0-9_-]{16}$/.test(envelope.nonce) &&
		typeof envelope.tag === 'string' && /^[A-Za-z0-9_-]{22}$/.test(envelope.tag) &&
		typeof envelope.ciphertext === 'string' && /^[A-Za-z0-9_-]*$/.test(envelope.ciphertext) && envelope.ciphertext.length <= Math.ceil(MAX_LAUNCH_CREDENTIAL_BYTES * 4 / 3) + 4;
}

const X25519_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');
const AES_GCM_NONCE_BYTES = 12;
const MAX_ENVELOPE_BYTES = MAX_LAUNCH_CREDENTIAL_BYTES;

function x25519PublicKey(encoded: string): crypto.KeyObject {
	const der = fromB64u(encoded);
	if (der.length !== X25519_PREFIX.length + 32 || !der.subarray(0, X25519_PREFIX.length).equals(X25519_PREFIX)) throw new Error('invalid X25519 public key');
	return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

export function targetEncryptionKeyPair() {
	const pair = crypto.generateKeyPairSync('x25519');
	return { privateKey: pair.privateKey, publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url') };
}

export function targetEncryptionPublicKey(privateKey: crypto.KeyObject): string {
	return crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' }).toString('base64url');
}

export function targetEncryptionKeyMessage(targetId: string, publicKey: string): string {
	return `whc-target-encryption-key-v1\n${targetId}\n${publicKey}`;
}

export function verifyTargetEncryptionKey(targetId: string, publicKey: string, signature: string, devicePublicKey: string): boolean {
	try {
		return UUID.test(targetId) && !!x25519PublicKey(publicKey) && verify(devicePublicKey, targetEncryptionKeyMessage(targetId, publicKey), signature);
	} catch {
		return false;
	}
}

export function targetEncryptionKeyFingerprint(publicKey: string): string {
	const der = fromB64u(publicKey);
	return crypto.createHash('sha256').update(der).digest('hex').slice(0, 32).toUpperCase().match(/.{4}/g)!.join('-');
}

function envelopeKey(shared: Buffer, targetId: string, fingerprint: string): Buffer {
	return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(targetId), Buffer.from(`whc-launch-envelope-v1\n${fingerprint}`), 32));
}

/** Seal bytes to the already verified machine encryption key; this primitive is not a credential sync path. */
export function sealLaunchEnvelope(targetId: string, targetPublicKey: string, plaintext: Uint8Array): SealedLaunchEnvelope {
	if (!UUID.test(targetId) || plaintext.byteLength > MAX_ENVELOPE_BYTES) throw new Error('invalid envelope target or payload size');
	const target = x25519PublicKey(targetPublicKey);
	const ephemeral = crypto.generateKeyPairSync('x25519');
	const ephemeralPublicKey = ephemeral.publicKey.export({ format: 'der', type: 'spki' }).toString('base64url');
	const targetKeyFingerprint = targetEncryptionKeyFingerprint(targetPublicKey);
	const key = envelopeKey(crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: target }), targetId, targetKeyFingerprint);
	const nonce = crypto.randomBytes(AES_GCM_NONCE_BYTES);
	const cipher = crypto.createCipheriv('aes-256-gcm', key, nonce);
	cipher.setAAD(Buffer.from(`whc-launch-envelope-v1\n${targetId}\n${targetKeyFingerprint}`));
	const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	return { version: 1, targetId, targetKeyFingerprint, ephemeralPublicKey, nonce: nonce.toString('base64url'), ciphertext: ciphertext.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
}

export function sealToVerifiedTargetKey(
	targetId: string,
	targetDevicePublicKey: string,
	encryptionPublicKey: string,
	encryptionKeySignature: string,
	plaintext: Uint8Array
): SealedLaunchEnvelope {
	if (!verifyTargetEncryptionKey(targetId, encryptionPublicKey, encryptionKeySignature, targetDevicePublicKey)) throw new Error('target encryption key is not signed by the verified device key');
	return sealLaunchEnvelope(targetId, encryptionPublicKey, plaintext);
}

export function openLaunchEnvelope(targetPrivateKey: crypto.KeyObject, envelope: SealedLaunchEnvelope): Buffer {
	if (!validSealedLaunchEnvelope(envelope) || envelope.ciphertext.length > Math.ceil(MAX_ENVELOPE_BYTES * 4 / 3) + 4) throw new Error('invalid envelope');
	const targetPublicKey = crypto.createPublicKey(targetPrivateKey).export({ format: 'der', type: 'spki' }).toString('base64url');
	if (targetEncryptionKeyFingerprint(targetPublicKey) !== envelope.targetKeyFingerprint) throw new Error('envelope is sealed to a different target key');
	const nonce = Buffer.from(envelope.nonce, 'base64url');
	const tag = Buffer.from(envelope.tag, 'base64url');
	if (nonce.length !== AES_GCM_NONCE_BYTES || tag.length !== 16) throw new Error('invalid envelope nonce or tag');
	const ephemeral = x25519PublicKey(envelope.ephemeralPublicKey);
	const shared = crypto.diffieHellman({ privateKey: targetPrivateKey, publicKey: ephemeral });
	const key = envelopeKey(shared, envelope.targetId, envelope.targetKeyFingerprint);
	const decipher = crypto.createDecipheriv('aes-256-gcm', key, nonce);
	decipher.setAAD(Buffer.from(`whc-launch-envelope-v1\n${envelope.targetId}\n${envelope.targetKeyFingerprint}`));
	decipher.setAuthTag(tag);
	return Buffer.concat([decipher.update(Buffer.from(envelope.ciphertext, 'base64url')), decipher.final()]);
}

/** Parse and bind decrypted credentials to the exact signed launch request before exposing them to the target handler. */
export function parseHomeLaunchCredentials(bytes: Uint8Array, intent: HomeLaunchIntent): HomeLaunchCredentials {
	if (bytes.byteLength > MAX_LAUNCH_CREDENTIAL_BYTES) throw new Error('invalid launch credentials');
	let value: unknown;
	try {
		value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
	} catch {
		throw new Error('invalid launch credentials');
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid launch credentials');
	const credentials = value as Record<string, unknown>;
	if (Object.keys(credentials).sort().join(',') !== 'homeId,requestId,runtimeAuth,selectedSecretNames,targetId,vaultEntries,version' ||
		credentials.version !== 1 || credentials.targetId !== intent.targetId || credentials.homeId !== intent.homeId || credentials.requestId !== intent.requestId) throw new Error('launch credentials do not match the signed request');
	const selected = credentials.selectedSecretNames;
	if (!Array.isArray(selected) || !selected.every((name) => typeof name === 'string' && SECRET_NAME.test(name)) || new Set(selected).size !== selected.length ||
		JSON.stringify(selected) !== JSON.stringify(intent.selectedSecretNames)) throw new Error('launch credentials do not match the selected Vault entries');
	const selectedNames = selected as string[];
	const vaultEntries = credentials.vaultEntries;
	if (!vaultEntries || typeof vaultEntries !== 'object' || Array.isArray(vaultEntries)) throw new Error('invalid launch Vault entries');
	const vaultNames = Object.keys(vaultEntries);
	const expectedVaultNames = [...selectedNames].sort();
	if (vaultNames.some((name) => {
		const secretValue = (vaultEntries as Record<string, unknown>)[name];
		return !SECRET_NAME.test(name) || typeof secretValue !== 'string' || secretValue.includes('\0');
	}) || vaultNames.length !== selectedNames.length || [...vaultNames].sort().some((name, index) => name !== expectedVaultNames[index])) throw new Error('launch credentials do not match the selected Vault entries');
	const runtimeAuth = credentials.runtimeAuth;
	if (!runtimeAuth || typeof runtimeAuth !== 'object' || Array.isArray(runtimeAuth) || Object.keys(runtimeAuth).some((name) => !LAUNCH_RUNTIME_NAMES.includes(name as LaunchRuntimeName))) throw new Error('invalid launch runtime credentials');
	for (const name of Object.keys(runtimeAuth)) {
		const auth = (runtimeAuth as Record<string, unknown>)[name];
		if (!auth || typeof auth !== 'object' || Array.isArray(auth)) throw new Error('invalid launch runtime credentials');
	}
	return { version: 1, targetId: intent.targetId, homeId: intent.homeId, requestId: intent.requestId, selectedSecretNames: [...selected], runtimeAuth: runtimeAuth as HomeLaunchCredentials['runtimeAuth'], vaultEntries: vaultEntries as Record<string, string> };
}

/** The stable identifier included in the intent, so the client can check the device key locally. */
export const deviceKeyFingerprint = fingerprint;
