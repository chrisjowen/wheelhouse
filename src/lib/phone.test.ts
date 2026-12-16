import { describe, expect, it } from 'vitest';
import {
	fullHref,
	homeSummary,
	isPhone,
	parseRoute,
	routeHash,
	simpleRedirect,
	weightOf
} from './phone';
import type { TvDecision, TvTask } from './tv';

const IPHONE =
	'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID =
	'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPAD =
	'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const MAC =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

describe('the phone default', () => {
	it('knows a phone from a tablet or a laptop', () => {
		expect([IPHONE, ANDROID, IPAD, MAC].map(isPhone)).toEqual([true, true, false, false]);
	});

	it('sends a phone to the simple view, keeping the task or decision it was linked to, unless it chose the full Wheelhouse', () => {
		const at = (q: string) => new URL(`http://127.0.0.1/${q}`);
		expect(simpleRedirect(IPHONE, undefined, at(''))).toBe('/m');
		expect(simpleRedirect(ANDROID, undefined, at('?task=lumen%20share'))).toBe(
			'/m#task/lumen%20share'
		);
		expect(simpleRedirect(IPHONE, undefined, at('?decision=a:b'))).toBe('/m#decisions');
		expect(simpleRedirect(IPHONE, 'full', at(''))).toBeNull();
		expect(simpleRedirect(MAC, undefined, at(''))).toBeNull();
		expect(simpleRedirect(IPAD, undefined, at(''))).toBeNull();
	});
});

describe('its address', () => {
	it('reads and writes each screen, a task and its tab', () => {
		for (const hash of ['', '#bridge', '#decisions', '#vault', '#task/a%2Fb', '#task/x/timeline'])
			expect(routeHash(parseRoute(hash))).toBe(hash);
		expect(parseRoute('#task/x/preview')).toEqual({ screen: 'task', task: 'x', tab: 'preview' });
		expect(parseRoute('#nonsense').screen).toBe('home');
		expect(parseRoute('#task/%E0%A4%A').screen).toBe('home');
	});

	it('opens the full Wheelhouse at the same place, remembering the choice', () => {
		expect(fullHref(parseRoute('#task/lumen-share'))).toBe('/?view=full&task=lumen-share');
		expect(fullHref(parseRoute('#health'))).toBe('/health?view=full');
		expect(fullHref(parseRoute('#vault'))).toBe('/settings/plugins/vault?view=full');
		expect(fullHref(parseRoute(''))).toBe('/?view=full');
	});
});

describe('what it takes to approve', () => {
	const d = (o: Partial<TvDecision>) =>
		({ phone: false, picks: null, kind: 'decision', ...o }) as TvDecision;

	it('asks for the passkey for a secret or something final, a hold where there is none', () => {
		expect(weightOf(d({ phone: true, kind: 'preview' }), true)).toBe('passkey');
		expect(weightOf(d({ phone: true }), false)).toBe('hold');
	});

	it('offers one call’s options, holds a merge, and takes a sign-off with one tap', () => {
		const picks = { call: 'c', options: [] };
		expect(weightOf(d({ picks }), true)).toBe('choice');
		expect(weightOf(d({ kind: 'merge' }), true)).toBe('hold');
		expect(weightOf(d({ kind: 'preview' }), true)).toBe('quick');
		expect(weightOf(d({ kind: 'review' }), false)).toBe('quick');
	});
});

describe('the Home summary', () => {
	const now = Date.parse('2026-12-16T21:00:00');
	const task = (o: Partial<TvTask>) => ({ title: 'T', row: 'under', at: null, ...o }) as TvTask;
	const text = (parts: { text: string }[]) => parts.map((p) => p.text).join('');

	it('leads with what waits on the captain, then what is being built and what landed today', () => {
		const parts = homeSummary(
			{
				onWatch: true,
				decisions: [
					{ taskTitle: 'Share links', kind: 'merge', sent: null } as TvDecision,
					{ taskTitle: 'Onboarding', kind: 'decision', sent: null } as TvDecision,
					{ taskTitle: 'Answered', kind: 'decision', sent: '2026-12-16T20:00:00Z' } as TvDecision
				],
				tasks: [
					task({ title: 'Search' }),
					task({ title: 'Zip export' }),
					task({ title: 'Uploads' }),
					task({ row: 'landed', at: new Date(now - 3600_000).toISOString() }),
					task({ row: 'landed', at: new Date(now - 30 * 3600_000).toISOString() })
				]
			},
			now
		);
		expect(parts[0]).toEqual({ text: 'Share links', em: true });
		expect(text(parts)).toBe(
			'Share links is ready to merge and 1 more thing needs you. Search, Zip export and 1 more are being built. 1 landed today.'
		);
	});

	it('says all is quiet, or that Firstmate is off watch', () => {
		expect(text(homeSummary({ onWatch: true, decisions: [], tasks: [] }, now))).toBe(
			'Nothing needs you. All quiet on the water.'
		);
		expect(text(homeSummary({ onWatch: false, decisions: [], tasks: [] }, now))).toBe(
			'Firstmate is not on watch.'
		);
	});
});
