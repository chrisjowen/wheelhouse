import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setMateNames } from '$lib/client/matenames.svelte';
import { cleanMateName } from '$lib/matenames';

vi.mock('$app/state', () => ({
	page: { data: { sessionToken: 'test-session' }, url: new URL('http://127.0.0.1:4310/') }
}));

const { default: MateName } = await import('./MateName.svelte');
const { default: WhereBadge } = await import('./WhereBadge.svelte');

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('a second mate’s display name', () => {
	let app: ReturnType<typeof mount> | null = null;
	afterEach(() => {
		if (app) unmount(app);
		app = null;
		document.body.innerHTML = '';
		setMateNames({});
		vi.unstubAllGlobals();
	});

	it('is set from the card, saved to Wheelhouse, and shown at once with the id beside it', async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (url: string, init: RequestInit) => {
				calls.push({ url, init });
				const { name } = JSON.parse(String(init.body)) as { name: string };
				// As the server saves it: cleaned, or cleared when empty.
				return Response.json({ names: name ? { 'hostinger-mate': cleanMateName(name) } : {} });
			})
		);
		app = mount(MateName, { target: document.body, props: { id: 'hostinger-mate' } });
		const q = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`);
		expect(q('mate-name')?.textContent).toBe('hostinger-mate');
		expect(q('mate-id')).toBeNull();

		q('mate-rename')!.click();
		flushSync();
		const input = q('mate-rename-input') as HTMLInputElement;
		input.value = '  Hostinger box ';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		q('mate-rename-form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await settle();
		flushSync();

		expect(calls[0].url).toBe('/api/second-mates/hostinger-mate/name');
		expect(calls[0].init.method).toBe('PUT');
		expect((calls[0].init.headers as Record<string, string>)['x-wheelhouse-session']).toBe(
			'test-session'
		);
		expect(q('mate-name')?.textContent).toBe('Hostinger box');
		expect(q('mate-name')?.title).toBe('Hostinger box (hostinger-mate)');
		expect(q('mate-id')?.textContent).toBe('hostinger-mate');

		q('mate-rename')!.click();
		flushSync();
		q('mate-rename-clear')!.click();
		await settle();
		flushSync();
		expect(JSON.parse(String(calls[1].init.body))).toEqual({ name: '' });
		expect(q('mate-name')?.textContent).toBe('hostinger-mate');
	});

	it('says why when the name could not be saved, and keeps the form open', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => Response.json({ message: 'Disk full.' }, { status: 500 }))
		);
		app = mount(MateName, { target: document.body, props: { id: 'docket' } });
		document.querySelector<HTMLElement>('[data-testid="mate-rename"]')!.click();
		flushSync();
		document
			.querySelector('[data-testid="mate-rename-form"]')!
			.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
		await settle();
		flushSync();
		expect(document.querySelector('[role="alert"]')?.textContent).toBe('Disk full.');
		expect(document.querySelector('[data-testid="mate-rename-input"]')).not.toBeNull();
	});

	it('names a task’s second mate on its card, keeping the id on hover and in the data', () => {
		setMateNames({ 'hostinger-mate': 'Hostinger box' });
		app = mount(WhereBadge, {
			target: document.body,
			props: { task: { secondMate: { id: 'hostinger-mate', host: 'fy-box', where: 'remote' } } }
		});
		const badge = document.querySelector<HTMLElement>('[data-second-mate-task]')!;
		expect(badge.dataset.secondMateTask).toBe('hostinger-mate');
		expect(badge.textContent).toBe('Hostinger box · box');
		expect(badge.title).toBe(
			'Runs on second mate Hostinger box (hostinger-mate), on box, through Fleetyard'
		);
	});
});
