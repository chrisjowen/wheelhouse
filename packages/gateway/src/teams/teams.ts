// Teams, their members and their invites (docs/teams.md). Every read of a team's portal starts from a
// membership row here: someone who isn't on a team can't tell it exists.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { HOUR, hashToken, newToken } from '../store.js';

export const ROLES = ['owner', 'admin', 'member'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);

/**
 * What a request to a team's dev portal may be let through as: a true membership role, or a
 * company-wide Viewer (docs/teams.md, "Companies and the Viewer role") who reads the portal only,
 * never its members, invites, settings or roles.
 */
export type Access = Role | 'viewer';

/** How long an invite lasts. */
export const TEAM_INVITE_TTL = 7 * 24 * HOUR;
export const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export type DocketState = 'pending' | 'ready' | 'failed' | 'off';

export interface Team {
	id: string;
	slug: string;
	name: string;
	created_by: string | null;
	created_at: number;
	/**
	 * The company (docs/teams.md, "Companies and the Viewer role") this team belongs to: a fleet of kind
	 * 'company' (docs/design.md, "Fleets"), with the same id as teams.company_id. Start-up fills it in,
	 * before serving, for a team a gateway from before company fleets made.
	 */
	org_id: string;
	docket_state: DocketState;
	/** The team's database (workspace) slug in Docket Cloud. */
	docket_db: string | null;
	docket_error: string | null;
	/** The read-only key, sealed (teams/service.ts). */
	docket_key: string | null;
	docket_key_id: string | null;
	docket_key_expires_at: number | null;
	/** The write-only key crews' facts are filed with, sealed the same way (teams/service.ts). */
	docket_write_key: string | null;
	docket_write_key_id: string | null;
	docket_write_key_expires_at: number | null;
	/**
	 * The seed ontology version the database was last given (ontology.ts, ONTOLOGY_VERSION), or
	 * `custom:<hash>` once the team published one of its own (docket_ontology_yaml).
	 */
	docket_ontology: string | null;
	/** The ontology the team published over its MCP endpoint, in place of the seed; null for the seed. */
	docket_ontology_yaml: string | null;
	docket_at: number | null;
}

export interface Member {
	user_id: string;
	name: string;
	github_login: string | null;
	role: Role;
	joined_at: number;
}

export interface TeamInvite {
	id: string;
	team_id: string;
	role: Role;
	/** 'link': anyone signed in, until it expires. 'person': one named person, once. */
	kind: 'link' | 'person';
	/** For 'person': an email address, or a GitHub login written @login. */
	address: string;
	created_by: string | null;
	created_at: number;
	expires_at: number;
	uses: number;
	used_at: number | null;
	used_by: string | null;
	revoked_at: number | null;
}

// ---- who may do what ----

/** Invites, revoking invites and removing members. */
export const canManage = (role: Role | undefined) => role === 'owner' || role === 'admin';

/** Owners invite anyone; admins invite members. Nobody is invited straight in as an owner. */
export const canInviteAs = (actor: Role | undefined, role: Role) => role !== 'owner' && (actor === 'owner' || (actor === 'admin' && role === 'member'));

/** Owners remove anyone (but the last owner); admins remove members only. */
export const canRemove = (actor: Role | undefined, target: Role) => actor === 'owner' || (actor === 'admin' && target === 'member');

/** Only owners change roles. */
export const canSetRole = (actor: Role | undefined) => actor === 'owner';

/** A GitHub login an invite names, from its address (`@login`), or undefined for an email address. */
export function inviteLogin(address: string): string | undefined {
	const m = /^@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))$/.exec(address);
	return m ? m[1]!.toLowerCase() : undefined;
}

/** An invite's address, checked: an email address, or a GitHub login as @login (or a bare login). */
export function checkAddress(raw: string): string | { error: string } {
	const v = raw.trim();
	if (!v) return { error: 'Say who the invite is for: an email address or a GitHub login.' };
	if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) && v.length <= 200) return v.toLowerCase();
	const login = inviteLogin(v.startsWith('@') ? v : `@${v}`);
	if (login) return `@${login}`;
	return { error: 'That is neither an email address nor a GitHub login.' };
}

export class TeamStore {
	/**
	 * Told when someone joins or leaves an organisation fleet (`by`, whoever took them out, where that was
	 * someone else), so the fleet's comms can say so (src/comms/comms.ts, `member`). Fleets.remove tells it
	 * too, through `fleetMember`.
	 */
	onFleetMember?: (orgId: string, userId: string, change: 'joined' | 'left', by: string | null) => Promise<void> | void;

	constructor(
		private db: Db,
		readonly now: () => number = Date.now
	) {}

	/** Tells `onFleetMember`; what it does with it never fails the join or leave. */
	async fleetMember(orgId: string, userId: string, change: 'joined' | 'left', by: string | null = null): Promise<void> {
		try {
			await this.onFleetMember?.(orgId, userId, change, by);
		} catch (err) {
			console.error(`teams: telling of a fleet member ${change}:`, (err as Error).message);
		}
	}

	private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
		return (await this.db.query<T>(sql, params))[0];
	}

	// ---- teams ----

	/**
	 * A new team with its maker as owner, in the given company; 'limit' when they have made `max`, as
	 * many as one person can (null: no limit), 'taken' when the slug is taken. The quota is claimed and
	 * the team inserted in separate statements, but the claim is a single atomic update on the maker's
	 * own row (its `teams_made < $2` check and the increment happen under one row lock), so two
	 * concurrent requests from the same person can't both claim the last slot; a claim that turns out
	 * to be for a taken slug is given back.
	 */
	async create(name: string, slug: string, userId: string, orgId: string, max: number | null): Promise<Team | 'limit' | 'taken'> {
		const claimed = await this.db.query('update users set teams_made = teams_made + 1 where id = $1 and ($2::int is null or teams_made < $2) returning id', [userId, max]);
		if (!claimed.length) return 'limit';
		const id = crypto.randomUUID();
		const now = this.now();
		const made = await this.db.query<Team>(
			`insert into teams (id, slug, name, created_by, created_at, company_id, org_id) values ($1,$2,$3,$4,$5,$6,$6)
			 on conflict (slug) do nothing returning *`,
			[id, slug, name, userId, now, orgId]
		);
		if (!made[0]) {
			await this.db.query('update users set teams_made = teams_made - 1 where id = $1', [userId]);
			return 'taken';
		}
		await this.db.query('insert into team_members (team_id, user_id, role, joined_at) values ($1,$2,$3,$4)', [id, userId, 'owner', now]);
		await this.joinOrg(id, userId);
		return made[0];
	}

	get(id: string) {
		return this.one<Team>('select * from teams where id = $1', [id]);
	}

	bySlug(slug: string) {
		return this.one<Team>('select * from teams where slug = $1', [slug]);
	}

	/** Teams left over from before company_id existed, with their maker's verified emails to resolve one from (Teams.backfillCompanies). */
	needingCompany() {
		return this.db.query<{ id: string; name: string; created_by: string | null; emails: string | null }>(
			'select t.id, t.name, t.created_by, u.emails from teams t left join users u on u.id = t.created_by where t.company_id is null and t.org_id is null'
		);
	}

	setCompany(teamId: string, orgId: string) {
		return this.db.query('update teams set company_id = $2, org_id = $2 where id = $1', [teamId, orgId]);
	}

	/** How many teams one person has made, from the same counter `create` claims atomically. */
	async countMadeBy(userId: string): Promise<number> {
		const r = await this.one<{ n: number }>('select teams_made as n from users where id = $1', [userId]);
		return r?.n ?? 0;
	}

	async setDocket(
		id: string,
		fields: Partial<
			Pick<
				Team,
				'docket_state' | 'docket_db' | 'docket_error' | 'docket_key' | 'docket_key_id' | 'docket_key_expires_at' | 'docket_write_key' | 'docket_write_key_id' | 'docket_write_key_expires_at' | 'docket_ontology' | 'docket_ontology_yaml'
			>
		>
	) {
		const keys = Object.keys(fields) as (keyof typeof fields)[];
		if (!keys.length) return;
		const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
		await this.db.query(`update teams set ${sets}, docket_at = $${keys.length + 2} where id = $1`, [id, ...keys.map((k) => fields[k]), this.now()]);
	}

	// ---- members ----

	/** The role a user has on a team, or undefined when they aren't on it. */
	async roleOf(teamId: string, userId: string): Promise<Role | undefined> {
		const r = await this.one<{ role: Role }>('select role from team_members where team_id = $1 and user_id = $2', [teamId, userId]);
		return r?.role;
	}

	/** The teams a user is on, with their role. */
	teamsOf(userId: string) {
		return this.db.query<Team & { role: Role; members: number }>(
			`select t.*, m.role, (select count(*)::int from team_members x where x.team_id = t.id) as members
			 from teams t join team_members m on m.team_id = t.id where m.user_id = $1 order by t.name`,
			[userId]
		);
	}

	/** Teams someone reads as a company Viewer: every team of a company at one of these verified domains that they are not on. */
	viewable(domains: string[], userId: string) {
		if (!domains.length) return Promise.resolve([] as Team[]);
		return this.db.query<Team>(
			`select t.* from teams t where t.org_id in (select org_id from org_domains where domain = any($1::text[]))
			 and not exists (select 1 from team_members m where m.team_id = t.id and m.user_id = $2) order by t.name`,
			[domains, userId]
		);
	}

	members(teamId: string) {
		return this.db.query<Member>(
			`select m.user_id, u.name, u.github_login, m.role, m.joined_at from team_members m join users u on u.id = m.user_id
			 where m.team_id = $1 order by case m.role when 'owner' then 0 when 'admin' then 1 else 2 end, u.name`,
			[teamId]
		);
	}

	/** Adds someone; false when they were already on the team. */
	async addMember(teamId: string, userId: string, role: Role, invitedBy: string | null): Promise<boolean> {
		const r = await this.db.query(
			'insert into team_members (team_id, user_id, role, joined_at, invited_by) values ($1,$2,$3,$4,$5) on conflict do nothing returning user_id',
			[teamId, userId, role, this.now(), invitedBy]
		);
		if (r.length) await this.joinOrg(teamId, userId);
		return r.length > 0;
	}

	// Everyone on one of a company's teams is a Member of its fleet (docs/design.md, "Fleets"), or
	// holds whatever role in it they already had. Being in the fleet changes nothing anyone can do yet.

	/** Puts a team's new member in its company's fleet, as a Member unless they are in it already. */
	private async joinOrg(teamId: string, userId: string): Promise<void> {
		const joined = await this.db.query<{ org_id: string }>(
			`insert into org_members (org_id, user_id, role, joined_at) select org_id, $2, 'member', $3 from teams where id = $1 and org_id is not null
			 on conflict do nothing returning org_id`,
			[teamId, userId, this.now()]
		);
		for (const { org_id } of joined) await this.fleetMember(org_id, userId, 'joined');
	}

	/** Takes a plain Member out of a team's company's fleet once they are on none of its teams. */
	private async leaveOrg(teamId: string, userId: string, by: string | null): Promise<void> {
		const left = await this.db.query<{ org_id: string }>(
			`delete from org_members
			 where org_id = (select t.org_id from teams t where t.id = $1) and user_id = $2 and role = 'member'
			   and not exists (select 1 from team_members m join teams x on x.id = m.team_id where x.org_id = org_members.org_id and m.user_id = $2)
			 returning org_id`,
			[teamId, userId]
		);
		for (const { org_id } of left) await this.fleetMember(org_id, userId, 'left', by);
	}

	/**
	 * Takes someone off a team. A team always keeps an owner: the last one can't be removed (or leave)
	 * until they make someone else owner. The check and the delete are one statement, so two owners
	 * removing each other at once can't leave the team without one. `by` is whoever took them off, where
	 * that was someone else.
	 */
	async removeMember(teamId: string, userId: string, by: string | null = null): Promise<'removed' | 'last-owner' | 'missing'> {
		const r = await this.db.query(
			`delete from team_members where team_id = $1 and user_id = $2
			   and (role <> 'owner' or (select count(*) from team_members where team_id = $1 and role = 'owner') > 1)
			 returning user_id`,
			[teamId, userId]
		);
		if (r.length) {
			await this.leaveOrg(teamId, userId, by);
			return 'removed';
		}
		return (await this.roleOf(teamId, userId)) ? 'last-owner' : 'missing';
	}

	/** Changes someone's role, never leaving the team without an owner. */
	async setRole(teamId: string, userId: string, role: Role): Promise<'changed' | 'last-owner' | 'missing'> {
		const r = await this.db.query(
			`update team_members set role = $3 where team_id = $1 and user_id = $2
			   and ($3 = 'owner' or role <> 'owner' or (select count(*) from team_members where team_id = $1 and role = 'owner') > 1)
			 returning user_id`,
			[teamId, userId, role]
		);
		if (r.length) return 'changed';
		return (await this.roleOf(teamId, userId)) ? 'last-owner' : 'missing';
	}

	// ---- invites ----

	async createInvite(
		teamId: string,
		opts: { role: Role; kind: TeamInvite['kind']; address?: string; createdBy: string; ttl?: number }
	): Promise<{ invite: TeamInvite; token: string }> {
		const token = newToken();
		const now = this.now();
		const invite: TeamInvite = {
			id: crypto.randomUUID(),
			team_id: teamId,
			role: opts.role,
			kind: opts.kind,
			address: opts.kind === 'person' ? (opts.address ?? '') : '',
			created_by: opts.createdBy,
			created_at: now,
			expires_at: now + (opts.ttl ?? TEAM_INVITE_TTL),
			uses: 0,
			used_at: null,
			used_by: null,
			revoked_at: null
		};
		await this.db.query(
			`insert into team_invites (id, team_id, token_hash, role, kind, address, created_by, created_at, expires_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
			[invite.id, teamId, hashToken(token), invite.role, invite.kind, invite.address, invite.created_by, now, invite.expires_at]
		);
		return { invite, token };
	}

	/** An invite that can still be used, by its token. */
	usableInvite(token: string) {
		return this.one<TeamInvite>(
			`select * from team_invites where token_hash = $1 and revoked_at is null and expires_at > $2 and (kind = 'link' or used_at is null)`,
			[hashToken(token), this.now()]
		);
	}

	/** Counts an invite used; false when it stopped being usable first (revoked, expired, or used once already). */
	async useInvite(id: string, userId: string): Promise<boolean> {
		const r = await this.db.query(
			`update team_invites set uses = uses + 1, used_at = coalesce(used_at, $3), used_by = coalesce(used_by, $2)
			 where id = $1 and revoked_at is null and expires_at > $3 and (kind = 'link' or used_at is null) returning id`,
			[id, userId, this.now()]
		);
		return r.length > 0;
	}

	/** Invites still waiting, newest first. */
	liveInvites(teamId: string) {
		return this.db.query<TeamInvite>(
			`select * from team_invites where team_id = $1 and revoked_at is null and expires_at > $2 and (kind = 'link' or used_at is null)
			 order by created_at desc`,
			[teamId, this.now()]
		);
	}

	async countLiveInvites(teamId: string): Promise<number> {
		return (await this.liveInvites(teamId)).length;
	}

	getInvite(teamId: string, id: string) {
		return this.one<TeamInvite>('select * from team_invites where team_id = $1 and id = $2', [teamId, id]);
	}

	/** Revokes one of a team's invites; false when it isn't that team's or was already revoked. */
	async revokeInvite(teamId: string, id: string): Promise<boolean> {
		const r = await this.db.query('update team_invites set revoked_at = $3 where team_id = $1 and id = $2 and revoked_at is null returning id', [
			teamId,
			id,
			this.now()
		]);
		return r.length > 0;
	}
}
