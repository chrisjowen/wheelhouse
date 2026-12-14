// Fleets (docs/design.md, "Fleets"): every account owns a personal fleet from the moment it is made,
// and everything it pairs, launches or plans belongs to that fleet.
import crypto from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { openPglite, type Db } from '../src/db.js';
import { personalSlug, Store, type Organization, type OrgMember } from '../src/store.js';
import { companySlug } from '../src/teams/company.js';
import { Teams } from '../src/teams/service.js';
import type { Team } from '../src/teams/teams.js';

let db: Db;
let store: Store;
beforeEach(async () => {
	db = await openPglite();
	store = new Store(db);
	return () => db.close();
}, 30_000);

const newKey = () => crypto.randomBytes(32).toString('base64url');
const fleets = () => db.query<Organization>('select * from organizations');

describe('a personal fleet', { timeout: 30_000 }, () => {
	it('is made with the account, owned by it alone, under a stand-in slug', async () => {
		const user = await store.createUser('Priya', false);
		const org = await store.personalOrg(user.id);
		expect(org).toMatchObject({ kind: 'personal', plan: 'beta', name: 'Priya', slug: personalSlug(user.id), personal_of: user.id, created_by: user.id });
		expect(await db.query<OrgMember>('select user_id, role from org_members where org_id = $1', [org.id])).toEqual([{ user_id: user.id, role: 'owner' }]);
		expect(await fleets()).toHaveLength(1);
	});

	it('takes the GitHub login once linked, keeps it if the login changes, and leaves a taken login alone', async () => {
		const priya = await store.createUser('Priya', false);
		expect(await store.linkGithub(priya.id, { id: 1, login: 'Priya-K' }, 'sealed')).toBe(true);
		expect((await store.personalOrg(priya.id)).slug).toBe('priya-k');
		// Signing in again after renaming on GitHub doesn't move the fleet's name.
		expect(await store.linkGithub(priya.id, { id: 1, login: 'priya-renamed' }, 'sealed')).toBe(true);
		expect((await store.personalOrg(priya.id)).slug).toBe('priya-k');

		// Her old login, now someone else's on GitHub: the slug is taken, so theirs keeps its stand-in.
		const other = await store.createUser('Other', false);
		expect(await store.linkGithub(other.id, { id: 2, login: 'priya-k' }, 'sealed')).toBe(true);
		expect((await store.personalOrg(other.id)).slug).toBe(personalSlug(other.id));
	});

	it('is made on first use for an account from before fleets', async () => {
		const id = crypto.randomUUID();
		await db.query('insert into users (id, name, webauthn_user_id, created_at) values ($1,$2,$3,$4)', [id, 'Old', 'w-old', 1]);
		const org = await store.personalOrg(id);
		expect(org.personal_of).toBe(id);
		expect((await store.personalOrg(id)).id).toBe(org.id);
	});

	it('goes when its account does, ships and all', async () => {
		const user = await store.createUser('Gone', false);
		await store.addHostedDevice(user.id, 'laptop', newKey(), 'darwin-arm64');
		await db.query('delete from users where id = $1', [user.id]);
		expect(await fleets()).toEqual([]);
		expect(await db.query('select * from org_members')).toEqual([]);
	});
});

describe('what a user makes belongs to their personal fleet', { timeout: 30_000 }, () => {
	it('ships, hosted machines and mates, planned or registered', async () => {
		const user = await store.createUser('Priya', false);
		const orgId = (await store.personalOrg(user.id)).id;

		const device = await store.addHostedDevice(user.id, 'laptop', newKey(), 'darwin-arm64');
		const machine = await store.createHosted({ user_id: user.id, name: 'cloud-1', size: 'medium', region: 'eu-west-2', plan: 'auto', crew: 'firstmate', provisioner: 'local' });
		const planned = await store.createMate({ user_id: user.id, name: 'scout', charter: 'look', parent_ref: `device:${device.id}`, machine_ref: `hosted:${machine.id}`, projects: '' });
		const registered = await store.registerMate({ user_id: user.id, name: 'builder', charter: 'build', parent_ref: `device:${device.id}`, machine_ref: `hosted:${machine.id}`, home: '/h' });

		for (const row of [device, machine, planned, registered]) expect(row.org_id).toBe(orgId);
		for (const [table, id] of [['devices', device.id], ['hosted_machines', machine.id], ['mates', planned.id], ['mates', registered.id]] as const) {
			const [stored] = await db.query<{ org_id: string }>(`select org_id from ${table} where id = $1`, [id]);
			expect(stored!.org_id, table).toBe(orgId);
		}
	});

	it('a mate registration from before fleets gains it when re-registered', async () => {
		const user = await store.createUser('Priya', false);
		const mate = { user_id: user.id, name: 'builder', charter: 'build', parent_ref: 'device:a', machine_ref: 'hosted:b', home: '/h' };
		const first = await store.registerMate(mate);
		await db.query('update mates set org_id = null where id = $1', [first.id]);
		const again = await store.registerMate({ ...mate, charter: 'build more' });
		expect(again.id).toBe(first.id);
		expect(again.org_id).toBe((await store.personalOrg(user.id)).id);
	});
});

describe('a company fleet', { timeout: 30_000 }, () => {
	let teams: Teams;
	beforeEach(() => {
		teams = new Teams(db);
	});

	async function person(name: string, emails: string[]) {
		const user = await store.createUser(name, false);
		await store.setEmails(user.id, emails);
		return { id: user.id, emails: emails.join(',').toLowerCase() };
	}
	async function makeTeam(name: string, slug: string, user: { id: string; emails: string }): Promise<Team> {
		const made = await teams.create(name, slug, user);
		if (typeof made === 'string') throw new Error(made);
		return made;
	}
	const companyFleets = () => db.query<Organization>("select * from organizations where kind = 'company'");
	const roles = async (orgId: string) =>
		Object.fromEntries((await db.query<OrgMember>('select user_id, role from org_members where org_id = $1', [orgId])).map((m) => [m.user_id, m.role]));

	it('is made by the first team at a domain, owned by its maker and named after the domain, and kept in step with companies', async () => {
		const ann = await person('Ann', ['ann@acme.test']);
		const widgets = await makeTeam('Widgets', 'widgets', ann);
		const [org] = await companyFleets();
		expect(org).toMatchObject({ id: widgets.org_id, kind: 'company', slug: 'acme.test', name: 'acme.test', plan: 'beta', created_by: ann.id, personal_of: null });
		expect(await roles(org!.id)).toEqual({ [ann.id]: 'owner' });
		expect(await teams.companies.domainsOf(org!.id)).toEqual(['acme.test']);
		// The same company, for a gateway from before company fleets.
		const [team] = await db.query<{ company_id: string }>('select company_id from teams where id = $1', [widgets.id]);
		expect(team!.company_id).toBe(org!.id);
		expect(await db.query('select domain from company_domains where company_id = $1', [org!.id])).toEqual([{ domain: 'acme.test' }]);
	});

	it('keeps a stand-in slug without a domain, and gives a later team at the same domain the same fleet', async () => {
		const dee = await person('Dee', []);
		const solo = await makeTeam('Solo', 'solo', dee);
		expect((await companyFleets())[0]!.slug).toBe(companySlug(solo.org_id));

		const ann = await person('Ann', ['ann@acme.test']);
		const bea = await person('Bea', ['bea@acme.test']);
		const widgets = await makeTeam('Widgets', 'widgets', ann);
		const gadgets = await makeTeam('Gadgets', 'gadgets', bea);
		expect(gadgets.org_id).toBe(widgets.org_id);
		expect(await roles(widgets.org_id)).toEqual({ [ann.id]: 'owner', [bea.id]: 'member' });
		expect(await teams.companies.mayChange(widgets.org_id, ann.id)).toBe(true);
		expect(await teams.companies.mayChange(widgets.org_id, bea.id)).toBe(false);
	});

	it('takes in whoever joins one of its teams as a Member, and lets a Member go with the last of them', async () => {
		const ann = await person('Ann', ['ann@acme.test']);
		const xan = await person('Xan', ['xan@elsewhere.test']);
		const widgets = await makeTeam('Widgets', 'widgets', ann);
		const gadgets = await makeTeam('Gadgets', 'gadgets', ann);

		expect(await teams.store.addMember(widgets.id, xan.id, 'admin', ann.id)).toBe(true);
		expect(await teams.store.addMember(gadgets.id, xan.id, 'member', ann.id)).toBe(true);
		expect((await roles(widgets.org_id))[xan.id]).toBe('member');

		expect(await teams.store.removeMember(widgets.id, xan.id)).toBe('removed');
		expect((await roles(widgets.org_id))[xan.id]).toBe('member');
		expect(await teams.store.removeMember(gadgets.id, xan.id)).toBe('removed');
		expect((await roles(widgets.org_id))[xan.id]).toBeUndefined();

		// The owner stays the owner, on a team or not.
		await teams.store.addMember(widgets.id, xan.id, 'owner', ann.id);
		expect(await teams.store.removeMember(widgets.id, ann.id)).toBe('removed');
		expect(await teams.store.removeMember(gadgets.id, ann.id)).toBe('last-owner');
		await teams.store.addMember(gadgets.id, xan.id, 'owner', ann.id);
		expect(await teams.store.removeMember(gadgets.id, ann.id)).toBe('removed');
		expect((await roles(widgets.org_id))[ann.id]).toBe('owner');
	});

	it('is made once when two people race to make the first team at a domain, leaving no spare fleet behind', async () => {
		const ann = await person('Ann', ['ann@acme.test']);
		const bea = await person('Bea', ['bea@acme.test']);
		const [a, b] = await Promise.all([teams.companies.resolve(['acme.test'], ann.id, 'A'), teams.companies.resolve(['acme.test'], bea.id, 'B')]);
		expect(a).toBe(b);
		expect(await companyFleets()).toHaveLength(1);
		expect(await db.query('select id from companies')).toEqual([{ id: a }]);
		expect(Object.keys(await roles(a))).toHaveLength(1);
	});

	it('refuses a domain another fleet has, and changes both its own domains and the old companies’ together', async () => {
		const ann = await person('Ann', ['ann@acme.test']);
		const cal = await person('Cal', ['cal@other.test']);
		const widgets = await makeTeam('Widgets', 'widgets', ann);
		const other = await makeTeam('Other', 'other', cal);
		expect(await teams.companies.setDomains(other.org_id, 'Other', ['acme.test'])).toBe('taken');
		expect(await teams.companies.setDomains(widgets.org_id, 'Acme', ['acme.io', 'acme.test'])).toBe('ok');
		expect(await teams.companies.get(widgets.org_id)).toMatchObject({ name: 'Acme' });
		expect(await db.query('select domain from company_domains where company_id = $1 order by domain', [widgets.org_id])).toEqual([{ domain: 'acme.io' }, { domain: 'acme.test' }]);
		// The slug it took first stays.
		expect((await companyFleets()).find((o) => o.id === widgets.org_id)!.slug).toBe('acme.test');
	});
});
