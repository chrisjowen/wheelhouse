// Migrating a database from before company_id existed (docs/teams.md, "Companies and the Viewer
// role"): a team made under the old schema gets a company backfilled, and its maker's team quota
// counter is repaired, rather than the gateway breaking or the counter resetting.
import crypto from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { COMPANY_ORGS_DOWN, ENTITLEMENTS_DOWN, GRANTS_DOWN, migrate, openPglite, ORGS_DOWN, type Db } from '../src/db.js';
import { FleetGrants } from '../src/grants.js';
import { Entitlements, gatewayOffers } from '../src/entitlements/service.js';
import { personalSlug, Store, type Organization, type OrgMember } from '../src/store.js';
import { companySlug, emailDomains } from '../src/teams/company.js';
import { Teams } from '../src/teams/service.js';

/** A PGlite database with none of this change's migrations run yet, so a test can seed the old shape. */
async function unmigratedPglite(): Promise<Db> {
	const { PGlite } = await import('@electric-sql/pglite');
	const pg = new PGlite();
	return {
		async query(sql, params) {
			return (await pg.query(sql, params as unknown[])).rows as never[];
		},
		async exec(sql) {
			await pg.exec(sql);
		},
		async close() {
			await pg.close();
		}
	};
}

describe('migrating from before companies existed', () => {
	it('adds company_id to an existing teams table without breaking it, and repairs its rows and their makers’ quotas', async () => {
		const db = await unmigratedPglite();
		// The shape `teams` and `users` had before this round: no company_id, no teams_made.
		await db.exec(`
			create table users (id uuid primary key, name text not null, is_admin boolean not null default false,
				webauthn_user_id text not null unique, created_at bigint not null, disabled_at bigint);
			create table teams (id uuid primary key, slug text not null unique, name text not null,
				created_by uuid references users(id) on delete set null, created_at bigint not null,
				docket_state text not null default 'pending', docket_db text, docket_error text,
				docket_key text, docket_key_id text, docket_key_expires_at bigint, docket_at bigint);
		`);
		const ownerId = crypto.randomUUID();
		await db.query('insert into users (id, name, webauthn_user_id, created_at) values ($1,$2,$3,$4)', [ownerId, 'Old Owner', 'w1', 1]);
		const teamId = crypto.randomUUID();
		await db.query('insert into teams (id, slug, name, created_by, created_at) values ($1,$2,$3,$4,$5)', [teamId, 'legacy', 'Legacy squad', ownerId, 1]);

		// The fix this change made (company_id, then teams) must not error on a database already at the old shape.
		await expect(migrate(db)).resolves.toBeUndefined();
		const [bare] = await db.query<{ company_id: string | null }>('select company_id from teams where id = $1', [teamId]);
		expect(bare!.company_id).toBeNull();

		const teams = new Teams(db);
		await teams.backfillCompanies();

		const [after] = await db.query<{ company_id: string | null }>('select company_id from teams where id = $1', [teamId]);
		expect(after!.company_id).toBeTruthy();
		const company = (await teams.companies.get(after!.company_id!))!;
		expect(company.created_by).toBe(ownerId);

		const [user] = await db.query<{ teams_made: number }>('select teams_made from users where id = $1', [ownerId]);
		expect(user!.teams_made).toBeGreaterThanOrEqual(1);

		// Idempotent: running it again (as every gateway start-up does) changes nothing further.
		await teams.backfillCompanies();
		const [again] = await db.query<{ company_id: string | null }>('select company_id from teams where id = $1', [teamId]);
		expect(again!.company_id).toBe(after!.company_id);

		await db.close();
	}, 30_000);
});

// Fleets (docs/design.md, "Fleets"): a database from before them gets a personal fleet for every user
// that owns their ships, hosted machines and mates; ORGS_DOWN takes it back to that shape.
describe('migrating to fleets and back', { timeout: 30_000 }, () => {
	const T0 = 1_700_000_000_000;
	const FLEET_TABLES = ['organizations', 'org_members', 'org_domains', 'operator_overrides', 'org_features', 'team_features'];
	const OWNED = ['devices', 'hosted_machines', 'mates'];

	/** A fresh database at the shape it had before fleets: everything up, then the fleet part down. */
	async function beforeFleets(): Promise<Db> {
		const db = await openPglite();
		await db.exec(ORGS_DOWN);
		return db;
	}

	async function tableExists(db: Db, table: string): Promise<boolean> {
		return (await db.query("select 1 from information_schema.tables where table_schema = 'public' and table_name = $1", [table])).length > 0;
	}
	async function hasColumn(db: Db, table: string, column: string): Promise<boolean> {
		return (await db.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2", [table, column])).length > 0;
	}
	const count = async (db: Db, table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

	// Rows exactly as a gateway from before fleets writes them: no org_id anywhere.
	async function oldUser(db: Db, name: string, login: string | null, at: number): Promise<string> {
		const id = crypto.randomUUID();
		await db.query('insert into users (id, name, webauthn_user_id, created_at, github_login) values ($1,$2,$3,$4,$5)', [id, name, crypto.randomUUID(), at, login]);
		return id;
	}
	async function oldDevice(db: Db, userId: string, revoked = false): Promise<string> {
		const id = crypto.randomUUID();
		await db.query('insert into devices (id, user_id, public_key, fingerprint, name, paired_at, revoked_at) values ($1,$2,$3,$4,$5,$6,$7)', [
			id, userId, crypto.randomBytes(32).toString('base64url'), 'AAAA-BBBB-CCCC-DDDD', 'laptop', T0, revoked ? T0 + 1 : null
		]);
		return id;
	}
	async function oldHosted(db: Db, userId: string): Promise<string> {
		const id = crypto.randomUUID();
		await db.query(
			`insert into hosted_machines (id, user_id, name, size, region, plan, crew, state, state_at, provisioner, created_at)
			 values ($1,$2,'cloud-1','medium','eu-west-2','auto','firstmate','running',$3,'local',$3)`,
			[id, userId, T0]
		);
		return id;
	}
	async function oldMate(db: Db, userId: string): Promise<string> {
		const id = crypto.randomUUID();
		await db.query("insert into mates (id, user_id, name, charter, parent_ref, machine_ref, created_at) values ($1,$2,'scout','look around','device:x','hosted:y',$3)", [id, userId, T0]);
		return id;
	}

	async function seed(db: Db) {
		const alice = await oldUser(db, 'Alice', 'Alice-Dev', T0);
		const bob = await oldUser(db, 'Bob', null, T0 + 1);
		const carol = await oldUser(db, 'Carol', 'carol', T0 + 2);
		// A later account still holding a login another account has (GitHub logins can be renamed and reused).
		const late = await oldUser(db, 'Late Carol', 'CAROL', T0 + 3);
		const rows = {
			devices: [await oldDevice(db, alice), await oldDevice(db, alice, true), await oldDevice(db, carol)],
			hosted_machines: [await oldHosted(db, alice)],
			mates: [await oldMate(db, bob), await oldMate(db, late)]
		};
		return { users: { alice, bob, carol, late }, rows };
	}

	async function up(db: Db): Promise<Store> {
		await migrate(db);
		const store = new Store(db, () => T0 + 1000);
		await store.backfillOrgs();
		return store;
	}

	async function fleetOf(db: Db, userId: string): Promise<Organization> {
		const [org] = await db.query<Organization>('select * from organizations where personal_of = $1', [userId]);
		return org!;
	}

	it('starts from the shape before fleets', async () => {
		const db = await beforeFleets();
		for (const t of FLEET_TABLES) expect(await tableExists(db, t), t).toBe(false);
		for (const t of OWNED) expect(await hasColumn(db, t, 'org_id'), t).toBe(false);
		await db.close();
	});

	it('up: gives every user a personal fleet they alone own, holding their ships, hosted machines and mates', async () => {
		const db = await beforeFleets();
		const { users, rows } = await seed(db);
		await up(db);

		const orgs = await db.query<Organization>('select * from organizations order by created_at');
		expect(orgs).toHaveLength(4);
		for (const [name, userId] of [['Alice', users.alice], ['Bob', users.bob], ['Carol', users.carol], ['Late Carol', users.late]] as const) {
			const org = await fleetOf(db, userId);
			expect(org).toMatchObject({ kind: 'personal', plan: 'beta', docket_binding: 'shared', name, personal_of: userId, created_by: userId, suspended_at: null });
			const members = await db.query<OrgMember>('select * from org_members where org_id = $1', [org.id]);
			expect(members).toEqual([{ org_id: org.id, user_id: userId, role: 'owner', joined_at: T0 + 1000 }]);
		}
		// Named after the GitHub login where there is one and it is free; the earlier account wins a clash.
		expect((await fleetOf(db, users.alice)).slug).toBe('alice-dev');
		expect((await fleetOf(db, users.carol)).slug).toBe('carol');
		expect((await fleetOf(db, users.bob)).slug).toBe(personalSlug(users.bob));
		expect((await fleetOf(db, users.late)).slug).toBe(personalSlug(users.late));

		for (const table of OWNED) {
			const owned = await db.query<{ id: string; user_id: string; org_id: string }>(`select id, user_id, org_id from ${table}`);
			expect(owned.map((r) => r.id).sort(), table).toEqual([...rows[table as keyof typeof rows]].sort());
			for (const r of owned) expect(r.org_id, table).toBe((await fleetOf(db, r.user_id)).id);
		}
		await db.close();
	});

	it('up again changes nothing, and picks up rows a gateway from before fleets wrote meanwhile', async () => {
		const db = await beforeFleets();
		const { users } = await seed(db);
		await up(db);
		const before = await db.query('select * from organizations order by id');
		const membersBefore = await db.query('select * from org_members order by org_id');

		// An older gateway, still running during a rollout (or after a rollback), writes rows without org_id.
		const newcomer = await oldUser(db, 'Newcomer', 'newcomer', T0 + 10);
		const lateDevice = await oldDevice(db, users.bob);
		const lateMate = await oldMate(db, users.alice);
		await up(db);

		const after = await db.query<Organization>('select * from organizations order by id');
		expect(after.filter((o) => o.personal_of !== newcomer)).toEqual(before);
		expect((await db.query('select * from org_members order by org_id')).filter((m) => (m as OrgMember).user_id !== newcomer)).toEqual(membersBefore);
		expect((await fleetOf(db, newcomer)).slug).toBe('newcomer');
		const [device] = await db.query<{ org_id: string }>('select org_id from devices where id = $1', [lateDevice]);
		expect(device!.org_id).toBe((await fleetOf(db, users.bob)).id);
		const [mate] = await db.query<{ org_id: string }>('select org_id from mates where id = $1', [lateMate]);
		expect(mate!.org_id).toBe((await fleetOf(db, users.alice)).id);
		expect(await db.query('select id from devices where org_id is null')).toEqual([]);
		await db.close();
	});

	it('down: drops the fleet tables and columns and keeps every other row; up again restores the same ownership', async () => {
		const db = await beforeFleets();
		const { users } = await seed(db);
		await up(db);
		const counts = Object.fromEntries(await Promise.all(['users', ...OWNED].map(async (t) => [t, await count(db, t)])));

		await db.exec(ORGS_DOWN);
		for (const t of FLEET_TABLES) expect(await tableExists(db, t), t).toBe(false);
		for (const t of OWNED) expect(await hasColumn(db, t, 'org_id'), t).toBe(false);
		for (const [t, n] of Object.entries(counts)) expect(await count(db, t), t).toBe(n);
		// A gateway from before fleets carries on writing as it always did.
		await oldDevice(db, users.carol);
		// And down is safe to repeat.
		await expect(db.exec(ORGS_DOWN)).resolves.toBeUndefined();

		await up(db);
		expect(await count(db, 'organizations')).toBe(4);
		expect((await fleetOf(db, users.alice)).slug).toBe('alice-dev');
		for (const t of OWNED) expect(await db.query(`select id from ${t} where org_id is null`), t).toEqual([]);
		await db.close();
	});
});

// Company fleets (docs/design.md, "Fleets"): each company from before them becomes a fleet of kind
// 'company' with the same id, owned by whoever made it, holding its domains and teams, with everyone on
// its teams as Members; COMPANY_ORGS_DOWN takes it back to personal fleets alone. Nobody's access
// changes either way: the same people read, and change, the same things.
describe('migrating companies to company fleets and back', { timeout: 30_000 }, () => {
	const T0 = 1_700_000_000_000;

	/** A fresh database at the shape it had before company fleets: everything up, then that part down. */
	async function beforeCompanyFleets(): Promise<Db> {
		const db = await openPglite();
		await db.exec(COMPANY_ORGS_DOWN);
		return db;
	}

	async function hasColumn(db: Db, table: string, column: string): Promise<boolean> {
		return (await db.query("select 1 from information_schema.columns where table_schema = 'public' and table_name = $1 and column_name = $2", [table, column])).length > 0;
	}
	const count = async (db: Db, table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

	// Rows exactly as a gateway from before company fleets writes them: companies, their domains, teams by company_id.
	async function oldUser(db: Db, name: string, emails: string, at = T0): Promise<string> {
		const id = crypto.randomUUID();
		await db.query('insert into users (id, name, webauthn_user_id, created_at, emails) values ($1,$2,$3,$4,$5)', [id, name, crypto.randomUUID(), at, emails]);
		return id;
	}
	async function oldCompany(db: Db, name: string, createdBy: string | null, domains: string[], at = T0): Promise<string> {
		const id = crypto.randomUUID();
		await db.query('insert into companies (id, name, created_by, created_at) values ($1,$2,$3,$4)', [id, name, createdBy, at]);
		for (const d of domains) await db.query('insert into company_domains (domain, company_id) values ($1,$2)', [d, id]);
		return id;
	}
	async function oldTeam(db: Db, slug: string, companyId: string, createdBy: string | null, members: [string, string][]): Promise<string> {
		const id = crypto.randomUUID();
		await db.query('insert into teams (id, slug, name, created_by, created_at, company_id) values ($1,$2,$3,$4,$5,$6)', [id, slug, slug, createdBy, T0, companyId]);
		for (const [i, [userId, role]] of members.entries()) {
			await db.query('insert into team_members (team_id, user_id, role, joined_at) values ($1,$2,$3,$4)', [id, userId, role, T0 + 10 + i]);
		}
		return id;
	}

	/**
	 * Acme (two teams, two domains, made by Ann), Globex (one team, made by Gus who has since gone, so no
	 * owner), and Solo (no domain at all). Val and Wes are at Acme's domains but on no team; Xan is on
	 * Acme's Widgets team from another domain; Cal is at another company altogether.
	 */
	async function seed(db: Db) {
		const ann = await oldUser(db, 'Ann', 'ann@acme.test');
		const bea = await oldUser(db, 'Bea', 'bea@acme.test,bea@home.test');
		const val = await oldUser(db, 'Val', 'val@acme.test');
		const wes = await oldUser(db, 'Wes', 'wes@acme.io');
		const xan = await oldUser(db, 'Xan', 'xan@elsewhere.test');
		const gil = await oldUser(db, 'Gil', 'gil@globex.test');
		const cal = await oldUser(db, 'Cal', 'cal@other.test');
		const dee = await oldUser(db, 'Dee', '');
		const users = { ann, bea, val, wes, xan, gil, cal, dee };

		const acme = await oldCompany(db, 'Acme', ann, ['acme.test', 'acme.io']);
		const globex = await oldCompany(db, 'globex.test', null, ['globex.test'], T0 + 1);
		const solo = await oldCompany(db, 'Solo', dee, [], T0 + 2);
		const companies = { acme, globex, solo };

		const widgets = await oldTeam(db, 'widgets', acme, ann, [[ann, 'owner'], [bea, 'admin'], [xan, 'member']]);
		const gadgets = await oldTeam(db, 'gadgets', acme, bea, [[bea, 'owner'], [ann, 'member']]);
		const rockets = await oldTeam(db, 'rockets', globex, null, [[gil, 'owner']]);
		const lonely = await oldTeam(db, 'lonely', solo, dee, [[dee, 'owner']]);
		const teams = { widgets, gadgets, rockets, lonely };
		return { users, companies, teams };
	}

	async function up(db: Db): Promise<Teams> {
		await migrate(db);
		await new Store(db, () => T0 + 1000).backfillOrgs();
		const teams = new Teams(db, undefined, undefined, () => T0 + 1000);
		await teams.backfillCompanies();
		return teams;
	}

	/**
	 * Who may do what on every team, by the rules from before company fleets, read straight from the
	 * company tables: a member by their role, a company Viewer by a verified email at one of the team's
	 * company's domains, and only whoever made the company changing its domains.
	 */
	async function accessBefore(db: Db) {
		const users = await db.query<{ id: string; emails: string }>('select id, emails from users order by id');
		const teams = await db.query<{ id: string; company_id: string }>('select id, company_id from teams order by id');
		const out: Record<string, unknown> = {};
		for (const u of users) {
			for (const t of teams) {
				const [member] = await db.query<{ role: string }>('select role from team_members where team_id = $1 and user_id = $2', [t.id, u.id]);
				const domains = emailDomains(u.emails);
				const viewer = domains.length > 0 && (await db.query('select 1 from company_domains where company_id = $1 and domain = any($2::text[])', [t.company_id, domains])).length > 0;
				const [company] = await db.query<{ created_by: string | null }>('select created_by from companies where id = $1', [t.company_id]);
				const companyDomains = (await db.query<{ domain: string }>('select domain from company_domains where company_id = $1 order by domain', [t.company_id])).map((r) => r.domain);
				out[`${u.id} ${t.id}`] = { role: member?.role, viewer, changesCompany: company!.created_by === u.id, companyDomains };
			}
		}
		return out;
	}

	/** The same, as the gateway works it out now, through the code every request goes through. */
	async function accessAfter(db: Db, teams: Teams) {
		const users = await db.query<{ id: string; emails: string }>('select id, emails from users order by id');
		const ids = await db.query<{ id: string }>('select id from teams order by id');
		const out: Record<string, unknown> = {};
		for (const u of users) {
			for (const { id } of ids) {
				const t = (await teams.store.get(id))!;
				out[`${u.id} ${t.id}`] = {
					role: await teams.store.roleOf(t.id, u.id),
					viewer: await teams.viewerAccess(t, u),
					changesCompany: await teams.companies.mayChange(t.org_id, u.id),
					companyDomains: await teams.companies.domainsOf(t.org_id)
				};
			}
		}
		return out;
	}

	const companyOrgs = (db: Db) => db.query<Organization>("select * from organizations where kind = 'company' order by created_at");
	const membersOf = async (db: Db, orgId: string) =>
		Object.fromEntries((await db.query<OrgMember>('select user_id, role from org_members where org_id = $1', [orgId])).map((m) => [m.user_id, m.role]));

	it('starts from the shape before company fleets', async () => {
		const db = await beforeCompanyFleets();
		expect(await hasColumn(db, 'teams', 'org_id')).toBe(false);
		expect(await count(db, 'organizations')).toBe(0);
		await db.close();
	});

	it('up: makes each company a fleet with its id, name, maker, domains and teams, with its team members as Members', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies, teams } = await seed(db);
		await up(db);

		const orgs = await companyOrgs(db);
		expect(orgs.map((o) => o.id)).toEqual([companies.acme, companies.globex, companies.solo]);
		expect(orgs[0]).toMatchObject({ kind: 'company', name: 'Acme', plan: 'beta', personal_of: null, created_by: users.ann, created_at: T0, suspended_at: null, docket_binding: 'shared' });
		expect(orgs[1]).toMatchObject({ name: 'globex.test', created_by: null });
		// Named after its first domain, alphabetically; one with no domain keeps its stand-in.
		expect(orgs.map((o) => o.slug)).toEqual(['acme.io', 'globex.test', companySlug(companies.solo)]);

		const domains = await db.query<{ domain: string; org_id: string }>('select * from org_domains order by domain');
		const old = await db.query<{ domain: string; company_id: string }>('select * from company_domains order by domain');
		expect(domains).toEqual(old.map((d) => ({ domain: d.domain, org_id: d.company_id })));

		for (const id of Object.values(teams)) {
			const [t] = await db.query<{ company_id: string; org_id: string }>('select company_id, org_id from teams where id = $1', [id]);
			expect(t!.org_id).toBe(t!.company_id);
		}
		// Whoever made it owns it; everyone on one of its teams is a Member, whatever their team role.
		expect(await membersOf(db, companies.acme)).toEqual({ [users.ann]: 'owner', [users.bea]: 'member', [users.xan]: 'member' });
		expect(await membersOf(db, companies.globex)).toEqual({ [users.gil]: 'member' });
		expect(await membersOf(db, companies.solo)).toEqual({ [users.dee]: 'owner' });
		// Team roles are as they were, and a domain Viewer is not stored as a member.
		expect(await db.query('select user_id, role from team_members where team_id = $1 order by joined_at', [teams.widgets])).toEqual([
			{ user_id: users.ann, role: 'owner' },
			{ user_id: users.bea, role: 'admin' },
			{ user_id: users.xan, role: 'member' }
		]);
		// Personal fleets are untouched: still one each, owned alone.
		expect(await count(db, "organizations where kind = 'personal'")).toBe(8);
		await db.close();
	});

	it('changes nobody’s access: the same people read, and change, the same things', async () => {
		const db = await beforeCompanyFleets();
		await seed(db);
		const before = await accessBefore(db);
		const teams = await up(db);
		const after = await accessAfter(db, teams);
		expect(after).toEqual(before);
		// And the old tables still say the same, for a gateway from before company fleets.
		expect(await accessBefore(db)).toEqual(before);
		await db.close();
	});

	it('keeps the old tables in step from then on, so a rollback still sees the same access', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies } = await seed(db);
		const teams = await up(db);

		// Changes made after company fleets: new domains, a new company and team, someone joining.
		expect(await teams.companies.setDomains(companies.acme, 'Acme Inc', ['acme.test', 'acme.dev'])).toBe('ok');
		await teams.store.setRole((await teams.store.bySlug('gadgets'))!.id, users.ann, 'admin');
		const made = await teams.create('Initech', 'initech', { id: users.cal, emails: 'cal@other.test' }, 10);
		if (typeof made === 'string') throw new Error(made);
		await teams.store.addMember(made.id, users.val, 'member', users.cal);

		expect(await accessAfter(db, teams)).toEqual(await accessBefore(db));
		const [company] = await db.query<{ name: string }>('select name from companies where id = $1', [companies.acme]);
		expect(company!.name).toBe('Acme Inc');
		await db.close();
	});

	it('up again changes nothing, and picks up what a gateway from before company fleets wrote meanwhile', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies, teams: ids } = await seed(db);
		const teams = await up(db);
		const orgsBefore = await db.query('select * from organizations order by id');
		const membersBefore = await db.query('select * from org_members order by org_id, user_id');

		await up(db);
		expect(await db.query('select * from organizations order by id')).toEqual(orgsBefore);
		expect(await db.query('select * from org_members order by org_id, user_id')).toEqual(membersBefore);

		// An older gateway (after a rollback) makes a company, a team in it, and adds someone to an old team.
		const newco = await oldCompany(db, 'Newco', users.cal, ['newco.test'], T0 + 5);
		const team = await oldTeam(db, 'newco-squad', newco, users.cal, [[users.cal, 'owner'], [users.wes, 'member']]);
		await db.query('insert into team_members (team_id, user_id, role, joined_at) values ($1,$2,$3,$4)', [ids.rockets, users.val, 'member', T0 + 20]);
		const before = await accessBefore(db);
		await up(db);

		expect((await companyOrgs(db)).map((o) => [o.id, o.slug])).toContainEqual([newco, 'newco.test']);
		expect(await membersOf(db, newco)).toEqual({ [users.cal]: 'owner', [users.wes]: 'member' });
		expect((await membersOf(db, companies.globex))[users.val]).toBe('member');
		const [t] = await db.query<{ org_id: string }>('select org_id from teams where id = $1', [team]);
		expect(t!.org_id).toBe(newco);
		expect(await accessAfter(db, teams)).toEqual(before);
		await db.close();
	});

	it('picks up a domain added or removed, and a rename, that an old gateway makes to an already-migrated company', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies } = await seed(db);
		const teams = await up(db);

		// An older gateway (after a rollback) renames Acme and edits its domains directly, the old way.
		await db.query('update companies set name = $2 where id = $1', [companies.acme, 'Acme Renamed']);
		await db.query('insert into company_domains (domain, company_id) values ($1,$2)', ['acme.dev', companies.acme]);
		await db.query('delete from company_domains where domain = $1', ['acme.io']);
		const before = await accessBefore(db);

		await up(db);

		// Wes (wes@acme.io) loses Viewer access and nobody at acme.dev has it yet: the same under both rules.
		expect(await accessAfter(db, teams)).toEqual(before);
		const [org] = await db.query<{ name: string }>('select name from organizations where id = $1', [companies.acme]);
		expect(org!.name).toBe('Acme Renamed');
		expect(await db.query('select domain from org_domains where org_id = $1 order by domain', [companies.acme])).toEqual([{ domain: 'acme.dev' }, { domain: 'acme.test' }]);
		await db.close();
	});

	it('gives a team from before company_id the company already at its maker’s domain', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies } = await seed(db);
		const id = crypto.randomUUID();
		await db.query('insert into teams (id, slug, name, created_by, created_at) values ($1,$2,$3,$4,$5)', [id, 'legacy', 'Legacy', users.val, T0]);
		await db.query('insert into team_members (team_id, user_id, role, joined_at) values ($1,$2,$3,$4)', [id, users.val, 'owner', T0]);
		await up(db);
		const [t] = await db.query<{ company_id: string; org_id: string }>('select company_id, org_id from teams where id = $1', [id]);
		expect(t).toEqual({ company_id: companies.acme, org_id: companies.acme });
		expect(await db.query('select domain from org_domains where org_id = $1 order by domain', [companies.acme])).toEqual([{ domain: 'acme.io' }, { domain: 'acme.test' }]);
		expect((await membersOf(db, companies.acme))[users.val]).toBe('member');
		await db.close();
	});

	it('down: drops company fleets and teams.org_id, keeping personal fleets and every company; up again restores them', async () => {
		const db = await beforeCompanyFleets();
		const { users, companies } = await seed(db);
		const teams = await up(db);
		const access = await accessAfter(db, teams);
		const orgs = await companyOrgs(db);
		const counts = Object.fromEntries(await Promise.all(['users', 'companies', 'company_domains', 'teams', 'team_members'].map(async (t) => [t, await count(db, t)])));

		await db.exec(COMPANY_ORGS_DOWN);
		expect(await hasColumn(db, 'teams', 'org_id')).toBe(false);
		expect(await companyOrgs(db)).toEqual([]);
		expect(await count(db, "org_members m join organizations o on o.id = m.org_id where o.kind = 'personal'")).toBe(8);
		expect(await count(db, 'org_domains')).toBe(0);
		for (const [t, n] of Object.entries(counts)) expect(await count(db, t), t).toBe(n);
		await expect(db.exec(COMPANY_ORGS_DOWN)).resolves.toBeUndefined();

		const again = await up(db);
		expect(await companyOrgs(db)).toEqual(orgs);
		expect(await accessAfter(db, again)).toEqual(access);
		expect((await membersOf(db, companies.acme))[users.ann]).toBe('owner');

		// ORGS_DOWN, all the way back to before fleets, takes teams.org_id with it.
		await db.exec(ORGS_DOWN);
		expect(await hasColumn(db, 'teams', 'org_id')).toBe(false);
		expect(await count(db, 'companies')).toBe(3);
		await db.close();
	});
});

// Entitlements (docs/design.md, "Entitlements"): the operator's overrides and the org's and team's own
// settings. Up gives each admin's personal fleet the hosted machines admins could always make, so
// nobody can do anything different; ENTITLEMENTS_DOWN takes the tables out again.
describe('migrating to entitlements and back', { timeout: 30_000 }, () => {
	const TABLES = ['operator_overrides', 'org_features', 'team_features'];
	const tableExists = async (db: Db, table: string) =>
		(await db.query("select 1 from information_schema.tables where table_schema = 'public' and table_name = $1", [table])).length > 0;
	const count = async (db: Db, table: string) => (await db.query<{ n: number }>(`select count(*)::int as n from ${table}`))[0]!.n;

	/** Fleets as they were before entitlements: an admin, someone else, and their personal fleets. */
	async function beforeEntitlements() {
		const db = await openPglite();
		await db.exec(ENTITLEMENTS_DOWN);
		const user = async (name: string, admin: boolean) => {
			const id = crypto.randomUUID();
			await db.query('insert into users (id, name, is_admin, webauthn_user_id, created_at) values ($1,$2,$3,$4,1)', [id, name, admin, crypto.randomUUID()]);
			return id;
		};
		const users = { admin: await user('Admin', true), someone: await user('Someone', false), other: await user('Other admin', true) };
		await new Store(db).backfillOrgs();
		return { db, users };
	}

	async function up(db: Db): Promise<Store> {
		await migrate(db);
		const store = new Store(db);
		await store.backfillOrgs();
		await store.backfillAdminMachines();
		return store;
	}

	it('up: lets exactly the admins make hosted machines on AWS, and everyone keep the quotas they had', async () => {
		const { db, users } = await beforeEntitlements();
		for (const t of TABLES) expect(await tableExists(db, t), t).toBe(false);
		const store = await up(db);
		expect(await count(db, 'operator_overrides')).toBe(4);
		const ent = new Entitlements(store, gatewayOffers({ provisioner: { kind: 'aws' }, docket: false }));
		for (const [who, admin] of [['admin', true], ['someone', false], ['other', true]] as const) {
			const r = await ent.personal(users[who]);
			expect(r.cloud_firstmate.on, who).toBe(admin);
			expect(r.cloud_second_mates.on, who).toBe(admin);
			expect(r.remotes.limits).toEqual({ devices: 10, relay_sessions: 10 });
			expect(r.cloud_second_mates.limits).toMatchObject({ hosted_machines: 5, mates: 30, mate_keys: 10 });
			expect(r.teams.limits).toMatchObject({ teams: 10, invites: 50 });
		}
		// Up again adds nothing.
		await up(db);
		expect(await count(db, 'operator_overrides')).toBe(4);
		await db.close();
	});

	it('down: drops the entitlement tables and keeps every other row; up again restores the overrides', async () => {
		const { db } = await beforeEntitlements();
		await up(db);
		const counts = Object.fromEntries(await Promise.all(['users', 'organizations', 'org_members'].map(async (t) => [t, await count(db, t)])));
		await db.exec(ENTITLEMENTS_DOWN);
		for (const t of TABLES) expect(await tableExists(db, t), t).toBe(false);
		for (const [t, n] of Object.entries(counts)) expect(await count(db, t), t).toBe(n);
		await expect(db.exec(ENTITLEMENTS_DOWN)).resolves.toBeUndefined();
		await up(db);
		expect(await count(db, 'operator_overrides')).toBe(4);
		await db.close();
	});
});

// Machines as grants (docs/design.md, "Machines as grants"): start-up grants every machine from
// before grants the fleets it served, once.
describe('migrating to machines as grants and back', { timeout: 30_000 }, () => {
	it('keeps every paired machine in the fleets it served, once: a removed grant and a machine paired into none stay so', async () => {
		const db = await openPglite();
		await migrate(db);
		const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
		await db.query("insert into users (id, name, is_admin, webauthn_user_id, created_at) values ($1, 'Old', false, 'a', 1), ($2, 'Mate', false, 'b', 1)", [id(1), id(2)]);
		await db.query("insert into organizations (id, slug, name, kind, personal_of, created_at) values ($1, 'old', 'Old', 'personal', $2, 1)", [id(10), id(1)]);
		await db.query("insert into organizations (id, slug, name, kind, created_at) values ($1, 'acme', 'Acme', 'company', 1), ($2, 'other', 'Other', 'company', 1)", [id(11), id(12)]);
		await db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1, $3, 'owner', 1), ($2, $3, 'member', 1), ($2, $4, 'owner', 1)", [id(11), id(12), id(1), id(2)]);
		// A gateway from before grants paired these: one live, one unpaired.
		await db.exec(GRANTS_DOWN);
		await db.query("insert into devices (id, user_id, public_key, fingerprint, name, paired_at, org_id) values ($1, $3, 'k1', 'f1', 'old-mbp', 1, $4), ($2, $3, 'k2', 'f2', 'gone', 1, $4)", [id(20), id(21), id(1), id(10)]);
		await db.query('update devices set revoked_at = 2 where id = $1', [id(21)]);
		await migrate(db);
		let now = 100;
		const grants = new FleetGrants(db, () => now);
		expect(await grants.backfill()).toBe(1);
		// Every organisation fleet its owner is in; never their personal one, which has all their machines anyway.
		expect((await grants.fleetsOf(id(20))).map((f) => f.slug)).toEqual(['acme', 'other']);
		expect(await grants.fleetsOf(id(21))).toEqual([]);
		// Removed stays removed, and a device decided into no fleet stays in none, whatever start-up runs.
		now = 200;
		await grants.remove(id(12), [id(20)], id(2));
		await db.query("insert into devices (id, user_id, public_key, fingerprint, name, paired_at, org_id) values ($1, $2, 'k3', 'f3', 'none', 3, $3)", [id(22), id(1), id(10)]);
		await grants.decide(id(22), id(1), [], 3);
		expect(await grants.backfill()).toBe(0);
		expect((await grants.fleetsOf(id(20))).map((f) => f.slug)).toEqual(['acme']);
		expect(await grants.fleetsOf(id(22))).toEqual([]);
		// Rolled back and forward again: start-up grants them as the first time.
		await db.exec(GRANTS_DOWN);
		await migrate(db);
		expect(await grants.backfill()).toBe(2);
		expect((await grants.fleetsOf(id(20))).map((f) => f.slug)).toEqual(['acme', 'other']);
		await db.close();
	});
});
