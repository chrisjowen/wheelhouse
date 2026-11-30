import { afterEach, describe, expect, it } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';

const { default: Page } = await import('./+page.svelte');

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('Fleet → Events', () => {
	it('says Events is coming soon, with nothing to set up yet', () => {
		app = mount(Page, { target: document.body, props: { data: {} } as never });
		flushSync();

		expect(document.querySelector('h1')?.textContent).toBe('Events');
		expect(
			document.querySelector('[data-testid="fleet-events-coming-soon"]')?.textContent
		).toContain('Coming soon');
		expect(document.querySelector('nav[aria-label="Events pages"]')).toBeNull();
		expect(document.querySelector('button')).toBeNull();
	});
});
