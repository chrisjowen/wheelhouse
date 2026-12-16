import { describe, expect, it } from 'vitest';
import { refuseScreen } from './screen-guard';

/** Wheelhouse's own check on a TV's request, behind the gateway's and the connector's. */
const req = (method: string, path: string, headers: Record<string, string> = {}) => {
	const url = new URL(`http://127.0.0.1:4310${path}`);
	return [new Request(url, { method, headers }), url] as const;
};
const TV = { 'x-wheelhouse-remote': '1', 'x-wheelhouse-remote-screen': 'tv-1' };

describe('a TV’s request on Wheelhouse', () => {
	it('reaches the TV’s page and API', () => {
		expect(refuseScreen(...req('GET', '/tv', TV))).toBeNull();
		expect(refuseScreen(...req('GET', '/api/tv/state', TV))).toBeNull();
		expect(refuseScreen(...req('POST', '/api/tv/decide', TV))).toBeNull();
	});
	it('reaches nothing else', () => {
		expect(refuseScreen(...req('GET', '/api/inbox', TV))).toMatch(/TV can’t reach/);
		expect(refuseScreen(...req('POST', '/api/inbox', TV))).toMatch(/TV can’t reach/);
		expect(refuseScreen(...req('GET', '/settings', TV))).toMatch(/TV can’t reach/);
	});
	it('is refused when the header did not come through the relay, or comes with a review', () => {
		expect(refuseScreen(...req('GET', '/tv', { 'x-wheelhouse-remote-screen': 'tv-1' }))).toMatch(
			/connector’s/
		);
		expect(
			refuseScreen(...req('GET', '/tv', { ...TV, 'x-wheelhouse-fleet-review': 'prv_x' }))
		).toMatch(/not a fleet review/);
	});
});
