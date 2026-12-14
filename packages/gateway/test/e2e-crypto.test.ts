import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { E2EClientSession, E2EReplayGuard, createE2EIdentity, openAtTarget, sealAtTarget, verifyE2EKeyBinding } from '../src/e2e.js';
import { b64u, rawPublicKey } from '../src/protocol.js';

const deviceId = '123e4567-e89b-42d3-a456-426614174000';
const context = { deviceId, sessionId: 'relay-session', streamId: 'stream-1' };

describe('end-to-end payload protocol', () => {
	it('binds the target encryption key to the pinned device signing key and seals both directions', () => {
		const device = crypto.generateKeyPairSync('ed25519');
		const pinned = b64u(rawPublicKey(device.publicKey));
		const identity = createE2EIdentity(deviceId, device.privateKey);
		const client = new E2EClientSession(identity.binding, pinned, context);
		const request = client.seal('client-to-target', 0, Buffer.from('GET /private with cookie=secret'));

		expect(verifyE2EKeyBinding(identity.binding, deviceId, pinned)).toBe(true);
		expect(openAtTarget(identity, { ...context, direction: 'client-to-target' }, request).toString()).toBe('GET /private with cookie=secret');

		const response = sealAtTarget(identity, { ...context, direction: 'target-to-client' }, request, 0, Buffer.from('200 private response'));
		expect(client.open('target-to-client', response).toString()).toBe('200 private response');
		const wrongPin = b64u(rawPublicKey(crypto.generateKeyPairSync('ed25519').publicKey));
		expect(verifyE2EKeyBinding(identity.binding, deviceId, wrongPin)).toBe(false);
		expect(() => new E2EClientSession(identity.binding, wrongPin, context)).toThrow('pinned device key');
	});

	it('rejects changed routing context, altered ciphertext, and old encryption-key generations', () => {
		const device = crypto.generateKeyPairSync('ed25519');
		const identity = createE2EIdentity(deviceId, device.privateKey);
		const client = new E2EClientSession(identity.binding, b64u(rawPublicKey(device.publicKey)), context);
		const envelope = client.seal('client-to-target', 0, Buffer.from('sensitive'));

		expect(() => openAtTarget(identity, { ...context, sessionId: 'other-session', direction: 'client-to-target' }, envelope)).toThrow();
		const tampered = { ...envelope, ciphertext: `${envelope.ciphertext[0] === 'A' ? 'B' : 'A'}${envelope.ciphertext.slice(1)}` };
		expect(() => openAtTarget(identity, { ...context, direction: 'client-to-target' }, tampered)).toThrow();
		const rotated = createE2EIdentity(deviceId, device.privateKey);
		expect(rotated.binding.publicKey).not.toBe(identity.binding.publicKey);
		expect(() => openAtTarget(rotated, { ...context, direction: 'client-to-target' }, envelope)).toThrow('rotated');
	});

	it('accepts strictly increasing per-direction sequence numbers and refuses replays', () => {
		const guard = new E2EReplayGuard(1000, 2);
		const clientToTarget = { ...context, direction: 'client-to-target' as const };
		const targetToClient = { ...context, direction: 'target-to-client' as const };
		expect(guard.accept(clientToTarget, 0, 1)).toBe(true);
		expect(guard.accept(clientToTarget, 0, 2)).toBe(false);
		expect(guard.accept(clientToTarget, 2, 3)).toBe(true);
		expect(guard.accept(clientToTarget, 1, 4)).toBe(false);
		expect(guard.accept(targetToClient, 0, 5)).toBe(true);
		expect(guard.accept(targetToClient, 0, 6)).toBe(false);
		expect(guard.accept(targetToClient, 0, 1005)).toBe(true);
		guard.endSession(deviceId, context.sessionId);
		expect(guard.accept(clientToTarget, 0, 1006)).toBe(true);
	});

	it('rejects a replayed target response and accepts the next response in sequence', () => {
		const device = crypto.generateKeyPairSync('ed25519');
		const identity = createE2EIdentity(deviceId, device.privateKey);
		const client = new E2EClientSession(identity.binding, b64u(rawPublicKey(device.publicKey)), context);
		const request = client.seal('client-to-target', 0, Buffer.from('GET /'));
		const first = sealAtTarget(identity, { ...context, direction: 'target-to-client' }, request, 0, Buffer.from('first'));
		const second = sealAtTarget(identity, { ...context, direction: 'target-to-client' }, request, 1, Buffer.from('second'));

		expect(client.open('target-to-client', first).toString()).toBe('first');
		expect(() => client.open('target-to-client', first)).toThrow('replayed or out of order');
		expect(client.open('target-to-client', second).toString()).toBe('second');
	});
});
