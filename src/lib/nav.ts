import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION } from './fleet';

/**
 * The main sections, in the left menu (and across the header on a narrow screen, where
 * there is no room for the menu): Firstmate, Crew (only while a crew discussion is open,
 * or on its page: talking to a worker directly is occasional), Harbour, Decisions, Documents
 * (every task's report, the prototypes and the library), Fleet (the Fleet plugin's menu
 * section, while it is on: everything beyond this computer, with its own pages under it),
 * Health (what is running now, and Soundings' health check), the Logbook and Plugins
 * (finding plugins in the registries to install), then each plugin's own page (a
 * nav.page entry). Each section's own pages sit in a row at its top, so the menu lists only
 * the sections, but for Fleet, whose pages are listed under it.
 */

export type SectionKey =
	| 'firstmate'
	| 'crew'
	| 'harbour'
	| 'decisions'
	| 'documents'
	| 'fleet'
	| 'health'
	| 'logbook'
	| 'plugins';

export interface Section {
	href: string;
	label: string;
	/** A built-in section, else null for a plugin's page. */
	key: SectionKey | null;
	/** The page you are on belongs to it. */
	on: boolean;
	/** A plugin page's own menu icon (a same-origin path), else it shows the generic one. */
	icon?: string;
	/** A plugin page's own count to show beside it (its contribution's badge), if any. */
	badge?: number | null;
	/** Its own pages, listed under it in the menu (Fleet's). */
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
	{ href: '/fleet', label: 'Overview', needsGateway: false, soon: false },
	{ href: '/fleet/remotes', label: 'Remotes', needsGateway: false, soon: false },
	{ href: '/fleet/people', label: 'People', needsGateway: true, soon: false },
	{ href: '/fleet/machines', label: 'Firstmates & machines', needsGateway: true, soon: false },
	{ href: '/fleet/knowledge', label: 'Knowledge', needsGateway: true, soon: false },
	{ href: '/fleet/events', label: 'Events', needsGateway: true, soon: false }
] as const;

/** What a Fleet page says, in the menu and on the page, before this Mac is connected. */
export const FLEET_LOCKED =
	'Connect this Mac in Fleet → Overview first: every Fleet page works through it.';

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
export const PLUGIN_SECTIONS: Record<
	string,
	(pathname: string, fleetJoined: boolean) => Section & { key: SectionKey }
> = {
	// Fleet gathers what reaches beyond this computer, each its own page in the menu under it;
	// in its first version, the Fleet overview and Remotes.
	'fleet/menu': (pathname, fleetJoined) => ({
		href: '/fleet',
		label: 'Fleet',
		key: 'fleet',
		on: pathname === '/fleet' || pathname.startsWith('/fleet/'),
		children: fleetPages(pathname, fleetJoined)
	})
};

export function mainSections(
	pathname: string,
	pluginPages: { href: string; label: string; icon?: string; badge?: number | null }[] = [],
	/** How many crew discussions are open. */
	discussions = 0,
	/** This ship has joined a fleet through a gateway, which Fleet's other pages reach through. */
	fleetJoined = false,
	/** The menu sections of the bundled plugins that are on (PLUGIN_SECTIONS names). */
	pluginSections: string[] = []
): Section[] {
	const under = (p: string) => pathname.startsWith(`${p}/`);
	const fleet = pluginSections.includes('fleet/menu')
		? PLUGIN_SECTIONS['fleet/menu'](pathname, fleetJoined)
		: null;
	const built: Section[] = [
		{ href: '/', label: 'Firstmate', key: 'firstmate', on: pathname === '/' },
		...(discussions || pathname === '/crew'
			? [{ href: '/crew', label: 'Crew', key: 'crew' as const, on: pathname === '/crew' }]
			: []),
		// Every project is on the Harbour, so a project's own pages and a task's are part of it.
		{
			href: '/harbour',
			label: 'Harbour',
			key: 'harbour',
			on:
				pathname === '/harbour' ||
				pathname === '/second-mates' ||
				under('/projects') ||
				under('/tasks')
		},
		{ href: '/inbox', label: 'Decisions', key: 'decisions', on: pathname === '/inbox' },
		// Every task's report, the prototypes, and the library; each document's page is part of it.
		{
			href: '/documents',
			label: 'Documents',
			key: 'documents',
			on:
				pathname === '/documents' || under('/records') || under('/library') || under('/prototypes')
		},
		// The Fleet plugin's section, while it is on.
		...(fleet ? [fleet] : []),
		// What is running on this computer now, and Soundings' health check of it and of Wheelhouse.
		{ href: '/health', label: 'Health', key: 'health', on: pathname === '/health' },
		{ href: '/headroom', label: 'Logbook', key: 'logbook', on: LOGBOOK.includes(pathname) },
		// The marketplace; a plugin's own pages (under /plugins/<id>/) are its own menu entries.
		{ href: '/plugins', label: 'Plugins', key: 'plugins', on: pathname === '/plugins' }
	];
	return [...built, ...pluginPages.map((p) => ({ ...p, key: null, on: pathname === p.href }))];
}

/** The Harbour board, scoped to one project when given: where a task's page goes back to. */
export function harbourHref(projectId?: string | null): string {
	return projectId ? `/harbour?project=${encodeURIComponent(projectId)}` : '/harbour';
}
