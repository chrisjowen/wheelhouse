import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}) }));
vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'token' },
		url: new URL('http://127.0.0.1:4310/settings/experimental')
	}
}));

const { default: Page } = await import('./+page.svelte');

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const checkbox = (label: string) =>
	document.querySelector<HTMLInputElement>(`input[aria-label="Enable ${label}"]`)!;

async function settle() {
	for (let i = 0; i < 5; i++) await tick();
	await new Promise((resolve) => setTimeout(resolve, 0));
	flushSync();
}

describe('Settings → Experimental features', () => {
	it('offers only Fleet, Soundings and automatic switching: the rest is part of Wheelhouse now', () => {
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: { fleet: false, soundings: false, automaticProviderSwitching: true },
					enabled: { fleet: false, soundings: false, automaticProviderSwitching: true }
				}
			} as never
		});
		expect(
			[...document.querySelectorAll('input[type="checkbox"]')].map((i) =>
				i.getAttribute('aria-label')
			)
		).toEqual([
			'Enable Fleet',
			'Enable Soundings (health check)',
			'Enable Automatic provider switching'
		]);
		for (const gone of [
			'Remote access',
			'Events and reminders',
			'Hosted second mates',
			'Chat lanes',
			'Live review sessions',
			'Live mode'
		])
			expect(checkbox(gone)).toBeNull();
	});

	it('puts a refused Fleet change back to its saved value and shows why', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ message: 'Only on this computer.' }, { status: 403 }))
		);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: { fleet: true, soundings: false, automaticProviderSwitching: true },
					enabled: { fleet: true, soundings: false, automaticProviderSwitching: true }
				}
			} as never
		});
		const fleet = checkbox('Fleet');
		expect(fleet.checked).toBe(true);

		fleet.click();
		await settle();

		expect(fleet.checked).toBe(true);
		expect(document.querySelector('[role="alert"]')?.textContent).toBe('Only on this computer.');
	});

	it('keeps a successful change ticked', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () =>
				Response.json({
					saved: { fleet: true, soundings: false, automaticProviderSwitching: true },
					restartRequired: true
				})
			)
		);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: { fleet: false, soundings: false, automaticProviderSwitching: true },
					enabled: { fleet: false, soundings: false, automaticProviderSwitching: true }
				}
			} as never
		});
		const fleet = checkbox('Fleet');

		fleet.click();
		await settle();

		expect(fleet.checked).toBe(true);
		expect(document.querySelector('[role="status"]')?.textContent).toContain(
			'Fleet is in the menu, with Remotes, Second mates and Events'
		);
	});

	it('changes automatic switching immediately without restarting Wheelhouse', async () => {
		const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			expect(JSON.parse(String(init?.body))).toEqual({
				feature: 'automaticProviderSwitching',
				enabled: false
			});
			return Response.json({
				saved: { fleet: false, soundings: false, automaticProviderSwitching: false },
				restartRequired: false
			});
		});
		vi.stubGlobal('fetch', fetch);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: { fleet: false, soundings: false, automaticProviderSwitching: true },
					enabled: { fleet: false, soundings: false, automaticProviderSwitching: true }
				}
			} as never
		});
		const switching = checkbox('Automatic provider switching');

		switching.click();
		await settle();

		expect(switching.checked).toBe(false);
		expect(document.querySelector('[role="status"]')?.textContent).toContain('updated immediately');
		expect(fetch).toHaveBeenCalledOnce();
	});
});
