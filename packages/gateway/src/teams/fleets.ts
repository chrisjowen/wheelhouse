// Fleets first (docs/design.md, "Fleets"): what someone sees of the fleets they are in, making one,
// and its people. A fleet is a team: an organisation fleet is made with a team of the same name and
// address, its home team, which carries its knowledge (a Docket) and its invites, so everything a
// team already does keeps working. A company fleet from before, with several teams, keeps them all;
// its earliest is its home team. A personal fleet ("Just me") has no people and no team; nothing shows
// it until its owner chooses it, so a new account starts with no fleets at all.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import type { Organization, OrgRole, User } from '../store.js';
import type { Teams } from './service.js';
import { SLUG, type Role, type Team, type TeamInvite } from './teams.js';

/** A fleet someone is in, as the switcher and /start show it. */
export interface FleetOf {
	id: string;
	slug: string;
	name: string;
	kind: Organization['kind'];
	role: OrgRole;
}

/** Someone in a fleet. */
export interface Person {
	user_id: string;
	name: string;
	github_login: string | null;
	role: OrgRole;
	joined_at: number;
}

/** An invite to a fleet, on one of its teams, waiting for the person it names. */
export interface Waiting {
	invite: TeamInvite;
	fleet: { id: string; slug: string; name: string };
	inviter: string | null;
}

/** The roles People offers. Billing, which nothing gives yet, shows as it is but isn't offered. */
export const FLEET_ROLES = ['owner', 'admin', 'member'] as const satisfies readonly Role[];

/** Addresses a fleet can't take: pages of their own under /fleets. */
const RESERVED = new Set(['new', 'join']);

/**
 * An address typed for a new fleet, checked. A fleet's address is also its home team's, so it follows
 * the team's rule: lower-case letters, digits and dashes.
 */
export function checkFleetSlug(slug: string): string | undefined {
	if (!SLUG.test(slug)) return 'The address takes lower-case letters, digits and dashes, starting and ending with a letter or digit.';
	if (RESERVED.has(slug)) return 'That address is taken.';
	return undefined;
}

/** Who may change a fleet's people: its owners and admins. */
export const managesPeople = (role: OrgRole | undefined) => role === 'owner' || role === 'admin';

/** A fleet role as a team role: the same names, with billing (nothing gives it yet) reading as member. */
const asTeamRole = (role: OrgRole): Role => (role === 'billing' ? 'member' : role);

export class Fleets {
	constructor(
		private db: Db,
		private teams: Teams,
		private now: () => number = Date.now
	) {}

	private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
		return (await this.db.query<T>(sql, params))[0];
	}

	/**
	 * The fleets someone is in that are shown: every company fleet, and their personal one once they
	 * chose it. Their personal one first, then by name.
	 */
	visible(userId: string): Promise<FleetOf[]> {
		return this.db.query<FleetOf>(
			`select o.id, o.slug, o.name, o.kind, m.role from org_members m join organizations o on o.id = m.org_id
			 where m.user_id = $1 and (o.kind = 'company' or o.set_up_at is not null)
			 order by o.kind = 'personal' desc, lower(o.name), o.id`,
			[userId]
		);
	}

	/** A shown fleet by its address, with this person's role in it; undefined when they aren't in it (as if it weren't there). */
	async of(slug: string, userId: string): Promise<(Organization & { role: OrgRole }) | undefined> {
		return this.one<Organization & { role: OrgRole }>(
			`select o.*, m.role from organizations o join org_members m on m.org_id = o.id and m.user_id = $2
			 where o.slug = $1 and (o.kind = 'company' or o.set_up_at is not null)`,
			[slug, userId]
		);
	}

	/** Whether their personal fleet is still unchosen, so "Just me" can be picked. */
	async canChoosePersonal(userId: string): Promise<boolean> {
		return !!(await this.one('select 1 from organizations where personal_of = $1 and set_up_at is null', [userId]));
	}

	/** Chooses "Just me": their personal fleet, made for them at sign-up, now shows. Answers it. */
	async choosePersonal(userId: string): Promise<Organization | undefined> {
		await this.db.query('update organizations set set_up_at = $2 where personal_of = $1 and set_up_at is null', [userId, this.now()]);
		return this.one<Organization>('select * from organizations where personal_of = $1', [userId]);
	}

	/**
	 * A new organisation fleet with its maker as owner, and its home team of the same name and address
	 * with its Docket made (`canProvision` says whether its plan has knowledge). No email domain is
	 * taken: being at a domain makes nobody part of it. 'taken' when the address is a fleet's or a
	 * team's already, 'limit' when its maker has made `max` teams (null: no limit).
	 */
	async create(
		name: string,
		slug: string,
		user: Pick<User, 'id'>,
		max: number | null,
		canProvision: (team: Team) => boolean | Promise<boolean> = () => true
	): Promise<{ fleet: Organization; team: Team } | 'taken' | 'limit'> {
		if ((await this.one('select 1 from organizations where slug = $1', [slug])) || (await this.teams.store.bySlug(slug))) return 'taken';
		const id = crypto.randomUUID();
		const now = this.now();
		try {
			await this.db.query("insert into organizations (id, slug, name, kind, created_by, created_at, set_up_at) values ($1,$2,$3,'company',$4,$5,$5)", [id, slug, name, user.id, now]);
		} catch (err) {
			if ((err as { code?: string }).code === '23505') return 'taken';
			throw err;
		}
		// Written alongside, as every company fleet's is (src/teams/company.ts), so a rollback still reads it.
		await this.db.query('insert into companies (id, name, created_by, created_at) values ($1,$2,$3,$4)', [id, name, user.id, now]);
		await this.db.query("insert into org_members (org_id, user_id, role, joined_at) values ($1,$2,'owner',$3)", [id, user.id, now]);
		const team = await this.teams.store.create(name, slug, user.id, id, max);
		if (team === 'taken' || team === 'limit') {
			await this.db.query('delete from organizations where id = $1', [id]);
			await this.db.query('delete from companies where id = $1', [id]);
			return team;
		}
		if (await canProvision(team)) await this.teams.provision(team);
		else await this.teams.store.setDocket(team.id, { docket_state: 'off', docket_error: null });
		return { fleet: (await this.one<Organization>('select * from organizations where id = $1', [id]))!, team: (await this.teams.store.get(team.id))! };
	}

	/** Renames an organisation fleet, and its home team with it, which was made with its name; its address stays. */
	async rename(orgId: string, name: string): Promise<void> {
		const home = await this.homeTeam(orgId);
		await this.db.query("update organizations set name = $2 where id = $1 and kind = 'company'", [orgId, name]);
		await this.db.query('update companies set name = $2 where id = $1', [orgId, name]);
		if (home) await this.db.query('update teams set name = $2 where id = $1', [home.id, name]);
	}

	/** A fleet's teams, earliest first: the first is its home team. */
	teamsOf(orgId: string): Promise<Team[]> {
		return this.db.query<Team>('select * from teams where org_id = $1 order by created_at, id', [orgId]);
	}

	/**
	 * Deletes a company fleet for good: its teams first (with their members, invites and settings),
	 * then the fleet itself (with its people, invites, comms, activity and grants). A hosted machine or
	 * mate launched for it falls back to its owner's personal fleet (launched_for, on delete set null).
	 */
	async destroy(orgId: string): Promise<void> {
		await this.db.query('delete from teams where org_id = $1', [orgId]);
		await this.db.query("delete from organizations where id = $1 and kind = 'company'", [orgId]);
		await this.db.query('delete from companies where id = $1', [orgId]);
	}

	/** The team a fleet's invites and knowledge go with: its earliest. */
	async homeTeam(orgId: string): Promise<Team | undefined> {
		return (await this.teamsOf(orgId))[0];
	}

	/** Everyone in a fleet: owners, then admins, then the rest, each by name. */
	people(orgId: string): Promise<Person[]> {
		return this.db.query<Person>(
			`select m.user_id, u.name, u.github_login, m.role, m.joined_at from org_members m join users u on u.id = m.user_id
			 where m.org_id = $1 order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, lower(u.name), u.id`,
			[orgId]
		);
	}

	/** Invites waiting to any of a fleet's teams, newest first. */
	liveInvites(orgId: string): Promise<TeamInvite[]> {
		return this.db.query<TeamInvite>(
			`select i.* from team_invites i join teams t on t.id = i.team_id
			 where t.org_id = $1 and i.revoked_at is null and i.expires_at > $2 and (i.kind = 'link' or i.used_at is null)
			 order by i.created_at desc`,
			[orgId, this.now()]
		);
	}

	/** Revokes one of a fleet's invites; false when it isn't one of its teams' or was revoked already. */
	async revokeInvite(orgId: string, inviteId: string): Promise<boolean> {
		const r = await this.db.query(
			'update team_invites i set revoked_at = $3 from teams t where t.id = i.team_id and t.org_id = $1 and i.id = $2 and i.revoked_at is null returning i.id',
			[orgId, inviteId, this.now()]
		);
		return r.length > 0;
	}

	/**
	 * Invites waiting for this person, by name: to their GitHub login, or to one of their verified
	 * emails, on a company fleet's team, still usable, to a fleet they aren't in yet.
	 */
	async waitingFor(user: Pick<User, 'id' | 'github_login' | 'emails'>): Promise<Waiting[]> {
		const addresses = [
			...user.emails
				.split(',')
				.map((e) => e.trim().toLowerCase())
				.filter(Boolean),
			...(user.github_login ? [`@${user.github_login.toLowerCase()}`] : [])
		];
		if (!addresses.length) return [];
		const rows = await this.db.query<TeamInvite & { org_id: string; org_slug: string; org_name: string; inviter: string | null }>(
			`select i.*, o.id as org_id, o.slug as org_slug, o.name as org_name, u.name as inviter
			 from team_invites i join teams t on t.id = i.team_id join organizations o on o.id = t.org_id and o.kind = 'company'
			 left join users u on u.id = i.created_by
			 where i.kind = 'person' and lower(i.address) = any($1::text[]) and i.revoked_at is null and i.used_at is null and i.expires_at > $2
			   and not exists (select 1 from org_members m where m.org_id = o.id and m.user_id = $3)
			 order by i.created_at desc`,
			[addresses, this.now(), user.id]
		);
		return rows.map(({ org_id, org_slug, org_name, inviter, ...invite }) => ({ invite, fleet: { id: org_id, slug: org_slug, name: org_name }, inviter }));
	}

	/**
	 * Accepts an invite: uses it, puts them on its team, and in its fleet with the invite's role (a
	 * role they already hold there that is higher stays). False when it stopped being usable first.
	 */
	async accept(invite: TeamInvite, userId: string): Promise<boolean> {
		if (!(await this.teams.store.useInvite(invite.id, userId))) return false;
		await this.teams.store.addMember(invite.team_id, userId, invite.role, invite.created_by);
		await this.db.query(
			`update org_members m set role = $3 from teams t
			 where t.id = $1 and m.org_id = t.org_id and m.user_id = $2 and m.role in ('member', 'billing')
			   and $3 in ('admin', 'owner')`,
			[invite.team_id, userId, invite.role]
		);
		return true;
	}

	/** Turns down an invite meant for this person: it can't be used after. */
	async decline(invite: TeamInvite): Promise<void> {
		await this.db.query('update team_invites set revoked_at = $2 where id = $1 and revoked_at is null', [invite.id, this.now()]);
	}

	/** The name of a team, of the fleet's, where this person is the sole owner alongside other members: named, so they can hand it on first. */
	private soleOwnedTeamWithOthers(orgId: string, userId: string): Promise<{ name: string } | undefined> {
		return this.one<{ name: string }>(
			`select t.name from teams t join team_members m on m.team_id = t.id and m.user_id = $2 and m.role = 'owner'
			 where t.org_id = $1 and (select count(*) from team_members x where x.team_id = t.id and x.role = 'owner') <= 1
			   and (select count(*) from team_members x where x.team_id = t.id) > 1
			 order by t.created_at limit 1`,
			[orgId, userId]
		);
	}

	/**
	 * Changes someone's role in a fleet, and on each of its teams they are on. Refused, with nothing
	 * changed, while they are the fleet's last owner, or the last owner of one of its teams (named, so
	 * they can hand it on first), exactly as `remove` refuses.
	 */
	async setRole(orgId: string, userId: string, role: Role): Promise<'changed' | 'last-owner' | 'missing' | { teamOwner: string }> {
		const current = (await this.one<{ role: OrgRole }>('select role from org_members where org_id = $1 and user_id = $2', [orgId, userId]))?.role;
		if (!current) return 'missing';
		if (current === 'owner' && role !== 'owner' && (await this.one<{ n: number }>("select count(*)::int as n from org_members where org_id = $1 and role = 'owner'", [orgId]))!.n <= 1) {
			return 'last-owner';
		}
		if (role !== 'owner') {
			const sole = await this.soleOwnedTeamWithOthers(orgId, userId);
			if (sole) return { teamOwner: sole.name };
		}
		await this.db.query('update org_members set role = $3 where org_id = $1 and user_id = $2', [orgId, userId, role]);
		await this.db.query('update team_members m set role = $3 from teams t where t.id = m.team_id and t.org_id = $1 and m.user_id = $2', [orgId, userId, asTeamRole(role)]);
		return 'changed';
	}

	/**
	 * Takes someone out of a fleet and off every one of its teams; `by` is whoever took them out, where that
	 * was someone else. Refused while they are its last owner, or the last owner of one of its teams (named,
	 * so they can hand it on first): nothing is changed then.
	 */
	async remove(orgId: string, userId: string, by: string | null = null): Promise<'removed' | 'last-owner' | 'missing' | { teamOwner: string }> {
		const role = (await this.one<{ role: OrgRole }>('select role from org_members where org_id = $1 and user_id = $2', [orgId, userId]))?.role;
		if (!role) return 'missing';
		if (role === 'owner' && (await this.one<{ n: number }>("select count(*)::int as n from org_members where org_id = $1 and role = 'owner'", [orgId]))!.n <= 1) return 'last-owner';
		const sole = await this.soleOwnedTeamWithOthers(orgId, userId);
		if (sole) return { teamOwner: sole.name };
		await this.db.query('delete from team_members m using teams t where t.id = m.team_id and t.org_id = $1 and m.user_id = $2', [orgId, userId]);
		const left = await this.db.query('delete from org_members where org_id = $1 and user_id = $2 returning user_id', [orgId, userId]);
		if (left.length) await this.teams.store.fleetMember(orgId, userId, 'left', by);
		return 'removed';
	}

	/** What a fleet's getting-started list checks off. */
	async progress(org: Organization): Promise<{ machines: number; people: number; invites: number; knowledge: Team['docket_state'] | undefined; events: number }> {
		const n = async (sql: string) => (await this.one<{ n: number }>(sql, [org.id]))!.n;
		// A company fleet's machines are those connected to it (src/grants.ts); a personal one has all its owner's.
		const machines = await n(
			org.kind === 'company'
				? `select count(*)::int as n from fleet_devices g join devices d on d.id = g.device_id
				   where g.org_id = $1 and g.removed_at is null and d.revoked_at is null
				     and exists (select 1 from org_members m where m.org_id = g.org_id and m.user_id = d.user_id)`
				: 'select count(*)::int as n from devices d where d.revoked_at is null and d.org_id = $1'
		);
		const home = org.kind === 'company' ? await this.homeTeam(org.id) : undefined;
		return {
			machines,
			people: await n('select count(*)::int as n from org_members where org_id = $1'),
			invites: org.kind === 'company' ? (await this.liveInvites(org.id)).length : 0,
			knowledge: home?.docket_state,
			events: await n('select count(*)::int as n from event_sources where org_id = $1')
		};
	}
}
