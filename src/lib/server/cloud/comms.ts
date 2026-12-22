import {
	appendFile,
	mkdir,
	open,
	readFile,
	readdir,
	rename,
	stat,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import {
	COMMS_SCHEMA,
	type CommsActor,
	type CommsEvent,
	type CommsLive,
	type CommsPage,
	type CommsPerson,
	type CommsRecord,
	type CommsSnapshot,
	type CommsTopic,
	type Presence
} from '../../comms';

/**
 * A fleet's comms on this Mac (wheelhouse-cloud docs/protocol.md §6.14, §6.15).
 *
 * The connector, which runs in the CLI's process rather than the web server's, hears its
 * fleets' comms on the socket it already holds (feature `comms`): `CommsFollower` asks
 * each fleet to catch up from the last cursor it kept and writes what it hears to that
 * fleet's log, `<config>/cloud/comms/<slug>.jsonl` (`CommsLog`). The web server follows
 * those logs (`CommsTail`) and passes each line on to its pages as a `comms` event on
 * `/api/events`, and reads a fleet's events after a cursor from the log before asking
 * the gateway. A snapshot, a post and a read are signed requests (§6.14), from the
 * captain's own browser session: the socket only listens.
 */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
/** A topic's id, as the gateway makes them. */
const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
/** An event's body, at most (the gateway takes 16 KB). */
const MAX_BODY = 16 * 1024;
const MAX_EVENTS = 1000;
const MAX_PEOPLE = 500;
const MAX_TOPICS = 500;

/** One line of text as it may be shown: no control characters, at most `max` long. */
function line(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
	return s ? s.replace(/\s+/g, ' ').slice(0, max) : null;
}

const cursorOf = (v: unknown): number | null =>
	typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const time = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0);
const list = <T>(v: unknown, max: number, each: (x: unknown) => T | null): T[] =>
	Array.isArray(v)
		? v
				.slice(0, max)
				.map(each)
				.filter((x): x is T => x !== null)
		: [];

function actor(v: unknown): CommsActor | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id) return null;
	return { id, name: line(v.name) ?? 'Someone', login: line(v.login, 64), mate: v.mate === true };
}

/** One §6.14 `<event>`, or null when it is not one. Its body is kept as it came, within 16 KB. */
export function parseCommsEvent(v: unknown): CommsEvent | null {
	if (!isObj(v)) return null;
	const cursor = cursorOf(v.cursor);
	const topic = typeof v.topic === 'string' && TOPIC.test(v.topic) ? v.topic : null;
	const kind = line(v.kind, 40);
	if (cursor === null || !topic || !kind) return null;
	let body: Obj = {};
	if (isObj(v.body)) {
		try {
			if (JSON.stringify(v.body).length <= MAX_BODY) body = v.body;
		} catch {
			body = {};
		}
	}
	const clientId = typeof v.clientId === 'string' ? line(v.clientId, 64) : null;
	return {
		cursor,
		topic,
		kind,
		at: time(v.at),
		actor: v.actor === null ? null : actor(v.actor),
		body,
		...(clientId ? { clientId } : {}),
		...(v.hidden === true ? { hidden: true, body: {} } : {}),
		...(v.deleted === true ? { deleted: true, body: {} } : {})
	};
}

const PRESENCE = new Set<Presence>(['around', 'heads_down', 'away']);

function person(v: unknown): CommsPerson | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id) return null;
	return {
		id,
		name: line(v.name) ?? 'Someone',
		login: line(v.login, 64),
		role: line(v.role, 40) ?? 'member',
		presence: PRESENCE.has(v.presence as Presence) ? (v.presence as Presence) : 'away',
		mateAboard: v.mateAboard === true
	};
}

export const parseCommsPeople = (v: unknown): CommsPerson[] => list(v, MAX_PEOPLE, person);

const KINDS = new Set(['crew_room', 'channel', 'review', 'question']);

const count = (v: unknown) =>
	typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? Math.min(v, 999) : 0;

export function parseCommsTopic(v: unknown): CommsTopic | null {
	if (!isObj(v)) return null;
	const id = typeof v.id === 'string' && TOPIC.test(v.id) ? v.id : null;
	if (!id || !KINDS.has(v.kind as string)) return null;
	const last = cursorOf(v.lastCursor) ?? 0;
	const read = cursorOf(v.read) ?? 0;
	return {
		id,
		kind: v.kind as CommsTopic['kind'],
		title: line(v.title, 300) ?? '',
		purpose: line(v.purpose, 200) ?? '',
		state: line(v.state, 20) ?? 'open',
		createdBy: line(v.createdBy, 64),
		createdAt: time(v.createdAt),
		lastCursor: last,
		lastAt: time(v.lastAt),
		read,
		unread: v.unread === true,
		unreadCount: count(v.unreadCount),
		...(isObj(v.pr) ? { pr: v.pr } : {})
	};
}

/** §6.14's `GET …/comms/snapshot`, or null when it is not one. */
export function parseCommsSnapshot(v: unknown): CommsSnapshot | null {
	if (!isObj(v) || !isObj(v.fleet)) return null;
	const cursor = cursorOf(v.cursor);
	const slug = line(v.fleet.slug, 64);
	if (cursor === null || !slug || !SLUG.test(slug)) return null;
	const topics = list(v.topics, MAX_TOPICS, parseCommsTopic);
	if (!topics.some((t) => t.kind === 'crew_room')) return null;
	return {
		schema: COMMS_SCHEMA,
		fleet: {
			id: line(v.fleet.id, 64) ?? '',
			slug,
			name: line(v.fleet.name) ?? slug,
			role: line(v.fleet.role, 40) ?? 'member'
		},
		cursor,
		people: parseCommsPeople(v.people),
		topics,
		events: list(v.events, 5000, parseCommsEvent)
	};
}

/** §6.14's `GET …/comms?after=` (and §6.15's `comms.batch`), or null when it is not one. */
export function parseCommsPage(v: unknown): CommsPage | null {
	if (!isObj(v)) return null;
	const cursor = cursorOf(v.cursor);
	if (cursor === null) return null;
	return {
		events: list(v.events, MAX_EVENTS, parseCommsEvent),
		cursor,
		more: v.more === true,
		snapshotRequired: v.snapshotRequired === true
	};
}

/** §6.14's `POST …/comms`: the event the message made. */
export function parseCommsPosted(v: unknown): { event: CommsEvent; replay: boolean } | null {
	const event = isObj(v) ? parseCommsEvent(v.event) : null;
	return event ? { event, replay: (v as Obj).replay === true } : null;
}

/** §6.14's `POST …/comms/read`. */
export function parseCommsRead(v: unknown): { topic: string } | null {
	return isObj(v) && typeof v.topic === 'string' && TOPIC.test(v.topic) ? { topic: v.topic } : null;
}

/** `POST …/comms/heads-down`: whether the person is heads down now, and who is around. */
export function parseHeadsDown(v: unknown): { headsDown: boolean; people: CommsPerson[] } | null {
	return isObj(v) && typeof v.headsDown === 'boolean'
		? { headsDown: v.headsDown, people: parseCommsPeople(v.people) }
		: null;
}

/**
 * §6.14's `POST …/comms/reviews`: the review topic the PR is in, and whether this ask
 * opened it (asking again answers with the same topic).
 */
export function parseCommsReview(v: unknown): { topic: CommsTopic; opened: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	return t && t.kind === 'review' ? { topic: t, opened: (v as Obj).opened === true } : null;
}

/** §6.14's `POST …/comms/reviews/state`: the review topic, and whether it moved. */
export function parseCommsReviewState(v: unknown): { topic: CommsTopic; changed: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	return t && t.kind === 'review' ? { topic: t, changed: (v as Obj).changed === true } : null;
}

/** §6.14's `POST …/comms/<topic>/ask`: the review topic, its `review.asked`, and whether it is new. */
export function parseCommsAsk(
	v: unknown
): { topic: CommsTopic; event: CommsEvent; opened: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	const event = isObj(v) ? parseCommsEvent(v.event) : null;
	return t && t.kind === 'review' && event?.kind === 'review.asked'
		? { topic: t, event, opened: (v as Obj).opened === true }
		: null;
}

/** §6.14's `POST …/comms/<topic>/verdict`: the review topic, its `review.verdict`, and whether a retry. */
export function parseCommsVerdict(
	v: unknown
): { topic: CommsTopic; event: CommsEvent; replay: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	const event = isObj(v) ? parseCommsEvent(v.event) : null;
	return t && t.kind === 'review' && event?.kind === 'review.verdict'
		? { topic: t, event, replay: (v as Obj).replay === true }
		: null;
}

/**
 * The crew chat contract's `GET …/comms/history`: one topic's events before a cursor, oldest
 * first, and whether there are older ones.
 */
export function parseCommsHistory(
	v: unknown
): { topic: CommsTopic; events: CommsEvent[]; more: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	return t
		? {
				topic: t,
				events: list((v as Obj).events, 100, parseCommsEvent),
				more: (v as Obj).more === true
			}
		: null;
}

/** `POST …/comms/channels`: the channel made, its `topic.opened`, and whether a retry. */
export function parseChannelMade(
	v: unknown
): { topic: CommsTopic; event: CommsEvent; replay: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	const event = isObj(v) ? parseCommsEvent(v.event) : null;
	return t && t.kind === 'channel' && event
		? { topic: t, event, replay: (v as Obj).replay === true }
		: null;
}

/** `POST …/comms/<topic>/rename` and `…/archive`: the channel now, and the event when it changed. */
export function parseChannelChanged(
	v: unknown
): { topic: CommsTopic; event?: CommsEvent; changed: boolean } | null {
	const t = isObj(v) ? parseCommsTopic(v.topic) : null;
	if (!t || t.kind !== 'channel') return null;
	const event = parseCommsEvent((v as Obj).event);
	return { topic: t, ...(event ? { event } : {}), changed: (v as Obj).changed === true };
}

/** `POST …/comms/edit` and `…/delete`: the message as readers now see it, and the event. */
export function parsePostChanged(
	v: unknown
): { post: CommsEvent; event?: CommsEvent; changed: boolean; replay: boolean } | null {
	const post = isObj(v) ? parseCommsEvent(v.post) : null;
	if (!post) return null;
	const event = parseCommsEvent((v as Obj).event);
	return {
		post,
		...(event ? { event } : {}),
		changed: (v as Obj).changed === true,
		replay: (v as Obj).replay === true
	};
}

/** One line of a fleet's log, or null when it is not one. */
export function parseRecord(v: unknown): CommsRecord | null {
	if (!isObj(v)) return null;
	switch (v.t) {
		case 'reset': {
			const cursor = cursorOf(v.cursor);
			return cursor === null ? null : { t: 'reset', cursor };
		}
		case 'event': {
			const event = parseCommsEvent(v.event);
			return event && { t: 'event', event };
		}
		case 'read': {
			const cursor = cursorOf(v.cursor);
			return cursor !== null && typeof v.topic === 'string' && TOPIC.test(v.topic)
				? { t: 'read', topic: v.topic, cursor }
				: null;
		}
		case 'presence':
			return { t: 'presence', people: parseCommsPeople(v.people) };
		case 'status':
			return v.state === 'live' || v.state === 'retry' || v.state === 'off'
				? { t: 'status', state: v.state }
				: null;
	}
	return null;
}

function parseLines(text: string): CommsRecord[] {
	const out: CommsRecord[] = [];
	for (const l of text.split('\n')) {
		if (!l) continue;
		try {
			const r = parseRecord(JSON.parse(l));
			if (r) out.push(r);
		} catch {
			// a line cut short, or not ours: skip it
		}
	}
	return out;
}

/** A fleet's log as it reads now. */
export interface CommsLogView {
	/** Every event after this one is in `events`; null when the log has no start yet. */
	base: number | null;
	/** The newest cursor kept: the last event's, or the start's. */
	cursor: number | null;
	events: CommsEvent[];
	people: CommsPerson[] | null;
	status: CommsLive | null;
}

/** A log this big is rewritten with its latest events only. */
const MAX_LOG_BYTES = 1024 * 1024;
/** The events a rewritten log keeps. */
const KEEP_EVENTS = 1000;

/**
 * Each fleet's comms log, one JSON line per record (`CommsRecord`), under
 * `<config>/cloud/comms/`. Only the connector writes it; the web server reads it. A log
 * past 1 MB is rewritten (to a new file, then renamed over it) with its latest 1,000
 * events, starting at the cursor before them, so a reader is never handed a gap.
 */
export class CommsLog {
	constructor(readonly dir: string) {}

	file(slug: string): string {
		if (!SLUG.test(slug)) throw new Error(`${slug} is not a fleet`);
		return path.join(this.dir, `${slug}.jsonl`);
	}

	async append(slug: string, records: CommsRecord[]): Promise<void> {
		if (!records.length) return;
		const file = this.file(slug);
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		await appendFile(file, records.map((r) => `${JSON.stringify(r)}\n`).join(''), {
			mode: 0o600
		});
		const s = await stat(file).catch(() => null);
		if (s && s.size > MAX_LOG_BYTES) await this.compact(slug);
	}

	async read(slug: string): Promise<CommsLogView> {
		const text = await readFile(this.file(slug), 'utf8').catch(() => '');
		return view(parseLines(text));
	}

	/**
	 * The fleet's events after `after`, from the log: null when the log can't say (it
	 * starts later, or not at all), so the gateway is asked instead.
	 */
	async since(slug: string, after: number, limit = 200): Promise<CommsPage | null> {
		const v = await this.read(slug);
		if (v.base === null || v.cursor === null || after < v.base || after > v.cursor) return null;
		const after_ = v.events.filter((e) => e.cursor > after);
		const events = after_.slice(0, limit);
		return {
			events,
			cursor: events.at(-1)?.cursor ?? after,
			more: after_.length > events.length,
			snapshotRequired: false
		};
	}

	/** The fleets with a log. */
	async fleets(): Promise<string[]> {
		const names = await readdir(this.dir).catch(() => [] as string[]);
		return names
			.filter((n) => n.endsWith('.jsonl'))
			.map((n) => n.slice(0, -'.jsonl'.length))
			.filter((s) => SLUG.test(s))
			.sort();
	}

	private async compact(slug: string): Promise<void> {
		const file = this.file(slug);
		const v = await this.read(slug);
		const kept = v.events.slice(-KEEP_EVENTS);
		const dropped = v.events.length - kept.length;
		const base = dropped > 0 ? v.events[dropped - 1]!.cursor : v.base;
		const records: CommsRecord[] = [
			...(base !== null ? [{ t: 'reset' as const, cursor: base }] : []),
			...kept.map((event) => ({ t: 'event' as const, event })),
			...(v.people ? [{ t: 'presence' as const, people: v.people }] : []),
			...(v.status ? [{ t: 'status' as const, state: v.status }] : [])
		];
		const tmp = `${file}.${process.pid}.tmp`;
		await writeFile(tmp, records.map((r) => `${JSON.stringify(r)}\n`).join(''), { mode: 0o600 });
		await rename(tmp, file);
	}
}

/** What a log's records add up to. */
export function view(records: CommsRecord[]): CommsLogView {
	let base: number | null = null;
	let events: CommsEvent[] = [];
	let people: CommsPerson[] | null = null;
	let status: CommsLive | null = null;
	for (const r of records) {
		if (r.t === 'reset') {
			base = r.cursor;
			events = [];
		} else if (r.t === 'event') {
			if (base === null) continue;
			const last = events.at(-1)?.cursor ?? base;
			if (r.event.cursor > last) events.push(r.event);
		} else if (r.t === 'presence') people = r.people;
		else if (r.t === 'status') status = r.state;
	}
	return { base, cursor: events.at(-1)?.cursor ?? base, events, people, status };
}

// ---- the connector's side: following a ship's fleets on its socket (§6.15) ----

/** How long a fleet waits before asking again, after the gateway said to slow down or failed. */
const RETRY_MS = 30_000;

interface Followed {
	slug: string;
	/** The newest cursor kept, once read from the log. */
	cursor: number | null;
	/** The `ref` of the `comms.since` waiting for its answer. */
	asking: string | null;
	live: boolean;
	/** Records are written one call at a time. */
	queue: Promise<void>;
	retry: ReturnType<typeof setTimeout> | null;
}

export interface FollowerOptions {
	log: CommsLog;
	/**
	 * The cursor of a fresh snapshot of the fleet (§6.14 `GET …/comms/snapshot`), after
	 * the gateway said to start again from one; null when it couldn't be read.
	 */
	snapshotCursor?: (slug: string) => Promise<number | null>;
	/** Whether the Fleet plugin is on: while it is off, no fleet is asked for. */
	switchedOn?: () => boolean;
	say?: (line: string) => void;
	retryMs?: number;
}

/**
 * The connector's half of §6.15. The gateway lists the fleets this ship may follow
 * (`comms.fleets`); for each, it asks to catch up from the last cursor its log kept
 * (`comms.since`), keeps each page (`comms.batch`) and asks again while there are more,
 * and starts the log again from a snapshot's cursor when told to. Once caught up, each
 * event (`comms.event`), read (`comms.read`) and presence (`comms.presence`) is kept as it
 * comes. Nothing is asked while the Fleet plugin is off, so nothing is pushed; once it is on
 * again, each fleet catches up from where it was.
 */
export class CommsFollower {
	private send: ((msg: Obj) => void) | null = null;
	private fleets = new Map<string, Followed>();
	/** Writes of fleets that left the list, still going. */
	private leaving = new Set<Promise<void>>();
	private refs = 0;

	constructor(private o: FollowerOptions) {}

	private get on(): boolean {
		return this.o.switchedOn?.() ?? true;
	}

	/** The socket took `comms` and is ready: listen on it. */
	ready(send: (msg: Obj) => void): void {
		this.send = send;
	}

	/** The socket closed: each fleet asks again, from its log, on the next. */
	down(): void {
		if (!this.send) return;
		this.send = null;
		for (const f of this.fleets.values()) {
			if (f.retry) clearTimeout(f.retry);
			f.retry = null;
			f.asking = null;
			if (f.live) this.write(f, [{ t: 'status', state: 'retry' }]);
			f.live = false;
		}
	}

	/** The Fleet plugin was turned on again: each fleet not live catches up. */
	resume(): void {
		if (!this.on) return;
		for (const f of this.fleets.values()) if (!f.live && !f.asking) void this.ask(f);
	}

	/** Every write so far is on disk. */
	async settled(): Promise<void> {
		await Promise.all([...this.fleets.values()].map((f) => f.queue).concat([...this.leaving]));
	}

	message(msg: Obj): void {
		const slug = typeof msg.fleet === 'string' && SLUG.test(msg.fleet) ? msg.fleet : null;
		switch (msg.t) {
			case 'comms.fleets':
				return this.list(msg.fleets);
			case 'comms.batch':
				if (slug) this.batch(slug, msg);
				return;
			case 'comms.event': {
				const f = slug ? this.fleets.get(slug) : null;
				const event = parseCommsEvent(msg.event);
				if (!f || !f.live || !event || !this.on) return;
				this.keep(f, [event]);
				return;
			}
			case 'comms.read': {
				const f = slug ? this.fleets.get(slug) : null;
				const cursor = cursorOf(msg.cursor);
				if (!f || !this.on || cursor === null || typeof msg.topic !== 'string') return;
				if (!TOPIC.test(msg.topic)) return;
				this.write(f, [{ t: 'read', topic: msg.topic, cursor }]);
				return;
			}
			case 'comms.presence': {
				const f = slug ? this.fleets.get(slug) : null;
				if (!f || !this.on || !Array.isArray(msg.people)) return;
				this.write(f, [{ t: 'presence', people: parseCommsPeople(msg.people) }]);
				return;
			}
		}
	}

	/** The fleets this ship may follow now: new ones catch up, gone ones stop. */
	private list(v: unknown): void {
		const slugs = new Set(
			list(v, 200, (x) =>
				isObj(x) && typeof x.slug === 'string' && SLUG.test(x.slug) ? x.slug : null
			)
		);
		for (const [slug, f] of this.fleets) {
			if (slugs.has(slug)) continue;
			if (f.retry) clearTimeout(f.retry);
			f.asking = null;
			this.fleets.delete(slug);
			this.write(f, [{ t: 'status', state: 'off' }]);
			const left = f.queue;
			this.leaving.add(left);
			void left.then(() => this.leaving.delete(left));
		}
		for (const slug of slugs) {
			const had = this.fleets.get(slug);
			// After a reconnect the list comes again: each fleet catches up from its log.
			if (had) {
				if (!had.live && !had.asking && !had.retry && this.on) void this.ask(had);
				continue;
			}
			const f: Followed = {
				slug,
				cursor: null,
				asking: null,
				live: false,
				queue: Promise.resolve(),
				retry: null
			};
			this.fleets.set(slug, f);
			if (this.on) void this.ask(f);
		}
	}

	private async ask(f: Followed, from?: number): Promise<void> {
		if (!this.send) return;
		const ref = `c${++this.refs}`;
		f.asking = ref;
		if (from === undefined) {
			await f.queue;
			if (f.cursor === null) f.cursor = (await this.o.log.read(f.slug)).cursor;
		}
		const after = from ?? f.cursor;
		if (f.asking !== ref || !this.send) return;
		this.send({ t: 'comms.since', fleet: f.slug, ref, ...(after !== null ? { after } : {}) });
	}

	private batch(slug: string, msg: Obj): void {
		const f = this.fleets.get(slug);
		if (!f || !f.asking || msg.ref !== f.asking) return;
		f.asking = null;
		if (!this.on) return;
		if (typeof msg.error === 'string') {
			if (msg.error === 'not_found') return;
			this.o.say?.(`fleet comms: ${slug}: ${line(msg.message) ?? msg.error}; asking again soon.`);
			f.retry = setTimeout(() => {
				f.retry = null;
				void this.ask(f);
			}, this.o.retryMs ?? RETRY_MS);
			f.retry.unref?.();
			return;
		}
		const page = parseCommsPage(msg);
		if (!page) return;
		if (page.snapshotRequired) {
			f.queue = f.queue.then(async () => {
				const cursor = (await this.o.snapshotCursor?.(slug).catch(() => null)) ?? page.cursor;
				f.cursor = cursor;
				await this.o.log.append(slug, [{ t: 'reset', cursor }]);
			});
			void f.queue.then(() => this.ask(f, f.cursor ?? page.cursor));
			return;
		}
		this.keep(f, page.events);
		if (page.more) {
			void f.queue.then(() => this.ask(f, Math.max(f.cursor ?? 0, page.cursor)));
			return;
		}
		f.live = true;
		this.write(f, [{ t: 'status', state: 'live' }]);
	}

	/** Events after the newest kept, each once, in order. */
	private keep(f: Followed, events: CommsEvent[]): void {
		f.queue = f.queue.then(async () => {
			if (f.cursor === null) f.cursor = (await this.o.log.read(f.slug)).cursor;
			const fresh: CommsEvent[] = [];
			for (const e of [...events].sort((a, b) => a.cursor - b.cursor)) {
				if (f.cursor !== null && e.cursor <= f.cursor) continue;
				fresh.push(e);
				f.cursor = e.cursor;
			}
			await this.o.log.append(
				f.slug,
				fresh.map((event) => ({ t: 'event', event }))
			);
		});
		f.queue = f.queue.catch((e: unknown) =>
			this.o.say?.(`fleet comms: could not keep ${f.slug}'s events: ${(e as Error).message}`)
		);
	}

	private write(f: Followed, records: CommsRecord[]): void {
		f.queue = f.queue
			.then(() => this.o.log.append(f.slug, records))
			.catch((e: unknown) =>
				this.o.say?.(`fleet comms: could not write ${f.slug}'s log: ${(e as Error).message}`)
			);
	}
}

// ---- the web server's side: following the logs for its pages ----

const TAIL_MS = 500;

interface Tailed {
	ino: number;
	offset: number;
	/** The newest event passed on. */
	cursor: number | null;
	/** A line not yet ended. */
	partial: string;
}

/**
 * Follows every fleet's log while a page listens (`subscribe`), passing each new record
 * on with its fleet's slug: events after the newest passed on, each once; the rest as
 * they come. A log rewritten (another file in its place) is read again from its start,
 * so nothing written meanwhile is missed, and nothing already passed on comes twice.
 */
export class CommsTail {
	private listeners = new Set<(fleet: string, r: CommsRecord) => void>();
	private timer: ReturnType<typeof setInterval> | null = null;
	private files = new Map<string, Tailed>();
	private busy = false;
	private started: Promise<void> | null = null;

	constructor(
		private log: CommsLog,
		private everyMs = TAIL_MS
	) {}

	subscribe(fn: (fleet: string, r: CommsRecord) => void): () => void {
		this.listeners.add(fn);
		if (!this.timer) {
			// What is in the logs already is history: only what comes after is passed on.
			this.started ??= this.mark();
			this.timer = setInterval(() => void this.poll(), this.everyMs);
			this.timer.unref?.();
		}
		return () => {
			this.listeners.delete(fn);
			if (!this.listeners.size && this.timer) {
				clearInterval(this.timer);
				this.timer = null;
			}
		};
	}

	/** Reads what was added since the last look (for tests; the timer does it otherwise). */
	async poll(): Promise<void> {
		if (this.busy) return;
		this.busy = true;
		try {
			await this.started;
			for (const slug of await this.log.fleets()) await this.follow(slug);
		} finally {
			this.busy = false;
		}
	}

	private async mark(): Promise<void> {
		for (const slug of await this.log.fleets()) {
			const file = this.log.file(slug);
			const s = await stat(file).catch(() => null);
			if (!s) continue;
			this.files.set(slug, {
				ino: s.ino,
				offset: s.size,
				cursor: (await this.log.read(slug)).cursor,
				partial: ''
			});
		}
	}

	private async follow(slug: string): Promise<void> {
		const file = this.log.file(slug);
		const s = await stat(file).catch(() => null);
		if (!s) return;
		let t = this.files.get(slug);
		if (!t) {
			t = { ino: s.ino, offset: 0, cursor: null, partial: '' };
			this.files.set(slug, t);
		}
		if (t.ino !== s.ino || s.size < t.offset) {
			t.ino = s.ino;
			t.offset = 0;
			t.partial = '';
		}
		if (s.size === t.offset) return;
		const fh = await open(file, 'r').catch(() => null);
		if (!fh) return;
		let text: string;
		try {
			const buf = Buffer.alloc(s.size - t.offset);
			const { bytesRead } = await fh.read(buf, 0, buf.length, t.offset);
			t.offset += bytesRead;
			text = t.partial + buf.subarray(0, bytesRead).toString('utf8');
		} finally {
			await fh.close();
		}
		const cut = text.lastIndexOf('\n');
		t.partial = text.slice(cut + 1);
		for (const r of parseLines(text.slice(0, cut + 1))) {
			if (r.t === 'event') {
				if (t.cursor !== null && r.event.cursor <= t.cursor) continue;
				t.cursor = r.event.cursor;
			} else if (r.t === 'reset') {
				if (t.cursor !== null && r.cursor <= t.cursor) continue;
				t.cursor = r.cursor;
			}
			for (const fn of this.listeners) fn(slug, r);
		}
	}
}
