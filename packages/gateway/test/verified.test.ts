// Connector-verified sessions (protocol.md §6.6): the machine pins the user's passkeys at pairing
// and serves only sessions one of them signed, so the gateway alone can't open one.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { VERIFIED_IDLE_MS, VERIFIED_SESSION_MS, isChallengeFor, passkeyFingerprint } from '../src/protocol.js';
import { VERIFY_WAIT_MS, type DeviceLink } from '../src/relay/hub.js';
import { createGateway, type Gateway } from '../src/server.js';
import { STEPUP_FRESH } from '../src/store.js';
import { approvalField, acceptInvite, newFlow, openMachine, pairMachine, requestOpen, stepupField, type Flow } from './flow.js';
import { github, Authenticator, fakeWheelhouse, freePort, loopbackLookup, once } from './helpers.js';

let gw: Gateway;
let config: Config;
let origin: string;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
let f: Flow;
let machine: Awaited<ReturnType<typeof pairMachine>>;

const sha256 = (b: Buffer | string) => crypto.createHash('sha256').update(b).digest();
const b64u = (b: Buffer) => b.toString('base64url');

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) });
	gw = await createGateway(config);
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
	machine = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false });
}, 60_000);

afterAll(async () => {
	machine?.connector.stop();
	await gw?.close();
	await wh?.close();
});

const link = (): DeviceLink => gw.hub.link(machine.deviceId)!;

/** How the gateway ended a relay session, once it has; waits for the machine's `session.expired`. */
async function endReason(label: string): Promise<string | null> {
	for (let i = 0; i < 100; i++) {
		const [row] = await gw.store.db.query<{ end_reason: string | null }>('select end_reason from relay_sessions where label = $1', [label]);
		if (row?.end_reason) return row.end_reason;
		await new Promise((r) => setTimeout(r, 20));
	}
	return null;
}
const credId = (a: Authenticator, i = 0) => b64u(a.creds[i]!.id);

/** Signs a challenge with one credential, the way a browser would; `tamper` changes what it signs. */
function sign(a: Authenticator, i: number, challenge: string, tamper: { flags?: number; origin?: string } = {}) {
	if (tamper.flags === undefined && tamper.origin === undefined) return a.get({ challenge, allowCredentials: [{ id: credId(a, i) }] });
	const cred = a.creds[i]!;
	const authData = Buffer.concat([sha256(cred.rpId), Buffer.from([tamper.flags ?? 0x05]), Buffer.alloc(4)]);
	const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin: tamper.origin ?? a.origin, crossOrigin: false }));
	const signature = crypto.sign('sha256', Buffer.concat([authData, sha256(clientData)]), cred.key);
	return { id: credId(a, i), rawId: credId(a, i), type: 'public-key', response: { clientDataJSON: b64u(clientData), authenticatorData: b64u(authData), signature: b64u(signature) } };
}

/** What a compromised gateway can do on its own: ask the machine for a challenge, and hand it a signature. */
async function challenge(sessionId = crypto.randomUUID()) {
	const r = await link().request({ t: 'session.challenge', sessionId }, 'session.challenge', VERIFY_WAIT_MS);
	expect(isChallengeFor(r?.challenge, 'session')).toBe(true);
	return { sessionId, challenge: r!.challenge as string };
}
const verify = (sessionId: string, assertion: unknown) =>
	link().request({ t: 'session.verify', sessionId, assertion }, 'session.verified', VERIFY_WAIT_MS);

/** An authenticator of the attacker's own, for the gateway's RP ID. */
function mallory(): Authenticator {
	const a = new Authenticator(origin);
	a.create({ rp: { id: config.rpId }, user: { id: b64u(crypto.randomBytes(16)) }, challenge: 'x' });
	return a;
}

/** What the gateway can ask on its own about pins: a challenge, and an update with a signature. */
async function pinsChallenge(ref = crypto.randomUUID()) {
	const r = await link().request({ t: 'pins.challenge', ref }, 'pins.challenge', VERIFY_WAIT_MS);
	expect(isChallengeFor(r?.challenge, 'pins')).toBe(true);
	return { ref, challenge: r!.challenge as string };
}
const pinsUpdate = (ref: string, passkeys: unknown, assertion: unknown) =>
	link().request({ t: 'pins.update', ref, passkeys, assertion }, 'pins.updated', VERIFY_WAIT_MS);

/** "Update trusted passkeys" on My machines, signed with credential `i`; returns the gateway's answer. */
async function askForPins(i: number) {
	const o = await f.browser.postJson(`${origin}/machines/${machine.deviceId}/pins/options`, {});
	return f.browser.request(`${origin}/machines/${machine.deviceId}/pins/verify`, { json: { ref: o.ref, response: sign(f.authenticator, i, o.options.challenge) } });
}

/** Waits for a condition the gateway learns asynchronously, such as a pins.decided. */
async function until(test: () => boolean) {
	for (let i = 0; i < 100 && !test(); i++) await new Promise((r) => setTimeout(r, 20));
	expect(test()).toBe(true);
}

/** Waits until the machine is back online on the gateway. */
async function reconnected(test: (l: DeviceLink) => boolean) {
	for (let i = 0; i < 100; i++) {
		const l = gw.hub.link(machine.deviceId);
		if (l && test(l)) return l;
		await new Promise((r) => setTimeout(r, 100));
	}
	throw new Error('the machine did not reconnect');
}

describe('pinning at pairing', () => {
	it("pins the approver's passkeys, with the same fingerprints on the machine and the gateway", async () => {
		const pins = machine.connector.pins;
		expect(pins.map((p) => p.id)).toEqual([credId(f.authenticator)]);
		expect(link().pins).toEqual([credId(f.authenticator)]);
		expect(link().verifiesSessions).toBe(true);
		const fp = passkeyFingerprint(pins[0]!.publicKey);
		expect(fp).toMatch(/^[A-Z2-7]{4}(-[A-Z2-7]{4}){3}$/);
		expect((await f.browser.request(`${origin}/account`)).text).toContain(fp);
		expect((await f.browser.request(`${origin}/machines`)).text).toContain('Checked by the machine: it trusts 1 passkey');
		const approved = (await gw.store.listAudit(null)).find((r) => r.kind === 'pairing.approved');
		expect(JSON.parse(approved!.detail).pinned).toBe(1);
	});

	it('shows the passkeys it will pin on the approval page, and approving needs them signed', async () => {
		const other = new (await import('../src/connector/connector.js')).Connector({ gateway: origin, app: wh.url, privateKey: crypto.generateKeyPairSync('ed25519').privateKey, lookup: loopbackLookup });
		const start = await other.startPairing();
		const lookup = await f.browser.request(`${origin}/pair`, { form: { code: start.userCode } });
		const page = await f.browser.request(lookup.location!);
		expect(page.text).toContain('data-sign-pairing');
		expect(page.text).toContain(passkeyFingerprint(machine.connector.pins[0]!.publicKey));
		// A step-up alone doesn't approve it: the machine's own challenge must be signed.
		const unsigned = await f.browser.request(`${lookup.location}/approve`, { form: { name: 'x', fingerprint: start.fingerprint, stepup: await stepupField(f) } });
		expect(unsigned.status).toBe(401);
		expect((await gw.store.getPairing(start.pairingId))!.status).toBe('pending');
	});

	it("refuses to pair when the approval names a passkey the approver didn't sign with", async () => {
		const { Connector } = await import('../src/connector/connector.js');
		const victim = new Connector({ gateway: origin, app: wh.url, privateKey: crypto.generateKeyPairSync('ed25519').privateKey, lookup: loopbackLookup });
		const start = await victim.startPairing();
		const lookup = await f.browser.request(`${origin}/pair`, { form: { code: start.userCode } });
		const page = await f.browser.request(lookup.location!);
		const ok = await f.browser.request(`${lookup.location}/approve`, { form: { name: 'Victim', fingerprint: start.fingerprint, ...(await approvalField(f, lookup.location!, page.text)) } });
		expect(ok.status).toBe(200);
		// A compromised gateway swaps in a key of its own before the machine polls.
		const pairing = (await gw.store.getPairing(start.pairingId))!;
		const result = JSON.parse(pairing.pin_result!);
		const evil = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ format: 'der', type: 'spki' });
		result.passkeys = [{ id: b64u(crypto.randomBytes(16)), publicKey: b64u(evil), alg: -7, name: 'evil' }];
		await gw.store.db.query('update pairings set pin_result = $2 where id = $1', [pairing.id, JSON.stringify(result)]);
		await expect(victim.waitForApproval(start, () => new Promise((r) => setTimeout(r, 2600)))).rejects.toThrow(/could not be checked \(signed with a passkey this machine does not trust\)/);
		for (let i = 0; i < 50 && !(await gw.store.getDevice(pairing.device_id!))!.revoked_at; i++) await new Promise((r) => setTimeout(r, 100));
		expect((await gw.store.getDevice(pairing.device_id!))!.revoked_at).not.toBeNull();
	}, 30_000);
});

describe('sessions the machine checks itself', () => {
	it('serves a session signed with a passkey it trusts', async () => {
		const relay = await openMachine(f, machine.deviceId);
		const r = await f.browser.request(`${relay}/api/echo`);
		expect(r.status).toBe(200);
		const opened = (await gw.store.listAudit(null)).find((a) => a.kind === 'relay.opened')!;
		const { session, verified } = JSON.parse(opened.detail);
		expect(verified).toBe(true);
		expect(machine.connector.verified.has(session)).toBe(true);
	});

	it('refuses a session the gateway opens on its own', async () => {
		const [cs] = await gw.store.db.query<any>('select * from sessions order by created_at desc limit 1');
		const forged = await gw.store.createRelaySession({ userId: cs.user_id, deviceId: machine.deviceId, controlSession: cs, ip: '', userAgent: '' });
		const enter = gw.relay.mintTicket(forged, 0, '/');
		expect((await f.browser.request(enter)).status).toBe(302);
		const relay = new URL(enter).origin;
		const before = wh.seen.length;
		const r = await f.browser.request(`${relay}/api/echo`);
		expect(r.status).toBe(403);
		// The machine says it doesn't serve that session, so the gateway ends it too.
		expect(await endReason(forged.label)).toBe('machine_expired');
		gw.relay.invalidate();
		const ws = f.browser.websocket(`${relay.replace(/^http/, 'ws')}/ws`, ['wheelhouse.terminal.v1'], relay);
		ws.on('error', () => {});
		const [, res] = await once<any>(ws, 'unexpected-response');
		expect(res.statusCode).toBe(401);
		ws.terminate();
		expect(wh.seen.length).toBe(before);
	});

	it('refuses a signature from a passkey of the gateway’s own, or a forged one', async () => {
		const a = await challenge();
		expect(await verify(a.sessionId, mallory().get({ challenge: a.challenge }))).toMatchObject({ ok: false, reason: 'signed with a passkey this machine does not trust' });
		const b = await challenge();
		const forged = mallory().get({ challenge: b.challenge });
		forged.id = credId(f.authenticator);
		expect(await verify(b.sessionId, forged)).toMatchObject({ ok: false, reason: 'bad signature' });
		const c = await challenge();
		expect(await verify(c.sessionId, { id: credId(f.authenticator), response: {} })).toMatchObject({ ok: false });
		for (const s of [a, b, c]) expect(machine.connector.verified.has(s.sessionId)).toBe(false);
	});

	it('refuses a replayed challenge', async () => {
		// The user opens a session: the gateway learns a valid signature.
		const options = await f.browser.postJson(`${origin}/machines/${machine.deviceId}/open/options`, {});
		const response = f.authenticator.get(options.options);
		const done = await f.browser.postJson(`${origin}/machines/${machine.deviceId}/open/verify`, { ceremonyId: options.ceremonyId, sessionId: options.sessionId, response });
		expect(done.ok).toBe(true);
		// Replayed through the gateway, it is refused there.
		const again = await f.browser.request(`${origin}/machines/${machine.deviceId}/open/verify`, { json: { ceremonyId: options.ceremonyId, sessionId: options.sessionId, response } });
		expect(again.status).toBe(400);
		// Replayed by the gateway itself: the machine spent that challenge, and a new session has a new one.
		expect(await verify(options.sessionId, response)).toMatchObject({ ok: false, reason: expect.stringMatching(/already used/) });
		const fresh = await challenge();
		expect(await verify(fresh.sessionId, response)).toMatchObject({ ok: false, reason: 'signed another challenge' });
		expect(machine.connector.verified.has(fresh.sessionId)).toBe(false);
	});

	it('refuses a challenge signed for another session', async () => {
		const a = await challenge();
		const b = await challenge();
		const signedA = sign(f.authenticator, 0, a.challenge);
		expect(await verify(b.sessionId, signedA)).toMatchObject({ ok: false, reason: 'signed another challenge' });
		expect(await verify(a.sessionId, signedA)).toEqual({ t: 'session.verified', sessionId: a.sessionId, ok: true });
	});

	it('refuses a signature without user verification, or for another origin', async () => {
		const a = await challenge();
		expect(await verify(a.sessionId, sign(f.authenticator, 0, a.challenge, { flags: 0x01 }))).toMatchObject({ ok: false, reason: 'the user was not verified' });
		const b = await challenge();
		expect(await verify(b.sessionId, sign(f.authenticator, 0, b.challenge, { origin: 'https://evil.example' }))).toMatchObject({ ok: false, reason: 'signed for another origin' });
	});

	it('forgets a session the gateway ends, even if the gateway later revives it', async () => {
		const relay = await openMachine(f, machine.deviceId);
		const label = new URL(relay).hostname.split('.')[0]!;
		const [{ id }] = await gw.store.db.query<{ id: string }>('select id from relay_sessions where label = $1', [label]);
		expect(machine.connector.verified.has(id)).toBe(true);
		await f.browser.request(`${origin}/machines/${machine.deviceId}/end`, { form: {} });
		for (let i = 0; i < 50 && machine.connector.verified.has(id); i++) await new Promise((r) => setTimeout(r, 20));
		expect(machine.connector.verified.has(id)).toBe(false);
		await gw.store.db.query('update relay_sessions set ended_at = null, end_reason = null where id = $1', [id]);
		gw.relay.invalidate();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(403);
	});

	it('keeps serving a session in use, and ends it 30 days after it was signed', async () => {
		const relay = await openMachine(f, machine.deviceId);
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
		const label = new URL(relay).hostname.split('.')[0]!;
		const [{ id }] = await gw.store.db.query<{ id: string }>('select id from relay_sessions where label = $1', [label]);
		// Signed 8 hours ago, the old limit, and used since: still served.
		machine.connector.verified.set(id, { signedAt: Date.now() - 8 * 3600_000 - 1000, usedAt: Date.now() - 60_000 });
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
		expect(machine.connector.verified.get(id)!.usedAt).toBeGreaterThan(Date.now() - 5000);
		machine.connector.verified.set(id, { signedAt: Date.now() - VERIFIED_SESSION_MS - 1000, usedAt: Date.now() });
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(403);
		expect(machine.connector.verified.has(id)).toBe(false);
		expect(await endReason(label)).toBe('machine_expired');
	});

	it('stops serving a session left unused too long, and the gateway ends it for Sign in again', async () => {
		const relay = await openMachine(f, machine.deviceId);
		const label = new URL(relay).hostname.split('.')[0]!;
		const [{ id }] = await gw.store.db.query<{ id: string }>('select id from relay_sessions where label = $1', [label]);
		machine.connector.verified.set(id, { signedAt: Date.now(), usedAt: Date.now() - VERIFIED_IDLE_MS - 1000 });
		const refused = await f.browser.request(`${relay}/api/echo`);
		expect(refused.status, refused.text).toBe(403);
		expect(await endReason(label)).toBe('machine_expired');
		gw.relay.invalidate();
		const ended = await f.browser.request(`${relay}/api/echo`);
		expect(ended.status).toBe(401);
		expect(ended.headers['x-whc-session']).toBe('ended');
	});

	it('forgets its sessions when it restarts, and says so, so the gateway ends them', async () => {
		const relay = await openMachine(f, machine.deviceId);
		const label = new URL(relay).hostname.split('.')[0]!;
		machine.connector.verified.clear();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(403);
		expect(await endReason(label)).toBe('machine_expired');
	});

	it('lets a machine end only its own sessions', async () => {
		const relay = await openMachine(f, machine.deviceId);
		const label = new URL(relay).hostname.split('.')[0]!;
		const [{ id }] = await gw.store.db.query<{ id: string }>('select id from relay_sessions where label = $1', [label]);
		// Another machine's connector naming this session changes nothing.
		gw.relay.endSessions({ id, deviceId: crypto.randomUUID() }, 'machine_expired');
		await new Promise((r) => setTimeout(r, 50));
		const [row] = await gw.store.db.query<{ ended_at: number | null }>('select ended_at from relay_sessions where id = $1', [id]);
		expect(row!.ended_at).toBeNull();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});
});

describe('no silent downgrade', () => {
	it('refuses every session from a gateway that cannot have them signed', async () => {
		gw.hub.protocol = 1;
		try {
			link().close(1012);
			const old = await reconnected((l) => l.protocol === 1);
			expect(old.verifiesSessions).toBe(false);
			// The gateway opens the old way, with a step-up only; the machine still refuses.
			const relay = new URL(await requestOpen(f, machine.deviceId));
			expect((await f.browser.request(relay.toString())).status).toBe(302);
			const before = wh.seen.length;
			expect((await f.browser.request(`${relay.origin}/api/echo`)).status).toBe(403);
			expect(wh.seen.length).toBe(before);
		} finally {
			gw.hub.protocol = 2;
			link().close(1012);
			await reconnected((l) => l.protocol === 2);
		}
	}, 30_000);
});

describe('re-pinning', () => {
	let added = '';

	it('keeps trusting only its pinned passkeys after one is added, until one of them asks and the machine approves', async () => {
		await f.browser.postJson(`${origin}/auth/verify`, { purpose: 'stepup', ...(await stepupBody()) });
		const { ceremonyId, options } = await f.browser.postJson(`${origin}/account/passkeys/options`, {});
		expect((await f.browser.postJson(`${origin}/account/passkeys/verify`, { ceremonyId, response: f.authenticator.create(options), passkeyName: 'phone' })).ok).toBe(true);
		added = credId(f.authenticator, 1);

		const page = (await f.browser.request(`${origin}/machines`)).text;
		expect(page).toContain('data-pins-differ');
		expect(page).toContain('1 of your passkeys is not trusted by it yet');
		const open = await f.browser.postJson(`${origin}/machines/${machine.deviceId}/open/options`, {});
		expect(open.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([credId(f.authenticator)]);
		const a = await challenge();
		expect(await verify(a.sessionId, sign(f.authenticator, 1, a.challenge))).toMatchObject({ ok: false, reason: 'signed with a passkey this machine does not trust' });

		// The new passkey can't sign its own way in.
		const self = await askForPins(1);
		expect(self.status).toBe(403);
		expect(machine.connector.pendingPins).toBeUndefined();

		// One it trusts can ask; the machine holds the change until the user approves it there.
		const asked = await askForPins(0);
		expect(JSON.parse(asked.text)).toMatchObject({ ok: true, pending: true });
		expect(machine.connector.pendingPins!.passkeys.map((p) => p.id).sort()).toEqual([credId(f.authenticator), added].sort());
		expect(machine.connector.pins.map((p) => p.id)).toEqual([credId(f.authenticator)]);
		expect((await f.browser.request(`${origin}/machines`)).text).toContain('Waiting for approval on the machine');

		expect(machine.connector.approvePins()).toBe(true);
		expect(machine.connector.pins.map((p) => p.id).sort()).toEqual([credId(f.authenticator), added].sort());
		await until(() => link().pins.length === 2);
		const after = (await f.browser.request(`${origin}/machines`)).text;
		expect(after).not.toContain('data-pins-differ');
		expect(after).toContain('Approved on the machine');
		expect((await gw.store.listAudit(null)).map((r) => r.kind)).toContain('device.pins_updated');

		const b = await challenge();
		expect(await verify(b.sessionId, sign(f.authenticator, 1, b.challenge))).toMatchObject({ ok: true });
	});

	it('changes nothing for a signed update the machine has not approved, and keeps the old ones if rejected', async () => {
		// The gateway asks, with a valid signature from a trusted passkey, to trust only a passkey of its own.
		const evil = mallory();
		const { ref, challenge: c } = await pinsChallenge();
		const evilKey = crypto.createPublicKey(evil.creds[0]!.key).export({ format: 'der', type: 'spki' });
		const swapped = [{ id: credId(evil), publicKey: b64u(evilKey), alg: -7, name: 'evil' }];
		expect(await pinsUpdate(ref, swapped, sign(f.authenticator, 0, c))).toMatchObject({ ok: true, pending: true });
		const before = machine.connector.pins.map((p) => p.id).sort();
		expect(before).toEqual([credId(f.authenticator), added].sort());
		// Without the approval on the machine, the gateway's passkey still opens nothing.
		const s = await challenge();
		expect(await verify(s.sessionId, evil.get({ challenge: s.challenge }))).toMatchObject({ ok: false, reason: 'signed with a passkey this machine does not trust' });

		expect(machine.connector.rejectPins()).toBe(true);
		expect(machine.connector.pins.map((p) => p.id).sort()).toEqual(before);
		await until(() => link().pinsDecision?.reason === 'rejected');
		expect((await f.browser.request(`${origin}/machines`)).text).toContain('Rejected on the machine');
		expect((await gw.store.listAudit(null)).map((r) => r.kind)).toContain('device.pins_rejected');
	});

	it('refuses a session signature as a pins update, and a pins signature as a session', async () => {
		const s = await challenge();
		const p = await pinsChallenge();
		const sessionSigned = sign(f.authenticator, 0, s.challenge);
		expect(await pinsUpdate(p.ref, machine.connector.pins, sessionSigned)).toMatchObject({ ok: false, reason: 'signed a challenge for another purpose' });
		const p2 = await pinsChallenge();
		const s2 = await challenge();
		expect(await verify(s2.sessionId, sign(f.authenticator, 0, p2.challenge))).toMatchObject({ ok: false, reason: 'signed a challenge for another purpose' });
		expect(machine.connector.pendingPins).toBeUndefined();
	});

	it('refuses an update signed by a passkey it does not trust, from the gateway or anyone', async () => {
		const pins = await f.browser.postJson(`${origin}/machines/${machine.deviceId}/pins/options`, {});
		const r = await f.browser.request(`${origin}/machines/${machine.deviceId}/pins/verify`, { json: { ref: pins.ref, response: mallory().get({ challenge: pins.options.challenge }) } });
		expect(r.status).toBe(403);
		expect(JSON.parse(r.text).error).toContain('signed with a passkey this machine does not trust');
		expect(machine.connector.pins).toHaveLength(2);
		expect(machine.connector.pendingPins).toBeUndefined();
		expect((await gw.store.listAudit(null)).map((a) => a.kind)).toContain('device.pins_refused');
	});

	it('stops trusting a removed passkey once the machine approves the update', async () => {
		const removed = credId(f.authenticator);
		expect((await f.browser.request(`${origin}/account/passkeys/${removed}/remove`, { form: {} })).status).toBe(303);
		expect((await f.browser.request(`${origin}/machines`)).text).toContain('it still trusts 1 passkey you removed');
		expect(JSON.parse((await askForPins(1)).text)).toMatchObject({ ok: true, pending: true });
		expect(machine.connector.approvePins()).toBe(true);
		expect(machine.connector.pins.map((p) => p.id)).toEqual([added]);
		await until(() => link().pins.length === 1);
		const a = await challenge();
		expect(await verify(a.sessionId, sign(f.authenticator, 0, a.challenge))).toMatchObject({ ok: false, reason: 'signed with a passkey this machine does not trust' });
		const relay = await openMachine(f, machine.deviceId);
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});

	it('lets a waiting change expire after an hour, keeping the passkeys it trusts', async () => {
		const { ref, challenge: c } = await pinsChallenge();
		expect(await pinsUpdate(ref, machine.connector.pins, sign(f.authenticator, 1, c))).toMatchObject({ ok: true, pending: true });
		const { Connector } = await import('../src/connector/connector.js');
		// A connector that kept this change across a restart, an hour and more ago, drops it.
		const restarted = new Connector({ gateway: origin, app: wh.url, privateKey: crypto.generateKeyPairSync('ed25519').privateKey, pins: machine.connector.pins, pendingPins: { ...machine.connector.pendingPins!, requestedAt: Date.now() - 60 * 60_000 - 1 } });
		expect(restarted.pendingPins).toBeUndefined();
		expect(machine.connector.rejectPins(ref)).toBe(true);
	});
});

describe('older peers', () => {
	it('pairs and opens an older connector (protocol 1) with a step-up, as before', async () => {
		const old = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 1, name: 'Old machine' });
		try {
			expect(old.connector.pins).toEqual([]);
			const l = gw.hub.link(old.deviceId)!;
			expect(l.protocol).toBe(1);
			expect((await f.browser.request(`${origin}/machines`)).text).toContain('Update its Wheelhouse to have it check each session');
			await gw.store.db.query('update sessions set stepup_at = $1', [Date.now() - STEPUP_FRESH - 1000]);
			const asked = await f.browser.request(`${origin}/machines/${old.deviceId}/open`, { form: { stepup: '' } });
			expect(asked.status).toBe(401);
			expect(asked.text).toContain('Confirm it is you');
			const relay = await openMachine(f, old.deviceId);
			expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
		} finally {
			old.connector.stop();
		}
	}, 30_000);

	it('pairs through a gateway that speaks only version 1 without pins, and serves its sessions as before', async () => {
		const port = await freePort();
		const oldOrigin = `http://old.test:${port}`;
		const oldGw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: oldOrigin, PORT: String(port) }), { protocol: 1 });
		await oldGw.listen(port, '127.0.0.1');
		const g = newFlow(oldOrigin, loopbackLookup);
		let m: Awaited<ReturnType<typeof pairMachine>> | undefined;
		try {
			const { token } = await oldGw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'old' });
			await acceptInvite(g, `${oldOrigin}/invite/${token}`, 'Chris');
			m = await pairMachine(g, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false });
			expect(m.connector.pins).toEqual([]);
			expect(m.connector.protocol).toBe(1);
			const relay = await openMachine(g, m.deviceId);
			expect((await g.browser.request(`${relay}/api/echo`)).status).toBe(200);
		} finally {
			m?.connector.stop();
			await oldGw.close();
		}
	}, 30_000);
});

/** A step-up ceremony's body, signed. */
async function stepupBody() {
	const { ceremonyId, options } = await f.browser.postJson(`${origin}/auth/options`, { purpose: 'stepup' });
	return { ceremonyId, response: f.authenticator.get(options) };
}
