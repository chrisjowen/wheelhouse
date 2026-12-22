import type { CloudPairingView } from './cloud';

/**
 * The fleet this ship has joined, as the browser sees it on Fleet → Remotes:
 * the gateway, the fleet (an org on Fleetyard: everyone's own fleet of one, or
 * a company's), the captain's role there, and which features the gateway says
 * this ship may use, with why any are off. It comes from the gateway's fleet
 * document (`GET /v1/fleet`, wheelhouse-cloud docs/protocol.md §6.11), cached
 * here; it is only for showing, never for security: the gateway checks every
 * call again.
 */

/**
 * Fleet's first version, the captain's clean start (2026-12): with Fleet on, it is one page,
 * the Fleet overview, where this computer connects to the Gateway, waits for Fleetyard to
 * approve it, and once connected shows a green light and the fleets the captain is in. Fleets,
 * people and invites are made on Fleetyard. Everything else Fleet had (Comms, People,
 * Firstmates & machines, Knowledge, Events, reviews by the fleet, the team chip) stays in the
 * code, dormant: hidden, and none of its background work running, until it is brought back
 * piece by piece. While this is true, nothing of it shows.
 */
export const FLEET_FIRST_VERSION = true;

/** Where the captain reads how to run a gateway of their own (Fleet's Gateway card). */
export const GATEWAY_SELF_HOST = 'https://github.com/chrisjowen/wheelhouse';

/**
 * Fleetyard's Connect a computer page (`/pair`, its docs/protocol.md §3.7), which signs the
 * captain in with their passkey and gives a one-time pairing key.
 */
export const pairingKeyPage = (gateway: string) => `${gateway}/pair`;

/**
 * Fleet's pages in its first version: Fleet (`/fleet`), where this Mac connects, its crew,
 * remote control and what it shares with its fleets all are; and Alerts (`/fleet/alerts`), what
 * this ship's events tell the fleet (docs/notifications.md).
 */
export const FLEET_FIRST_PAGES: readonly string[] = ['/fleet', '/fleet/alerts'];

/**
 * The tabs of Fleet's side rail: what members' ships sent, what this ship shares with its
 * fleets, and the gateway with the fleets this Mac is in. `?tab=` opens one; `remote` brings
 * Fleet's Remote control card into view.
 */
export const FLEET_TABS = ['events', 'remote', 'share', 'gateway'] as const;
export type FleetTab = (typeof FLEET_TABS)[number];

export const fleetTab = (value: string | null): FleetTab | null =>
	FLEET_TABS.find((t) => t === value) ?? null;

/**
 * Where an address of Fleet's opens, now that Membership, Members and Remote control are one
 * page: Members' (`/fleet/members?fleet=…`, and Fleetyard's way back to it) on that fleet's
 * crew, Remote control's on Fleet's Remote control card, any other on Fleet itself. The query is
 * kept, so a fleet named or Fleetyard's answer still arrives.
 */
export function fleetPageFor(url: URL): string {
	const q = new URLSearchParams(url.search);
	if (url.pathname === '/fleet/remotes' && !q.has('tab')) q.set('tab', 'remote');
	const search = q.toString();
	return search ? `/fleet?${search}` : '/fleet';
}

/**
 *   not-joined  no gateway knows this ship yet (Join pairs it)
 *   joined      paired, and the gateway answered with this ship's fleet
 *   no-fleets   paired with a gateway that has no fleets (an older or self-hosted one):
 *               remote access works as before, with nothing to show here
 *   refused     paired, but the gateway no longer knows or allows this ship: leave and join again
 *   unknown     paired, and the gateway could not be asked yet
 */
export type FleetState = 'not-joined' | 'joined' | 'no-fleets' | 'refused' | 'unknown';

/** Why the gateway says a feature is off (§6.11): the first layer that said no. */
export type FleetReason =
	| 'not_on_this_gateway'
	| 'suspended'
	| 'not_in_plan'
	| 'invite_only'
	| 'off_by_org'
	| 'off_by_team'
	| 'needs_role';

export const FLEET_REASONS: readonly FleetReason[] = [
	'not_on_this_gateway',
	'suspended',
	'not_in_plan',
	'invite_only',
	'off_by_org',
	'off_by_team',
	'needs_role'
];

/**
 * The features Wheelhouse knows, in the order Fleet → Remotes lists them,
 * with the words it uses for each. The gateway's catalogue may hold more; a
 * key not named here is ignored (§6.11).
 */
export const FLEET_FEATURES: readonly { key: string; label: string }[] = [
	{ key: 'remotes', label: 'Reach this ship from anywhere' },
	{ key: 'remotes.sealed', label: 'Sealed remote access' },
	{ key: 'cloud_second_mates', label: 'Cloud second mates' },
	{ key: 'ssh_second_mates', label: 'Second mates on your own SSH host' },
	{ key: 'cloud_firstmate', label: 'Cloud Firstmate' },
	{ key: 'own_cloud_machines', label: 'Machines in your own cloud account' },
	{ key: 'teams', label: 'Teams' },
	{ key: 'knowledge', label: 'Team knowledge and dev portal' },
	{ key: 'knowledge.write', label: 'Crews write team knowledge' },
	{ key: 'reviews', label: 'Reviews between ships' },
	{ key: 'events', label: 'Events' },
	{ key: 'fleet_chat', label: 'Fleet chat' },
	{ key: 'gateway_tools', label: 'Gateway tools' },
	{ key: 'audit', label: 'Fleet audit log' },
	{ key: 'audit.export', label: 'Audit export' },
	{ key: 'sso', label: 'Single sign-on' }
];

/**
 * The features this Wheelhouse does not offer yet, whatever the gateway says. Fleet shows
 * each as "Coming soon", never on and never offered: no second mate on one of your own
 * hosts over SSH, and no cloud Firstmate. A second mate on a cloud machine of its own is
 * Fleet → Firstmates & machines → New cloud machine, and Events is Fleet → Events.
 */
export const FLEET_COMING_SOON: readonly string[] = [
	'ssh_second_mates',
	'cloud_firstmate',
	'own_cloud_machines',
	'reviews',
	'fleet_chat'
];

export const comingSoon = (key: string): boolean => FLEET_COMING_SOON.includes(key);

/** Launching a second mate on one of your own hosts is not offered yet. */
export const MATE_LAUNCH_COMING_SOON =
	'Launching second mates on one of your own hosts is coming soon.';

export interface FleetFeatureView {
	key: string;
	label: string;
	/** This ship may use it: on for the whole fleet, or for some of the captain's teams there. */
	on: boolean;
	reason: FleetReason | null;
	/** Why it is off, in a sentence, or which teams it is on for; null when simply on. */
	note: string | null;
	/** The reason the person who switched it off gave, or the operator's, as the gateway sent it. */
	why: string | null;
}

/** A gateway the captain saved, as Fleet → Remotes lists it. */
export interface FleetGatewayView {
	id: string;
	name: string;
	gateway: string;
	/** The one this ship uses now. */
	active: boolean;
	/** This ship is paired with it: in its fleet when in use, its pairing kept for switching back otherwise. */
	paired: boolean;
}

export interface FleetView {
	schema: 'wheelhouse-fleet.v1';
	state: FleetState;
	/** The gateway's origin: the one this ship is paired with, else the one Join would use. */
	gateway: string;
	/** The gateway is Fleetyard, the default. */
	fleetyard: boolean;
	/** This ship as the gateway knows it. */
	ship: { name: string; fingerprint: string; pairedAt: string } | null;
	fleet: {
		name: string;
		slug: string;
		kind: 'personal' | 'company';
		plan: string;
		/** The captain's role in it: owner, admin, billing or member; null once they are not a member. */
		role: string | null;
		person: string;
		teams: { slug: string; name: string; role: string }[];
		/** The organisation fleets this ship is connected to; null when the gateway doesn't say. */
		shipIn?: string[] | null;
	} | null;
	features: FleetFeatureView[];
	/** When the gateway was last asked, whatever it answered. */
	checkedAt: string | null;
	/** Why the last ask failed: shown with the last answer, which is kept. */
	error: string | null;
	/** The saved gateways, in the captain's order; one is in use. */
	gateways: FleetGatewayView[];
	/** A Join waiting for the captain to approve it on the gateway, or why the last one ended. */
	pairing: CloudPairingView | null;
	/** This page itself came through the gateway. */
	viaRelay: boolean;
	/**
	 * The captain chose the gateway in use (Fleet → Membership). False on a fresh Wheelhouse,
	 * which shows "No gateway set" until one is chosen; absent counts as chosen.
	 */
	gatewaySet?: boolean;
}

/**
 * A fleet a pairing key joined as it connected this Mac: a key from a fleet invite's welcome
 * page on Fleetyard pairs the computer and joins that fleet in one step.
 */
export interface JoinedFleet {
	slug: string;
	name: string;
}

/** A Knowledge card in Fleet's Overview, when the fleet offers the dev portal. */
export interface FleetKnowledgeCard {
	href: string;
	label: string;
	/** Switched off for this ship, with who and why; the card stays, locked. */
	off: FleetFeatureView | null;
}
/**
 * A feature the fleet this ship is in has switched off, with why; null when it is on,
 * or when there is no fleet document to say (not joined, or not asked yet), as before
 * fleets: the gateway checks every call again either way.
 */
export function switchedOff(view: FleetView | null, key: string): FleetFeatureView | null {
	if (view?.state !== 'joined') return null;
	return view.features.find((f) => f.key === key && !f.on) ?? null;
}

/**
 * Fleet's team Knowledge card: it is present when the fleet document has the dev portal
 * (`knowledge`), in a company fleet or wherever it is on for this ship. A switched-off
 * feature stays visible with the reason the fleet gave.
 */
export function fleetKnowledgeCard(view: FleetView | null): FleetKnowledgeCard | null {
	const feature =
		view?.state === 'joined' ? view.features.find((f) => f.key === 'knowledge') : undefined;
	if (!feature || (!feature.on && view?.fleet?.kind !== 'company')) return null;
	return {
		href: '/fleet/knowledge',
		label: 'Knowledge',
		off: switchedOff(view, 'knowledge')
	};
}
