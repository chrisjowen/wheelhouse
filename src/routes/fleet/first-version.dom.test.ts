import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY, type CloudView } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';
import type { FleetsView } from '$lib/fleets';
import { mainSections } from '$lib/nav';

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session', features: {} },
		url: new URL('http://127.0.0.1:4310/fleet')
	}
}));
vi.mock('$app/navigation', () => ({
	invalidateAll: vi.fn(async () => {}),
	invalidate: vi.fn(async () => {}),
	afterNavigate: () => {},
	replaceState: () => {}
}));

const { default: Overview } = await import('./+page.svelte');
const { default: Chip } = await import('$lib/components/wh/knowledge/FleetChip.svelte');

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

describe('Fleet, one page: connecting and the fleets', () => {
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

	it('is Fleet in the menu’s Fleet group, beside Alerts and Activity (soon)', () => {
		const fleet = mainSections('/fleet', [], 0, false, ['fleet/menu']).filter(
			(s) => s.group === 'fleet'
		);
		expect(fleet.map((s) => [s.label, s.href, s.on, !!s.soon])).toEqual([
			['Fleet', '/fleet', true, false],
			['Alerts', '/fleet/alerts', false, false],
			['Activity', '/fleet/activity', false, true]
		]);
	});

	it('through the gateway, says it is already remote, without the controls', () => {
		app = mount(Overview, {
			target: document.body,
			props: {
				data: { membership: null, relayGateway: 'https://cloud.example.com', fleets: null }
			} as never
		});
		flushSync();
		const note = document.querySelector('[data-already-remote]')!;
		expect(note.textContent).toContain('You are already connected remotely');
		expect(note.querySelector('a')!.getAttribute('href')).toBe('https://cloud.example.com');
		expect(document.querySelectorAll('button')).toHaveLength(0);
	});

	it('with no gateway set: choose Fleetyard, or add your own, with a way to set one up', async () => {
		const calls = acting(() => notConnected);
		show(
			{ ...notConnected, gatewaySet: false },
			{ paired: false, list: null, error: null, current: null }
		);
		expect(state()).toBe('no-gateway');
		expect(words('fleet-connection')).toContain('No gateway set');
		expect(words('band-connection')).toContain('No gateway');
		// Nothing to switch to before connecting: the chips only say how things stand.
		expect(q('band-connection')?.tagName).toBe('SPAN');
		expect(q('band-share')).toBeNull();
		// The chart and the Remote control card show what connecting reaches, as a ghost.
		expect(q('fleet-chart')?.getAttribute('data-stage')).toBe('no-gateway');
		expect(words('remotes-ghost')).toContain('available once this Mac is connected');
		expect(q('remotes-map')?.getAttribute('data-off')).toBe('true');
		expect(q('fleet-rail')).toBeNull();
		expect(words('fleet-crew-placeholder')).toContain('Your crew shows here');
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
		expect(words('band-connection')).toContain('Waiting for key');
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

	it('a key from a fleet invite’s welcome page: connected, in that fleet, with the way to it', async () => {
		vi.stubGlobal(
			'open',
			vi.fn(() => null)
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(
				async () =>
					new Response(
						JSON.stringify({
							view: connected,
							note: null,
							joined: [{ slug: 'larkspur', name: 'Larkspur Market' }]
						})
					)
			)
		);
		show(notConnected, { paired: false, list: null, error: null, current: null });
		(q('fleet-join') as HTMLButtonElement).click();
		flushSync();
		expect(words('fleet-step')).toContain('A key from a fleet invite’s welcome page joins you');
		const input = q('fleet-pairing-key') as HTMLInputElement;
		input.value = 'whpk_7Hq2LmNpXr4sTv9wAb3Cd5Ef7Gh9Jk1M';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		(q('fleet-redeem') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(state()).toBe('connected'));
		expect(words('fleet-step')).toContain('You’re in Larkspur Market.');
		expect(words('fleet-step')).toContain('Your first mate is connected.');
		const open = q('fleet-joined-open') as HTMLAnchorElement;
		expect(open.getAttribute('href')).toBe('/fleet?fleet=larkspur');
		open.addEventListener('click', (e) => e.preventDefault());
		open.click();
		flushSync();
		expect(q('fleet-step')).toBeNull();
	});

	it('a key that joined no fleet: connected, as before, with no done step', async () => {
		vi.stubGlobal(
			'open',
			vi.fn(() => null)
		);
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response(JSON.stringify({ view: connected, note: null })))
		);
		show(notConnected, { paired: false, list: null, error: null, current: null });
		(q('fleet-join') as HTMLButtonElement).click();
		flushSync();
		const input = q('fleet-pairing-key') as HTMLInputElement;
		input.value = 'whpk_7Hq2LmNpXr4sTv9wAb3Cd5Ef7Gh9Jk1M';
		input.dispatchEvent(new Event('input', { bubbles: true }));
		flushSync();
		(q('fleet-redeem') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(state()).toBe('connected'));
		expect(q('fleet-step')).toBeNull();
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
		// None selected: the header's switcher picks one, never a link here.
		expect(words('band-fleets')).toContain('No fleet selected');
		expect(words('band-connection')).toContain('Fleetyard');
		expect(document.querySelectorAll('[data-testid="fleet-members-link"]')).toHaveLength(0);
		expect(words('fleet-none-selected')).toContain('No fleet selected');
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

describe('Fleet, one page: remote control', () => {
	const cloud: CloudView = {
		schema: 'wheelhouse-cloud.v1',
		enabled: true,
		started: true,
		gateway: DEFAULT_GATEWAY,
		device: {
			id: 'd-1',
			name: 'priya-mbp',
			user: 'Priya Nair',
			fingerprint: 'ABCD-EFGH-IJKL-MNOP',
			pairedAt: new Date().toISOString(),
			passkeys: null,
			pinnedAt: null,
			pending: null
		},
		keyStore: null,
		state: 'online',
		reason: null,
		since: new Date().toISOString(),
		lastSeen: new Date().toISOString(),
		sessions: [],
		viaRelay: false
	};
	const remotes = (on: boolean): FleetView => ({
		...connected,
		fleet: {
			name: 'Larkspur Market',
			slug: 'larkspur',
			kind: 'company',
			plan: 'Team',
			role: 'member',
			person: 'Priya Nair',
			teams: []
		},
		features: [
			{
				key: 'remotes',
				label: 'Reach this ship from anywhere',
				on,
				reason: on ? null : 'off_by_org',
				note: on ? null : 'Switched off for Larkspur Market by Tom Okafor.',
				why: on ? null : 'Only from the office network until the audit.'
			}
		]
	});
	const mountWith = (membership: FleetView, remote: CloudView) => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => new Response('{}', { status: 404 }))
		);
		app = mount(Overview, {
			target: document.body,
			props: {
				data: { membership, relayGateway: null, remoteAccess: remote, fleets: fleets([]) }
			} as never
		});
		flushSync();
	};

	it('is its own card while the fleet allows it, with the way a browser reaches this Mac', () => {
		mountWith(remotes(true), cloud);
		// Remote control is a card of its own now, not a tab in the rail.
		expect(q('fleet-tab-remote')).toBeNull();
		expect(q('fleet-switched-off')).toBeNull();
		expect(q('fleet-remote')?.querySelector('[data-testid="remotes-status"]')).not.toBeNull();
		expect(words('remote-state')).toContain('Remote control is on');
		expect(q('remotes-map')?.hasAttribute('data-off')).toBe(false);
	});

	it('says who switched it off and why, with the reason code and a way to ask', () => {
		const stopped = { ...cloud, enabled: false, started: false, state: 'off' as const };
		mountWith(remotes(false), stopped);
		const card = q('fleet-switched-off');
		expect(card?.getAttribute('data-reason')).toBe('off_by_org');
		expect(card?.textContent).toContain('Switched off for Larkspur Market by Tom Okafor.');
		expect(card?.textContent).toContain('“Only from the office network until the audit.”');
		expect(q('remotes-status')).toBeNull();
	});

	it('keeps Pause while it still runs, though the fleet switched it off', () => {
		mountWith(remotes(false), cloud);
		expect(q('fleet-switched-off')).not.toBeNull();
		expect(q('remotes-status')).not.toBeNull();
	});
});

describe('the header’s fleet switcher: the one place a fleet is selected', () => {
	const chip = (props: { fleets: FleetsView | null; connected: boolean }) => {
		app = mount(Chip, { target: document.body, props });
		flushSync();
		const a = q('team-chip');
		return {
			text: a?.textContent?.replace(/\s+/g, ' ').trim(),
			on: a?.getAttribute('data-connected')
		};
	};
	const two = (current: number | null): FleetsView => {
		const v = fleets(['Core Wheelhouse', 'Larkspur Market']);
		return { ...v, current: current === null ? null : v.list!.fleets[current] };
	};
	const cookie = () => /(?:^|; )wh-fleet=([^;]*)/.exec(document.cookie)?.[1] ?? null;
	const openMenu = async () => {
		(q('team-chip') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(q('fleet-switcher')).not.toBeNull());
	};

	afterEach(() => {
		document.cookie = 'wh-fleet=; max-age=0; path=/';
	});

	it('says whether this Mac is connected before the fleets are read', () => {
		expect(chip({ fleets: null, connected: false })).toEqual({
			text: 'Fleet · not connected',
			on: 'false'
		});
		unmount(app!);
		expect(chip({ fleets: null, connected: true })).toEqual({
			text: 'Fleet · connected',
			on: 'true'
		});
		unmount(app!);
		expect(chip({ fleets: fleets([]), connected: true }).text).toBe('– Fleet · none yet');
	});

	it('names the one fleet selected, or none', () => {
		expect(chip({ fleets: two(1), connected: true }).text).toBe('LM Fleet · Larkspur Market');
		unmount(app!);
		expect(chip({ fleets: two(null), connected: true }).text).toBe('– Fleet · none');
	});

	it('lists the captain’s fleets and No fleet, never Just me, with Create or join', async () => {
		chip({ fleets: two(0), connected: true });
		await openMenu();
		const options = [...document.querySelectorAll<HTMLButtonElement>('[data-fleet-option]')];
		expect(options.map((o) => o.getAttribute('data-fleet-option'))).toEqual(['f0', 'f1', '']);
		expect(options.map((o) => o.getAttribute('aria-current'))).toEqual(['true', null, null]);
		expect(words('fleet-switcher')).toContain('No fleet');
		expect(words('fleet-switcher')).not.toContain('Just me');
		expect(q('fleet-chip-create')?.getAttribute('href')).toBe('/fleet?tab=gateway');
	});

	it('selects a fleet once, for every page, and none just as well', async () => {
		const { invalidateAll } = await import('$app/navigation');
		chip({ fleets: two(0), connected: true });
		await openMenu();
		document.querySelector<HTMLButtonElement>('[data-fleet-option="f1"]')!.click();
		await vi.waitFor(() => expect(cookie()).toBe('f1'));
		expect(invalidateAll).toHaveBeenCalled();
		unmount(app!);
		document.body.innerHTML = '';
		chip({ fleets: two(1), connected: true });
		await openMenu();
		document.querySelector<HTMLButtonElement>('[data-fleet-option=""]')!.click();
		await vi.waitFor(() => expect(cookie()).toBe('-'));
	});
});
