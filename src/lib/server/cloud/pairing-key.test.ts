import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SoftPasskey } from '../../../../tests/helpers/fake-cloud-gateway';
import { pairingKeyPage } from '$lib/fleet';
import { joinedFleets, pairingKey, redeemPairingKey } from './pairing';
import { pairingKeyChallenge } from './passkeys';
import { newDeviceKey } from './protocol';

/**
 * The one-time pairing key against Fleetyard's own contract (wheelhouse-cloud
 * docs/protocol.md §3.7, `redeem` in src/api.ts at 88b54ef), not against our fake gateway:
 * the request Fleetyard validates, the signature it checks, and the challenge its passkey
 * signs when the key is made. The fake was once built to the same wrong shape as the redeem,
 * so both passed while Fleetyard refused every key with 400.
 */

const GATEWAY = 'https://fleetyard.example';
const KEY = 'whpk_0123456789abcdefghijABCDEFGHIJ_-';
/** Fleetyard's pairingKeyChallenge(KEY), worked out with its own code. */
const FLEETYARD_CHALLENGE = 'd2hjLXBhaXIta2V5LXYyCkiXUnnWDn060yFo5xpe3J0BtWQVRdrcHSlm6YDMOwcx';
const MACHINE = { name: 'Captain’s Mac', platform: 'darwin-arm64', version: '0.57.1' };
const SPKI = Buffer.from('302a300506032b6570032100', 'hex');

/** Fleetyard's `verify(publicKey, message, sig)`: a raw Ed25519 key and signature, both b64u. */
function fleetyardVerifies(publicKey: string, message: string, sig: string): boolean {
	const raw = Buffer.from(publicKey, 'base64url');
	const signature = Buffer.from(sig, 'base64url');
	if (raw.length !== 32 || signature.length !== 64) return false;
	const key = createPublicKey({ key: Buffer.concat([SPKI, raw]), format: 'der', type: 'spki' });
	return verify(null, Buffer.from(message, 'utf8'), key, signature);
}

/** Fleetyard's checks on a redeem body, in its order: what it would answer before the key lookup. */
function fleetyardRefuses(b: Record<string, unknown>): number | null {
	const isStr = (v: unknown, max: number, min = 0) =>
		typeof v === 'string' && v.length >= min && v.length <= max;
	if (typeof b.protocol !== 'number' || b.protocol < 1) return 426;
	const agent = (b.agent ?? {}) as Record<string, unknown>;
	const key = typeof b.key === 'string' ? b.key.trim() : '';
	if (
		!/^whpk_[A-Za-z0-9_-]{32}$/.test(key) ||
		!isStr(b.publicKey, 64) ||
		Buffer.from(b.publicKey as string, 'base64url').length !== 32 ||
		!isStr(b.sig, 128) ||
		!isStr(b.name, 60, 1) ||
		!isStr(b.platform ?? '', 40) ||
		!isStr(agent.name ?? '', 40) ||
		!isStr(agent.version ?? '', 40)
	) {
		return 400;
	}
	if (!fleetyardVerifies(b.publicKey as string, `whc-pair-redeem-v1\n${key}`, b.sig as string))
		return 401;
	return null;
}

/** A gateway that records the redeem request and answers as Fleetyard does once it passes. */
function gateway(answer: (body: Record<string, unknown>) => { status: number; body: unknown }) {
	const sent: { url: string; body: Record<string, unknown> }[] = [];
	const f = (async (url: string, init: RequestInit) => {
		const body = JSON.parse(String(init.body)) as Record<string, unknown>;
		sent.push({ url, body });
		if (url.endsWith('/v1/device/unpair')) return new Response(null, { status: 204 });
		const refused = fleetyardRefuses(body);
		const r = refused ? { status: refused, body: { error: 'refused' } } : answer(body);
		return Response.json(r.body, { status: r.status });
	}) as typeof fetch;
	return { f, sent };
}

describe('pairing key, against Fleetyard’s contract (§3.7)', () => {
	it('works out the same challenge Fleetyard’s passkey signs when it makes the key', () => {
		expect(pairingKeyChallenge(KEY)).toBe(FLEETYARD_CHALLENGE);
	});

	it('takes a key only in Fleetyard’s format, trimmed', () => {
		expect(pairingKey(`  ${KEY}\n`)).toBe(KEY);
		expect(pairingKey(KEY.slice(0, -1))).toBeNull();
		expect(pairingKey('fy-pair-7Hq2LmNpXr4sTv9wAb3Cd5Ef7Gh9Jk1M')).toBeNull();
	});

	it('Connect opens Fleetyard’s Connect a computer page', () => {
		expect(pairingKeyPage(GATEWAY)).toBe(`${GATEWAY}/pair`);
	});

	it('sends the body Fleetyard validates, signed with the device key, and pins the passkeys', async () => {
		const passkey = new SoftPasskey('MacBook Touch ID');
		const key = newDeviceKey();
		const { f, sent } = gateway(() => ({
			status: 201,
			body: {
				status: 'approved',
				deviceId: '7f3c1d2e-0000-4000-8000-000000000001',
				name: MACHINE.name,
				user: { name: 'Ann' },
				fleets: [],
				pins: { passkeys: [passkey.pin], assertion: passkey.sign(FLEETYARD_CHALLENGE, GATEWAY) }
			}
		}));
		const r = await redeemPairingKey(GATEWAY, key, KEY, MACHINE, { fetch: f });
		expect(sent[0].url).toBe(`${GATEWAY}/v1/pair/redeem`);
		expect(Object.keys(sent[0].body).sort()).toEqual(
			['agent', 'key', 'name', 'platform', 'protocol', 'publicKey', 'sig'].sort()
		);
		expect(sent[0].body).toMatchObject({ key: KEY, publicKey: key.publicKey });
		expect(r).toMatchObject({
			ok: true,
			device: { user: 'Ann', pins: [{ id: passkey.id, name: 'MacBook Touch ID' }] },
			joined: []
		});
	});

	it('names the fleet a key from an invite’s welcome page joined', async () => {
		const passkey = new SoftPasskey('MacBook Touch ID');
		const { f } = gateway(() => ({
			status: 201,
			body: {
				status: 'approved',
				deviceId: '7f3c1d2e-0000-4000-8000-000000000003',
				name: MACHINE.name,
				user: { name: 'Sam' },
				fleets: [{ id: 'f-1', slug: 'larkspur', name: 'Larkspur Market' }],
				pins: { passkeys: [passkey.pin], assertion: passkey.sign(FLEETYARD_CHALLENGE, GATEWAY) }
			}
		}));
		const r = await redeemPairingKey(GATEWAY, newDeviceKey(), KEY, MACHINE, { fetch: f });
		expect(r).toMatchObject({ ok: true, joined: [{ slug: 'larkspur', name: 'Larkspur Market' }] });
	});

	it('takes only well-formed fleets from the answer, at most 10', () => {
		expect(joinedFleets(undefined)).toEqual([]);
		expect(joinedFleets({ slug: 'larkspur', name: 'Larkspur' })).toEqual([]);
		expect(
			joinedFleets([
				{ id: 'f-1', slug: 'larkspur', name: '  Larkspur Market ' },
				{ id: 'f-2', slug: 'Larkspur', name: 'Upper case' },
				{ id: 'f-3', slug: '-dash', name: 'Leading dash' },
				{ id: 'f-4', slug: 'a/b', name: 'Slash' },
				{ id: 'f-5', slug: 'x'.repeat(64), name: 'Too long a slug' },
				{ id: 'f-6', slug: 'two-lines', name: 'Line one\nLine two' },
				{ id: 'f-7', slug: 'long-name', name: 'n'.repeat(81) },
				{ id: 'f-8', slug: 'blank', name: '   ' },
				{ id: 'f-9', slug: 'no-name' },
				'larkspur',
				null,
				{ id: 'f-10', slug: 'larkspur', name: 'Again' },
				{ id: 'f-11', slug: 'night.watch_2', name: 'Night Watch' }
			])
		).toEqual([
			{ slug: 'larkspur', name: 'Larkspur Market' },
			{ slug: 'night.watch_2', name: 'Night Watch' }
		]);
		const many = Array.from({ length: 12 }, (_, i) => ({
			id: `f${i}`,
			slug: `f${i}`,
			name: `F${i}`
		}));
		expect(joinedFleets(many).map((f) => f.slug)).toEqual(many.slice(0, 10).map((f) => f.slug));
	});

	it('refuses, and disconnects, when the passkey signed another challenge than the key’s', async () => {
		const passkey = new SoftPasskey('MacBook Touch ID');
		const { f, sent } = gateway(() => ({
			status: 201,
			body: {
				status: 'approved',
				deviceId: '7f3c1d2e-0000-4000-8000-000000000002',
				name: MACHINE.name,
				user: { name: 'Ann' },
				pins: {
					passkeys: [passkey.pin],
					assertion: passkey.sign(`${FLEETYARD_CHALLENGE}x`, GATEWAY)
				}
			}
		}));
		const r = await redeemPairingKey(GATEWAY, newDeviceKey(), KEY, MACHINE, { fetch: f });
		expect(r).toMatchObject({ ok: false, error: expect.stringContaining('did not check out') });
		expect(sent.map((s) => s.url)).toContain(`${GATEWAY}/v1/device/unpair`);
	});

	it.each([
		[401, { error: 'invalid_key' }],
		[410, { error: 'key_used' }],
		[410, { error: 'key_expired' }],
		[410, { error: 'key_cancelled' }]
	])('tells the captain to get a new key when Fleetyard answers %i %o', async (status, body) => {
		const { f } = gateway(() => ({ status, body }));
		const r = await redeemPairingKey(GATEWAY, newDeviceKey(), KEY, MACHINE, { fetch: f });
		expect(r).toMatchObject({ ok: false, error: expect.stringContaining('not valid any more') });
	});

	it('asks for the whole key when Fleetyard cannot read it (400)', async () => {
		const { f } = gateway(() => ({ status: 400, body: { error: 'invalid_request' } }));
		const r = await redeemPairingKey(GATEWAY, newDeviceKey(), KEY, MACHINE, { fetch: f });
		expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Paste the whole key') });
	});
});
