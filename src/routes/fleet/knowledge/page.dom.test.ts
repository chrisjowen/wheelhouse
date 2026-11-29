import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it } from 'vitest';
import type { PortalResult, PortalTeam } from '$lib/portal';

const { default: Knowledge } = await import('./+page.svelte');

/** Fleet → Knowledge: teams with a dev portal, or a plain-language reason it could not load. */
let app: ReturnType<typeof mount> | null = null;
function open(teams: PortalResult<PortalTeam[]> | null) {
	app = mount(Knowledge, {
		target: document.body,
		props: { data: { teams } } as never
	});
	flushSync();
}
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
});

describe('Fleet → Knowledge', () => {
	it('lists the captain’s teams and links each dev portal', () => {
		open({
			ok: true,
			value: [
				{
					slug: 'payments',
					name: 'Payments squad',
					access: 'member',
					docket: 'ready',
					portal: 'https://fleetyard.io/portal/payments'
				},
				{
					slug: 'docs',
					name: 'Documentation',
					access: 'viewer',
					docket: 'empty',
					portal: null
				}
			]
		});
		expect(document.querySelector('h1')?.textContent).toContain('Your teams’ dev portals');
		const list = document.querySelector('[data-testid="portal-teams"]')!;
		expect(list.textContent).toContain('Payments squad');
		expect(list.querySelector('a')?.getAttribute('href')).toBe('/fleet/knowledge/payments');
		expect(list.textContent).toContain('Documentation');
		expect(list.textContent).toContain('no dev portal yet');
		expect(list.textContent).toContain('reading as a Viewer');
	});

	it('says when the captain has no team with a dev portal', () => {
		open({ ok: true, value: [] });
		expect(document.body.textContent).toContain(
			'You’re in a fleet, but on no team with a dev portal yet.'
		);
		expect(document.querySelector('[data-testid="portal-teams"]')).toBeNull();
	});

	it('shows a plain error when Fleetyard cannot return the teams', () => {
		open({ ok: false, status: 503, message: 'The gateway could not answer.' });
		const error = document.querySelector('[data-testid="portal-error"]');
		expect(error?.getAttribute('role')).toBe('alert');
		expect(error?.textContent).toContain('The gateway could not answer.');
	});
});
