import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';
import type { FleetsView } from '$lib/fleets';
import { mainSections } from '$lib/nav';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session', features: {} },
		url: new URL('http://127.0.0.1:4310/fleet')
	}
}));
vi.mock('$app/navigation', () => ({ invalidateAll: vi.fn(async () => {}) }));

const { default: Overview } = await import('./+page.svelte');
const { default: Chip } = await import('$lib/components/wh/fleet/FleetConnectionChip.svelte');

const notConnected: FleetView = {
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
		{ id: 'default', name: 'Fleetyard', gateway: DEFAULT_GATEWAY, active: true, paired: false }
	],
	pairing: null,
	viaRelay: false
};

const connected: FleetView = {
	...notConnected,
	state: 'joined',
	ship: { name: 'priya-mbp', fingerprint: 'ABCD-EFGH-IJKL-MNOP', pairedAt: '' },
	checkedAt: new Date().toISOString()
};

const fleets = (names: string[]): FleetsView => ({
	paired: true,
	error: null,
	current: null,
	list: {
		ship: { id: 's1', name: 'priya-mbp', kind: 'computer' },
		fleets: names.map((name, i) => ({
			id: `f${i}`,
			slug: `f${i}`,
			name,
			kind: 'company',
			role: 'member',
			thisShip: true,
			manage: null
		})),
		waiting: [],
		canCreate: { team: true, personal: true },
		console: null
	}
});

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const words = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ') ?? '';
const state = () => q('fleet-connection')?.getAttribute('data-state');

function show(membership: FleetView, list: FleetsView = fleets([])) {
	app = mount(Overview, {
		target: document.body,
		props: {
			data: { membership, relayGateway: null, remoteAccess: null, fleets: list }
		} as never
	});
	flushSync();
}

describe('Fleet overview, Fleet’s first version', () => {
	it('has the Overview and Remotes alone under Fleet in the menu, neither locked', () => {
		const fleet = mainSections('/fleet/remotes', [], 0, false, ['fleet/menu']).find(
			(s) => s.key === 'fleet'
		);
		expect(fleet?.href).toBe('/fleet');
		expect(fleet?.children).toEqual([
			{ href: '/fleet', label: 'Overview', on: false, locked: null, soon: false },
			{ href: '/fleet/remotes', label: 'Remotes', on: true, locked: null, soon: false }
		]);
	});

	it('not connected: one Connect, which starts the pairing and shows the code to match', async () => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'open',
			vi.fn(() => null)
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(
					JSON.stringify({
						view: {
							...notConnected,
							pairing: {
								gateway: DEFAULT_GATEWAY,
								verificationUri: `${DEFAULT_GATEWAY}/pair`,
								userCode: 'KQ7-4FD',
								fingerprint: 'ABCD-EFGH-IJKL-MNOP',
								expiresAt: new Date(Date.now() + 60_000).toISOString(),
								error: null
							}
						}
					})
				);
			})
		);
		show(notConnected, { paired: false, list: null, error: null, current: null });
		expect(state()).toBe('not-connected');
		expect(words('fleet-connection')).toContain('Not connected to the Gateway');
		expect(q('fleet-fleets')).toBeNull();
		(q('fleet-join') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(state()).toBe('waiting'));
		expect(q('fleet-code')?.textContent).toBe('KQ7-4FD');
		expect(calls).toEqual([{ action: 'join' }]);
	});

	it('connected, in no fleet: a green light and the way to Fleetyard', () => {
		show(connected);
		expect(state()).toBe('connected');
		expect(words('fleet-connection')).toContain('Connected to the Gateway');
		expect(words('fleet-fleets')).toContain('No fleets yet.');
		expect(q('fleet-fleets')?.querySelector('a')?.getAttribute('href')).toBe(
			`${DEFAULT_GATEWAY}/fleets`
		);
	});

	it('connected, in fleets: their names, managed on Fleetyard', () => {
		show(connected, fleets(['Core Wheelhouse', 'Night Watch']));
		expect(words('fleet-fleets')).toContain('In Core Wheelhouse and Night Watch.');
		expect(words('fleet-fleets')).toContain('Manage fleets on Fleetyard');
	});

	it('disconnects after a confirm', async () => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
				return new Response(JSON.stringify({ view: notConnected }));
			})
		);
		show(connected);
		(q('fleet-leave') as HTMLButtonElement).click();
		flushSync();
		(q('fleet-leave-confirm') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(state()).toBe('not-connected'));
		expect(calls).toEqual([{ action: 'leave' }]);
	});
});

describe('the header’s Fleet chip, Fleet’s first version', () => {
	const chip = (props: { connected: boolean; names: string[] | null }) => {
		app = mount(Chip, { target: document.body, props });
		flushSync();
		const a = q('team-chip');
		return {
			text: a?.textContent?.replace(/\s+/g, ' ').trim(),
			on: a?.getAttribute('data-connected')
		};
	};

	it('mirrors the overview', () => {
		expect(chip({ connected: false, names: null })).toEqual({
			text: 'Fleet · not connected',
			on: 'false'
		});
		unmount(app!);
		expect(chip({ connected: true, names: [] })).toEqual({ text: 'Fleet · none yet', on: 'true' });
		unmount(app!);
		expect(chip({ connected: true, names: ['Core Wheelhouse', 'Night Watch'] }).text).toBe(
			'Fleet · Core Wheelhouse, Night Watch'
		);
	});
});
