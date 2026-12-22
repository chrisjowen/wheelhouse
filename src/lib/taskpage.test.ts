import { describe, expect, it } from 'vitest';
import {
	focusTabs,
	MERGED_TABS,
	panelTabs,
	pickTab,
	stepGist,
	taskTabs,
	underWay
} from './taskpage';
import type { PassageStep, TaskEvidence, TaskSummary } from './types';

const step = (o: Partial<PassageStep> = {}): PassageStep => ({
	key: 'build',
	label: 'Building',
	short: 'Build',
	state: 'done',
	note: null,
	column: 'build',
	evidence: [],
	failed: false,
	...o
});

const task = (o: Partial<TaskSummary> = {}) => ({ pr: null, ...o }) as TaskSummary;

const NONE = { available: false as const, reason: 'none' };
const ev = (o: Partial<TaskEvidence> = {}): TaskEvidence => ({
	files: NONE,
	pr: NONE,
	report: NONE,
	screenshots: NONE,
	preview: NONE,
	decisions: [],
	validation: NONE,
	...o
});
const seen = <T>(value: T) => ({ available: true as const, value, source: 's', observedAt: null });

describe('task page tabs', () => {
	const base = { preview: false, shots: 0, files: 0, docs: 0, plugins: [] };

	it('lists the Overview and Chat first, Live preview only while one is reported, then plugins', () => {
		expect(taskTabs(base).map((t) => t.id)).toEqual([
			'timeline',
			'chat',
			'changes',
			'docs',
			'screenshots'
		]);
		const all = taskTabs({
			preview: true,
			shots: 3,
			files: 7,
			docs: 2,
			plugins: [{ key: 'project-links/links', title: 'Links' }]
		});
		expect(all.map((t) => t.id)).toEqual([
			'timeline',
			'chat',
			'preview',
			'changes',
			'docs',
			'screenshots',
			'plugin:project-links/links'
		]);
		expect(all.map((t) => t.count ?? null)).toEqual([null, null, null, 7, 2, 3, null]);
		expect(all.find((t) => t.id === 'plugin:project-links/links')?.label).toBe('Links');
	});

	it('opens on the Overview (the Timeline’s id, so its links still work), before Chat', () => {
		expect(taskTabs(base)[0]).toEqual({ id: 'timeline', label: 'Overview' });
		expect(pickTab(null, taskTabs(base))).toBe('timeline');
		expect(pickTab('chat', taskTabs(base))).toBe('chat');
	});

	it('opens the asked-for tab when the page has it, else the Overview', () => {
		const tabs = taskTabs(base);
		expect(pickTab('docs', tabs)).toBe('docs');
		// A preview tab link for a task whose preview has gone falls back to the page's own tab.
		expect(pickTab('preview', tabs)).toBe('timeline');
	});

	it('sends the tabs merged into the Overview there, the conversation’s and checks’ to their part', () => {
		const tabs = taskTabs(base);
		for (const old of ['stages', 'talk', 'checks', 'log', 'overview', 'passage']) {
			expect(pickTab(old, tabs)).toBe('timeline');
		}
		expect(MERGED_TABS.talk).toEqual({ strand: 'talk' });
		expect(MERGED_TABS.checks).toEqual({ anchor: 'checks' });
	});
});

describe("the focused task's tabs", () => {
	const views = taskTabs({
		preview: true,
		shots: 3,
		files: 11,
		docs: 1,
		plugins: [
			{ key: 'a', title: 'A' },
			{ key: 'b', title: 'B' }
		]
	});

	it('reads the worker’s conversation as the crew’s, with no Overview or Passage of their own', () => {
		const tabs = focusTabs(views);
		expect(tabs.find((t) => t.id === 'chat')?.label).toBe('Crew');
		expect(tabs.map((t) => t.label)).not.toContain('Passage');
		expect(tabs.filter((t) => t.label === 'Overview').map((t) => t.id)).toEqual(['timeline']);
	});

	it('puts the Overview first in the panel, then what the work shows, then the rest in their order', () => {
		const tabs = panelTabs(focusTabs(views));
		expect(tabs.map((t) => t.id)).toEqual([
			'timeline',
			'preview',
			'changes',
			'chat',
			'docs',
			'screenshots',
			'plugin:a',
			'plugin:b'
		]);
		expect(tabs[0].label).toBe('Overview');
		expect(tabs[2].count).toBe(11);
	});
});

describe('how long something has been under way', () => {
	const at = '2026-12-14T10:00:00Z';
	const after = (ms: number) => Date.parse(at) + ms;
	it('says it in a few words, coarser as it grows', () => {
		expect(underWay(at, after(20_000))).toBe('under a minute');
		expect(underWay(at, after(12 * 60_000 + 30_000))).toBe('12m');
		expect(underWay(at, after(65 * 60_000))).toBe('1h 5m');
		expect(underWay(at, after(2 * 3_600_000))).toBe('2h');
		expect(underWay(at, after(51 * 3_600_000))).toBe('2d 3h');
	});
	it('has nothing to say without a start', () => {
		expect(underWay(null, Date.now())).toBeNull();
		expect(underWay('not a time', Date.now())).toBeNull();
	});
});

describe('stages', () => {
	it('folds a finished stage to what its evidence came to', () => {
		const e = ev({
			files: seen({
				base: 'main',
				mergeBase: 'x',
				branch: 'b',
				files: [],
				total: 4,
				truncated: false
			}),
			pr: seen({
				url: 'https://github.com/o/r/pull/7',
				number: 7,
				state: 'merged',
				draft: false,
				reviewDecision: null,
				checks: []
			}),
			screenshots: seen([{ name: 'a.png', url: '/a.png', modifiedAt: '' }])
		});
		expect(stepGist(step({ evidence: ['files'] }), task(), e)).toBe('4 files changed');
		expect(stepGist(step({ evidence: ['pr', 'screenshots'] }), task(), e)).toBe(
			'Pull request #7 merged · 1 screenshot'
		);
		expect(stepGist(step({ evidence: ['validation'] }), task(), e)).toBe('Checks passed');
		expect(stepGist(step({ evidence: ['validation'], state: 'current' }), task(), e)).toBeNull();
	});

	it('falls back to the note, and says nothing for stages not reached', () => {
		expect(stepGist(step({ note: 'Queued behind wh-2' }), task(), ev())).toBe('Queued behind wh-2');
		expect(stepGist(step({ state: 'upcoming', note: 'x' }), task(), ev())).toBeNull();
		expect(stepGist(step({ state: 'skipped', note: 'Not needed' }), task(), ev())).toBe(
			'Not needed'
		);
		// The PR known only from the summary still gets a line.
		const t = task({
			pr: { url: 'https://github.com/o/r/pull/9', number: 9 } as TaskSummary['pr']
		});
		expect(stepGist(step({ evidence: ['pr'] }), t, ev())).toBe('Pull request #9');
	});
});
