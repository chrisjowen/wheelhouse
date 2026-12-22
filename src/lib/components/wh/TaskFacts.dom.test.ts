import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { prGreen, question } from '../../../../tests/helpers/task-summary';
import type { TaskSummary } from '$lib/types';

vi.mock('$app/state', () => ({ page: { data: {} } }));
const { default: TaskFacts } = await import('./TaskFacts.svelte');

let app: ReturnType<typeof mount> | null = null;
// A reported preview is checked for whether it still answers: it does, here.
beforeEach(() => {
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
	);
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

function draw(task: TaskSummary, onpreview: (from: HTMLElement) => void = () => {}) {
	app = mount(TaskFacts, {
		target: document.body,
		props: { task, detail: null, onpreview, onjump: () => {} }
	});
	flushSync();
}
const glance = () =>
	Object.fromEntries(
		[...document.querySelectorAll('[data-facts-glance] dt')].map((dt) => [
			dt.textContent?.trim(),
			dt.nextElementSibling?.textContent?.replace(/\s+/g, ' ').trim()
		])
	);

describe("a task's key facts", () => {
	it('puts what waits on the captain first, with the way to review it', () => {
		draw(prGreen('share'));
		const waits = document.querySelector('[data-facts-waits="captain"]')!;
		expect(waits.textContent).toContain('Ready for your review');
		expect(waits.textContent).toContain('Pull request is ready for your review.');
		expect(waits.querySelector('a')?.textContent).toContain('Review');
		expect(glance()['Pull request']).toContain('#42');
		expect(glance()['Preview']).toBe('None reported');
	});

	it('opens a reported preview in place, with its own address a click away', () => {
		const opened: HTMLElement[] = [];
		const task = {
			...question('onboarding'),
			attention: null,
			preview: { url: 'http://127.0.0.1:5240/', reportedAt: new Date().toISOString() }
		} as TaskSummary;
		draw(task, (from) => opened.push(from));
		const row = document.querySelector('[data-facts-glance]')!;
		row.querySelector<HTMLButtonElement>('button')!.click();
		expect(opened).toHaveLength(1);
		const raw = document.querySelector<HTMLAnchorElement>('[data-facts-preview-link]')!;
		expect(raw.href).toBe('http://127.0.0.1:5240/');
		expect(raw.target).toBe('_blank');
	});

	it('folds the worker, actions and time behind a row while narrow', () => {
		draw(prGreen('share'));
		const fold = [...document.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')].find(
			(b) => b.textContent?.includes('Worker, actions and time')
		)!;
		expect(fold.getAttribute('aria-expanded')).toBe('false');
		expect(fold.nextElementSibling?.className).toContain('hidden');
		fold.click();
		flushSync();
		expect(fold.getAttribute('aria-expanded')).toBe('true');
		expect(fold.nextElementSibling?.textContent).toContain('Ask Firstmate');
	});
});
