import { describe, expect, it } from 'vitest';
import { refuseReview, reviewRequest, reviewToken } from './review-guard';

/** Wheelhouse's own check on a review relay session's request (cloud/review-guard.ts). */

const headers = (h: Record<string, string>) =>
	new Request('http://127.0.0.1:4310/', { headers: h });

describe('who a review relay session is', () => {
	it('is read from what the connector stamped, the name decoded', () => {
		const r = reviewRequest(
			headers({
				'x-wheelhouse-fleet-review': 'prv_abcdefghijkl',
				'x-wheelhouse-fleet-reviewer': 'priya',
				'x-wheelhouse-fleet-reviewer-name': 'Priya%20Shah',
				'x-wheelhouse-fleet-proof': 'p'
			})
		);
		expect(r).toEqual({
			review: 'prv_abcdefghijkl',
			reviewer: { id: 'priya', name: 'Priya Shah' },
			proof: 'p'
		});
		expect(reviewRequest(headers({}))).toBeNull();
	});

	it('is refused when the request did not come through the relay: only the connector sets it', async () => {
		const req = headers({
			'x-wheelhouse-fleet-review': 'prv_abcdefghijkl',
			'x-wheelhouse-fleet-reviewer': 'priya'
		});
		const r = reviewRequest(req)!;
		expect(await refuseReview(req, new URL(req.url), r, 'http://127.0.0.1:4310')).toMatch(
			/connector/
		);
	});

	it('gets a token of its own, never the captain’s, one per review and reviewer', () => {
		const a = reviewToken({
			review: 'prv_abcdefghijkl',
			reviewer: { id: 'priya', name: '' },
			proof: ''
		});
		const b = reviewToken({
			review: 'prv_abcdefghijkl',
			reviewer: { id: 'tom', name: '' },
			proof: ''
		});
		expect(a).not.toBe(b);
		expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
	});
});
