// How long each fleet's comms are kept (docs/design.md, "Fleet comms"): its owners and admins choose,
// within the longest Admin allows, for every fleet or for one fleet besides. A fleet that chose nothing
// keeps RETENTION_DAYS. The sweep drops what is older (CommsStore.sweep); open topics keep everything.
import type { Db } from '../db.js';
import { RETENTION_DAYS } from './store.js';

/** Days, or null for forever. */
export type Retention = number | null;

/** What a fleet can choose, and Admin can allow, shortest first. */
export const RETENTION_CHOICES: readonly Retention[] = [30, 90, 365, null];
/** The longest Admin allows until it says otherwise. */
export const DEFAULT_LIMIT: Retention = 365;

/** A retention as a form sends it: a number of days from the choices, or `forever`. */
export function parseRetention(v: unknown): Retention | undefined {
	if (v === 'forever') return null;
	const days = Number(v);
	return RETENTION_CHOICES.includes(days) ? days : undefined;
}

export const retentionValue = (r: Retention) => (r === null ? 'forever' : String(r));
export const retentionWords = (r: Retention) => (r === null ? 'Forever' : `${r} days`);

/** Whether one retention keeps things longer than another. */
export const longer = (a: Retention, b: Retention) => b !== null && (a === null || a > b);

/** A fleet's choice, held to the longest allowed. */
export const capped = (chosen: Retention, limit: Retention): Retention => (longer(chosen, limit) ? limit : chosen);

/** One fleet's retention: what its owners chose, the longest Admin allows it, and so what is kept. */
export interface FleetRetention {
	chosen: Retention;
	limit: Retention;
	kept: Retention;
}

/** Admin's limits: for every fleet, and for the fleets it names besides. */
export interface RetentionLimits {
	everyone: Retention;
	fleets: { org_id: string; name: string; slug: string; limit: Retention }[];
}

export class CommsRetention {
	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	async limits(): Promise<RetentionLimits> {
		const all = await this.db.query<{ max_days: number | null }>('select max_days from fleet_comms_retention_all');
		const fleets = await this.db.query<{ org_id: string; name: string; slug: string; max_days: number | null }>(
			'select l.org_id, o.name, o.slug, l.max_days from fleet_comms_retention_limits l join organizations o on o.id = l.org_id order by lower(o.name), o.id'
		);
		return { everyone: all.length ? all[0]!.max_days : DEFAULT_LIMIT, fleets: fleets.map(({ max_days, ...f }) => ({ ...f, limit: max_days })) };
	}

	async of(orgId: string): Promise<FleetRetention> {
		const [chosen, own, all] = await Promise.all([
			this.db.query<{ days: number | null }>('select days from fleet_comms_retention where org_id = $1', [orgId]),
			this.db.query<{ max_days: number | null }>('select max_days from fleet_comms_retention_limits where org_id = $1', [orgId]),
			this.db.query<{ max_days: number | null }>('select max_days from fleet_comms_retention_all')
		]);
		const c = chosen.length ? chosen[0]!.days : RETENTION_DAYS;
		const limit = own.length ? own[0]!.max_days : all.length ? all[0]!.max_days : DEFAULT_LIMIT;
		return { chosen: c, limit, kept: capped(c, limit) };
	}

	/** How long the sweep keeps a fleet's comms, in days, or null for forever. */
	async kept(orgId: string): Promise<Retention> {
		return (await this.of(orgId)).kept;
	}

	/** A fleet's owners' choice; false when Admin allows it less. */
	async choose(orgId: string, days: Retention, by: string): Promise<boolean> {
		if (longer(days, (await this.of(orgId)).limit)) return false;
		await this.db.query(
			'insert into fleet_comms_retention (org_id, days, set_by, set_at) values ($1,$2,$3,$4) on conflict (org_id) do update set days = $2, set_by = $3, set_at = $4',
			[orgId, days, by, this.now()]
		);
		return true;
	}

	/** The longest Admin allows every fleet it names no limit for. */
	async limitEveryone(max: Retention, by: string): Promise<void> {
		await this.db.query(
			'insert into fleet_comms_retention_all (only_row, max_days, set_by, set_at) values (true,$1,$2,$3) on conflict (only_row) do update set max_days = $1, set_by = $2, set_at = $3',
			[max, by, this.now()]
		);
	}

	/** The longest Admin allows one fleet, instead of what it allows every fleet. */
	async limitFleet(orgId: string, max: Retention, by: string): Promise<void> {
		await this.db.query(
			'insert into fleet_comms_retention_limits (org_id, max_days, set_by, set_at) values ($1,$2,$3,$4) on conflict (org_id) do update set max_days = $2, set_by = $3, set_at = $4',
			[orgId, max, by, this.now()]
		);
	}

	/** False when Admin named no limit for it. */
	async unlimitFleet(orgId: string): Promise<boolean> {
		return (await this.db.query('delete from fleet_comms_retention_limits where org_id = $1 returning org_id', [orgId])).length > 0;
	}

	/** The organisation fleet an admin typed: its address. */
	async findFleet(typed: string): Promise<{ id: string; name: string } | undefined> {
		const slug = typed.trim().toLowerCase().replace(/^\/?fleets\//, '');
		if (!slug) return undefined;
		return (await this.db.query<{ id: string; name: string }>("select id, name from organizations where slug = $1 and kind = 'company'", [slug]))[0];
	}
}
