import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	data: { features: { fleet: false } },
	url: new URL('http://127.0.0.1:4310/settings/experimental')
}));

vi.mock('$app/state', () => ({ page: state }));

const { default: SettingsNav } = await import('./SettingsNav.svelte');
let app: ReturnType<typeof mount> | null = null;

afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	state.data.features.fleet = false;
});

function render() {
	app = mount(SettingsNav, { target: document.body });
	flushSync();
}

describe('Settings navigation', () => {
	it('shows Remote access to everyone, first, with Experimental features reachable', () => {
		render();
		const links = [...document.querySelectorAll('a')].map((a) => a.getAttribute('href'));
		expect(links[0]).toBe('/settings/remote');
		expect(document.querySelector('a[href="/settings/remote"]')?.textContent).toBe('Remote access');
		expect(document.querySelector('a[href="/settings/gateway"]')).toBeNull();
		expect(document.querySelector('a[href="/settings/cloud"]')).toBeNull();
		expect(document.querySelector('a[href="/settings/experimental"]')).not.toBeNull();
	});

	it('always shows Discussion, Live mode’s settings', () => {
		render();
		expect(document.querySelector('a[href="/settings/discussion"]')?.textContent).toBe(
			'Discussion'
		);
	});

	it('leaves Events to Fleet, with or without its flag', () => {
		render();
		expect(document.querySelector('a[href="/settings/events"]')).toBeNull();
		if (app) unmount(app);
		state.data.features.fleet = true;
		render();
		expect(document.querySelector('a[href="/settings/events"]')).toBeNull();
		expect(document.querySelectorAll('a[href="/settings/remote"]')).toHaveLength(1);
	});
});
