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

describe('Fleet → Membership', () => {
	const acting = (answer: (body: Record<string, unknown>) => FleetView) => {
		const calls: Record<string, unknown>[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
				calls.push(body);
				return new Response(JSON.stringify({ view: answer(body) }));
			})
		);
		return calls;
	};

	it('is Membership in the menu’s Fleet group, beside Members, Remote control and Activity (soon)', () => {
		const fleet = mainSections('/fleet/remotes', [], 0, false, ['fleet/menu']).filter(
			(s) => s.group === 'fleet'
		);
		expect(fleet.map((s) => [s.label, s.href, s.on, !!s.soon])).toEqual([
			['Membership', '/fleet', false, false],
			['Members', '/fleet/members', false, false],
			['Remote control', '/fleet/remotes', true, false],
			['Activity', '/fleet/activity', false, true]
		]);
	});

	it('with no gateway set: choose Fleetyard, or add your own, with a way to set one up', async () => {
		const calls = acting(() => notConnected);
		show(
			{ ...notConnected, gatewaySet: false },
			{ paired: false, list: null, error: null, current: null }
		);
		expect(state()).toBe('no-gateway');
		expect(words('fleet-connection')).toContain('No gateway set');
		expect(q('gateway-self-host')?.getAttribute('href')).toBe(
			'https://github.com/chrisjowen/wheelhouse'
		);
		(q('gateway-use') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(calls).toEqual([{ action: 'choose', id: 'default' }]));
		await vi.waitFor(() => expect(state()).toBe('not-connected'));
	});

	it('not connected: Connect opens the gateway’s key page, and the pasted key connects this Mac', async () => {
		const open = vi.fn(() => null);
		vi.stubGlobal('open', open);
		const calls = acting(() => connected);
		show(notConnected, { paired: false, list: null, error: null, current: null });
		expect(state()).toBe('not-connected');
		expect(words('fleet-connection')).toContain('Not connected to the Gateway');
		// Gateways are managed here.
		expect(q('fleet-gateways')).not.toBeNull();
		(q('fleet-join') as HTMLButtonElement).click();
		flushSync();
		expect(open).toHaveBeenCalledWith(
			`${DEFAULT_GATEWAY}/pair`,
			expect.any(String),
			expect.any(String)
		);
		expect(state()).toBe('waiting');
		expect(calls).toEqual([]);
		const input = q('fleet-pairing-key') as HTMLInputElement;
		input.value = '  whpk_7Hq2LmNpXr4sTv9wAb3Cd5Ef7Gh9Jk1M  ';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		(q('fleet-redeem') as HTMLButtonElement).click();
		await vi.waitFor(() =>
			expect(calls).toEqual([
				{ action: 'redeem', key: '  whpk_7Hq2LmNpXr4sTv9wAb3Cd5Ef7Gh9Jk1M  ' }
			])
		);
		await vi.waitFor(() => expect(state()).toBe('connected'));
	});

	it('connected, in no fleet: a green light, No fleets yet, and Create or Join on the gateway', () => {
		const own = fleets(['Just me']);
		own.list!.fleets[0].kind = 'personal';
		show(connected, own);
		expect(state()).toBe('connected');
		expect(words('fleet-connection')).toContain('Connected to the Gateway');
		// A fleet of one's own is never listed.
		expect(words('fleet-fleets')).toContain('No fleets yet');
		expect(words('fleet-fleets')).not.toContain('Just me');
		expect(q('fleet-create')?.getAttribute('href')).toBe(`${DEFAULT_GATEWAY}/fleets/new`);
		expect(q('fleet-join-fleet')?.getAttribute('href')).toBe(`${DEFAULT_GATEWAY}/join`);
	});

	it('connected, in fleets: each listed with the captain’s role, managed on the gateway', () => {
		show(connected, fleets(['Core Wheelhouse', 'Night Watch']));
		expect(
			[...document.querySelectorAll('[data-fleet]')].map((r) => r.querySelector('b')?.textContent)
		).toEqual(['Core Wheelhouse', 'Night Watch']);
		expect(words('fleet-fleets')).toContain('Member');
		expect(words('fleet-glance')).toContain('2 Fleets');
		// Each opens its Members.
		for (const a of document.querySelectorAll('[data-testid="fleet-members-link"]'))
			expect(a.getAttribute('href')).toMatch(/^\/fleet\/members\?fleet=/);
		expect(document.querySelectorAll('[data-testid="fleet-members-link"]')).toHaveLength(2);
	});

	it('switches gateway only after saying what happens', async () => {
		const two: FleetView = {
			...connected,
			gateways: [
				...connected.gateways,
				{ id: 'g-1', name: 'Lab', gateway: 'http://127.0.0.1:4472', active: false, paired: false }
			]
		};
		const calls = acting(() => two);
		show(two, fleets([]));
		const lab = document.querySelector('[data-gateway="g-1"]')!;
		(lab.querySelector('[data-testid="gateway-switch"]') as HTMLButtonElement).click();
		flushSync();
		expect(calls).toEqual([]);
		expect(lab.querySelector('[role="group"]')!.textContent).toContain('pairing is kept');
		(lab.querySelector('[data-testid="gateway-confirm"]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(calls).toEqual([{ action: 'switch', id: 'g-1' }]));
	});

	it('disconnects after a confirm', async () => {
		const calls = acting(() => notConnected);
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
