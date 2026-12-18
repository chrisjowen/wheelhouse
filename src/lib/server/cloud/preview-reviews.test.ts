import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { PreviewReviews, readSubmission } from './preview-reviews';

/**
 * The captain's requests for feedback from a fleet (cloud/preview-reviews.ts): what
 * Fleetyard is asked, what is kept here, and how a reviewer's verdict comes back.
 */

const ID = 'prv_abcdefghijkl';
const PRIYA = '7f0c3c1e-0000-4000-8000-000000000001';

function gatewayReview(over: Record<string, unknown> = {}) {
	return {
		id: ID,
		fleet: { slug: 'tidewater', name: 'Tidewater crew' },
		state: 'pending',
		url: `https://fleetyard.test/fleets/tidewater/reviews/${ID}`,
		asker: { id: 'chris', name: 'Chris Owen', login: 'chrisjowen' },
		task: { id: 'tw-booking', title: 'Booking page redesign' },
		allow: { interact: true, scribe: false },
		note: '',
		createdAt: 1_797_000_000_000,
		endsAt: Date.now() + 15 * 60_000,
		closedAt: null,
		reviewers: [{ id: PRIYA, name: 'Priya Shah', login: 'priya', state: 'asked', openedAt: null }],
		...over
	};
}

async function store() {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'wh-preview-reviews-'));
	const calls: { method: string; path: string; body: unknown }[] = [];
	let answer: (method: string, p: string) => unknown = () => ({
		schema: 'fleetyard-preview-reviews.v1',
		review: gatewayReview(),
		confirm: `https://fleetyard.test/fleets/tidewater/reviews/${ID}/confirm`
	});
	const reviews = new PreviewReviews(path.join(dir, 'preview-reviews.json'), {
		call: async <T>(method: 'GET' | 'POST', p: string, body?: unknown) => {
			calls.push({ method, path: p, body });
			return { ok: true as const, value: answer(method, p) as T };
		},
		save: async (_task, folder) => ({
			dir: path.join(dir, folder),
			session: path.join(dir, folder, 'session.json'),
			shots: { s1: path.join(dir, folder, 'shots', 's1.png') }
		})
	});
	return { reviews, calls, answer: (f: typeof answer) => (answer = f) };
}

const ask = {
	fleet: 'tidewater',
	task: { id: 'tw-booking', title: 'Booking page redesign', project: 'tidewater-web' },
	preview: 'http://127.0.0.1:5173/book?step=2',
	proxyPort: 5190,
	note: 'Mostly the total.',
	reviewers: [PRIYA],
	minutes: 24 * 60,
	lookOnly: false,
	scribe: false,
	back: 'http://127.0.0.1:4310/tasks/tw-booking?tab=preview'
};

describe('asking the fleet', () => {
	it('asks Fleetyard for the copy’s port and the panel’s paths, and keeps it waiting for the passkey', async () => {
		const { reviews, calls } = await store();
		const got = await reviews.ask(ask);
		expect(calls[0]).toMatchObject({
			method: 'POST',
			path: '/v1/fleets/tidewater/preview-reviews',
			body: {
				task: { id: 'tw-booking', title: 'Booking page redesign', project: 'tidewater-web' },
				preview: { url: ask.preview, path: '/book?step=2' },
				proxyPort: 5190,
				panel: { paths: expect.arrayContaining(['/live-review/tw-booking']) },
				reviewers: { people: [PRIYA] },
				allow: { interact: true, scribe: false },
				minutes: 1440
			}
		});
		expect(got.ok && got.value).toMatchObject({
			id: ID,
			state: 'pending',
			proxyPort: 5190,
			asker: { name: 'Chris Owen' }
		});
		const confirm = new URL(got.ok ? got.value.confirm! : '');
		expect(confirm.searchParams.get('return')).toBe(ask.back);
		expect(await reviews.grants(() => [5190])).toEqual([]);
	});

	it('serves an open review’s reviewers until it ends, and none once stopped', async () => {
		const { reviews, answer } = await store();
		await reviews.ask(ask);
		answer(() => ({ review: gatewayReview({ state: 'open' }) }));
		await reviews.refresh(ID);
		expect(await reviews.grants(() => [5190])).toMatchObject([
			{ id: ID, task: 'tw-booking', reviewers: [PRIYA], lookOnly: false, ports: [5190] }
		]);
		await reviews.close(ID, 'stopped');
		expect(await reviews.grants(() => [5190])).toEqual([]);
		// Fleetyard saying it is open again does not reopen what was stopped here.
		await reviews.refresh(ID);
		expect((await reviews.get(ID))?.state).toBe('closed');
	});

	it('stops serving a reviewer as soon as they are removed', async () => {
		const { reviews, answer, calls } = await store();
		await reviews.ask(ask);
		answer(() => ({ review: gatewayReview({ state: 'open' }) }));
		await reviews.refresh(ID);
		await reviews.remove(ID, PRIYA);
		expect(calls.at(-1)).toMatchObject({ body: { remove: [PRIYA] } });
		expect((await reviews.grants(() => [5190]))[0].reviewers).toEqual([]);
	});
});

describe('a reviewer’s verdict', () => {
	it('is kept here in their name and told to Fleetyard with the gateway’s proof, summary and counts only', async () => {
		const { reviews, answer, calls } = await store();
		await reviews.ask(ask);
		answer(() => ({ review: gatewayReview({ state: 'open' }) }));
		await reviews.refresh(ID);
		const s = readSubmission({
			verdict: 'changes',
			summary: 'Nearly there.',
			duration: 402_000,
			lines: [
				{
					severity: 'must',
					title: 'Make the total stand out',
					detail: 'Bigger.',
					where: 'Total row',
					quote: 'gets lost',
					at: '02:14',
					shotId: 's1'
				}
			],
			errors: [],
			openQuestions: [],
			stats: { remarks: 7, clicks: 12, pages: 1, duration: 402_000 },
			session: { events: [] },
			shots: { s1: 'data:image/png;base64,AAAA' }
		});
		expect(s.ok).toBe(true);
		if (!s.ok) return;
		const got = await reviews.submit(ID, { id: PRIYA, name: 'Priya Shah' }, s.value, 'proof-1');
		expect(got.ok).toBe(true);
		const v = got.ok ? got.value.verdict : null;
		expect(v?.message).toContain('from Priya Shah on Tidewater crew');
		expect(v?.message).toContain('Screenshot: ');
		const told = calls.at(-1)!;
		expect(told.path).toBe(`/v1/fleets/tidewater/preview-reviews/${ID}/verdict`);
		expect(told.body).toMatchObject({
			reviewer: PRIYA,
			verdict: 'changes',
			summary: 'Nearly there.',
			proof: 'proof-1',
			counts: { points: 1, remarks: 7, screenshots: 1, seconds: 402 }
		});
		expect(JSON.stringify(told.body)).not.toContain('Make the total stand out');
		expect((await reviews.get(ID))?.reviewers[0]).toMatchObject({
			state: 'sent',
			verdict: 'changes'
		});
		expect(await reviews.verdictFor(v!.session.id)).toMatchObject({
			verdict: { verdict: 'changes' }
		});
	});

	it('is refused from someone the review does not name, and once it has ended', async () => {
		const { reviews, answer } = await store();
		await reviews.ask(ask);
		answer(() => ({ review: gatewayReview({ state: 'open' }) }));
		await reviews.refresh(ID);
		const s = readSubmission({ verdict: 'approve', notes: ['Looks good'] });
		if (!s.ok) throw new Error('unread');
		expect(await reviews.submit(ID, { id: 'tom', name: 'Tom' }, s.value, 'p')).toMatchObject({
			ok: false,
			status: 403
		});
		await reviews.close(ID, 'stopped');
		expect(await reviews.submit(ID, { id: PRIYA, name: 'Priya' }, s.value, 'p')).toMatchObject({
			ok: false,
			status: 409
		});
	});
});
