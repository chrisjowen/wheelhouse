// The operator's circuit breaker (docs/hosted.md, "Gateway limits"): every fleet's machines together
// against WHC_HOSTED_MAX_MACHINES and WHC_HOSTED_MONTHLY_BUDGET, checked before any fleet's own
// rules; and Hosted.create keeping self-service launches to what the owner's fleet is entitled to.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { monthEnd, monthShare, SIZES } from '../src/hosted/catalog.js';
import { Hosted, type NewMachine } from '../src/hosted/hosted.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { createGateway, type Gateway } from '../src/server.js';
import { HOUR, type User } from '../src/store.js';
import { acceptInvite, newFlow, stepupField, type Flow } from './flow.js';
import { github, freePort, loopbackLookup } from './helpers.js';

/** Machines on 'aws' cost money, so a fleet on the beta plan launches them by invite only. */
class FakeAws implements Provisioner {
	readonly kind = 'aws';
	readonly expected = { createMs: 1000, startMs: 1000 };
	instances = new Map<string, InstanceState>();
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
	async destroy(id: string) {
		this.instances.set(id, 'terminated');
	}
	async state(id: string) {
		return this.instances.get(id);
	}
}

let gw: Gateway;
let at: string;
let admin: Flow;
let someone: User;
const p = new FakeAws();

const machine = (name: string, size: NewMachine['size'] = 'small', plan: NewMachine['plan'] = 'auto'): NewMachine => {
	const m = Hosted.check({ name, size, region: 'us-east-1', plan, crew: 'first' });
	if (typeof m === 'string') throw new Error(m);
	return m;
};
const limited = (limits: Hosted['limits']) => new Hosted(gw.store, gw.hub, p, gw.entitlements, undefined, {}, undefined, 'us-east-1', limits);

beforeAll(async () => {
	const port = await freePort();
	at = `http://whc.test:${port}`;
	gw = await createGateway(
		loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: at, PORT: String(port), WHC_HOSTED_MAX_MACHINES: '2', WHC_HOSTED_MONTHLY_BUDGET: '1000' }),
		{ provisioner: p }
	);
	await gw.listen(port, '127.0.0.1');
	admin = newFlow(at, loopbackLookup);
	await acceptInvite(admin, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: true })).token}`, 'Admin');
	const user = newFlow(at, loopbackLookup);
	await acceptInvite(user, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup' })).token}`, 'Someone');
	someone = (await gw.store.listUsers()).find((u) => u.name === 'Someone')!;
	// Still invite-only, with a monthly spend cap the gateway's own limits come well before.
	const fleet = (await gw.store.personalOrg(someone.id)).id;
	for (const feature of ['cloud_firstmate', 'cloud_second_mates']) await gw.entitlements.setOverride(fleet, feature, { state: null, limits: { monthly_spend: 1_000_000 }, reason: 'test', by: null });
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

describe('the gateway limits setting', () => {
	const base = { WHC_PUBLIC_URL: 'http://whc.test:3000' };

	it('reads both limits, and leaves each unset as no limit', () => {
		expect(loadConfig(base).hostedLimits).toEqual({ maxMachines: undefined, monthlyBudget: undefined });
		expect(loadConfig({ ...base, WHC_HOSTED_MAX_MACHINES: '40', WHC_HOSTED_MONTHLY_BUDGET: '3000' }).hostedLimits).toEqual({ maxMachines: 40, monthlyBudget: 3000 });
		expect(loadConfig({ ...base, WHC_HOSTED_MONTHLY_BUDGET: '2500.50' }).hostedLimits.monthlyBudget).toBe(2500.5);
	});

	it('refuses a limit that is not a positive amount', () => {
		for (const v of ['0', '-1', '1.5', 'forty']) expect(() => loadConfig({ ...base, WHC_HOSTED_MAX_MACHINES: v })).toThrow('WHC_HOSTED_MAX_MACHINES');
		for (const v of ['0', '$3000', '3,000', '1.234']) expect(() => loadConfig({ ...base, WHC_HOSTED_MONTHLY_BUDGET: v })).toThrow('WHC_HOSTED_MONTHLY_BUDGET');
	});
});

describe('who Hosted.create launches for', () => {
	it('refuses a self-service launch the owner’s fleet is only invited to, whoever the caller', async () => {
		const before = (await gw.hosted.list()).length;
		await expect(gw.hosted.create(someone, machine('Sneaky'))).rejects.toThrow('coming soon');
		expect(await gw.hosted.list()).toHaveLength(before);
	});

	it('lets an operator launch for that owner, within the owner’s quotas', async () => {
		const m = await gw.hosted.create(someone, machine('Granted'), crypto.randomUUID(), { by: 'operator' });
		expect(m).toMatchObject({ user_id: someone.id, state: 'provisioning' });
		await gw.hosted.remove(m);
		await gw.hosted.sweep();
	});
});

describe('the circuit breaker', () => {
	it('shows the admin how close the gateway is to its limits', async () => {
		const page = (await admin.browser.request(`${at}/admin`)).text;
		expect(page).toContain('data-gateway-limits');
		expect(page).toMatch(/Running machines: 0 of 2/);
		expect(page).not.toContain('data-gateway-paused');
	});

	it('refuses another machine once the gateway runs as many as it may, before any fleet rule', async () => {
		const adminUser = (await gw.store.listUsers()).find((u) => u.is_admin)!;
		const made = [];
		for (const name of ['One', 'Two']) {
			const r = await admin.browser.request(`${at}/admin/hosted`, { form: { stepup: await stepupField(admin), userId: someone.id, size: 'small', name } });
			expect(r.status).toBe(303);
			made.push((await gw.hosted.list(someone.id)).find((m) => m.name === name)!);
		}
		// The breaker answers first: even a launch its fleet would refuse hears about the limit.
		await expect(gw.hosted.create(someone, machine('Three'))).rejects.toThrow('reached its limit');
		const r = await admin.browser.request(`${at}/admin/hosted`, { form: { stepup: await stepupField(admin), userId: adminUser.id, size: 'small', name: 'Three' } });
		expect(r.status).toBe(502);
		expect(r.text).toContain('reached its limit');
		expect((await gw.store.listAudit(someone.id)).map((a) => a.kind)).toContain('hosted.gateway_limit');
		const page = (await admin.browser.request(`${at}/admin`)).text;
		expect(page).toMatch(/Running machines: 2 of 2/);
		expect(page).toContain('data-gateway-paused');

		// A stopped machine may not start while the others fill the gateway either.
		p.instances.set(made[0]!.instance_id!, 'stopped');
		const stopped = await gw.hosted.refresh(made[0]!);
		expect(stopped.state).toBe('stopped');
		await gw.hosted.create(someone, machine('Filler'), crypto.randomUUID(), { by: 'operator' });
		await expect(gw.hosted.start(stopped)).rejects.toThrow('reached its limit');
		expect((await gw.store.getHosted(stopped.id))!.state).toBe('stopped');
		for (const m of await gw.hosted.list(someone.id)) if (m.id !== stopped.id) await gw.hosted.remove(m);
		await gw.hosted.sweep();
		expect((await gw.hosted.start(stopped)).state).toBe('starting');
		await gw.hosted.remove(await gw.hosted.refresh(await gw.store.getHosted(stopped.id).then((m) => m!)));
		await gw.hosted.sweep();
	});

	it('refuses a machine whose price for the rest of the month would pass the budget, counting every machine to its end', async () => {
		// Small machines were made and deleted above this month: each counts only the moments it existed.
		const { spend, due } = await gw.hosted.load();
		expect(spend).toBeLessThan(1);
		const rest = (size: NewMachine['size'], plan: NewMachine['plan']) => SIZES[size].monthly[plan] * monthShare(Date.now(), null, Date.now(), monthEnd(Date.now()));
		const hosted = limited({ monthlyBudget: due + rest('medium', 'always') / 2 });
		await expect(hosted.create(someone, machine('Pricey', 'medium', 'always'), crypto.randomUUID(), { by: 'operator' })).rejects.toThrow('reached its limit');
		const fits = limited({ monthlyBudget: (await hosted.load()).due + rest('small', 'auto') * 1.5 });
		const m = await fits.create(someone, machine('Cheap'), crypto.randomUUID(), { by: 'operator' });
		// Kept to the end of the month, it takes most of what's left: no other launches this month.
		await expect(fits.create(someone, machine('Cheaper'), crypto.randomUUID(), { by: 'operator' })).rejects.toThrow('reached its limit');
		await gw.hosted.remove(m);
		await gw.hosted.sweep();
	});

	it('still wakes a long-hibernated machine past the limits, so it keeps what it hibernated with', async () => {
		const m = await gw.hosted.create(someone, machine('Sleeper'), crypto.randomUUID(), { by: 'operator' });
		p.instances.set(m.instance_id!, 'stopped');
		await gw.store.updateHosted(m.id, { state: 'stopped', hibernated_at: Date.now() - 60 * 24 * HOUR });
		// The budget is what the month has cost so far: spent.
		const hosted = limited({ maxMachines: 1, monthlyBudget: (await gw.hosted.load()).spend });
		await expect(hosted.start((await gw.store.getHosted(m.id))!)).rejects.toThrow('reached its limit');
		await hosted.sweep();
		expect((await gw.store.getHosted(m.id))!.state).toBe('starting');
		await gw.hosted.remove(await gw.hosted.refresh((await gw.store.getHosted(m.id))!));
		await gw.hosted.sweep();
	});
});
