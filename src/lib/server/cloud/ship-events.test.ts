import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { FleetsResult } from '../../fleets';
import type { OutgoingShipEvent } from '../../shipevents';
import type { PassageStep, TaskSummary } from '../../types';
import { fleetOf, taskSummary } from '../../../../tests/helpers/task-summary';
import { ShipEvents, ShipEventWatch, type Readiness } from './ship-events';

const PR = 'https://github.com/Acme/lumen/pull/42';
const STEPS = ['Queued', 'Building', 'Validating', 'Pull request', 'Landed'];

const step = (label: string): PassageStep => ({
	key: label.toLowerCase(),
	label,
	short: label,
	state: 'upcoming',
	note: null,
	column: label.toLowerCase(),
	evidence: [],
	failed: false
});

/** A task at a step of a five-step passage. */
function at(
	id: string,
	stepLabel: string,
	status: TaskSummary['status'],
	o: Partial<TaskSummary> = {}
) {
	const t = taskSummary(id, status, o);
	t.passage = { ...t.passage, steps: STEPS.map(step), current: STEPS.indexOf(stepLabel) };
	return t;
}

const watch = () =>
	new ShipEventWatch({ origin: () => 'http://127.0.0.1:4317', now: () => 1_797_000_000_000 });
const kinds = (e: OutgoingShipEvent[]) => e.map((x) => x.kind);

describe('ShipEventWatch', () => {
	it('takes the first view as the baseline: nothing already true is news', () => {
		const w = watch();
		expect(
			w.observe(fleetOf([at('a', 'Building', 'working', { pr: { url: PR, number: 42 } })]))
		).toEqual([]);
		expect(
			w.observe(fleetOf([at('a', 'Building', 'working', { pr: { url: PR, number: 42 } })]))
		).toEqual([]);
	});

	it('tells a task dispatched, each step it reaches, and its PR raised then merged', () => {
		const w = watch();
		w.observe(fleetOf([at('a', 'Queued', 'queued')]));
		const started = w.observe(fleetOf([at('a', 'Building', 'working')]));
		expect(kinds(started)).toEqual(['ship.task.dispatched', 'ship.task.step']);
		expect(started[0].task).toEqual({ id: 'a', title: 'a', project: 'lumen' });
		expect(started[1]).toMatchObject({ step: 'Building', passage: STEPS });
		expect(started[0].id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);

		const raised = w.observe(
			fleetOf([at('a', 'Pull request', 'with-reviewers', { pr: { url: PR, number: 42 } })])
		);
		expect(kinds(raised)).toEqual(['ship.task.step', 'ship.pr.raised']);
		expect(raised[1].pr).toEqual({ url: PR, repo: 'acme/lumen', number: 42, title: 'a' });

		const merged = w.observe(
			fleetOf([
				at('a', 'Landed', 'landed', {
					pr: { url: PR, number: 42 },
					mergedAt: '2026-12-12T10:00:00Z'
				})
			])
		);
		expect(kinds(merged)).toEqual(['ship.task.step', 'ship.pr.merged']);
		// Nothing changed: nothing to tell.
		expect(
			w.observe(
				fleetOf([
					at('a', 'Landed', 'landed', {
						pr: { url: PR, number: 42 },
						mergedAt: '2026-12-12T10:00:00Z'
					})
				])
			)
		).toEqual([]);
	});

	it('tells a new task straight away, but not one first seen already landed', () => {
		const w = watch();
		w.observe(fleetOf([]));
		expect(
			kinds(w.observe(fleetOf([at('b', 'Building', 'working'), at('c', 'Landed', 'landed')])))
		).toEqual(['ship.task.dispatched', 'ship.task.step']);
	});

	it('tells screenshots, a report and a preview as names and links, never the files', () => {
		const w = watch();
		w.observe(fleetOf([at('a', 'Building', 'working')]));
		const got = w.observe(
			fleetOf([
				at('a', 'Building', 'working', {
					shots: [{ name: 'home.png', url: '/api/tasks/a/artifacts/home.png' }],
					hasReport: true,
					preview: { url: 'http://127.0.0.1:5173/members', reportedAt: '2026-12-12T10:00:00Z' }
				})
			])
		);
		expect(kinds(got)).toEqual([
			'ship.screenshot.added',
			'ship.document.added',
			'ship.preview.ready'
		]);
		expect(got.map((e) => e.item)).toEqual([
			{
				name: 'home.png',
				type: 'image/png',
				url: 'http://127.0.0.1:4317/api/tasks/a/artifacts/home.png'
			},
			{ name: 'Report: a', type: 'text/markdown', url: 'http://127.0.0.1:4317/r/a' },
			{ name: 'Preview of a', type: 'text/html', url: 'http://127.0.0.1:5173/members' }
		]);
	});
});

const event = (
	n: number,
	kind: OutgoingShipEvent['kind'] = 'ship.task.step'
): OutgoingShipEvent => ({
	id: `wh_event_${n}`,
	kind,
	at: 1,
	task: { id: 't', title: 'T' }
});

async function sender(
	o: {
		ready?: Readiness | ((current: string | null) => Readiness);
		answers?: FleetsResult<unknown>[];
		now?: () => number;
	} = {}
) {
	const dir = await mkdtemp(path.join(tmpdir(), 'ship-events-'));
	const sent: { slug: string; ids: string[] }[] = [];
	const logged: string[] = [];
	const answers = [...(o.answers ?? [])];
	const events = new ShipEvents(path.join(dir, 'ship-events.json'), {
		ready: async (current) =>
			typeof o.ready === 'function'
				? o.ready(current)
				: (o.ready ?? { ok: true, fleets: ['larkspur'] }),
		send: async (slug, list) => {
			sent.push({ slug, ids: list.map((e) => e.id) });
			return answers.shift() ?? { ok: true, value: { accepted: list.length } };
		},
		log: (m) => logged.push(m),
		now: o.now
	});
	return { events, sent, logged };
}

const down: FleetsResult<unknown> = {
	ok: false,
	status: 0,
	code: null,
	message: 'Fleetyard could not be reached.',
	manage: null
};

describe('ShipEvents', () => {
	it('shares everything until the captain says otherwise, and keeps what they chose', async () => {
		const { events } = await sender();
		expect((await events.settings()).groups).toEqual({
			tasks: true,
			prs: true,
			screenshots: true,
			documents: true,
			previews: true
		});
		await events.save({ on: true, groups: { screenshots: false } });
		const again = new ShipEvents(events.file, {
			ready: async () => ({ ok: false, why: 'x' }),
			send: async () => down
		});
		expect((await again.settings()).groups.screenshots).toBe(false);
		expect((await again.settings()).groups.prs).toBe(true);
	});

	it('sends what is shared in batches of 25, and nothing a switch keeps back', async () => {
		const { events, sent } = await sender();
		await events.save({ groups: { screenshots: false } });
		await events.take([
			...Array.from({ length: 30 }, (_, i) => event(i)),
			event(99, 'ship.screenshot.added')
		]);
		await events.flush();
		events.stop();
		expect(sent.map((s) => s.ids.length)).toEqual([25, 5]);
		expect(sent.flatMap((s) => s.ids)).not.toContain('wh_event_99');
		expect(events.queued).toBe(0);
	});

	it('sends nothing while this Mac is not connected or sharing is off', async () => {
		const off = await sender({
			ready: { ok: false, why: 'This Mac is not connected to a gateway.' }
		});
		await off.events.take([event(1)]);
		await off.events.flush();
		expect(off.sent).toEqual([]);
		expect((await off.events.view()).why).toBe('This Mac is not connected to a gateway.');

		const { events, sent } = await sender();
		await events.save({ on: false });
		await events.take([event(1)]);
		await events.flush();
		expect(sent).toEqual([]);
	});

	it('keeps events when the gateway can’t be reached and sends them on the next try', async () => {
		const { events, sent } = await sender({ answers: [down] });
		await events.take([event(1), event(2)]);
		await events.flush();
		events.stop();
		expect(events.queued).toBe(2);
		expect((await events.view()).lastError).toBe('Fleetyard could not be reached.');
		await events.flush();
		events.stop();
		expect(events.queued).toBe(0);
		expect(sent.map((s) => s.ids)).toEqual([
			['wh_event_1', 'wh_event_2'],
			['wh_event_1', 'wh_event_2']
		]);
	});

	it('drops a batch the gateway refuses outright rather than sending it again', async () => {
		const { events } = await sender({
			answers: [
				{ ok: false, status: 403, code: 'not_entitled', message: 'No comms.', manage: null }
			]
		});
		await events.take([event(1)]);
		await events.flush();
		events.stop();
		expect(events.queued).toBe(0);
	});

	it('asks for the fleet the captain last picked, and remembers it across restarts', async () => {
		const asked: (string | null)[] = [];
		const { events, sent } = await sender({
			ready: (current) => {
				asked.push(current);
				return { ok: true, fleets: current ? [current] : [] };
			}
		});
		await events.take([event(1)]);
		expect(events.queued).toBe(0);
		await events.lookAt('larkspur');
		await events.take([event(2)]);
		await events.flush();
		events.stop();
		expect(sent).toEqual([{ slug: 'larkspur', ids: ['wh_event_2'] }]);
		expect(asked[0]).toBeNull();
		expect(asked.at(-1)).toBe('larkspur');

		const again = new ShipEvents(events.file, {
			ready: async (current) => ({ ok: true, fleets: current ? [current] : [] }),
			send: async () => down
		});
		await again.take([event(3)]);
		again.stop();
		expect(again.queued).toBe(1);
		// Saving the switches keeps the fleet.
		await again.save({ on: true });
		const third = new ShipEvents(events.file, {
			ready: async (current) => ({ ok: false, why: String(current) }),
			send: async () => down
		});
		expect((await third.view()).why).toBe('larkspur');
	});

	it('skips a fleet whose chat is off, says so once, and tries it again a while later', async () => {
		let clock = 1_000_000;
		const off: FleetsResult<unknown> = {
			ok: false,
			status: 403,
			code: 'not_entitled',
			message: 'Fleet chat is off for Test.',
			manage: null
		};
		const { events, sent, logged } = await sender({ answers: [off, off], now: () => clock });
		await events.take([event(1)]);
		await events.flush();
		events.stop();
		expect(events.queued).toBe(0);
		// Skipped now: nothing is queued, sent or logged.
		for (let i = 2; i < 6; i++) {
			await events.take([event(i)]);
			await events.flush();
			events.stop();
		}
		expect(sent).toHaveLength(1);
		expect(logged).toEqual([
			'ship events: not sending to larkspur while it refuses them: Fleet chat is off for Test.'
		]);
		// A while later, one quiet try: still off, still no second line.
		clock += 11 * 60_000;
		await events.take([event(7)]);
		await events.flush();
		events.stop();
		expect(sent).toHaveLength(2);
		expect(logged).toHaveLength(1);
		// Switched on again: the next try after the wait goes through, and stays on.
		clock += 11 * 60_000;
		await events.take([event(8)]);
		await events.flush();
		await events.take([event(9)]);
		await events.flush();
		events.stop();
		expect(sent.slice(2).flatMap((s) => s.ids)).toEqual(['wh_event_8', 'wh_event_9']);
		expect(logged).toHaveLength(1);
	});
});
