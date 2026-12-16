import { describe, expect, it, vi } from 'vitest';
import { watchForUpdates } from './appupdate';

/** A page left open, as on a phone, asks whether Wheelhouse was updated whenever it comes back. */

function watch() {
	const check = vi.fn(async () => false);
	const refreshWorker = vi.fn(async () => {});
	const watcher = watchForUpdates({ check, refreshWorker });
	return { check, refreshWorker, ...watcher };
}

function setHidden(hidden: boolean) {
	Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
	document.dispatchEvent(new Event('visibilitychange'));
}

describe('picking up a new build in an open page', () => {
	it('asks at once, for the build and the service worker', () => {
		const w = watch();
		expect(w.check).toHaveBeenCalledOnce();
		expect(w.refreshWorker).toHaveBeenCalledOnce();
		w.stop();
	});

	it('asks again when the page comes back into view, not when it goes', () => {
		const w = watch();
		setHidden(true);
		expect(w.check).toHaveBeenCalledTimes(1);
		setHidden(false);
		expect(w.check).toHaveBeenCalledTimes(2);
		expect(w.refreshWorker).toHaveBeenCalledTimes(2);
		w.stop();
	});

	it('asks when the page comes back from the back-forward cache, or back online', () => {
		const w = watch();
		window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: false }));
		expect(w.check).toHaveBeenCalledTimes(1);
		window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }));
		expect(w.check).toHaveBeenCalledTimes(2);
		window.dispatchEvent(new Event('online'));
		expect(w.check).toHaveBeenCalledTimes(3);
		w.stop();
	});

	it('asks when told the server restarted, and no more once stopped', () => {
		const w = watch();
		w.now();
		expect(w.check).toHaveBeenCalledTimes(2);
		w.stop();
		setHidden(false);
		window.dispatchEvent(new Event('online'));
		expect(w.check).toHaveBeenCalledTimes(2);
	});

	it('shrugs off a check that fails', async () => {
		const check = vi.fn(async () => {
			throw new Error('offline');
		});
		const w = watchForUpdates({
			check,
			refreshWorker: async () => Promise.reject(new Error('no'))
		});
		await Promise.resolve();
		expect(check).toHaveBeenCalledOnce();
		w.stop();
	});
});
