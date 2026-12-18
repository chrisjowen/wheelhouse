import { describe, expect, it } from 'vitest';
import { grantRefusal, panelPaths, parseGrants, reviewPath, type ReviewGrant } from './fleetreview';
import { packMessage, readReviewMessage } from './livereview';
import { parseBatch } from './previewhelper';

const grant: ReviewGrant = {
	id: 'prv_abcdefghijkl',
	task: 'tw-booking',
	reviewers: ['priya'],
	expiresAt: Date.now() + 60_000,
	lookOnly: true,
	scribe: false,
	ports: [5190]
};
const app = { kind: 'app' } as const;

describe('what a review relay session may reach', () => {
	it('reaches the task’s live review panel, its calls and its static files', () => {
		expect(reviewPath(grant, app, 'GET', '/live-review/tw-booking?from=x')).toBeNull();
		expect(reviewPath(grant, app, 'GET', '/live-review/tw-booking/__data.json')).toBeNull();
		expect(reviewPath(grant, app, 'GET', '/_app/immutable/entry/start.js')).toBeNull();
		expect(reviewPath(grant, app, 'POST', '/api/tasks/tw-booking/livereview')).toBeNull();
		expect(
			reviewPath(grant, app, 'GET', '/api/fleet/preview-reviews/prv_abcdefghijkl/panel')
		).toBeNull();
		expect(
			reviewPath(grant, app, 'POST', '/api/fleet/preview-reviews/prv_abcdefghijkl/submit')
		).toBeNull();
	});

	it('reaches nothing else, however the path is spelled', () => {
		for (const [method, path] of [
			['GET', '/'],
			['GET', '/live-review/other'],
			['GET', '/live-review/tw-booking/../../api/inbox'],
			['GET', '/live-review/tw-booking/%2e%2e/%2e%2e/api/inbox'],
			['GET', '//evil/live-review/tw-booking'],
			['POST', '/api/fleet/preview-reviews/prv_otherreviewx/submit'],
			['POST', '/api/fleet/preview-reviews/prv_abcdefghijkl/pass'],
			['POST', '/api/fleet/preview-reviews'],
			['GET', '/api/cloud/previews'],
			['POST', '/api/voice/speak'],
			['DELETE', '/api/tasks/tw-booking/livereview'],
			['GET', '/@vite/client']
		] as const) {
			expect(reviewPath(grant, app, method, path), `${method} ${path}`).not.toBeNull();
		}
		expect(
			reviewPath(grant, app, 'GET', '/live-review/tw-booking', { websocket: true })
		).not.toBeNull();
	});

	it('reaches the scribe’s voice only while the scribe is on, and Vite only under vite dev', () => {
		expect(reviewPath({ ...grant, scribe: true }, app, 'POST', '/api/voice/speak')).toBeNull();
		expect(reviewPath(grant, app, 'GET', '/@vite/client', { devAssets: true })).toBeNull();
	});

	it('reaches only the review’s copy, and only looks there while it is look only', () => {
		expect(reviewPath(grant, { kind: 'port', port: 5190 }, 'GET', '/book')).toBeNull();
		expect(reviewPath(grant, { kind: 'port', port: 5191 }, 'GET', '/book')).not.toBeNull();
		expect(reviewPath(grant, { kind: 'port', port: 5190 }, 'POST', '/book')).not.toBeNull();
		expect(
			reviewPath(grant, { kind: 'port', port: 5190 }, 'GET', '/', { websocket: true })
		).not.toBeNull();
		const click = { ...grant, lookOnly: false };
		expect(reviewPath(click, { kind: 'port', port: 5190 }, 'POST', '/book')).toBeNull();
		expect(
			reviewPath(click, { kind: 'port', port: 5190 }, 'GET', '/', { websocket: true })
		).toBeNull();
	});

	it('lets in only a named reviewer, until the review ends', () => {
		expect(grantRefusal(grant, 'priya')).toBeNull();
		expect(grantRefusal(grant, 'tom')).toMatch(/not shared with you/);
		expect(grantRefusal({ ...grant, expiresAt: Date.now() - 1 }, 'priya')).toMatch(/ended/);
		expect(grantRefusal(undefined, 'priya')).toMatch(/not open/);
	});

	it('names the panel’s paths to Fleetyard, the scribe’s voice only when it is on', () => {
		expect(panelPaths('tw-booking', false)).toEqual([
			'/live-review/tw-booking',
			'/api/tasks/tw-booking/livereview',
			'/api/fleet/preview-reviews/',
			'/_app/',
			'/favicon.svg'
		]);
		expect(panelPaths('tw-booking', true)).toContain('/api/voice/speak');
	});

	it('reads the grants Wheelhouse lists, dropping what is not one', () => {
		expect(
			parseGrants([
				grant,
				{ id: 'nope' },
				{ ...grant, id: 'prv_zzzzzzzzzzzz', ports: [0, 70000, 5] }
			])
		).toEqual([grant, { ...grant, id: 'prv_zzzzzzzzzzzz', ports: [5] }]);
		expect(parseGrants(null)).toEqual([]);
	});
});

describe('a fleet member’s pack, as Firstmate gets it', () => {
	const text = packMessage(
		{ id: 'tw-booking', title: 'Booking page redesign' },
		'http://127.0.0.1:5173/book',
		{ duration: 402_000, remarks: 7, clicks: 12, pages: 1 },
		{
			summary: 'Nearly there.',
			lines: [
				{
					severity: 'must',
					title: 'Make the total stand out',
					detail: 'It is the same size as the rows.',
					where: '"Your booking" panel · Total row',
					quote: 'the total gets lost',
					at: '02:14',
					shot: null
				}
			],
			errors: [],
			openQuestions: []
		},
		'/tmp/session.json',
		{ name: 'Priya Shah', fleet: 'Tidewater crew' }
	);

	it('is in the reviewer’s name', () => {
		expect(text).toContain(
			'Preview feedback for tw-booking (Booking page redesign), from Priya Shah on Tidewater crew, in a live review relayed through the fleet (http://127.0.0.1:5173/book):'
		);
		expect(text).toContain('Priya Shah requests these changes: the preview is not approved yet.');
		expect(text).toContain('   Priya Shah said (02:14): “the total gets lost”');
		expect(text).not.toContain('The captain requests');
	});

	it('reads back as a live review’s feedback, from them', () => {
		expect(parseBatch(text)).toMatchObject({
			taskId: 'tw-booking',
			url: 'http://127.0.0.1:5173/book',
			live: true,
			from: { name: 'Priya Shah', fleet: 'Tidewater crew' }
		});
		expect(readReviewMessage(text)).toMatchObject({
			verdict: 'changes',
			from: { name: 'Priya Shah', fleet: 'Tidewater crew' },
			points: [{ severity: 'must', text: expect.stringContaining('Make the total stand out') }]
		});
	});
});

describe('a fleet verdict notification', () => {
	it('keeps its review as Fleetyard sends it and as Wheelhouse keeps it', async () => {
		const { parseNotification } = await import('./notifications');
		const sent = {
			id: 'ntf_8lq2wvmz4k1t',
			kind: 'verdict',
			title: 'Priya Shah requests changes on Booking page redesign',
			source: {
				type: 'member',
				member: { id: 'u', name: 'Priya Shah', login: 'priya' },
				via: 'rule'
			},
			about: { preview_review: { id: 'prv_4kx9tqa2mn7w', url: 'https://gw.test/r' } },
			review: {
				verdict: 'changes',
				reviewer: { id: 'u', name: 'Priya Shah' },
				summary: 'Nearly there.',
				session: { kept_on: 'asker', id: 'fleet-prv_4kx9tqa2mn7w-u' }
			}
		};
		const once = parseNotification(sent, 'tidewater')!;
		expect(once.about.previewReview).toEqual({ id: 'prv_4kx9tqa2mn7w', url: 'https://gw.test/r' });
		expect(once.review?.session.id).toBe('fleet-prv_4kx9tqa2mn7w-u');
		const again = parseNotification(JSON.parse(JSON.stringify(once)), 'tidewater')!;
		expect(again.about.previewReview).toEqual(once.about.previewReview);
		expect(again.review).toEqual(once.review);
	});
});
