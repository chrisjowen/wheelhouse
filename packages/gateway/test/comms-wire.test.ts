// Fleet comms over the connector socket (protocol.md §6.15): a connector that says `comms` is told the
// fleets it may follow, catches up from a cursor (or is told to start from a snapshot), then hears each
// event once, in order; its person's client ids reach only them; and a fleet that removes the ship, or
// switches fleet chat off, stops reaching it at once. A connector that doesn't say `comms` hears none of it.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { connectMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { Device, Organization, OrgRole, User } from '../src/store.js';
import { freePort, loopbackLookup } from './helpers.js';

type Key = ReturnType<typeof newKeyPair>['privateKey'];
interface Ship {
	device: Device;
	key: Key;
}
type Msg = Record<string, unknown>;
type Fleet = Organization & { role: OrgRole };

let gw: Gateway;
let origin: string;
let dev: User, priya: User, cal: User;
let devs: Ship, priyas: Ship, cals: Ship;
let orgId: string;
const sockets = new Set<WebSocket>();

async function ship(user: User, name: string): Promise<Ship> {
	const key = newKeyPair().privateKey;
	return { device: await gw.store.addHostedDevice(user.id, name, publicKeyB64u(key), 'darwin-arm64', '0.57.0'), key };
}

/** A connector socket, authenticated, with every control message after `ready` kept in order. */
async function connect(s: Ship, features: string[] = ['comms']) {
	const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/v1/connect`, [], { lookup: loopbackLookup } as never);
	sockets.add(ws);
	const seen: Msg[] = [];
	const waiting: ((m: Msg) => void)[] = [];
	ws.on('message', (data) => {
		const m = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as Msg;
		if (m.t === 'ping') return ws.send(JSON.stringify({ t: 'pong', ts: m.ts }));
		const w = waiting.shift();
		if (w) w(m);
		else seen.push(m);
	});
	const next = (ms = 5000) =>
		new Promise<Msg>((resolve, reject) => {
			const m = seen.shift();
			if (m) return resolve(m);
			const timer = setTimeout(() => reject(new Error('no message')), ms);
			waiting.push((v) => {
				clearTimeout(timer);
				resolve(v);
			});
		});
	/** The next message of type `t`, skipping others (presence, say). */
	const nextOf = async (t: string, ms = 5000): Promise<Msg> => {
		for (;;) {
			const m = await next(ms);
			if (m.t === t) return m;
		}
	};
	const hello = await next();
	ws.send(
		JSON.stringify({
			t: 'auth',
			protocol: 2,
			deviceId: s.device.id,
			sig: sign(s.key, connectMessage(String(hello.nonce), s.device.id)),
			agent: { name: 'wheelhouse', version: '0.57.0' },
			features,
			pins: []
		})
	);
	const ready = await next();
	const send = (m: Msg) => ws.send(JSON.stringify(m));
	/** Nothing but presence arrives within `ms`. */
	const quiet = async (ms = 300) => {
		await new Promise((r) => setTimeout(r, ms));
		return seen.filter((m) => m.t !== 'comms.presence').length === 0;
	};
	return { ws, ready, next, nextOf, send, quiet };
}

const fleetOf = async (u: User) => (await gw.fleets.of('larkspur', u.id)) as Fleet;
const post = async (u: User, text: string, clientId?: string) => (await gw.comms.post(await fleetOf(u), u.id, { text, clientId })).event;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port) }));
	await gw.listen(port, '127.0.0.1');
	dev = await gw.store.createUser('Dev Kapoor', false);
	priya = await gw.store.createUser('Priya Shah', false);
	cal = await gw.store.createUser('Cal Moss', false);
	devs = await ship(dev, 'dev-mini');
	priyas = await ship(priya, 'priya-mbp');
	cals = await ship(cal, 'cal-air');
	orgId = crypto.randomUUID();
	const now = Date.now();
	await gw.store.db.query("insert into organizations (id, slug, name, kind, created_by, created_at) values ($1, 'larkspur', 'Larkspur Market', 'company', $2, $3)", [orgId, dev.id, now]);
	await gw.store.db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1, $2, 'owner', $4), ($1, $3, 'member', $4)", [orgId, dev.id, priya.id, now]);
	await gw.store.grants.connect(orgId, [devs.device.id], dev.id);
	await gw.store.grants.connect(orgId, [priyas.device.id], priya.id);
}, 60_000);

afterEach(() => {
	for (const ws of sockets) ws.terminate();
	sockets.clear();
});

afterAll(async () => {
	await gw?.close();
});

describe('comms on the connector socket', () => {
	it('takes `comms` and lists the fleets the ship may follow; a ship in none of them follows none', async () => {
		const c = await connect(devs);
		expect(c.ready).toMatchObject({ t: 'ready', features: ['comms'] });
		expect(await c.next()).toEqual({ t: 'comms.fleets', v: 1, fleets: [{ id: orgId, slug: 'larkspur', name: 'Larkspur Market', role: 'owner' }] });

		const outsider = await connect(cals);
		expect(await outsider.next()).toEqual({ t: 'comms.fleets', v: 1, fleets: [] });
		outsider.send({ t: 'comms.since', fleet: 'larkspur', after: 0, ref: 'r1' });
		expect(await outsider.next()).toMatchObject({ t: 'comms.batch', fleet: 'larkspur', ref: 'r1', error: 'not_found' });
	});

	it('catches up from a cursor, then pushes each event once, in order, with client ids only to their sender', async () => {
		const first = await post(dev, 'Morning, crew.');
		const d = await connect(devs);
		const p = await connect(priyas);
		await d.nextOf('comms.fleets');
		await p.nextOf('comms.fleets');

		// Nothing is pushed before the connector says where it is.
		await post(priya, 'Before anyone asked.');
		expect(await d.quiet()).toBe(true);

		// No cursor: start from a snapshot.
		d.send({ t: 'comms.since', fleet: 'larkspur', ref: 'a' });
		const reset = await d.nextOf('comms.batch');
		expect(reset).toMatchObject({ fleet: 'larkspur', ref: 'a', v: 1, events: [], more: false, snapshotRequired: true });

		d.send({ t: 'comms.since', fleet: 'larkspur', after: first.cursor - 1 });
		const batch = await d.nextOf('comms.batch');
		const events = batch.events as { cursor: number; kind: string; body: Msg; clientId?: string }[];
		expect(events.map((e) => e.body.text)).toEqual(['Morning, crew.', 'Before anyone asked.']);
		expect(batch).toMatchObject({ more: false, snapshotRequired: false, cursor: events.at(-1)!.cursor });
		p.send({ t: 'comms.since', fleet: 'larkspur', after: batch.cursor });
		expect(await p.nextOf('comms.batch')).toMatchObject({ events: [], cursor: batch.cursor, snapshotRequired: false });

		const live = await post(dev, 'Shipping the gateway fix.', 'dev-msg-0001');
		const mine = await d.nextOf('comms.event');
		const theirs = await p.nextOf('comms.event');
		expect(mine).toMatchObject({ fleet: 'larkspur', event: { cursor: live.cursor, kind: 'post', body: { text: 'Shipping the gateway fix.' }, clientId: 'dev-msg-0001' } });
		expect(theirs).toMatchObject({ fleet: 'larkspur', event: { cursor: live.cursor, actor: { id: dev.id, mate: false } } });
		expect((theirs.event as Msg).clientId).toBeUndefined();

		// A retry posts nothing, so nothing more is pushed.
		await post(dev, 'Shipping the gateway fix.', 'dev-msg-0001');
		const second = await post(priya, 'Nice.');
		expect((await d.nextOf('comms.event')).event).toMatchObject({ cursor: second.cursor });
	});

	it('pages a long catch-up with `more`, and refuses a bad cursor', async () => {
		const d = await connect(devs);
		await d.nextOf('comms.fleets');
		d.send({ t: 'comms.since', fleet: 'larkspur', after: -4 });
		expect(await d.nextOf('comms.batch')).toMatchObject({ error: 'bad_request' });
		d.send({ t: 'comms.since', fleet: 'larkspur', after: 10 ** 12 });
		expect(await d.nextOf('comms.batch')).toMatchObject({ snapshotRequired: true });

		const from = (await post(dev, 'page start')).cursor - 1;
		for (let i = 0; i < 205; i++) await post(dev, `line ${i}`);
		d.send({ t: 'comms.since', fleet: 'larkspur', after: from });
		const one = await d.nextOf('comms.batch');
		expect((one.events as unknown[]).length).toBe(200);
		expect(one.more).toBe(true);
		// Not live until caught up.
		await post(priya, 'during paging');
		d.send({ t: 'comms.since', fleet: 'larkspur', after: one.cursor });
		const two = await d.nextOf('comms.batch');
		expect(two.more).toBe(false);
		expect((two.events as { body: Msg }[]).at(-1)!.body.text).toBe('during paging');
		const after = await post(priya, 'live again');
		expect((await d.nextOf('comms.event')).event).toMatchObject({ cursor: after.cursor });
	});

	it('stops at once when the fleet removes the ship, or switches fleet chat off', async () => {
		const p = await connect(priyas);
		await p.nextOf('comms.fleets');
		p.send({ t: 'comms.since', fleet: 'larkspur', after: (await gw.comms.store.cursor(orgId)) });
		await p.nextOf('comms.batch');

		await gw.store.grants.remove(orgId, [priyas.device.id], priya.id);
		expect(await p.nextOf('comms.fleets')).toMatchObject({ fleets: [] });
		await post(dev, 'Not for Priya’s ship any more.');
		expect(await p.quiet()).toBe(true);
		await gw.store.grants.connect(orgId, [priyas.device.id], priya.id);
		expect(await p.nextOf('comms.fleets')).toMatchObject({ fleets: [{ slug: 'larkspur' }] });

		await gw.entitlements.setOverride(orgId, 'fleet_chat', { state: 'off', limits: {}, reason: 'test', by: null });
		try {
			expect(await p.nextOf('comms.fleets')).toMatchObject({ fleets: [] });
			p.send({ t: 'comms.since', fleet: 'larkspur', after: 0 });
			expect(await p.nextOf('comms.batch')).toMatchObject({ error: 'not_found' });
		} finally {
			await gw.entitlements.setOverride(orgId, 'fleet_chat', { state: null, limits: {}, reason: 'test', by: null });
		}
		expect(await p.nextOf('comms.fleets')).toMatchObject({ fleets: [{ slug: 'larkspur' }] });
	});

	it('survives a fleet being unfollowed while its catch-up is still in flight', async () => {
		const d = await connect(devs);
		await d.nextOf('comms.fleets');
		const cursor = await gw.comms.store.cursor(orgId);
		const original = gw.comms.since.bind(gw.comms);
		let release = () => {};
		const gate = new Promise<void>((resolve) => {
			release = resolve;
		});
		gw.comms.since = (async (...args: Parameters<typeof original>) => {
			await gate;
			return original(...args);
		}) as typeof original;
		try {
			d.send({ t: 'comms.since', fleet: 'larkspur', after: cursor, ref: 'race' });
			// Give the handler time to reach, and block on, the gated `comms.since` call.
			await new Promise((r) => setTimeout(r, 20));
			await gw.entitlements.setOverride(orgId, 'fleet_chat', { state: 'off', limits: {}, reason: 'test', by: null });
			expect(await d.nextOf('comms.fleets')).toMatchObject({ fleets: [] });
			release();
			// Unfollowed mid-catch-up: no crash, and no answer for a fleet it no longer follows.
			expect(await d.quiet()).toBe(true);
		} finally {
			gw.comms.since = original;
			await gw.entitlements.setOverride(orgId, 'fleet_chat', { state: null, limits: {}, reason: 'test', by: null });
		}
		expect(await d.nextOf('comms.fleets')).toMatchObject({ fleets: [{ slug: 'larkspur' }] });
	});

	it('tells a person’s own reads to their ship, and presence without tasks or machines', async () => {
		const d = await connect(devs);
		await d.nextOf('comms.fleets');
		d.send({ t: 'comms.since', fleet: 'larkspur', after: await gw.comms.store.cursor(orgId) });
		await d.nextOf('comms.batch');
		const room = await gw.comms.store.crewRoom(orgId);
		const e = await post(priya, 'Read me.');
		await d.nextOf('comms.event');
		await gw.comms.read(await fleetOf(dev), dev.id, { topic: room.id, cursor: e.cursor });
		expect(await d.nextOf('comms.read')).toEqual({ t: 'comms.read', fleet: 'larkspur', topic: room.id, cursor: e.cursor });

		await gw.comms.headsDown(await fleetOf(priya), priya.id, { on: true });
		const presence = await d.nextOf('comms.presence');
		const people = presence.people as Msg[];
		expect(people.find((x) => x.id === priya.id)).toMatchObject({ presence: 'heads_down' });
		for (const person of people) expect(Object.keys(person).sort()).toEqual(['id', 'login', 'mateAboard', 'name', 'presence', 'role']);
		await gw.comms.headsDown(await fleetOf(priya), priya.id, { on: false });
	});

	it('says nothing of comms to a connector that didn’t ask', async () => {
		const c = await connect(devs, []);
		expect(c.ready).toMatchObject({ features: [] });
		c.send({ t: 'comms.since', fleet: 'larkspur', after: 0 });
		await post(dev, 'Unheard.');
		expect(await c.quiet()).toBe(true);
	});
});
