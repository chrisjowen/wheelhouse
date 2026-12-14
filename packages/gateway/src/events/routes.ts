// Each person's routes for a fleet's events (docs/events.md, "Who events reach"): for each of the
// fleet's sources, whether its events wake their Firstmate, wait for their morning brief, or skip them.
// A person sets their own, from Wheelhouse (protocol.md §6.14); the sources themselves, and their
// secrets, are set on Fleetyard. A source with no route of theirs reaches their Firstmate.
import type { Db } from '../db.js';

export type EventRoute = 'firstmate' | 'brief' | 'off';
export const EVENT_ROUTES: readonly EventRoute[] = ['firstmate', 'brief', 'off'];
export const isEventRoute = (v: unknown): v is EventRoute => typeof v === 'string' && (EVENT_ROUTES as readonly string[]).includes(v);
export const DEFAULT_ROUTE: EventRoute = 'firstmate';

/** A fleet's receipt, with its source's name, as the feed shows it. */
export interface FeedRow {
	id: string;
	at: number;
	source_id: string;
	source_name: string;
	kind: string;
	outcome: string;
}

export class EventRoutes {
	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	/** One person's routes in a fleet, by source id. */
	async of(orgId: string, userId: string): Promise<Map<string, EventRoute>> {
		const rows = await this.db.query<{ source_id: string; route: string }>('select source_id, route from event_routes where org_id = $1 and user_id = $2', [orgId, userId]);
		return new Map(rows.filter((r) => isEventRoute(r.route)).map((r) => [r.source_id, r.route as EventRoute]));
	}

	async set(orgId: string, userId: string, sourceId: string, route: EventRoute): Promise<void> {
		await this.db.query(
			`insert into event_routes (org_id, user_id, source_id, route, updated_at) values ($1,$2,$3,$4,$5)
			 on conflict (user_id, source_id) do update set route = $4, updated_at = $5`,
			[orgId, userId, sourceId, route, this.now()]
		);
	}

	/** The fleet's latest receipts, newest first, no older than `retentionDays` (null for no limit). Never a body. */
	async feed(orgId: string, retentionDays: number | null, limit = 50): Promise<FeedRow[]> {
		const since = retentionDays === null ? 0 : this.now() - retentionDays * 86_400_000;
		const rows = await this.db.query<FeedRow>(
			`select r.id::text as id, r.at, r.source_id, s.name as source_name, r.kind, r.outcome
			 from event_receipts r join event_sources s on s.id = r.source_id
			 where r.org_id = $1 and r.at >= $2 order by r.at desc, r.id desc limit $3`,
			[orgId, since, limit]
		);
		return rows.map((r) => ({ ...r, at: Number(r.at) }));
	}
}
