// The installed app: the service worker's caching rules and the "Add to home screen" hint, each run
// from its own file in a sandbox, and the gateway routes that serve them.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { github, freePort, loopbackLookup } from './helpers.js';

const STATIC = path.join(import.meta.dirname, '..', 'static');
const ORIGIN = 'https://cloud.example.net';

interface FakeEvent {
	request: { method: string; url: string; mode: string; headers?: Record<string, string> };
	responded?: Promise<Response>;
}

/** static/sw.js in a sandbox with an in-memory Cache Storage and a scripted network. */
function loadWorker() {
	const listeners = new Map<string, (e: any) => void>();
	const stores = new Map<string, Map<string, Response>>();
	const writes: string[] = [];
	let installing = false;
	const network: { calls: any[]; offline: boolean; reply: (url: string) => Response } = {
		calls: [],
		offline: false,
		reply: (url) => new Response(`network ${url}`, { headers: { 'content-type': 'text/html' } })
	};
	const fetch = async (req: any) => {
		network.calls.push(req);
		if (network.offline) throw new TypeError('Failed to fetch');
		return network.reply(new URL(req.url).pathname);
	};
	const key = (req: any) => new URL(typeof req === 'string' ? req : req.url, ORIGIN).pathname;
	const caches = {
		async open(name: string) {
			const store = stores.get(name) ?? new Map<string, Response>();
			stores.set(name, store);
			const write = (what: string) => {
				writes.push(what);
				if (!installing) throw new Error(`cache written outside install: ${what}`);
			};
			return {
				async addAll(reqs: any[]) {
					for (const r of reqs) {
						write(`addAll ${key(r)}`);
						store.set(key(r), await fetch(r));
					}
				},
				async add(r: any) {
					write(`add ${key(r)}`);
				},
				async put(r: any) {
					write(`put ${key(r)}`);
				}
			};
		},
		async keys() {
			return [...stores.keys()];
		},
		async delete(name: string) {
			return stores.delete(name);
		},
		async match(req: any, opts: { cacheName?: string } = {}) {
			return stores.get(opts.cacheName ?? '')?.get(key(req))?.clone();
		}
	};
	// A worker resolves relative URLs against its own origin.
	class SwRequest extends Request {
		constructor(input: string, init?: RequestInit) {
			super(new URL(input, ORIGIN), init);
		}
	}
	const self = {
		location: { origin: ORIGIN },
		addEventListener: (type: string, fn: (e: any) => void) => listeners.set(type, fn),
		skipWaiting: async () => {},
		clients: { claim: async () => {} }
	};
	const code = fs.readFileSync(path.join(STATIC, 'sw.js'), 'utf8').replace('__SHELL_VERSION__', 'test');
	vm.runInNewContext(code, { self, caches, fetch, Request: SwRequest, Response, URL });

	return {
		stores,
		writes,
		network,
		async install() {
			installing = true;
			let done: Promise<unknown> = Promise.resolve();
			listeners.get('install')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
			await done;
			installing = false;
		},
		async activate() {
			let done: Promise<unknown> = Promise.resolve();
			listeners.get('activate')!({ waitUntil: (p: Promise<unknown>) => (done = p) });
			await done;
		},
		/** Sends a fetch event; the response, or undefined when the worker left it to the network. */
		async fetch(url: string, opts: { method?: string; mode?: string; cookie?: boolean } = {}) {
			const e: FakeEvent = {
				request: {
					method: opts.method ?? 'GET',
					url: new URL(url, ORIGIN).href,
					mode: opts.mode ?? 'navigate',
					headers: opts.cookie ? { cookie: '__Host-whc_session=secret' } : {}
				}
			};
			listeners.get('fetch')!({ ...e, respondWith: (p: Promise<Response>) => (e.responded = p) });
			return e.responded && (await e.responded);
		}
	};
}

describe('service worker', () => {
	it('precaches only the static shell, fetched without cookies', async () => {
		const sw = loadWorker();
		await sw.install();
		expect([...sw.stores.keys()]).toEqual(['whc-shell-test']);
		const shell = [...sw.stores.get('whc-shell-test')!.keys()];
		expect(shell).toContain('/offline');
		for (const p of shell) expect(p === '/offline' || p.startsWith('/static/')).toBe(true);
		expect(shell).not.toContain('/machines');
		expect(shell).not.toContain('/');
		for (const req of sw.network.calls) {
			expect(req.credentials).toBe('omit');
			expect(req.cache).toBe('reload');
		}
	});

	it('drops the caches of older versions when it activates', async () => {
		const sw = loadWorker();
		sw.stores.set('whc-shell-old', new Map());
		sw.stores.set('something-else', new Map());
		await sw.install();
		await sw.activate();
		expect([...sw.stores.keys()].sort()).toEqual(['something-else', 'whc-shell-test']);
	});

	it('never stores a signed-in page or API response', async () => {
		const sw = loadWorker();
		await sw.install();
		const before = [...sw.stores.get('whc-shell-test')!.keys()];
		sw.writes.length = 0;
		for (const url of ['/machines', '/account', '/admin', '/pair', '/activity', '/', '/invite/abcdefghijklmnopqrstuv']) {
			const res = await sw.fetch(url, { cookie: true });
			expect(await res!.text()).toBe(`network ${url}`);
		}
		expect(await sw.fetch('/machines/status.json', { mode: 'cors', cookie: true })).toBeUndefined();
		expect(sw.writes).toEqual([]);
		expect([...sw.stores.get('whc-shell-test')!.keys()]).toEqual(before);
	});

	it('serves the offline page when a page cannot be reached', async () => {
		const sw = loadWorker();
		sw.network.reply = (url) => new Response(url === '/offline' ? 'offline page' : 'shell file');
		await sw.install();
		sw.network.offline = true;
		expect(await (await sw.fetch('/machines'))!.text()).toBe('offline page');
		expect(await (await sw.fetch('/pair'))!.text()).toBe('offline page');
	});

	it('serves shell files fresh from the network, and from its cache when offline', async () => {
		const sw = loadWorker();
		sw.network.reply = (url) => new Response(`v1 ${url}`);
		await sw.install();
		const installed = [...sw.writes];
		// A new deploy's script, never the one cached at install: a page must not run an older script.
		sw.network.reply = (url) => new Response(`v2 ${url}`);
		expect(await (await sw.fetch('/static/app.js', { mode: 'no-cors' }))!.text()).toBe('v2 /static/app.js');
		sw.network.offline = true;
		expect(await (await sw.fetch('/static/app.css', { mode: 'no-cors' }))!.text()).toBe('v1 /static/app.css');
		expect(sw.writes).toEqual(installed);
	});

	it('leaves relay hosts, passkeys, pairing and form posts alone', async () => {
		const sw = loadWorker();
		await sw.install();
		const untouched = [
			sw.fetch('https://abcdefghijklmnopqrst.cloud.example.net/', { cookie: true }),
			sw.fetch('https://abcdefghijklmnopqrst-p5173.cloud.example.net/static/app.css', { mode: 'no-cors' }),
			sw.fetch('https://other.example/', {}),
			sw.fetch('/auth/options', { method: 'POST', mode: 'cors' }),
			sw.fetch('/auth/verify', { method: 'POST', mode: 'cors' }),
			sw.fetch('/invite/abcdefghijklmnopqrstuv/verify', { method: 'POST', mode: 'cors' }),
			sw.fetch('/account/passkeys/verify', { method: 'POST', mode: 'cors' }),
			sw.fetch('/machines/0b5b4c36-55f4-4f6d-9b16-3a1f0b8a1c2d/open', { method: 'POST' }),
			sw.fetch('/signout', { method: 'POST' }),
			sw.fetch('/v1/pair/start', { method: 'POST', mode: 'cors' }),
			sw.fetch('/v1/pair/poll', { mode: 'cors' }),
			sw.fetch('/v1/pair/start'),
			sw.fetch('/static/app.css?v=2', { mode: 'no-cors' }),
			sw.fetch('/manifest.webmanifest', { mode: 'cors' })
		];
		for (const res of await Promise.all(untouched)) expect(res).toBeUndefined();
	});
});

/** static/pwa.js in a sandbox with no page to act on, for its pure functions. */
function loadPwa(): Record<string, any> {
	const sandbox = { navigator: {}, document: { querySelector: () => null, querySelectorAll: () => [] } } as Record<string, any>;
	vm.runInNewContext(fs.readFileSync(path.join(STATIC, 'pwa.js'), 'utf8'), sandbox);
	return sandbox;
}

describe('install hint', () => {
	const installHint: (env: Record<string, boolean>) => string = loadPwa().installHint;
	const phone = { standalone: false, dismissed: false, ios: false, android: false, canPrompt: false };

	it('shows iPhone users the Share steps', () => {
		expect(installHint({ ...phone, ios: true })).toBe('ios');
	});

	it('offers Android the Install button once the browser can prompt', () => {
		expect(installHint({ ...phone, android: true, canPrompt: true })).toBe('prompt');
		expect(installHint({ ...phone, android: true })).toBe('');
	});

	it('stays hidden in the installed app, once dismissed, and on desktops', () => {
		expect(installHint({ ...phone, ios: true, standalone: true })).toBe('');
		expect(installHint({ ...phone, android: true, canPrompt: true, standalone: true })).toBe('');
		expect(installHint({ ...phone, ios: true, dismissed: true })).toBe('');
		expect(installHint({ ...phone, android: true, canPrompt: true, dismissed: true })).toBe('');
		expect(installHint({ ...phone, canPrompt: true })).toBe('');
		expect(installHint(phone)).toBe('');
	});
});

describe('machine frame in the app', () => {
	const appFrameSrc: (origin: string, hash: string) => string = loadPwa().appFrameSrc;
	const relay = 'https://abcdefghijklmnopqrst.cloud.example.net';

	it('enters the relay host with the ticket handed over in the fragment', () => {
		expect(appFrameSrc(relay, '#ticket=AbC_d-9')).toBe(`${relay}/__whc/enter?ticket=AbC_d-9`);
	});

	it("starts at the relay host's root without a ticket, or with anything else in the fragment", () => {
		expect(appFrameSrc(relay, '')).toBe(`${relay}/`);
		for (const hash of ['#ticket=', '#ticket=a&next=//evil.example', '#grant=x.y', '#ticket=a/../b', '#x']) {
			expect(appFrameSrc(relay, hash)).toBe(`${relay}/`);
		}
	});
});

describe('gateway', () => {
	let gw: Gateway;
	let origin: string;
	let f: Flow;

	beforeAll(async () => {
		const port = await freePort();
		origin = `http://whc.test:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_BRAND_NAME: 'Example Gateway', WHC_PUBLIC_URL: origin, PORT: String(port) }));
		await gw.listen(port, '127.0.0.1');
		f = newFlow(origin, loopbackLookup);
	});

	afterAll(async () => {
		await gw?.close();
	});

	it('serves a manifest that opens on My machines', async () => {
		const res = await f.browser.request(`${origin}/manifest.webmanifest`);
		expect(res.status).toBe(200);
		expect(res.headers['content-type']).toBe('application/manifest+json');
		const m = JSON.parse(res.text);
		expect(m).toMatchObject({ name: 'Example Gateway', start_url: '/machines', scope: '/', display: 'standalone' });
		expect(m.icons.map((i: any) => `${i.sizes} ${i.purpose ?? 'any'}`)).toEqual(['192x192 any', '512x512 any', '512x512 maskable', 'any any']);
		for (const icon of m.icons) {
			const file = await f.browser.request(`${origin}${icon.src}`);
			expect(file.status).toBe(200);
			expect(file.headers['content-type']).toBe(icon.type);
		}
		expect((await f.browser.request(`${origin}/static/apple-touch-icon.png`)).headers['content-type']).toBe('image/png');
	});

	it('uses the operator name and exposes the sign-in page on a self-hosted gateway', async () => {
		const landing = await f.browser.request(origin);
		expect(landing.status).toBe(200);
		expect(landing.text).toContain('<title>Sign in · Example Gateway</title>');
		expect(landing.text).toContain('href="/auth/github"');
		expect((await f.browser.request(`${origin}/request-access`)).status).toBe(404);
		expect((await f.browser.request(`${origin}/site/fy-flow.mp4`)).status).toBe(404);
	});

	it('serves the service worker from the root, versioned by the shell', async () => {
		const res = await f.browser.request(`${origin}/sw.js`);
		expect(res.status).toBe(200);
		expect(res.headers['content-type']).toMatch(/^text\/javascript/);
		expect(res.headers['cache-control']).toBe('no-cache');
		expect(res.text).not.toContain('__SHELL_VERSION__');
		expect(res.text).toMatch(/const VERSION = '[0-9a-f]{16}';/);
		expect((await f.browser.request(`${origin}/static/sw.js`)).status).not.toBe(200);
	});

	it('has the browser check scripts and styles every time, cheaply, so a page never runs an older deploy\'s script', async () => {
		const js = await f.browser.request(`${origin}/static/app.js`);
		expect(js.headers['cache-control']).toBe('no-cache');
		expect(js.headers.etag).toMatch(/^"[A-Za-z0-9_-]{22}"$/);
		const again = await f.browser.request(`${origin}/static/app.js`, { headers: { 'if-none-match': js.headers.etag! } });
		expect(again.status).toBe(304);
		expect(again.body.length).toBe(0);
		expect((await f.browser.request(`${origin}/static/app-icon.svg`)).headers['cache-control']).toBe('public, max-age=300');
	});

	it('serves the offline page to anyone, with no account in it', async () => {
		const res = await f.browser.request(`${origin}/offline`);
		expect(res.status).toBe(200);
		expect(res.text).toContain("You're offline");
		expect(res.text).not.toContain('class="nav"');
	});

	it('lets pages use the manifest and the worker under the CSP, and nothing more', async () => {
		// The sign-in page: the app's own <head> (the homepage at / has the public one).
		const res = await f.browser.request(`${origin}/?next=%2Fmachines`);
		const csp = String(res.headers['content-security-policy']);
		expect(csp).toContain("manifest-src 'self'");
		expect(csp).toContain("worker-src 'self'");
		expect(csp).toContain("script-src 'self';");
		expect(csp).toContain("default-src 'none'");
		expect(res.text).toContain('<link rel="manifest" href="/manifest.webmanifest">');
		expect(res.text).toContain('<link rel="apple-touch-icon" href="/static/apple-touch-icon.png">');
		expect(res.text).toContain('<meta name="apple-mobile-web-app-capable" content="yes">');
		expect(res.text).toContain('viewport-fit=cover');
	});

	it('puts a hidden install hint on My machines', async () => {
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'pwa' });
		await acceptInvite(f, `${origin}/invite/${token}`, 'Pat');
		const page = await f.browser.request(`${origin}/machines`);
		expect(page.status).toBe(200);
		expect(page.text).toMatch(/<aside class="install-hint" data-install-hint hidden>/);
		expect(page.text).toContain('Add to Home Screen');
	});
});
