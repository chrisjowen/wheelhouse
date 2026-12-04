import { describe, expect, it, vi } from 'vitest';
import { install } from './install.svelte';

/** The menu's Install Wheelhouse: there only while the browser offers to install it. */

function offer(outcome: 'accepted' | 'dismissed' = 'accepted') {
	const e = new Event('beforeinstallprompt', { cancelable: true });
	return Object.assign(e, {
		prompt: vi.fn(async () => {}),
		userChoice: Promise.resolve({ outcome })
	});
}

describe('installing Wheelhouse', () => {
	it('is offered once the browser offers it, and shows the browser’s dialog once', async () => {
		const stop = install.listen();
		expect(install.available).toBe(false);
		const e = offer();
		window.dispatchEvent(e);
		expect(e.defaultPrevented).toBe(true);
		expect(install.available).toBe(true);

		expect(await install.install()).toBe(true);
		expect(e.prompt).toHaveBeenCalledOnce();
		expect(install.available).toBe(false);
		expect(await install.install()).toBe(false);
		stop();
	});

	it('takes an offer made before the app started', async () => {
		const w = window as Window & { wheelhouseInstall?: unknown };
		w.wheelhouseInstall = offer('dismissed');
		const stop = install.listen();
		expect(install.available).toBe(true);
		expect(await install.install()).toBe(false);
		w.wheelhouseInstall = null;
		stop();
	});

	it('is no longer offered once installed', () => {
		const stop = install.listen();
		window.dispatchEvent(offer());
		window.dispatchEvent(new Event('appinstalled'));
		expect(install.available).toBe(false);
		stop();
	});

	it('stops listening when the app stops', () => {
		install.listen()();
		window.dispatchEvent(offer());
		expect(install.available).toBe(false);
	});
});
