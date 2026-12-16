import { describe, expect, it } from 'vitest';
import { SoftPasskey } from '../../../tests/helpers/fake-cloud-gateway';
import { newChallenge } from './cloud/passkeys';
import { changeDigest, StepUps, type StepupKeys } from './stepup';

/**
 * A sensitive change approved with the captain's passkey (lib/server/stepup.ts): a
 * challenge this machine issued for exactly that change, signed once, at the page's
 * origin with the gateway's host as the RP ID, by a passkey it pins.
 */
const RP = 'cloud.chrisjowen.net';
const ORIGIN = `https://mac-1.${RP}`;
const mac = new SoftPasskey('MacBook');
const keys: StepupKeys = { pins: [mac.pin], rpId: RP, origin: ORIGIN };
const change = changeDigest('/api/vault', {
	action: 'grant',
	name: 'VERCEL_TOKEN',
	projects: ['lumen']
});

const proof = (challenge: string, assertion: unknown) => JSON.stringify({ challenge, assertion });
const signed = (challenge: string, tamper: Parameters<SoftPasskey['sign']>[2] = {}) =>
	proof(challenge, mac.sign(challenge, ORIGIN, { rpId: RP, ...tamper }));

describe('a passkey step-up', () => {
	it('asks with a fresh approve challenge and the pinned passkeys, and takes it signed once', () => {
		const s = new StepUps();
		const ask = s.issue(change, keys, 'Changing the vault needs your passkey.');
		expect(ask).toMatchObject({ error: 'needs_passkey', rpId: RP, credentials: [mac.id] });
		expect(Buffer.from(ask.challenge, 'base64url').toString('utf8')).toMatch(/^whc-approve-v1\n/);
		expect(s.spend(signed(ask.challenge), change, keys)).toBeNull();
		// Used up: the same signature again is refused.
		expect(s.spend(signed(ask.challenge), change, keys)).toMatch(/no live challenge/);
	});

	it('refuses a signature for another change, origin or site, a stranger’s passkey, and an absent captain', () => {
		const s = new StepUps();
		const other = changeDigest('/api/vault', { action: 'remove', name: 'VERCEL_TOKEN' });
		expect(s.spend(signed(s.issue(change, keys, '').challenge), other, keys)).toMatch(
			/another change/
		);
		expect(
			s.spend(
				signed(s.issue(change, keys, '').challenge, { origin: 'https://evil.example' }),
				change,
				keys
			)
		).toMatch(/another site/);
		expect(
			s.spend(signed(s.issue(change, keys, '').challenge, { rpId: 'evil.example' }), change, keys)
		).toMatch(/another site/);
		const stranger = new SoftPasskey('Stranger');
		const c = s.issue(change, keys, '').challenge;
		expect(s.spend(proof(c, stranger.sign(c, ORIGIN, { rpId: RP })), change, keys)).toMatch(
			/does not trust/
		);
		// User present but not verified (no Face ID, no PIN).
		expect(
			s.spend(signed(s.issue(change, keys, '').challenge, { flags: 0x01 }), change, keys)
		).toMatch(/did not verify/);
	});

	it('refuses a challenge it never issued, one past its time, and a malformed proof', () => {
		let now = 1_000_000;
		const s = new StepUps(() => now);
		const session = newChallenge('session');
		expect(s.spend(signed(session), change, keys)).toMatch(/no live challenge/);
		const ask = s.issue(change, keys, '');
		now += 7 * 60_000;
		expect(s.spend(signed(ask.challenge), change, keys)).toMatch(/no live challenge/);
		expect(s.spend('not json', change, keys)).toMatch(/malformed/);
		expect(s.spend('x'.repeat(20_000), change, keys)).toMatch(/too long/);
	});
});
