/**
 * A page left open picks up a new build of Wheelhouse. A phone keeps an
 * installed app's page alive for days, and Wheelhouse restarting its server
 * reloads only the page's data, so without this a phone goes on running the
 * build it first loaded. The page asks whether Wheelhouse was updated (`check`,
 * SvelteKit's `updated.check()`, which reads `_app/version.json` afresh) when it
 * comes back into view, comes back from the browser's back-forward cache, comes
 * back online, and when the server restarted; it also asks the browser for the
 * service worker's latest version, which takes over at once (src/service-worker.ts).
 * Once updated, UpdateNotice offers a reload.
 */

export interface UpdateChecks {
	/** Whether a newer build than this page's is being served. */
	check: () => Promise<boolean>;
	/** Asks the browser to fetch the service worker again. */
	refreshWorker?: () => Promise<unknown>;
}

/** The service worker's registration, when there is one, fetched again. */
export const refreshWorker = async () =>
	(await navigator.serviceWorker?.getRegistration())?.update();

/** Starts asking; returns what asks now (for a server restart) and what stops it. */
export function watchForUpdates(
	{ check, refreshWorker: worker }: UpdateChecks,
	win: Window = window
): { now: () => void; stop: () => void } {
	const now = () => {
		void check().catch(() => false);
		void worker?.().catch(() => {});
	};
	const shown = () => {
		if (!win.document.hidden) now();
	};
	const restored = (e: PageTransitionEvent) => {
		if (e.persisted) now();
	};
	win.document.addEventListener('visibilitychange', shown);
	win.addEventListener('pageshow', restored);
	win.addEventListener('online', now);
	now();
	return {
		now,
		stop: () => {
			win.document.removeEventListener('visibilitychange', shown);
			win.removeEventListener('pageshow', restored);
			win.removeEventListener('online', now);
		}
	};
}
