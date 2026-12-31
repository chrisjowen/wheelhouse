import { flushSync, mount, unmount } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';
import type { FleetEntry, FleetMachines, FleetPeople, FleetsResult, FleetsView } from '$lib/fleets';

const here = vi.hoisted(() => ({
	page: {
		data: { sessionToken: 'test-session', features: {} },
		url: new URL('http://127.0.0.1:4310/fleet'),
		state: {}
	}
}));
vi.mock('$app/state', () => here);
const nav = vi.hoisted(() => ({
	invalidateAll: vi.fn(async () => {}),
	afterNavigate: (run: () => void) => queueMicrotask(run),
	invalidate: vi.fn(async (_dep: string) => {}),
	replaceState: vi.fn((_url: URL, _state: unknown) => {})
}));
vi.mock('$app/navigation', () => nav);

const { default: Page } = await import('./+page.svelte');

const view: FleetView = {
	schema: 'wheelhouse-fleet.v1',
	state: 'joined',
	gateway: DEFAULT_GATEWAY,
	fleetyard: true,
	ship: { name: 'dev-mbp', fingerprint: 'ABCD', pairedAt: '' },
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

const fleet = (role: string): FleetEntry => ({
	id: 'f-1',
	slug: 'larkspur',
	name: 'Larkspur Market',
	kind: 'company',
	role,
	thisShip: true,
	manage: 'https://fleetyard.io/fleets/larkspur'
});

const fleets = (f: FleetEntry | null): FleetsView => ({
	paired: true,
	error: null,
	current: f,
	list: f
		? {
				ship: { id: 's1', name: 'dev-mbp', kind: 'computer' },
				fleets: [f],
				waiting: [],
				canCreate: { team: true, personal: true },
				console: null
			}
		: null
});

const people = (role: string): FleetsResult<FleetPeople> => ({
	ok: true,
	value: {
		fleet: { ...fleet(role) },
		people: [
			{
				id: 'u-1',
				name: 'Dev Kapoor',
				login: 'dev-kapoor',
				role,
				joinedAt: '2026-12-01T00:00:00.000Z',
				online: true,
				machines: 1,
				tasks: 2
			},
			{
				id: 'u-2',
				name: 'Priya Nair',
				login: 'priya',
				role: 'member',
				joinedAt: '2026-12-02T00:00:00.000Z',
				online: false,
				machines: 1,
				tasks: 0
			}
		],
		waiting:
			role === 'member'
				? null
				: [
						{
							id: 'inv-1',
							kind: 'person',
							address: 'sam@rivera.test',
							role: 'admin',
							createdAt: '2026-12-10T00:00:00.000Z',
							expiresAt: '2026-12-17T00:00:00.000Z'
						}
					],
		manage: 'https://fleetyard.io/fleets/larkspur/people'
	}
});

const machine = (id: string, owner: string, online: boolean) => ({
	id,
	ids: [id],
	name: `${owner}-ship`,
	kind: 'computer' as const,
	platform: null,
	agentVersion: '0.57.1',
	firstmateLink: true,
	owner: { id: owner, name: owner, login: null },
	yours: owner === 'u-1',
	thisShip: owner === 'u-1',
	status: online
		? { word: 'Working', tone: 'work' as const, tasks: 2 }
		: { word: 'Offline', tone: 'off' as const, tasks: null },
	lastSeenAt: '2026-12-09T00:00:00.000Z',
	since: '2026-12-03T00:00:00.000Z'
});

const machines: FleetsResult<FleetMachines> = {
	ok: true,
	value: {
		fleet: fleet('owner'),
		machines: [machine('m-1', 'u-1', true), machine('m-2', 'u-2', false)],
		yoursOutside: [],
		manage: null
	}
};

/** What `/api/fleet/members/ships` answers: no ship events, unless a test says otherwise. */
let shipsHeard: unknown = { events: [], cursor: 10 };
const fetchShips = vi.fn(async (input: RequestInfo | URL) =>
	String(input).startsWith('/api/fleet/members/ships')
		? new Response(JSON.stringify(shipsHeard))
		: new Response('{}', { status: 404 })
);
vi.stubGlobal('fetch', fetchShips);

let app: ReturnType<typeof mount> | null = null;
afterEach(() => {
	if (app) unmount(app);
	app = null;
	document.body.innerHTML = '';
	shipsHeard = { events: [], cursor: 10 };
	here.page.url = new URL('http://127.0.0.1:4310/fleet');
});

function show(role: string | null) {
	const f = role ? fleet(role) : null;
	app = mount(Page, {
		target: document.body,
		props: {
			data: {
				membership: view,
				relayGateway: null,
				remoteAccess: null,
				fleets: fleets(f),
				fleet: f,
				people: role ? people(role) : null,
				machines: role ? machines : null
			} as never
		}
	});
	flushSync();
}

const q = (id: string) => document.querySelector(`[data-testid="${id}"]`);
const words = (id: string) => q(id)?.textContent?.replace(/\s+/g, ' ').trim() ?? '';

describe('Fleet’s crew', () => {
	it('shows the crew roster: each member’s presence, ship and tasks, and the counts', () => {
		show('owner');
		expect(words('members-title')).toBe('Larkspur Market');
		expect(words('members-glance')).toContain('2 Members');
		expect(words('members-glance')).toContain('1 / 2 Ships online');
		expect(words('members-glance')).toContain('2 Tasks moving');
		// No ship reports what landed: it says so rather than make a number up.
		expect(words('members-glance')).toContain('— Landed today not reported yet');
		const tiles = [...document.querySelectorAll('[data-member]')];
		const text = (i: number) => tiles[i].textContent?.replace(/\s+/g, ' ') ?? '';
		expect(tiles.map((t) => t.getAttribute('data-online'))).toEqual(['true', 'false']);
		expect(text(0)).toContain('Dev Kapoor (you)');
		expect(text(0)).toContain('On u-1-ship · Wheelhouse 0.57.1');
		expect(text(0)).toContain('2 tasks');
		expect(text(1)).toContain('u-2-ship is offline');
		expect(text(1)).toContain('no tasks');
		// Who joined, from the same answers.
		expect(words('members-feed')).toContain('Priya’s ship u-2-ship joined the fleet');
	});

	it('opens a member’s drawer with their ship', async () => {
		show('owner');
		const open = document.querySelectorAll<HTMLButtonElement>('[data-testid="member-open"]')[1];
		open.click();
		flushSync();
		await vi.waitFor(() => expect(q('member-drawer')).not.toBeNull());
		expect(words('member-drawer')).toContain('Priya Nair');
		expect(words('member-ships')).toContain('u-2-ship · their computer');
		expect(words('member-tasks')).toContain('Ship offline');
		// An owner changes Priya's role or removes her on Fleetyard, which brings them back here.
		const back = encodeURIComponent('http://127.0.0.1:4310/fleet?fleet=larkspur');
		expect(q('member-role')?.getAttribute('href')).toBe(
			`${DEFAULT_GATEWAY}/fleets/larkspur/confirm/role?person=u-2&role=manager&return=${back}`
		);
		expect(q('member-remove')?.getAttribute('href')).toBe(
			`${DEFAULT_GATEWAY}/fleets/larkspur/confirm/remove?person=u-2&return=${back}`
		);
		expect(q('member-remove')?.getAttribute('target')).toBeNull();
	});

	it('lets a manager remove a Member but not change roles', async () => {
		show('admin');
		document.querySelectorAll<HTMLButtonElement>('[data-testid="member-open"]')[1].click();
		flushSync();
		await vi.waitFor(() => expect(q('member-drawer')).not.toBeNull());
		expect(q('member-role')).toBeNull();
		expect(q('member-remove')?.getAttribute('href')).toContain('/confirm/remove?person=u-2');
	});

	it('shows what a member’s ships told the fleet: current tasks, their steps and PRs, live', async () => {
		const PR = 'https://github.com/larkspur/shop/pull/12';
		const p = people('owner');
		if (p.ok)
			p.value.people[0].current = [
				{
					task: { id: 'wh-cart', title: 'Cart totals', project: 'shop' },
					ship: { id: 'm-1', name: 'u-1-ship' },
					step: 'Pull request',
					passage: ['Building', 'Validating', 'Pull request', 'Landed'],
					pr: { url: PR, repo: 'larkspur/shop', number: 12, title: 'Cart totals', state: 'open' },
					items: [
						{
							kind: 'preview',
							name: 'Preview of Cart totals',
							type: 'text/html',
							url: 'http://127.0.0.1:5173/',
							local: true,
							at: null
						}
					],
					dispatchedAt: null,
					at: new Date().toISOString()
				}
			];
		shipsHeard = {
			cursor: 41,
			events: [
				{
					cursor: 41,
					kind: 'ship.pr.raised',
					at: new Date().toISOString(),
					member: { id: 'u-1', name: 'Dev Kapoor' },
					ship: { id: 'm-1', name: 'u-1-ship' },
					task: { id: 'wh-cart', title: 'Cart totals', project: 'shop' },
					step: null,
					pr: { url: PR, repo: 'larkspur/shop', number: 12, title: 'Cart totals', state: 'open' },
					item: null
				}
			]
		};
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					membership: view,
					fleets: fleets(fleet('owner')),
					fleet: fleet('owner'),
					people: p,
					machines
				} as never
			}
		});
		flushSync();
		expect(words('member-now')).toBe('Cart totals · Pull request');
		await vi.waitFor(() =>
			expect(words('members-feed')).toContain('raised shop #12 for “Cart totals”')
		);
		expect(fetchShips).toHaveBeenCalledWith('/api/fleet/members/ships?fleet=larkspur');
		(document.querySelector('[data-testid="member-open"]') as HTMLButtonElement).click();
		flushSync();
		await vi.waitFor(() => expect(q('member-drawer')).not.toBeNull());
		expect(words('task-step')).toBe('Pull request');
		expect(q('task-pr')?.getAttribute('href')).toBe(PR);
		expect(words('member-tasks')).toContain('Preview of Cart totals · on their computer');
	});

	it('lets an owner or manager invite, and lists the invites waiting', () => {
		show('admin');
		expect(words('members-waiting')).toContain('sam@rivera.test');
		expect(words('members-waiting')).toContain('Manager');
		(q('members-invite') as HTMLButtonElement).click();
		flushSync();
		expect(q('invite-panel')).not.toBeNull();
		const input = q('invite-to') as HTMLInputElement;
		input.value = 'sam@rivera.test';
		input.dispatchEvent(new Event('input'));
		(q('invite-send') as HTMLButtonElement).click();
		flushSync();
		expect(words('invite-panel')).toContain('has an invite waiting already');
		// A manager invites Members only; cancelling an invite is Fleetyard's hand-off page too.
		expect(q('invite-panel')?.querySelector('[role="radiogroup"]')).toBeNull();
		expect(q('invite-cancel')?.getAttribute('href')).toBe(
			`${DEFAULT_GATEWAY}/fleets/larkspur/confirm/cancel?invite=inv-1&return=${encodeURIComponent('http://127.0.0.1:4310/fleet?fleet=larkspur')}`
		);
	});

	it('sends an invite through Fleetyard’s passkey confirm', () => {
		const assign = vi.fn();
		vi.stubGlobal('location', { ...window.location, assign });
		try {
			show('owner');
			(q('members-invite') as HTMLButtonElement).click();
			flushSync();
			const input = q('invite-to') as HTMLInputElement;
			input.value = '@octocat';
			input.dispatchEvent(new Event('input'));
			(q('invite-panel')?.querySelectorAll('[role="radio"]')[1] as HTMLButtonElement).click();
			(q('invite-send') as HTMLButtonElement).click();
			flushSync();
			expect(assign).toHaveBeenCalledWith(
				`${DEFAULT_GATEWAY}/fleets/larkspur/confirm/invite?address=%40octocat&role=manager&return=${encodeURIComponent('http://127.0.0.1:4310/fleet?fleet=larkspur')}`
			);
		} finally {
			vi.unstubAllGlobals();
			vi.stubGlobal('fetch', fetchShips);
		}
	});

	it('says what Fleetyard did on the way back, and asks again', async () => {
		here.page.url = new URL(
			'http://127.0.0.1:4310/fleet?fleet=larkspur&fleetyard=done&action=invite'
		);
		nav.invalidate.mockClear();
		show('owner');
		await vi.waitFor(() => expect(words('members-note')).toContain('Invite sent'));
		expect(nav.invalidate).toHaveBeenCalledWith('fleet:members');
		await vi.waitFor(() => expect(nav.replaceState).toHaveBeenCalled());
		expect(String(nav.replaceState.mock.calls.at(-1)?.[0])).toBe(
			'http://127.0.0.1:4310/fleet?fleet=larkspur'
		);
	});

	it('back from an invite: the welcome link to send, copied, and the invite followed', async () => {
		const welcome = `${DEFAULT_GATEWAY}/welcome/inv-1`;
		here.page.url = new URL(
			`http://127.0.0.1:4310/fleet?fleet=larkspur&fleetyard=done&action=invite&invite=inv-1&welcome=${encodeURIComponent(welcome)}`
		);
		const writeText = vi.fn(async (_text: string) => {});
		vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
		show('owner');
		await vi.waitFor(() => expect(q('invite-sent')).not.toBeNull());
		expect(words('members-note')).toContain('Invite sent');
		expect((q('invite-welcome') as HTMLInputElement).value).toBe(welcome);
		expect(words('invite-sent')).toContain('Send this link to your teammate');
		expect(words('invite-sent')).toContain('It works only for the person you invited.');
		// inv-1 (an email) still waits: invited, not joined, and its first mate can't be seen here.
		const step = (k: string) => q('invite-track')?.querySelector(`[data-step="${k}"]`);
		expect(step('invited')?.getAttribute('data-done')).toBe('true');
		expect(step('joined')?.getAttribute('data-done')).toBe('false');
		expect(step('connected')?.textContent).toContain(
			'Their first mate connects when they paste their pairing key'
		);
		(q('invite-copy') as HTMLButtonElement).click();
		await vi.waitFor(() => expect(words('invite-copy')).toBe('Copied'));
		expect(writeText).toHaveBeenCalledWith(welcome);
		await vi.waitFor(() => expect(nav.replaceState).toHaveBeenCalled());
		expect(String(nav.replaceState.mock.calls.at(-1)?.[0])).toBe(
			'http://127.0.0.1:4310/fleet?fleet=larkspur'
		);
		(q('invite-sent-close') as HTMLButtonElement).click();
		flushSync();
		expect(q('invite-sent')).toBeNull();
	});

	it('back from an invite with a welcome link that is not Fleetyard’s: says only that it was sent', async () => {
		here.page.url = new URL(
			'http://127.0.0.1:4310/fleet?fleet=larkspur&fleetyard=done&action=invite&invite=inv-1&welcome=https%3A%2F%2Fevil.test%2Fwelcome%2Finv-1'
		);
		show('owner');
		await vi.waitFor(() => expect(words('members-note')).toContain('Invite sent'));
		expect(q('invite-sent')).toBeNull();
	});

	it('shows a member no invites, and says managers do that', () => {
		show('member');
		expect(q('members-invite')).toBeNull();
		expect(q('members-waiting')).toBeNull();
		expect(words('members-member-note')).toContain('Managers invite and remove members');
	});

	it('says to create or join a fleet first, rather than show anyone', () => {
		show(null);
		expect(words('fleet-fleets')).toContain('No fleets yet');
		expect(words('fleet-crew-placeholder')).toContain('Your crew shows here');
		expect(document.querySelector('[data-member]')).toBeNull();
		// The rail opens on Gateway & fleets: there are no ship events to hear.
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('gateway');
		expect(q('fleet-chart')?.querySelector('[data-chart-fleet]')).toBeNull();
		expect(q('fleet-chart')?.textContent).toContain('No fleets yet');
		expect(words('fleet-panel-events')).toContain('Ship events show once you’re in a fleet.');
	});

	it('puts the ship events in the rail, beside the crew, and switches tabs from the band', () => {
		show('owner');
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('events');
		expect(q('members-feed')?.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(false);
		(q('band-share') as HTMLButtonElement).click();
		flushSync();
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('share');
		expect(q('members-feed')?.closest('[role="tabpanel"]')?.hasAttribute('hidden')).toBe(true);
		(q('fleet-tab-gateway') as HTMLButtonElement).click();
		flushSync();
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('gateway');
		// The fleets, with the one selected marked, then the Gateway card.
		expect(words('fleet-fleets')).toContain('Larkspur Market');
		expect(words('fleet-selected')).toBe('Selected');
		expect(q('fleet-gateways')).not.toBeNull();
		expect(words('band-fleets')).toContain('Larkspur Market');
		expect(words('band-fleets')).toContain('you’re Owner');
	});

	it('shows the fleet selected in the header alone, with no switch of its own', () => {
		const core: FleetEntry = {
			...fleet('member'),
			id: 'f-2',
			slug: 'core',
			name: 'Core Wheelhouse'
		};
		const both = fleets(fleet('owner'));
		both.list!.fleets.push(core);
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					membership: view,
					relayGateway: null,
					remoteAccess: null,
					fleets: both,
					fleet: fleet('owner'),
					people: people('owner'),
					machines
				} as never
			}
		});
		flushSync();
		expect(words('members-title')).toBe('Larkspur Market');
		// No chip row, Show crew link or chart link picks another fleet here: the header does.
		expect(q('members-fleets')).toBeNull();
		expect(q('fleet-members-link')).toBeNull();
		expect(document.querySelector('a[href*="fleet="]')).toBeNull();
		expect(q('fleet-chart')?.querySelector('[data-chart-fleet="core"]')).toBeNull();
		expect(document.body.textContent).not.toContain('Just me');
	});

	it('says to pick a fleet in the header while none is selected', () => {
		const none = fleets(fleet('owner'));
		none.current = null;
		app = mount(Page, {
			target: document.body,
			props: {
				data: {
					membership: view,
					relayGateway: null,
					remoteAccess: null,
					fleets: none,
					fleet: null,
					people: null,
					machines: null
				} as never
			}
		});
		flushSync();
		expect(words('fleet-none-selected')).toContain('No fleet selected');
		expect(words('fleet-none-selected')).toContain('Fleet switcher');
		expect(document.querySelector('[data-member]')).toBeNull();
		expect(q('fleet-chart')?.textContent).toContain('No fleet selected');
		expect(words('band-fleets')).toContain('No fleet selected');
	});

	it('draws the fleet on the chart: this Mac, the gateway, the fleet and the crew’s ships', async () => {
		show('owner');
		expect(q('fleet-chart')?.getAttribute('data-stage')).toBe('connected');
		expect(q('fleet-chart')?.querySelector('[data-chart-fleet="larkspur"]')?.textContent).toContain(
			'Larkspur Market'
		);
		// The captain is This Mac; the others are ships, dashed while offline.
		const ships = [...document.querySelectorAll('[data-chart-ship]')];
		expect(
			ships.map((s) => [s.getAttribute('data-chart-ship'), s.getAttribute('data-online')])
		).toEqual([['u-2', 'false']]);
		expect(ships[0].textContent).toContain('u-2-ship · offline');
		// Hovering a ship lights its tile; clicking it opens the member.
		ships[0].dispatchEvent(new MouseEvent('mouseenter'));
		flushSync();
		expect(document.querySelector('[data-member="u-2"]')?.className).toContain('border-gold');
		(ships[0] as SVGGElement).dispatchEvent(new MouseEvent('click', { bubbles: true }));
		await vi.waitFor(() => expect(words('member-drawer')).toContain('Priya Nair'));
	});

	it('brings the Remote control card into view for a link to the old Remote tab', () => {
		here.page.url = new URL('http://127.0.0.1:4310/fleet?tab=remote');
		show('owner');
		expect(q('fleet-tab-remote')).toBeNull();
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('events');
		expect(q('fleet-remote')).not.toBeNull();
	});

	it('opens the tab a link names', () => {
		here.page.url = new URL('http://127.0.0.1:4310/fleet?tab=gateway');
		show('owner');
		expect(q('fleet-rail')?.getAttribute('data-tab')).toBe('gateway');
	});
});
