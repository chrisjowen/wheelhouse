import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
	page: { data: { sessionToken: 't' } as Record<string, unknown> }
}));
vi.mock('$app/state', () => state);

const { default: ReviewMenu } = await import('./ReviewMenu.svelte');

let app: ReturnType<typeof mount> | null;
let shown: HTMLElement[];

const task = { id: 'fm-a', title: 'A task', url: 'http://127.0.0.1:5173/' };

/** A Review ▾ inside a preview box that clips what overflows it, as in the chat. */
function show(buttonTop = 100) {
	const box = document.createElement('div');
	box.style.overflow = 'hidden';
	document.body.append(box);
	app = mount(ReviewMenu, { target: box, props: { task, fleet: true } });
	flushSync();
	const button = document.querySelector<HTMLElement>('[data-review-more]')!;
	button.getBoundingClientRect = () =>
		({ top: buttonTop, bottom: buttonTop + 28, left: 820, right: 900 }) as DOMRect;
	return button;
}

const menu = () => document.querySelector<HTMLElement>('[data-review-menu-items]');
const items = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
const key = (k: string) =>
	document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));

beforeEach(() => {
	app = null;
	shown = [];
	document.body.innerHTML = '';
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify({ reviews: [] }), { status: 200 }))
	);
	// happy-dom has no popover API: record what the menu asks of it.
	HTMLElement.prototype.showPopover = function (this: HTMLElement) {
		shown.push(this);
	};
	// Nor layout: the menu measures 320 × 200.
	Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
		get: () => 320,
		configurable: true
	});
	Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
		get: () => 200,
		configurable: true
	});
	Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true });
	Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
});

afterEach(() => {
	if (app) unmount(app);
	vi.unstubAllGlobals();
	for (const p of ['showPopover', 'offsetWidth', 'offsetHeight'] as const)
		delete (HTMLElement.prototype as Partial<HTMLElement>)[p];
});

describe('Review ▾ on a live preview', () => {
	it('opens its menu in the top layer, clear of the preview box that clips it', () => {
		show().click();
		flushSync();
		const el = menu()!;
		expect(el.getAttribute('popover')).toBe('manual');
		expect(shown).toEqual([el]);
		expect(el.classList).toContain('fixed');
		expect(el.dataset.side).toBe('below');
		expect(el.style.top).toBe('134px');
	});

	it('opens upwards when the button sits at the bottom of the screen', () => {
		show(760).click();
		flushSync();
		expect(menu()!.dataset.side).toBe('above');
	});

	it('moves between its items with the arrow keys, and Escape gives the focus back', () => {
		const button = show();
		button.click();
		flushSync();
		const [fleet, copy] = items();
		expect(document.activeElement).toBe(fleet);
		key('ArrowDown');
		expect(document.activeElement).toBe(copy);
		key('ArrowDown');
		expect(document.activeElement).toBe(fleet);
		key('End');
		expect(document.activeElement).toBe(copy);
		key('Escape');
		flushSync();
		expect(menu()).toBeNull();
		expect(document.activeElement).toBe(button);
	});

	it('closes when the captain clicks elsewhere', () => {
		show().click();
		flushSync();
		document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
		flushSync();
		expect(menu()).toBeNull();
	});
});
