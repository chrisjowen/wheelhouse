import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { FleetsView } from '$lib/fleets';

vi.mock('$app/state', () => ({ page: { data: { sessionToken: 't' }, url: new URL('http://x/') } }));

const { default: Page } = await import('./+page.svelte');

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

const fleets: FleetsView = {
	paired: true,
	error: null,
	list: {
		ship: { id: 's', name: 'mac', kind: 'computer' },
		fleets: [],
		waiting: [],
		canCreate: { team: true, personal: true },
		console: null
	},
	current: null
};

describe('Fleet → Events', () => {
	it('sends the captain to make or join a fleet first', () => {
		app = mount(Page, {
			target: document.body,
			props: { data: { fleets, events: null } } as never
		});
		flushSync();
		expect(document.querySelector('[data-testid="fleet-no-fleet"]')).not.toBeNull();
	});

	it('says why a fleet has no events', () => {
		const fleet = {
			id: 'o',
			slug: 'acme',
			name: 'Acme',
			kind: 'company' as const,
			role: 'member',
			thisShip: true,
			manage: null
		};
		const list = { ...fleets.list!, fleets: [fleet] };
		const events = {
			ok: true,
			value: {
				fleet,
				on: false,
				why: 'Events are off for Acme.',
				delivering: false,
				sources: [],
				feed: [],
				manage: null
			}
		};
		app = mount(Page, {
			target: document.body,
			props: { data: { fleets: { ...fleets, list, current: fleet }, events } } as never
		});
		flushSync();
		expect(document.querySelector('[data-testid="fleet-events-off"]')?.textContent).toContain(
			'Events are off for Acme.'
		);
	});
});
