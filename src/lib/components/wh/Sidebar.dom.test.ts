import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { mainSections } from '$lib/nav';
import { live } from '$lib/client/live.svelte';
import { firstmateChat } from '$lib/client/chat.svelte';
import type { FirstmateSessionView, SecondMate } from '$lib/types';
import { fleetOf, taskSummary } from '../../../../tests/helpers/task-summary';
import Sidebar from './Sidebar.test-fixture.svelte';

// Fleet's pages beyond its first version, kept dormant (lib/fleet.ts FLEET_FIRST_VERSION).
vi.mock('$lib/fleet', async (actual) => ({
	...(await actual<typeof import('$lib/fleet')>()),
	FLEET_FIRST_VERSION: false
}));

const mate = (id: string, host: string | null, o: Partial<SecondMate> = {}): SecondMate => ({
	id,
	where: host ? 'remote' : 'local',
	host,
	link: null,
	home: `/home/fm/${id}`,
	stateLabel: 'Working',
	tone: 'working',
	health: {
		online: 'online',
		text: 'Online',
		reason: null,
		observedAt: null,
		ageSeconds: 10,
		cached: false,
		host: { cpu: null, memory: null, disk: null },
		hostNote: null
	},
	projects: [],
	inFlight: [],
	queued: [],
	landed: [],
	prs: [],
	previews: [],
	previewNote: null,
	decisions: 0,
	captainDecisions: 0,
	omitted: [],
	lastReport: null,
	peek: { available: true, reason: null },
	...o
});
const session = (o: Partial<FirstmateSessionView> = {}): FirstmateSessionView =>
	({
		schema: 'wheelhouse-firstmate-session.v1',
		state: 'ours',
		reason: null,
		canSend: true,
		attach: null,
		skipPermissions: true,
		picker: null,
		menu: null,
		busy: false,
		...o
	}) as FirstmateSessionView;

const pages = [{ href: '/plugins/improve/proposals', label: 'Improvements' }];
const links = () =>
	[...document.querySelectorAll<HTMLAnchorElement>('aside nav a.nav-item')].map((a) => ({
		href: a.getAttribute('href'),
		text: a.textContent?.replace(/\s+/g, ' ').trim(),
		current: a.getAttribute('aria-current')
	}));
const collapse = () => document.querySelector<HTMLButtonElement>('aside button')!;

let app: ReturnType<typeof mount> | null = null;
const open = (path = '/', decisionsOpen = 0, fleetJoined = false) => {
	app = mount(Sidebar, {
		target: document.body,
		props: { sections: mainSections(path, pages, 0, fleetJoined, ['fleet/menu']), decisionsOpen }
	});
	flushSync();
};

beforeEach(() => {
	document.body.innerHTML = '';
	delete document.documentElement.dataset.nav;
	localStorage.clear();
});
afterEach(() => {
	if (app) unmount(app);
	app = null;
	live.fleet = null;
	firstmateChat.session = null;
	firstmateChat.connection = 'connecting';
	vi.unstubAllGlobals();
});

describe('the left-hand menu', () => {
	it('groups the sections under Your Ship, Fleet and Plugins, the current one marked', () => {
		open('/tasks/t1');
		expect(links().map((l) => l.text)).toEqual([
			'Harbor',
			'Firstmate',
			'Second Mates',
			'Ship Decisions',
			'Documents',
			'Logbook',
			'Health',
			'Membership',
			'Members',
			'Remote control',
			'Improvements',
			'Plugins'
		]);
		expect(links().filter((l) => l.current === 'page')).toEqual([
			{ href: '/harbour', text: 'Harbor', current: 'page' }
		]);
		expect(
			[...document.querySelectorAll('aside [data-group]')].map((g) => g.textContent?.trim())
		).toEqual(['Your Ship', 'Fleet', 'Plugins']);
		// Activity is listed, marked Soon, and leads nowhere yet.
		const activity = document.querySelector('aside [data-soon]')!;
		expect(activity.tagName).toBe('SPAN');
		expect(activity.textContent?.replace(/\s+/g, ' ').trim()).toBe('Activity Soon');
		// Settings sits at the menu's foot.
		expect(
			document.querySelector('aside [data-testid="menu-settings"]')!.getAttribute('href')
		).toBe('/settings');
	});

	it('marks Membership on Fleet’s pages, and Members and Remote control on their own', () => {
		open('/fleet/remotes', 0, true);
		expect(links().filter((l) => l.current === 'page')).toEqual([
			{ href: '/fleet/remotes', text: 'Remote control', current: 'page' }
		]);
		unmount(app!);
		app = null;
		open('/fleet', 0, false);
		expect(links().filter((l) => l.current === 'page')).toEqual([
			{ href: '/fleet', text: 'Membership', current: 'page' }
		]);
		unmount(app!);
		app = null;
		open('/fleet/members', 0, true);
		expect(links().filter((l) => l.current === 'page')).toEqual([
			{ href: '/fleet/members', text: 'Members', current: 'page' }
		]);
	});

	it('draws a plugin page’s own icon, an SVG in the menu’s ink, else the generic one', () => {
		app = mount(Sidebar, {
			target: document.body,
			props: {
				sections: mainSections('/', [
					{
						href: '/plugins/vault/overview',
						label: 'Vault',
						icon: '/api/plugins/vault/icon/overview.svg?v=1'
					},
					{
						href: '/plugins/acme/board',
						label: 'Board',
						icon: '/api/plugins/acme/icon/board.png?v=2'
					},
					...pages
				])
			}
		});
		flushSync();
		const item = (href: string) => document.querySelector(`aside a[href="${href}"]`)!;
		const stencil = item('/plugins/vault/overview').querySelector<HTMLElement>('.plugin-icon')!;
		expect(stencil.style.getPropertyValue('--icon')).toBe(
			"url('/api/plugins/vault/icon/overview.svg?v=1')"
		);
		expect(stencil.getAttribute('aria-hidden')).toBe('true');
		const img = item('/plugins/acme/board').querySelector('img')!;
		expect(img.getAttribute('src')).toBe('/api/plugins/acme/icon/board.png?v=2');
		expect(img.getAttribute('alt')).toBe('');
		const generic = item('/plugins/improve/proposals');
		expect(generic.querySelector('.plugin-icon, img')).toBeNull();
		expect(generic.querySelector('svg')).not.toBeNull();
	});

	it('counts the open decisions', () => {
		open('/', 3);
		const d = document.querySelector('aside a[href="/inbox"]')!;
		expect(d.getAttribute('aria-label')).toBe('Ship Decisions, 3 open');
		expect(d.textContent).toContain('3');
	});

	it('folds to its icons and back, remembered in this browser', () => {
		open();
		expect(collapse().getAttribute('aria-label')).toBe('Collapse the menu');
		collapse().click();
		flushSync();
		expect(document.documentElement.dataset.nav).toBe('rail');
		expect(localStorage.getItem('wheelhouse-nav')).toBe('rail');
		expect(collapse().getAttribute('aria-label')).toBe('Expand the menu');
		window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, metaKey: true }));
		flushSync();
		expect(document.documentElement.dataset.nav).toBeUndefined();
		expect(localStorage.getItem('wheelhouse-nav')).toBe('full');
	});

	it('counts the work in play beside the Harbor, and a plugin page’s own badge', () => {
		live.fleet = fleetOf([
			taskSummary('a', 'working'),
			taskSummary('b', 'needs-review'),
			taskSummary('c', 'queued'),
			taskSummary('d', 'landed')
		]);
		app = mount(Sidebar, {
			target: document.body,
			props: {
				sections: mainSections('/', [
					{ href: '/plugins/review/reviews', label: 'Reviews', badge: 3 }
				])
			}
		});
		flushSync();
		const harbour = document.querySelector('aside a[href="/harbour"]')!;
		expect(harbour.getAttribute('aria-label')).toBe('Harbor, 2 in play');
		expect(harbour.textContent).toContain('2');
		const reviews = document.querySelector('aside a[href="/plugins/review/reviews"]')!;
		expect(reviews.getAttribute('aria-label')).toBe('Reviews, 3');
		expect(reviews.textContent).toContain('3');
	});

	it('counts the second mates beside Second Mates, without listing them or an Add', () => {
		live.fleet = {
			...fleetOf([]),
			secondMates: [mate('east-mate', 'build-box'), mate('docs-scout', null)]
		};
		open('/', 0, true);
		const item = document.querySelector('aside a[href="/second-mates"]')!;
		expect(item.textContent?.replace(/\s+/g, ' ').trim()).toBe('Second Mates 2');
		expect(document.querySelectorAll('aside [data-mate]')).toHaveLength(0);
		expect(document.querySelector('aside a[href="/second-mates/add"]')).toBeNull();
		expect(document.querySelector('aside a[href="/fleet/mates#launch"]')).toBeNull();
	});

	it('marks Firstmate working only while its own session is mid-turn', () => {
		open();
		const firstmate = () => document.querySelector('aside a[href="/"]')!;
		expect(firstmate().querySelector('.nav-working')).toBeNull();
		firstmateChat.connection = 'open';
		firstmateChat.session = session({ busy: true });
		flushSync();
		expect(firstmate().querySelector('.nav-working')!.textContent).toBe('Working');
		expect(firstmate().getAttribute('aria-label')).toBe('Firstmate, working');
		// Another terminal's session is read-only here: the chat says so, the menu stays quiet.
		firstmateChat.session = session({ state: 'external', canSend: false, busy: true });
		flushSync();
		expect(firstmate().querySelector('.nav-working')).toBeNull();
	});

	it('marks Firstmate as needing the captain while it waits on a sign-in or its terminal', () => {
		open();
		const firstmate = () => document.querySelector('aside a[href="/"]')!;
		firstmateChat.connection = 'open';
		for (const waiting of [
			{ terminal: { excerpt: 'Press Enter to retry.' } },
			{
				signIn: {
					url: 'https://claude.com/cai/oauth/authorize',
					code: null,
					paste: true,
					note: null,
					signature: 's'
				}
			},
			{
				menu: { title: 'Codex needs attention in its terminal.', canDismiss: false },
				terminal: { excerpt: 'Codex needs attention in its terminal.' }
			}
		]) {
			firstmateChat.session = session({ busy: true, ...waiting });
			flushSync();
			expect(firstmate().querySelector('.nav-working')!.textContent).toBe('Needs you');
			expect(firstmate().getAttribute('aria-label')).toBe('Firstmate, waiting on you');
		}
		firstmateChat.session = session({ menu: { title: 'Manage MCP servers' } });
		flushSync();
		expect(firstmate().querySelector('.nav-working')).toBeNull();
	});

	it('stops marking Firstmate working once the chat stream is closed', () => {
		const streams: EventTarget[] = [];
		class FakeEventSource extends EventTarget {
			static CLOSED = 2;
			readyState = 1;
			constructor() {
				super();
				streams.push(this);
			}
			close() {
				this.readyState = 2;
			}
		}
		vi.stubGlobal('EventSource', FakeEventSource);
		vi.stubGlobal('fetch', () => Promise.resolve(new Response('{"commands":[]}')));
		open('/harbour');
		const firstmate = () => document.querySelector('aside a[href="/"]')!;
		const disconnect = firstmateChat.connect();
		streams[0].dispatchEvent(
			new MessageEvent('session', { data: JSON.stringify(session({ busy: true })) })
		);
		flushSync();
		expect(firstmate().querySelector('.nav-working')!.textContent).toBe('Working');
		disconnect();
		flushSync();
		expect(firstmate().querySelector('.nav-working')).toBeNull();
		expect(firstmate().getAttribute('aria-label')).not.toBe('Firstmate, working');
	});
});
