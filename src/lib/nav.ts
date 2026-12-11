import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION } from './fleet';

/**
 * The main sections, in the left-hand menu (and a phone's menu drawer), in three groups.
 * Your Ship: Harbor, Firstmate, Crew (only while a crew discussion is open, or on its page:
 * talking to a worker directly is occasional), Second Mates, Ship Decisions, Documents (every
 * task's report, the prototypes and the library), the Logbook and Health. Fleet, while the
 * Fleet plugin is on: Membership (the gateway, connecting this Mac and the fleets it is in),
 * Members (a fleet's people, their ships and what those report), Remote control, and Activity,
 * coming soon. Plugins: each plugin's own page (a nav.page
 * entry), then Plugins (finding and managing them). Settings sits at the menu's foot.
 */

export type SectionKey =
	| 'firstmate'
	| 'crew'
	| 'harbour'
	| 'secondmates'
	| 'decisions'
	| 'documents'
	| 'membership'
	| 'members'
	| 'remote'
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
	{ href: '/fleet', label: 'Membership', needsGateway: false, soon: false },
	{ href: '/fleet/remotes', label: 'Remote control', needsGateway: false, soon: false },
	{ href: '/fleet/people', label: 'People', needsGateway: true, soon: false },
	{ href: '/fleet/machines', label: 'Firstmates & machines', needsGateway: true, soon: false },
	{ href: '/fleet/knowledge', label: 'Knowledge', needsGateway: true, soon: false },
	{ href: '/fleet/events', label: 'Events', needsGateway: true, soon: false }
] as const;

/** What a Fleet page says, in the menu and on the page, before this Mac is connected. */
export const FLEET_LOCKED =
	'Connect this Mac in Fleet → Membership first: every Fleet page works through it.';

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

/**
 * The menu sections a plugin bundled with Wheelhouse can add (its nav.section names one):
 * each drawn from Wheelhouse's own pages, where a built-in section would be.
 */
export const PLUGIN_SECTIONS: Record<string, (pathname: string) => Section[]> = {
	// Fleet: Membership (its overview, and the pages that make or join a fleet), Members, Remote
	// control, and Activity, coming soon.
	'fleet/menu': (pathname) => {
		const at = (p: string) => pathname === p || pathname.startsWith(`${p}/`);
		const remote = at('/fleet/remotes');
		const members = at('/fleet/members');
		return [
			{
				href: '/fleet',
				label: 'Membership',
				key: 'membership',
				group: 'fleet',
				on: !remote && !members && at('/fleet')
			},
			{
				href: '/fleet/members',
				label: 'Members',
				key: 'members',
				group: 'fleet',
				on: members
			},
			{
				href: '/fleet/remotes',
				label: 'Remote control',
				key: 'remote',
				group: 'fleet',
				on: remote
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
	const ship: Section[] = [
		// Every project is on the Harbor, so a project's own pages and a task's are part of it.
		{
			href: '/harbour',
			label: 'Harbor',
			key: 'harbour',
			group: 'ship',
			on: pathname === '/harbour' || under('/projects') || under('/tasks')
		},
		{ href: '/', label: 'Firstmate', key: 'firstmate', group: 'ship', on: pathname === '/' },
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
		{
			href: '/inbox',
			label: 'Ship Decisions',
			key: 'decisions',
			group: 'ship',
			on: pathname === '/inbox'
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

/** The Harbour board, scoped to one project when given: where a task's page goes back to. */
export function harbourHref(projectId?: string | null): string {
	return projectId ? `/harbour?project=${encodeURIComponent(projectId)}` : '/harbour';
}
