// One-time pairing keys (protocol.md §3.7): Fleetyard makes one with your passkey, the computer you
// paste it into redeems it once, for minutes, as a computer of yours, and nothing keeps the key itself.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { LogMailer } from '../src/mail.js';
import { pairingKeyChallenge, pairRedeemMessage, sign, type PinnedPasskey } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { Browser, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let ann: Flow;
let bob: Flow;
const mailer = new LogMailer();

const userOf = async (login: string) => (await gw.store.db.query<{ id: string }>('select id from users where github_login = $1', [login]))[0]!.id;

/** Makes a pairing key as the page does: the passkey signs the key's challenge, then the key is shown. */
async function makeKey(f: Flow): Promise<{ id: string; key: string; challenge: string }> {
	const { ceremonyId, options } = await f.browser.postJson(`${origin}/pair/key/options`, {});
	const made = await f.browser.postJson(`${origin}/pair/key/verify`, { ceremonyId, response: f.authenticator.get(options) });
	return { ...made, challenge: options.challenge };
}

function computer(name = 'Key Mac', onPins?: (pins: PinnedPasskey[]) => void) {
	return new Connector({ gateway: origin, app: 'http://127.0.0.1:1', privateKey: newKeyPair().privateKey, name, allowedPorts: () => [], lookup: loopbackLookup, protocol: 2, onPins });
}

/** POSTs a redeem by hand, for the answers the connector turns into errors; `signer` signs it instead of the key named. */
async function redeem(key: string, privateKey = newKeyPair().privateKey, signer = privateKey) {
	const r = await new Browser(loopbackLookup).request(`${origin}/v1/pair/redeem`, {
		json: { protocol: 2, key, publicKey: publicKeyB64u(privateKey), sig: sign(signer, pairRedeemMessage(key)), name: 'By hand', agent: { name: 'wheelhouse', version: '0.1.0' } }
	});
	return { status: r.status, body: JSON.parse(r.text) as Record<string, unknown> };
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_CONSOLE: 'v1' }), { localLookup: loopbackLookup, mailer });
	await gw.listen(port, '127.0.0.1');
	ann = newFlow(origin, loopbackLookup, 'ann-key');
	bob = newFlow(origin, loopbackLookup, 'bob-key');
	await acceptInvite(ann, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'ann' })).token}`, 'Ann');
	await acceptInvite(bob, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'bob' })).token}`, 'Bob');
	await gw.store.db.query(`update users set emails = 'ann@example.net' where github_login = 'ann-key'`);
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('one-time pairing keys', () => {
	it('shows Make a pairing key on Connect a computer, and keeps typing a code for an older Wheelhouse', async () => {
		const page = await ann.browser.request(`${origin}/pair`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('data-make-pairing-key');
		expect(page.text).toContain('Paste it only into your own Wheelhouse');
		expect(page.text).toMatch(/<details class="card" data-code-fallback>/);
		const older = await ann.browser.request(`${origin}/pair?code=BCDF-2345`);
		expect(older.text).toMatch(/<details class="card" data-code-fallback open>/);
		expect(older.text).toContain('value="BCDF2345"');
	});

	it('pairs the computer it is pasted into as a computer of the account that made it, pinning its passkeys', async () => {
		const { id, key, challenge } = await makeKey(ann);
		expect(challenge, 'the passkey signs a challenge made from the key').toBe(pairingKeyChallenge(key));
		let pinned: PinnedPasskey[] = [];
		const deviceId = await computer('Key Mac', (p) => (pinned = p)).redeemKey(` ${key}\n`);
		const device = await gw.store.getDevice(deviceId);
		expect(device?.user_id).toBe(await userOf('ann-key'));
		expect(device?.name).toBe('Key Mac');
		expect(pinned.length).toBeGreaterThan(0);
		const status = await ann.browser.request(`${origin}/pair/key/${id}`);
		expect(JSON.parse(status.text)).toMatchObject({ status: 'used', computer: { id: deviceId, name: 'Key Mac', removed: false } });
		// Only its maker sees it.
		expect((await bob.browser.request(`${origin}/pair/key/${id}`)).status).toBe(404);
		// Its owner hears of it, with where to disconnect it.
		expect(mailer.sent[0]).toMatchObject({ to: 'ann@example.net', subject: expect.stringContaining('Key Mac was connected') });
		expect(mailer.sent[0]!.text).toContain(`${origin}/account`);
		expect(mailer.sent[0]!.text).not.toContain(key);
	});

	it('works once: another computer is turned away, and the same one asking again gets the same answer', async () => {
		const { key } = await makeKey(ann);
		const first = newKeyPair().privateKey;
		const paired = await redeem(key, first);
		expect(paired.status).toBe(201);
		const again = await redeem(key, first);
		expect(again.status).toBe(200);
		expect(again.body.deviceId).toBe(paired.body.deviceId);
		expect(await redeem(key)).toMatchObject({ status: 410, body: { error: 'key_used' } });
	});

	it('runs out after minutes', async () => {
		const { id, key } = await makeKey(ann);
		const row = await gw.store.getPairingKey(id);
		expect(row!.expires_at - row!.created_at).toBe(10 * 60_000);
		await gw.store.db.query('update pairing_keys set expires_at = $2 where id = $1', [id, Date.now() - 1]);
		expect(await redeem(key)).toMatchObject({ status: 410, body: { error: 'key_expired' } });
		expect(JSON.parse((await ann.browser.request(`${origin}/pair/key/${id}`)).text).status).toBe('expired');
	});

	it('can be cancelled, by its maker only, and a new key cancels the one before', async () => {
		const older = await makeKey(ann);
		const { id, key } = await makeKey(ann);
		expect(await redeem(older.key)).toMatchObject({ status: 410, body: { error: 'key_cancelled' } });
		expect((await bob.browser.request(`${origin}/pair/key/${id}/cancel`, { form: {} })).status).toBe(303);
		expect(JSON.parse((await ann.browser.request(`${origin}/pair/key/${id}`)).text).status).toBe('waiting');
		const cancel = await ann.browser.request(`${origin}/pair/key/${id}/cancel`, { form: {} });
		expect(cancel.location).toBe(`${origin}/pair?cancelled=1`);
		expect(await redeem(key)).toMatchObject({ status: 410, body: { error: 'key_cancelled' } });
	});

	it('is made only with the passkey of the account signed in', async () => {
		const { ceremonyId, options } = await ann.browser.postJson(`${origin}/pair/key/options`, {});
		const signedByBob = await ann.browser.request(`${origin}/pair/key/verify`, { json: { ceremonyId, response: bob.authenticator.get({ ...options, allowCredentials: [] }) } });
		expect(signedByBob.status).toBe(401);
		expect(signedByBob.text).not.toMatch(/whpk_/);
	});

	it('refuses a key nobody made, or a signature from another key', async () => {
		expect(await redeem(`whpk_${'A'.repeat(32)}`)).toMatchObject({ status: 401, body: { error: 'invalid_key' } });
		const { key } = await makeKey(ann);
		expect((await redeem(key, newKeyPair().privateKey, newKeyPair().privateKey)).status).toBe(401);
		// Still unused after that.
		expect((await redeem(key)).status).toBe(201);
	});

	it('keeps only the hash of a key, never the key, in its rows or the audit trail', async () => {
		const { id, key } = await makeKey(ann);
		const rows = await gw.store.db.query('select * from pairing_keys');
		const audit = await gw.store.listAudit(null);
		expect(JSON.stringify(rows)).not.toContain(key);
		expect(JSON.stringify(audit)).not.toContain(key);
		expect(audit.some((r) => r.kind === 'pairing_key.made' && JSON.parse(r.detail).key === id)).toBe(true);
		expect(audit.some((r) => r.kind === 'pairing.approved' && JSON.parse(r.detail).via === 'pairing_key')).toBe(true);
	});
});
