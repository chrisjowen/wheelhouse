import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TaskSummary } from '../../types';
import {
	FleetReviews,
	parseGhPr,
	parseKept,
	REVIEWS_SCHEMA,
	taskPull,
	type PrFacts
} from './fleet-reviews';
import { fleetsRequest, parserFor } from './fleets';

const URL1 = 'https://github.com/ChrisJOwen/Wheelhouse/pull/412';
const URL2 = 'https://github.com/chrisjowen/wheelhouse/pull/413';

const task = (id: string, url: string | null, extra: Partial<TaskSummary> = {}) =>
	({
		id,
		projectId: 'wheelhouse',
		pr: url ? { url, number: Number(url.split('/').pop()) } : null,
		mergedAt: null,
		...extra
	}) as TaskSummary;

const topic = (id: string) => ({ id, kind: 'review', title: 'Retry', state: 'open' });

let dir: string;
let now: number;
let prs: Map<string, PrFacts | null>;
let call: ReturnType<typeof vi.fn>;
let reviews: FleetReviews;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-fleet-reviews-'));
	now = 1_000_000;
	prs = new Map([
		[
			URL1,
			{
				title: 'Retry the gateway handshake',
				state: 'open',
				draft: false,
				add: 40,
				del: 3,
				files: 2
			}
		],
		[URL2, { title: 'Second', state: 'open', draft: false }]
	]);
	call = vi.fn(async (_m: string, p: string) =>
		p.endsWith('/reviews')
			? { ok: true, value: { topic: topic('t-1'), opened: true } }
			: { ok: true, value: { topic: topic('t-1'), changed: true } }
	);
	reviews = new FleetReviews(path.join(dir, 'reviews.json'), {
		call: call as never,
		pr: async (url) => prs.get(url) ?? null,
		now: () => now
	});
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('the §6.14 review requests', () => {
	it('lets only the comms review paths through, each with its parser', () => {
		expect(fleetsRequest('POST', '/v1/fleets/larkspur/comms/reviews')).toBe(true);
		expect(fleetsRequest('POST', '/v1/fleets/larkspur/comms/reviews/state')).toBe(true);
		expect(fleetsRequest('GET', '/v1/fleets/larkspur/comms/reviews')).toBe(false);
		expect(fleetsRequest('POST', '/v1/fleets/larkspur/comms/reviews/verdict')).toBe(false);
		const review = parserFor('POST', '/v1/fleets/larkspur/comms/reviews')!;
		expect(review({ topic: topic('t-1'), opened: true })).toMatchObject({
			topic: { id: 't-1' },
			opened: true
		});
		expect(review({ topic: { ...topic('t-1'), kind: 'question' } })).toBeNull();
		const state = parserFor('POST', '/v1/fleets/larkspur/comms/reviews/state')!;
		expect(state({ topic: { ...topic('t-1'), state: 'merged' }, changed: true })).toMatchObject({
			topic: { state: 'merged' },
			changed: true
		});
	});
});

describe('taskPull and parseGhPr', () => {
	it('takes a github.com PR only, its repo in lower case', () => {
		expect(taskPull(task('a', URL1))).toEqual({
			url: URL1,
			repo: 'chrisjowen/wheelhouse',
			number: 412
		});
		expect(taskPull(task('a', 'https://gitlab.com/x/y/-/merge_requests/1'))).toBeNull();
		expect(taskPull(task('a', null))).toBeNull();
	});

	it('reads gh pr view, refusing what it cannot use', () => {
		expect(
			parseGhPr({
				title: ' T ',
				state: 'MERGED',
				isDraft: false,
				additions: 4,
				deletions: 1,
				changedFiles: 1
			})
		).toEqual({ title: 'T', state: 'merged', draft: false, add: 4, del: 1, files: 1 });
		expect(parseGhPr({ title: 'T', state: 'WEIRD' })).toBeNull();
		expect(parseGhPr({ title: '', state: 'OPEN' })).toBeNull();
		expect(parseGhPr({ title: 'T', state: 'OPEN', additions: -1 })).toEqual({
			title: 'T',
			state: 'open',
			draft: false
		});
	});
});

describe('asking the fleet to review', () => {
	it('sends the PR as GitHub has it and keeps the topic', async () => {
		const got = await reviews.ask('larkspur', task('fm-a', URL1));
		expect(got).toMatchObject({
			ok: true,
			opened: true,
			asked: { fleet: 'larkspur', topic: 't-1', state: 'open', auto: false }
		});
		expect(call).toHaveBeenCalledWith('POST', '/v1/fleets/larkspur/comms/reviews', {
			pr: {
				repo: 'chrisjowen/wheelhouse',
				number: 412,
				url: URL1,
				title: 'Retry the gateway handshake',
				add: 40,
				del: 3,
				files: 2
			}
		});
		expect(await reviews.askedFor(task('fm-a', URL1))).toHaveLength(1);
		const kept = parseKept(JSON.parse(await readFile(path.join(dir, 'reviews.json'), 'utf8')));
		expect(kept.asked[0]).toMatchObject({ url: URL1, task: 'fm-a', project: 'wheelhouse' });
	});

	it('asking again keeps one record', async () => {
		await reviews.ask('larkspur', task('fm-a', URL1));
		now += 5000;
		await reviews.ask('larkspur', task('fm-a', URL1));
		const asked = await reviews.askedFor(task('fm-a', URL1));
		expect(asked).toHaveLength(1);
		expect(asked[0].askedAt).toBe(1_000_000);
	});

	it('refuses a task with no PR, a non-GitHub PR, a bad fleet, and a PR not open, without asking', async () => {
		expect(await reviews.ask('larkspur', task('a', null))).toMatchObject({
			ok: false,
			status: 422
		});
		expect(await reviews.ask('larkspur', task('a', 'https://example.com/pr/1'))).toMatchObject({
			ok: false,
			status: 422
		});
		expect(await reviews.ask('Not A Slug', task('a', URL1))).toMatchObject({
			ok: false,
			status: 400
		});
		prs.set(URL1, { title: 'T', state: 'merged', draft: false });
		expect(await reviews.ask('larkspur', task('a', URL1))).toMatchObject({
			ok: false,
			status: 409
		});
		prs.set(URL1, null);
		expect(await reviews.ask('larkspur', task('a', URL1))).toMatchObject({
			ok: false,
			status: 502
		});
		expect(call).not.toHaveBeenCalled();
	});

	it("passes on Fleetyard's refusal (someone else asked for this PR) and keeps nothing", async () => {
		call.mockResolvedValueOnce({
			ok: false,
			status: 409,
			code: 'not_yours',
			message: 'Someone else asked.',
			manage: null
		});
		expect(await reviews.ask('larkspur', task('a', URL1))).toEqual({
			ok: false,
			status: 409,
			message: 'Someone else asked.'
		});
		expect(await reviews.askedFor(task('a', URL1))).toEqual([]);
	});
});

describe('following a PR put to the fleet', () => {
	it('tells the fleet once when the PR merges (from the recorded merge)', async () => {
		await reviews.ask('larkspur', task('fm-a', URL1));
		call.mockClear();
		const merged = task('fm-a', URL1, { mergedAt: '2026-12-10T00:00:00Z' });
		await reviews.sweep([merged]);
		expect(call).toHaveBeenCalledWith('POST', '/v1/fleets/larkspur/comms/reviews/state', {
			repo: 'chrisjowen/wheelhouse',
			number: 412,
			state: 'merged'
		});
		call.mockClear();
		await reviews.sweep([merged]);
		expect(call).not.toHaveBeenCalled();
		expect((await reviews.askedFor(merged))[0].state).toBe('merged');
	});

	it('tells the fleet when GitHub says closed, once its read is stale', async () => {
		await reviews.ask('larkspur', task('fm-a', URL1));
		call.mockClear();
		prs.set(URL1, { title: 'T', state: 'closed', draft: false });
		await reviews.sweep([task('fm-a', URL1)]);
		expect(call).not.toHaveBeenCalled(); // the ask's own read is still fresh
		now += 3 * 60_000;
		await reviews.sweep([task('fm-a', URL1)]);
		expect(call).toHaveBeenCalledWith(
			'POST',
			'/v1/fleets/larkspur/comms/reviews/state',
			expect.objectContaining({ state: 'closed' })
		);
	});

	it('stops following a PR the fleet no longer has', async () => {
		await reviews.ask('larkspur', task('fm-a', URL1));
		call.mockResolvedValueOnce({
			ok: false,
			status: 404,
			code: 'not_found',
			message: 'gone',
			manage: null
		});
		await reviews.sweep([task('fm-a', URL1, { mergedAt: '2026-12-10T00:00:00Z' })]);
		expect(await reviews.askedFor(task('fm-a', URL1))).toEqual([]);
	});

	it('tries again later when the gateway cannot be reached', async () => {
		await reviews.ask('larkspur', task('fm-a', URL1));
		const merged = task('fm-a', URL1, { mergedAt: '2026-12-10T00:00:00Z' });
		call.mockResolvedValueOnce({
			ok: false,
			status: 502,
			code: null,
			message: 'down',
			manage: null
		});
		await reviews.sweep([merged]);
		expect((await reviews.askedFor(merged))[0].state).toBe('open');
		await reviews.sweep([merged]);
		expect((await reviews.askedFor(merged))[0].state).toBe('merged');
	});
});

describe("a project's opt-in", () => {
	it('is off by default and asks nothing', async () => {
		expect(await reviews.optIn('wheelhouse')).toBeNull();
		await reviews.sweep([task('fm-a', URL1)]);
		expect(call).not.toHaveBeenCalled();
	});

	it("on, asks for each new ready PR once, leaving the PRs it had and other projects' alone", async () => {
		await reviews.setOptIn('wheelhouse', 'larkspur', [URL1]);
		prs.set(URL2, { title: 'Second', state: 'open', draft: true });
		const tasks = [
			task('fm-a', URL1),
			task('fm-b', URL2),
			task('fm-c', 'https://github.com/o/r/pull/9', { projectId: 'other' })
		];
		await reviews.sweep(tasks);
		expect(call).not.toHaveBeenCalled(); // URL1 was there before; URL2 is a draft
		prs.set(URL2, { title: 'Second', state: 'open', draft: false });
		now += RETRY;
		await reviews.sweep(tasks);
		expect(call).toHaveBeenCalledTimes(1);
		expect(call.mock.calls[0][2]).toMatchObject({ pr: { url: URL2, number: 413 } });
		expect((await reviews.askedFor(task('fm-b', URL2)))[0]).toMatchObject({
			auto: true,
			fleet: 'larkspur'
		});
		call.mockClear();
		await reviews.sweep(tasks);
		expect(call).not.toHaveBeenCalled();
	});

	it('off again, asks nothing more', async () => {
		await reviews.setOptIn('wheelhouse', 'larkspur', []);
		expect(await reviews.setOptIn('wheelhouse', null, [])).toBeNull();
		await reviews.sweep([task('fm-b', URL2)]);
		expect(call).not.toHaveBeenCalled();
	});
});

const RETRY = 10 * 60_000;

describe('parseKept', () => {
	it('drops what it cannot read', () => {
		expect(parseKept({ schema: 'other' })).toEqual({
			schema: REVIEWS_SCHEMA,
			asked: [],
			projects: {}
		});
		const kept = parseKept({
			schema: REVIEWS_SCHEMA,
			asked: [
				{ fleet: 'Bad Slug' },
				{ fleet: 'f', url: URL1, repo: 'r', number: 1, topic: 't', state: 'open' }
			],
			projects: { a: { fleet: 'f', before: [URL1, 3] }, b: { fleet: '' } }
		});
		expect(kept.asked).toHaveLength(1);
		expect(kept.projects).toEqual({ a: { fleet: 'f', since: 0, before: [URL1] } });
	});
});
