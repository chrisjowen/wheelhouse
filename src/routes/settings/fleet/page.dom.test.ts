import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session' },
		url: new URL('http://127.0.0.1:4310/settings/fleet')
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

function mountPage(view: FleetView) {
	app = mount(Page, { target: document.body, props: { data: { view } } as never });
	flushSync();
}

describe('Settings → Fleet', () => {
	it('points a ship not in a fleet to Fleet to join, keeping the gateways here', () => {
		vi.stubGlobal('fetch', vi.fn());
		mountPage(notJoined);
		expect(document.querySelector('h1')?.textContent).toBe('Fleet');
		expect(document.querySelector('a[aria-current="page"]')?.textContent).toBe('Fleet');
		expect(document.querySelector('[data-testid="fleet-moved"]')?.textContent).toContain(
			'how to join'
		);
		expect(document.querySelector('[data-testid="fleet-gateways"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="fleet-join"]')).toBeNull();
		expect(document.querySelector('[data-testid="fleet-leave"]')).toBeNull();
	});

	it('points a ship in a fleet to Fleet, and keeps only the gateways and leaving', () => {
		vi.stubGlobal('fetch', vi.fn());
		mountPage(joined);
		expect(document.querySelector('[data-testid="fleet-moved"]')?.textContent).toContain(
			'which fleet you’re in'
		);
		expect(document.querySelector('a[href="/fleet"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="fleet-gateways"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="fleet-leave"]')).not.toBeNull();
		expect(document.querySelector('[data-testid="fleet-features"]')).toBeNull();
		expect(document.querySelector('[data-testid="fleet-join"]')).toBeNull();
	});

	it('lists the saved gateways and switches only after a confirmation that says what happens', async () => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(JSON.stringify({ view: notJoined, note: null }));
			})
		);
		mountPage({ ...joined, gateways: notJoined.gateways.map((g) => ({ ...g, paired: true })) });
		const rows = [...document.querySelectorAll('[data-gateway]')];
		expect(rows.map((r) => r.textContent)).toEqual([
			expect.stringContaining('In use'),
			expect.stringContaining('Paired')
		]);
		// The one in use can't be switched to or removed.
		expect(rows[0].querySelector('[data-testid="gateway-switch"]')).toBeNull();
		expect(rows[0].querySelector('[data-testid="gateway-remove"]')).toBeNull();
		rows[1].querySelector<HTMLButtonElement>('[data-testid="gateway-switch"]')!.click();
		flushSync();
		expect(calls).toEqual([]);
		const ask = rows[1].querySelector('[role="group"]')!.textContent!;
		expect(ask).toContain('stops using Fleetyard');
		expect(ask).toContain('pairing is kept');
		expect(ask).toContain('rejoins its fleet through Lab at once');
		rows[1].querySelector<HTMLButtonElement>('[data-testid="gateway-confirm"]')!.click();
		await vi.waitFor(() => expect(calls).toEqual([{ action: 'switch', id: 'g-1' }]));
	});

	it('adds a gateway with a name and address', async () => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(JSON.stringify({ view: notJoined, note: null }));
			})
		);
		mountPage(notJoined);
		document.querySelector<HTMLButtonElement>('[data-testid="gateway-add"]')!.click();
		flushSync();
		const set = (label: string, value: string) => {
			const input = document.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
			input.value = value;
			input.dispatchEvent(new Event('input', { bubbles: true }));
		};
		set('Gateway name', 'Ours');
		set('Gateway URL', 'https://gw.example.org');
		flushSync();
		document.querySelector<HTMLButtonElement>('[data-testid="gateway-save"]')!.click();
		await vi.waitFor(() =>
			expect(calls).toEqual([{ action: 'add', name: 'Ours', gateway: 'https://gw.example.org' }])
		);
	});
	it('leaves only after a confirmation', async () => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(JSON.stringify({ view: notJoined, note: null }));
			})
		);
		mountPage(joined);
		document.querySelector<HTMLButtonElement>('[data-testid="fleet-leave"]')?.click();
		flushSync();
		expect(calls).toEqual([]);
		document.querySelector<HTMLButtonElement>('[data-testid="fleet-leave-confirm"]')?.click();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-testid="fleet-leave"]')).toBeNull()
		);
		expect(calls).toEqual([{ action: 'leave' }]);
	});
});
