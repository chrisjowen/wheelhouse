// Fleet notifications' store (docs/notifications.md, "Storage and retention"): one row for each send
// (fleet_notifications) and one for each recipient (fleet_notification_to), whose `seq` is taken from one
// gateway-wide sequence again on every change. A reader keeps the highest `seq` it has seen and asks for
// what changed after it. Every change for a fleet goes through one queue, and on Postgres holds the
// fleet's lock until it commits, so a fleet's `seq`s commit in the order they were taken and a reader
// never skips one. Bodies are kept here and nowhere else: never in a log or an audit.
import type { Db } from '../db.js';
import { KeyedQueue } from '../events/capture.js';
import type { About, Action, Notification, NotifyKind, NotifyState, SentTo, Source } from './model.js';

/** A person's open notifications in one fleet, at most: past it the oldest `fyi` go first. */
export const MAX_OPEN = 500;
/** What a reader without a `seq` is given besides everything open: what changed in the last 3 days. */
export const RECENT_MS = 3 * 86_400_000;
/** A page of changes, at most. */
export const PAGE = 200;

/** One send, as it is written. */
export interface NewNotification {
	id: string;
	orgId: string;
	kind: NotifyKind;
	title: string;
	body: string;
	source: Source;
	about: About;
	to: SentTo;
	actions: Action[];
	at: number;
	expiresAt: number | null;
	/** The member who sent it; null for a fleet's source or a built-in rule. */
	sender: string | null;
	clientId?: string;
	re?: string;
	test?: boolean;
	/** Who gets it: users of the fleet. */
	recipients: string[];
}

/** What one send did: who got it, who already had an open one about the same PR (it joined that one's `alsoFrom`). */
export interface Inserted {
	id: string;
	recipients: string[];
	folded: string[];
	replay: boolean;
}

interface Row {
	id: string;
	org_id: string;
	kind: NotifyKind;
	title: string;
	body: string;
	source: Source;
	about: About;
	to_sent: SentTo;
	actions: Action[];
	also_from: Source[];
	sender: string | null;
	re: string | null;
	test: boolean;
	at: number;
	expires_at: number | null;
	user_id: string;
	state: NotifyState;
	state_at: number;
	task: { id: string; title: string } | null;
	seq: number;
}

const COLUMNS = `n.id, n.org_id, n.kind, n.title, n.body, n.source, n.about, n.to_sent, n.actions, n.also_from, n.sender, n.re, n.test, n.at, n.expires_at,
	r.user_id, r.state, r.state_at, r.task, r.seq`;
const FROM = 'fleet_notification_to r join fleet_notifications n on n.id = r.notification_id';

/** A row as its recipient reads it. */
export function view(r: Row): Notification {
	return {
		id: r.id,
		seq: r.seq,
		kind: r.kind,
		title: r.title,
		body: r.body,
		source: r.source,
		about: r.about,
		...(r.also_from?.length ? { alsoFrom: r.also_from } : {}),
		to: r.to_sent,
		actions: r.actions,
		at: r.at,
		expiresAt: r.expires_at,
		state: r.state,
		stateAt: r.state_at,
		task: r.task,
		...(r.re ? { re: r.re } : {}),
		...(r.test ? { test: true as const } : {})
	};
}

/** Something that ends notifications about it: a PR merged or closed, a question answered, a task moving on. */
export type Settled = { prUrl: string } | { topic: string } | { task: string; member: string; before: number };

export class NotifyStore {
	private queue = new KeyedQueue();
	/** Told of each recipient's change once it has committed, in `seq` order for the fleet: the live bus. */
	onChange?: (orgId: string, userId: string, id: string) => void;

	constructor(
		readonly db: Db,
		readonly now: () => number = Date.now
	) {}

	/** Runs `fn` as the fleet's next turn, under its lock on Postgres; tells of what changed once it commits. */
	private run<T>(orgId: string, fn: (db: Db, told: [string, string][]) => Promise<T>): Promise<T> {
		return this.queue.run(orgId, async () => {
			const told: [string, string][] = [];
			const out = this.db.locked ? await this.db.locked(`fleet_notify:${orgId}`, (db) => fn(db, told)) : await fn(this.db, told);
			for (const [user, id] of told) {
				try {
					this.onChange?.(orgId, user, id);
				} catch (err) {
					console.error('notify: telling of a change:', (err as Error).message);
				}
			}
			return out;
		});
	}

	/**
	 * Writes one send and a copy for each recipient. A recipient with an open notification of the same
	 * kind about the same PR keeps that one, which takes this one's source in `alsoFrom`, so a PR asked
	 * for twice makes one card. A second send with the same sender and client id answers the first.
	 */
	insert(n: NewNotification): Promise<Inserted> {
		return this.run(n.orgId, async (db, told) => {
			if (n.sender && n.clientId) {
				const prior = (await db.query<{ id: string }>('select id from fleet_notifications where org_id = $1 and sender = $2 and client_id = $3', [n.orgId, n.sender, n.clientId]))[0];
				if (prior) {
					const rows = await db.query<{ user_id: string }>('select user_id from fleet_notification_to where notification_id = $1', [prior.id]);
					return { id: prior.id, recipients: rows.map((r) => r.user_id), folded: [], replay: true };
				}
			}
			await db.query(
				`insert into fleet_notifications (id, org_id, kind, title, body, source, about, to_sent, actions, also_from, sender, client_id, re, test, at, expires_at)
				 values ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,'[]'::jsonb,$10,$11,$12,$13,$14,$15)`,
				[n.id, n.orgId, n.kind, n.title, n.body, JSON.stringify(n.source), JSON.stringify(n.about), JSON.stringify(n.to), JSON.stringify(n.actions), n.sender, n.clientId ?? null, n.re ?? null, !!n.test, n.at, n.expiresAt]
			);
			const recipients: string[] = [];
			const folded: string[] = [];
			for (const user of new Set(n.recipients)) {
				const same = n.about.pr && !n.test
					? (
							await db.query<{ id: string }>(
								`select n.id from ${FROM} where r.org_id = $1 and r.user_id = $2 and r.state = 'open' and n.kind = $3 and n.about->'pr'->>'url' = $4 and not n.test order by n.at desc limit 1`,
								[n.orgId, user, n.kind, n.about.pr.url]
							)
						)[0]
					: undefined;
				if (same) {
					await db.query(`update fleet_notifications set also_from = also_from || $2::jsonb where id = $1`, [same.id, JSON.stringify([n.source])]);
					await db.query(`update fleet_notification_to set seq = nextval('fleet_notification_seq') where notification_id = $1 and user_id = $2`, [same.id, user]);
					told.push([user, same.id]);
					folded.push(user);
					continue;
				}
				await db.query(
					`insert into fleet_notification_to (notification_id, org_id, user_id, state, state_at, seq) values ($1,$2,$3,'open',$4,nextval('fleet_notification_seq'))`,
					[n.id, n.orgId, user, n.at]
				);
				told.push([user, n.id]);
				recipients.push(user);
				await this.cap(db, told, n.orgId, user);
			}
			return { id: n.id, recipients, folded, replay: false };
		});
	}

	/** Keeps a person's open notifications in a fleet to MAX_OPEN: the oldest `fyi` expire first, then the oldest. */
	private async cap(db: Db, told: [string, string][], orgId: string, userId: string): Promise<void> {
		const n = (await db.query<{ n: number }>("select count(*)::int as n from fleet_notification_to where org_id = $1 and user_id = $2 and state = 'open'", [orgId, userId]))[0]!.n;
		if (n <= MAX_OPEN) return;
		const gone = await db.query<{ id: string }>(
			`update fleet_notification_to r set state = 'expired', state_at = $3, seq = nextval('fleet_notification_seq')
			 where r.user_id = $2 and r.notification_id in (
				select n.id from ${FROM} where r.org_id = $1 and r.user_id = $2 and r.state = 'open' order by n.kind = 'fyi' desc, n.at, n.id limit $4
			 ) returning r.notification_id as id`,
			[orgId, userId, this.now(), n - MAX_OPEN]
		);
		for (const g of gone) told.push([userId, g.id]);
	}

	/** One of this person's notifications in a fleet. */
	async get(orgId: string, userId: string, id: string, db: Db = this.db): Promise<Notification | undefined> {
		const row = (await db.query<Row>(`select ${COLUMNS} from ${FROM} where r.org_id = $1 and r.user_id = $2 and r.notification_id = $3`, [orgId, userId, id]))[0];
		return row && view(row);
	}

	/**
	 * This person's notifications in a fleet that changed after `after`, oldest change first. Without
	 * `after`, every one still open, then those changed in the last 3 days. `seq` is where to ask from next.
	 */
	async since(orgId: string, userId: string, after: number | undefined, limit = PAGE): Promise<{ notifications: Notification[]; seq: number; more: boolean }> {
		const rows =
			after === undefined
				? await this.db.query<Row>(`select ${COLUMNS} from ${FROM} where r.org_id = $1 and r.user_id = $2 and (r.state = 'open' or r.state_at >= $3) order by r.seq`, [orgId, userId, this.now() - RECENT_MS])
				: await this.db.query<Row>(`select ${COLUMNS} from ${FROM} where r.org_id = $1 and r.user_id = $2 and r.seq > $3 order by r.seq limit $4`, [orgId, userId, after, limit + 1]);
		const more = after !== undefined && rows.length > limit;
		const page = more ? rows.slice(0, limit) : rows;
		const top = after === undefined ? await this.top(orgId, userId) : (page.at(-1)?.seq ?? after);
		return { notifications: page.map(view), seq: top, more };
	}

	/** The highest `seq` of this person's copies in a fleet: where a reader that has seen everything is. */
	async top(orgId: string, userId: string): Promise<number> {
		return (await this.db.query<{ s: number | null }>('select max(seq)::bigint as s from fleet_notification_to where org_id = $1 and user_id = $2', [orgId, userId]))[0]?.s ?? 0;
	}

	/**
	 * Moves this person's copy to `state` (open, dismissed, or handed to their Firstmate with the task it
	 * started). 'expired' once it has expired; undefined when it isn't theirs. Changing nothing answers it as it is.
	 */
	setState(orgId: string, userId: string, id: string, state: Exclude<NotifyState, 'expired'>, task: { id: string; title: string } | null): Promise<Notification | 'expired' | undefined> {
		return this.run(orgId, async (db, told) => {
			const now = await this.get(orgId, userId, id, db);
			if (!now) return undefined;
			if (now.state === 'expired') return 'expired';
			const sameTask = JSON.stringify(now.task) === JSON.stringify(state === 'handed_to_firstmate' ? (task ?? now.task) : null);
			if (now.state === state && sameTask) return now;
			await db.query(
				`update fleet_notification_to set state = $4, state_at = $5, task = $6::jsonb, seq = nextval('fleet_notification_seq') where org_id = $1 and user_id = $2 and notification_id = $3`,
				[orgId, userId, id, state, this.now(), state === 'handed_to_firstmate' ? JSON.stringify(task ?? now.task) : null]
			);
			told.push([userId, id]);
			return (await this.get(orgId, userId, id, db))!;
		});
	}

	/** Dismisses this person's open notifications in a fleet up to `upTo`; one that came after stays open. How many. */
	clear(orgId: string, userId: string, upTo: number): Promise<number> {
		return this.run(orgId, async (db, told) => {
			const rows = await db.query<{ id: string }>(
				`update fleet_notification_to set state = 'dismissed', state_at = $4, seq = nextval('fleet_notification_seq')
				 where org_id = $1 and user_id = $2 and state = 'open' and seq <= $3 returning notification_id as id`,
				[orgId, userId, upTo, this.now()]
			);
			for (const r of rows) told.push([userId, r.id]);
			return rows.length;
		});
	}

	/** What this person sent lately, newest first, with for each recipient only whether they handed it to their Firstmate. */
	async sent(orgId: string, userId: string, limit = 50) {
		const sends = await this.db.query<Omit<Row, 'user_id' | 'state' | 'state_at' | 'task' | 'seq'>>(
			'select n.* from fleet_notifications n where n.org_id = $1 and n.sender = $2 and not n.test order by n.at desc, n.id limit $3',
			[orgId, userId, limit]
		);
		if (!sends.length) return [];
		const to = await this.db.query<{ notification_id: string; user_id: string; name: string; login: string | null; handed: boolean }>(
			`select r.notification_id, r.user_id, u.name, u.github_login as login, r.state = 'handed_to_firstmate' as handed
			 from fleet_notification_to r join users u on u.id = r.user_id where r.notification_id = any($1::text[]) order by lower(u.name), u.id`,
			[sends.map((s) => s.id)]
		);
		return sends.map((s) => ({
			id: s.id,
			kind: s.kind,
			title: s.title,
			source: s.source,
			about: s.about,
			to: s.to_sent,
			at: s.at,
			recipients: to.filter((r) => r.notification_id === s.id).map((r) => ({ id: r.user_id, name: r.name, login: r.login, handed: r.handed }))
		}));
	}

	/** Expires the open notifications in a fleet about something now done with; how many copies. */
	settle(orgId: string, s: Settled): Promise<number> {
		return this.run(orgId, async (db, told) => {
			const [where, params] =
				'prUrl' in s
					? ["n.kind in ('review', 'verdict', 'alert') and lower(n.about->'pr'->>'url') = lower($2)", [s.prUrl]]
					: 'topic' in s
						? ["n.kind = 'question' and n.about->>'topic' = $2", [s.topic]]
						: ["n.kind = 'waiting' and n.about->'task'->>'id' = $2 and n.source->'member'->>'id' = $3 and n.at < $4", [s.task, s.member, s.before]];
			const rows = await db.query<{ id: string; user_id: string }>(
				`update fleet_notification_to r set state = 'expired', state_at = $${params.length + 2}, seq = nextval('fleet_notification_seq')
				 from fleet_notifications n where n.id = r.notification_id and r.org_id = $1 and r.state = 'open' and ${where}
				 returning r.notification_id as id, r.user_id`,
				[orgId, ...params, this.now()]
			);
			for (const r of rows) told.push([r.user_id, r.id]);
			return rows.length;
		});
	}

	/** Takes away a person's copies in a fleet they left. */
	async leave(orgId: string, userId: string): Promise<void> {
		await this.db.query('delete from fleet_notification_to where org_id = $1 and user_id = $2', [orgId, userId]);
	}

	/**
	 * Expires what is open past its time, then drops each send whose every copy was dismissed, handed or
	 * expired longer ago than its fleet's comms retention (null: kept forever), and the copies of anyone no
	 * longer in the fleet.
	 */
	async sweep(retentionDays: (orgId: string) => Promise<number | null>): Promise<void> {
		const now = this.now();
		const due = await this.db.query<{ org_id: string }>(
			`select distinct r.org_id from ${FROM} where r.state = 'open' and n.expires_at is not null and n.expires_at <= $1`,
			[now]
		);
		for (const { org_id } of due) {
			await this.run(org_id, async (db, told) => {
				const rows = await db.query<{ id: string; user_id: string }>(
					`update fleet_notification_to r set state = 'expired', state_at = $2, seq = nextval('fleet_notification_seq')
					 from fleet_notifications n where n.id = r.notification_id and r.org_id = $1 and r.state = 'open' and n.expires_at is not null and n.expires_at <= $2
					 returning r.notification_id as id, r.user_id`,
					[org_id, now]
				);
				for (const r of rows) told.push([r.user_id, r.id]);
			});
		}
		await this.db.query('delete from fleet_notification_to r where not exists (select 1 from org_members m where m.org_id = r.org_id and m.user_id = r.user_id)');
		const orgs = await this.db.query<{ org_id: string }>('select distinct org_id from fleet_notifications');
		for (const { org_id } of orgs) {
			const days = await retentionDays(org_id);
			if (days === null) continue;
			await this.db.query(
				`delete from fleet_notifications n where n.org_id = $1 and n.at < $2
				   and not exists (select 1 from fleet_notification_to r where r.notification_id = n.id and (r.state = 'open' or r.state_at >= $2))`,
				[org_id, now - days * 86_400_000]
			);
		}
	}
}
