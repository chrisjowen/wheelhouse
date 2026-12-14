// A ship's knowledge access (docs/teams.md, "A ship's knowledge access"; protocol.md §6.13): which of
// its person's teams a paired ship may use as an MCP server through this gateway, with which scopes,
// and the short-lived tokens it does that with. A token is tied to one ship, one person and one team;
// only its SHA-256 is kept. What it may do is decided again on every call (KnowledgeAccess.check), so
// leaving the team, losing the entitlement, a block or a removed ship cuts it off at once, whatever
// the ship still holds.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import type { EntitlementSet } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import { DAY, MIN, hashToken, type Device, type Store, type User } from '../store.js';
import type { Teams } from './service.js';
import { canManage, type Role, type Team } from './teams.js';

/** What a token may do on its team's MCP endpoint. */
export const SCOPES = ['knowledge:read', 'knowledge:write', 'ontology:propose', 'ontology:publish'] as const;
export type Scope = (typeof SCOPES)[number];

/** How long a token lasts; the gateway sends a fresh one at half that (protocol.md §6.13). */
export const TOKEN_TTL_MS = 60 * MIN;
export const REFRESH_AFTER_MS = TOKEN_TTL_MS / 2;
/** A token starts with this, so a scanner (and facts.ts's looksSecret) knows one when it sees it. */
export const TOKEN_PREFIX = 'whk_';

/** What a team lets its crews do beyond reading, each its own switch (docs/teams.md, "What crews may do"). */
export interface CrewWrites {
	/** `knowledge.write`: file facts. */
	file: boolean;
	/** `knowledge.propose`: propose ontology changes. */
	propose: boolean;
	/** `knowledge.publish`: publish ontology changes, from an owner's or admin's ship. */
	publish: boolean;
}

/** The team's crew switches, from what it may use. */
export const crewWrites = (f: EntitlementSet): CrewWrites => ({ file: f['knowledge.write'].on, propose: f['knowledge.propose'].on, publish: f['knowledge.publish'].on });

/**
 * The scopes a role gets on a team: every member reads, and files facts and proposes ontology changes
 * where the team lets crews; publishing an ontology change is for owners and admins, who already look
 * after the team's Docket (docs/teams.md, "Roles"), where the team switched it on.
 */
export function scopesFor(role: Role, w: CrewWrites): Scope[] {
	const scopes: Scope[] = ['knowledge:read'];
	if (w.file) scopes.push('knowledge:write');
	if (w.propose) scopes.push('ontology:propose');
	if (w.publish && canManage(role)) scopes.push('ontology:publish');
	return scopes;
}

/** One team a ship may use now, and with which scopes. */
export interface Eligible {
	team: Team;
	role: Role;
	scopes: Scope[];
}

export interface IssuedToken {
	id: string;
	/** Shown once, to the ship's socket; never kept, logged or shown anywhere else. */
	token: string;
	issuedAt: number;
	expiresAt: number;
}

interface TokenRow {
	id: string;
	device_id: string;
	user_id: string;
	team_id: string;
	scopes: string;
	issued_at: number;
	expires_at: number;
	revoked_at: number | null;
}

/** A token that checked out: whose, for which team, and what it may do now. */
export interface Caller {
	tokenId: string;
	device: Device;
	user: User;
	team: Team;
	role: Role;
	scopes: Scope[];
	expiresAt: number;
}

/** Why a token was refused: `invalid` (unknown, expired or revoked), `withdrawn` (access went), `wrong_team`. */
export type Refusal = 'invalid' | 'withdrawn' | 'wrong_team';

/** A ship's live access to one team, as its team page shows it. */
export interface ShipAccess {
	device_id: string;
	ship: string;
	user_id: string;
	person: string;
	github_login: string | null;
	scopes: Scope[];
	issued_at: number;
	expires_at: number;
}

const scopeList = (s: string): Scope[] => s.split(' ').filter((x): x is Scope => (SCOPES as readonly string[]).includes(x));

export class KnowledgeAccess {
	private listeners: ((deviceId: string) => void)[] = [];

	constructor(
		private db: Db,
		private store: Store,
		private teams: Teams,
		private entitlements: Entitlements,
		private now: () => number = Date.now
	) {
		store.grants.onChange((deviceId, orgId) => void this.grantChanged(deviceId, orgId).catch((err) => console.error('knowledge: fleet grant:', (err as Error).message)));
	}

	/**
	 * A ship was connected to a fleet or removed from it (src/grants.ts): a removed ship's tokens on the
	 * fleet's teams are revoked at once, and either way it is told what it may use now.
	 */
	private async grantChanged(deviceId: string, orgId: string): Promise<void> {
		if (!(await this.store.grants.fleetIds(deviceId)).has(orgId)) {
			await this.db.query(
				`update knowledge_tokens set revoked_at = $1, revoked_why = 'removed_from_fleet'
				 where device_id = $2 and revoked_at is null and expires_at > $1 and team_id in (select id from teams where org_id = $3)`,
				[this.now(), deviceId, orgId]
			);
		}
		for (const l of this.listeners) l(deviceId);
	}

	/** Called with a ship whose access an owner or admin just changed, so it can be told at once. */
	onChange(listener: (deviceId: string) => void): void {
		this.listeners.push(listener);
	}

	/** Which of these tokens are still live: not revoked, not expired. */
	async live(ids: string[]): Promise<Set<string>> {
		if (!ids.length) return new Set();
		const rows = await this.db.query<{ id: string }>('select id from knowledge_tokens where id = any($1::uuid[]) and revoked_at is null and expires_at > $2', [ids, this.now()]);
		return new Set(rows.map((r) => r.id));
	}

	/** Whether this gateway can give knowledge access at all: only with Docket connected. */
	get on(): boolean {
		return !!this.teams.docket;
	}

	/**
	 * The teams this ship may use now: its person's teams (never a company Viewer's) in the fleets the
	 * ship is connected to (src/grants.ts), where the team's Docket is ready, it has `knowledge`, and
	 * none of its owners or admins blocked this ship.
	 */
	async eligible(device: Device): Promise<Eligible[]> {
		if (!this.on || device.revoked_at) return [];
		const user = await this.store.getUser(device.user_id);
		if (!user || user.disabled_at) return [];
		const blocked = new Set((await this.db.query<{ team_id: string }>('select team_id from knowledge_blocks where device_id = $1', [device.id])).map((r) => r.team_id));
		const fleets = await this.store.grants.fleetIds(device.id);
		const out: Eligible[] = [];
		for (const t of await this.teams.store.teamsOf(user.id)) {
			if (t.docket_state !== 'ready' || !t.docket_db || blocked.has(t.id) || !t.org_id || !fleets.has(t.org_id)) continue;
			const features = await this.entitlements.team(t, user.id);
			if (!features.knowledge.on) continue;
			const { role, members: _members, ...team } = t;
			out.push({ team: team as Team, role, scopes: scopesFor(role, crewWrites(features)) });
		}
		return out;
	}

	/** A new token for one ship on one team. */
	async issue(device: Device, e: Eligible): Promise<IssuedToken> {
		const token = `${TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`;
		const id = crypto.randomUUID();
		const issuedAt = this.now();
		const expiresAt = issuedAt + TOKEN_TTL_MS;
		await this.db.query('insert into knowledge_tokens (id, token_hash, device_id, user_id, team_id, scopes, issued_at, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8)', [
			id,
			hashToken(token),
			device.id,
			device.user_id,
			e.team.id,
			e.scopes.join(' '),
			issuedAt,
			expiresAt
		]);
		return { id, token, issuedAt, expiresAt };
	}

	/**
	 * The caller behind a bearer token on `slug`'s endpoint, with what it may do now: the token's
	 * scopes narrowed to what the person's role and the team's entitlements allow today. A token whose
	 * access went is revoked as it is refused, so the next call is plainly `invalid`.
	 */
	async check(token: string, slug: string): Promise<Caller | Refusal> {
		if (!token.startsWith(TOKEN_PREFIX) || token.length > 100) return 'invalid';
		const rows = await this.db.query<TokenRow>('select id, device_id, user_id, team_id, scopes, issued_at, expires_at, revoked_at from knowledge_tokens where token_hash = $1', [hashToken(token)]);
		const row = rows[0];
		if (!row || row.revoked_at || row.expires_at <= this.now()) return 'invalid';
		const team = await this.teams.store.get(row.team_id);
		if (!team) return 'invalid';
		if (team.slug !== slug) return 'wrong_team';
		const device = await this.store.getDevice(row.device_id);
		const user = await this.store.getUser(row.user_id);
		if (!device || device.revoked_at || device.user_id !== row.user_id || !user || user.disabled_at) {
			await this.revoke({ ids: [row.id] }, 'ship_removed');
			return 'invalid';
		}
		const now = (await this.eligible(device)).find((e) => e.team.id === team.id);
		if (!now) {
			await this.revoke({ ids: [row.id] }, 'withdrawn');
			return 'withdrawn';
		}
		const held = new Set(scopeList(row.scopes));
		return { tokenId: row.id, device, user, team: now.team, role: now.role, scopes: now.scopes.filter((s) => held.has(s)), expiresAt: row.expires_at };
	}

	/**
	 * Revokes live tokens: by id, or a ship's (optionally only on one team), or every ship's on one
	 * team; `keep` spares the ones just sent. Answers how many it revoked.
	 */
	async revoke(which: { ids?: string[]; deviceId?: string; teamId?: string; keep?: string[] }, why: string): Promise<number> {
		const where: string[] = ['revoked_at is null', 'expires_at > $1'];
		const params: unknown[] = [this.now(), why];
		const add = (sql: string, v: unknown) => {
			params.push(v);
			where.push(sql.replace('?', `$${params.length}`));
		};
		if (which.ids) add('id = any(?::uuid[])', which.ids);
		if (which.deviceId) add('device_id = ?', which.deviceId);
		if (which.teamId) add('team_id = ?', which.teamId);
		if (which.keep?.length) add('not (id = any(?::uuid[]))', which.keep);
		if (!which.ids && !which.deviceId && !which.teamId) return 0;
		const r = await this.db.query(`update knowledge_tokens set revoked_at = $1, revoked_why = $2 where ${where.join(' and ')} returning id`, params);
		return r.length;
	}

	/** Forgets tokens a day past their expiry: nothing can use them, and nothing reads them. */
	async prune(): Promise<void> {
		await this.db.query('delete from knowledge_tokens where expires_at < $1', [this.now() - DAY]);
	}

	/** Every ship with a live token on the team, for its team page: the newest per ship. */
	async ships(teamId: string): Promise<ShipAccess[]> {
		const rows = await this.db.query<ShipAccess & { scopes: string }>(
			`select k.device_id, d.name as ship, k.user_id, u.name as person, u.github_login, k.scopes, k.issued_at, k.expires_at
			 from knowledge_tokens k join devices d on d.id = k.device_id join users u on u.id = k.user_id
			 where k.team_id = $1 and k.revoked_at is null and k.expires_at > $2 and d.revoked_at is null
			 order by k.device_id, k.issued_at desc`,
			[teamId, this.now()]
		);
		// The newest per ship: each ship's rows come newest first.
		const newest = rows.filter((r, i) => i === 0 || rows[i - 1]!.device_id !== r.device_id);
		return newest.map((r) => ({ ...r, scopes: scopeList(r.scopes as unknown as string) })).sort((a, b) => a.person.localeCompare(b.person) || a.ship.localeCompare(b.ship));
	}

	/** The ships a team's owners or admins took knowledge access from. */
	blocked(teamId: string) {
		return this.db.query<{ device_id: string; ship: string; person: string; github_login: string | null; at: number }>(
			`select b.device_id, d.name as ship, u.name as person, u.github_login, b.at from knowledge_blocks b join devices d on d.id = b.device_id join users u on u.id = d.user_id
			 where b.team_id = $1 order by b.at desc`,
			[teamId]
		);
	}

	/**
	 * Takes a ship's access to one team away until it is given back: its tokens there are revoked at
	 * once and it is given no more. Only a ship of one of the team's members can be blocked.
	 */
	async block(team: Team, deviceId: string, by: string): Promise<boolean> {
		const device = await this.store.getDevice(deviceId);
		if (!device || !(await this.teams.store.roleOf(team.id, device.user_id))) return false;
		await this.db.query('insert into knowledge_blocks (team_id, device_id, by_id, at) values ($1,$2,$3,$4) on conflict do nothing', [team.id, deviceId, by, this.now()]);
		await this.revoke({ deviceId, teamId: team.id }, 'blocked');
		for (const l of this.listeners) l(deviceId);
		return true;
	}

	async unblock(team: Team, deviceId: string): Promise<boolean> {
		const done = (await this.db.query('delete from knowledge_blocks where team_id = $1 and device_id = $2 returning device_id', [team.id, deviceId])).length > 0;
		if (done) for (const l of this.listeners) l(deviceId);
		return done;
	}

	// ---- ontology proposals ----

	async propose(team: Team, yaml: string, message: string, by: { userId: string; deviceId: string }): Promise<{ id: string; created_at: number }> {
		const id = crypto.randomUUID();
		const at = this.now();
		await this.db.query('insert into team_ontology_proposals (id, team_id, yaml, message, proposed_by, device_id, created_at) values ($1,$2,$3,$4,$5,$6,$7)', [id, team.id, yaml, message, by.userId, by.deviceId, at]);
		return { id, created_at: at };
	}

	/** The team's proposals waiting to be published, newest first. */
	proposals(teamId: string, limit = 20) {
		return this.db.query<{ id: string; message: string; proposed_by: string | null; by_login: string | null; created_at: number; bytes: number }>(
			`select p.id, p.message, p.proposed_by, u.github_login as by_login, p.created_at, octet_length(p.yaml) as bytes from team_ontology_proposals p left join users u on u.id = p.proposed_by
			 where p.team_id = $1 and p.published_at is null order by p.created_at desc limit $2`,
			[teamId, limit]
		);
	}

	/** One of the team's proposals, scoped to it: an id from another team finds nothing. */
	async proposal(teamId: string, id: string): Promise<{ id: string; yaml: string; message: string; published_at: number | null } | undefined> {
		if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
		return (await this.db.query<{ id: string; yaml: string; message: string; published_at: number | null }>('select id, yaml, message, published_at from team_ontology_proposals where id = $1 and team_id = $2', [id, teamId]))[0];
	}

	async published(teamId: string, id: string, by: string): Promise<void> {
		await this.db.query('update team_ontology_proposals set published_at = $3, published_by = $4 where id = $1 and team_id = $2', [id, teamId, this.now(), by]);
	}
}
