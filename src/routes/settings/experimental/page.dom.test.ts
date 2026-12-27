import { flushSync, mount, tick, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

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
	it('offers automatic switching, and New task, pieces of work, the simple phone view, the fleet review loop and Crew chat, all off: Fleet and the rest are part of Wheelhouse now, All hands and Fleet panels are gone, and Soundings is on the Health page', () => {
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false,
						crewChat: false,
						taskGrouping: false
					},
					enabled: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false,
						crewChat: false,
						taskGrouping: false
					}
				}
			} as never
		});
		expect(
			[...document.querySelectorAll('input[type="checkbox"]')].map((i) =>
				i.getAttribute('aria-label')
			)
		).toEqual([
			'Enable Automatic provider switching',
			'Enable New task',
			'Enable Pieces of work',
			'Enable Simple phone view',
			'Enable Fleet review loop',
			'Enable Crew chat'
		]);
		expect(checkbox('New task').checked).toBe(false);
		expect(checkbox('Pieces of work').checked).toBe(false);
		expect(checkbox('Simple phone view').checked).toBe(false);
		expect(checkbox('Fleet review loop').checked).toBe(false);
		expect(checkbox('Crew chat').checked).toBe(false);
		for (const gone of [
			'All hands',
			'Fleet panels',
			'Fleet',
			'Remote access',
			'Events and reminders',
			'Hosted second mates',
			'Chat lanes',
			'Live review sessions',
			'Live mode'
		])
			expect(checkbox(gone)).toBeNull();
		expect(document.body.textContent).toContain('Fleet, live mode');
	});

	it('puts a refused change back to its saved value and shows why', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ message: 'Could not save.' }, { status: 500 }))
		);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false
					},
					enabled: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false
					}
				}
			} as never
		});
		const switching = checkbox('Automatic provider switching');
		expect(switching.checked).toBe(true);

		switching.click();
		await settle();

		expect(switching.checked).toBe(true);
		expect(document.querySelector('[role="alert"]')?.textContent).toBe('Could not save.');
	});

	it('changes automatic switching immediately without restarting Wheelhouse', async () => {
		const fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
			expect(JSON.parse(String(init?.body))).toEqual({
				feature: 'automaticProviderSwitching',
				enabled: false
			});
			return Response.json({
				saved: {
					soundings: false,
					automaticProviderSwitching: false,
					newTask: false,
					simplePhoneView: false,
					reviewLoop: false
				},
				restartRequired: false
			});
		});
		vi.stubGlobal('fetch', fetch);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					saved: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false
					},
					enabled: {
						soundings: false,
						automaticProviderSwitching: true,
						newTask: false,
						simplePhoneView: false,
						reviewLoop: false
					}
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
