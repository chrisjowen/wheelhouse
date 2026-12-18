import { describe, expect, it } from 'vitest';
import {
	OFFLINE_PAGE,
	defaultCacheControl,
	isShellCache,
	keepable,
	route,
	shellCache,
	shellPaths,
	staticPaths
} from './pwa';

/** The service worker keeps the app shell and nothing of the captain's work. */

const ORIGIN = 'https://ship.example';
const build = ['/_app/immutable/entry/start.abc.js', '/_app/immutable/assets/0.def.css'];
const files = [
	'/apple-touch-icon.png',
	'/favicon.svg',
	'/icon-192.png',
	'/icon-512.png',
	'/manifest.webmanifest',
	'/offline.html',
	'/notes.txt'
];
const shell = new Set(shellPaths('', build, files));
const get = (path: string, mode = 'no-cors') => ({ method: 'GET', url: ORIGIN + path, mode });

describe('the shell the service worker keeps', () => {
	it('is the build, the icons, the manifest and the offline page', () => {
		expect([...shell].sort()).toEqual(
			[...build, ...files.filter((f) => f !== '/notes.txt')].sort()
		);
	});

	it('is fetched up front only for the icons, the manifest and the offline page', () => {
		expect(staticPaths('', files).sort()).toEqual(files.filter((f) => f !== '/notes.txt').sort());
		expect(staticPaths('', [])).toEqual([OFFLINE_PAGE]);
	});

	it('is under the path Wheelhouse is served from', () => {
		expect(staticPaths('/ship', ['/ship/icon-192.png'])).toEqual([
			'/ship/icon-192.png',
			'/ship/offline.html'
		]);
		expect(shellPaths('/ship', ['/ship/_app/immutable/a.js'], [])).toEqual([
			'/ship/_app/immutable/a.js',
			'/ship/offline.html'
		]);
	});

	it('is kept per build, and only its own caches are cleared', () => {
		expect(shellCache('123')).toBe('wheelhouse-shell-123');
		expect(isShellCache(shellCache('122'))).toBe(true);
		expect(isShellCache('some-other-app')).toBe(false);
	});
});

describe('how each request is answered', () => {
	it('serves the shell from the cache', () => {
		for (const path of shell) expect(route(get(path), ORIGIN, shell)).toBe('shell');
	});

	it('sends every page to the server, with the offline page as the fallback', () => {
		for (const path of ['/', '/tasks/wh-pwa', '/offline.html', '/api/fleet'])
			expect(route(get(path, 'navigate'), ORIGIN, shell)).toBe('page');
	});

	it('never touches API answers, event streams, files or anything not in the shell', () => {
		for (const path of [
			'/api/fleet',
			'/api/events',
			'/api/vault/names',
			'/files/report.pdf',
			'/_app/version.json',
			'/notes.txt',
			'/icon-192.png?download'
		])
			expect(route(get(path), ORIGIN, shell)).toBe('network');
	});

	it('leaves other methods and other origins alone', () => {
		const icon = build[0];
		expect(route({ ...get(icon), method: 'POST' }, ORIGIN, shell)).toBe('network');
		expect(route({ ...get('/', 'navigate'), method: 'POST' }, ORIGIN, shell)).toBe('network');
		expect(
			route({ method: 'GET', url: 'http://127.0.0.1:4321' + icon, mode: 'no-cors' }, ORIGIN, shell)
		).toBe('network');
		expect(
			route({ method: 'GET', url: 'http://preview.localhost/', mode: 'navigate' }, ORIGIN, shell)
		).toBe('network');
	});
});

describe('what may be kept', () => {
	const ok = { ok: true, redirected: false, type: 'basic' };
	it('is a plain success from the same origin', () => {
		expect(keepable(ok)).toBe(true);
	});
	it('is never an error, a redirect (to a sign-in page, say) or an opaque answer', () => {
		expect(keepable({ ...ok, ok: false })).toBe(false);
		expect(keepable({ ...ok, redirected: true })).toBe(false);
		expect(keepable({ ...ok, type: 'opaque' })).toBe(false);
	});
});

describe('what the server says about keeping an answer', () => {
	it('has every page, the worker and the version file checked with the server each time', () => {
		for (const path of [
			'/',
			'/tasks/wh-pwa',
			'/service-worker.js',
			'/_app/version.json',
			'/offline.html'
		])
			expect(defaultCacheControl(path)).toBe('no-cache');
	});

	it('leaves a build’s hashed files to adapter-node, which marks them immutable', () => {
		expect(defaultCacheControl('/_app/immutable/entry/start.abc.js')).toBeNull();
	});
});
