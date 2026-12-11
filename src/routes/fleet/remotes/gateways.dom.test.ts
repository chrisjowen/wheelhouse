import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session' },
		url: new URL('http://127.0.0.1:4310/fleet/remotes')
	}
}));

const { default: Page } = await import('./+page.svelte');

const notJoined: FleetView = {
	schema: 'wheelhouse-fleet.v1',
	state: 'not-joined',
	gateway: DEFAULT_GATEWAY,
	fleetyard: true,
	ship: null,
	fleet: null,
	features: [],
	checkedAt: null,
	error: null,
	gateways: [
		{ id: 'default', name: 'Fleetyard', gateway: DEFAULT_GATEWAY, active: true, paired: false },
		{ id: 'g-1', name: 'Lab', gateway: 'http://127.0.0.1:4472', active: false, paired: true }
	],
	pairing: null,
	viaRelay: false
};

const joined: FleetView = {
	...notJoined,
	state: 'joined',
	ship: { name: 'priya-mbp', fingerprint: 'ABCD-EFGH-IJKL-MNOP', pairedAt: '' },
	fleet: {
		name: 'Larkspur Market',
		slug: 'larkspur',
		kind: 'company',
		plan: 'team',
		role: 'member',
		person: 'Priya',
		teams: [{ slug: 'payments', name: 'Payments squad', role: 'member' }]
	},
	features: [
		{
			key: 'remotes',
			label: 'Reach this ship from anywhere',
			on: true,
			reason: null,
			note: null,
			why: null
		},
		{
			key: 'audit',
			label: 'Fleet audit log',
			on: false,
			reason: 'off_by_org',
			note: 'Switched off for Larkspur Market by Dev Kapoor.',
			why: 'Larkspur keeps its audit trail in its own SIEM.'
		},
		{
			key: 'cloud_second_mates',
			label: 'Cloud second mates',
			on: true,
			reason: null,
			note: null,
			why: null
		},
		{ key: 'sso', label: 'Single sign-on', on: false, reason: 'not_in_plan', note: '', why: null }
	],
	checkedAt: new Date().toISOString()
};

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

function mountPage(membership: FleetView) {
	app = mount(Page, {
		target: document.body,
		props: { data: { membership, view: null, gateway: null } } as never
	});
	flushSync();
}

describe('Fleet → Remote control: no gateways here', () => {
	it('names the page Remote control and manages no gateway, joined or not', () => {
		vi.stubGlobal('fetch', vi.fn());
		for (const membership of [notJoined, joined]) {
			mountPage(membership);
			expect(document.querySelector('.mono-label')?.textContent).toBe('Fleet›Remote control');
			expect(document.querySelector('h1')?.textContent?.trim()).toBe('Remote control');
			expect(document.querySelector('[data-testid="fleet-gateways"]')).toBeNull();
			expect(document.querySelector('[data-testid="gateway-add"]')).toBeNull();
			expect(document.querySelector('[data-testid="fleet-leave"]')).toBeNull();
			unmount(app!);
			app = null;
		}
	});
});
