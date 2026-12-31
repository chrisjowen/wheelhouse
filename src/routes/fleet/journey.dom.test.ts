import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';
import type { FleetMachine, FleetsList, FleetsView } from '$lib/fleets';

/** Fleet stage C: connect, then create or join, then the fleet's own pages, from Fleetyard's answers. */

// Fleet's pages beyond its first version, kept dormant (lib/fleet.ts FLEET_FIRST_VERSION).
vi.mock('$lib/fleet', async (actual) => ({
	...(await actual<typeof import('$lib/fleet')>()),
	FLEET_FIRST_VERSION: false
}));

vi.mock('$app/state', () => ({
	page: {
		data: { sessionToken: 'test-session', features: {} },
		url: new URL('http://127.0.0.1:4310/fleet')
	}
}));
const invalidated = vi.hoisted(() => ({ n: 0 }));
vi.mock('$app/navigation', () => ({
	invalidateAll: async () => {
		invalidated.n++;
	},
	goto: async () => {}
}));

const { default: Overview } = await import('./+page.svelte');
const { default: People } = await import('./people/+page.svelte');
const { default: Machines } = await import('./machines/+page.svelte');
const { default: Events } = await import('./events/+page.svelte');

const SHIP = '0b0b0b0b-0000-4000-8000-000000000002';

const joined: FleetView = {
	schema: 'wheelhouse-fleet.v1',
	state: 'joined',
	gateway: DEFAULT_GATEWAY,
	fleetyard: true,
	ship: { name: 'sam-mbp', fingerprint: 'ABCD-EFGH-IJKL-MNOP', pairedAt: '' },
	fleet: null,
	features: [],
	checkedAt: new Date().toISOString(),
	error: null,
	gateways: [
		{ id: 'default', name: 'Fleetyard', gateway: DEFAULT_GATEWAY, active: true, paired: true }
	],
	pairing: null,
	viaRelay: false
};

const larkspur = (thisShip = true) => ({
	id: 'o-1',
	slug: 'larkspur',
	name: 'Larkspur Market',
	kind: 'company' as const,
	role: 'member',
	thisShip,
	manage: 'https://fleetyard.io/fleets/larkspur'
});

const list = (o: Partial<FleetsList> = {}): FleetsList => ({
	ship: { id: SHIP, name: 'sam-mbp', kind: 'computer' },
	fleets: [],
	waiting: [],
	canCreate: { team: true, personal: true },
	console: 'https://fleetyard.io/fleets',
	...o
});

const view = (l: FleetsList): FleetsView => ({
	paired: true,
	list: l,
	error: null,
	current: l.fleets[0] ?? null
});

const machine = (o: Partial<FleetMachine>): FleetMachine => ({
	id: SHIP,
	ids: [SHIP],
	name: 'sam-mbp',
	kind: 'computer',
	platform: 'darwin-arm64',
	agentVersion: '0.53.0',
	firstmateLink: true,
	owner: { id: 'u-sam', name: 'Sam Rivera', login: 'sam-rivera' },
	yours: true,
	thisShip: true,
	status: { word: 'Online', tone: 'good', tasks: null },
	lastSeenAt: null,
	since: null,
	...o
});

const ref = {
	id: 'o-1',
	slug: 'larkspur',
	name: 'Larkspur Market',
	kind: 'company',
	role: 'member'
};
const people = {
	ok: true,
	value: {
		fleet: ref,
		people: [
			{
				id: 'u-dev',
				name: 'Dev Kapoor',
				login: 'dev-kapoor',
				role: 'owner',
				joinedAt: null,
				online: true,
				machines: 1,
				tasks: 2
			},
			{
				id: 'u-sam',
				name: 'Sam Rivera',
				login: 'sam-rivera',
				role: 'member',
				joinedAt: null,
				online: false,
				machines: 1,
				tasks: 0
			}
		],
		waiting: null,
		manage: 'https://fleetyard.io/fleets/larkspur/people'
	}
};
const machines = {
	ok: true,
	value: {
		fleet: ref,
		machines: [
			machine({}),
			machine({
				id: '0c0c0c0c-0000-4000-8000-000000000003',
				name: 'dev-mbp',
				yours: false,
				thisShip: false,
				owner: { id: 'u-dev', name: 'Dev Kapoor', login: 'dev-kapoor' },
				status: { word: 'Working', tone: 'work', tasks: 2 }
			})
		],
		yoursOutside: [],
		manage: 'https://fleetyard.io/fleets/larkspur/firstmates'
	}
};

let app: ReturnType<typeof mount> | null = null;
let posted: { path: string; body: unknown }[];
beforeEach(() => {
	posted = [];
	invalidated.n = 0;
	vi.stubGlobal(
		'fetch',
		vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			if (String(input) === '/api/fleet/fleets') {
				posted.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ fleet: ref, machine: machine({}) }));
			}
			return new Response(JSON.stringify({ view: joined }));
		})
	);
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	vi.unstubAllGlobals();
});

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const qa = (id: string) => [...document.querySelectorAll(`[data-testid="${id}"]`)];
function show<P extends Record<string, unknown>>(
	component: Component<P>,
	data: Record<string, unknown>
) {
	app = mount(component, { target: document.body, props: { data } as unknown as P });
	flushSync();
}

describe('Fleet → Overview, once this Mac is connected', () => {
	it('offers step 2 in no fleet: the invite waiting first, then a team fleet or a link, never Just me', () => {
		const l = list({
			waiting: [
				{
					id: 'i-1',
					fleet: { slug: 'larkspur', name: 'Larkspur Market' },
					role: 'member',
					inviter: 'Dev Kapoor',
					expiresAt: null
				}
			]
		});
		show(Overview, { membership: joined, relayGateway: null, remoteAccess: null, fleets: view(l) });
		const steps = [...q('fleet-rail')!.querySelectorAll('li')];
		expect(steps.map((li) => li.getAttribute('data-state'))).toEqual(['done', 'current', 'next']);
		expect(q('fleet-waiting')?.textContent).toContain('Dev Kapoor invited you');
		expect(q('fleet-waiting-join')?.getAttribute('href')).toBe('/fleet/join?inviteId=i-1');
		expect(q('fleet-choose-team')?.getAttribute('href')).toBe('/fleet/new');
		expect(q('fleet-choose-personal')).toBeNull();
		expect(document.body.textContent).not.toContain('Just me');
		expect(q('fleet-choose-join')?.getAttribute('href')).toBe('/fleet/join');
	});

	it('shows the fleet: its people and machines, with counts across them', () => {
		const l = list({ fleets: [larkspur()] });
		show(Overview, {
			membership: joined,
			relayGateway: null,
			remoteAccess: null,
			fleets: view(l),
			people,
			machines
		});
		expect(q('fleet-title')?.textContent).toContain('Larkspur Market');
		expect(q('fleet-manage')?.getAttribute('href')).toBe('https://fleetyard.io/fleets/larkspur');
		expect(
			[...q('fleet-counts')!.querySelectorAll('dd')].map((d) => d.textContent?.trim())
		).toEqual(['1/2', '2/2', '2']);
		expect(q('fleet-home-people')?.textContent).toContain('Dev Kapoor');
		expect(qa('fleet-machine').map((m) => m.getAttribute('data-this-ship'))).toEqual([
			'true',
			null
		]);
		expect(q('fleet-access-removed')).toBeNull();
	});

	it('says when this Mac was taken out of the fleet, and puts it back on the captain’s click', async () => {
		const l = list({ fleets: [larkspur(false)] });
		show(Overview, {
			membership: joined,
			relayGateway: null,
			remoteAccess: null,
			fleets: view(l),
			people,
			machines
		});
		expect(q('fleet-access-removed')?.textContent).toContain('This Mac is out of Larkspur Market');
		(q('fleet-put-back') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(invalidated.n).toBe(1));
		expect(posted).toEqual([{ path: `/v1/fleets/larkspur/machines/${SHIP}/connect`, body: {} }]);
	});
});

describe('Fleet → People and Firstmates & machines', () => {
	it('lists the people, who is on first, with roles and invites on Fleetyard', () => {
		show(People, { fleets: view(list({ fleets: [larkspur()] })), people });
		expect(qa('fleet-person').map((p) => p.textContent?.includes('On now'))).toEqual([true, false]);
		expect(q('fleet-people-manage')?.getAttribute('href')).toBe(
			'https://fleetyard.io/fleets/larkspur/people'
		);
		// Only owners and admins see who is waiting to join.
		expect(q('fleet-people-waiting')).toBeNull();
	});

	it('puts the captain’s own machines first, and the team’s as status only', () => {
		show(Machines, { fleets: view(list({ fleets: [larkspur()] })), machines });
		expect(q('fleet-machines-yours')?.textContent).toContain('This Mac');
		expect(q('fleet-machines-yours')?.textContent).toContain('In Larkspur Market');
		expect(
			q('fleet-machines-yours')?.querySelector('[data-testid="fleet-machine-remove"]')
		).not.toBeNull();
		const theirs = q('fleet-machines-theirs')!;
		expect(theirs.textContent).toContain('Working · 2 tasks');
		expect(theirs.textContent).toContain('Dev’s terminals stay Dev’s.');
		expect(theirs.querySelector('[data-testid="fleet-machine-remove"]')).toBeNull();
	});

	it('lists the captain’s cloud machines, each ephemeral or kept, and deletes one by its name', async () => {
		const room = {
			id: '0d0d0d0d-0000-4000-8000-000000000004',
			name: 'night-shift',
			size: 'small',
			region: 'us-east-1',
			crew: 'second-mate' as const,
			state: 'running',
			reachable: true,
			ephemeral: true,
			launchedFor: 'larkspur',
			createdAt: Date.now() - 3_600_000,
			runningSince: Date.now() - 3_600_000,
			stopReason: null
		};
		const cloud = {
			ok: true,
			value: {
				fleet: ref,
				policy: {
					on: true,
					who: 'everyone',
					capCents: 5000,
					spentCents: 1200,
					ephemeralDefault: true
				},
				canLaunch: true,
				why: null,
				machines: [room],
				manage: 'https://fleetyard.io/fleets/larkspur/permissions'
			}
		};
		show(Machines, { fleets: view(list({ fleets: [larkspur()] })), machines, cloud });
		expect(q('fleet-cloud-new')?.getAttribute('href')).toBe('/fleet/machines/new');
		expect(q('fleet-cloud-policy')?.textContent).toContain('Everyone in the fleet may launch');
		expect(q('fleet-cloud-spend')?.textContent).toContain('$12 of $50');
		expect(q('fleet-cloud-manage')?.getAttribute('href')).toBe(
			'https://fleetyard.io/fleets/larkspur/permissions'
		);
		const card = q('fleet-cloud-machine')!;
		expect(card.textContent).toContain('night-shift');
		expect(card.textContent).toContain('Running');
		const ephemeral = q('fleet-cloud-ephemeral') as HTMLInputElement;
		expect(ephemeral.checked).toBe(true);
		ephemeral.click();
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toEqual({
			path: `/v1/fleets/larkspur/cloud/${room.id}/ephemeral`,
			body: { on: false }
		});
	});

	it('says why the captain can’t launch one, with no New button', () => {
		const cloud = {
			ok: true,
			value: {
				fleet: ref,
				policy: { on: false, who: 'admins', capCents: null, spentCents: 0, ephemeralDefault: true },
				canLaunch: false,
				why: 'Cloud machines are off for Larkspur Market.',
				machines: [],
				manage: 'https://fleetyard.io/fleets/larkspur/permissions'
			}
		};
		show(Machines, { fleets: view(list({ fleets: [larkspur()] })), machines, cloud });
		expect(q('fleet-cloud-new')).toBeNull();
		expect(q('fleet-cloud-policy')?.textContent).toContain(
			'Cloud machines are off for Larkspur Market.'
		);
		expect(q('fleet-cloud-spend')).toBeNull();
	});

	it('shows the fleet’s events and sets where a source reaches the captain', async () => {
		const source = {
			id: '0e0e0e0e-0000-4000-8000-000000000005',
			name: 'CI',
			preset: 'custom',
			paused: false,
			route: 'firstmate' as const
		};
		const events = {
			ok: true,
			value: {
				fleet: ref,
				on: true,
				why: null,
				delivering: false,
				sources: [source],
				feed: [
					{
						id: '1',
						at: Date.now() - 120_000,
						source: { id: source.id, name: 'CI' },
						kind: 'custom.deploy.finished',
						outcome: 'accepted',
						route: 'firstmate' as const
					}
				],
				manage: 'https://fleetyard.io/fleets/larkspur/permissions'
			}
		};
		show(Events, { fleets: view(list({ fleets: [larkspur()] })), events });
		expect(q('fleet-events-not-delivering')).not.toBeNull();
		expect(q('fleet-event')?.textContent).toContain('Deploy finished');
		expect(q('fleet-event')?.textContent).toContain('for your Firstmate');
		expect(q('fleet-events-manage')?.getAttribute('href')).toBe(
			'https://fleetyard.io/fleets/larkspur/permissions#sources'
		);
		(q('fleet-event-source')!.querySelector('[data-route="brief"]') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(posted).toHaveLength(1));
		expect(posted[0]).toEqual({
			path: '/v1/fleets/larkspur/events/routes',
			body: { source: source.id, route: 'brief' }
		});
	});

	it('sends a fleet page with no fleet back to make or join one', () => {
		show(People, { fleets: view(list()), people: null });
		expect(q('fleet-no-fleet')?.querySelector('a')?.getAttribute('href')).toBe('/fleet/start');
	});
});
