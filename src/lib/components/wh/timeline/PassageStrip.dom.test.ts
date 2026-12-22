import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import { taskSummary } from '../../../../../tests/helpers/task-summary';
import { clock } from '$lib/format';
import { taskTimeline } from '$lib/tasktimeline';
import type { PassageStep, TaskSummary, TimelineEntry } from '$lib/types';
import PassageStrip from './PassageStrip.svelte';

const at = (m: number) => new Date(Date.UTC(2026, 10, 10, 12, m)).toISOString();
const step = (key: string, label: string, state: PassageStep['state']): PassageStep => ({
	key,
	label,
	short: label,
	state,
	note: null,
	column: key,
	evidence: [],
	failed: false
});
const KEYS: [string, string][] = [
	['queued', 'Queued'],
	['building', 'Building'],
	['checks', 'Checks'],
	['pr', 'Pull request'],
	['review', 'Your review'],
	['landed', 'Landed']
];
const passage = (current: number, extra: PassageStep[] = []): TaskSummary['passage'] => ({
	track: 'ship',
	steps: [
		...KEYS.map(([k, l], i) =>
			step(k, l, i < current ? 'done' : i === current ? 'current' : 'upcoming')
		),
		...extra
	],
	current,
	basis: '',
	custom: false,
	live: null,
	link: null,
	checks: []
});
const history: TimelineEntry[] = [
	{ at: at(0), kind: 'dispatched', state: null, text: 'Dispatched' },
	{ at: at(30), kind: 'pr-ready', state: null, text: 'https://github.com/o/r/pull/9 ready' },
	{ at: at(50), kind: 'merged', state: null, text: 'https://github.com/o/r/pull/9' }
];

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

function render(task: TaskSummary, onstep: (key: string) => void = () => {}) {
	const stages = taskTimeline({
		steps: task.passage.steps,
		history,
		talk: null,
		shots: [],
		validations: [],
		runs: [],
		preview: null
	});
	app = mount(PassageStrip, { target: document.body, props: { task, stages, onstep } });
	flushSync();
}
const row = (key: string) => document.querySelector<HTMLElement>(`[data-step="${key}"]`)!;

describe('the passage across the top of the Overview', () => {
	it('names every step, with when each was reached, the next one marked', () => {
		render(taskSummary('share', 'needs-review', { passage: passage(4) }));
		expect(
			[...document.querySelectorAll<HTMLElement>('[data-step]')].map((e) => e.dataset.step)
		).toEqual(KEYS.map(([k]) => k));
		expect(row('building').textContent).toContain(clock(at(0)));
		expect(row('review').textContent).toContain(clock(at(30)));
		expect(row('landed').textContent).toContain('next');
		expect(document.querySelector('[data-passage-strip]')?.textContent).toContain(
			'Passage · 5 of 6'
		);
	});

	it('says what the step it is on waits for, and how long the worker has been at it', () => {
		render(
			taskSummary('share', 'needs-review', {
				passage: passage(4),
				attention: { kind: 'review', owner: 'captain', text: 'PR ready', approved: false }
			} as Partial<TaskSummary>)
		);
		expect(row('review').textContent).toContain('needs you');
		unmount(app!);
		render(taskSummary('dark', 'working', { busy: true, passage: passage(1) }));
		expect(row('building').querySelector('.wh-shimmer')?.textContent).toMatch(/^working · /);
	});

	it('brings a reached step into view when picked, and leaves those to come alone', () => {
		const picked: string[] = [];
		render(taskSummary('share', 'working', { passage: passage(2) }), (k) => picked.push(k));
		row('building').querySelector('button')!.click();
		expect(picked).toEqual(['building']);
		expect(row('landed').querySelector('button')!.disabled).toBe(true);
	});

	it('leaves a skipped step out of the count, and ends with the current step’s link', () => {
		const p = passage(5, [step('released', 'Released', 'upcoming')]);
		p.steps[2] = { ...p.steps[2], state: 'skipped' };
		p.link = { label: 'v2.4.0 release notes', url: 'https://example.com/releases/v2.4.0' };
		render(taskSummary('types', 'landed', { passage: p }));
		const strip = document.querySelector('[data-passage-strip]')!;
		expect(strip.textContent).toContain('Passage · 5 of 6');
		expect(row('checks').textContent).toContain('skipped');
		expect(row('landed').textContent).toContain(clock(at(50)));
		expect(row('released').textContent).toContain('next');
		expect(strip.querySelector('a')?.getAttribute('href')).toBe(
			'https://example.com/releases/v2.4.0'
		);
	});
});
