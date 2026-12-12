import { describe, expect, it } from 'vitest';
import type { TaskSummary, TimelineEntry } from '../types';
import { placeEvents, taskEvents } from './taskevents';

const task = (o: Partial<TaskSummary> = {}) =>
	({ id: 't1', preview: null, pr: null, since: null, mergedAt: null, ...o }) as TaskSummary;
const status = (at: string, state: string, text: string): TimelineEntry => ({
	at,
	kind: 'status',
	state,
	text
});

describe('taskEvents', () => {
	it('reads its history: started, a step, a preview, a pull request with green checks, a blocker', () => {
		const ev = taskEvents(task(), [
			{ at: '2026-12-13T01:00:00Z', kind: 'dispatched', state: null, text: 'Dispatched' },
			status('2026-12-13T01:01:00Z', 'working', 'setup done'),
			status('2026-12-13T01:02:00Z', 'note', 'preview http://127.0.0.1:4486/?task=x'),
			status('2026-12-13T01:03:00Z', 'done', 'PR https://github.com/o/r/pull/7 checks green'),
			status('2026-12-13T01:04:00Z', 'blocked', 'the daemon refused')
		]);
		expect(ev.map((e) => e.kind)).toEqual(['started', 'step', 'preview', 'checks', 'blocked']);
		expect(ev[2].url).toBe('http://127.0.0.1:4486/?task=x');
		expect(ev[3].url).toBe('https://github.com/o/r/pull/7');
		expect(ev[4].text).toBe('the daemon refused');
	});

	it('adds what the fleet knows when its history does not say', () => {
		const ev = taskEvents(
			task({
				preview: { url: 'http://127.0.0.1:5000/', reportedAt: '2026-12-13T02:00:00Z' },
				pr: { url: 'https://github.com/o/r/pull/9', number: 9 },
				since: '2026-12-13T01:00:00Z'
			}),
			null
		);
		expect(ev.map((e) => [e.kind, e.url])).toEqual([
			['pr', 'https://github.com/o/r/pull/9'],
			['preview', 'http://127.0.0.1:5000/']
		]);
	});
});

describe('placeEvents', () => {
	const items = [
		{ at: '2026-12-13T01:00:00Z' },
		{ at: '2026-12-13T02:00:00Z' },
		{ at: '2026-12-13T03:00:00Z' }
	];
	it('puts older events than the chat drawn at the top, the rest among the messages', () => {
		const p = placeEvents(items, 1, [
			{ at: '2026-12-13T00:30:00Z' },
			{ at: '2026-12-13T01:30:00Z' },
			{ at: '2026-12-13T02:30:00Z' },
			{ at: '2026-12-13T04:00:00Z' }
		]);
		expect(p.head.map((e) => e.at)).toEqual(['2026-12-13T00:30:00Z', '2026-12-13T01:30:00Z']);
		expect(p.before.get(2)?.map((e) => e.at)).toEqual(['2026-12-13T02:30:00Z']);
		expect(p.end.map((e) => e.at)).toEqual(['2026-12-13T04:00:00Z']);
	});
});
