/**
 * What Wheelhouse's service worker (src/service-worker.ts) keeps, and how it
 * answers each request. It keeps only the app shell: the scripts and styles a
 * build makes, the icons and the offline page. A page, an API answer, an event
 * stream or a file is never kept, since each says something of the captain's
 * work; those always go to the server. When a page cannot reach the server at
 * all, the worker answers with the offline page instead.
 */

/** The page shown when Wheelhouse cannot be reached, kept with the shell. */
export const OFFLINE_PAGE = '/offline.html';

/** The files in `static/` the shell keeps: the icons, the manifest and the offline page. */
const SHELL_STATIC = /^\/(?:offline\.html|manifest\.webmanifest|favicon\.svg|[\w-]+\.png)$/;

/** The cache holding one build's shell; an older build's is deleted when this one takes over. */
export const shellCache = (version: string) => `wheelhouse-shell-${version}`;

/** Whether a cache is one this worker made and may delete. */
export const isShellCache = (name: string) => name.startsWith('wheelhouse-shell-');

/** The static files the shell keeps, under `base` (the path Wheelhouse is served from, empty at a host's root). */
export function staticPaths(base: string, files: string[]): string[] {
	const statics = files.filter((f) => SHELL_STATIC.test(f.slice(base.length)));
	return [...new Set([...statics, base + OFFLINE_PAGE])];
}

/**
 * The paths the shell may keep: the static files, fetched when the worker
 * installs, and every file the build made, each kept the first time a page
 * uses it (all of them at once would be megabytes, most never needed).
 */
export const shellPaths = (base: string, build: string[], files: string[]): string[] => [
	...new Set([...build, ...staticPaths(base, files)])
];

/**
 * How the worker answers a request:
 * - `shell`: from the kept shell, else the network, keeping it (a build's files never change);
 * - `page`: from the network, with the offline page when the server cannot be reached;
 * - `network`: not touched at all, as if there were no worker.
 */
export type Route = 'shell' | 'page' | 'network';

export function route(
	req: { method: string; url: string; mode: string },
	origin: string,
	shell: ReadonlySet<string>
): Route {
	if (req.method !== 'GET') return 'network';
	const url = new URL(req.url);
	if (url.origin !== origin) return 'network';
	if (req.mode === 'navigate') return 'page';
	// A query string asks for something else than the kept file (`?download`, a cache buster).
	if (!url.search && shell.has(url.pathname)) return 'shell';
	return 'network';
}

/** Whether an answer may be kept: a plain success, not a redirect to a sign-in page. */
export const keepable = (res: { ok: boolean; redirected: boolean; type: string }) =>
	res.ok && !res.redirected && res.type === 'basic';

/**
 * The `cache-control` the server gives an answer that set none. A page, the
 * service worker and `_app/version.json` must be asked of the server every time
 * (`no-cache` still lets the browser keep a copy and check it with its ETag),
 * else a phone keeps showing the build it last saw after Wheelhouse is updated.
 * Only a build's own files, whose names change with their content, may be kept
 * as they are; adapter-node marks those immutable itself.
 */
export const defaultCacheControl = (pathname: string): string | null =>
	pathname.startsWith('/_app/immutable/') ? null : 'no-cache';
