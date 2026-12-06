import { createRawSnippet, flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ url: new URL('http://127.0.0.1:4310/fleet/events') }));
vi.mock('$app/state', () => ({ page: state }));

const { default: Layout } = await import('./+layout.svelte');

const children = createRawSnippet(() => ({ render: () => '<p data-testid="child">The page</p>' }));
let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

const show = (path: string, joined: boolean) => {
	state.url = new URL(`http://127.0.0.1:4310${path}`);
	app = mount(Layout, {
		target: document.body,
		props: {
			data: { membership: { state: joined ? 'joined' : 'not-joined' } },
			children
		} as never
	});
	flushSync();
};
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);

describe('the Fleet area', () => {
	it('has no row of tabs: each page is its own, under Fleet in the menu', () => {
		show('/fleet', true);
		expect(document.querySelector('nav[aria-label="Fleet"]')).toBeNull();
		expect(q('child')).not.toBeNull();
	});

	it('points a page that reaches through the gateway back to the Overview until this ship has joined', () => {
		for (const path of ['/fleet/people', '/fleet/machines', '/fleet/events']) {
			show(path, false);
			expect(q('child'), path).toBeNull();
			expect(q('fleet-locked')!.querySelector('a')!.getAttribute('href')).toBe('/fleet');
			unmount(app!);
			app = null;
		}
		show('/fleet', false);
		expect(q('child')).not.toBeNull();
		unmount(app!);
		app = null;
		show('/fleet/events', true);
		expect(q('child')).not.toBeNull();
		expect(q('fleet-locked')).toBeNull();
	});
});
