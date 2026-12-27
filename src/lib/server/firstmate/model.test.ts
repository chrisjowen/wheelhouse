import { describe, expect, it } from 'vitest';
import { parseFleetSnapshot } from './contracts';
import { LedgerReader } from './ledger';
import { ciChecksFromLog } from './evidence';
import {
	deriveTasks,
	parseProjectsRegistry,
	prNumber,
	type DeriveContext,
	type ReviewSignals
} from './model';
import type { PrFeedback, PrFeedbackItem } from './changes';
import { harbour, landedAt } from '../../harbour';
import { inPlay } from '../../bridge';
import { feedbackNote } from '../../preview';
import { laneOf, signalOf } from '../../radar';
import type { BridgeMessage } from '../../types';
import {
	backlogRow,
	snapshotFixture,
	taskRow,
	type RowOptions
} from '../../../../tests/helpers/fake-firstmate';

const ctx = (o: Partial<DeriveContext> = {}): DeriveContext => ({
	registry: [],
	thumbs: new Map(),
	ledger: new Map(),
	nowSeconds: 1_791_700_000,
	...o
});
const derive = (
	rows: Record<string, unknown>[],
	records: Record<string, unknown>[] = [],
	c = ctx()
) =>
	deriveTasks(
		parseFleetSnapshot(
			JSON.stringify(snapshotFixture({ tasks: rows, backlog: { present: true, records } }))
		),
		c
	);
const one = (o: RowOptions, c = ctx()) => derive([taskRow(o)], [], c).tasks[0];

describe('task status', () => {
	it('working task: plain status, last event shown as history only', () => {
		const t = one({
			id: 'a',
			state: 'working',
			lastEvent: { state: 'done', note: 'all done', age_seconds: 600 }
		});
		expect(t.status).toBe('working');
		expect(t.summary).toBe('All done (10 min ago)');
		expect(t.summaryIsHistory).toBe(true);
		expect(t.activity?.history).toBeUndefined();
	});

	it('captain hold needs your decision', () => {
		const t = one({ id: 'a', backlog: { captain_actionable: true, hold_reason: 'Pick A or B' } });
		expect(t.status).toBe('needs-decision');
		expect(t.attention).toEqual({
			kind: 'decision',
			owner: 'captain',
			text: 'Pick A or B',
			url: null
		});
	});

	it('finished ship work with a PR and yolo off needs your review', () => {
		const t = one({ id: 'a', state: 'done', pr: 'https://github.com/o/r/pull/214' });
		expect(t.status).toBe('needs-review');
		expect(t.attention?.owner).toBe('captain');
		expect(t.attention?.url).toBe('https://github.com/o/r/pull/214');
		expect(t.pr?.number).toBe(214);
	});

	it('finished work whose PR has merged has landed, not waiting for review', () => {
		const pr = 'https://github.com/o/r/pull/214';
		const ledger = new LedgerReader('/nonexistent');
		ledger.ingest(
			JSON.stringify({ v: 1, ts: 200, event: 'task.merged', task: 'a', via: 'pr', pr })
		);
		const merged = one({ id: 'a', state: 'done', pr }, ctx({ ledger: ledger.state().tasks }));
		expect(merged.status).toBe('landed');
		expect(merged.attention).toBeNull();
		expect(merged.passage.steps[merged.passage.current].key).toBe('landed');

		const done = one({
			id: 'b',
			state: 'done',
			pr,
			backlog: { state: 'done', completion: { verb: 'merged', date: '2026-10-10' } }
		});
		expect(done.status).toBe('landed');
		expect(done.attention).toBeNull();
		expect(done.completedOn).toBe('2026-10-10');
	});

	it('a worker-less row whose PR the ledger says merged has landed, not lingering in flight', () => {
		const pr = 'https://github.com/o/r/pull/215';
		const ledger = new LedgerReader('/nonexistent');
		ledger.ingest(
			JSON.stringify({ v: 1, ts: 300, event: 'task.merged', task: 'gone', via: 'pr', pr })
		);
		const snap = parseFleetSnapshot(
			JSON.stringify(
				snapshotFixture({
					tasks: [],
					backlog: { present: true, records: [backlogRow('gone', 'in_flight', { pr_url: pr })] },
					main_inventory: { valid: false, orphan_in_flight: ['gone'] }
				})
			)
		);
		const [t] = deriveTasks(snap, ctx({ ledger: ledger.state().tasks })).tasks;
		expect(t.status).toBe('landed');
		expect(t.summary).toMatch(/^Merged /);
	});

	it('yolo-on finished work does not need the captain', () => {
		const t = one({ id: 'a', state: 'done', yolo: 'on', pr: 'https://github.com/o/r/pull/9' });
		expect(t.status).toBe('done');
		expect(t.attention).toBeNull();
	});

	it('an open worker decision is waiting on Firstmate, not on the captain', () => {
		const t = one({
			id: 'a',
			state: 'parked',
			decisions: [{ key: 'k', verb: 'needs-decision', summary: 'which way?' }]
		});
		expect(t.status).toBe('with-firstmate');
		expect(t.statusLabel).toBe('Waiting on Firstmate');
		expect(t.attention?.owner).toBe('firstmate');
	});

	it('a gone endpoint is lost contact', () => {
		const t = one({ id: 'a', endpointExists: false });
		expect(t.status).toBe('lost');
		expect(t.outputAvailable).toBe(false);
		expect(t.outputNote).toMatch(/no longer exists/);
		expect(t.summary).toContain('Last report: Did a thing (2 min ago)');
		expect(t.summary).toContain('task’s copy');
		expect(t.summary).toContain('Firstmate');
		expect(t.activity).toMatchObject({ history: 'last-report', text: 'Did a thing' });
	});

	it('lost contact retains a forge-ready PR and its last report without claiming liveness', () => {
		const pr = 'https://github.com/o/r/pull/214';
		const t = one(
			{
				id: 'a',
				state: 'unknown',
				endpointExists: false,
				pr,
				lastEvent: { state: 'done', note: `PR ${pr} checks green`, age_seconds: 86400 }
			},
			ctx({
				review: new Map([
					['a', { ciChecks: 'green', prDraft: false, prState: 'OPEN' } as ReviewSignals]
				])
			})
		);
		expect(t.status).toBe('lost');
		expect(t.summary).toContain('Needs your review');
		expect(t.summary).toContain(pr);
		expect(t.summary).toContain('Last report:');
		expect(t.summary).toContain('24 h ago');
		expect(t.summary).toContain('relaunch');
		expect(t.busy).toBe(false);
	});

	it('a quiet worker that was never seen relaunched is not labelled as a previous session', () => {
		const t = one({
			id: 'a',
			lastEvent: { state: 'working', note: 'running tests', age_seconds: 86400 }
		});
		expect(t.activity?.history).toBeUndefined();
		expect(t.summary).not.toContain('relaunched');
	});

	it('after a seen relaunch, an older report is the previous session’s until the worker reports again', () => {
		const now = ctx().nowSeconds;
		const ledger = new LedgerReader('/nonexistent');
		const report = (ts: number, text: string) =>
			ledger.ingest(
				JSON.stringify({ v: 1, ts, event: 'task.status', task: 'a', state: 'working', text })
			);
		report(now - 86400, 'old report');
		const c = ctx({ ledger: ledger.state().tasks, relaunchedAt: new Map([['a', now - 60]]) });
		const before = derive([taskRow({ id: 'a' })], [], c).tasks[0];
		expect(before.status).toBe('working');
		expect(before.activity).toMatchObject({ text: 'Old report', history: 'previous-session' });
		expect(before.summary).toBe(
			'The worker was relaunched and has not reported since. Last report from the previous session: Old report (24 h ago)'
		);
		report(now - 30, 'new report');
		const after = derive([taskRow({ id: 'a' })], [], c).tasks[0];
		expect(after.activity).toMatchObject({ text: 'New report' });
		expect(after.activity?.history).toBeUndefined();
		expect(after.summary).toBe('New report (just now)');
	});

	it('a working worker with a ready PR stays with you for review when its terminal is gone', () => {
		const pr = 'https://github.com/o/r/pull/214';
		const t = one(
			{ id: 'a', state: 'paused', endpointExists: false, pr },
			ctx({
				review: new Map([
					['a', { ciChecks: 'green', prDraft: false, prState: 'OPEN' } as ReviewSignals]
				])
			})
		);
		expect(t.status).toBe('needs-review');
		expect(t.attention).toMatchObject({ kind: 'review', owner: 'captain', url: pr });
	});

	it.each([
		{ ciChecks: 'not-ready', prDraft: false, prState: 'OPEN' },
		{ ciChecks: 'green', prDraft: true, prState: 'OPEN' },
		{ ciChecks: 'unknown', prDraft: false, prState: 'OPEN' }
	])('does not promote a lost worker’s unready PR to review (%j)', (signals) => {
		const t = one(
			{ id: 'a', state: 'unknown', endpointExists: false, pr: 'https://github.com/o/r/pull/214' },
			ctx({ review: new Map([['a', signals as ReviewSignals]]) })
		);
		expect(t.status).toBe('lost');
		expect(t.summary).not.toContain('Needs your review');
		expect(t.summary).toContain('Pull request:');
	});

	it('blocked and failed are trouble states', () => {
		expect(one({ id: 'a', state: 'blocked', detail: 'needs creds' }).statusLabel).toBe('Blocked');
		expect(one({ id: 'a', state: 'failed' }).status).toBe('failed');
	});

	it('flags a non-fresh crew-state observation', () => {
		expect(one({ id: 'a', freshness: 'cached' }).current?.fresh).toBe(false);
	});
});

describe('workers on every runtime backend', () => {
	// The task rows fm-fleet-snapshot.sh writes for a worker in each kind of terminal.
	const tmux = taskRow({ id: 't', backend: 'tmux', target: 'firstmate:fm-t' });
	const hc = taskRow({ id: 'h', backend: 'hc', target: 'default:t13' });
	const herdr = taskRow({ id: 'd', backend: 'herdr', target: 'main:pane-1' });

	it('lists an in-flight worker as at work in play whatever terminal it runs in', () => {
		const { tasks } = derive([tmux, hc, herdr]);
		expect(tasks.map((t) => [t.id, t.status, t.outputAvailable])).toEqual([
			['t', 'working', true],
			['h', 'working', true],
			['d', 'working', true]
		]);
		expect(tasks.every(inPlay)).toBe(true);
		expect(harbour(tasks, Date.now()).underWay.map((t) => t.id)).toEqual(['t', 'h', 'd']);
		expect(new Set(tasks.map((t) => t.projectId))).toEqual(new Set(['wheelhouse']));
		expect(tasks.find((t) => t.id === 'h')?.worker?.name).toBe('t13');
	});

	it('still lists a worker whose terminal Firstmate did not observe, and says why there is no live view', () => {
		const { tasks } = derive([
			taskRow({ id: 'd', backend: 'herdr', target: 'main:pane-1', endpointExists: null })
		]);
		expect(tasks[0]).toMatchObject({ id: 'd', status: 'working', outputAvailable: false });
		expect(tasks[0].outputNote).toBe(
			'The live view is not available for this worker’s herdr terminal; its state here comes from Firstmate’s records.'
		);
	});

	it('keeps a worker back at work after its PR merged in play, not landed', () => {
		const pr = 'https://github.com/o/r/pull/11';
		const ledger = new LedgerReader('/nonexistent');
		for (const e of [
			{ v: 1, ts: 100, event: 'task.status', task: 'h', state: 'done', text: 'PR ready' },
			{ v: 1, ts: 200, event: 'task.merged', task: 'h', via: 'pr', pr },
			{ v: 1, ts: 300, event: 'task.status', task: 'h', state: 'working', text: 'follow-up' }
		])
			ledger.ingest(JSON.stringify(e));
		const row = taskRow({ id: 'h', backend: 'hc', target: 'default:t13', pr, yolo: 'on' });
		const [t] = derive([row], [], ctx({ ledger: ledger.state().tasks })).tasks;
		expect(t.status).toBe('working');
		expect(inPlay(t)).toBe(true);
		expect(t.passage.steps[t.passage.current].key).not.toBe('landed');

		// Merged with nothing reported since, or the backlog marking it done, still lands it.
		const quiet = new LedgerReader('/nonexistent');
		quiet.ingest(JSON.stringify({ v: 1, ts: 200, event: 'task.merged', task: 'h', via: 'pr', pr }));
		expect(derive([row], [], ctx({ ledger: quiet.state().tasks })).tasks[0].status).toBe('landed');
		const done = taskRow({ id: 'h', pr, yolo: 'on', backlog: { state: 'done' } });
		expect(derive([done], [], ctx({ ledger: ledger.state().tasks })).tasks[0].status).toBe(
			'landed'
		);
	});

	it('takes a follow-up worker’s new PR on its own course, not landed by the earlier merge', () => {
		const first = 'https://github.com/o/r/pull/11';
		const next = 'https://github.com/o/r/pull/12';
		const ledger = new LedgerReader('/nonexistent');
		for (const e of [
			{ v: 1, ts: 200, event: 'task.merged', task: 'h', via: 'pr', pr: first },
			{ v: 1, ts: 300, event: 'task.status', task: 'h', state: 'working', text: 'follow-up' }
		])
			ledger.ingest(JSON.stringify(e));
		const row = taskRow({ id: 'h', backend: 'hc', target: 'default:t13', pr: next, yolo: 'on' });
		const [t] = derive([row], [], ctx({ ledger: ledger.state().tasks })).tasks;
		expect(t.status).toBe('working');
		expect(inPlay(t)).toBe(true);
		expect(t.pr?.number).toBe(12);
		expect(t.passage.steps[t.passage.current].key).toBe('pr');
		expect(t.mergedAt).toBeNull();
		expect(landedAt(t)).toBeNull();
	});

	it('does not date a follow-up worker by its earlier merge', () => {
		const pr = 'https://github.com/o/r/pull/11';
		const ledger = new LedgerReader('/nonexistent');
		for (const e of [
			{ v: 1, ts: 200, event: 'task.merged', task: 'h', via: 'pr', pr },
			{ v: 1, ts: 300, event: 'task.status', task: 'h', state: 'working', text: 'follow-up' }
		])
			ledger.ingest(JSON.stringify(e));
		const row = taskRow({ id: 'h', backend: 'hc', target: 'default:t13', pr, yolo: 'on' });
		const [t] = derive([row], [], ctx({ ledger: ledger.state().tasks })).tasks;
		expect(t.status).toBe('working');
		expect(t.mergedAt).toBeNull();
		expect(landedAt(t)).toBeNull();
	});

	it('lands a worker with no PR recorded when the ledger records its merge', () => {
		const ledger = new LedgerReader('/nonexistent');
		ledger.ingest(
			JSON.stringify({
				v: 1,
				ts: 200,
				event: 'task.merged',
				task: 'h',
				via: 'pr',
				pr: 'https://github.com/o/r/pull/11'
			})
		);
		const row = taskRow({ id: 'h', backend: 'hc', target: 'default:t13', state: 'done' });
		const [t] = derive([row], [], ctx({ ledger: ledger.state().tasks })).tasks;
		expect(t.status).toBe('landed');
		expect(t.mergedAt).toBe(new Date(200_000).toISOString());
		expect(landedAt(t)).toBe(200_000);
	});
});

describe('a green PR awaiting the captain’s merge', () => {
	const pr = 'https://github.com/o/r/pull/2';
	const RUN = '01M4N30B7JVFV5989ZS2QEVZ7Q';
	const review = (o: Partial<ReviewSignals> = {}) =>
		new Map<string, ReviewSignals>([
			['a', { screenshots: 3, ciChecks: 'unknown', prDraft: false, prState: null, ...o }]
		]);
	const history = (...lines: [string, string][]) => {
		const ledger = new LedgerReader('/nonexistent');
		lines.forEach(([state, text], i) =>
			ledger.ingest(
				JSON.stringify({
					v: 1,
					ts: 100 + i,
					event: 'task.status',
					task: 'a',
					state,
					key: null,
					text
				})
			)
		);
		return ledger.state().tasks;
	};
	const monitor = { state: 'working', source: 'run-step', detail: `ci running · run: ${RUN}` };
	const expectReview = (t: ReturnType<typeof one>) => {
		expect(t.status).toBe('needs-review');
		expect(t.statusLabel).toBe('Needs your review');
		expect(t.attention).toMatchObject({ kind: 'review', owner: 'captain', url: pr });
		expect(t.passage.steps[t.passage.current].key).toBe('review');
		expect(harbour([t], 0).needsYou).toEqual([t]);
	};

	const ready = (...extra: [number, string, string][]) =>
		history(
			['done', `PR ${pr} checks green`],
			...extra.map(([, st, tx]) => [st, tx] as [string, string])
		);
	const thread = (at: number, o: Partial<PrFeedbackItem> = {}): PrFeedbackItem => ({
		id: `T${at}`,
		kind: 'thread',
		state: null,
		author: 'captain',
		text: 'Rename the helper',
		at,
		url: `${pr}#discussion_r1`,
		path: 'src/a.ts',
		line: 7,
		resolved: false,
		...o
	});
	const feedback = (o: Partial<PrFeedback> = {}): PrFeedback => ({
		state: 'open',
		draft: false,
		head: { sha: 'h1', at: 50 },
		items: [],
		...o
	});
	/** A new run is under way: the worker's turn, with its stages started again. */
	const expectRework = (t: ReturnType<typeof one>, step = 'building', label = 'Building') => {
		expect(t.status).toBe('working');
		expect(t.statusLabel).toBe(`Run 2 · ${label}`);
		expect(t.addressingReview).toBe(true);
		expect(t.runs?.current).toBe(2);
		expect(t.runs?.reworking).toBe(true);
		expect(t.runs?.runs[0].outcome).toBe('changes-requested');
		expect(t.attention).toBeNull();
		expect(t.passage.steps[t.passage.current].key).toBe(step);
		expect(harbour([t], 0).needsYou).toEqual([]);
		expect(harbour([t], 0).underWay).toEqual([t]);
		expect(signalOf(t)).not.toBe('you');
		expect(laneOf(t)).toBe(step === 'building' ? 'building' : step === 'checks' ? 'testing' : 'pr');
	};

	const reviewState = (o: Partial<NonNullable<PrFeedback['review']>> = {}) =>
		feedback({
			review: { decision: null, viewer: 'captain', author: 'captain', requested: [], ...o }
		});
	const readyWith = (f: PrFeedback) =>
		one({ id: 'a', pr, state: 'done' }, ctx({ ledger: ready(), review: review({ feedback: f }) }));

	it('a ready PR waiting on other people’s approval is with reviewers, not with you', () => {
		const t = readyWith(reviewState({ decision: 'REVIEW_REQUIRED', requested: ['alice'] }));
		expect(t.status).toBe('with-reviewers');
		expect(t.statusLabel).toBe('Waiting on reviewers');
		expect(t.attention).toEqual({
			kind: 'review',
			owner: 'reviewers',
			text: 'Pull request #2 is waiting on approval from @alice.',
			url: pr
		});
		expect(t.passage.steps[t.passage.current].key).toBe('review');
		const h = harbour([t], 0);
		expect(h.needsYou).toEqual([]);
		expect(h.waitingOnReviewers).toEqual([t]);
		expect(signalOf(t)).not.toBe('you');
	});

	it('a required approval the captain cannot give on their own PR waits on someone else', () => {
		const t = readyWith(reviewState({ decision: 'REVIEW_REQUIRED' }));
		expect(t.status).toBe('with-reviewers');
		expect(t.attention?.text).toBe('Pull request #2 needs an approving review from someone else.');
	});

	it('a ready PR whose review is the captain’s, or that is approved, stays with you', () => {
		expectReview(readyWith(reviewState({ decision: 'REVIEW_REQUIRED', author: 'crew-bot' })));
		const approved = readyWith(reviewState({ decision: 'APPROVED' }));
		expectReview(approved);
		expect(approved.attention?.text).toBe(
			'Pull request #2 is approved and ready for you to merge.'
		);
		expect(approved.attention?.approved).toBe(true);
		expect(readyWith(feedback()).attention?.approved).toBeUndefined();
		expectReview(readyWith(feedback()));
	});

	it('GitHub: a review thread after the ready report starts run 2 back at Building, with its changes', () => {
		const t = one(
			{ id: 'a', pr, state: 'done' },
			ctx({
				ledger: ready(),
				review: review({ feedback: feedback({ items: [thread(200)] }) })
			})
		);
		expectRework(t);
		expect(t.summary).toBe('You asked for changes on GitHub after run 1 was reported ready.');
		// The worker's last word is the ready report the captain answered, so Now says what changed.
		expect(t.activity).toEqual({
			text: t.summary,
			at: t.runs!.runs[1].startedAt,
			source: 'status'
		});
		expect(t.runs?.runs[1].changes).toMatchObject([
			{ source: 'github', where: { path: 'src/a.ts', line: 7 }, state: 'open' }
		]);
	});

	it('a lost worker’s requested changes stay labelled as its last report', () => {
		const t = one(
			{ id: 'a', pr, state: 'working', endpointExists: false },
			ctx({
				ledger: ready(),
				review: review({ feedback: feedback({ items: [thread(200)] }) })
			})
		);
		expect(t.status).toBe('lost');
		expect(t.activity).toMatchObject({ source: 'status', history: 'last-report' });
	});

	it('run 2 goes through Checks and Pull request again as its validation run moves', () => {
		const rework = (row: Omit<RowOptions, 'id'>) =>
			one(
				{ ...row, id: 'a', pr },
				ctx({
					ledger: ready([0, 'working', 'on the review']),
					live: new Map([['a', { pipeline: null, filesChanged: null }]])
				})
			);
		expectRework(
			rework({
				state: 'working',
				source: 'run-step',
				detail: `validating (running) · run: ${RUN}`
			}),
			'checks',
			'Checks'
		);
		expectRework(rework(monitor), 'pr', 'Pull request');
	});

	it('run 2 comes back to your review once the worker pushes and reports ready again; run 1 stays', () => {
		const ledger = new LedgerReader('/nonexistent');
		for (const [ts, state, text] of [
			[100, 'done', `PR ${pr} checks green`],
			[300, 'working', 'addressing the review'],
			[500, 'done', `PR ${pr} checks green`]
		] as const)
			ledger.ingest(
				JSON.stringify({ v: 1, ts, event: 'task.status', task: 'a', state, key: null, text })
			);
		const t = one(
			{ id: 'a', pr, state: 'done' },
			ctx({
				ledger: ledger.state().tasks,
				review: review({
					feedback: feedback({ head: { sha: 'h2', at: 400 }, items: [thread(200)] })
				})
			})
		);
		expectReview(t);
		expect(t.runs?.current).toBe(2);
		expect(t.runs?.reworking).toBe(false);
		expect(t.runs?.runs.map((r) => r.outcome)).toEqual(['changes-requested', 'ready']);
		expect(t.runs?.runs[1].changes.map((i) => i.state)).toEqual(['addressed']);
	});

	it('Wheelhouse: preview feedback after the ready report starts run 2', () => {
		const sent: BridgeMessage[] = [
			{
				requestId: 'r1',
				text: feedbackNote('http://127.0.0.1:4436/', 'The button is too small'),
				taskId: 'a',
				submittedAt: new Date(200 * 1000).toISOString(),
				delivery: 'delivered',
				deliveryDetail: null,
				acknowledged: null,
				noteId: null,
				reply: null
			}
		];
		const t = one({ id: 'a', pr, state: 'done' }, ctx({ ledger: ready(), sent }));
		expectRework(t);
		expect(t.runs?.runs[1].changes).toMatchObject([
			{ source: 'wheelhouse', kind: 'preview', text: 'The button is too small' }
		]);
	});

	it('worker: a working line after the ready report starts run 2 even while the CI monitor reads green', () => {
		const t = one(
			{ id: 'a', pr, ...monitor },
			ctx({
				ledger: ready([0, 'working', 'working on the requested changes']),
				review: review({ ciChecks: 'green' })
			})
		);
		expectRework(t, 'pr', 'Pull request');
		expect(t.summary).toBe('The worker went back to work after run 1 was reported ready.');
	});

	it('a blocked worker still reads as blocked while changes are requested', () => {
		const t = one(
			{ id: 'a', pr, state: 'blocked', detail: 'needs creds' },
			ctx({ ledger: ready([0, 'working', 'on it']) })
		);
		expect(t.status).toBe('blocked');
		expect(t.addressingReview).toBe(true);
		expect(t.attention).toBeNull();
	});

	it('a CI monitor run whose log reads green needs your review', () => {
		const t = one({ id: 'a', pr, ...monitor }, ctx({ review: review({ ciChecks: 'green' }) }));
		expectReview(t);
		expect(t.screenshots).toBe(3);
	});

	it('a monitor run crew state reads as "validating (running)" needs review once its CI log is green', () => {
		// Firstmate does not recognise the no_ci marker, so the CI monitor phase reads as validating.
		const validating = {
			state: 'working',
			source: 'run-step',
			detail: `validating (running) · run: ${RUN}`
		};
		expectReview(
			one({ id: 'a', pr, ...validating }, ctx({ review: review({ ciChecks: 'green' }) }))
		);
		// Without a green CI log, a run at another step is still validating, whatever history says.
		const t = one(
			{ id: 'a', pr, ...validating },
			ctx({ review: review(), ledger: history(['done', ` PR ${pr} checks green`]) })
		);
		expect(t.status).toBe('working');
	});

	it('the no_ci case: the monitor log treats a repo without CI as green', () => {
		expect(
			ciChecksFromLog(
				'repository declares no CI (no_ci: true) - treating as all checks passed - still monitoring until merged or closed\n\nbase branch advanced (a..b), re-arming CI monitor timeout\n'
			)
		).toBe('green');
		expectReview(one({ id: 'a', pr, ...monitor }, ctx({ review: review({ ciChecks: 'green' }) })));
	});

	it('a monitor run with a "PR … checks green" report needs review without a readable log', () => {
		const t = one(
			{ id: 'a', pr, ...monitor },
			ctx({ review: review(), ledger: history(['done', ` PR ${pr} checks green`]) })
		);
		expectReview(t);
	});

	it('done "checks green" followed by a paused wait for the merge needs your review', () => {
		const t = one(
			{ id: 'a', pr, state: 'paused', source: 'status-log', detail: 'waiting for merge' },
			ctx({
				ledger: history(
					['done', ` PR ${pr} checks green`],
					['note', ' preview http://127.0.0.1:4311/'],
					['paused', ` waiting for the captain's merge of PR ${pr}`]
				)
			})
		);
		expectReview(t);
		expect(t.preview?.url).toBe('http://127.0.0.1:4311/');
	});

	it('stays working while CI is red or running, or the worker went back to work', () => {
		const red = one(
			{ id: 'a', pr, ...monitor },
			ctx({ review: review({ ciChecks: 'not-ready' }) })
		);
		expect(red.status).toBe('working');
		expect(red.passage.steps[red.passage.current].key).toBe('pr');
		const revalidating = one(
			{ id: 'a', pr, state: 'working', source: 'run-step', detail: 'validating (fixing)' },
			ctx({ ledger: history(['done', ` PR ${pr} checks green`]) })
		);
		expect(revalidating.status).toBe('working');
		const reworking = one(
			{ id: 'a', pr, state: 'paused', source: 'status-log' },
			ctx({
				ledger: history(
					['done', ` PR ${pr} checks green`],
					['working', ' fixing review comments'],
					['paused', ' waiting on drive call']
				)
			})
		);
		expect(reworking.status).toBe('waiting');
		expect(reworking.statusLabel).toBe('Run 2 · Building');
		expect(one({ id: 'a', pr, ...monitor }).status).toBe('working');
	});

	it('a draft PR does not need your review', () => {
		const t = one({ id: 'a', pr, state: 'done' }, ctx({ review: review({ prDraft: true }) }));
		expect(t.status).toBe('done');
		expect(t.passage.steps[t.passage.current].key).toBe('pr');
		const monitored = one(
			{ id: 'a', pr, ...monitor },
			ctx({ review: review({ prDraft: true, ciChecks: 'green' }) })
		);
		expect(monitored.status).toBe('working');
	});

	it('a closed or merged PR does not need your review; an open one does', () => {
		// Merged lands the task, even before Firstmate records it; closed takes it off the board.
		expect(
			one({ id: 'a', pr, state: 'done' }, ctx({ review: review({ prState: 'merged' }) })).status
		).toBe('landed');
		expect(
			one({ id: 'a', pr, ...monitor }, ctx({ review: review({ prState: 'MERGED' }) })).status
		).toBe('landed');
		const closed = one(
			{ id: 'a', pr, state: 'done' },
			ctx({ review: review({ prState: 'CLOSED' }) })
		);
		expect(closed.status).toBe('closed');
		expect(closed.statusLabel).toBe('Closed');
		expect(closed.attention).toBeNull();
		// A worker still at work on a closed PR (reopening it, say) stays under way.
		expect(
			one(
				{ id: 'a', pr, ...monitor },
				ctx({ review: review({ prState: 'closed', ciChecks: 'green' }) })
			).status
		).toBe('working');
		expectReview(one({ id: 'a', pr, state: 'done' }, ctx({ review: review({ prState: 'OPEN' }) })));
		expectReview(
			one(
				{ id: 'a', pr, ...monitor },
				ctx({ review: review({ prState: 'open', ciChecks: 'green' }) })
			)
		);
	});

	it('a closed or merged PR keeps a hold or question that still waits for an answer', () => {
		const hold = { captain_actionable: true, hold_reason: 'Reopen or abandon?' };
		const held = one(
			{ id: 'a', pr, state: 'done', backlog: hold },
			ctx({ review: review({ prState: 'closed' }) })
		);
		expect(held.status).toBe('needs-decision');
		expect(held.attention).toEqual({
			kind: 'decision',
			owner: 'captain',
			text: 'Reopen or abandon?',
			url: null
		});
		const asking = one(
			{
				id: 'a',
				pr,
				state: 'parked',
				decisions: [{ key: 'k', verb: 'needs-decision', summary: 'PR was closed: reopen?' }]
			},
			ctx({ review: review({ prState: 'closed' }) })
		);
		expect(asking.status).toBe('with-firstmate');
		expect(asking.attention?.owner).toBe('firstmate');
		const mergedHeld = one(
			{ id: 'a', pr, state: 'done', backlog: hold },
			ctx({ review: review({ prState: 'merged' }) })
		);
		expect(mergedHeld.status).toBe('needs-decision');
		expect(mergedHeld.attention?.owner).toBe('captain');
	});

	it('a closed or merged PR keeps a question recorded only under its key', () => {
		const keyOnly = {
			id: 'a',
			pr,
			state: 'parked',
			decisions: [{ key: 'reopen', verb: 'needs-decision', summary: '' }]
		};
		for (const prState of ['closed', 'merged']) {
			const t = one(keyOnly, ctx({ review: review({ prState }) }));
			expect(t.status).not.toBe('closed');
			expect(t.status).not.toBe('landed');
		}
	});

	it('yolo on: Firstmate merges a green PR itself', () => {
		const t = one(
			{ id: 'a', pr, yolo: 'on', ...monitor },
			ctx({ review: review({ ciChecks: 'green' }) })
		);
		expect(t.status).toBe('working');
		expect(t.attention).toBeNull();
		expect(t.passage.steps[t.passage.current].key).toBe('pr');
		expect(harbour([t], 0).needsYou).toEqual([]);
	});
});

describe('backlog-only tasks', () => {
	it('derives queued and landed tasks from the backlog', () => {
		const { tasks } = derive(
			[],
			[
				backlogRow('q', 'queued', { unresolved_blocker_ids: ['x'] }),
				backlogRow('d', 'done', { pr_url: 'https://g/pull/3' })
			]
		);
		expect(tasks.find((t) => t.id === 'q')).toMatchObject({
			status: 'queued',
			summary: 'Waiting on x.'
		});
		const d = tasks.find((t) => t.id === 'd')!;
		expect(d.status).toBe('landed');
		expect(d.completedOn).toBe('2026-10-10');
		expect(d.passage.steps[d.passage.current].key).toBe('landed');
	});

	it('treats an empty completion verb as done', () => {
		const { tasks } = derive(
			[],
			[backlogRow('x', 'done', { completion: { verb: '', date: '2026-10-10' } })]
		);
		expect(tasks[0].summary).toBe('Done on 2026-10-10.');
	});

	it('does not duplicate a live task that also has a backlog row', () => {
		const { tasks } = derive([taskRow({ id: 'a' })], [backlogRow('a', 'in_flight')]);
		expect(tasks.filter((t) => t.id === 'a')).toHaveLength(1);
	});
});

describe('ledger facts', () => {
	it('adds worker model, exact merge time and reported previews', () => {
		const ledger = new LedgerReader('/nonexistent');
		ledger.ingest(
			JSON.stringify({
				v: 1,
				ts: 100,
				event: 'task.dispatched',
				task: 'd',
				kind: 'ship',
				project: 'wheelhouse',
				harness: 'codex',
				model: 'gpt-5'
			})
		);
		ledger.ingest(
			JSON.stringify({
				v: 1,
				ts: 150,
				event: 'task.status',
				task: 'd',
				state: 'note',
				key: null,
				text: ' preview http://127.0.0.1:5173/'
			})
		);
		ledger.ingest(
			JSON.stringify({
				v: 1,
				ts: 200,
				event: 'task.merged',
				task: 'd',
				via: 'pr',
				pr: 'https://g/pull/3'
			})
		);
		const { tasks } = derive([], [backlogRow('d', 'done')], ctx({ ledger: ledger.state().tasks }));
		expect(tasks[0].worker).toMatchObject({ harness: 'codex', model: 'gpt-5', modelKnown: true });
		expect(tasks[0].mergedAt).toBe(new Date(200_000).toISOString());
		expect(tasks[0].preview?.url).toBe('http://127.0.0.1:5173/');
	});
});

describe('what the card says', () => {
	const RUN = '01M4NJ6EHNE0QZP9W6AWCZE7ET';
	const ASK = `ask-user findings=task-section-pin-after-step,example-plugin-enabled-by-default file=/Users/me/Dev/spikes /firstmate/data/wh-plugins/nm-${RUN}-findings.txt`;

	it('a short title without the project prefix, keeping the full title', () => {
		const t = one({ id: 'a', backlog: { title: 'wheelhouse: task-focused Bridge' } });
		expect(t.title).toBe('wheelhouse: task-focused Bridge');
		expect(t.shortTitle).toBe('Task-focused Bridge');
	});

	it('the worker’s window name from its endpoint target', () => {
		expect(one({ id: 'wh-plugins' }).worker?.name).toBe('fm-wh-plugins');
	});

	it('a decision raised to Firstmate in plain words, never the raw line', () => {
		const t = one({
			id: 'a',
			decisions: [{ key: `nm-${RUN}-review`, verb: 'needs-decision', summary: ASK }],
			lastEvent: { state: 'needs-decision', note: ASK, age_seconds: 60 }
		});
		expect(t.status).toBe('with-firstmate');
		expect(t.attention?.text).toBe('Review raised 2 questions; Firstmate is deciding');
		expect(t.summary).toBe('Review raised 2 questions; Firstmate is deciding');
		expect(t.summaryRaw).toBe(ASK);
		expect(t.activity).toEqual({
			text: 'Review raised 2 questions; Firstmate is deciding',
			at: new Date((1_791_700_000 - 60) * 1000).toISOString(),
			source: 'status'
		});
	});

	it('Now: the latest status line in plain words, with its time', () => {
		const t = one({
			id: 'a',
			lastEvent: {
				state: 'working',
				note: 'setup done on fm/a; implementing sessions feature',
				age_seconds: 600
			}
		});
		expect(t.busy).toBe(true);
		expect(t.summary).toBe('Implementing sessions feature (10 min ago)');
		expect(t.activity).toMatchObject({ text: 'Implementing sessions feature', source: 'status' });
	});

	it('Now: the validation step while a run works, else what crew state reads from it', () => {
		const pipeline = {
			step: 'test',
			label: 'Tests',
			startedAt: '2026-10-11T05:00:00Z',
			round: null,
			steps: [],
			outcome: 'running' as const,
			gate: null,
			answered: false,
			roundStartedAt: null,
			ci: null,
			observedAt: null
		};
		const running = one(
			{ id: 'a', source: 'run-step', detail: `validating (running) · run: ${RUN}` },
			ctx({ live: new Map([['a', { pipeline, filesChanged: 4 }]]) })
		);
		expect(running.activity).toEqual({
			text: 'Validating: tests step',
			at: '2026-10-11T05:00:00Z',
			source: 'pipeline'
		});
		expect(running.pipeline).toEqual(pipeline);
		expect(running.filesChanged).toBe(4);
		const parked = one({
			id: 'b',
			state: 'parked',
			source: 'run-step',
			detail: `parked at review: 3 finding(s) · run: ${RUN}`
		});
		expect(parked.busy).toBe(false);
		expect(parked.summary).toBe('Review found 3 issues; waiting on a decision');
		expect(parked.activity).toMatchObject({
			text: 'Review found 3 issues; waiting on a decision',
			source: 'state'
		});
	});

	it('not busy when the crew-state read is stale', () => {
		expect(one({ id: 'a', freshness: 'stale' }).busy).toBe(false);
	});

	it('lost contact keeps its last report as history, without the raw detail', () => {
		const t = one({ id: 'a', endpointExists: false });
		expect(t.activity).toMatchObject({ text: 'Did a thing', history: 'last-report' });
		expect(t.summary).toMatch(/terminal is gone/);
	});
});

describe('projects', () => {
	it('groups by repo and reads descriptions from the registry', () => {
		const { projects } = derive(
			[taskRow({ id: 'a' })],
			[backlogRow('b', 'queued', { repo: 'docket' })],
			ctx({
				registry: parseProjectsRegistry('- wheelhouse [prod] - Local web UI (added 2026-10-10)\n')
			})
		);
		expect(projects.map((p) => p.id)).toEqual(['docket', 'wheelhouse']);
		expect(projects.find((p) => p.id === 'wheelhouse')?.description).toBe('Local web UI');
		expect(projects.find((p) => p.id === 'wheelhouse')?.posture).toBe('prod');
		expect(projects.find((p) => p.id === 'docket')?.registered).toBe(false);
	});

	it('lists every registered project, with or without tasks', () => {
		const { projects } = derive(
			[],
			[backlogRow('b', 'queued', { repo: 'docket' })],
			ctx({
				registry: parseProjectsRegistry(
					'- docket - Team memory\n- casebook [no-mistakes-prod-only +yolo] - Cases (added 2026-10-25)\n'
				)
			})
		);
		expect(projects.map((p) => p.id)).toEqual(['casebook', 'docket']);
		const casebook = projects.find((p) => p.id === 'casebook')!;
		expect(casebook).toMatchObject({
			description: 'Cases',
			posture: 'no-mistakes-prod-only +yolo',
			registered: true
		});
		expect(projects.find((p) => p.id === 'docket')?.posture).toBeNull();
	});
});

it('prNumber reads GitHub PR URLs', () => {
	expect(prNumber('https://github.com/a/b/pull/36')).toBe(36);
	expect(prNumber('https://example.com/x')).toBeNull();
});

describe('captain holds about another task', () => {
	it('shows a captain hold about another task’s work with that task’s preview and board', () => {
		const ledger = new LedgerReader('/nonexistent');
		const note = (ts: number, text: string) =>
			ledger.ingest(
				JSON.stringify({
					v: 1,
					ts,
					event: 'task.status',
					task: 'work',
					state: 'note',
					key: null,
					text
				})
			);
		note(150, ' preview http://127.0.0.1:4531/tasks/lumen/live?back=/');
		note(160, ' board http://127.0.0.1:4387/session/abc');
		const hold = (id: string, body: string) =>
			backlogRow(id, 'queued', {
				captain_actionable: true,
				hold_reason: 'Try the preview and say go?',
				body_excerpt: body
			});
		const { tasks } = derive(
			[taskRow({ id: 'work' })],
			[
				hold('work-go', 'Try it.\nCaptain hold set: 2026-11-19\nCaptain hold origin: work\n'),
				hold('other-go', 'Captain hold origin: nobody\n'),
				hold('plain-go', 'A call of its own.'),
				// As Firstmate's snapshot carries a body: its lines, and an excerpt of them on one line.
				backlogRow('line-go', 'queued', {
					captain_actionable: true,
					hold_reason: 'Try the preview and say go?',
					body_lines: [
						'Captain hold set: 2026-11-19T18:10:16Z',
						'Captain hold origin: work',
						'Try it.'
					],
					body_excerpt: 'Captain hold set: 2026-11-19T18:10:16Z Captain hold origin: work Try it.'
				})
			],
			ctx({ ledger: ledger.state().tasks })
		);
		const by = (id: string) => tasks.find((t) => t.id === id)!;
		expect(by('work').preview?.url).toBe('http://127.0.0.1:4531/tasks/lumen/live?back=/');
		expect(by('work-go').preview).toEqual(by('work').preview);
		expect(by('work-go').board).toEqual(by('work').board);
		expect(by('line-go').preview).toEqual(by('work').preview);
		// An origin that is not in the fleet, or none at all: nothing to borrow.
		expect(by('other-go').preview).toBeNull();
		expect(by('plain-go').preview).toBeNull();
	});
});

describe('the work a task continues', () => {
	it('reads its origin from a hold’s stamp, else an Origin: line, live or backlog-only', () => {
		const { tasks } = derive(
			[
				taskRow({
					id: 'rework',
					backlog: { body_lines: ['Origin: work', 'Re-shoot it steadier.'] }
				}),
				taskRow({ id: 'work' })
			],
			[
				backlogRow('work-go', 'queued', {
					captain_actionable: true,
					hold_reason: 'Go?',
					body_lines: ['Captain hold set: 2026-11-19', 'Captain hold origin: work', 'Origin: work']
				}),
				backlogRow('again', 'queued', { body_lines: ['Try again.', '  Origin: rework.'] }),
				// One line in the excerpt, the stamp after the set stamp.
				backlogRow('line-go', 'done', {
					body_excerpt: 'Captain hold set: 2026-11-19T18:10:16Z Captain hold origin: work Try it.'
				}),
				backlogRow('self', 'queued', { body_lines: ['Origin: self'] }),
				backlogRow('prose', 'queued', { body_lines: ['The Origin: work line is in the middle.'] }),
				backlogRow('plain', 'queued', { body_lines: ['A task of its own.'] })
			]
		);
		const origin = (id: string) => tasks.find((t) => t.id === id)?.origin;
		expect(origin('rework')).toBe('work');
		expect(origin('work-go')).toBe('work');
		expect(origin('again')).toBe('rework');
		expect(origin('line-go')).toBe('work');
		expect(origin('self')).toBeNull();
		expect(origin('prose')).toBeNull();
		expect(origin('plain')).toBeNull();
		expect(origin('work')).toBeNull();
	});
});

describe('state when crew state reads unknown', () => {
	// Status lines as a real Firstmate home's fleet ledger records them (state/fleet-ledger.jsonl).
	const ledgerOf = (task: string, lines: [number, string, string | null, string][]) => {
		const ledger = new LedgerReader('/nonexistent');
		for (const [ts, state, key, text] of lines)
			ledger.ingest(JSON.stringify({ v: 1, ts, event: 'task.status', task, state, key, text }));
		return ledger.state().tasks;
	};
	const idle = {
		state: 'unknown',
		source: 'none',
		detail: 'no current-state source available'
	} as const;
	const scout = (
		lines: [number, string, string | null, string][],
		records = [] as Record<string, unknown>[]
	) =>
		derive(
			[taskRow({ id: 'trust', kind: 'scout', reportPresent: true, ...idle })],
			records,
			ctx({ ledger: ledgerOf('trust', lines) })
		).tasks.find((t) => t.id === 'trust')!;
	const SCOUTED: [number, string, string | null, string][] = [
		[100, 'working', null, ' scouting docket + docket-cloud for trust/source-policy design spec'],
		[200, 'note', null, ' preview http://127.0.0.1:4871/'],
		[
			300,
			'needs-decision',
			'trust-design-calls',
			' report.md complete (preview http://127.0.0.1:4871/); it has 9 captain calls (report §9, D1-D9) - please register one captain-held task for them and attest completion.'
		]
	];
	const step = (t: { passage: { steps: { key: string }[]; current: number } }) =>
		t.passage.steps[t.passage.current].key;

	it('a scout whose calls Firstmate holds for the captain waits on the captain’s call', () => {
		const t = scout([
			...SCOUTED,
			[400, 'captain-held', 'trust-design-calls', ' tracked by trust-design-calls']
		]);
		expect(t.status).toBe('waiting');
		expect(t.statusLabel).toBe('Waiting on your call');
		expect(t.summary).toBe('Your call is waiting in Decisions.');
		// Asked once, in the hold: the scout itself does not ask again.
		expect(t.attention).toBeNull();
		expect(step(t)).toBe('decision');
		expect(t.passage.steps.find((s) => s.key === 'report')?.state).toBe('done');
	});

	it('names the hold that carries the call when Firstmate registered one', () => {
		const hold = backlogRow('trust-design-calls', 'queued', {
			title: 'Docket trust design: accept the 9 recommendations?',
			kind: 'decision',
			captain_actionable: true,
			hold_reason: 'Accept all recommendations?',
			body_excerpt:
				'Captain hold set: 2026-11-19T17:53:19Z\nCaptain hold origin: trust\n\nThe design is ready.'
		});
		// The hold alone puts the task at Your call, even before any status line says so.
		const t = scout(SCOUTED.slice(0, 1), [hold]);
		expect(t.status).toBe('waiting');
		expect(t.summary).toBe(
			'Your call is waiting in Decisions: Docket trust design: accept the 9 recommendations?.'
		);
		expect(step(t)).toBe('decision');
	});

	it('once Firstmate closes the hold, the scout with its report is Report ready', () => {
		const HELD: [number, string, string | null, string][] = [
			...SCOUTED,
			[400, 'captain-held', 'trust-design-calls', ' tracked by trust-design-calls']
		];
		// The hold is done, and the worker wrote no resolved line of its own.
		const answered = backlogRow('trust-design-calls', 'done', {
			kind: 'decision',
			completion: { verb: 'done', date: '2026-11-20' },
			body_excerpt: 'Captain hold origin: trust\n'
		});
		const t = scout(HELD, [answered]);
		expect(t.status).toBe('done');
		expect(t.statusLabel).toBe('Report ready');
		expect(t.attention).toBeNull();
		// A hold named only as `tracked by <hold>` closes the same way.
		const byText = scout(
			[...SCOUTED, [400, 'captain-held', 'calls', ' tracked by trust-design-calls']],
			[answered]
		);
		expect(byText.status).toBe('done');
	});

	it('an open question goes to Firstmate first', () => {
		const t = scout(SCOUTED);
		expect(t.status).toBe('with-firstmate');
		expect(t.attention?.owner).toBe('firstmate');
		expect(t.attention?.text).toMatch(/9 captain calls/);
	});

	it('a resolved question no longer stands: the line before it does', () => {
		const lines: [number, string, string | null, string][] = [
			[100, 'working', null, ' building the trust editor'],
			[300, 'needs-decision', 'which-way', ' A or B?'],
			[400, 'resolved', 'which-way', ' answered: A']
		];
		const t = derive([taskRow({ id: 'w', ...idle })], [], ctx({ ledger: ledgerOf('w', lines) }))
			.tasks[0];
		expect(t.status).toBe('working');
		// A scout with its report in, whose question was answered, has finished.
		expect(
			scout([...SCOUTED, [400, 'resolved', 'trust-design-calls', ' answered: accept all']]).status
		).toBe('done');
	});

	it('without a ledger, a held line whose hold is done no longer waits on the captain', () => {
		const answered = backlogRow('trust-design-calls', 'done', { kind: 'decision' });
		const held = {
			id: 'trust',
			kind: 'scout',
			reportPresent: true,
			...idle,
			lastEvent: { state: 'captain-held', note: 'tracked by trust-design-calls', age_seconds: 60 }
		};
		const t = derive([taskRow(held)], [answered]).tasks.find((x) => x.id === 'trust')!;
		expect(t.status).toBe('done');
		expect(t.statusLabel).toBe('Report ready');
		const open = derive([taskRow(held)]).tasks[0];
		expect(open.statusLabel).toBe('Waiting on your call');
	});

	it('a finished scout with its report is Report ready', () => {
		const t = scout([...SCOUTED.slice(0, 2), [300, 'done', null, ' report.md complete']]);
		expect(t.status).toBe('done');
		expect(t.statusLabel).toBe('Report ready');
		expect(step(t)).toBe('report');
	});

	it('paused and blocked lines read as waiting and blocked; an unkeyed resolved closes a wait', () => {
		const paused = (lines: [number, string, string | null, string][]) =>
			derive([taskRow({ id: 'p', ...idle })], [], ctx({ ledger: ledgerOf('p', lines) })).tasks[0];
		expect(
			paused([[100, 'paused', null, ' release PR open at head ca22587; waiting for its CI']]).status
		).toBe('waiting');
		expect(paused([[100, 'blocked', null, ' launched in primary checkout']]).status).toBe(
			'blocked'
		);
		expect(
			paused([
				[100, 'working', null, ' building'],
				[200, 'paused', null, ' waiting on the pipeline'],
				[300, 'resolved', null, ' pipeline drive call returned at ci gate']
			]).status
		).toBe('working');
	});

	it('without a ledger the status log’s last line stands in', () => {
		const t = one({
			id: 'a',
			kind: 'scout',
			reportPresent: true,
			...idle,
			lastEvent: { state: 'done', note: 'report.md complete', age_seconds: 60 }
		});
		expect(t.status).toBe('done');
		expect(t.statusLabel).toBe('Report ready');
	});

	it('notes alone say nothing: the state stays unknown', () => {
		const t = scout([[200, 'note', null, ' preview http://127.0.0.1:4871/']]);
		expect(t.status).toBe('unknown');
	});

	it('crew state that reads the worker at work wins over a hold naming it', () => {
		const hold = backlogRow('go', 'queued', {
			captain_actionable: true,
			body_excerpt: 'Captain hold origin: busy\n'
		});
		const t = derive([taskRow({ id: 'busy', state: 'working' })], [hold]).tasks.find(
			(x) => x.id === 'busy'
		)!;
		expect(t.status).toBe('working');
	});
});
