import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { optionsFor, type InboxCard } from '$lib/inbox';
import { deckOf } from '$lib/ondeck';
import { projectLabels } from '$lib/projectnames';
import { taskRail } from '$lib/taskrail';
import type { TaskSummary } from '$lib/types';
import { prGreen, question, taskSummary } from '../../../../tests/helpers/task-summary';
import TaskRail from './TaskRail.svelte';

const NOW = Date.parse('2026-10-27T10:00:00Z');
const minsAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const call = (o: Partial<InboxCard>): InboxCard => ({
	id: 'onboarding:captain-hold',
	taskId: 'onboarding',
	taskTitle: 'lumen: onboarding',
	projectId: 'lumen',
	kind: 'hold',
	key: 'captain-hold',
	question: 'Tour or welcome page?',
	title: 'Tour or welcome page?',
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

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

function draw(
	tasks: TaskSummary[],
	cards: InboxCard[],
	focused: string | null = null,
	health: { open: number } | null = null,
	healthActive = false,
	grouped = false
) {
	const onFocus = vi.fn();
	const onCall = vi.fn();
	const onHealth = vi.fn();
	app = mount(TaskRail, {
		target: document.body,
		props: {
			rail: taskRail(deckOf(tasks, NOW, { shown: cards, all: cards }), tasks, grouped),
			labels: projectLabels([
				{ id: 'lumen', name: 'lumen' },
				{ id: 'atlas', name: 'atlas' }
			]),
			now: NOW,
			focused,
			onFocus,
			onCall,
			health,
			healthActive,
			onHealth
		}
	});
	flushSync();
	return { onFocus, onCall, onHealth };
}

const card = (key: string) =>
	document.querySelector<HTMLButtonElement>(`[data-rail-card="${CSS.escape(key)}"]`)!;
const section = (id: string) =>
	[...document.querySelectorAll(`[data-rail-section="${id}"] [data-rail-card]`)].map(
		(c) => (c as HTMLElement).dataset.railCard
	);

describe('the task rail', () => {
	const fleet = () => [
		taskSummary('search', 'blocked', { projectId: 'atlas', shortTitle: 'Instant search' }),
		{ ...prGreen('share'), shortTitle: 'Shareable links' },
		{ ...question('onboarding'), shortTitle: 'New-user onboarding' },
		taskSummary('dark', 'working', { busy: true, shortTitle: 'Dark mode' }),
		taskSummary('zip', 'landed', { mergedAt: minsAgo(30), shortTitle: 'Zip export' })
	];

	it('shows every task in play under Needs you and Under way, each with its state', () => {
		draw(fleet(), [call({})]);
		expect(section('needs')).toEqual(['task:search', 'task:onboarding', 'task:share']);
		expect(section('under')).toEqual(['task:dark']);
		expect(card('task:search').dataset.flag).toBe('danger');
		expect(card('task:search').textContent).toContain('Stuck');
		expect(card('task:onboarding').textContent).toContain('Your call');
		// What it asks is its tooltip; its icon is the call's flag.
		expect(card('task:onboarding').title).toContain('Tour or welcome page?');
		expect(card('task:onboarding').querySelector('[data-icon]')!.getAttribute('data-icon')).toBe(
			'flag'
		);
		expect(card('task:dark').querySelector('[data-icon]')!.getAttribute('data-icon')).toBe(
			'sailing'
		);
		expect(card('task:share').dataset.flag).toBe('call');
		expect(card('task:dark').textContent).toContain('Working');
		expect(document.querySelector('[data-rail-counts]')!.textContent).toBe(
			'2 wait on you·1 stuck·1 under way·1 landed'
		);
	});

	it('folds landed work until asked', () => {
		draw(fleet(), []);
		expect(section('landed')).toEqual([]);
		document.querySelector<HTMLButtonElement>('[data-rail-section="landed"] button')!.click();
		flushSync();
		expect(section('landed')).toEqual(['task:zip']);
	});

	it('focuses the chat on a task, marks it, and goes back to all of it', () => {
		const { onFocus } = draw(fleet(), [], 'dark');
		expect(card('task:dark').getAttribute('aria-current')).toBe('true');
		expect(card('all').getAttribute('aria-current')).toBeNull();
		card('task:share').click();
		expect(onFocus).toHaveBeenLastCalledWith('share');
		card('task:dark').click();
		expect(onFocus).toHaveBeenLastCalledWith(null);
		card('all').click();
		expect(onFocus).toHaveBeenLastCalledWith(null);
	});

	it('brings a call about no task in the fleet into the chat', () => {
		const lone = call({ id: 'docket-mate:open-1', taskId: 'docket-mate', kind: 'decision' });
		const { onCall } = draw([], [lone]);
		card('call:docket-mate:open-1').click();
		expect(onCall).toHaveBeenCalledWith(lone);
	});

	it('lists the Health thread while Soundings is on, with its open findings', () => {
		draw([], [], null, null);
		expect(document.querySelector('[data-rail-card="health"]')).toBeNull();
		unmount(app!);
		const { onHealth } = draw([], [], null, { open: 2 }, true);
		expect(card('health').textContent).toContain('2 open findings');
		expect(card('health').getAttribute('aria-current')).toBe('true');
		expect(card('all').getAttribute('aria-current')).toBeNull();
		card('health').click();
		expect(onHealth).toHaveBeenCalled();
	});
});

describe('New task on the rail', () => {
	it('starts a conversation under All conversation, and lists each open one with its draft', () => {
		const onNewTask = vi.fn();
		const onSpec = vi.fn();
		app = mount(TaskRail, {
			target: document.body,
			props: {
				rail: taskRail(deckOf([], NOW, { shown: [], all: [] }), []),
				labels: projectLabels([{ id: 'lumen', name: 'lumen' }]),
				now: NOW,
				onFocus: vi.fn(),
				onCall: vi.fn(),
				specs: [
					{
						id: 'spec-abc123',
						title: 'Offline Logbook',
						project: null,
						createdAt: minsAgo(5),
						filled: 2,
						open: 1,
						ready: false,
						state: null
					},
					{
						id: 'spec-def456',
						title: 'Invoice export',
						project: 'lumen',
						createdAt: minsAgo(50),
						filled: 5,
						open: 0,
						ready: true,
						state: null
					}
				],
				specActive: 'spec-abc123',
				onSpec,
				onNewTask
			}
		});
		flushSync();
		const order = [...document.querySelectorAll('[data-rail-card]')].map(
			(c) => (c as HTMLElement).dataset.railCard
		);
		expect(order.slice(0, 4)).toEqual(['all', 'new-task', 'spec:spec-abc123', 'spec:spec-def456']);
		expect(card('all').getAttribute('aria-current')).toBeNull();
		expect(card('spec:spec-abc123').getAttribute('aria-current')).toBe('true');
		expect(card('spec:spec-abc123').textContent).toContain('Draft 2/5');
		expect(card('spec:spec-abc123').textContent).toContain('no project');
		expect(card('spec:spec-def456').textContent).toContain('Ready to create');
		card('new-task').click();
		card('spec:spec-def456').click();
		expect(onNewTask).toHaveBeenCalledOnce();
		expect(onSpec).toHaveBeenCalledWith('spec-def456');
	});
});

describe('Fleet rows on the rail', () => {
	it('crosses off a sender’s open notifications from its row, without opening the thread', async () => {
		const { parseNotification, senderRows, byTask, fleetSummary } =
			await import('$lib/notifications');
		const n = parseNotification(
			{
				id: 'ntf_railx000001',
				seq: 1,
				kind: 'question',
				title: 'Which bucket?',
				body: '',
				source: {
					type: 'ship',
					member: { id: 'u1', name: 'Sam Lee', login: 'sam' },
					ship: { id: 'm1', name: 'sam-linux' },
					via: 'manual'
				},
				about: {},
				to: { fleet: true },
				actions: [],
				at: NOW - 60_000,
				expiresAt: null,
				state: 'open',
				stateAt: NOW - 60_000,
				task: null
			},
			'acme'
		)!;
		const onFleet = vi.fn();
		const onDismissFleet = vi.fn();
		app = mount(TaskRail, {
			target: document.body,
			props: {
				rail: taskRail(deckOf([], NOW, { shown: [], all: [] }), []),
				labels: projectLabels([]),
				now: NOW,
				onFocus: vi.fn(),
				onCall: vi.fn(),
				fleet: {
					...fleetSummary([n], NOW),
					senders: senderRows([n], NOW),
					byTask: byTask([n], NOW),
					list: [n]
				},
				onFleet,
				onDismissFleet
			}
		});
		flushSync();
		document
			.querySelector<HTMLButtonElement>('[aria-label="Dismiss the notification from Sam"]')!
			.click();
		expect(onDismissFleet).toHaveBeenCalledWith([n], 'Sam: Which bucket?');
		expect(onFleet).not.toHaveBeenCalled();
	});
});

describe('a piece of work on the rail', () => {
	const work = () => [
		taskSummary('kit', 'working', {
			busy: true,
			kind: 'scout',
			track: 'scout',
			shortTitle: 'Launch campaign kit (reel, ads)',
			since: '2026-10-27T06:00:00Z'
		}),
		{
			...question('kit-review'),
			kind: 'captain',
			origin: 'kit',
			shortTitle: 'Launch campaign kit: approve or send notes?',
			since: '2026-10-27T07:00:00Z'
		},
		taskSummary('kit-rework', 'working', {
			origin: 'kit-review',
			projectId: 'atlas',
			shortTitle: 'Launch kit: steadier, wider videos',
			since: '2026-10-27T08:00:00Z'
		})
	];
	const review = call({ id: 'kit-review:captain-hold', taskId: 'kit-review', origin: 'kit' });

	it('draws one row with its parts under it, each focusing the same conversation', () => {
		const { onFocus } = draw(work(), [review], null, null, false, true);
		expect(section('needs')).toEqual([
			'work:kit',
			'part:kit',
			'part:kit-review',
			'part:kit-rework'
		]);
		expect(section('under')).toEqual([]);
		const row = card('work:kit');
		expect(row.textContent).toContain('Launch campaign kit');
		expect(row.textContent).toContain('3 parts');
		expect(row.textContent).toContain('Your call');
		expect(row.textContent).toContain('lumen');
		expect(row.textContent).toContain('atlas');
		const parts = [...document.querySelectorAll<HTMLElement>('[data-rail-part]')];
		expect(parts.map((p) => p.querySelector('.rail-part-kind')!.textContent)).toEqual([
			'Scout',
			'Decision',
			'Follow-up'
		]);
		expect(parts[2].textContent).toContain('Steadier, wider videos');
		parts[2].click();
		expect(onFocus).toHaveBeenLastCalledWith('kit-rework');
		row.click();
		expect(onFocus).toHaveBeenLastCalledWith('kit-review');
	});

	it('draws each part as a row of its own while pieces of work are off', () => {
		draw(work(), [review]);
		expect(document.querySelector('[data-rail-part]')).toBeNull();
		expect(section('needs')).toEqual(['task:kit-review']);
		expect(section('under').sort()).toEqual(['task:kit', 'task:kit-rework']);
	});

	it('marks the row and the part focused, and folds the parts away when asked', () => {
		draw(work(), [review], 'kit-rework', null, false, true);
		expect(card('work:kit').getAttribute('aria-current')).toBe('true');
		expect(card('part:kit-rework').getAttribute('aria-current')).toBe('true');
		expect(card('part:kit').getAttribute('aria-current')).toBeNull();
		document.querySelector<HTMLButtonElement>('[data-rail-parts-toggle]')!.click();
		flushSync();
		expect(document.querySelector('[data-rail-part]')).toBeNull();
	});
});
