import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommsEvent, CommsRecord } from '../../comms';
import {
	CommsFollower,
	CommsLog,
	CommsTail,
	parseChannelChanged,
	parseChannelMade,
	parseCommsEvent,
	parseCommsHistory,
	parseCommsSnapshot,
	parsePostChanged,
	parseRecord
} from './comms';
import { fleetsRequest, parserFor } from './fleets';

let dir: string;
let log: CommsLog;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-comms-'));
	log = new CommsLog(path.join(dir, 'comms'));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

const event = (cursor: number, over: Partial<CommsEvent> = {}): CommsEvent => ({
	cursor,
	topic: 'room-1',
	kind: 'post',
	at: 1_000 + cursor,
	actor: { id: 'u-2', name: 'Maya Chen', login: 'maya', mate: false },
	body: { text: `message ${cursor}` },
	...over
});
const until = async (f: () => boolean | Promise<boolean>, ms = 2000) => {
	const end = Date.now() + ms;
	while (!(await f())) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 5));
	}
};

describe('what the gateway sends', () => {
	it('keeps an event’s body as it came, and turns away one that is not an event', () => {
		expect(parseCommsEvent(event(5, { clientId: 'abcd1234' }))).toEqual(
			event(5, { clientId: 'abcd1234' })
		);
		expect(parseCommsEvent({ ...event(5), actor: null })).toMatchObject({ actor: null });
		// A post an owner or admin hid keeps its place, without its text.
		expect(parseCommsEvent({ ...event(5), hidden: true })).toMatchObject({
			hidden: true,
			body: {}
		});
		expect(parseCommsEvent({ ...event(5), hidden: 'yes' })).not.toHaveProperty('hidden');
		for (const bad of [
			{ ...event(5), cursor: -1 },
			{ ...event(5), cursor: 1.5 },
			{ ...event(5), topic: '../x' },
			{ ...event(5), kind: '' },
			'event'
		]) {
			expect(parseCommsEvent(bad)).toBeNull();
		}
		// A body past 16 KB is not passed on.
		expect(parseCommsEvent({ ...event(5), body: { text: 'x'.repeat(17_000) } })?.body).toEqual({});
	});

	it('takes a snapshot only with its crew room, and keeps no tasks, machines or projects of anyone', () => {
		const snap = {
			schema: 'fleetyard-comms.v1',
			fleet: { id: 'o-1', slug: 'larkspur', name: 'Larkspur Market', role: 'member' },
			cursor: 9,
			people: [
				{
					id: 'u-2',
					name: 'Maya Chen',
					login: 'maya',
					role: 'member',
					presence: 'heads_down',
					mateAboard: true,
					tasks: 3,
					machines: ['m-1'],
					projects: ['wheelhouse']
				}
			],
			topics: [
				{ id: 'room-1', kind: 'crew_room', title: 'Crew room', state: 'open', lastCursor: 9 }
			],
			events: [event(9)]
		};
		const got = parseCommsSnapshot(snap)!;
		expect(Object.keys(got.people[0]).sort()).toEqual(
			['id', 'login', 'mateAboard', 'name', 'presence', 'role'].sort()
		);
		expect(got.people[0].presence).toBe('heads_down');
		expect(parseCommsSnapshot({ ...snap, topics: [] })).toBeNull();
	});

	it('reads crew chat: channels with their purpose and unread count, deleted posts, history and changes', () => {
		const channel = {
			id: 'ch-ledger',
			kind: 'channel',
			title: 'ledger',
			purpose: 'Money in and out',
			state: 'archived',
			lastCursor: 30,
			read: 20,
			unread: true,
			unreadCount: 4
		};
		const snap = parseCommsSnapshot({
			fleet: { id: 'o-1', slug: 'larkspur', name: 'Larkspur', role: 'member' },
			cursor: 30,
			topics: [{ id: 'room-1', kind: 'crew_room', title: 'Crew room' }, channel],
			events: []
		})!;
		expect(snap.topics.map((t) => [t.kind, t.purpose, t.state, t.unreadCount])).toEqual([
			['crew_room', '', 'open', 0],
			['channel', 'Money in and out', 'archived', 4]
		]);
		// An unread count past what the gateway caps at, or not a count, is read as its cap or none.
		expect(
			parseChannelMade({ topic: { ...channel, unreadCount: 5000 }, event: event(31) })
		).toMatchObject({
			topic: { unreadCount: 999 },
			replay: false
		});
		expect(
			parseChannelMade({ topic: { ...channel, unreadCount: -2 }, event: event(31) })?.topic
				.unreadCount
		).toBe(0);
		// A post its author deleted keeps its place, without its text.
		expect(parseCommsEvent({ ...event(5), deleted: true })).toMatchObject({
			deleted: true,
			body: {}
		});
		expect(
			parseCommsHistory({ topic: channel, events: [event(3), 'x', event(4)], more: true })
		).toMatchObject({
			topic: { id: 'ch-ledger' },
			events: [{ cursor: 3 }, { cursor: 4 }],
			more: true
		});
		expect(parseChannelChanged({ topic: channel, changed: false })).toEqual({
			topic: expect.objectContaining({ id: 'ch-ledger' }),
			changed: false
		});
		// Only a channel is renamed or archived, and a channel is made.
		expect(
			parseChannelChanged({ topic: { ...channel, kind: 'crew_room' }, changed: true })
		).toBeNull();
		expect(
			parseChannelMade({ topic: { ...channel, kind: 'question' }, event: event(31) })
		).toBeNull();
		expect(
			parsePostChanged({ post: { ...event(5), deleted: true }, event: event(6), replay: true })
		).toMatchObject({
			post: { deleted: true },
			event: { cursor: 6 },
			replay: true
		});
		expect(parsePostChanged({ event: event(6) })).toBeNull();
	});

	it('asks the gateway for crew chat only as the contract has it', () => {
		for (const [method, p] of [
			['GET', '/v1/fleets/larkspur/comms/history?topic=ch-ledger'],
			['GET', '/v1/fleets/larkspur/comms/history?topic=ch-ledger&before=40&limit=50'],
			['POST', '/v1/fleets/larkspur/comms/channels'],
			['POST', '/v1/fleets/larkspur/comms/ch-ledger/rename'],
			['POST', '/v1/fleets/larkspur/comms/ch-ledger/archive'],
			['POST', '/v1/fleets/larkspur/comms/edit'],
			['POST', '/v1/fleets/larkspur/comms/delete']
		]) {
			expect(fleetsRequest(method, p), `${method} ${p}`).toBe(true);
			expect(parserFor(method, p), `${method} ${p}`).not.toBeNull();
		}
		for (const [method, p] of [
			['GET', '/v1/fleets/larkspur/comms/history'],
			['GET', '/v1/fleets/larkspur/comms/history?topic=../x'],
			['GET', '/v1/fleets/larkspur/comms/channels'],
			['POST', '/v1/fleets/larkspur/comms/ch-ledger/delete'],
			['POST', '/v1/fleets/larkspur/comms/../rename']
		]) {
			expect(fleetsRequest(method, p), `${method} ${p}`).toBe(false);
		}
	});

	it('asks the gateway for comms only as §6.14 has them', () => {
		for (const [method, p] of [
			['GET', '/v1/fleets/larkspur/comms?after=42'],
			['GET', '/v1/fleets/larkspur/comms?after=42&limit=200'],
			['GET', '/v1/fleets/larkspur/comms/snapshot'],
			['POST', '/v1/fleets/larkspur/comms'],
			['POST', '/v1/fleets/larkspur/comms/read'],
			['POST', '/v1/fleets/larkspur/comms/heads-down']
		]) {
			expect(fleetsRequest(method, p), `${method} ${p}`).toBe(true);
			expect(parserFor(method, p), `${method} ${p}`).not.toBeNull();
		}
		for (const [method, p] of [
			['GET', '/v1/fleets/larkspur/comms?after=x'],
			['POST', '/v1/fleets/larkspur/comms/snapshot'],
			['GET', '/v1/fleets/larkspur/comms/read'],
			['POST', '/v1/fleets/larkspur/comms/t-1/verdict'],
			['POST', '/v1/fleets/../comms']
		]) {
			expect(fleetsRequest(method, p), `${method} ${p}`).toBe(false);
		}
	});
});

describe('a fleet’s log', () => {
	it('answers a catch-up only from where it has every event', async () => {
		await log.append('larkspur', [
			{ t: 'reset', cursor: 10 },
			{ t: 'event', event: event(12) },
			{ t: 'event', event: event(15) },
			{ t: 'event', event: event(15) },
			{ t: 'presence', people: [] }
		]);
		expect(await log.since('larkspur', 10)).toEqual({
			events: [event(12), event(15)],
			cursor: 15,
			more: false,
			snapshotRequired: false
		});
		expect(await log.since('larkspur', 12, 1)).toMatchObject({ cursor: 15, more: false });
		expect(await log.since('larkspur', 10, 1)).toMatchObject({ cursor: 12, more: true });
		expect(await log.since('larkspur', 15)).toMatchObject({ events: [], cursor: 15 });
		// Before it starts, or ahead of it: the gateway is asked instead.
		expect(await log.since('larkspur', 9)).toBeNull();
		expect(await log.since('larkspur', 16)).toBeNull();
		expect(await log.since('nowhere', 0)).toBeNull();
		expect(() => log.file('../etc')).toThrow();
	});

	it('is rewritten with its latest events once it grows, starting where they start', async () => {
		const big = 'x'.repeat(2_000);
		const records: CommsRecord[] = [{ t: 'reset', cursor: 0 }];
		for (let c = 1; c <= 1200; c++)
			records.push({ t: 'event', event: event(c, { body: { text: big } }) });
		await log.append('larkspur', records);
		const v = await log.read('larkspur');
		expect(v.events).toHaveLength(1000);
		expect(v.base).toBe(200);
		expect(v.events[0].cursor).toBe(201);
		expect(await log.since('larkspur', 150)).toBeNull();
		expect((await log.since('larkspur', 200))?.events[0].cursor).toBe(201);
	});

	it('skips a line it cannot read', async () => {
		await log.append('larkspur', [{ t: 'reset', cursor: 1 }]);
		const file = log.file('larkspur');
		await writeFile(file, (await readFile(file, 'utf8')) + '{"t":"event","event":\n{"t":"nope"}\n');
		await log.append('larkspur', [{ t: 'event', event: event(2) }]);
		expect((await log.read('larkspur')).events.map((e) => e.cursor)).toEqual([2]);
		expect(parseRecord({ t: 'status', state: 'asleep' })).toBeNull();
	});
});

describe('following the logs for Wheelhouse’s pages', () => {
	it('passes on what is written after it starts, each event once, even across a rewrite', async () => {
		await log.append('larkspur', [
			{ t: 'reset', cursor: 1 },
			{ t: 'event', event: event(2) }
		]);
		const tail = new CommsTail(log, 60_000);
		const heard: string[] = [];
		const stop = tail.subscribe((fleet, r) =>
			heard.push(`${fleet} ${r.t === 'event' ? r.event.cursor : r.t}`)
		);
		await tail.poll();
		expect(heard).toEqual([]);
		await log.append('larkspur', [
			{ t: 'event', event: event(3) },
			{ t: 'read', topic: 'room-1', cursor: 3 }
		]);
		await log.append('harbour', [{ t: 'reset', cursor: 7 }]);
		await tail.poll();
		expect(heard).toEqual(['harbour reset', 'larkspur 3', 'larkspur read']);
		// The connector rewrote the log (another file in its place), with one more event.
		const file = log.file('larkspur');
		const tmp = `${file}.tmp`;
		await writeFile(
			tmp,
			[
				{ t: 'reset', cursor: 1 },
				{ t: 'event', event: event(2) },
				{ t: 'event', event: event(3) },
				{ t: 'event', event: event(4) }
			]
				.map((r) => JSON.stringify(r) + '\n')
				.join('')
		);
		const { rename } = await import('node:fs/promises');
		await rename(tmp, file);
		await tail.poll();
		expect(heard.slice(3)).toEqual(['larkspur 4']);
		stop();
	});
});

describe('the connector following its fleets (§6.15)', () => {
	let sent: Record<string, unknown>[];
	let on: boolean;
	let follower: CommsFollower;
	const asks = () => sent.filter((m) => m.t === 'comms.since');

	beforeEach(() => {
		sent = [];
		on = true;
		follower = new CommsFollower({
			log,
			switchedOn: () => on,
			snapshotCursor: async () => 50,
			retryMs: 20
		});
		follower.ready((m) => sent.push(m));
	});

	it('starts from a snapshot’s cursor when told to, then pages until caught up', async () => {
		follower.message({ t: 'comms.fleets', fleets: [{ slug: 'larkspur' }, { slug: 'not a slug' }] });
		await until(() => asks().length === 1);
		expect(asks()[0]).toEqual({ t: 'comms.since', fleet: 'larkspur', ref: asks()[0].ref });
		follower.message({
			t: 'comms.batch',
			fleet: 'larkspur',
			ref: asks()[0].ref,
			events: [],
			cursor: 44,
			more: false,
			snapshotRequired: true
		});
		await until(() => asks().length === 2);
		expect(asks()[1]).toMatchObject({ after: 50 });
		follower.message({
			t: 'comms.batch',
			fleet: 'larkspur',
			ref: asks()[1].ref,
			events: [event(51)],
			cursor: 51,
			more: true,
			snapshotRequired: false
		});
		await until(() => asks().length === 3);
		expect(asks()[2]).toMatchObject({ after: 51 });
		// Nothing pushed is kept until it is caught up.
		follower.message({ t: 'comms.event', fleet: 'larkspur', event: event(60) });
		follower.message({
			t: 'comms.batch',
			fleet: 'larkspur',
			ref: asks()[2].ref,
			events: [event(52)],
			cursor: 52,
			more: false,
			snapshotRequired: false
		});
		follower.message({ t: 'comms.event', fleet: 'larkspur', event: event(53) });
		follower.message({ t: 'comms.read', fleet: 'larkspur', topic: 'room-1', cursor: 53 });
		await follower.settled();
		const v = await log.read('larkspur');
		expect(v.base).toBe(50);
		expect(v.events.map((e) => e.cursor)).toEqual([51, 52, 53]);
		expect(v.status).toBe('live');
	});

	it('ignores an answer it did not ask for, and asks again later after a refusal', async () => {
		follower.message({ t: 'comms.fleets', fleets: [{ slug: 'larkspur' }] });
		await until(() => asks().length === 1);
		follower.message({
			t: 'comms.batch',
			fleet: 'larkspur',
			ref: 'someone-else',
			events: [event(9)],
			cursor: 9
		});
		follower.message({
			t: 'comms.batch',
			fleet: 'larkspur',
			ref: asks()[0].ref,
			error: 'rate_limited',
			message: 'slow down'
		});
		await until(() => asks().length === 2);
		await follower.settled();
		expect((await log.read('larkspur')).events).toEqual([]);
	});

	it('stops a fleet that leaves the list, and asks for nothing while Fleet is off', async () => {
		on = false;
		follower.message({ t: 'comms.fleets', fleets: [{ slug: 'larkspur' }] });
		await new Promise((r) => setTimeout(r, 30));
		expect(asks()).toEqual([]);
		on = true;
		follower.resume();
		await until(() => asks().length === 1);
		follower.message({ t: 'comms.fleets', fleets: [] });
		await follower.settled();
		expect((await log.read('larkspur')).status).toBe('off');
		follower.message({ t: 'comms.event', fleet: 'larkspur', event: event(3) });
		await follower.settled();
		expect((await log.read('larkspur')).events).toEqual([]);
	});
});
