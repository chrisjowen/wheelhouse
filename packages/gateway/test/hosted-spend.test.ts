// Each fleet's monthly spend cap (docs/hosted.md, "Monthly spend cap"): the monthly_spend limit as the
// resolver works it out, what a fleet's machines spent this month (each for the part of the month it
// exists), the refusals at create, start, resize and always on, and the sweep's 80% notice and
// hibernation past the cap.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { FEATURE_KEYS } from '../src/entitlements/catalogue.js';
import { SPEND_CEILING, SPEND_START } from '../src/entitlements/plans.js';
import { resolve, type Override, type Policy, type Subject } from '../src/entitlements/resolve.js';
import { Entitlements } from '../src/entitlements/service.js';
import { monthEnd, monthOf, monthShare, monthStart } from '../src/hosted/catalog.js';
import { centsWords, Hosted, spendCap, type NewMachine } from '../src/hosted/hosted.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { createGateway, type Gateway } from '../src/server.js';
import { HOUR, MIN, Store, type User } from '../src/store.js';
import { acceptInvite, newFlow, stepupField, type Flow } from './flow.js';
import { github, freePort, loopbackLookup } from './helpers.js';

/** Machines on 'aws' cost money, so a beta fleet has a spend cap; these hibernate, as EC2's do. */
class FakeCloud implements Provisioner {
	readonly expected = { createMs: 1000, startMs: 1000 };
	instances = new Map<string, InstanceState>();
	constructor(readonly kind = 'aws') {}
	async create(spec: InstanceSpec) {
		const id = `i-${spec.machineId.replaceAll('-', '').slice(0, 17)}`;
		this.instances.set(id, 'running');
		return id;
	}
	async start(id: string) {
		this.instances.set(id, 'running');
	}
	async stop(id: string) {
		this.instances.set(id, 'stopped');
	}
	async canHibernate() {
		return true;
	}
	async hibernate(id: string) {
		this.instances.set(id, 'stopped');
	}
	async destroy(id: string) {
		this.instances.set(id, 'terminated');
	}
	async state(id: string) {
		return this.instances.get(id);
	}
}

const subject = (s: Partial<Subject> & { plan?: string } = {}): Subject => ({
	gateway: s.gateway ?? { offers: new Set(FEATURE_KEYS), free: new Set() },
	org: { plan: s.plan ?? 'beta', suspended: false },
	overrides: s.overrides ?? [],
	orgPolicy: s.orgPolicy ?? [],
	role: 'owner'
});
const override = (state: Override['state'], limits: Record<string, unknown> = {}): Override[] =>
	['cloud_firstmate', 'cloud_second_mates'].map((feature) => ({ feature, state, limits, reason: 'operator' }));
const own = (monthly_spend: unknown): Policy[] =>
	['cloud_firstmate', 'cloud_second_mates'].map((feature) => ({ feature, enabled: true, limits: { monthly_spend }, why: '', by: null }));

describe('the monthly_spend limit', () => {
	it('starts a beta fleet at its own $25 cap, which it may set up to the plan’s $500', () => {
		expect([SPEND_START, SPEND_CEILING]).toEqual([2_500, 50_000]);
		const r = resolve(subject());
		expect(r.cloud_firstmate.limits.monthly_spend).toBe(2_500);
		expect(r.cloud_second_mates.limits.monthly_spend).toBe(2_500);
		expect(resolve(subject({ orgPolicy: own(20_000) })).cloud_firstmate.limits.monthly_spend).toBe(20_000);
		expect(resolve(subject({ orgPolicy: own(999_999) })).cloud_firstmate.limits.monthly_spend).toBe(50_000);
		// A setting that says nothing about it, or nonsense, leaves the start where it was.
		expect(resolve(subject({ orgPolicy: own('lots') })).cloud_firstmate.limits.monthly_spend).toBe(2_500);
	});

	it('lets the operator raise the ceiling; a fleet the operator has said anything about starts at it', () => {
		expect(resolve(subject({ overrides: override('on') })).cloud_firstmate.limits.monthly_spend).toBe(50_000);
		expect(resolve(subject({ overrides: override(null, { monthly_spend: 100_000 }) })).cloud_firstmate.limits.monthly_spend).toBe(100_000);
		expect(resolve(subject({ overrides: override(null, { monthly_spend: 100_000 }), orgPolicy: own(30_000) })).cloud_firstmate.limits.monthly_spend).toBe(30_000);
	});

	it('has nothing to cap where machines cost the gateway nothing, or on a self-hosted plan', () => {
		const free = { offers: new Set(FEATURE_KEYS), free: new Set(['cloud_firstmate', 'cloud_second_mates'] as const) };
		expect(resolve(subject({ gateway: free })).cloud_firstmate.limits.monthly_spend).toBeNull();
		expect(resolve(subject({ gateway: free, orgPolicy: own(1_000) })).cloud_firstmate.limits.monthly_spend).toBeNull();
		expect(resolve(subject({ plan: 'self_hosted' })).cloud_firstmate.limits.monthly_spend).toBeNull();
	});

	it('caps a fleet at the lowest of the machine features it holds, ignoring one it doesn’t', () => {
		expect(spendCap(resolve(subject()))).toBe(2_500);
		const mixed: Policy[] = [{ ...own(10_000)[0]!, limits: { monthly_spend: 10_000 } }, { ...own(4_000)[1]! }];
		expect(spendCap(resolve(subject({ orgPolicy: mixed })))).toBe(4_000);
		// Not in the plan: its zero limits cap nothing.
		expect(spendCap(resolve(subject({ plan: 'free' })))).toBeNull();
		expect(spendCap(resolve(subject({ plan: 'free', overrides: [override('on', { monthly_spend: 7_000 })[0]!] })))).toBe(7_000);
		expect(spendCap(resolve(subject({ plan: 'self_hosted' })))).toBeNull();
	});
});

let gw: Gateway;
let at: string;
const cloud = new FakeCloud();

const machine = (name: string, size: NewMachine['size'] = 'small', plan: NewMachine['plan'] = 'auto'): NewMachine => {
	const m = Hosted.check({ name, size, region: 'us-east-1', plan, crew: 'first' });
	if (typeof m === 'string') throw new Error(m);
	return m;
};
/** Its own instance, so the gateway's background sweep never takes a turn this test asked for. */
const hosted = (hooks: ConstructorParameters<typeof Hosted>[5] = {}) => new Hosted(gw.store, gw.hub, cloud, gw.entitlements, undefined, hooks, undefined, 'us-east-1');
/** A test's own time, so what a month has cost doesn't depend on the day the tests run. */
interface Clock {
	now: number;
}
/** One whose clock is `clock`, on the given provisioner and entitlements. */
const clocked = (clock: Clock, provisioner: Provisioner = cloud, entitlements = gw.entitlements) =>
	new Hosted(new Store(gw.store.db, () => clock.now), gw.hub, provisioner, entitlements, undefined, {}, undefined, 'us-east-1');
/** November 2026: thirty days, from its first midnight (UTC). */
const NOV = Date.UTC(2026, 10, 1);
const DAY = 24 * HOUR;
/** Deletes a machine and lets its instance go, as the sweep would. */
async function drop(h: Hosted, m: Parameters<Hosted['remove']>[0]) {
	return h.refresh(await h.remove(m));
}

async function person(name: string): Promise<{ flow: Flow; user: User; org: string }> {
	const flow = newFlow(at, loopbackLookup);
	await acceptInvite(flow, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup' })).token}`, name);
	const user = (await gw.store.listUsers()).find((u) => u.name === name)!;
	return { flow, user, org: (await gw.store.personalOrg(user.id)).id };
}
/** The operator's say over both machine features of a fleet: on, with this cap in cents. */
async function grant(org: string, monthly_spend: number) {
	for (const feature of ['cloud_firstmate', 'cloud_second_mates']) await gw.entitlements.setOverride(org, feature, { state: 'on', limits: { monthly_spend }, reason: 'test', by: null });
}
const kinds = async (user: User) => (await gw.store.listAudit(user.id)).map((a) => a.kind);
/** Its machines as their instances are now, each paired, as only a paired machine can stop. */
async function settle(h: Hosted, user: User) {
	const rows = await gw.store.listHosted(user.id);
	return Promise.all(rows.map(async (m) => h.refresh((await gw.store.updateHosted(m.id, { token_used_at: m.token_used_at ?? Date.now() }))!)));
}

beforeAll(async () => {
	const port = await freePort();
	at = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: at, PORT: String(port) }), { provisioner: cloud });
	await gw.listen(port, '127.0.0.1');
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

describe('the share of a month a machine exists', () => {
	it('runs from when it is made to when it goes, within the month', () => {
		const mid = NOV + 15 * DAY;
		// Made and deleted ten minutes later: ten minutes of a thirty-day month.
		expect(monthShare(mid, mid + 10 * MIN, mid + HOUR)).toBeCloseTo((10 * MIN) / (30 * DAY), 12);
		// Made last month and still there: the month so far, and all of it by its end.
		expect(monthShare(NOV - 5 * DAY, null, mid)).toBe(0.5);
		expect(monthShare(NOV - 5 * DAY, null, mid, monthEnd(mid))).toBe(1);
		// Gone before the month began, or not made yet: none of it.
		expect(monthShare(NOV - 5 * DAY, NOV - DAY, mid)).toBe(0);
		expect(monthShare(mid + DAY, null, mid)).toBe(0);
		expect([monthStart(mid), monthEnd(mid)]).toEqual([NOV, Date.UTC(2026, 11, 1)]);
	});
});

describe('a fleet’s spend this month', () => {
	it('counts each machine for the part of the month it exists, deleted ones included', async () => {
		const { user, org } = await person('Counted');
		await grant(org, 50_000);
		const clock = { now: NOV + 10 * DAY };
		const h = clocked(clock);
		expect(await h.fleetSpend(org)).toEqual({ spent: 0, cap: 50_000 });
		const m = await h.create(user, machine('Counted'));
		await h.create(user, machine('Always', 'medium', 'always'));
		expect((await h.fleetSpend(org)).spent).toBe(0);
		// Ten days later, a third of the month: $19 / 3 and $129 / 3.
		clock.now += 10 * DAY;
		expect((await h.fleetSpend(org)).spent).toBe(633 + 4_300);
		// The one deleted then stops counting; the other counts on to the end of the month.
		await drop(h, m);
		clock.now = monthEnd(clock.now) - 1;
		expect((await h.fleetSpend(org)).spent).toBe(633 + 8_600);
	});

	it('keeps a fleet that makes and deletes many machines far under its cap', async () => {
		// As a fleet trying machines out does: fifteen made and deleted within the hour, three of them
		// large and always on. At each one's whole month they would come to well past $500.
		const { user, org } = await person('Tryer');
		await grant(org, 50_000);
		const clock = { now: NOV + 27 * DAY };
		const h = clocked(clock);
		const tries: [NewMachine['size'], NewMachine['plan']][] = [
			['small', 'auto'],
			['medium', 'auto'],
			['large', 'always'],
			['medium', 'always'],
			['large', 'auto']
		];
		for (let i = 0; i < 15; i++) {
			const [size, plan] = tries[i % tries.length]!;
			const m = await h.create(user, machine(`Try ${i}`, size, plan));
			clock.now += 20 * MIN;
			expect((await drop(h, m)).state).toBe('deleted');
		}
		// Each counts the twenty minutes it existed: under $2 in all.
		const { spent } = await h.fleetSpend(org);
		expect(spent).toBeGreaterThan(0);
		expect(spent).toBeLessThan(200);
		// So the sweep has nothing to say, and the fleet launches and keeps a machine as before.
		const kept = await h.create(user, machine('Docket', 'medium', 'always'));
		await settle(h, user);
		await h.sweep();
		expect(await kinds(user)).not.toContain('hosted.spend_warning');
		expect(await kinds(user)).not.toContain('hosted.spend_capped');
		expect((await gw.store.getHosted(kept.id))!.state).toBe('running');
	});

	it('accrues a machine’s price as the month goes on, with its extra hours', async () => {
		const { user, org } = await person('Accruer');
		await grant(org, 15_000);
		const clock = { now: NOV };
		const h = clocked(clock);
		await h.create(user, machine('Steady', 'small', 'always'));
		const busy = await h.create(user, machine('Busy'));
		// 300 running hours this month: 100 past the 200 included, at $0.08.
		await gw.store.updateHosted(busy.id, { meter_month: '2026-11', meter_ms: 300 * HOUR, running_since: null });
		expect((await h.fleetSpend(org, NOV + 15 * DAY)).spent).toBe(2_450 + 950 + 800);
		expect((await h.fleetSpend(org, monthEnd(NOV) - 1)).spent).toBe(4_900 + 1_900 + 800);
		// Next month starts again from nothing so far.
		expect((await h.fleetSpend(org, monthEnd(NOV))).spent).toBe(0);
	});

	it('shows the fleet its month against its cap on Billing', async () => {
		const { flow } = await person('Billed');
		const page = (await flow.browser.request(`${at}/billing`)).text;
		expect(page).toContain('data-spend-cap');
		expect(page).toContain('$0 of $25');
		expect(page).not.toContain('data-spend-notice');
	});
});

describe('the refusals at the cap', () => {
	it('refuses a machine whose rest of the month would take the fleet past its cap, even for an operator', async () => {
		const { user } = await person('Starter');
		// Invite-only, so the operator launches for them; the fleet starts at its $25 cap. Two thirds of
		// the month are left, so a $19 machine adds $12.67, and the first counts as much to the month's end.
		const clock = { now: NOV + 10 * DAY };
		const h = clocked(clock);
		await h.create(user, machine('First'), crypto.randomUUID(), { by: 'operator' });
		await expect(h.create(user, machine('Second'), crypto.randomUUID(), { by: 'operator' })).rejects.toThrow(
			'past its monthly spend cap: its machines come to $12.67 of $25 by the end of this month, and it adds $12.67'
		);
		expect((await gw.store.listHosted(user.id)).map((m) => m.name)).toEqual(['First']);
		const refused = (await gw.store.listAudit(user.id)).find((a) => a.kind === 'hosted.spend_limit')!;
		expect(JSON.parse(refused.detail)).toEqual({ action: 'create', spent: 0, due: 1_267, cap: 2_500, adding: 1_267 });
		// Ten days on, a third of the month is left: the second adds $6.33, and fits.
		clock.now += 10 * DAY;
		await h.create(user, machine('Second'), crypto.randomUUID(), { by: 'operator' });
		expect((await gw.store.listHosted(user.id)).map((m) => m.name).sort()).toEqual(['First', 'Second']);
	});

	it('refuses switching to always on past the cap, and lets a switch that saves through', async () => {
		const { flow, user, org } = await person('Switcher');
		await grant(org, 10_000);
		// From the month's first moment, so each machine counts its whole price by the end of it.
		const h = clocked({ now: NOV });
		await expect(h.create(user, machine('Big', 'medium', 'always'))).rejects.toThrow('monthly spend cap');
		const m = await h.create(user, machine('Mid', 'medium'));
		await expect(h.setPlan(m, 'always')).rejects.toThrow('$59 of $100 by the end of this month, and it adds $70');
		// Through the page too.
		const r = await flow.browser.request(`${at}/hosted/${m.id}/plan`, { form: { plan: 'always', stepup: await stepupField(flow) } });
		expect(r.status).toBe(409);
		expect(r.text).toContain('monthly spend cap');
		expect((await gw.store.getHosted(m.id))!.plan).toBe('auto');
		await grant(org, 20_000);
		expect((await h.setPlan(m, 'always')).plan).toBe('always');
		// Back to auto-stop costs less: always allowed, even past the cap.
		await grant(org, 1_000);
		expect((await h.setPlan((await gw.store.getHosted(m.id))!, 'auto')).plan).toBe('auto');
	});

	it('lets a switch back to auto-stop through even where auto-stop’s hours would price above always on', async () => {
		const { user, org } = await person('LongRunner');
		await grant(org, 13_000);
		const h = hosted();
		const m = await h.create(user, machine('Legacy', 'medium', 'always'));
		// Run almost the whole month on always on: auto-stop's past-200-hour charges would now cost
		// more than always on's flat $129, so switching back must still go through past the cap.
		const ranLong = (await gw.store.updateHosted(m.id, { meter_month: monthOf(Date.now()), meter_ms: 500 * HOUR, running_since: null }))!;
		expect((await h.setPlan(ranLong, 'auto')).plan).toBe('auto');
	});

	it('refuses a bigger size past the cap and lets a smaller one through', async () => {
		// Only machines of a provider other than AWS change size, and those cost nothing so far, so this
		// is a provider that charges and can resize.
		const metal = new FakeCloud('metal');
		const paid = new Entitlements(gw.store, { offers: gw.entitlements.gateway.offers, free: new Set() }, 'managed');
		const h = clocked({ now: NOV }, metal, paid);
		const { user, org } = await person('Resizer');
		await grant(org, 8_000);
		const m = await h.create(user, machine('Grows'));
		metal.instances.set(m.instance_id!, 'stopped');
		const stopped = await h.refresh(await h.refresh(m));
		expect(stopped.state).toBe('stopped');
		await expect(h.resize(stopped, 'large')).rejects.toThrow('$19 of $80 by the end of this month, and it adds $100');
		const medium = await h.resize(stopped, 'medium');
		expect(medium.size).toBe('medium');
		await grant(org, 1_000);
		expect((await h.resize(medium, 'small')).size).toBe('small');
	});
});

describe('the sweep at 80% and past the cap', () => {
	it('tells the billing contact once at 80%, then hibernates every machine past the cap, keeping its disk', async () => {
		const { flow, user, org } = await person('Spender');
		await grant(org, 50_000);
		// An open worker endpoint holds up an idle stop, never the cap's.
		const h = hosted({ openWorkerEndpoints: () => 1 });
		await h.create(user, machine('One', 'medium'));
		await h.create(user, machine('Two'));
		// 300 running hours each this month, so the fleet has spent something whatever the day: at
		// least $25 and $8 for the 100 hours past those included.
		for (const m of await settle(h, user)) await gw.store.updateHosted(m.id, { meter_month: monthOf(Date.now()), meter_ms: 300 * HOUR });
		const { spent } = await h.fleetSpend(org);
		expect(spent).toBeGreaterThanOrEqual(3_300);
		await h.sweep();
		expect(await kinds(user)).not.toContain('hosted.spend_warning');

		// Within 90% of the cap: the notice goes out once.
		const near = Math.ceil(spent / 0.9);
		await grant(org, near);
		await h.sweep();
		await h.sweep();
		expect((await kinds(user)).filter((k) => k === 'hosted.spend_warning')).toHaveLength(1);
		expect(await gw.store.listSpendNotices(org, monthOf(Date.now()))).toMatchObject([{ level: 80, cap: near }]);
		let page = (await flow.browser.request(`${at}/billing`)).text;
		expect(page).toContain('data-spend-notice="warning"');
		expect(page).toContain(`of ${centsWords(near)}`);
		expect((await gw.store.listHosted(user.id)).every((m) => m.state === 'running')).toBe(true);

		// Past it: every running machine hibernates, and the contact hears once.
		const past = Math.floor(spent * 0.9);
		await grant(org, past);
		await h.sweep();
		await h.sweep();
		const capped = await settle(h, user);
		expect(capped.map((m) => [m.state, m.stop_reason, !!m.hibernated_at])).toEqual([
			['stopped', 'cap', true],
			['stopped', 'cap', true]
		]);
		const seen = await kinds(user);
		expect(seen.filter((k) => k === 'hosted.spend_capped')).toHaveLength(1);
		expect(seen.filter((k) => k === 'hosted.capped')).toHaveLength(2);
		page = (await flow.browser.request(`${at}/machines`)).text;
		expect(page).toContain('data-spend-notice="capped"');
		expect(page).toContain('at the monthly spend cap');

		// Nothing starts while the fleet is past its cap, by the page or otherwise.
		await expect(h.start(capped[0]!)).rejects.toThrow(`passed its monthly spend cap of ${centsWords(past)}`);
		const r = await flow.browser.request(`${at}/hosted/${capped[0]!.id}/start`, { form: {} });
		expect(r.status).toBe(409);
		expect((await gw.store.getHosted(capped[0]!.id))!.state).toBe('stopped');

		// Raised, it starts again.
		await grant(org, 2 * spent);
		expect((await h.start(capped[0]!)).state).toBe('starting');
	});

	it('leaves a fleet with no cap alone', async () => {
		const { user, org } = await person('Unlimited');
		await gw.store.db.query("update organizations set plan = 'enterprise' where id = $1", [org]);
		await gw.entitlements.setOverride(org, 'cloud_firstmate', { state: 'on', limits: {}, reason: 'test', by: null });
		const h = hosted();
		await h.create(user, machine('Huge', 'large', 'always'));
		await h.create(user, machine('Huger', 'large', 'always'));
		await settle(h, user);
		expect((await h.fleetSpend(org)).cap).toBeNull();
		await h.sweep();
		expect((await gw.store.listHosted(user.id)).every((m) => m.state === 'running')).toBe(true);
		expect(await kinds(user)).not.toContain('hosted.spend_capped');
	});
});
