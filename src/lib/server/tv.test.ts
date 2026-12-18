import { describe, expect, it } from 'vitest';
import { optionsFor, type InboxCard, type InboxView } from '$lib/inbox';
import type { TaskDetail } from '$lib/types';
import { fleetOf, taskSummary } from '../../../tests/helpers/task-summary';
import { tvDecision, tvLanes, tvState } from './tv';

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
const inbox = (cards: InboxCard[]): InboxView => ({
	schema: 'wheelhouse-inbox.v1',
	available: true,
	reason: null,
	canAnswer: true,
	cards
});

describe('what the TV shows', () => {
	it('puts the tasks in the Bridge’s rows and offers the captain’s decisions, the vault one to the phone', () => {
		const tasks = [
			taskSummary('x', 'needs-decision', {
				attention: { kind: 'decision', owner: 'captain', text: 'Which?', url: null }
			}),
			taskSummary('y', 'working', { busy: true }),
			taskSummary('z', 'queued')
		];
		const view = tvState({
			fleet: fleetOf(tasks),
			inbox: inbox([
				card({}),
				card({
					id: 'y:vault',
					taskId: 'y',
					key: 'vault',
					title: 'Add the STRIPE_KEY to the vault?'
				}),
				card({ id: 'y:mine', taskId: 'y', owner: 'firstmate', title: 'Firstmate’s own' })
			]),
			health: null,
			soundings: null,
			notifications: null,
			now: NOW
		});
		expect(view.tasks.map((t) => [t.id, t.row])).toEqual([
			['x', 'needs'],
			['y', 'needs'],
			['z', 'queued']
		]);
		expect(view.decisions.map((d) => [d.id, d.phone])).toEqual([
			['x:captain-hold', false],
			['y:vault', true]
		]);
		expect(view.fleet.on).toBe(false);
	});

	it('offers a one-call question’s options as buttons', () => {
		const d = tvDecision(
			card({
				choices: {
					intro: 'Which design?',
					after: null,
					calls: [
						{
							id: 'main',
							number: null,
							prompt: null,
							required: true,
							options: [
								{ id: 'A', label: 'A', detail: 'A 3-step tour', recommended: true },
								{ id: 'B', label: 'B', detail: 'A welcome page', recommended: false }
							]
						}
					]
				}
			})
		);
		expect(d.picks).toEqual({
			call: 'main',
			options: [
				{ id: 'A', label: 'A: A 3-step tour', recommended: true },
				{ id: 'B', label: 'B: A welcome page', recommended: false }
			]
		});
	});

	it('draws a task’s timeline as lanes: Firstmate, the builder, the review and you', () => {
		const detail: Pick<TaskDetail, 'timeline' | 'validations' | 'decided'> = {
			timeline: {
				available: true,
				value: [
					{ at: minsAgo(60), kind: 'dispatched', state: null, text: 'Dispatched' },
					{ at: minsAgo(50), kind: 'status', state: 'working', text: 'added the share sheet' },
					{ at: minsAgo(20), kind: 'status', state: 'working', text: 'fixed the findings' },
					{ at: minsAgo(15), kind: 'pr-ready', state: null, text: 'PR #142' }
				]
			},
			validations: [{ id: 'r1', startedAt: minsAgo(30), outcome: 'passed', text: 'Round 1 clean' }],
			decided: []
		} as never;
		const { lanes, from, to } = tvLanes(detail, null, card({ askedAt: minsAgo(10) }), NOW);
		expect(lanes.map((l) => [l.name, l.marks.length])).toEqual([
			['Firstmate', 2],
			['Builder · crewmate', 2],
			['Review · no-mistakes', 1],
			['You', 1]
		]);
		expect(lanes[1].spans).toEqual([{ from: NOW - 50 * 60_000, to: NOW - 20 * 60_000 }]);
		expect(from).toBe(NOW - 60 * 60_000);
		expect(to).toBe(NOW);
	});
});
