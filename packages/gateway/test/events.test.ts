// Events, stage G1 (docs/events.md): the catalogue's limits and plan quotas, the capture host, Custom
// (signed) sources with their sealed secrets and receipts, and Fleetyard's Events pages. Nothing an
// event carries is kept, and a secret is shown once and never printed, stored or logged in the clear.
import crypto from 'node:crypto';
import http from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { classifyHost, loadConfig } from '../src/config.js';
import { openPglite, type Db } from '../src/db.js';
import { FEATURES } from '../src/entitlements/catalogue.js';
import { PLANS, SHIP_KINDS } from '../src/entitlements/plans.js';
import { Entitlements, gatewayOffers } from '../src/entitlements/service.js';
import { Capture } from '../src/events/capture.js';
import {
	EventStore,
	ROTATION_OVERLAP_MS,
	SOURCE_CEILINGS,
	SecretBox,
	checkCustomSignature,
	customKind,
	customSignature,
	daySharePortion,
	kindAccepted,
	type EventSource
} from '../src/events/sources.js';
import { parseKinds } from '../src/control/event-routes.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { fleetEventRoute, fleetEvents } from '../src/connector/fleets.js';
import { createGateway, type Gateway } from '../src/server.js';
import { Store } from '../src/store.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { Browser, freePort, github, loopbackLookup } from './helpers.js';

const SEAL_KEY = 'test-seal-key-0123456789abcdef0123456789';

describe('the catalogue and plans', () => {
	it('gives events its four count limits, and events.send its kinds', () => {
		expect(FEATURES.events.limits).toEqual({ sources: 'count', events_per_day: 'count', retention_days: 'count', queue_per_ship: 'count' });
		expect(FEATURES['events.send']).toMatchObject({ limits: { kinds: 'list' }, team: true });
	});

	it('sets each plan’s quotas as the spec’s table, and keeps events out of beta', () => {
		expect(PLANS.free.features.events.limits).toEqual({ sources: 3, events_per_day: 1_000, retention_days: 3, queue_per_ship: 1_000 });
		expect(PLANS.team.features.events.limits).toEqual({ sources: 25, events_per_day: 20_000, retention_days: 7, queue_per_ship: 1_000 });
		expect(PLANS.enterprise.features.events.limits).toEqual({ sources: 100, events_per_day: 100_000, retention_days: 30, queue_per_ship: 5_000 });
		// A limit a grant leaves out is unlimited: self-hosted has no source or day limit.
		expect(PLANS.self_hosted.features.events.limits).toEqual({ retention_days: 7, queue_per_ship: 1_000 });
		expect('events' in PLANS.beta.features).toBe(false);
		expect('events.send' in PLANS.free.features).toBe(false);
		for (const plan of ['team', 'enterprise', 'self_hosted'] as const) expect(PLANS[plan].features['events.send'].limits).toEqual({ kinds: SHIP_KINDS });
	});

	it('offers events and events.send only on a gateway with a capture host', () => {
		expect(gatewayOffers({ docket: false }).offers.has('events')).toBe(false);
		const offers = gatewayOffers({ docket: false, hooks: true }).offers;
		expect(offers.has('events') && offers.has('events.send')).toBe(true);
	});
});

describe('the capture host’s settings', () => {
	const env = { WHC_PUBLIC_URL: 'https://gateway.example.net' };

	it('takes WHC_HOOKS_HOST and WHC_HOOKS_SEAL_KEY together, or neither', () => {
		expect(loadConfig(env).hooks).toBeUndefined();
		expect(loadConfig({ ...env, WHC_HOOKS_HOST: 'Hooks.Gateway.Example.net', WHC_HOOKS_SEAL_KEY: SEAL_KEY }).hooks).toEqual({ host: 'hooks.gateway.example.net', sealKey: SEAL_KEY });
		expect(() => loadConfig({ ...env, WHC_HOOKS_HOST: 'hooks.gateway.example.net' })).toThrow('together');
		expect(() => loadConfig({ ...env, WHC_HOOKS_SEAL_KEY: SEAL_KEY })).toThrow('together');
	});

	it('refuses the control host itself, a name that isn’t a host, and a short seal key, never echoing the key', () => {
		expect(() => loadConfig({ ...env, WHC_HOOKS_HOST: 'gateway.example.net', WHC_HOOKS_SEAL_KEY: SEAL_KEY })).toThrow('must differ');
		expect(() => loadConfig({ ...env, WHC_HOOKS_HOST: 'hooks/x', WHC_HOOKS_SEAL_KEY: SEAL_KEY })).toThrow('host name');
		try {
			loadConfig({ ...env, WHC_HOOKS_HOST: 'hooks.gateway.example.net', WHC_HOOKS_SEAL_KEY: 'short-secret-key' });
			expect.unreachable();
		} catch (err) {
			expect((err as Error).message).toContain('at least 32');
			expect((err as Error).message).not.toContain('short-secret-key');
		}
	});

	it('classifies the capture host apart from the control plane and the relay', () => {
		const c = loadConfig({ ...env, WHC_HOOKS_HOST: 'hooks.gateway.example.net', WHC_HOOKS_SEAL_KEY: SEAL_KEY });
		expect(classifyHost(c, 'hooks.gateway.example.net')).toEqual({ kind: 'hooks' });
		expect(classifyHost(c, 'hooks.gateway.example.net:443')).toEqual({ kind: 'hooks' });
		expect(classifyHost(c, 'gateway.example.net')).toEqual({ kind: 'control' });
		expect(classifyHost(loadConfig(env), 'hooks.gateway.example.net')).toEqual({ kind: 'unknown' });
	});
});

describe('signatures, kinds and sealed secrets', () => {
	const body = Buffer.from('{"kind":"deploy.finished"}');
	const now = 1_800_000_000;

	it('verifies a Custom (signed) delivery on its raw bytes, with the current or previous secret', () => {
		const sig = customSignature('s1', now, body);
		expect(checkCustomSignature(sig, body, ['s1'], now)).toBe('ok');
		expect(checkCustomSignature(sig, body, ['s0', 's1'], now)).toBe('ok');
		expect(checkCustomSignature(sig, Buffer.from('{"kind":"deploy.finished" }'), ['s1'], now)).toBe('bad');
		expect(checkCustomSignature(sig, body, ['s2'], now)).toBe('bad');
		expect(checkCustomSignature(customSignature('s1', now - 301, body), body, ['s1'], now)).toBe('stale');
		expect(checkCustomSignature(customSignature('s1', now + 301, body), body, ['s1'], now)).toBe('stale');
	});

	it('refuses a missing, malformed or oversized signature header', () => {
		for (const h of [undefined, '', 'v1=00', `t=${now}`, `t=${now},v1=xyz`, `t=abc,v1=${'0'.repeat(64)}`, 'x'.repeat(2000)]) {
			expect(checkCustomSignature(h, body, ['s1'], now), String(h).slice(0, 20)).toBe('bad');
		}
	});

	it('puts a sender’s kind under custom. and matches exact kinds and prefixes', () => {
		expect(customKind('deploy.finished')).toBe('custom.deploy.finished');
		expect(customKind('custom.deploy')).toBe('custom.deploy');
		for (const bad of ['', 'Deploy', 'deploy..x', 'a b', 7, null, 'x'.repeat(50)]) expect(customKind(bad)).toBeUndefined();
		expect(kindAccepted(['custom.deploy.*'], 'custom.deploy.finished')).toBe(true);
		expect(kindAccepted(['custom.deploy.*'], 'custom.deployx')).toBe(false);
		expect(kindAccepted(['custom.ci.failed'], 'custom.ci.passed')).toBe(false);
		expect(kindAccepted(['*'], 'custom.anything')).toBe(true);
		expect(parseKinds('deploy.*, custom.ci.failed  *')).toEqual({ kinds: ['custom.deploy.*', 'custom.ci.failed', '*'] });
		expect(parseKinds('deploy.* Bad!')).toEqual({ bad: 'Bad!' });
	});

	it('never gives a source a zero share of a small day quota', () => {
		expect(daySharePortion(4, 50)).toBe(2);
		expect(daySharePortion(10, 1)).toBe(1);
		expect(daySharePortion(1, 1)).toBe(1);
	});

	it('seals a secret bound to its source and key: another source’s or another key’s seal doesn’t open', () => {
		const box = new SecretBox(SEAL_KEY);
		const sealed = box.seal('src-a', 'whsec_plain');
		expect(sealed).not.toContain('whsec_plain');
		expect(box.open('src-a', sealed)).toBe('whsec_plain');
		expect(box.open('src-b', sealed)).toBeUndefined();
		expect(new SecretBox(`${SEAL_KEY}x`).open('src-a', sealed)).toBeUndefined();
		expect(box.open('src-a', 'v1.garbage')).toBeUndefined();
	});
});

describe('a delivery, step by step', () => {
	let db: Db;
	let clock: number;
	let store: Store;
	let events: EventStore;
	let entitlements: Entitlements;
	let capture: Capture;
	let orgId: string;
	let userId: string;

	const make = async (accept = ['custom.*'], limits: Partial<typeof SOURCE_CEILINGS> = {}) =>
		events.create(orgId, { preset: 'custom', name: 'Deploy bot', accept: { kinds: accept }, limits: { ...SOURCE_CEILINGS, ...limits }, createdBy: userId });
	const send = (s: EventSource, secret: string, o: { kind?: string; id?: string; t?: number; secrets?: string[] } = {}) => {
		const body = Buffer.from(JSON.stringify({ kind: o.kind ?? 'deploy.finished', title: 'Deployed' }));
		return capture.deliver(s, o.secrets ?? [secret], customSignature(secret, o.t ?? Math.floor(clock / 1000), body), o.id, body);
	};
	const retentionDays = (id: string) => entitlements.of(id, { ignoreSuspension: true }).then((e) => e.events.limits.retention_days);
	const outcomes = async (s: EventSource) => (await events.receipts(s.id, await retentionDays(orgId))).map((r) => r.outcome).reverse();

	beforeEach(async () => {
		db = await openPglite();
		clock = Date.UTC(2026, 10, 29, 9);
		store = new Store(db, () => clock);
		const user = await store.createUser('Ann', false);
		userId = user.id;
		orgId = (await store.personalOrg(user.id)).id;
		await db.query("update organizations set plan = 'free' where id = $1", [orgId]);
		entitlements = new Entitlements(store, gatewayOffers({ docket: false, hooks: true }));
		events = new EventStore(db, new SecretBox(SEAL_KEY), () => clock);
		capture = new Capture(events, entitlements);
		return () => db.close();
	}, 30_000);

	it('keeps the secret sealed in the database, and gives it out once', async () => {
		const { source, secret } = await make();
		expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
		const rows = await db.query<Record<string, unknown>>('select * from event_sources');
		expect(JSON.stringify(rows)).not.toContain(secret);
		expect(JSON.stringify(await events.get(orgId, source.id))).not.toContain('secret');
		expect(JSON.stringify(await events.list(orgId))).not.toMatch(/whsec_|"secret"/);
	});

	it('accepts a signed event of a kind it takes, and holds back the rest, answering both 2xx', async () => {
		const { source, secret } = await make(['custom.deploy.*']);
		expect(await send(source, secret)).toBe('accepted');
		expect(await send(source, secret, { kind: 'rollout.paused' })).toBe('held_back');
		const receipts = await events.receipts(source.id, await retentionDays(orgId));
		expect(receipts.map((r) => [r.kind, r.outcome, r.ships])).toEqual([
			['custom.rollout.paused', 'held_back', 0],
			['custom.deploy.finished', 'accepted', 0]
		]);
		expect(receipts[0]!.bytes).toBeGreaterThan(0);
	});

	it('records a bad signature with no kind or delivery id, and nothing of the body', async () => {
		const { source, secret } = await make();
		expect(await send(source, 'whsec_wrong', { id: 'evt-1', secrets: [secret] })).toBe('bad_signature');
		const [r] = await events.receipts(source.id, await retentionDays(orgId));
		expect(r).toMatchObject({ outcome: 'bad_signature', kind: '', delivery: null });
		expect(JSON.stringify(await db.query('select * from event_receipts'))).not.toContain('Deployed');
	});

	it('takes a delivery id once in 24 hours, and a stale timestamp as a replay', async () => {
		const { source, secret } = await make();
		expect(await send(source, secret, { id: 'evt-1' })).toBe('accepted');
		expect(await send(source, secret, { id: 'evt-1' })).toBe('replay');
		expect(await send(source, secret, { t: Math.floor(clock / 1000) - 600 })).toBe('replay');
		clock += 24 * 3_600_000 + 1;
		expect(await send(source, secret, { id: 'evt-1' })).toBe('accepted');
	});

	it('never accepts the same delivery id twice, even sent at once', async () => {
		const { source, secret } = await make();
		const results = await Promise.all(Array.from({ length: 6 }, () => send(source, secret, { id: 'evt-at-once' })));
		expect(results.filter((o) => o === 'accepted')).toHaveLength(1);
		expect(results.filter((o) => o === 'replay')).toHaveLength(5);
	});

	it('never overshoots the fleet’s day quota under a concurrent burst', async () => {
		await entitlements.setOrgFeature(orgId, 'events', { enabled: true, limits: { events_per_day: 1 }, why: '', by: userId });
		const { source, secret } = await make();
		const results = await Promise.all(Array.from({ length: 6 }, (_, i) => send(source, secret, { id: `evt-burst-${i}` })));
		expect(results.filter((o) => o === 'accepted')).toHaveLength(1);
		expect(results.filter((o) => o === 'limited')).toHaveLength(5);
		expect(await events.acceptedSince(orgId, 0)).toBe(1);
	});

	it('keeps the secret before a rotation verifying for 24 hours, then only the new one', async () => {
		const { source, secret: old } = await make();
		const fresh = (await events.rotate(orgId, source.id))!;
		expect(fresh).not.toBe(old);
		const sealed = (await events.byPath(await events.hookId(orgId), source.hook_path))!;
		expect(events.secrets(sealed)).toEqual([fresh, old]);
		clock += ROTATION_OVERLAP_MS + 1;
		expect(events.secrets((await events.byPath(await events.hookId(orgId), source.hook_path))!)).toEqual([fresh]);
		await events.sweep(retentionDays);
		expect((await db.query<{ previous_secret: string | null }>('select previous_secret from event_sources'))[0]!.previous_secret).toBeNull();
	});

	it('limits a source to its rate, in bursts', async () => {
		const { source, secret } = await make(['custom.*'], { per_minute: 2 });
		expect([await send(source, secret), await send(source, secret), await send(source, secret)]).toEqual(['accepted', 'accepted', 'limited']);
		clock += 30_000;
		expect(await send(source, secret)).toBe('accepted');
	});

	it('limits the fleet to its day quota, and each source to its share of it', async () => {
		await entitlements.setOrgFeature(orgId, 'events', { enabled: true, limits: { events_per_day: 4 }, why: '', by: userId });
		const a = await make();
		const b = await make();
		// Each source may take half the fleet's day: two.
		expect([await send(a.source, a.secret), await send(a.source, a.secret), await send(a.source, a.secret)]).toEqual(['accepted', 'accepted', 'limited']);
		expect([await send(b.source, b.secret), await send(b.source, b.secret)]).toEqual(['accepted', 'accepted']);
		await make().then(async (c) => expect(await send(c.source, c.secret)).toBe('limited'));
		// A new UTC day starts the count again.
		clock = Date.UTC(2026, 10, 30, 0, 0, 1);
		expect(await send(a.source, a.secret)).toBe('accepted');
	});

	it('never limits the very first delivery when a small day quota would floor a source’s share to zero', async () => {
		await entitlements.setOrgFeature(orgId, 'events', { enabled: true, limits: { events_per_day: 10 }, why: '', by: userId });
		const { source, secret } = await make(['custom.*'], { day_share: 1 });
		expect(await send(source, secret)).toBe('accepted');
	});

	it('runs Send test through the same check, recording it as a test that counts against nothing', async () => {
		await entitlements.setOrgFeature(orgId, 'events', { enabled: true, limits: { events_per_day: 2 }, why: '', by: userId });
		const { source, secret } = await make(['custom.deploy.*']);
		expect(await capture.sendTest(orgId, source.id)).toBe('test');
		expect(await send(source, secret)).toBe('accepted');
		expect(await outcomes(source)).toEqual(['test', 'accepted']);
		expect((await events.receipts(source.id, await retentionDays(orgId)))[1]).toMatchObject({ kind: 'custom.test', outcome: 'test' });
		expect(await events.acceptedSince(orgId, 0)).toBe(1);
	});

	it('drops each plan’s receipts after its own retention_days, not a flat week', async () => {
		for (const [plan, days] of [['free', 3], ['team', 7], ['enterprise', 30], ['self_hosted', 7]] as const) {
			const user = await store.createUser(`Org ${plan}`, false);
			userId = user.id;
			orgId = (await store.personalOrg(user.id)).id;
			await db.query('update organizations set plan = $2 where id = $1', [orgId, plan]);
			const { source, secret } = await make();
			await send(source, secret);
			clock += (days - 1) * 86_400_000;
			await events.sweep(retentionDays);
			expect(await events.receipts(source.id, await retentionDays(orgId)), plan).toHaveLength(1);
			clock += 86_400_000 + 1;
			await events.sweep(retentionDays);
			expect(await events.receipts(source.id, await retentionDays(orgId)), plan).toHaveLength(0);
		}
	});

	it('sweeps a suspended fleet’s receipts on its plan’s own schedule, neither held forever nor purged at once', async () => {
		const { source, secret } = await make();
		await send(source, secret);
		await store.db.query('update organizations set suspended_at = $2 where id = $1', [orgId, clock]);
		clock += 2 * 86_400_000;
		await events.sweep(retentionDays);
		expect(await events.receipts(source.id, await retentionDays(orgId))).toHaveLength(1);
		clock += 86_400_000 + 1;
		await events.sweep(retentionDays);
		expect(await events.receipts(source.id, await retentionDays(orgId))).toHaveLength(0);
	});

	it('sweeps a fleet paused by an operator override on its plan’s own schedule, not purged at once', async () => {
		const { source, secret } = await make();
		await send(source, secret);
		await entitlements.setOverride(orgId, 'events', { state: 'off', limits: {}, reason: 'Paused by the operator', by: null });
		clock += 2 * 86_400_000;
		await events.sweep(retentionDays);
		expect(await events.receipts(source.id, await retentionDays(orgId))).toHaveLength(1);
		clock += 86_400_000 + 1;
		await events.sweep(retentionDays);
		expect(await events.receipts(source.id, await retentionDays(orgId))).toHaveLength(0);
	});

	it('gives each fleet one capture id, made once', async () => {
		const id = await events.hookId(orgId);
		expect(id).toMatch(/^[a-z2-7]{10}$/);
		expect(await Promise.all([events.hookId(orgId), events.hookId(orgId)])).toEqual([id, id]);
	});
});

describe('the capture host and the Events pages', () => {
	let gw: Gateway;
	let port: number;
	let origin: string;
	let hooks: string;
	let ann: Flow;
	let bob: Flow;
	let cat: Flow;
	let fleet: { id: string; slug: string };

	const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
	const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
	const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
	const sender = new Browser(loopbackLookup);
	const deliver = (url: string, secret: string, body = '{"kind":"deploy.finished"}', headers: Record<string, string> = {}) =>
		sender.request(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-fleetyard-signature': customSignature(secret, Math.floor(Date.now() / 1000), body), ...headers } });

	/** Makes a Custom (signed) source as `f`; returns its address and the secret the page showed once. */
	async function addSource(f: Flow, name: string, kinds = 'deploy.*') {
		const form = await get(f, `/events/${fleet.slug}/new/custom`);
		expect(form.status).toBe(200);
		const made = await post(f, `/events/${fleet.slug}/sources`, { once: once(form.text), preset: 'custom', name, kinds });
		expect(made.status).toBe(303);
		const page = await get(f, new URL(made.location!).pathname + new URL(made.location!).search);
		const secret = /aria-label="Secret" data-select value="([^"]+)"|value="(whsec_[^"]+)"/.exec(page.text);
		const url = /value="([^"]+)" aria-label="Source address"/.exec(page.text)?.[1] ?? /readonly value="(http:\/\/hooks[^"]+)"/.exec(page.text)![1]!;
		return { secret: (secret![1] ?? secret![2])!, url, setup: new URL(made.location!).pathname, page: page.text };
	}

	beforeAll(async () => {
		port = await freePort();
		origin = `http://whc.test:${port}`;
		hooks = `http://hooks.whc.test:${port}`;
		gw = await createGateway(
			loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_HOOKS_HOST: 'hooks.whc.test', WHC_HOOKS_SEAL_KEY: SEAL_KEY }),
			{ localLookup: loopbackLookup }
		);
		await gw.listen(port, '127.0.0.1');
		ann = newFlow(origin, loopbackLookup);
		bob = newFlow(origin, loopbackLookup);
		cat = newFlow(origin, loopbackLookup);
		for (const [f, name] of [[ann, 'Ann'], [bob, 'Bob'], [cat, 'Cat']] as const) {
			const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
			await acceptInvite(f, `${origin}/invite/${token}`, name);
		}
		// A company fleet: Ann owns it, Bob is a member, Cat is not in it.
		const id = crypto.randomUUID();
		fleet = { id, slug: 'acme.test' };
		await gw.store.db.query("insert into organizations (id, slug, name, kind, created_at) values ($1, $2, 'Acme', 'company', $3)", [id, fleet.slug, Date.now()]);
		const user = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!;
		await gw.store.db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1, $2, 'owner', 0), ($1, $3, 'member', 0)", [id, (await user(ann)).id, (await user(bob)).id]);
	}, 90_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('lists the fleets you are in, and hides one you aren’t', async () => {
		const page = await get(ann, '/events');
		expect(page.status).toBe(200);
		expect(page.text).toContain('data-fleet="acme.test"');
		// Sources are a fleet's permissions now: the menu has no Events of its own.
		expect(page.text).toContain('data-nav="permissions" aria-current="page"');
		expect((await get(cat, `/events/${fleet.slug}`)).status).toBe(404);
	});

	it('shows the capture address on the fleet’s capture host', async () => {
		const page = await get(ann, `/events/${fleet.slug}`);
		expect(page.status).toBe(200);
		expect(page.text).toMatch(new RegExp(`value="${hooks}/f/[a-z2-7]{10}"`));
		expect(page.text).toContain('data-no-sources');
		expect(page.text).toContain('data-add-source');
	});

	it('shows the secret once, on the page a new source opens on, and masked from then on', async () => {
		const { secret, setup, page } = await addSource(ann, 'Deploy bot');
		expect(secret).toMatch(/^whsec_/);
		expect(page).toContain('data-secret-once');
		const again = await get(ann, setup);
		expect(again.text).not.toContain(secret);
		expect(again.text).not.toContain('data-secret-once');
		expect(again.text).toContain('data-secret-masked');
		for (const path of [`/events/${fleet.slug}`, setup.replace('/setup', '/receipts'), setup.replace('/setup', '/accepts'), setup.replace('/setup', '/limits')]) {
			expect((await get(ann, path)).text, path).not.toContain(secret);
		}
		const audit = JSON.stringify(await gw.store.listAudit(null, 500));
		expect(audit).toContain('events.source.created');
		expect(audit).not.toContain(secret);
	});

	it('takes a signed delivery on the capture host, with no cookies and no HTML', async () => {
		const { secret, url, setup } = await addSource(ann, 'CI');
		const r = await deliver(url, secret, '{"kind":"deploy.finished"}', { 'x-fleetyard-event-id': 'evt-42' });
		expect(r.status).toBe(202);
		expect(JSON.parse(r.text)).toEqual({ ok: true, outcome: 'accepted' });
		expect(r.headers['set-cookie']).toBeUndefined();
		expect(r.headers['content-type']).toBe('application/json');
		expect(r.headers['content-security-policy']).toContain("default-src 'none'");
		expect((await deliver(url, secret, '{"kind":"deploy.finished"}', { 'x-fleetyard-event-id': 'evt-42' })).status).toBe(200);
		expect((await deliver(url, 'whsec_wrong')).status).toBe(401);
		const receipts = (await get(ann, setup.replace('/setup', '/receipts'))).text;
		expect(receipts).toContain('custom.deploy.finished');
		expect(receipts).toContain('evt-42');
		expect(receipts).toContain('data-receipt="replay"');
		expect(receipts).toContain('data-receipt="bad_signature"');
	});

	it('gives each member the feed and their own routes from Wheelhouse, and lists the sources on Permissions', async () => {
		const user = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!;
		const ship = async (f: Flow, name: string) => {
			const key = newKeyPair().privateKey;
			const device = await gw.store.addHostedDevice((await user(f)).id, name, publicKeyB64u(key), 'darwin-arm64', '0.56.0');
			return { gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup };
		};
		const [bobMac, annMac] = [await ship(bob, 'bob-mac'), await ship(ann, 'ann-mac')];
		const seen = await fleetEvents(bobMac, fleet.slug);
		expect(seen).toMatchObject({ on: true, delivering: false });
		const ci = (seen.sources as { id: string; name: string; route: string }[]).find((x) => x.name === 'CI')!;
		expect(ci.route).toBe('firstmate');
		const feed = seen.feed as { kind: string; outcome: string; source: { name: string }; route: string }[];
		expect(feed).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'custom.deploy.finished', outcome: 'accepted', source: expect.objectContaining({ name: 'CI' }), route: 'firstmate' })]));
		// Never a body or a delivery id.
		expect(JSON.stringify(feed)).not.toContain('evt-42');
		const changed = await fleetEventRoute(bobMac, fleet.slug, ci.id, 'brief');
		expect((changed.sources as { id: string; route: string }[]).find((x) => x.id === ci.id)!.route).toBe('brief');
		// Bob's alone: Ann's stay as they were.
		expect(((await fleetEvents(annMac, fleet.slug)).sources as { id: string; route: string }[]).find((x) => x.id === ci.id)!.route).toBe('firstmate');
		const permissions = await get(bob, `/fleets/${fleet.slug}/permissions`);
		expect(permissions.text).toContain(`data-source="${ci.id}"`);
		expect(permissions.text).not.toContain('Add a source');
	});

	it('refuses an oversize body with 413, an unknown path with 404 and anything but POST with 405', async () => {
		const { secret, url } = await addSource(ann, 'Big');
		const big = JSON.stringify({ kind: 'deploy.finished', pad: 'x'.repeat(1024 * 1024) });
		// The gateway answers before the body is all sent and closes the connection, so the sender's write may fail after.
		const status = await new Promise<number | 'closed'>((resolve, reject) => {
			const req = http.request(url, { method: 'POST', lookup: loopbackLookup, headers: { 'content-type': 'application/json', 'x-fleetyard-signature': customSignature(secret, Math.floor(Date.now() / 1000), big) } }, (res) => {
				res.resume();
				resolve(res.statusCode ?? 0);
			});
			req.on('error', reject);
			req.end(big);
		}).catch((err: NodeJS.ErrnoException) => (err.code === 'EPIPE' || err.code === 'ECONNRESET' ? ('closed' as const) : Promise.reject(err)));
		expect([413, 'closed']).toContain(status);
		// Either way it was refused as too large, and counted.
		expect((await gw.events!.store.list(fleet.id)).find((s) => url.endsWith(s.hook_path))!.refused).toBe(1);
		expect((await deliver(url.replace(/[a-z2-7]{12}$/, 'aaaaaaaaaaaa'), secret)).status).toBe(404);
		expect((await sender.request(url)).status).toBe(405);
		expect((await sender.request(`${hooks}/`)).status).toBe(404);
	});

	it('serves nothing of the control plane on the capture host, and no capture path on the control host', async () => {
		for (const path of ['/', '/events', '/machines', '/static/app.css', '/auth/github']) {
			const r = await sender.request(`${hooks}${path}`);
			expect(r.status, path).toBe(404);
			expect(r.headers['content-type'], path).toBe('application/json');
			expect(r.headers['set-cookie'], path).toBeUndefined();
		}
		const { url } = await addSource(ann, 'Elsewhere');
		expect((await ann.browser.request(url.replace(hooks, origin), { method: 'POST', body: '{}' })).status).not.toBe(202);
	});

	it('answers a paused source 202 and keeps nothing', async () => {
		const { secret, url, setup } = await addSource(ann, 'Paused one');
		expect((await post(ann, setup.replace('/setup', '/pause'))).status).toBe(303);
		const r = await deliver(url, secret);
		expect(r.status).toBe(202);
		expect(JSON.parse(r.text)).toEqual({ ok: true });
		expect((await get(ann, setup.replace('/setup', '/receipts'))).text).toContain('data-no-receipts');
		expect((await post(ann, setup.replace('/setup', '/resume'))).status).toBe(303);
		expect(JSON.parse((await deliver(url, secret)).text).outcome).toBe('accepted');
	});

	it('rotates a secret, showing the new one once, with the old one still verifying', async () => {
		const { secret: old, url, setup } = await addSource(ann, 'Rotating');
		const r = await post(ann, setup.replace('/setup', '/rotate'));
		expect(r.status).toBe(303);
		const page = (await get(ann, new URL(r.location!).pathname + new URL(r.location!).search)).text;
		const fresh = /value="(whsec_[^"]+)"/.exec(page)![1]!;
		expect(fresh).not.toBe(old);
		expect(page).toContain('data-rotating');
		expect(JSON.parse((await deliver(url, old)).text).outcome).toBe('accepted');
		expect(JSON.parse((await deliver(url, fresh)).text).outcome).toBe('accepted');
	});

	it('asks to confirm rotating again before the previous secret’s 24 hours are up, dropping it at once once confirmed', async () => {
		const { secret: first, url, setup } = await addSource(ann, 'Rotating twice');
		const r1 = await post(ann, setup.replace('/setup', '/rotate'));
		expect(r1.status).toBe(303);
		const page1 = (await get(ann, new URL(r1.location!).pathname + new URL(r1.location!).search)).text;
		const second = /value="(whsec_[^"]+)"/.exec(page1)![1]!;

		const blocked = await post(ann, setup.replace('/setup', '/rotate'));
		expect(blocked.status).toBe(409);
		expect(blocked.text).toContain('stops working now');
		expect(JSON.parse((await deliver(url, first)).text).outcome).toBe('accepted');

		const confirmed = await post(ann, setup.replace('/setup', '/rotate'), { confirm: '1' });
		expect(confirmed.status).toBe(303);
		const page2 = (await get(ann, new URL(confirmed.location!).pathname + new URL(confirmed.location!).search)).text;
		const third = /value="(whsec_[^"]+)"/.exec(page2)![1]!;
		expect(third).not.toBe(second);
		expect((await deliver(url, first)).status).toBe(401);
		expect(JSON.parse((await deliver(url, second)).text).outcome).toBe('accepted');
		expect(JSON.parse((await deliver(url, third)).text).outcome).toBe('accepted');
	});

	it('sends a test that only writes a receipt', async () => {
		const { setup } = await addSource(ann, 'Tested');
		const r = await post(ann, setup.replace('/setup', '/test'));
		expect(r.status).toBe(303);
		expect((await get(ann, new URL(r.location!).pathname + new URL(r.location!).search)).text).toContain('data-tested');
		const receipts = (await get(ann, setup.replace('/setup', '/receipts'))).text;
		expect(receipts).toContain('data-receipt="test"');
		expect(receipts).toContain('custom.test');
	});

	it('lets a member see the sources but change nothing, and ask an owner or admin', async () => {
		const page = await get(bob, `/events/${fleet.slug}`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Deploy bot');
		expect(page.text).not.toContain('data-add-source');
		expect(page.text).toContain('data-ask-for-one');
		const setup = /href="(\/events\/acme\.test\/s\/[0-9a-f-]{36}\/setup)"/.exec(page.text)![1]!;
		expect((await get(bob, setup)).text).toContain('data-read-only');
		expect((await get(bob, `/events/${fleet.slug}/new`)).status).toBe(403);
		expect((await post(bob, `/events/${fleet.slug}/sources`, { preset: 'custom', name: 'Mine' })).status).toBe(403);
		for (const action of ['rotate', 'pause', 'test', 'delete']) expect((await post(bob, setup.replace('/setup', `/${action}`))).status, action).toBe(403);
		expect((await post(bob, `/events/${fleet.slug}/limits`, { sources: '1' })).status).toBe(403);
	});

	it('narrows the fleet’s limits within its plan, and lets ships send only once allowed', async () => {
		const page = await get(ann, `/events/${fleet.slug}/limits`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('name="ships_send" value="1">');
		expect((await post(ann, `/events/${fleet.slug}/limits`, { events_per_day: '500', retention_days: '3' })).status).toBe(303);
		let ents = await gw.entitlements.of(fleet.id);
		expect(ents.events.limits).toMatchObject({ events_per_day: 500, retention_days: 3, sources: null });
		expect((await post(ann, `/events/${fleet.slug}/limits`, { events_per_day: '500', ships_send: '1' })).status).toBe(303);
		ents = await gw.entitlements.of(fleet.id);
		expect(ents['events.send'].on).toBe(true);
		expect((await get(ann, `/events/${fleet.slug}/limits`)).text).toContain('name="ships_send" value="1" checked');
		expect((await post(ann, `/events/${fleet.slug}/limits`, {})).status).toBe(303);
		ents = await gw.entitlements.of(fleet.id);
		expect(ents['events.send']).toMatchObject({ on: false, reason: 'off_by_org' });
		expect(ents.events.limits.events_per_day).toBeNull();
	});

	it('keeps a fleet to its plan’s sources', async () => {
		await gw.entitlements.setOverride(fleet.id, 'events', { state: null, limits: { sources: 1 }, reason: 'test', by: null });
		const page = await get(ann, `/events/${fleet.slug}`);
		expect(page.text).toContain('data-sources-full');
		expect(page.text).not.toContain('data-add-source');
		const form = await get(ann, `/events/${fleet.slug}/new/custom`);
		const r = await post(ann, `/events/${fleet.slug}/sources`, { once: once(form.text), preset: 'custom', name: 'One too many', kinds: '' });
		expect(r.status).toBe(403);
		await gw.entitlements.setOverride(fleet.id, 'events', { state: null, limits: {}, reason: 'test', by: null });
	});

	it('deletes a source: its address answers 404 from then on', async () => {
		const { secret, url, setup } = await addSource(ann, 'Short-lived');
		expect((await post(ann, setup.replace('/setup', '/delete'))).status).toBe(303);
		expect((await deliver(url, secret)).status).toBe(404);
		expect(JSON.stringify(await gw.store.listAudit(null, 500))).toContain('events.source.deleted');
	});

	it('says events are off for a fleet whose plan has none, and offers no capture there', async () => {
		await gw.entitlements.setOverride(fleet.id, 'events', { state: 'off', limits: {}, reason: 'Paused by the operator', by: null });
		const r = await get(ann, `/events/${fleet.slug}`);
		expect(r.status).toBe(403);
		expect(r.text).toContain('data-events-off');
		expect(r.text).toContain('Paused by the operator');
		await gw.entitlements.setOverride(fleet.id, 'events', { state: null, limits: {}, reason: 'test', by: null });
	});
});

describe('a gateway without a capture host', () => {
	let gw: Gateway;
	let origin: string;
	let ann: Flow;

	beforeAll(async () => {
		const port = await freePort();
		origin = `http://whc.test:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
		await gw.listen(port, '127.0.0.1');
		ann = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(ann, `${origin}/invite/${token}`, 'Ann');
	}, 60_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('has no Events page or menu item, and events stay not_on_this_gateway', async () => {
		expect(gw.events).toBeUndefined();
		expect((await ann.browser.request(`${origin}/events`)).status).toBe(404);
		expect((await ann.browser.request(`${origin}/machines`)).text).not.toContain('href="/events"');
		const user = (await gw.store.getUserByGithubId((await github()).users.get(ann.login)!.id))!;
		expect((await gw.entitlements.personal(user.id)).events.reason).toBe('not_on_this_gateway');
	});
});
