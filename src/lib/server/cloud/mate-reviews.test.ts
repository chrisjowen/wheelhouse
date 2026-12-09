import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { fleetsRequest, parserFor } from './fleets';
import {
	askNote,
	checkVerdict,
	MATE_REVIEWS_SCHEMA,
	MateReviews,
	noteRequestId,
	parseKept,
	verdictClientId,
	type SendNote
} from './mate-reviews';

/**
 * The captain's first mate sent to review a PR in a fleet's comms, and its verdict: one
 * note per ask, only for an open GitHub PR topic; a verdict only for an ask kept here,
 * once, with a client id fixed by the ask.
 */

const TOPIC = '0b5c6a8e-1d2f-4a3b-9c8d-7e6f5a4b3c2d';
const OTHER = '1b5c6a8e-1d2f-4a3b-9c8d-7e6f5a4b3c2d';
const PR = 'https://github.com/harbor/ledger/pull/20';

const topic = (over: Record<string, unknown> = {}) => ({
	id: TOPIC,
	kind: 'review',
	title: 'Cap the retry backoff',
	state: 'open',
	pr: { url: `${PR}#discussion`, repo: 'harbor/ledger', number: 20 },
	...over
});
const event = (cursor: number, kind: string) => ({
	cursor,
	topic: TOPIC,
	kind,
	at: 1,
	actor: { id: 'u-1', name: 'Ann', login: 'ann', mate: kind === 'review.verdict' },
	body: {}
});

let dir: string;
let topics: Record<string, unknown>[];
let askCursor: number;
let call: ReturnType<typeof vi.fn>;
let note: Mock<SendNote>;
let mates: MateReviews;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-mate-reviews-'));
	topics = [topic()];
	askCursor = 41;
	call = vi.fn(async (method: string, p: string, body?: Record<string, unknown>) => {
		if (p.endsWith('/snapshot')) return { ok: true, value: { topics } };
		if (p.endsWith('/ask'))
			return {
				ok: true,
				value: { topic: topic(), event: event(askCursor, 'review.asked'), opened: true }
			};
		if (p.endsWith('/verdict'))
			return {
				ok: true,
				value: { topic: topic(), event: { ...event(50, 'review.verdict'), body }, replay: false }
			};
		throw new Error(`unexpected ${method} ${p}`);
	});
	note = vi.fn<SendNote>(async () => ({ ok: true }));
	mates = new MateReviews(path.join(dir, 'mate-reviews.json'), {
		call: call as never,
		now: () => 7
	});
});
afterEach(() => rm(dir, { recursive: true, force: true }));

const said = {
	verdict: 'comments' as const,
	summary: 'Works; cap the backoff.',
	notes: ['Cap it at 30 s.']
};

describe('the §6.14 ask and verdict requests', () => {
	it('lets only a topic’s ask and verdict through, each with its parser', () => {
		expect(fleetsRequest('POST', `/v1/fleets/larkspur/comms/${TOPIC}/ask`)).toBe(true);
		expect(fleetsRequest('POST', `/v1/fleets/larkspur/comms/${TOPIC}/verdict`)).toBe(true);
		expect(fleetsRequest('GET', `/v1/fleets/larkspur/comms/${TOPIC}/verdict`)).toBe(false);
		expect(fleetsRequest('POST', '/v1/fleets/larkspur/comms/room/verdict')).toBe(false);
		const ask = parserFor('POST', `/v1/fleets/larkspur/comms/${TOPIC}/ask`)!;
		expect(ask({ topic: topic(), event: event(41, 'review.asked'), opened: true })).toMatchObject({
			topic: { id: TOPIC },
			event: { cursor: 41 },
			opened: true
		});
		expect(ask({ topic: topic(), event: event(41, 'post') })).toBeNull();
		const verdict = parserFor('POST', `/v1/fleets/larkspur/comms/${TOPIC}/verdict`)!;
		expect(
			verdict({ topic: topic(), event: event(50, 'review.verdict'), replay: true })
		).toMatchObject({
			replay: true
		});
		expect(
			verdict({ topic: { ...topic(), kind: 'question' }, event: event(50, 'review.verdict') })
		).toBeNull();
	});
});

describe('asking the captain’s first mate', () => {
	it('asks the fleet, keeps the ask, and sends Firstmate one note with the PR and how to answer', async () => {
		const got = await mates.ask('larkspur', TOPIC, note);
		expect(got).toMatchObject({ ok: true, opened: true, event: { cursor: 41 } });
		expect(call).toHaveBeenCalledWith('POST', `/v1/fleets/larkspur/comms/${TOPIC}/ask`, {});
		const [requestId, text] = note.mock.calls[0];
		expect(requestId).toBe(`fleet-review:larkspur:${TOPIC}:41`);
		// Only the PR's own address, without what follows it.
		expect(text).toBe(askNote('larkspur', TOPIC, PR));
		expect(text).toContain(`wheelhouse fleet verdict ${TOPIC} --verdict approve|comments|changes`);
		expect(text).not.toContain('#discussion');
		expect(text).not.toContain('Cap the retry backoff');
		expect(await mates.open(TOPIC)).toMatchObject({
			fleet: 'larkspur',
			url: PR,
			ask: 41,
			answered: null
		});
		const kept = JSON.parse(await readFile(path.join(dir, 'mate-reviews.json'), 'utf8'));
		expect(kept).toMatchObject({ schema: MATE_REVIEWS_SCHEMA, asks: [{ topic: TOPIC, ask: 41 }] });
	});

	it('asking again while the ask is open sends the same note id, so Firstmate hears it once', async () => {
		await mates.ask('larkspur', TOPIC, note);
		await mates.ask('larkspur', TOPIC, note);
		expect(note.mock.calls.map((c) => c[0])).toEqual([
			noteRequestId({ fleet: 'larkspur', topic: TOPIC, ask: 41 }),
			noteRequestId({ fleet: 'larkspur', topic: TOPIC, ask: 41 })
		]);
	});

	it('asks nothing of the fleet when Firstmate can’t be told, or the topic is no open GitHub PR', async () => {
		expect(await mates.ask('larkspur', TOPIC, null)).toMatchObject({ ok: false, status: 503 });
		expect(await mates.ask('larkspur', OTHER, note)).toMatchObject({ ok: false, status: 404 });
		topics = [topic({ state: 'merged' })];
		expect(await mates.ask('larkspur', TOPIC, note)).toMatchObject({ ok: false, status: 409 });
		topics = [topic({ pr: { url: 'https://evil.example/pull/1' } })];
		expect(await mates.ask('larkspur', TOPIC, note)).toMatchObject({ ok: false, status: 422 });
		topics = [topic({ kind: 'question' })];
		expect(await mates.ask('larkspur', TOPIC, note)).toMatchObject({ ok: false, status: 404 });
		expect(call.mock.calls.some((c) => String(c[1]).endsWith('/ask'))).toBe(false);
		expect(note).not.toHaveBeenCalled();
	});

	it('says so when the fleet heard the ask but Firstmate did not get the note', async () => {
		note.mockResolvedValueOnce({ ok: false, error: 'the inbox is full' });
		expect(await mates.ask('larkspur', TOPIC, note)).toMatchObject({
			ok: false,
			status: 502,
			message: expect.stringContaining('the inbox is full')
		});
		// The ask is kept, so the verdict still lands once Firstmate is told again.
		expect(await mates.open(TOPIC)).toMatchObject({ ask: 41 });
	});
});

describe('the first mate’s verdict', () => {
	it('answers an open ask once, with the ask’s client id, then is closed', async () => {
		await mates.ask('larkspur', TOPIC, note);
		const got = await mates.verdict(TOPIC, said);
		expect(got).toMatchObject({ ok: true, fleet: 'larkspur', event: { cursor: 50 } });
		expect(call).toHaveBeenLastCalledWith('POST', `/v1/fleets/larkspur/comms/${TOPIC}/verdict`, {
			...said,
			clientId: verdictClientId({ topic: TOPIC, ask: 41 })
		});
		expect(verdictClientId({ topic: TOPIC, ask: 41 })).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
		expect(await mates.open(TOPIC)).toBeNull();
		expect(await mates.verdict(TOPIC, said)).toMatchObject({
			ok: false,
			status: 409,
			code: 'not_asked'
		});
	});

	it('takes none for a topic the captain didn’t ask about here', async () => {
		expect(await mates.verdict(TOPIC, said)).toMatchObject({ ok: false, status: 409 });
		expect(call).not.toHaveBeenCalled();
	});

	it('asking again after a verdict is a new ask, with a verdict of its own', async () => {
		await mates.ask('larkspur', TOPIC, note);
		await mates.verdict(TOPIC, said);
		askCursor = 60;
		await mates.ask('larkspur', TOPIC, note);
		expect(note.mock.calls[1][0]).toBe(`fleet-review:larkspur:${TOPIC}:60`);
		await mates.verdict(TOPIC, said);
		expect(call).toHaveBeenLastCalledWith('POST', expect.stringMatching(/\/verdict$/), {
			...said,
			clientId: `mate-${TOPIC}-60`
		});
	});

	it('closes the ask when Fleetyard says there is none open, or the PR is done', async () => {
		await mates.ask('larkspur', TOPIC, note);
		call.mockResolvedValueOnce({
			ok: false,
			status: 409,
			code: 'closed',
			message: 'merged',
			manage: null
		});
		expect(await mates.verdict(TOPIC, said)).toMatchObject({
			ok: false,
			status: 409,
			code: 'closed'
		});
		expect(await mates.open(TOPIC)).toBeNull();
	});

	it('keeps the ask open when Fleetyard can’t be reached, so it can be tried again', async () => {
		await mates.ask('larkspur', TOPIC, note);
		call.mockResolvedValueOnce({
			ok: false,
			status: 502,
			code: null,
			message: 'down',
			manage: null
		});
		expect(await mates.verdict(TOPIC, said)).toMatchObject({ ok: false, status: 502 });
		expect(await mates.open(TOPIC)).not.toBeNull();
	});
});

describe('checkVerdict', () => {
	it('takes a verdict, a one-line summary and at most five notes, as Fleetyard does', () => {
		expect(
			checkVerdict({ verdict: 'approve', summary: ' Safe\nto ship. ', notes: ['a', ' '] })
		).toEqual({
			ok: true,
			input: { verdict: 'approve', summary: 'Safe to ship.', notes: ['a'] }
		});
		expect(checkVerdict({ verdict: 'approve', summary: 'Fine' })).toMatchObject({
			ok: true,
			input: { notes: [] }
		});
		for (const bad of [
			{ verdict: 'lgtm', summary: 'x' },
			{ verdict: 'approve', summary: ' ' },
			{ verdict: 'approve', summary: 'x'.repeat(301) },
			{ verdict: 'approve', summary: 'x', notes: ['1', '2', '3', '4', '5', '6'] },
			{ verdict: 'approve', summary: 'x', notes: ['x'.repeat(401)] },
			{ verdict: 'approve', summary: 'x', notes: 'one' },
			{ verdict: 'approve', summary: 'x', notes: [3] }
		])
			expect(checkVerdict(bad), JSON.stringify(bad).slice(0, 60)).toMatchObject({ ok: false });
	});
});

describe('parseKept', () => {
	it('keeps only asks it can read', () => {
		expect(
			parseKept({
				schema: MATE_REVIEWS_SCHEMA,
				asks: [
					{ fleet: 'larkspur', topic: TOPIC, url: PR, ask: 3, answered: null },
					{ fleet: 'larkspur', topic: 'room', url: PR, ask: 3 },
					{ fleet: 'larkspur', topic: TOPIC, url: 'https://evil.example/x', ask: 3 }
				]
			}).asks
		).toEqual([{ fleet: 'larkspur', topic: TOPIC, url: PR, ask: 3, askedAt: 0, answered: null }]);
		expect(parseKept({ schema: 'other', asks: [] }).asks).toEqual([]);
	});
});
