// Fleet comms' store (docs/design.md, "Fleet comms"): one append-only log per fleet, the topics it is
// in, how far each person has read each, and the retention sweep. Every append for a fleet goes through
// one queue, and on Postgres holds the fleet's lock until it commits, so its cursors commit in the order
// they were given, whichever gateway replica appends, and a reader that keeps "the last cursor I saw"
// never skips one. An event and the topic it changes are written in one statement.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { KeyedQueue } from '../events/capture.js';
import { SHIP_EVENT_KINDS } from './ship-events.js';

/**
 * A conversation: the fleet's one open-talk room, a PR review, or a question (task requests later); and
 * `ships`, the fleet's one log of what its members' ships did (docs/events.md, "Ships sending events").
 */
export const TOPIC_KINDS = ['crew_room', 'review', 'question', 'ships'] as const;
export type TopicKind = (typeof TOPIC_KINDS)[number];
/** Where a topic is: open, or done with (a PR merged or closed, a question answered). */
export const TOPIC_STATES = ['open', 'merged', 'closed', 'answered'] as const;
export type TopicState = (typeof TOPIC_STATES)[number];

/**
 * What happens in a topic. `post` is a message (on a question, `answer` marks one); `review.*` a PR asked
 * to be reviewed, a member sending their first mate to it, and that first mate's verdict;
 * `knowledge.saved` an answer filed to the fleet's Docket; `member.*` someone joining or leaving (in the
 * crew room); `post.hidden` an owner or admin hiding a post; `ship.*` what a member's ship did (in the
 * ships topic).
 */
export const EVENT_KINDS = ['topic.opened', 'topic.state', 'post', 'review.requested', 'review.asked', 'review.verdict', 'knowledge.saved', 'member.joined', 'member.left', 'post.hidden', ...SHIP_EVENT_KINDS] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

/** An event's body, at most, as JSON. */
export const MAX_EVENT_BYTES = 16 * 1024;
/** How long crew-room messages, ships' events, and everything in a topic that is done with, are kept, unless a fleet chose otherwise (retention.ts). */
export const RETENTION_DAYS = 90;

export interface Topic {
	id: string;
	org_id: string;
	kind: TopicKind;
	title: string;
	state: TopicState;
	review_id: string | null;
	created_by: string | null;
	created_at: number;
	last_cursor: number;
	last_at: number;
}

export interface CommsEvent {
	cursor: number;
	org_id: string;
	topic_id: string;
	kind: EventKind;
	actor_user: string | null;
	/** Posted by the actor's first mate, for them. */
	actor_mate: boolean;
	body: Record<string, unknown>;
	at: number;
	client_id: string | null;
	/** When an owner or admin hid it (a post); readers are given it without its text. */
	hidden_at: number | null;
	/** The actor's name and GitHub login, as they are now. */
	actor_name: string | null;
	actor_login: string | null;
}

/** What one append writes. */
export interface Append {
	topicId: string;
	kind: EventKind;
	/** Who it is from; null for the fleet itself. */
	actor: string | null;
	mate?: boolean;
	body?: Record<string, unknown>;
	/** The sender's own id for it: a second append with the same actor and id answers the first. */
	clientId?: string;
	/** The topic's new state, for `topic.state`. */
	state?: TopicState;
	/** When it happened; now unless given (the demo's history). */
	at?: number;
}

export class TooLarge extends Error {}

const EVENT_COLUMNS = 'c.cursor, c.org_id, c.topic_id, c.kind, c.actor_user, c.actor_mate, c.body, c.at, c.client_id, c.hidden_at, u.name as actor_name, u.github_login as actor_login';

/** One turn in a fleet's queue: what it reads and writes through, and the events it tells of once it has committed. */
interface Run {
	db: Db;
	told: CommsEvent[];
}

export class CommsStore {
	private queue = new KeyedQueue();
	/**
	 * Told of each event once it has committed, inside its fleet's queue, so it hears a fleet's events in
	 * cursor order (the live bus, src/comms/bus.ts). Never of a retry answered from the first.
	 */
	onEvent?: (e: CommsEvent) => void;
	/** Told when someone has read further into a topic, so their other windows can clear its dot. */
	onRead?: (orgId: string, userId: string, topicId: string, cursor: number) => void;

	constructor(
		readonly db: Db,
		readonly now: () => number = Date.now
	) {}

	private async one<T>(sql: string, params: unknown[], db: Db = this.db): Promise<T | undefined> {
		return (await db.query<T>(sql, params))[0];
	}

	/**
	 * Runs `fn` as the fleet's next turn: after its earlier appends, and on Postgres inside a transaction
	 * holding the fleet's lock, so another replica's append to it waits for this one to commit. What it
	 * appends is told of once it has committed.
	 */
	private run<T>(orgId: string, fn: (r: Run) => Promise<T>): Promise<T> {
		return this.queue.run(orgId, async () => {
			const told: CommsEvent[] = [];
			const out = this.db.locked ? await this.db.locked(`fleet_comms:${orgId}`, (db) => fn({ db, told })) : await fn({ db: this.db, told });
			for (const e of told) this.told(e);
			return out;
		});
	}

	private async next(db: Db): Promise<number> {
		return (await this.one<{ c: number }>("select nextval(pg_get_serial_sequence('fleet_comms', 'cursor'))::bigint as c", [], db))!.c;
	}

	private body(body: Record<string, unknown> = {}): string {
		const json = JSON.stringify(body);
		if (Buffer.byteLength(json) > MAX_EVENT_BYTES) throw new TooLarge(`An event is at most ${MAX_EVENT_BYTES / 1024} KB.`);
		return json;
	}

	private event(cursor: number, db: Db = this.db): Promise<CommsEvent | undefined> {
		return this.one<CommsEvent>(`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user where c.cursor = $1`, [cursor], db);
	}

	private replayOf(db: Db, orgId: string, actor: string | null, clientId: string | undefined): Promise<CommsEvent | undefined> {
		if (!actor || !clientId) return Promise.resolve(undefined);
		return this.one<CommsEvent>(
			`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user where c.org_id = $1 and c.actor_user = $2 and c.client_id = $3`,
			[orgId, actor, clientId],
			db
		);
	}

	/** The fleet's crew room, made the first time anyone asks for it. */
	async crewRoom(orgId: string): Promise<Topic> {
		const now = this.now();
		await this.db.query(
			"insert into fleet_topics (id, org_id, kind, title, state, created_at, last_at) values ($3, $1, 'crew_room', 'Crew room', 'open', $2, $2) on conflict do nothing",
			[orgId, now, crypto.randomUUID()]
		);
		return (await this.one<Topic>("select * from fleet_topics where org_id = $1 and kind = 'crew_room'", [orgId]))!;
	}

	/** The fleet's ships topic, made the first time a ship sends it something or anyone reads it. */
	async shipsTopic(orgId: string): Promise<Topic> {
		const now = this.now();
		await this.db.query(
			"insert into fleet_topics (id, org_id, kind, title, state, created_at, last_at) values ($3, $1, 'ships', 'From their ships', 'open', $2, $2) on conflict do nothing",
			[orgId, now, crypto.randomUUID()]
		);
		return (await this.one<Topic>("select * from fleet_topics where org_id = $1 and kind = 'ships'", [orgId]))!;
	}

	topic(orgId: string, id: string, db: Db = this.db): Promise<Topic | undefined> {
		return this.one<Topic>('select * from fleet_topics where org_id = $1 and id = $2', [orgId, id], db);
	}

	/** A fleet's topics, latest activity first. */
	topics(orgId: string, limit = 200): Promise<Topic[]> {
		return this.db.query<Topic>('select * from fleet_topics where org_id = $1 order by last_cursor desc, created_at desc limit $2', [orgId, limit]);
	}

	/** The review topic a PR review request (`team_reviews`) is backing, in any fleet. */
	topicOfReview(reviewId: string, db: Db = this.db): Promise<Topic | undefined> {
		return this.one<Topic>('select * from fleet_topics where review_id = $1', [reviewId], db);
	}

	/**
	 * Opens a topic with its `topic.opened` event, in one statement. A second open with the same actor
	 * and client id answers the first, opening nothing.
	 */
	open(
		orgId: string,
		t: { kind: Exclude<TopicKind, 'crew_room'>; title: string; by: string | null; reviewId?: string; clientId?: string; at?: number }
	): Promise<{ topic: Topic; event: CommsEvent; replay: boolean }> {
		return this.run(orgId, async (r) => {
			const prior = await this.replayOf(r.db, orgId, t.by, t.clientId);
			if (prior) return { topic: (await this.topic(orgId, prior.topic_id, r.db))!, event: prior, replay: true };
			return { ...(await this.opening(r, orgId, t)), replay: false };
		});
	}

	/**
	 * Opens the review topic a PR review request backs, with `topic.opened` then `review.requested` (the
	 * PR), unless it has one already: then that topic, opening nothing. One topic per request.
	 */
	openReview(
		orgId: string,
		r: { reviewId: string; title: string; by: string; pr: Record<string, unknown>; at?: number }
	): Promise<{ topic: Topic; event?: CommsEvent; opened: boolean }> {
		return this.run(orgId, async (run) => {
			const prior = await this.topicOfReview(r.reviewId, run.db);
			if (prior) return { topic: prior, opened: false };
			const { topic } = await this.opening(run, orgId, { kind: 'review', title: r.title, by: r.by, reviewId: r.reviewId, at: r.at });
			const event = (await this.appending(run, orgId, { topicId: topic.id, kind: 'review.requested', actor: r.by, body: r.pr, at: r.at }))!;
			return { topic: (await this.topic(orgId, topic.id, run.db))!, event, opened: true };
		});
	}

	/** Moves a topic to `state` with a `topic.state` event, unless it is there already: undefined then, or when the topic isn't this fleet's. */
	setState(orgId: string, topicId: string, state: TopicState, actor: string | null): Promise<CommsEvent | undefined> {
		return this.run(orgId, async (r) => {
			const topic = await this.topic(orgId, topicId, r.db);
			if (!topic || topic.state === state) return undefined;
			return this.appending(r, orgId, { topicId, kind: 'topic.state', actor, body: { state }, state });
		});
	}

	/**
	 * This person's ask on a review topic that their first mate hasn't answered yet: their latest
	 * `review.asked`, unless a `review.verdict` of theirs came after it.
	 */
	async openAsk(orgId: string, topicId: string, userId: string, db: Db = this.db): Promise<CommsEvent | undefined> {
		const last = await this.one<CommsEvent>(
			`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user
			 where c.org_id = $1 and c.topic_id = $2 and c.actor_user = $3 and c.kind in ('review.asked', 'review.verdict') order by c.cursor desc limit 1`,
			[orgId, topicId, userId],
			db
		);
		return last?.kind === 'review.asked' ? last : undefined;
	}

	/**
	 * The person sends their first mate to an open review topic: a `review.asked`, unless they have an
	 * ask there still open (that one, `opened` false). 'closed' when the topic is done with; undefined when
	 * it isn't this fleet's review topic.
	 */
	ask(orgId: string, topicId: string, userId: string): Promise<{ event: CommsEvent; opened: boolean } | 'closed' | undefined> {
		return this.run(orgId, async (r) => {
			const topic = await this.topic(orgId, topicId, r.db);
			if (topic?.kind !== 'review') return undefined;
			if (topic.state !== 'open') return 'closed';
			const open = await this.openAsk(orgId, topicId, userId, r.db);
			if (open) return { event: open, opened: false };
			return { event: (await this.appending(r, orgId, { topicId, kind: 'review.asked', actor: userId }))!, opened: true };
		});
	}

	/**
	 * The person's first mate answers their open ask on a review topic: a `review.verdict` from them,
	 * posted by their first mate, naming the ask it answers. One per ask: once it lands the ask is closed,
	 * so a second is 'no_ask', unless it is a retry with the first's client id, which answers the first.
	 * 'closed' when the topic is done with; undefined when it isn't this fleet's review topic.
	 */
	verdict(
		orgId: string,
		topicId: string,
		userId: string,
		body: Record<string, unknown>,
		clientId?: string
	): Promise<{ event: CommsEvent; replay: boolean } | 'closed' | 'no_ask' | undefined> {
		return this.run(orgId, async (r) => {
			const prior = await this.replayOf(r.db, orgId, userId, clientId);
			if (prior) return prior.kind === 'review.verdict' && prior.topic_id === topicId ? { event: prior, replay: true } : 'no_ask';
			const topic = await this.topic(orgId, topicId, r.db);
			if (topic?.kind !== 'review') return undefined;
			if (topic.state !== 'open') return 'closed';
			const ask = await this.openAsk(orgId, topicId, userId, r.db);
			if (!ask) return 'no_ask';
			const event = (await this.appending(r, orgId, { topicId, kind: 'review.verdict', actor: userId, mate: true, body: { ...body, ask: ask.cursor }, clientId }))!;
			return { event, replay: false };
		});
	}

	/**
	 * Files `fn`'s fact (docket.file, say) and records it as the open question's answer, one fleet turn
	 * covering the topic-open check, the `answerCursor` post's `hidden_at` check, `fn` itself, and the
	 * `knowledge.saved`/`topic.state` append that follows it — so nothing else on this fleet's queue (a
	 * hide, say) can land in between the check, the filing and the record. `fn` throwing (a refused or
	 * failed filing, say) aborts the turn: nothing is appended. 'closed' when the question is answered
	 * (or otherwise done with) already; 'hidden' when the answer was hidden by the time this turn ran,
	 * before `fn` got to run; undefined when it isn't this fleet's open question.
	 */
	saved<T>(
		orgId: string,
		topicId: string,
		userId: string,
		answerCursor: number,
		fn: () => Promise<T>,
		body: Record<string, unknown>
	): Promise<{ event: CommsEvent; state: CommsEvent; filed: T } | 'closed' | 'hidden' | undefined> {
		return this.run(orgId, async (r) => {
			const topic = await this.topic(orgId, topicId, r.db);
			if (topic?.kind !== 'question') return undefined;
			if (topic.state !== 'open') return 'closed';
			const answer = await this.event(answerCursor, r.db);
			if (answer?.hidden_at) return 'hidden';
			const filed = await fn();
			const event = (await this.appending(r, orgId, { topicId, kind: 'knowledge.saved', actor: userId, body }))!;
			const state = (await this.appending(r, orgId, { topicId, kind: 'topic.state', actor: userId, body: { state: 'answered' }, state: 'answered' }))!;
			return { event, state, filed };
		});
	}

	/**
	 * An owner or admin hides a post: it keeps its place in the log, but whoever reads it after is given
	 * it without its text, and `post.hidden` (naming its cursor) lands in its topic, so whoever has it
	 * already drops it. Hiding it again answers the first, appending nothing. Undefined when it isn't one
	 * of this fleet's posts. `at` is now unless given (the demo's history).
	 */
	hide(orgId: string, cursor: number, by: string, at?: number): Promise<{ event: CommsEvent; post: CommsEvent; replay: boolean } | undefined> {
		return this.run(orgId, async (r) => {
			const post = await this.event(cursor, r.db);
			if (post?.org_id !== orgId || post.kind !== 'post') return undefined;
			if (post.hidden_at !== null) {
				const prior = await this.one<CommsEvent>(
					`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user
					 where c.org_id = $1 and c.topic_id = $2 and c.kind = 'post.hidden' and c.body->>'cursor' = $3 order by c.cursor limit 1`,
					[orgId, post.topic_id, String(cursor)],
					r.db
				);
				if (prior) return { event: prior, post, replay: true };
			}
			await r.db.query('update fleet_comms set hidden_at = $2, hidden_by = $3 where cursor = $1', [cursor, at ?? this.now(), by]);
			const event = (await this.appending(r, orgId, { topicId: post.topic_id, kind: 'post.hidden', actor: by, body: { cursor }, at }))!;
			return { event, post: (await this.event(cursor, r.db))!, replay: false };
		});
	}

	/** One event of a fleet's, by its cursor. */
	async eventOf(orgId: string, cursor: number): Promise<CommsEvent | undefined> {
		const e = await this.event(cursor);
		return e?.org_id === orgId ? e : undefined;
	}

	/** A new topic and its `topic.opened`, inside the fleet's queue. */
	private async opening(
		r: Run,
		orgId: string,
		t: { kind: Exclude<TopicKind, 'crew_room'>; title: string; by: string | null; reviewId?: string; clientId?: string; at?: number }
	): Promise<{ topic: Topic; event: CommsEvent }> {
		const cursor = await this.next(r.db);
		const at = t.at ?? this.now();
		const id = crypto.randomUUID();
		await r.db.query(
			`insert into fleet_topics (id, org_id, kind, title, state, review_id, created_by, created_at, last_cursor, last_at)
			 values ($1, $2, $3, $4, 'open', $5, $6, $7, $8, $7)`,
			[id, orgId, t.kind, t.title, t.reviewId ?? null, t.by, at, cursor]
		);
		await r.db.query(
			`insert into fleet_comms (cursor, org_id, topic_id, kind, actor_user, actor_mate, body, at, client_id)
			 values ($1, $2, $3, 'topic.opened', $4, false, $5::jsonb, $6, $7)`,
			[cursor, orgId, id, t.by, this.body({ kind: t.kind, title: t.title }), at, t.clientId ?? null]
		);
		const event = (await this.event(cursor, r.db))!;
		r.told.push(event);
		return { topic: (await this.topic(orgId, id, r.db))!, event };
	}

	/**
	 * Appends one event to a topic of this fleet and moves the topic on with it (its last cursor, and its
	 * state for `topic.state`), in one statement. A second append with the same actor and client id answers
	 * the first, appending nothing. Undefined when the topic isn't this fleet's.
	 */
	append(orgId: string, e: Append): Promise<{ event: CommsEvent; replay: boolean } | undefined> {
		return this.run(orgId, async (r) => {
			const prior = await this.replayOf(r.db, orgId, e.actor, e.clientId);
			if (prior) return { event: prior, replay: true };
			const event = await this.appending(r, orgId, e);
			return event && { event, replay: false };
		});
	}

	/** One event and its topic moved on, inside the fleet's queue; undefined when the topic isn't this fleet's. */
	private async appending(r: Run, orgId: string, e: Append): Promise<CommsEvent | undefined> {
		if (!(await this.topic(orgId, e.topicId, r.db))) return undefined;
		const body = this.body(e.body);
		const cursor = await this.next(r.db);
		const at = e.at ?? this.now();
		await r.db.query(
			`insert into fleet_comms (cursor, org_id, topic_id, kind, actor_user, actor_mate, body, at, client_id)
			 values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
			[cursor, orgId, e.topicId, e.kind, e.actor, !!e.mate, body, at, e.clientId ?? null]
		);
		await r.db.query(
			`update fleet_topics set last_cursor = greatest(last_cursor, $1), last_at = greatest(last_at, $4), state = coalesce($5, state) where id = $3 and org_id = $2`,
			[cursor, orgId, e.topicId, at, e.state ?? null]
		);
		const event = (await this.event(cursor, r.db))!;
		r.told.push(event);
		return event;
	}

	private told(e: CommsEvent): void {
		try {
			this.onEvent?.(e);
		} catch (err) {
			console.error('comms: telling of an event:', (err as Error).message);
		}
	}

	/** The fleet's events after `after`, oldest first, at most `limit`. */
	since(orgId: string, after: number, limit: number): Promise<CommsEvent[]> {
		return this.db.query<CommsEvent>(
			`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user where c.org_id = $1 and c.cursor > $2 order by c.cursor limit $3`,
			[orgId, after, limit]
		);
	}

	/** Each topic's latest events but the ships topic's, oldest first: `crewRoom` of the crew room's, `perTopic` of every other's. */
	latest(orgId: string, perTopic: number, crewRoom: number): Promise<CommsEvent[]> {
		return this.db.query<CommsEvent>(
			`select * from (
				select ${EVENT_COLUMNS}, row_number() over (partition by c.topic_id order by c.cursor desc) as n, t.kind as topic_kind
				from fleet_comms c join fleet_topics t on t.id = c.topic_id left join users u on u.id = c.actor_user
				where c.org_id = $1 and t.kind <> 'ships'
			) x where x.n <= case when x.topic_kind = 'crew_room' then $3::int else $2::int end order by x.cursor`,
			[orgId, perTopic, crewRoom]
		);
	}

	/** The ships topic's latest `limit` events, oldest first. */
	async shipEvents(orgId: string, limit: number): Promise<CommsEvent[]> {
		const rows = await this.db.query<CommsEvent>(
			`select ${EVENT_COLUMNS} from fleet_comms c join fleet_topics t on t.id = c.topic_id left join users u on u.id = c.actor_user
			 where c.org_id = $1 and t.kind = 'ships' order by c.cursor desc limit $2`,
			[orgId, limit]
		);
		return rows.reverse();
	}

	/**
	 * The fleet's activity, newest first (Fleetyard v1's fleet Activity): what its members' ships did and
	 * people joining or leaving, at most `limit`, only of `kinds` and from `actor` when given.
	 */
	activity(orgId: string, limit: number, opts: { kinds?: readonly string[]; actor?: string; since?: number } = {}): Promise<CommsEvent[]> {
		return this.db.query<CommsEvent>(
			`select ${EVENT_COLUMNS} from fleet_comms c left join users u on u.id = c.actor_user
			 where c.org_id = $1 and (c.kind like 'ship.%' or c.kind in ('member.joined', 'member.left'))
			   and ($3::text[] is null or c.kind = any($3::text[])) and ($4::uuid is null or c.actor_user = $4::uuid) and c.at >= $5
			 order by c.at desc, c.cursor desc limit $2`,
			[orgId, limit, opts.kinds ? [...opts.kinds] : null, opts.actor ?? null, opts.since ?? 0]
		);
	}

	/** How many of the fleet's activity events there are of each kind. */
	async activityCounts(orgId: string): Promise<Map<string, number>> {
		const rows = await this.db.query<{ kind: string; n: number }>(
			"select kind, count(*)::int as n from fleet_comms where org_id = $1 and (kind like 'ship.%' or kind in ('member.joined', 'member.left')) group by kind",
			[orgId]
		);
		return new Map(rows.map((r) => [r.kind, Number(r.n)]));
	}

	/** The PR each review topic is about: its latest `review.requested`. */
	async prs(orgId: string): Promise<Map<string, Record<string, unknown>>> {
		const rows = await this.db.query<{ topic_id: string; body: Record<string, unknown> }>(
			"select topic_id, body from fleet_comms where org_id = $1 and kind = 'review.requested' order by cursor",
			[orgId]
		);
		// Oldest first, so each topic keeps its latest.
		return new Map(rows.map((r) => [r.topic_id, r.body]));
	}

	/** The fleet's newest cursor: where a reader that has seen everything is. */
	async cursor(orgId: string): Promise<number> {
		const r = await this.one<{ c: number }>(
			'select greatest(coalesce((select max(cursor) from fleet_comms where org_id = $1), 0), coalesce((select swept_cursor from fleet_comms_sweeps where org_id = $1), 0))::bigint as c',
			[orgId]
		);
		return r!.c;
	}

	/** The newest cursor the retention sweep dropped from this fleet: a reader behind it has missed something. */
	async swept(orgId: string): Promise<number> {
		return (await this.one<{ swept_cursor: number }>('select swept_cursor from fleet_comms_sweeps where org_id = $1', [orgId]))?.swept_cursor ?? 0;
	}

	/** How far this person has read each of the fleet's topics. */
	async reads(orgId: string, userId: string): Promise<Map<string, number>> {
		const rows = await this.db.query<{ topic_id: string; cursor: number }>('select topic_id, cursor from fleet_comms_reads where org_id = $1 and user_id = $2', [orgId, userId]);
		return new Map(rows.map((r) => [r.topic_id, r.cursor]));
	}

	/** Marks a topic read up to `cursor` for this person; never back. Whether that read any further. */
	async markRead(orgId: string, userId: string, topicId: string, cursor: number): Promise<boolean> {
		const moved = await this.db.query(
			`insert into fleet_comms_reads (org_id, user_id, topic_id, cursor) values ($1, $2, $3, $4)
			 on conflict (user_id, topic_id) do update set cursor = excluded.cursor where fleet_comms_reads.cursor < excluded.cursor
			 returning cursor`,
			[orgId, userId, topicId, cursor]
		);
		if (moved.length) this.onRead?.(orgId, userId, topicId, cursor);
		return moved.length > 0;
	}

	/**
	 * Drops crew-room messages, ships' events, and everything in a topic that is done with, older than
	 * each fleet's retention (null: kept forever), then the done-with topics left empty. Open topics keep
	 * everything. Records the newest cursor dropped, so a reader behind it starts again from a snapshot.
	 */
	async sweep(retentionDays: (orgId: string) => Promise<number | null>): Promise<void> {
		const orgs = await this.db.query<{ org_id: string }>('select distinct org_id from fleet_topics');
		for (const { org_id } of orgs) {
			const days = await retentionDays(org_id);
			if (days === null) continue;
			const before = this.now() - days * 86_400_000;
			const dropped = await this.db.query<{ cursor: number }>(
				`delete from fleet_comms
				 where org_id = $1 and at < $2
				   and topic_id in (select id from fleet_topics where kind in ('crew_room', 'ships') or state <> 'open')
				 returning cursor`,
				[org_id, before]
			);
			const gone = { c: dropped.length ? Math.max(...dropped.map((d) => Number(d.cursor))) : null };
			if (gone?.c) {
				await this.db.query(
					`insert into fleet_comms_sweeps (org_id, swept_cursor) values ($1, $2)
					 on conflict (org_id) do update set swept_cursor = greatest(fleet_comms_sweeps.swept_cursor, excluded.swept_cursor)`,
					[org_id, gone.c]
				);
			}
			await this.db.query(
				`delete from fleet_topics t where t.org_id = $1 and t.kind <> 'crew_room' and t.state <> 'open' and t.last_at < $2
				   and not exists (select 1 from fleet_comms c where c.topic_id = t.id)`,
				[org_id, before]
			);
		}
	}
}
