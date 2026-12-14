// A ship's fleet (protocol.md §6.11): `GET /v1/fleet`, signed with the ship's device key, answers its
// own fleet and nobody else's; a connector that says `fleet` hears `fleet.changed` when, and only when,
// its document reads differently; and one that says `serve: false` hears it without serving remotes.
import crypto from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { FEATURE_KEYS } from '../src/entitlements/catalogue.js';
import { FLEET_SCHEMA, type FleetDocument } from '../src/fleet.js';
import { createGatewayRuntime, type GatewayRuntime } from '../src/gateway/runtime.js';
import { connectMessage, fleetMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { Device, User } from '../src/store.js';
import { Browser, freePort, loopbackLookup } from './helpers.js';

type Key = ReturnType<typeof newKeyPair>['privateKey'];
interface Ship {
	device: Device;
	key: Key;
}

let gw: Gateway;
let origin: string;
let priya: User;
let dev: User;
let mine: Ship;
let devs: Ship;
let companyId: string;
let paymentsId: string;
const sockets = new Set<WebSocket>();

async function ship(user: User, name: string): Promise<Ship> {
	const key = newKeyPair().privateKey;
	return { device: await gw.store.addHostedDevice(user.id, name, publicKeyB64u(key), 'darwin-arm64', '0.42.0'), key };
}

function fleetHeaders(s: Ship, o: { ts?: number; nonce?: string; signer?: Key; deviceId?: string } = {}): Record<string, string> {
	const deviceId = o.deviceId ?? s.device.id;
	const ts = o.ts ?? Date.now();
	const nonce = o.nonce ?? crypto.randomBytes(16).toString('base64url');
	return { 'x-whc-device': deviceId, 'x-whc-ts': String(ts), 'x-whc-nonce': nonce, 'x-whc-sig': sign(o.signer ?? s.key, fleetMessage(deviceId, ts, nonce)) };
}

const browser = new Browser(loopbackLookup);

async function getFleet(s: Ship, o: Parameters<typeof fleetHeaders>[1] = {}, method = 'GET') {
	const res = await browser.request(`${origin}/v1/fleet`, { method, headers: fleetHeaders(s, o) });
	return { status: res.status, body: JSON.parse(res.text) as FleetDocument & { error?: string } };
}

const fleetOf = async (s: Ship) => {
	const r = await getFleet(s);
	expect(r.status).toBe(200);
	return r.body;
};

/** A connector socket, authenticated, with every control message it receives after `ready` kept in order. */
async function connect(s: Ship, auth: Record<string, unknown> = {}, at = origin) {
	const ws = new WebSocket(`${at.replace(/^http/, 'ws')}/v1/connect`, [], { lookup: loopbackLookup } as never);
	sockets.add(ws);
	const seen: Record<string, unknown>[] = [];
	const waiting: ((m: Record<string, unknown>) => void)[] = [];
	ws.on('message', (data) => {
		const m = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as Record<string, unknown>;
		if (m.t === 'ping') return ws.send(JSON.stringify({ t: 'pong', ts: m.ts }));
		const w = waiting.shift();
		if (w) w(m);
		else seen.push(m);
	});
	const next = (ms = 5000) =>
		new Promise<Record<string, unknown>>((resolve, reject) => {
			const m = seen.shift();
			if (m) return resolve(m);
			const timer = setTimeout(() => reject(new Error('no message')), ms);
			waiting.push((v) => {
				clearTimeout(timer);
				resolve(v);
			});
		});
	const hello = await next();
	ws.send(
		JSON.stringify({
			t: 'auth',
			protocol: 2,
			deviceId: s.device.id,
			sig: sign(s.key, connectMessage(String(hello.nonce), s.device.id)),
			agent: { name: 'wheelhouse', version: '0.42.0' },
			features: [],
			pins: [],
			...auth
		})
	);
	const ready = await next();
	/** Nothing arrives within `ms`. */
	const quiet = async (ms = 300) => {
		await new Promise((r) => setTimeout(r, ms));
		return seen.length === 0;
	};
	return { ws, ready, next, quiet };
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port) }));
	await gw.listen(port, '127.0.0.1');
	priya = await gw.store.createUser('Priya', false);
	dev = await gw.store.createUser('Dev Kapoor', false);
	mine = await ship(priya, 'priya-mbp');
	devs = await ship(dev, 'dev-mini');

	// A company fleet Dev owns, with a Payments team Priya is on.
	companyId = crypto.randomUUID();
	paymentsId = crypto.randomUUID();
	const now = Date.now();
	await gw.store.db.query("insert into organizations (id, slug, name, kind, created_by, created_at) values ($1, 'larkspur', 'Larkspur Market', 'company', $2, $3)", [companyId, dev.id, now]);
	await gw.store.db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1, $2, 'owner', $4), ($1, $3, 'member', $4)", [companyId, dev.id, priya.id, now]);
	await gw.store.db.query("insert into teams (id, slug, name, created_by, created_at, org_id) values ($1, 'payments', 'Payments squad', $2, $3, $4)", [paymentsId, dev.id, now, companyId]);
	await gw.store.db.query("insert into team_members (team_id, user_id, role, joined_at) values ($1, $2, 'member', $3)", [paymentsId, priya.id, now]);
}, 60_000);

afterEach(() => {
	for (const ws of sockets) ws.terminate();
	sockets.clear();
});

afterAll(async () => {
	await gw?.close();
});

describe('GET /v1/fleet', () => {
	it("answers the ship's personal fleet, its person's role and every feature, resolved", async () => {
		const doc = await fleetOf(mine);
		const personal = await gw.store.personalOrg(priya.id);
		expect(doc).toMatchObject({
			schema: FLEET_SCHEMA,
			refresh_after_s: 900,
			gateway: { url: origin, modules: ['remote-access', 'second-mate-ssh-tunnel'] },
			org: { id: personal.id, slug: personal.slug, name: 'Priya', kind: 'personal', plan: 'self_hosted' },
			me: { id: priya.id, name: 'Priya', login: null, org_role: 'owner', teams: [] },
			ship: { id: mine.device.id, name: 'priya-mbp', kind: 'computer' }
		});
		expect(typeof doc.version).toBe('string');
		expect(Math.abs(doc.issued_at - Date.now())).toBeLessThan(60_000);
		expect(Object.keys(doc.features)).toEqual(FEATURE_KEYS);
		expect(doc.features.remotes).toEqual({ on: true, limits: { devices: null, relay_sessions: null } });
		// No provisioner here, and no Docket: what the gateway doesn't run is off, and says so.
		expect(doc.features.cloud_second_mates).toMatchObject({ on: false, reason: 'not_on_this_gateway' });
		expect(doc.features.knowledge).toMatchObject({ on: false, reason: 'not_on_this_gateway', teams: [] });
		expect(doc.features.teams).toMatchObject({ on: true, teams: [] });
		expect(doc.features.reviews).toMatchObject({ on: false, reason: 'not_on_this_gateway' });
		// It carries no secrets: nothing but what the person may see about their own fleet.
		expect(JSON.stringify(doc)).not.toMatch(/public_key|token|docket_key/i);
	});

	it('gives the same version while nothing changes', async () => {
		expect((await fleetOf(mine)).version).toBe((await fleetOf(mine)).version);
	});

	it('answers only a request the ship itself signed, once, on time', async () => {
		const stranger = newKeyPair().privateKey;
		expect((await getFleet(mine, { signer: stranger })).body.error).toBe('unknown_device');
		expect((await getFleet(mine, { signer: stranger })).status).toBe(401);
		// Another ship's id with this ship's signature: still only that ship's key counts.
		expect((await getFleet(mine, { deviceId: devs.device.id })).status).toBe(401);
		expect((await getFleet(mine, { deviceId: crypto.randomUUID() })).status).toBe(401);
		expect((await getFleet(mine, { ts: Date.now() - 6 * 60_000 })).status).toBe(400);
		const nonce = crypto.randomBytes(16).toString('base64url');
		expect((await getFleet(mine, { nonce })).status).toBe(200);
		expect((await getFleet(mine, { nonce })).status).toBe(400);
		expect((await getFleet(mine, { nonce: 'short' })).status).toBe(400);
		expect((await browser.request(`${origin}/v1/fleet`)).status).toBe(400);
		expect((await getFleet(mine, {}, 'POST')).status).toBe(405);
	});

	it('refuses a removed ship and a disabled account', async () => {
		const gone = await ship(priya, 'old laptop');
		await gw.store.revokeDevice(gone.device.id);
		expect(await getFleet(gone)).toMatchObject({ status: 403, body: { error: 'not_allowed' } });
		const ex = await gw.store.createUser('Ex', false);
		const exShip = await ship(ex, 'ex-laptop');
		await gw.store.setUserDisabled(ex.id, true);
		expect((await getFleet(exShip)).status).toBe(403);
	});

	it("scopes everything to the ship's own fleet: its org, its person's role, their teams there", async () => {
		const company = await ship(priya, 'priya-work');
		await gw.store.db.query('update devices set org_id = $2 where id = $1', [company.device.id, companyId]);
		await gw.entitlements.setOrgFeature(companyId, 'cloud_second_mates', { enabled: false, limits: {}, why: 'Larkspur uses machines in its own AWS account.', by: dev.id });
		await gw.entitlements.setOrgFeature(companyId, 'teams', { enabled: false, limits: {}, why: 'Teams are made by admins.', by: dev.id });
		await gw.entitlements.setTeamFeature({ id: paymentsId, org_id: companyId }, 'teams', { enabled: true, limits: {}, why: '', by: dev.id });

		const doc = await fleetOf(company);
		expect(doc.org).toEqual({ id: companyId, slug: 'larkspur', name: 'Larkspur Market', kind: 'company', plan: 'self_hosted' });
		expect(doc.me).toMatchObject({ id: priya.id, org_role: 'member', teams: [{ slug: 'payments', name: 'Payments squad', role: 'member' }] });
		// Off for the fleet by its owner, with the owner's name and words, never their id.
		expect(doc.features.teams).toMatchObject({ on: false, reason: 'off_by_org', by: 'Dev Kapoor', why: 'Teams are made by admins.', teams: ['payments'] });
		// The gateway runs no machines, so that answer comes first, whatever the org says.
		expect(doc.features.cloud_second_mates).toMatchObject({ on: false, reason: 'not_on_this_gateway' });

		// Her personal ship sees none of it, and Dev's sees his own fleet.
		const personal = await fleetOf(mine);
		expect(personal.org.kind).toBe('personal');
		expect(personal.features.teams).toMatchObject({ on: true, teams: [] });
		expect((await fleetOf(devs)).org).toMatchObject({ kind: 'personal', name: 'Dev Kapoor' });
		expect((await fleetOf(devs)).me).toMatchObject({ id: dev.id, org_role: 'owner', teams: [] });
	});
});

describe('fleet.changed', () => {
	it('tells a connector that asked for it the current version once ready, and again when its fleet changes', async () => {
		const s = await ship(priya, 'priya-notify');
		const c = await connect(s, { features: ['fleet'] });
		expect(c.ready).toMatchObject({ t: 'ready', features: ['fleet'] });
		expect(c.ready.serve).toBeUndefined();
		const first = await c.next();
		expect(first).toEqual({ t: 'fleet.changed', version: (await fleetOf(s)).version });

		const personal = await gw.store.personalOrg(priya.id);
		await gw.entitlements.setOrgFeature(personal.id, 'remotes', { enabled: true, limits: { relay_sessions: 3 }, why: '', by: priya.id });
		const changed = await c.next();
		expect(changed.t).toBe('fleet.changed');
		expect(changed.version).not.toBe(first.version);
		const doc = await fleetOf(s);
		expect(doc.version).toBe(changed.version);
		expect(doc.features.remotes.limits.relay_sessions).toBe(3);

		// Setting it the same again changes nothing the ship would show, so says nothing.
		await gw.entitlements.setOrgFeature(personal.id, 'remotes', { enabled: true, limits: { relay_sessions: 3 }, why: '', by: priya.id });
		expect(await c.quiet()).toBe(true);
	});

	it("is scoped to the ship's own fleet: another fleet's change says nothing to it", async () => {
		const s = await ship(dev, 'dev-notify');
		const c = await connect(s, { features: ['fleet'] });
		await c.next();
		const priyas = await gw.store.personalOrg(priya.id);
		await gw.entitlements.setOverride(priyas.id, 'cloud_firstmate', { state: 'off', limits: {}, reason: 'paused', by: null });
		await gw.entitlements.setOrgFeature(companyId, 'events', { enabled: false, limits: {}, why: 'later', by: dev.id });
		await gw.fleet.changed();
		expect(await c.quiet()).toBe(true);

		const own = await gw.store.personalOrg(dev.id);
		await gw.entitlements.setOverride(own.id, 'remotes', { state: null, limits: { devices: 4 }, reason: 'custom quota', by: null });
		expect((await c.next()).version).toBe((await fleetOf(s)).version);
	});

	it('picks up what nothing told it of, such as joining a team, on the sweep', async () => {
		const s = await ship(dev, 'dev-team');
		await gw.store.db.query('update devices set org_id = $2 where id = $1', [s.device.id, companyId]);
		const c = await connect(s, { features: ['fleet'] });
		await c.next();
		await gw.store.db.query("insert into team_members (team_id, user_id, role, joined_at) values ($1, $2, 'owner', $3)", [paymentsId, dev.id, Date.now()]);
		gw.fleet.sweep();
		const changed = await c.next();
		const doc = await fleetOf(s);
		expect(changed.version).toBe(doc.version);
		expect(doc.me.teams).toEqual([{ slug: 'payments', name: 'Payments squad', role: 'owner' }]);
		await gw.store.db.query('delete from team_members where team_id = $1 and user_id = $2', [paymentsId, dev.id]);
	});

	it('is never sent to a connector that did not ask for it: older Wheelhouses see nothing new', async () => {
		const s = await ship(priya, 'priya-old');
		const c = await connect(s);
		expect(c.ready.features).toEqual([]);
		expect(c.ready.serve).toBeUndefined();
		expect(gw.hub.isOnline(s.device.id)).toBe(true);
		const personal = await gw.store.personalOrg(priya.id);
		await gw.entitlements.setOrgFeature(personal.id, 'remotes', { enabled: true, limits: { relay_sessions: 2 }, why: '', by: priya.id });
		expect(await c.quiet()).toBe(true);
	});
});

describe('serve: false', () => {
	it('keeps a ship in its fleet without serving remotes: it hears fleet.changed, and counts as offline for relaying', async () => {
		const s = await ship(priya, 'priya-quiet');
		const c = await connect(s, { features: ['fleet'], serve: false });
		expect(c.ready).toMatchObject({ t: 'ready', features: ['fleet'], serve: false });
		expect((await c.next()).t).toBe('fleet.changed');
		expect(gw.hub.connected(s.device.id)).toBeDefined();
		expect(gw.hub.link(s.device.id)).toBeUndefined();
		expect(gw.hub.isOnline(s.device.id)).toBe(false);

		// Starting remotes is a new socket that serves; it replaces the quiet one.
		const serving = await connect(s, { features: ['fleet'] });
		expect(serving.ready.serve).toBeUndefined();
		expect(gw.hub.isOnline(s.device.id)).toBe(true);
	});
});

describe('a gateway without a fleet service', () => {
	let runtime: GatewayRuntime;
	let at: string;
	beforeAll(async () => {
		const port = await freePort();
		at = `http://whc.test:${port}`;
		runtime = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: at, PORT: String(port) }));
		await runtime.listen(port, '127.0.0.1');
	}, 60_000);
	afterAll(async () => {
		await runtime?.close();
	});

	it("doesn't take `fleet`, so a connector knows to expect no fleet.changed from it", async () => {
		const user = await runtime.store.createUser('Self-hosted owner', false);
		const key = newKeyPair().privateKey;
		const device = await runtime.store.addHostedDevice(user.id, 'own', publicKeyB64u(key), 'linux-x64');
		const c = await connect({ device, key }, { features: ['fleet'] }, at);
		expect(c.ready.features).toEqual([]);
		expect(await c.quiet()).toBe(true);
	});
});
