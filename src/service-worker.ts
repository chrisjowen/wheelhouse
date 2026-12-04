/// <reference no-default-lib="true"/>
/// <reference lib="esnext" />
/// <reference lib="webworker" />
/// <reference types="@sveltejs/kit" />

import { base, build, files, version } from '$service-worker';
import {
	OFFLINE_PAGE,
	isShellCache,
	keepable,
	route,
	shellCache,
	shellPaths,
	staticPaths
} from '$lib/pwa';

/**
 * Wheelhouse installed as an app: keeps the app shell so it starts fast, and
 * shows the offline page when the server cannot be reached. Nothing else is
 * kept; the rules are in $lib/pwa.ts.
 */

const sw = self as unknown as ServiceWorkerGlobalScope;
const CACHE = shellCache(version);
const shell = new Set(shellPaths(base, build, files));

sw.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			// One by one, so a file the server will not give (behind a relay's sign-in, say) is skipped.
			await Promise.all(
				staticPaths(base, files).map(async (path) => {
					const res = await fetch(path, { cache: 'no-cache' }).catch(() => null);
					if (res && keepable(res)) await cache.put(path, res);
				})
			);
			await sw.skipWaiting();
		})()
	);
});

sw.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const name of await caches.keys())
				if (isShellCache(name) && name !== CACHE) await caches.delete(name);
			await sw.registration.navigationPreload?.enable();
			await sw.clients.claim();
		})()
	);
});

sw.addEventListener('fetch', (event) => {
	const how = route(event.request, sw.location.origin, shell);
	if (how === 'shell') {
		event.respondWith(
			(async () => {
				const cache = await caches.open(CACHE);
				const hit = await cache.match(event.request);
				if (hit) return hit;
				const res = await fetch(event.request);
				if (keepable(res)) event.waitUntil(cache.put(event.request, res.clone()));
				return res;
			})()
		);
	} else if (how === 'page') {
		event.respondWith(
			(async () => {
				try {
					return (await event.preloadResponse) ?? (await fetch(event.request));
				} catch (e) {
					const offline = await caches.match(base + OFFLINE_PAGE, { cacheName: CACHE });
					if (offline) return offline;
					throw e;
				}
			})()
		);
	}
});
