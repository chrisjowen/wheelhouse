import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { request } from '../../../../tests/helpers/review-requests';
import { fleetsRequest, parserFor } from './fleets';
import { REVIEW_LOOP_SCHEMA, ReviewRequests, parseKept, type SendNote } from './review-requests';

/**
 * The review loop on this computer: the first mate's first pass kept here as a draft and only
 * its count sent; a first pass or "applied" taken from the agent only for what was asked here,
 * once; the verdict sent with GitHub when asked.
 */

const ID = 'rrq_4kx9tqa2mn7w';
const BASE = '/v1/fleets/tidewater/review-requests';
type Call = Mock<(method: string, p: string, body?: unknown) => Promise<unknown>>;

let dir: string;
let file: string;
let call: Call;
let loop: ReviewRequests;
let note: Mock<SendNote>;

/** The gateway's answers, as CloudFleets.ask hands them on: through the real parser for the path. */
function gateway(answers: Record<string, unknown>) {
	call = vi.fn(async (method: string, p: string) => {
		const key = `${method} ${p}`;
		if (!fleetsRequest(method, p)) throw new Error(`not a fleet request: ${key}`);
		if (!(key in answers)) return { ok: false, status: 404, code: 'not_found', message: 'no' };
		const v = answers[key];
		if (v && typeof v === 'object' && 'refuse' in v) return (v as { refuse: unknown }).refuse;
		return { ok: true, value: parserFor(method as 'GET', p)!(v) };
	});
	loop = new ReviewRequests(file, {
		call: call as never,
		now: () => 1797312000000
	});
}

const answer = (over: Record<string, unknown> = {}) => ({
	schema: 'fleetyard-review-requests.v1',
	request: request(over),
	replay: false
});

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-review-loop-'));
	file = path.join(dir, 'comms', 'review-requests.json');
	note = vi.fn(async () => ({ ok: true }));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('the gateway paths', () => {
	it('are fleet requests, and nothing else under review-requests is', () => {
		expect(fleetsRequest('GET', BASE)).toBe(true);
		expect(fleetsRequest('GET', `${BASE}/${ID}`)).toBe(true);
		expect(fleetsRequest('GET', `${BASE}/counts?days=30`)).toBe(true);
		expect(fleetsRequest('GET', `${BASE}/counts?days=all`)).toBe(true);
		for (const a of ['accept', 'decline', 'first-pass', 'verdict', 'applied', 'close'])
			expect(fleetsRequest('POST', `${BASE}/${ID}/${a}`), a).toBe(true);
		expect(fleetsRequest('POST', `${BASE}/${ID}/delete`)).toBe(false);
		expect(fleetsRequest('POST', `${BASE}/../people`)).toBe(false);
		expect(fleetsRequest('GET', `${BASE}/rrq_UPPERCASE123`)).toBe(false);
	});
});

describe('accepting', () => {
	it('accepts, then sends the first mate one note to make its first pass', async () => {
		gateway({
			[`POST ${BASE}/${ID}/accept`]: answer({ state: 'accepted', yours: false, reviewing: true })
		});
		const got = await loop.accept('tidewater', ID, note);
		expect(got).toMatchObject({ ok: true, noted: true, request: { state: 'accepted' } });
		expect(note).toHaveBeenCalledWith(
			`review-request:first-pass:${ID}`,
			expect.stringContaining(`wheelhouse fleet first-pass ${ID}`)
		);
		expect((await loop.local()).asks).toEqual([
			expect.objectContaining({ request: ID, kind: 'first_pass', answered: null })
		]);
	});

	it('says so when messages to Firstmate are off, still accepted', async () => {
		gateway({ [`POST ${BASE}/${ID}/accept`]: answer({ state: 'accepted' }) });
		expect(await loop.accept('tidewater', ID, null)).toMatchObject({ ok: true, noted: false });
	});

	it('passes on Fleetyard’s refusal, and asks nothing of the first mate', async () => {
		gateway({
			[`POST ${BASE}/${ID}/accept`]: {
				refuse: { ok: false, status: 409, code: 'taken', message: 'Someone took it.' }
			}
		});
		expect(await loop.accept('tidewater', ID, note)).toMatchObject({ ok: false, status: 409 });
		expect(note).not.toHaveBeenCalled();
	});
});

describe('the first pass', () => {
	it('is refused for a request not accepted here', async () => {
		gateway({});
		expect(await loop.firstPass(ID, { summary: 'x', verdict: null, notes: [] })).toMatchObject({
			ok: false,
			code: 'not_asked'
		});
		expect(call).not.toHaveBeenCalled();
	});

	it('keeps the draft here and tells Fleetyard only how many notes', async () => {
		gateway({
			[`POST ${BASE}/${ID}/accept`]: answer({ state: 'accepted' }),
			[`POST ${BASE}/${ID}/first-pass`]: answer({ state: 'first_pass' })
		});
		await loop.accept('tidewater', ID, note);
		const notes = [
			{ body: 'Secret-free but private words', path: 'src/a.ts', line: 3 },
			{ body: 'Second' }
		];
		const got = await loop.firstPass(ID, { summary: 'Rounding is off', verdict: 'changes', notes });
		expect(got).toMatchObject({
			ok: true,
			fleet: 'tidewater',
			draft: { notes, verdict: 'changes' }
		});
		const sent = call.mock.calls.find((c) => c[1].endsWith('/first-pass'))![2];
		expect(sent).toEqual({ notes: 2, clientId: `wh-fp-${ID}` });
		expect(JSON.stringify(sent)).not.toContain('private');
		const kept = JSON.parse(await readFile(file, 'utf8'));
		expect(kept.schema).toBe(REVIEW_LOOP_SCHEMA);
		expect(kept.drafts[0].summary).toBe('Rounding is off');
	});

	it('leaves the ask open when Fleetyard didn’t hear it, so the first mate can try again', async () => {
		gateway({
			[`POST ${BASE}/${ID}/accept`]: answer({ state: 'accepted' }),
			[`POST ${BASE}/${ID}/first-pass`]: {
				refuse: { ok: false, status: 0, code: null, message: 'Fleetyard could not be reached.' }
			}
		});
		await loop.accept('tidewater', ID, note);
		expect(await loop.firstPass(ID, { summary: 'x', verdict: null, notes: [] })).toMatchObject({
			ok: false
		});
		expect((await loop.local()).asks[0].answered).toBeNull();
		expect((await loop.draft(ID))?.summary).toBe('x');
	});

	it('takes a second first pass as a new draft, Fleetyard’s wrong_state no failure', async () => {
		gateway({
			[`POST ${BASE}/${ID}/accept`]: answer({ state: 'accepted' }),
			[`POST ${BASE}/${ID}/first-pass`]: {
				refuse: { ok: false, status: 409, code: 'wrong_state', message: 'first_pass' }
			}
		});
		await loop.accept('tidewater', ID, note);
		expect(await loop.firstPass(ID, { summary: 'Again', verdict: null, notes: [] })).toMatchObject({
			ok: true,
			request: null
		});
		expect((await loop.draft(ID))?.summary).toBe('Again');
	});
});

describe('the verdict', () => {
	it('sends it with GitHub when asked, and is done with the draft', async () => {
		gateway({
			[`POST ${BASE}/${ID}/verdict`]: {
				...answer(),
				github: {
					posted: true,
					url: 'https://github.com/tidewater/web/pull/482#pullrequestreview-1'
				}
			}
		});
		await loop.saveDraft('tidewater', ID, { summary: 'draft', verdict: null, notes: [] });
		const got = await loop.verdict('tidewater', ID, {
			verdict: 'changes',
			summary: 'Round once',
			notes: [{ body: 'Here', path: 'a.ts', line: 1, mine: true }],
			postToGithub: true
		});
		expect(got).toMatchObject({ ok: true, github: { posted: true } });
		expect(call.mock.calls.at(-1)![2]).toEqual({
			verdict: 'changes',
			summary: 'Round once',
			notes: [{ body: 'Here', path: 'a.ts', line: 1, mine: true }],
			github: { post: true },
			clientId: `wh-verdict-${ID}`
		});
		expect(await loop.draft(ID)).toBeNull();
	});

	it('sends no github without being asked', async () => {
		gateway({ [`POST ${BASE}/${ID}/verdict`]: answer() });
		await loop.verdict('tidewater', ID, {
			verdict: 'approve',
			summary: 'Good',
			notes: [],
			postToGithub: false
		});
		expect(call.mock.calls.at(-1)![2]).not.toHaveProperty('github');
	});
});

describe('applying a verdict', () => {
	it('sends the captain’s first mate the teammate’s points, once asked', async () => {
		gateway({
			[`GET ${BASE}/${ID}`]: answer(),
			[`POST ${BASE}/${ID}/applied`]: answer({ state: 'applied' })
		});
		expect(await loop.apply('tidewater', ID, 'tw-totals', note)).toMatchObject({ ok: true });
		expect(note).toHaveBeenCalledWith(
			`review-request:apply:${ID}`,
			expect.stringContaining('Round once, after summing nights.')
		);
		const done = await loop.applied(ID, { commit: '9f2c1ab', note: null }, { agent: true });
		expect(done).toMatchObject({ ok: true, fleet: 'tidewater', request: { state: 'applied' } });
		expect(call.mock.calls.at(-1)![2]).toEqual({ commit: '9f2c1ab', clientId: `wh-applied-${ID}` });
		// Once: the ask is answered.
		expect(await loop.applied(ID, { commit: null, note: null }, { agent: true })).toMatchObject({
			ok: false,
			code: 'not_asked'
		});
	});

	it('refuses the agent for a verdict it wasn’t asked to apply; the captain may mark it dealt with', async () => {
		gateway({ [`POST ${BASE}/${ID}/applied`]: answer({ state: 'applied' }) });
		expect(await loop.applied(ID, { commit: null, note: null }, { agent: true })).toMatchObject({
			ok: false,
			code: 'not_asked'
		});
		expect(
			await loop.applied(
				ID,
				{ commit: null, note: 'Done by hand' },
				{ agent: false, fleet: 'tidewater' }
			)
		).toMatchObject({ ok: true });
	});

	it('has nothing to apply before a verdict, or on someone else’s request', async () => {
		gateway({ [`GET ${BASE}/${ID}`]: answer({ state: 'first_pass', verdict: null }) });
		expect(await loop.apply('tidewater', ID, null, note)).toMatchObject({ ok: false, status: 409 });
		gateway({ [`GET ${BASE}/${ID}`]: answer({ yours: false }) });
		expect(await loop.apply('tidewater', ID, null, note)).toMatchObject({ ok: false, status: 409 });
		expect(note).not.toHaveBeenCalled();
	});
});

describe('the kept file', () => {
	it('drops what it cannot read', () => {
		expect(
			parseKept({
				schema: REVIEW_LOOP_SCHEMA,
				drafts: [
					{ request: 'rrq_bad', fleet: 'x' },
					{ request: ID, fleet: 'tidewater', notes: [{ body: 'a' }] }
				],
				asks: [{ request: ID, fleet: 'tidewater', kind: 'nope' }]
			})
		).toMatchObject({ drafts: [{ request: ID, notes: [{ body: 'a' }] }], asks: [] });
		expect(parseKept({ schema: 'other' })).toEqual({
			schema: REVIEW_LOOP_SCHEMA,
			drafts: [],
			asks: []
		});
	});
});
