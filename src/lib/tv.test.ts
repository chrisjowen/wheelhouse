import { describe, expect, it } from 'vitest';
import {
	ago,
	grantPath,
	needsPasskey,
	nearest,
	screenOf,
	screenRefusal,
	SCREEN_GRANT,
	tvKey,
	type Box
} from './tv';

describe('the screen grant', () => {
	it('reads the TV’s page and routes, the built files and the TV’s API, and writes only to the API', () => {
		for (const p of [
			'/tv',
			'/tv/',
			'/tv/__data.json?x-sveltekit-invalidated=1',
			'/_app/immutable/a.js',
			'/api/tv/state'
		])
			expect(screenRefusal(0, 'GET', p, false), p).toBeNull();
		expect(screenRefusal(0, 'HEAD', '/tv', false)).toBeNull();
		expect(screenRefusal(0, 'POST', '/api/tv/decide', false)).toBeNull();
		for (const [m, p] of [
			['GET', '/'],
			['GET', '/tvx'],
			['GET', '/api/inbox'],
			['POST', '/tv'],
			['POST', '/_app/x'],
			['PUT', '/api/tv/decide'],
			['DELETE', '/api/tv/state']
		])
			expect(screenRefusal(0, m, p, false), `${m} ${p}`).not.toBeNull();
	});

	it('refuses a path with dot segments, doubled or escaped slashes, or control characters', () => {
		for (const p of [
			'/tv/../api/inbox',
			'/tv/%2e%2e/x',
			'/api/tv/%2fx',
			'//api/tv/state',
			'/tv\\..',
			'/tv/%00',
			'/api/tv/%0a'
		])
			expect(grantPath(SCREEN_GRANT.read, p), p).toBe(false);
	});

	it('never opens a WebSocket, and only looks at a preview', () => {
		expect(screenRefusal(0, 'GET', '/tv', true)).not.toBeNull();
		expect(screenRefusal(5240, 'GET', '/anything', false)).toBeNull();
		expect(screenRefusal(5240, 'POST', '/anything', false)).toMatch(/only looks/);
		expect(screenRefusal(5240, 'GET', '/', true)).toMatch(/only looks/);
	});

	it('reads the screen the connector stamped, and nothing when there is none', () => {
		expect(screenOf(new Headers())).toBeNull();
		expect(
			screenOf(
				new Headers({
					'x-wheelhouse-remote-screen': 'tv-1',
					'x-wheelhouse-remote-screen-name': 'Living%20room%20TV'
				})
			)
		).toEqual({ id: 'tv-1', name: 'Living room TV' });
		expect(screenOf(new Headers({ 'x-wheelhouse-remote-screen': 'tv-1' }))).toEqual({
			id: 'tv-1',
			name: 'TV'
		});
	});
});

describe('decisions a TV may not take', () => {
	const card = (title: string, question = title, key = 'k') => ({ title, question, key });
	it('sends the vault, secrets and anything destructive to the phone', () => {
		for (const t of [
			'Add the new STRIPE_TEST_KEY to the vault?',
			'Rotate the API key for the mailer',
			'Store the deploy credentials',
			'Force-push the rewritten branch',
			'Delete the production database backups',
			'Drop the table users_old',
			'This can’t be undone: wipe the staging data'
		])
			expect(needsPasskey(card(t)), t).toBe(true);
	});
	it('lets the rest through: merges, sign-offs, product calls', () => {
		for (const t of [
			'Merge pull request #142? Its checks are green.',
			'Share tokens are now 12 random bytes: keep it?',
			'Both onboarding designs are ready to compare. Which should ship?',
			'Delete the empty state illustration from the album page?'
		])
			expect(needsPasskey(card(t)), t).toBe(false);
	});
});

describe('the D-pad', () => {
	const box = (left: number, top: number, w = 100, h = 100): Box => ({
		left,
		top,
		right: left + w,
		bottom: top + h
	});
	it('moves to the nearest box that way, sideways distance weighing most', () => {
		const from = box(0, 0);
		const boxes = [box(150, 0), box(300, 0), box(120, 400), box(0, 150)];
		expect(nearest(from, boxes, 'right')).toBe(0);
		expect(nearest(from, boxes, 'down')).toBe(3);
		expect(nearest(from, boxes, 'left')).toBe(-1);
		expect(nearest(from, boxes, 'up')).toBe(-1);
	});
	it('prefers the box in line over a nearer one off to the side', () => {
		expect(nearest(box(0, 0), [box(130, 300), box(400, 0)], 'right')).toBe(1);
	});
	it('maps a remote’s keys, and nothing else', () => {
		expect(tvKey('ArrowLeft')).toBe('left');
		expect(tvKey('Enter')).toBe('ok');
		expect(tvKey('GoBack')).toBe('back');
		expect(tvKey('Escape')).toBe('back');
		expect(tvKey('q')).toBeNull();
	});
});

describe('ago', () => {
	const now = Date.parse('2026-12-16T21:14:00Z');
	it('says how long ago in a word', () => {
		expect(ago('2026-12-16T21:14:00Z', now)).toBe('now');
		expect(ago('2026-12-16T21:07:00Z', now)).toBe('7m');
		expect(ago('2026-12-16T19:14:00Z', now)).toBe('2h');
		expect(ago('2026-12-13T21:14:00Z', now)).toBe('3d');
		expect(ago(null, now)).toBe('');
	});
});
