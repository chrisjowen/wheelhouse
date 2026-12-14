import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
	homeIntentMessage,
	isSafeDrainReport,
	openLaunchEnvelope,
	parseHomeLaunchCredentials,
	sealToVerifiedTargetKey,
	targetEncryptionKeyPair,
	targetEncryptionKeyMessage,
	validHomeIntent,
	verifyHomeIntent,
	verifyTargetEncryptionKey,
	type HomeLaunchIntent
} from '../src/hosted/lifecycle.js';
import { b64u, fingerprint, rawPublicKey, sign } from '../src/protocol.js';

const targetId = '12345678-1234-4234-8234-123456789abc';
const deviceKey = crypto.generateKeyPairSync('ed25519');
const clientKey = crypto.generateKeyPairSync('ed25519');
const devicePublicKey = b64u(rawPublicKey(deviceKey.publicKey));
const clientPublicKey = b64u(rawPublicKey(clientKey.publicKey));
const runtime = { harness: 'pi', agent: 'pi', model: 'gpt-5', effort: 'high', provider: 'openai' };

function intent(overrides: Partial<HomeLaunchIntent> = {}): HomeLaunchIntent {
	return {
		action: 'launch',
		targetId,
		homeId: 'release-mate',
		allowedProjectRefs: ['wheelhouse'],
		runtime,
		selectedSecretNames: [],
		targetFingerprint: fingerprint(devicePublicKey),
		expiresAt: Date.now() + 60_000,
		requestId: crypto.randomUUID(),
		...overrides
	};
}

describe('signed whole-home launch intents', () => {
	it('verifies the exact typed intent and rejects replay-sensitive changes or selected secrets', () => {
		const payload = intent();
		const signature = sign(clientKey.privateKey, homeIntentMessage(payload));
		expect(validHomeIntent(payload)).toBe(true);
		expect(verifyHomeIntent(payload, clientPublicKey, signature)).toBe(true);
		expect(verifyHomeIntent({ ...payload, homeId: 'other-mate' }, clientPublicKey, signature)).toBe(false);
		expect(validHomeIntent({ ...payload, selectedSecretNames: ['GITHUB_TOKEN'] })).toBe(false);
		expect(validHomeIntent({ ...payload, command: 'arbitrary shell' })).toBe(false);
		expect(validHomeIntent({ ...payload, expiresAt: Date.now() - 1 })).toBe(false);
	});

	it('rejects malformed project references and untyped runtime values', () => {
		const payload = intent();
		expect(validHomeIntent({ ...payload, allowedProjectRefs: ['../../etc/passwd'] })).toBe(false);
		expect(validHomeIntent({ ...payload, runtime: { ...runtime, effort: 'high; rm -rf /' } })).toBe(false);
	});
});

describe('target-bound launch envelopes', () => {
	it('seals bytes to the encryption key vouched for by the target device key', () => {
		const key = targetEncryptionKeyPair();
		const signature = sign(deviceKey.privateKey, targetEncryptionKeyMessage(targetId, key.publicKey));
		expect(verifyTargetEncryptionKey(targetId, key.publicKey, signature, devicePublicKey)).toBe(true);
		expect(verifyTargetEncryptionKey(targetId, key.publicKey, signature, clientPublicKey)).toBe(false);

		const cleartext = Buffer.from(JSON.stringify({ intent: 'metadata only' }));
		const envelope = sealToVerifiedTargetKey(targetId, devicePublicKey, key.publicKey, signature, cleartext);
		expect(openLaunchEnvelope(key.privateKey, envelope)).toEqual(cleartext);
		expect(() => sealToVerifiedTargetKey(targetId, clientPublicKey, key.publicKey, signature, cleartext)).toThrow(/not signed/);
		expect(() => openLaunchEnvelope(crypto.generateKeyPairSync('x25519').privateKey, envelope)).toThrow();
	});

	it('binds selected runtime sign-ins and Vault values to the signed launch envelope', () => {
		const key = targetEncryptionKeyPair();
		const keySignature = sign(deviceKey.privateKey, targetEncryptionKeyMessage(targetId, key.publicKey));
		const launch = intent({ selectedSecretNames: ['OPENAI_API_KEY'] });
		const credentials = {
			version: 1 as const,
			targetId,
			homeId: launch.homeId,
			requestId: launch.requestId,
			selectedSecretNames: ['OPENAI_API_KEY'],
			runtimeAuth: { codex: { access_token: 'runtime-token' } },
			vaultEntries: { OPENAI_API_KEY: 'vault-token' }
		};
		const envelope = sealToVerifiedTargetKey(targetId, devicePublicKey, key.publicKey, keySignature, Buffer.from(JSON.stringify(credentials)));
		const signedLaunch = { ...launch, credentialEnvelope: envelope };
		const signature = sign(clientKey.privateKey, homeIntentMessage(signedLaunch));
		expect(validHomeIntent(signedLaunch)).toBe(true);
		expect(verifyHomeIntent(signedLaunch, clientPublicKey, signature)).toBe(true);
		expect(parseHomeLaunchCredentials(openLaunchEnvelope(key.privateKey, envelope), signedLaunch)).toEqual(credentials);
		expect(validHomeIntent(launch)).toBe(false);
		expect(() => parseHomeLaunchCredentials(Buffer.from(JSON.stringify({ ...credentials, requestId: crypto.randomUUID() })), signedLaunch)).toThrow(/match/);
	});

	it('authenticates envelope metadata and ciphertext', () => {
		const key = targetEncryptionKeyPair();
		const signature = sign(deviceKey.privateKey, targetEncryptionKeyMessage(targetId, key.publicKey));
		const envelope = sealToVerifiedTargetKey(targetId, devicePublicKey, key.publicKey, signature, Buffer.from('payload'));
		expect(() => openLaunchEnvelope(key.privateKey, { ...envelope, targetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' })).toThrow();
		const tamperedCiphertext = `${envelope.ciphertext[0] === 'A' ? 'B' : 'A'}${envelope.ciphertext.slice(1)}`;
		expect(() => openLaunchEnvelope(key.privateKey, { ...envelope, ciphertext: tamperedCiphertext })).toThrow();
	});
});

describe('drain reports', () => {
	it('accepts only fresh zero-work reports', () => {
		const safe = { safe: true, checkedAt: Date.now(), inFlightWork: 0, openWorkerEndpoints: 0, pendingRemoteReplies: 0, uncommittedWorktrees: 0, unbackedUpWorktrees: 0 };
		expect(isSafeDrainReport(safe)).toBe(true);
		expect(isSafeDrainReport({ ...safe, pendingRemoteReplies: 1 })).toBe(false);
		expect(isSafeDrainReport({ ...safe, checkedAt: Date.now() - 20_000 })).toBe(false);
	});
});
