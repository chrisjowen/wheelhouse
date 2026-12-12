import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY, type CloudView } from '$lib/cloud';
import { live } from '$lib/client/live.svelte';
import { mateNames } from '$lib/client/matenames.svelte';
import type { FleetView } from '$lib/fleet';
import { mateCard, mateTask, panelMate } from '../../../tests/helpers/fleet-panels';
import { fleetOf } from '../../../tests/helpers/task-summary';

// The page as each test sets it: Fleet panels on or off, the Decisions seed, the route's params.
// Fleet's pages beyond its first version, kept dormant (lib/fleet.ts FLEET_FIRST_VERSION).
vi.mock('$lib/fleet', async (actual) => ({
	...(await actual<typeof import('$lib/fleet')>()),
	FLEET_FIRST_VERSION: false
}));

const page = vi.hoisted(() => ({
	data: {} as Record<string, unknown>,
	params: {} as Record<string, string>
}));
vi.mock('$app/state', () => ({
	page: {
		get data() {
			return page.data;
		},
		get params() {
			return page.params;
		},
		url: new URL('http://127.0.0.1:4310/fleet')
	}
}));

const { default: Overview } = await import('./+page.svelte');
const { default: RemoteAccess } = await import('$lib/components/wh/remotes/RemoteAccess.svelte');
const { default: SecondMates } = await import('../second-mates/+page.svelte');
const { default: Mate } = await import('../second-mates/[id]/+page.svelte');

const joined: FleetView = {
	schema: 'wheelhouse-fleet.v1',
	state: 'joined',
	gateway: DEFAULT_GATEWAY,
	fleetyard: true,
	ship: { name: 'chris-mbp', fingerprint: 'ABCD-EFGH-IJKL-MNOP', pairedAt: '' },
	fleet: {
		name: 'Chris Owen',
		slug: 'chris',
		kind: 'personal',
		plan: 'Free',
		role: 'owner',
		person: 'Chris Owen',
		teams: []
	},
	features: [
		{
			key: 'remotes',
			label: 'Reach this ship from anywhere',
			on: true,
			reason: null,
			note: null,
			why: null
		}
	],
	checkedAt: new Date().toISOString(),
	error: null,
	gateways: [
		{ id: 'default', name: 'Fleetyard', gateway: DEFAULT_GATEWAY, active: true, paired: true }
	],
	pairing: null,
	viaRelay: false
};

const notJoined: FleetView = {
	...joined,
	state: 'not-joined',
	ship: null,
	fleet: null,
	features: [],
	gateways: [{ ...joined.gateways[0], paired: false }]
};

const cloud = (o: Partial<CloudView> = {}): CloudView => ({
	schema: 'wheelhouse-cloud.v1',
	enabled: true,
	started: true,
	gateway: DEFAULT_GATEWAY,
	device: {
		id: 'dev-1',
		name: 'chris-mbp',
		user: 'Chris Owen',
		fingerprint: 'ABCD',
		pairedAt: '2026-11-02T10:00:00.000Z',
		passkeys: [{ name: 'MacBook Touch ID', fingerprint: 'PK1' }] as never,
		pinnedAt: null,
		pending: null
	},
	keyStore: null,
	state: 'online',
	reason: null,
	since: new Date(Date.now() - 3_600_000).toISOString(),
	lastSeen: null,
	sessions: [1, 2, 3, 4, 5].map((n) => ({
		id: `s${n}`,
		user: 'Chris Owen',
		firstAt: new Date(Date.now() - n * 7_200_000).toISOString(),
		lastAt: new Date(Date.now() - n * 3_600_000).toISOString(),
		requests: n * 100
	})),
	viaRelay: false,
	...o
});

const docket = panelMate('docket', {
	tone: 'captain',
	stateLabel: 'Needs your decision',
	captainDecisions: 1,
	decisions: 1,
	inFlight: [
		mateTask('106', { title: 'Assistant connections after move' }),
		mateTask('104', {
			title: 'Account model',
			status: 'needs-decision',
			statusLabel: 'Needs your decision'
		})
	],
	queued: [mateTask('107', { title: 'Billing page', status: 'queued', statusLabel: 'Queued' })],
	landed: [
		mateTask('102', {
			title: 'Privacy policy and terms pages',
			status: 'landed',
			statusLabel: 'Landed',
			completedOn: new Date(Date.now() - 4 * 3_600_000).toISOString()
		})
	],
	lastReport: { text: 'Opened PR #106', ageSeconds: 47 * 60 }
});
const hosting = panelMate('hosting', { where: 'remote', host: 'hetzner-01', stateLabel: 'Quiet' });
const decision = mateCard('docket', 'account-model', {
	title: 'Approve the account model',
	secondMate: { id: 'docket', taskId: '104', taskTitle: 'Account model' }
});

function setPage(panels: boolean, params: Record<string, string> = {}) {
	page.data = {
		sessionToken: 'test-session',
		features: { fleetPanels: panels },
		inbox: { available: true, reason: null, canAnswer: true, cards: [decision] }
	};
	page.params = params;
}

let app: ReturnType<typeof mount> | null = null;
beforeEach(() => {
	live.fleet = { ...fleetOf([]), secondMates: [docket, hosting] };
	mateNames.names = { docket: 'Captin Birdseye', hosting: 'captain hook' };
	vi.stubGlobal(
		'fetch',
		vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
	);
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	live.fleet = null;
	mateNames.names = {};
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

describe('Fleet panels (experimental)', () => {
	it('leaves Fleet → Overview as it was while the flag is off', () => {
		setPage(false);
		show(Overview, { membership: joined, relayGateway: null, remoteAccess: cloud() });
		expect(q('panel-map')).toBeNull();
		expect(q('panel-needs-you')).toBeNull();
		expect(q('fleet-counts')).toBeNull();
		expect(q('fleet-card-remotes')?.textContent).toContain('Remote access');
		expect(q('fleet-features')).not.toBeNull();
	});

	it('shows the overview as a map, one Needs you, counts and short lists, details folded away', () => {
		setPage(true);
		show(Overview, { membership: joined, relayGateway: null, remoteAccess: cloud() });
		expect(q('fleet-title')?.textContent?.trim()).toBe('Your fleet');
		const map = q('panel-map')!;
		expect(
			[...map.querySelectorAll('[data-node]')].map((n) => n.getAttribute('data-node'))
		).toEqual(['This ship', 'Fleetyard']);
		expect(
			[...map.querySelectorAll('[data-branch]')].map((n) => [
				n.getAttribute('data-branch'),
				n.getAttribute('data-tone')
			])
		).toEqual([
			['docket · Captin Birdseye', 'need'],
			['hosting · captain hook', 'ok']
		]);
		expect(qa('panel-needs-you')).toHaveLength(1);
		expect(q('panel-needs-you')?.textContent).toContain('Approve the account model');
		expect(q('panel-needs-you')?.textContent).toContain('docket · Captin Birdseye');
		expect(q('panel-needs-you-open')?.getAttribute('href')).toBe(
			'/?decision=docket%3Aaccount-model'
		);
		expect(
			[...q('fleet-counts')!.querySelectorAll('dd')].map((d) => d.textContent?.trim())
		).toEqual(['2', '1', '1']);
		expect(q('fleet-counts')!.querySelector('[data-need]')).not.toBeNull();
		// Second mates by id first, alias after, each to its own page.
		const rows = [...q('fleet-card-mates')!.querySelectorAll('a')];
		expect(rows.map((a) => a.getAttribute('href'))).toEqual([
			'/second-mates/docket',
			'/second-mates/hosting'
		]);
		expect(rows[0].textContent).toContain('docket · Captin Birdseye');
		expect(q('fleet-card-remotes')?.getAttribute('data-on')).toBe('true');
		for (const id of ['fleet-details-features', 'fleet-details-facts', 'fleet-details-gateways'])
			expect((q(id) as HTMLDetailsElement).open, id).toBe(false);
	});

	it('starts a ship not in a fleet on the three steps, connecting this Mac first', async () => {
		setPage(true);
		const calls: unknown[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				calls.push(JSON.parse(String(init?.body)));
				return new Response(JSON.stringify({ view: notJoined }));
			})
		);
		show(Overview, { membership: notJoined, relayGateway: null, remoteAccess: cloud() });
		expect(q('fleet-title')?.textContent?.trim()).toBe('Beyond this computer');
		const steps = [...q('fleet-rail')!.querySelectorAll('li')];
		expect(steps.map((li) => li.getAttribute('data-state'))).toEqual(['current', 'next', 'next']);
		expect(steps[0].textContent).toContain('Connect this Mac');
		expect((q('fleet-details-gateways') as HTMLDetailsElement).open).toBe(false);
		(q('fleet-join') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(calls).toEqual([{ action: 'join' }]));
	});

	it('shows Remotes as a state bar with Pause, a map, the latest sessions and the controls folded away', async () => {
		setPage(true);
		const calls: unknown[] = [];
		vi.stubGlobal(
			'fetch',
			vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
				if (init?.body) calls.push(JSON.parse(String(init.body)));
				return new Response(
					JSON.stringify({ view: cloud({ enabled: false, started: false, state: 'off' }) })
				);
			})
		);
		app = mount(RemoteAccess, {
			target: document.body,
			props: { view: cloud(), gateway: 'Fleetyard' }
		});
		flushSync();
		expect(q('remotes-status')?.textContent).toContain('Remote control is on');
		expect(q('remotes-status')?.getAttribute('data-tone')).toBe('ok');
		expect(q('remotes-sessions')!.querySelectorAll('tbody tr')).toHaveLength(3);
		expect(document.body.textContent).toContain('View all 5 sessions');
		expect((q('remotes-details') as HTMLDetailsElement).open).toBe(false);
		expect(q('remotes-pending')).toBeNull();
		(q('remotes-toggle') as HTMLButtonElement).click();
		await vi.waitFor(() =>
			expect(q('remotes-status')?.textContent).toContain('Remote control is paused')
		);
		expect(calls).toEqual([{ action: 'stop' }]);
	});

	it('opens the Remotes controls when the gateway asks this machine to trust other passkeys', () => {
		setPage(true);
		const view = cloud();
		view.device!.pending = {
			id: 'pins-1',
			passkeys: [],
			removed: [],
			signedBy: 'Chris Owen',
			requestedAt: new Date().toISOString(),
			expiresAt: new Date(Date.now() + 3_600_000).toISOString()
		} as never;
		app = mount(RemoteAccess, { target: document.body, props: { view, gateway: 'Fleetyard' } });
		flushSync();
		expect(q('remotes-pending')?.textContent).toContain('trust other passkeys');
		expect((q('remotes-details') as HTMLDetailsElement).open).toBe(true);
	});

	it('shows second mates as cards with their work at a glance while on, and as before while off', () => {
		setPage(false);
		show(SecondMates, {});
		expect(q('panel-mates')).toBeNull();
		expect(document.querySelectorAll('[data-second-mate]')).toHaveLength(2);
		unmount(app!);
		app = null;

		setPage(true);
		show(SecondMates, {});
		const cards = qa('panel-mate');
		expect(cards.map((c) => c.getAttribute('data-mate'))).toEqual(['docket', 'hosting']);
		expect(cards[0].querySelector('a')?.getAttribute('href')).toBe('/second-mates/docket');
		expect(cards[0].textContent).toContain('docket · Captin Birdseye');
		expect(
			[...cards[0].querySelectorAll('[data-testid="panel-mate-counts"] dd')].map((d) =>
				d.textContent?.trim()
			)
		).toEqual(['2', '1', '1']);
		expect(qa('panel-needs-you')).toHaveLength(1);
		expect((q('panel-mates-hosts') as HTMLDetailsElement).open).toBe(false);
	});

	it('gives a second mate its own page: state, its question, tasks, doings, host folded away', () => {
		setPage(true, { id: 'docket' });
		show(Mate, {});
		expect(q('mate-title')?.textContent?.replace(/\s+/g, ' ').trim()).toBe(
			'docket · Captin Birdseye'
		);
		expect(q('mate-status')?.textContent).toBe('Needs you');
		expect(q('panel-needs-you')?.textContent).toContain('Approve the account model');
		const tasks = [...q('mate-tasks')!.querySelectorAll('a')];
		expect(tasks.map((a) => a.getAttribute('href'))).toEqual([
			'/tasks/106%40docket',
			'/tasks/104%40docket',
			'/tasks/107%40docket',
			'/tasks/102%40docket'
		]);
		expect(q('mate-activity')?.textContent).toContain('Opened PR #106');
		expect((q('mate-details') as HTMLDetailsElement).open).toBe(false);
	});

	it('says so when Firstmate runs no second mate by that name', () => {
		setPage(true, { id: 'nobody' });
		show(Mate, {});
		expect(q('mate-missing')?.textContent).toContain('no second mate called nobody');
	});
});
