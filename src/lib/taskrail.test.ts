import { describe, expect, it } from 'vitest';
import { optionsFor, type InboxCard } from '$lib/inbox';
import { deckOf } from '$lib/ondeck';
import type { PassageStep, TaskSummary } from '$lib/types';
import { prGreen, question, taskSummary } from '../../tests/helpers/task-summary';
import { railCardOf, railOrder, segments, stepOn, taskRail } from './taskrail';

const NOW = Date.parse('2026-10-27T10:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const card = (o: Partial<InboxCard>): InboxCard => ({
	id: 'x:captain-hold',
	taskId: 'x',
	taskTitle: 'x',
	projectId: 'lumen',
	kind: 'hold',
	key: 'captain-hold',
	question: 'Which onboarding should ship?',
	title: 'Which onboarding should ship?',
	origin: null,
	following: null,
	askedAt: minsAgo(12),
	owner: 'captain',
	evidence: {
		text: null,
		report: null,
		findings: [],
		file: null,
		pr: null,
		preview: null,
		previewTask: null,
		board: null,
		checks: null,
		screenshots: [],
		docs: []
	},
	options: optionsFor('hold'),
	recommendation: null,
	choices: null,
	sent: null,
	...o
});

const step = (key: string, state: PassageStep['state']): PassageStep => ({
	key: key as PassageStep['key'],
	label: key[0].toUpperCase() + key.slice(1),
	short: key,
	state,
	note: null,
	column: key,
	evidence: [],
	failed: false
});

/** A ship passage at `at` (an index into queued, building, checks, pr, landed). */
const passage = (at: number): TaskSummary['passage'] => ({
	track: 'ship',
	steps: ['queued', 'building', 'checks', 'pr', 'landed'].map((k, i) =>
		step(k, i < at ? 'done' : i === at ? 'current' : 'upcoming')
	),
	current: at,
	basis: '',
	custom: false,
	live: null,
	link: null,
	checks: []
});

const rail = (tasks: TaskSummary[], cards: InboxCard[] = []) =>
	taskRail(deckOf(tasks, NOW, { shown: cards, all: cards }), tasks);

describe('taskRail', () => {
	it('puts stuck work first, then the captain’s calls, then what else waits on them', () => {
		const stuck = taskSummary('search', 'blocked', { passage: passage(1) });
		const review = prGreen('share');
		const held = question('onboarding');
		const working = taskSummary('dark', 'working', { busy: true, passage: passage(1) });
		const r = rail(
			[working, review, held, stuck],
			[card({ id: 'onboarding:captain-hold', taskId: 'onboarding' })]
		);
		expect(r.needs.map((e) => e.key)).toEqual(['task:search', 'task:onboarding', 'task:share']);
		expect(r.under.map((e) => e.key)).toEqual(['task:dark']);
		expect(r.counts).toEqual({ waiting: 2, stuck: 1, under: 1, landed: 0 });
	});

	it('flags each card by what it waits on, and how it is moving', () => {
		const r = rail(
			[
				taskSummary('search', 'blocked'),
				prGreen('share'),
				taskSummary('dark', 'working', { busy: true }),
				taskSummary('quiet', 'working')
			],
			[card({ id: 'share:merge-pr', taskId: 'share', kind: 'merge', key: 'merge-pr' })]
		);
		const flags = Object.fromEntries(
			railOrder(r).map((e) => [e.key, e.kind === 'task' ? e.flag : null])
		);
		expect(flags['task:search']).toEqual({ label: 'Stuck', tone: 'danger' });
		expect(flags['task:share']).toEqual({ label: 'Merge?', tone: 'call' });
		expect(flags['task:dark']).toEqual({ label: 'Working', tone: 'busy' });
		expect(flags['task:quiet']).toEqual({ label: 'Idle', tone: 'muted' });
	});

	it('carries a task’s call on its card, with the call’s question as its line', () => {
		const r = rail(
			[question('onboarding')],
			[card({ id: 'onboarding:captain-hold', taskId: 'onboarding', title: 'Tour or page?' })]
		);
		const [e] = r.needs;
		expect(e.kind).toBe('task');
		if (e.kind !== 'task') return;
		expect(e.call?.id).toBe('onboarding:captain-hold');
		expect(e.line).toBe('Tour or page?');
		expect(e.at).toBe(minsAgo(12));
	});

	it('says a call’s question when its title is only its task’s name', () => {
		const r = rail(
			[question('onboarding')],
			[
				card({
					id: 'onboarding:captain-hold',
					taskId: 'onboarding',
					title: 'lumen: onboarding',
					question: 'Tour or page?'
				})
			]
		);
		const [e] = r.needs;
		expect(e.kind === 'task' && e.line).toBe('Tour or page?');
	});

	it('gives a call about no task in the fleet a card of its own', () => {
		const r = rail(
			[],
			[card({ id: 'docket-mate:open-1', taskId: 'docket-mate', kind: 'decision' })]
		);
		expect(r.needs.map((e) => [e.kind, e.key])).toEqual([['call', 'call:docket-mate:open-1']]);
		expect(r.counts.waiting).toBe(1);
	});

	it('keeps landed and queued work apart, out of the keyboard order', () => {
		const landed = taskSummary('zip', 'landed', { mergedAt: minsAgo(30) });
		const queued = taskSummary('later', 'queued');
		const r = rail([landed, queued]);
		expect(r.landed.map((e) => e.key)).toEqual(['task:zip']);
		expect(r.queued.map((e) => e.key)).toEqual(['task:later']);
		expect(railOrder(r)).toEqual([]);
	});
});

describe('segments', () => {
	it('marks the steps done, the one now, and those still to come', () => {
		const t = taskSummary('dark', 'working', { passage: passage(2) });
		expect(segments(t).map((s) => s.state)).toEqual(['done', 'done', 'now', 'next', 'next']);
	});

	it('leaves skipped steps out, and draws landed work done throughout', () => {
		const p = passage(4);
		p.steps[2] = { ...p.steps[2], state: 'skipped' };
		const t = taskSummary('zip', 'landed', { passage: p });
		expect(segments(t).map((s) => [s.key, s.state])).toEqual([
			['queued', 'done'],
			['building', 'done'],
			['pr', 'done'],
			['landed', 'done']
		]);
	});
});

describe('stepOn', () => {
	it('is the step under way', () => {
		const t = taskSummary('dark', 'working', { passage: passage(2) });
		expect(segments(t)[stepOn(segments(t))].key).toBe('checks');
	});

	it('is Landed for landed work whose passage goes on to a release, not the release', () => {
		const p = passage(4);
		p.steps.push(step('released', 'upcoming'));
		const t = taskSummary('zip', 'landed', { passage: p });
		const segs = segments(t);
		expect(segs.map((s) => s.state)).toEqual(['done', 'done', 'done', 'done', 'done', 'next']);
		expect(segs[stepOn(segs)].key).toBe('landed');
	});

	it('is the last step once landed work has gone all the way', () => {
		const t = taskSummary('zip', 'landed', { passage: passage(4) });
		expect(segments(t)[stepOn(segments(t))].key).toBe('landed');
	});

	it('is nowhere without steps', () => {
		expect(stepOn([])).toBe(-1);
	});
});

describe('a piece of work on the rail', () => {
	// With pieces of work on (Settings → Experimental).
	const work = (tasks: TaskSummary[], cards: InboxCard[] = []) =>
		taskRail(deckOf(tasks, NOW, { shown: cards, all: cards }), tasks, true);
	// A build, the call it raised (asked in a hold of its own), and a call answered earlier.
	const build = taskSummary('entries', 'working', {
		busy: true,
		passage: passage(1),
		shortTitle: 'Little Log: entries not shared - fix',
		since: '2026-10-27T06:00:00Z'
	});
	const hold = (id: string, origin: string, since: string) =>
		taskSummary(id, 'needs-decision', {
			kind: 'captain',
			origin,
			since,
			shortTitle: `Decide ${id}?`,
			attention: { kind: 'decision', owner: 'captain', text: `Decide ${id}?`, url: null }
		});
	const answered = taskSummary('entries-pin', 'landed', {
		kind: 'captain',
		origin: 'entries',
		since: '2026-10-27T07:00:00Z',
		shortTitle: 'Merge the image-pinning fix?',
		mergedAt: minsAgo(60)
	});
	const callOn = (id: string) =>
		card({ id: `${id}:captain-hold`, taskId: id, key: id, origin: 'entries' });

	it('is one card in Needs you, with its parts and the answered call folded in', () => {
		const go = hold('entries-go', 'entries', '2026-10-27T08:00:00Z');
		const other = taskSummary('dark', 'working', { busy: true });
		const r = work([build, go, answered, other], [callOn('entries-go')]);
		expect(r.needs.map((e) => e.key)).toEqual(['work:entries']);
		expect(r.under.map((e) => e.key)).toEqual(['task:dark']);
		expect(r.landed).toEqual([]);
		const [e] = r.needs;
		if (e.kind !== 'task' || !e.work) throw new Error('expected a piece of work');
		expect(e.task.id).toBe('entries-go');
		expect(e.flag).toEqual({ label: 'Your call', tone: 'call' });
		expect(e.work.title).toBe('Entries not shared');
		expect(e.work.current.id).toBe('entries');
		expect(e.work.parts.map((p) => [p.kind, p.id, p.flag.label])).toEqual([
			['build', 'entries', 'Working'],
			['decision', 'entries-pin', 'You decided'],
			['decision', 'entries-go', 'Your call']
		]);
		expect(r.counts).toEqual({ waiting: 1, stuck: 0, under: 1, landed: 0 });
		// Each part keeps its own card, for the focus header.
		expect(railCardOf(r, 'entries')?.flag.label).toBe('Working');
		expect(railCardOf(r, 'entries-go')?.call?.id).toBe('entries-go:captain-hold');
	});

	it('leaves every task a card of its own while pieces of work are off', () => {
		const go = hold('entries-go', 'entries', '2026-10-27T08:00:00Z');
		const r = rail([build, go, answered], [callOn('entries-go')]);
		expect(r.needs.map((e) => e.key)).toEqual(['task:entries-go']);
		expect(r.under.map((e) => e.key)).toEqual(['task:entries']);
		expect(r.landed.map((e) => e.key)).toEqual(['task:entries-pin']);
		expect([...r.needs, ...r.under, ...r.landed].some((e) => e.kind === 'task' && e.work)).toBe(
			false
		);
	});

	it('says how many calls are open when there are several', () => {
		const r = work(
			[
				build,
				hold('entries-go', 'entries', '2026-10-27T08:00:00Z'),
				hold('entries-sync', 'entries', '2026-10-27T09:00:00Z')
			],
			[callOn('entries-go'), callOn('entries-sync')]
		);
		expect(r.needs).toHaveLength(1);
		const [e] = r.needs;
		expect(e.kind === 'task' && e.flag).toEqual({ label: '2 calls', tone: 'call' });
		expect(e.kind === 'task' && e.work?.calls).toBe(2);
		expect(r.counts.waiting).toBe(2);
	});

	it('follows a follow-up of a follow-up to the same card, under way while one is at work', () => {
		const done = taskSummary('entries', 'landed', {
			passage: passage(4),
			pr: { url: 'https://github.com/o/r/pull/5', number: 5 },
			mergedAt: minsAgo(120),
			since: '2026-10-27T06:00:00Z'
		});
		const again = taskSummary('entries-b', 'working', {
			origin: 'entries',
			busy: true,
			passage: passage(1),
			since: '2026-10-27T08:00:00Z'
		});
		const third = taskSummary('entries-c', 'queued', {
			origin: 'entries-b',
			since: '2026-10-27T09:00:00Z'
		});
		const r = work([done, again, third]);
		expect(r.under.map((e) => e.key)).toEqual(['work:entries']);
		expect(r.landed).toEqual([]);
		expect(r.queued).toEqual([]);
		const [e] = r.under;
		expect(e.work?.parts.map((p) => [p.kind, p.flag.label])).toEqual([
			['build', 'Merged #5'],
			['follow-up', 'Working'],
			['follow-up', 'Queued']
		]);
		expect(e.work?.current.id).toBe('entries-b');
	});

	it('lands as one card once every part has, and leaves a task with no origin alone', () => {
		const done = taskSummary('entries', 'landed', { mergedAt: minsAgo(120) });
		const r = work([done, answered, taskSummary('alone', 'landed', { mergedAt: minsAgo(30) })]);
		expect(r.landed.map((e) => e.key).sort()).toEqual(['task:alone', 'work:entries']);
		expect(r.landed.find((e) => e.key === 'task:alone')?.work).toBeUndefined();
		expect(r.counts.landed).toBe(2);
	});
});
