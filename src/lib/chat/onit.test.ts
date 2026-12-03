import { describe, expect, it } from 'vitest';
import { taskSummary } from '../../../tests/helpers/task-summary';
import { onIt } from './onit';

const NOW = Date.parse('2026-12-04T12:00:00Z');

describe('what Firstmate is on', () => {
	it('counts the work under way, waiting on the captain, stuck and queued, the stuck first', () => {
		const on = onIt(
			[
				taskSummary('a', 'working'),
				taskSummary('b', 'with-firstmate'),
				taskSummary('c', 'blocked'),
				taskSummary('d', 'queued'),
				taskSummary('e', 'queued'),
				taskSummary('f', 'needs-decision', {
					attention: { kind: 'decision', owner: 'captain', text: 'Which?' } as never
				}),
				taskSummary('g', 'landed')
			],
			NOW
		);
		expect(on.line).toBe('Firstmate is on: 2 under way · 1 waiting on you · 1 stuck · 2 queued');
		expect(on.tasks.map((t) => t.id)).toEqual(['c', 'b', 'a']);
	});

	it('says so when there is nothing under way', () => {
		const on = onIt([taskSummary('g', 'landed')], NOW);
		expect(on.line).toBe('Firstmate has nothing under way');
		expect(on.tasks).toEqual([]);
	});
});
