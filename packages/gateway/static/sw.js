// Fleetyard's service worker: keeps the static shell so the installed app opens offline.
// It stores only the files in SHELL, fetched without cookies when it installs. It never stores a
// page, an API response or anything a signed-in request returned, and it leaves alone every
// request that isn't a same-origin GET: relay hosts, passkey ceremonies, the pairing API and
// every form post go straight to the network as if it weren't there.

// The gateway fills in a hash of the shell's files, so a deploy that changes them installs afresh.
const VERSION = '__SHELL_VERSION__';
const CACHE = `whc-shell-${VERSION}`;
const OFFLINE = '/offline';
const SHELL = [
	OFFLINE,
	'/static/app.css',
	'/static/app.js',
	'/static/pwa.js',
	'/static/app-icon.svg',
	'/static/icon-192.png'
];

/**
 * What to do with a request: 'shell' (network, its cached copy if that fails), 'page' (network,
 * offline page if it fails) or 'pass'.
 */
function route(request, origin) {
	if (request.method !== 'GET') return 'pass';
	const url = new URL(request.url);
	if (url.origin !== origin) return 'pass';
	if (SHELL.includes(url.pathname) && !url.search) return 'shell';
	if (request.mode === 'navigate' && !url.pathname.startsWith('/v1/')) return 'page';
	return 'pass';
}

self.addEventListener('install', (event) => {
	event.waitUntil(
		(async () => {
			const cache = await caches.open(CACHE);
			await cache.addAll(SHELL.map((path) => new Request(path, { credentials: 'omit', cache: 'reload' })));
			await self.skipWaiting();
		})()
	);
});

self.addEventListener('activate', (event) => {
	event.waitUntil(
		(async () => {
			for (const key of await caches.keys()) if (key.startsWith('whc-shell-') && key !== CACHE) await caches.delete(key);
			await self.clients.claim();
		})()
	);
});

self.addEventListener('fetch', (event) => {
	const how = route(event.request, self.location.origin);
	if (how === 'shell') {
		// Fresh first: a page from a new deploy must never run an older deploy's script. The copy kept
		// at install is for when the network is gone.
		event.respondWith(
			fetch(event.request, { cache: 'no-cache' }).catch(async () => (await caches.match(event.request, { cacheName: CACHE, ignoreVary: true })) || Response.error())
		);
	} else if (how === 'page') {
		// Pages are never stored: they belong to whoever is signed in.
		event.respondWith(
			fetch(event.request).catch(async () => (await caches.match(OFFLINE, { cacheName: CACHE })) || Response.error())
		);
	}
});
