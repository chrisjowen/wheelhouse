// Fleet comms' live bus (docs/design.md, "Fleet comms"): what each fleet's open sockets hear. The store
// tells it of each event once it commits, in cursor order; reads and presence changes go the same way.
// `CommsBus` is one process's, in memory: enough for PGlite and a single gateway. `PgCommsBus` carries it
// between gateway replicas on Postgres `LISTEN/NOTIFY`: a replica that appends notifies them all, and each
// reads what its own sockets haven't heard from the log, in cursor order, so a socket on any replica hears
// every event once and in order, even when two replicas' notifications cross.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { KeyedQueue } from '../events/capture.js';
import type { CommsEvent } from './store.js';

export type BusMessage =
	/** An event committed to the fleet's log. */
	| { t: 'event'; event: CommsEvent }
	/** Someone read further into a topic, for their own other windows. */
	| { t: 'read'; user: string; topic: string; cursor: number }
	/** Someone in the fleet may be around, away or heads down now, or has joined or left it. */
	| { t: 'presence' }
	/** One of a person's notifications in the fleet was sent or changed (src/notify/store.ts): for their own sockets. */
	| { t: 'notify'; user: string; id: string };

export class CommsBus {
	protected subs = new Map<string, Set<(m: BusMessage) => void>>();

	/** Hears this fleet's messages until the returned function is called. */
	subscribe(orgId: string, fn: (m: BusMessage) => void): () => void {
		let set = this.subs.get(orgId);
		if (!set) this.subs.set(orgId, (set = new Set()));
		set.add(fn);
		return () => {
			set.delete(fn);
			if (!set.size && this.subs.get(orgId) === set) this.subs.delete(orgId);
		};
	}

	/**
	 * Resolves once a listener just subscribed to this fleet will hear every event committed from now on.
	 * A reader subscribes, waits for this, then catches up from its cursor: between the two, nothing is
	 * missed, and the cursor drops what both bring.
	 */
	ready(_orgId: string): Promise<void> {
		return Promise.resolve();
	}

	/** Whether anyone is listening to this fleet. */
	heard(orgId: string): boolean {
		return this.subs.has(orgId);
	}

	publish(orgId: string, m: BusMessage): void {
		this.deliver(orgId, m);
	}

	/** Hands a message to this process's listeners to the fleet. */
	protected deliver(orgId: string, m: BusMessage): void {
		for (const fn of [...(this.subs.get(orgId) ?? [])]) {
			try {
				fn(m);
			} catch (err) {
				console.error('comms: a listener failed:', (err as Error).message);
			}
		}
	}

	/** Starts hearing other replicas; nothing to do in memory. */
	async start(): Promise<void> {}

	async close(): Promise<void> {}
}

/** The Postgres channel the comms bus is on. */
export const CHANNEL = 'fleet_comms';
/** Events read from the log at a time while a replica's listeners catch up. */
const PAGE = 200;
const UUID = /^[0-9a-f-]{36}$/;

/** What the bus reads from the log: a fleet's events after a cursor, and its newest cursor. */
export interface CommsLog {
	since(orgId: string, after: number, limit: number): Promise<CommsEvent[]>;
	cursor(orgId: string): Promise<number>;
}

/**
 * A notification on the channel, small enough for `NOTIFY` (8000 bytes): an event by its cursor alone, so
 * any size of event goes, or a read or a presence change whole. `r` is the replica that sent it.
 */
type Note = { r: string; o: string; m: { t: 'event'; c: number } | Exclude<BusMessage, { t: 'event' }> };

/**
 * The bus between gateway replicas. Each replica keeps, for each fleet one of its sockets listens to, the
 * newest cursor it has handed them, and on each notification (its own appends' too) reads the fleet's
 * events after it from the log, one fleet's reads at a time. The log orders them, not the notifications:
 * the store commits a fleet's cursors in order across replicas, so reading after the newest one heard
 * never skips one. A dropped listening connection reads every heard fleet again once it is back.
 */
export class PgCommsBus extends CommsBus {
	private readonly id = crypto.randomUUID();
	/** For each fleet heard here, the newest cursor handed to its listeners. */
	private last = new Map<string, number>();
	private queue = new KeyedQueue();
	/** Fleets with a read waiting its turn: one is enough, it reads everything new. */
	private pending = new Set<string>();
	private stop?: () => Promise<void>;

	constructor(
		private db: Db & Required<Pick<Db, 'listen'>>,
		private log: CommsLog
	) {
		super();
	}

	override async start(): Promise<void> {
		this.stop ??= await this.db.listen(CHANNEL, (payload) => this.heardNote(payload), () => this.resync());
	}

	override async close(): Promise<void> {
		await this.stop?.();
		this.stop = undefined;
	}

	override subscribe(orgId: string, fn: (m: BusMessage) => void): () => void {
		const first = !this.heard(orgId);
		const stop = super.subscribe(orgId, fn);
		// Where this replica starts handing this fleet's events on: everything committed after now.
		if (first)
			void this.queue
				.run(orgId, async () => {
					if (this.heard(orgId) && !this.last.has(orgId)) this.last.set(orgId, await this.log.cursor(orgId));
				})
				.catch((err) => console.error('comms: bus:', (err as Error).message));
		return () => {
			stop();
			if (!this.heard(orgId)) this.last.delete(orgId);
		};
	}

	override ready(orgId: string): Promise<void> {
		return this.queue.run(orgId, async () => {});
	}

	override publish(orgId: string, m: BusMessage): void {
		if (m.t === 'event') {
			this.pull(orgId);
			this.notify({ r: this.id, o: orgId, m: { t: 'event', c: m.event.cursor } });
			return;
		}
		this.deliver(orgId, m);
		this.notify({ r: this.id, o: orgId, m });
	}

	private notify(note: Note): void {
		this.db.query('select pg_notify($1, $2)', [CHANNEL, JSON.stringify(note)]).catch((err) => console.error('comms: bus notify:', (err as Error).message));
	}

	private heardNote(payload: string): void {
		let note: Note;
		try {
			note = JSON.parse(payload) as Note;
		} catch {
			return;
		}
		if (typeof note?.o !== 'string' || !UUID.test(note.o) || !note.m || typeof note.m !== 'object') return;
		if (note.m.t === 'event') return this.pull(note.o);
		// Its own were handed on as they were published.
		if (note.r === this.id) return;
		if (note.m.t === 'presence') return this.deliver(note.o, { t: 'presence' });
		if (note.m.t === 'notify') {
			const { user, id } = note.m;
			if (typeof user === 'string' && typeof id === 'string') this.deliver(note.o, { t: 'notify', user, id });
			return;
		}
		const { user, topic, cursor } = note.m;
		if (note.m.t === 'read' && typeof user === 'string' && typeof topic === 'string' && Number.isSafeInteger(cursor)) this.deliver(note.o, { t: 'read', user, topic, cursor });
	}

	/** Hands this fleet's listeners here every event after the newest they were handed, in order. */
	private pull(orgId: string): void {
		if (!this.heard(orgId) || this.pending.has(orgId)) return;
		this.pending.add(orgId);
		void this.queue
			.run(orgId, async () => {
				this.pending.delete(orgId);
				let after = this.last.get(orgId);
				if (after === undefined) return;
				for (;;) {
					const page = await this.log.since(orgId, after, PAGE);
					for (const event of page) {
						// Everyone stopped listening while this read: the next one to listen starts afresh.
						if (!this.last.has(orgId)) return;
						after = event.cursor;
						this.last.set(orgId, after);
						this.deliver(orgId, { t: 'event', event });
					}
					if (page.length < PAGE) return;
				}
			})
			.catch((err) => {
				this.pending.delete(orgId);
				console.error('comms: bus:', (err as Error).message);
			});
	}

	/** Back from a dropped connection: whatever was notified meanwhile was missed, so read every heard fleet. */
	private resync(): void {
		for (const orgId of this.subs.keys()) this.pull(orgId);
	}
}
