import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION } from './fleet';

/**
 * The main sections, in the left-hand menu (and a phone's menu drawer), in three groups.
 * Your Ship: Firstmate (the Bridge: every task in play, the chat with Firstmate, each task's
 * own switches and the calls waiting on the captain, answered in the chat), Crew (only while a
 * crew discussion is open, or on its page: talking to a worker directly is occasional), Second
 * Mates, Documents (every task's report, the prototypes and the library), the Logbook and Health. Fleet, while the
 * Fleet plugin is on: Fleet (one page: the gateway, connecting this Mac, the fleets it is in,
 * a fleet's people and their ships, remote control and sharing), and Activity, coming soon.
 * Plugins: each plugin's own page (a nav.page
 * entry), then Plugins (finding and managing them). Settings sits at the menu's foot.
 */

export type SectionKey =
	| 'firstmate'
	| 'crew'
	| 'secondmates'
	| 'documents'
	| 'fleet'
	| 'chat'
	| 'people'
	| 'alerts'
	| 'activity'
	| 'health'
	| 'logbook'
	| 'plugins';

/** The menu's groups, in order, each under its own heading. */
export type SectionGroup = 'ship' | 'fleet' | 'plugins';

export const GROUP_LABELS: Record<SectionGroup, string> = {
	ship: 'Your Ship',
	fleet: 'Fleet',
	plugins: 'Plugins'
};

export interface Section {
	href: string;
	label: string;
	/** A built-in section, else null for a plugin's page. */
	key: SectionKey | null;
	/** The group it is listed under. */
	group: SectionGroup;
	/** The page you are on belongs to it. */
	on: boolean;
	/** Not offered yet: listed, marked Soon, and not a link. */
	soon?: boolean;
	/** A plugin page's own menu icon (a same-origin path), else it shows the generic one. */
	icon?: string;
	/** A plugin page's own count to show beside it (its contribution's badge), if any. */
	badge?: number | null;
	/** Its own pages, listed under it in the menu. */
	children?: SubSection[];
}

/** One of a section's own pages in the menu. */
export interface SubSection {
	href: string;
	label: string;
	/** The page you are on. */
	on: boolean;
	/** Why it cannot open yet, pointing where to go first; null when it can. */
	locked: string | null;
	/** Not offered yet: its page says it is coming soon. */
	soon?: boolean;
}

/**
 * Fleet's own pages, each one its own page under Fleet in the menu: first Comms, the fleet's
 * conversations and who is around; the Overview, where this Mac connects and the captain
 * makes or joins a fleet; Remotes, remote access and the pairing with the gateway; then the
 * other pages that reach through that connection. Every page but the Overview and Remotes is
 * locked until the connection is made. A new cloud machine (/fleet/machines/new) is under
 * Firstmates & machines, and so are cloud second mates (/fleet/mates).
 */
export const FLEET_PAGES = [
	{ href: '/fleet/comms', label: 'Comms', needsGateway: true, soon: false },
	{ href: '/fleet', label: 'Fleet', needsGateway: false, soon: false },
	{ href: '/fleet/alerts', label: 'Alerts', needsGateway: false, soon: false },
	{ href: '/fleet/people', label: 'People', needsGateway: true, soon: false },
	{ href: '/fleet/machines', label: 'Firstmates & machines', needsGateway: true, soon: false },
	{ href: '/fleet/knowledge', label: 'Knowledge', needsGateway: true, soon: false },
	{ href: '/fleet/events', label: 'Events', needsGateway: true, soon: false }
] as const;

/** What a Fleet page says, in the menu and on the page, before this Mac is connected. */
export const FLEET_LOCKED = 'Connect this Mac in Fleet first: every Fleet page works through it.';

/**
 * Fleet's pages for the menu: locked, but for the Overview and Remotes, until this ship has a
 * gateway. In Fleet's first version, the Overview and Remotes alone.
 */
export function fleetPages(pathname: string, joined: boolean): SubSection[] {
	const pages = FLEET_FIRST_VERSION
		? FLEET_PAGES.filter((p) => FLEET_FIRST_PAGES.includes(p.href))
		: FLEET_PAGES;
	return pages.map((p) => ({
		href: p.href,
		label: p.label,
		// A page's own pages (a team's knowledge under Knowledge) keep it lit.
		on: pathname === p.href || (p.href !== '/fleet' && pathname.startsWith(`${p.href}/`)),
		locked: p.needsGateway && !joined ? FLEET_LOCKED : null,
		soon: p.soon
	}));
}

/**
 * The Logbook's own row: the session and headroom pages, Headroom first, then
 * Plugins, which opens Settings → Plugins (behind the header's gear).
 */
export const LOGBOOK_ROW = [
	{ href: '/headroom', label: 'Headroom' },
	{ href: '/time', label: 'Where time went' },
	{ href: '/decisions', label: 'Decided for you' },
	{ href: '/settings/plugins', label: 'Plugins' }
];

/** The Logbook's pages: the session and headroom pages. */
const LOGBOOK = ['/headroom', '/time', '/decisions'];

/** Fleet → Chat's place in the menu, which the layout adds to the sections that are on. */
export const FLEET_CHAT_SECTION = 'fleet/chat';

/**
 * The menu sections a plugin bundled with Wheelhouse can add (its nav.section names one):
 * each drawn from Wheelhouse's own pages, where a built-in section would be.
 */
export const PLUGIN_SECTIONS: Record<string, (pathname: string) => Section[]> = {
	// Fleet: one page (where this Mac connects, its crew, remote control and sharing; the old
	// Membership, Members and Remote control addresses open it), Alerts (what this ship's
	// events tell the fleet), and Activity, coming soon.
	'fleet/menu': (pathname) => {
		const at = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
		return [
			{
				href: '/fleet',
				label: 'Fleet',
				key: 'fleet',
				group: 'fleet',
				on: at('/fleet') && !at('/fleet/alerts') && !at('/fleet/chat') && !at('/fleet/people')
			},
			{
				href: '/fleet/alerts',
				label: 'Alerts',
				key: 'alerts',
				group: 'fleet',
				on: at('/fleet/alerts')
			},
			{
				href: '/fleet/activity',
				label: 'Activity',
				key: 'activity',
				group: 'fleet',
				on: false,
				soon: true
			}
		];
	}
};

export function mainSections(
	pathname: string,
	pluginPages: { href: string; label: string; icon?: string; badge?: number | null }[] = [],
	/** How many crew discussions are open. */
	discussions = 0,
	/** This ship has joined a fleet through a gateway (kept for the callers; every Fleet item opens). */
	_fleetJoined = false,
	/** The menu sections of the bundled plugins that are on (PLUGIN_SECTIONS names). */
	pluginSections: string[] = []
): Section[] {
	const under = (p: string) => pathname.startsWith(`${p}/`);
	const fleet = pluginSections.includes('fleet/menu')
		? PLUGIN_SECTIONS['fleet/menu'](pathname)
		: [];
	// Fleet → Chat, after Fleet itself, while Settings → Experimental → Crew chat is on, and
	// People after it: the fleet's members, which the chat leaves out (unless Fleet lists People).
	if (fleet.length && pluginSections.includes(FLEET_CHAT_SECTION)) {
		fleet.splice(1, 0, {
			href: '/fleet/chat',
			label: 'Chat',
			key: 'chat',
			group: 'fleet',
			on: pathname === '/fleet/chat'
		});
		if (!fleet.some((s) => s.href === '/fleet/people'))
			fleet.splice(2, 0, {
				href: '/fleet/people',
				label: 'People',
				key: 'people',
				group: 'fleet',
				on: pathname === '/fleet/people'
			});
	}
	const ship: Section[] = [
		// Every task is on the Bridge's rail, so a project's own pages and a task's are part of it.
		{
			href: '/',
			label: 'Firstmate',
			key: 'firstmate',
			group: 'ship',
			on: pathname === '/' || under('/projects') || under('/tasks')
		},
		...(discussions || pathname === '/crew'
			? [
					{
						href: '/crew',
						label: 'Crew',
						key: 'crew' as const,
						group: 'ship' as const,
						on: pathname === '/crew'
					}
				]
			: []),
		{
			href: '/second-mates',
			label: 'Second Mates',
			key: 'secondmates',
			group: 'ship',
			on: pathname === '/second-mates' || under('/second-mates')
		},
		// Every task's report, the prototypes, and the library; each document's page is part of it.
		{
			href: '/documents',
			label: 'Documents',
			key: 'documents',
			group: 'ship',
			on:
				pathname === '/documents' || under('/records') || under('/library') || under('/prototypes')
		},
		{
			href: '/headroom',
			label: 'Logbook',
			key: 'logbook',
			group: 'ship',
			on: LOGBOOK.includes(pathname)
		},
		// What is running on this computer now, and Soundings' health check of it and of Wheelhouse.
		{ href: '/health', label: 'Health', key: 'health', group: 'ship', on: pathname === '/health' }
	];
	const plugins: Section[] = [
		...pluginPages.map((p) => ({
			...p,
			key: null,
			group: 'plugins' as const,
			on: pathname === p.href
		})),
		// The marketplace, and the plugins installed here.
		{
			href: '/plugins',
			label: 'Plugins',
			key: 'plugins',
			group: 'plugins',
			on: pathname === '/plugins'
		}
	];
	return [...ship, ...fleet, ...plugins];
}

/** Where a task's work goes back to: its project's own page, else the Bridge's task rail. */
export function harbourHref(projectId?: string | null): string {
	return projectId ? `/projects/${encodeURIComponent(projectId)}` : '/';
}
