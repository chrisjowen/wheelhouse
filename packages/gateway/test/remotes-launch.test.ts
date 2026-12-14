// Fleetyard open for remotes: anyone may sign up and pair their own computers, nobody but the
// operator (the admins) makes a hosted machine, a cloud Firstmate or a cloud second mate, whatever
// the provisioner, and the parts not open yet (WHC_COMING_SOON) say so and do nothing else.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { FEATURE_KEYS } from '../src/entitlements/catalogue.js';
import { PLANS } from '../src/entitlements/plans.js';
import { resolve } from '../src/entitlements/resolve.js';
import { Hosted, HOSTED_SOON, type NewMachine } from '../src/hosted/hosted.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { User } from '../src/store.js';
import { acceptInvite, githubSignIn, launchMate, newFlow, stepupField, type Flow } from './flow.js';
import { freePort, github, loopbackLookup, type FakeGithub } from './helpers.js';

/** Records what it is asked to make; `kind` decides whether the gateway pays for it ('aws') or not. */
class FakeProvisioner implements Provisioner {
	constructor(readonly kind: string) {}
	readonly expected = { createMs: 1000, startMs: 1000 };
	created: InstanceSpec[] = [];
	private states = new Map<string, InstanceState>();
	async create(spec: InstanceSpec) {
		this.created.push(spec);
		const id = `i-${String(this.created.length).padStart(17, '0')}`;
		this.states.set(id, 'running');
		return id;
	}
	async start(id: string) {
		this.states.set(id, 'running');
	}
	async stop(id: string) {
		this.states.set(id, 'stopped');
	}
	async destroy(id: string) {
		this.states.set(id, 'terminated');
	}
	async state(id: string) {
		return this.states.get(id);
	}
}

const machine = (name: string, crew: 'first' | 'room' = 'first'): NewMachine => {
	const m = Hosted.check({ name, size: 'small', region: 'us-east-1', plan: 'auto', crew });
	if (typeof m === 'string') throw new Error(m);
	return m;
};

/** Makes the account from the sign-up page, as its form does. */
async function signUp(gateway: string, gh: FakeGithub, login: string, name: string): Promise<Flow> {
	const f = newFlow(gateway, loopbackLookup, login);
	gh.emails.set(login, [`${login}@example.net`]);
	expect(new URL((await githubSignIn(f)).url).pathname).toBe('/signup');
	const { ceremonyId, options } = await f.browser.postJson(`${gateway}/signup/options`, { name });
	const done = await f.browser.postJson(`${gateway}/signup/verify`, { name, ceremonyId, response: f.authenticator.create(options), passkeyName: 'key' });
	expect(done).toMatchObject({ ok: true });
	return f;
}

describe('WHC_COMING_SOON', () => {
	const env = { WHC_PUBLIC_URL: 'http://whc.test:3000' };

	it('names areas to hold back, and nothing when unset', () => {
		expect([...loadConfig(env).comingSoon]).toEqual([]);
		expect([...loadConfig({ ...env, WHC_COMING_SOON: 'teams, events billing' }).comingSoon].sort()).toEqual(['billing', 'events', 'teams']);
	});

	it('refuses an area it does not know', () => {
		expect(() => loadConfig({ ...env, WHC_COMING_SOON: 'teams,machines' })).toThrow("WHC_COMING_SOON may name teams, events, billing, not 'machines'");
	});
});

describe('every customer plan', () => {
	it('keeps both hosted-machine features off without the operator, even where they cost the gateway nothing', () => {
		const offers = new Set(FEATURE_KEYS);
		for (const plan of Object.keys(PLANS).filter((p) => p !== 'self_hosted')) {
			for (const free of [new Set<never>(), offers]) {
				const r = resolve({ gateway: { offers, free }, org: { plan, suspended: false }, overrides: [], orgPolicy: [], role: 'owner' });
				for (const key of ['cloud_firstmate', 'cloud_second_mates'] as const) expect(r[key].on, `${plan} ${key}`).toBe(false);
			}
		}
	});
});

describe.each(['local', 'aws'])('a managed gateway with the %s provisioner', (kind) => {
	let gh: FakeGithub;
	let gw: Gateway;
	let at: string;
	let p: FakeProvisioner;
	let admin: Flow;
	let customer: Flow;
	let customerUser: User;
	const form = { name: 'cloud-1', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' };

	beforeAll(async () => {
		gh = await github();
		const port = await freePort();
		at = `http://whc.test:${port}`;
		p = new FakeProvisioner(kind);
		gw = await createGateway(loadConfig({ ...gh.env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: at, PORT: String(port), WHC_COMING_SOON: 'teams,events,billing' }), { provisioner: p });
		await gw.listen(port, '127.0.0.1');
		admin = newFlow(at, loopbackLookup);
		await acceptInvite(admin, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: true })).token}`, 'Admin');
		// Anyone signed in may make an account: no invite.
		customer = await signUp(at, gh, `customer-${kind}`, 'Customer');
		customerUser = (await gw.store.listUsers()).find((u) => u.name === 'Customer')!;
	}, 30_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('makes the account for anyone, never an admin', () => {
		expect(customerUser).toMatchObject({ is_admin: false });
	});

	it('shows a customer every way to a hosted machine as coming soon, and no way in', async () => {
		// Adding one moved to Wheelhouse.
		for (const page of ['/machines/new', '/mates']) expect(new URL((await customer.browser.request(`${at}${page}`)).location!, at).pathname, page).toBe('/moved');
		for (const page of ['/start', '/machines']) {
			const text = (await customer.browser.request(`${at}${page}`)).text;
			expect(text, page).toContain('Coming soon');
			expect(text, page).not.toContain('href="/launch"');
			expect(text, page).not.toContain('href="/mates/new');
			expect(text, page).not.toContain('invite-only');
		}
		// Their own computer comes first.
		const start = (await customer.browser.request(`${at}/start`)).text;
		expect(start.indexOf('data-choice="local"')).toBeLessThan(start.indexOf('data-choice="cloud"'));
	});

	it('refuses a customer’s cloud Firstmate, on every page and in Hosted.create', async () => {
		for (const crew of ['first', 'room']) {
			const r = await customer.browser.request(`${at}/hosted`, { form: { ...form, crew, stepup: await stepupField(customer) } });
			expect(r.status, crew).toBe(403);
			expect(r.text, crew).toContain(HOSTED_SOON);
		}
		await expect(gw.hosted.create(customerUser, machine('sneaky'))).rejects.toThrow(HOSTED_SOON);
		await expect(gw.hosted.create(customerUser, machine('sneaky-room', 'room'))).rejects.toThrow(HOSTED_SOON);
		expect(await gw.hosted.canCreate(customerUser)).toBe(false);
		expect(p.created).toHaveLength(0);
	});

	it('refuses a customer’s cloud second mate, its page and its launch', async () => {
		const { ask } = await launchMate(customer, { parent: 'device:00000000-0000-0000-0000-000000000000', name: 'release-mate', charter: 'Own releases.' });
		expect(ask.status).toBe(403);
		expect(ask.text).toContain(HOSTED_SOON);
		expect(await gw.store.listMates(customerUser.id)).toHaveLength(0);
		expect(p.created).toHaveLength(0);
	});

	it('lets the operator launch hosted machines: their own, and one for a customer', async () => {
		expect((await admin.browser.request(`${at}/hosted`, { form: { ...form, stepup: await stepupField(admin) } })).status).toBe(303);
		expect(p.created).toHaveLength(1);
		await gw.hosted.create(customerUser, machine('for-customer'), crypto.randomUUID(), { by: 'operator' });
		expect(p.created).toHaveLength(2);
	});

	it('shows a customer Teams, Events and Billing as coming soon, and does nothing there', async () => {
		// Fleets and joining one are made of teams, so they are held back with them.
		for (const [page, area] of [['/teams', 'teams'], ['/teams/new', 'teams'], ['/fleets', 'teams'], ['/fleets/new', 'teams'], ['/join', 'teams'], ['/events', 'events'], ['/billing', 'billing']] as const) {
			const r = await customer.browser.request(`${at}${page}`);
			expect(r.status, page).toBe(200);
			expect(r.text, page).toContain(`data-coming-soon="${area}"`);
		}
		const made = await customer.browser.request(`${at}/teams`, { form: { name: 'Sneaky team', slug: 'sneaky' } });
		expect(made.status).toBe(403);
		expect(made.text).toContain('Coming soon');
		expect(await gw.teams.store.bySlug('sneaky')).toBeUndefined();
		const fleet = await customer.browser.request(`${at}/fleets`, { form: { kind: 'team', name: 'Sneaky fleet', slug: 'sneaky-fleet' } });
		expect(fleet.status).toBe(403);
		expect(await gw.store.orgBySlug('sneaky-fleet')).toBeUndefined();
		// The menu marks each one (Team, People and Permissions with Teams), and has no fleet switcher. Event
		// sources are a fleet's permissions, so there is no Events of its own.
		const menu = (await customer.browser.request(`${at}/machines`)).text;
		expect(menu.match(/data-nav-soon/g)).toHaveLength(5);
		expect(menu).not.toContain('data-fleet-switch');
		expect(menu).not.toContain('href="/events"');
	});

	it('keeps the real pages for the operator', async () => {
		const fleets = await admin.browser.request(`${at}/fleets/new`);
		expect(fleets.status).toBe(200);
		expect(fleets.text).not.toContain('data-coming-soon');
		expect((await admin.browser.request(`${at}/billing`)).text).not.toContain('data-coming-soon');
		expect((await admin.browser.request(`${at}/machines`)).text).not.toContain('data-nav-soon');
	});
});
