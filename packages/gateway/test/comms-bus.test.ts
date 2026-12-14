// Fleet comms between gateway replicas (docs/design.md, "Fleet comms", "Between replicas"): on Postgres
// the bus runs on LISTEN/NOTIFY, and each replica hands its own listeners a fleet's events read from the
// log in cursor order, once each, whatever order the notifications arrive in, and again after a dropped
// listening connection. Reads cross between replicas whole. A fleet's appends run inside the lock the
// database gives them, reading and writing only through it. PGlite stands in for Postgres here: it has
// LISTEN/NOTIFY too.
import crypto from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PgCommsBus, type BusMessage } from '../src/comms/bus.js';
import { CommsStore } from '../src/comms/store.js';
import { migrate, type Db } from '../src/db.js';

let pg: PGlite;
let db: Db & Required<Pick<Db, 'listen'>>;
/** What the database's listen was last told to call once it is back from a drop. */
let reconnected: (() => void) | undefined;
let store: CommsStore;
let orgId: string;
let room: string;

beforeAll(async () => {
	pg = new PGlite(undefined, { parsers: { 20: (v: string) => Number(v) } });
	db = {
		query: async (sql, params) => (await pg.query(sql, params as unknown[])).rows as never[],
		exec: async (sql) => void (await pg.exec(sql)),
		close: () => pg.close(),
		listen: async (channel, fn, onReconnect) => {
			reconnected = onReconnect;
			const stop = await pg.listen(channel, fn);
			return () => stop();
		}
	};
	await migrate(db);
	store = new CommsStore(db);
	orgId = crypto.randomUUID();
	await db.query("insert into organizations (id, slug, name, kind, created_at) values ($1, 'harbor-vale', 'Harbor & Vale', 'company', 0)", [orgId]);
	room = (await store.crewRoom(orgId)).id;
}, 30_000);

afterAll(async () => {
	await db?.close();
});

/** A listener's messages, as they arrived. */
function listen(bus: PgCommsBus) {
	const heard: BusMessage[] = [];
	const stop = bus.subscribe(orgId, (m) => heard.push(m));
	return { heard, stop, cursors: () => heard.flatMap((m) => (m.t === 'event' ? [m.event.cursor] : [])) };
}

const post = async (text: string) => (await store.append(orgId, { topicId: room, kind: 'post', actor: null, body: { text } }))!.event;

describe('the bus between replicas', () => {
	it('hands every replica’s listeners each event once, in cursor order', async () => {
		const a = new PgCommsBus(db, store);
		const b = new PgCommsBus(db, store);
		await a.start();
		await b.start();
		// Replica A appends.
		store.onEvent = (e) => a.publish(e.org_id, { t: 'event', event: e });
		try {
			const onA = listen(a);
			const onB = listen(b);
			await a.ready(orgId);
			await b.ready(orgId);
			const sent = [await post('one'), await post('two'), await post('three')].map((e) => e.cursor);
			await vi.waitFor(() => expect(onB.cursors()).toEqual(sent));
			await vi.waitFor(() => expect(onA.cursors()).toEqual(sent));
			// Nothing arrives twice once everyone has had their say.
			await new Promise((r) => setTimeout(r, 50));
			expect(onB.cursors()).toEqual(sent);
			expect(onA.cursors()).toEqual(sent);
			onA.stop();
			onB.stop();
		} finally {
			store.onEvent = undefined;
			await a.close();
			await b.close();
		}
	});

	it('reads the log, not the notifications: a later cursor heard first still brings the earlier one, first', async () => {
		const b = new PgCommsBus(db, store);
		await b.start();
		try {
			const onB = listen(b);
			await b.ready(orgId);
			// Two appends whose notifications haven't come yet; only the second one's arrives.
			const first = await post('crossed one');
			const second = await post('crossed two');
			await db.query('select pg_notify($1, $2)', ['fleet_comms', JSON.stringify({ r: 'another-replica', o: orgId, m: { t: 'event', c: second.cursor } })]);
			await vi.waitFor(() => expect(onB.cursors()).toEqual([first.cursor, second.cursor]));
			// The first one's notification, late, brings nothing new.
			await db.query('select pg_notify($1, $2)', ['fleet_comms', JSON.stringify({ r: 'another-replica', o: orgId, m: { t: 'event', c: first.cursor } })]);
			await new Promise((r) => setTimeout(r, 50));
			expect(onB.cursors()).toEqual([first.cursor, second.cursor]);
			onB.stop();
		} finally {
			await b.close();
		}
	});

	it('catches up every heard fleet after its listening connection drops', async () => {
		const b = new PgCommsBus(db, store);
		await b.start();
		try {
			const onB = listen(b);
			await b.ready(orgId);
			const missed = await post('while the connection was down');
			expect(onB.cursors()).toEqual([]);
			reconnected!();
			await vi.waitFor(() => expect(onB.cursors()).toEqual([missed.cursor]));
			onB.stop();
		} finally {
			await b.close();
		}
	});

	it('carries reads and presence to the other replicas, and hands its own once', async () => {
		const a = new PgCommsBus(db, store);
		const b = new PgCommsBus(db, store);
		await a.start();
		await b.start();
		try {
			const onA = listen(a);
			const onB = listen(b);
			a.publish(orgId, { t: 'read', user: 'u-1', topic: room, cursor: 7 });
			a.publish(orgId, { t: 'presence' });
			await vi.waitFor(() => expect(onB.heard).toEqual([{ t: 'read', user: 'u-1', topic: room, cursor: 7 }, { t: 'presence' }]));
			await new Promise((r) => setTimeout(r, 50));
			expect(onA.heard).toEqual([{ t: 'read', user: 'u-1', topic: room, cursor: 7 }, { t: 'presence' }]);
			// A notification that isn't one of the bus's is ignored.
			await db.query('select pg_notify($1, $2)', ['fleet_comms', 'not json']);
			await db.query('select pg_notify($1, $2)', ['fleet_comms', JSON.stringify({ r: 'x', o: 'not-a-fleet', m: { t: 'presence' } })]);
			await new Promise((r) => setTimeout(r, 50));
			expect(onB.heard).toHaveLength(2);
			onA.stop();
			onB.stop();
		} finally {
			await a.close();
			await b.close();
		}
	});
});

describe('a fleet’s appends under the database’s lock', () => {
	it('reads and writes only through the lock, and tells of each event once it has committed', async () => {
		let locked = false;
		const keys: string[] = [];
		const told: number[] = [];
		const guarded: Db = {
			query: (sql, params) => {
				if (locked) throw new Error(`queried outside the lock: ${sql}`);
				return db.query(sql, params);
			},
			exec: (sql) => db.exec(sql),
			close: async () => {},
			locked: async (key, fn) => {
				keys.push(key);
				locked = true;
				try {
					return await fn({ query: (sql, params) => db.query(sql, params), exec: (sql) => db.exec(sql), close: async () => {} });
				} finally {
					locked = false;
				}
			}
		};
		const s = new CommsStore(guarded);
		s.onEvent = (e) => {
			expect(locked).toBe(false);
			told.push(e.cursor);
		};
		const opened = await s.open(orgId, { kind: 'question', title: 'Where do the staging certs live?', by: null });
		const reply = (await s.append(orgId, { topicId: opened.topic.id, kind: 'post', actor: null, body: { text: 'In the vault.' } }))!;
		const hid = (await s.hide(orgId, reply.event.cursor, (await s.db.query<{ id: string }>("insert into users (id, name, webauthn_user_id, created_at) values (gen_random_uuid(), 'Ann', 'w-ann', 0) returning id"))[0]!.id))!;
		expect(hid.post.hidden_at).not.toBeNull();
		await s.setState(orgId, opened.topic.id, 'closed', null);
		expect(keys.every((k) => k === `fleet_comms:${orgId}`)).toBe(true);
		expect(keys).toHaveLength(4);
		expect(told).toEqual([opened.event.cursor, reply.event.cursor, hid.event.cursor, told.at(-1)]);
		expect(told).toEqual([...told].sort((x, y) => x - y));
	});
});
