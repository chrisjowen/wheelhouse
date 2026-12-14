import { describe, expect, it } from 'vitest';
import { logLine, panelTabs, PASSAGE_TAB, stageLines, underWay } from './tasklogbook';
import type { TimelineItem } from './tasktimeline';

const status = (at: string, text: string): TimelineItem => ({
	kind: 'status',
	at,
	state: 'working',
	text
});

describe('the logbook beside a focused task', () => {
	it('says each entry in a line, opening the view that shows it', () => {
		expect(
			logLine({ kind: 'preview', at: '2026-12-14T16:48:00Z', url: 'http://127.0.0.1:5240/' })
		).toEqual({
			at: '2026-12-14T16:48:00Z',
			text: 'Live preview at 127.0.0.1:5240',
			open: 'preview'
		});
		expect(
			logLine({
				kind: 'event',
				at: '2026-12-14T16:52:00Z',
				event: 'pr-ready',
				pr: 142,
				url: null,
				text: 'Pull request #142 ready'
			}).open
		).toBe('changes');
		expect(
			logLine({
				kind: 'shots',
				at: '2026-12-14T16:50:00Z',
				shots: [
					{ name: 'a.png', url: '/a.png', modifiedAt: '2026-12-14T16:50:00Z' },
					{ name: 'b.png', url: '/b.png', modifiedAt: '2026-12-14T16:51:00Z' }
				]
			})
		).toMatchObject({ text: '2 screenshots saved', open: 'screenshots' });
	});

	it('keeps the latest few of a stage and counts the earlier ones', () => {
		const items = [1, 2, 3, 4, 5, 6].map((n) => status(`2026-12-14T15:0${n}:00Z`, `Step ${n}`));
		const { lines, earlier } = stageLines(items, 4);
		expect(earlier).toBe(2);
		expect(lines.map((l) => l.text)).toEqual(['Step 3', 'Step 4', 'Step 5', 'Step 6']);
		expect(stageLines(items.slice(0, 2), 4).earlier).toBe(0);
	});
});

describe("the focused task's panel", () => {
	it('puts the Overview first, then the Timeline and what the work shows, then the rest in their order', () => {
		const views = [
			{ id: 'overview', label: 'Overview' },
			{ id: 'timeline', label: 'Timeline' },
			{ id: 'chat', label: 'Crew' },
			{ id: 'preview', label: 'Live preview' },
			{ id: 'changes', label: 'Changes', count: 11 },
			{ id: 'docs', label: 'Docs' },
			{ id: 'screenshots', label: 'Screenshots', count: 3 },
			{ id: 'plugin:a', label: 'A' },
			{ id: 'plugin:b', label: 'B' }
		];
		expect(panelTabs(views).map((t) => t.id)).toEqual([
			PASSAGE_TAB,
			'timeline',
			'preview',
			'changes',
			'chat',
			'docs',
			'screenshots',
			'plugin:a',
			'plugin:b'
		]);
		expect(panelTabs(views)[0].label).toBe('Overview');
		expect(panelTabs(views)[3].count).toBe(11);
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
