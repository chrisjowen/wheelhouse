import type { MemberTask } from './shipevents';

/**
 * The captain's fleets, as the Fleet plugin shows them: which fleets they are in and
 * whether this Mac is in each, the invites waiting for them, a fleet's people and its
 * machines with their Firstmates. They come from the gateway's fleets API
 * (`GATEWAY/v1/fleets`, wheelhouse-cloud docs/protocol.md §6.14), asked through this
 * Mac's pairing (the Fleet plugin's `cloud` capability); nothing is kept but the
 * fleet the captain is looking at, in a cookie. What an owner or admin does to other
 * people (invites beyond the first, roles, someone else's machine, cloud and event
 * policy) stays on Fleetyard: each answer carries `manage`, that page, to link to.
 */

/** A fleet the captain is in. */
export interface FleetEntry {
	id: string;
	slug: string;
	name: string;
	/** `company` for a team fleet; `personal` for the gateway's fleet of one, never shown (teamFleetsOf). */
	kind: 'company' | 'personal';
	role: string;
	/** This Mac is in it. */
	thisShip: boolean;
	/** Its page on Fleetyard. */
	manage: string | null;
	/** Fleetyard's review loop is on for the captain here (lib/reviewrequests.ts). */
	reviewLoop?: boolean;
}

/** An invite waiting for the captain by their verified email or GitHub login. */
export interface FleetInviteWaiting {
	id: string;
	fleet: { slug: string; name: string };
	role: string;
	inviter: string | null;
	expiresAt: string | null;
}

/** `GET /v1/fleets`. */
export interface FleetsList {
	ship: { id: string; name: string; kind: 'computer' | 'hosted' };
	fleets: FleetEntry[];
	waiting: FleetInviteWaiting[];
	/** Whether the captain may make a team fleet (`personal`, the gateway's "Just me", is never offered). */
	canCreate: { team: boolean; personal: boolean };
	/** Fleetyard's console, where team settings, people and permissions are kept. */
	console: string | null;
}

/** A fleet as an answer names it. */
export interface FleetRef {
	id: string;
	slug: string;
	name: string;
	kind: 'company' | 'personal';
	role: string;
}

export interface FleetPerson {
	id: string;
	name: string;
	login: string | null;
	role: string;
	joinedAt: string | null;
	/** Any of their machines in the fleet is connected now. */
	online: boolean;
	machines: number;
	/** Firstmate tasks those machines report moving. */
	tasks: number;
	/**
	 * Their latest tasks as their ships told the fleet (lib/shipevents.ts), latest activity
	 * first; empty when their ships tell none, or the gateway doesn't pass them on.
	 */
	current?: MemberTask[];
}

/** An invite waiting to be used, for the fleet's owners and admins: never its link. */
export interface FleetInviteOut {
	id: string;
	kind: string;
	address: string | null;
	role: string;
	createdAt: string | null;
	expiresAt: string | null;
}

/** `GET /v1/fleets/<slug>/people`. */
export interface FleetPeople {
	fleet: FleetRef;
	people: FleetPerson[];
	/** Only for owners and admins; null for everyone else. */
	waiting: FleetInviteOut[] | null;
	manage: string | null;
}

/** How a machine is now: words and a tone, never what it is doing. */
export interface MachineStatus {
	word: string;
	tone: 'good' | 'work' | 'off';
	tasks: number | null;
}

/** A machine in a fleet: a computer and its Firstmate link as one. */
export interface FleetMachine {
	id: string;
	/** Every identity it has (the computer's, its Firstmate link's): any of them names it. */
	ids: string[];
	name: string;
	kind: 'computer' | 'hosted';
	platform: string | null;
	agentVersion: string | null;
	/** It has a Firstmate link. */
	firstmateLink: boolean;
	owner: { id: string; name: string; login: string | null };
	yours: boolean;
	/** It is this Mac. */
	thisShip: boolean;
	status: MachineStatus;
	lastSeenAt: string | null;
	/** In the fleet since. */
	since: string | null;
}

/** `GET /v1/fleets/<slug>/machines`. */
export interface FleetMachines {
	fleet: FleetRef;
	machines: FleetMachine[];
	/** The captain's own machines not in it (an organisation fleet only). */
	yoursOutside: FleetMachine[];
	manage: string | null;
}

/** `POST /v1/fleets/invite`: what an invite is for, without using it. */
export interface FleetInviteLookup {
	fleet: { slug: string; name: string };
	role: string;
	inviter: string | null;
	expiresAt: string | null;
	/** The captain is in that fleet already. */
	already: boolean;
}

/** `POST /v1/fleets`: the fleet made, and who was mailed an invite. */
export interface FleetMade {
	fleet: FleetRef;
	invited: { address: string; mailed: boolean }[];
	manage: string | null;
}

/** `POST /v1/fleets/join`. */
export interface FleetJoined {
	fleet: FleetRef;
	already: boolean;
	manage: string | null;
}

/** `POST /v1/fleets/<slug>/machines/<id>/remove|connect`. */
export interface FleetMachineChanged {
	fleet: FleetRef;
	machine: FleetMachine & { inFleet: boolean };
}

/** Who may launch a cloud machine for a fleet, as its cloud policy on Fleetyard says. */
export type LaunchWho = 'everyone' | 'admins' | 'owners';

/** One of the captain's cloud machines in a fleet: never its keys, its address or how to reach it. */
export interface CloudMachine {
	id: string;
	name: string;
	size: string;
	region: string;
	crew: 'firstmate' | 'second-mate';
	/** Fleetyard's state: provisioning, starting, running, stopping, stopped, deleting, deleted or failed. */
	state: string;
	reachable: boolean;
	/** Deleted, not stopped, once it goes idle. */
	ephemeral: boolean;
	/** The fleet it was launched for, by its slug; null for one from before. */
	launchedFor: string | null;
	createdAt: number | null;
	runningSince: number | null;
	stopReason: string | null;
}

/** `GET /v1/fleets/<slug>/cloud`: the fleet's cloud policy, and the captain's cloud machines in it. */
export interface FleetCloud {
	fleet: FleetRef;
	policy: {
		on: boolean;
		who: LaunchWho;
		capCents: number | null;
		spentCents: number;
		ephemeralDefault: boolean;
	};
	/** The captain may launch one for this fleet now; otherwise `why` says why not. */
	canLaunch: boolean;
	why: string | null;
	machines: CloudMachine[];
	/** The fleet's Permissions page on Fleetyard, where an owner or admin sets the policy. */
	manage: string | null;
}

/** `POST /v1/fleets/<slug>/cloud/<id>/ephemeral|delete`. */
export interface CloudMachineChanged {
	fleet: FleetRef;
	machine: CloudMachine;
}

/** Where a source's events reach the captain: Firstmate, the morning brief, or not at all. */
export type EventRoute = 'firstmate' | 'brief' | 'off';

/** `GET /v1/fleets/<slug>/events`: the fleet's sources and latest events, and the captain's routes. */
export interface FleetEvents {
	fleet: FleetRef;
	/** The fleet takes events; otherwise `why` says why not. */
	on: boolean;
	why: string | null;
	/** Fleetyard delivers events to ships yet; until it does, the routes are kept for when it will. */
	delivering: boolean;
	sources: { id: string; name: string; preset: string; paused: boolean; route: EventRoute }[];
	feed: {
		id: string;
		at: number;
		source: { id: string; name: string };
		kind: string;
		outcome: string;
		route: EventRoute;
	}[];
	/** The fleet's Permissions page on Fleetyard, where its sources and their secrets are set. */
	manage: string | null;
}

/** Who may launch, in words. */
export const launchWho = (who: LaunchWho) =>
	who === 'everyone'
		? 'Everyone in the fleet'
		: who === 'admins'
			? 'Owners and admins'
			: 'Owners only';

/** Cents as dollars: `$12`, or `$12.50`. */
export const dollars = (cents: number) =>
	`$${(cents / 100).toFixed(cents % 100 ? 2 : 0).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}`;

/** An answer, or why there is none: the gateway's code (`not_yours`, …) and its Fleetyard page, if any. */
export type FleetsResult<T> =
	| { ok: true; value: T }
	| { ok: false; status: number; code: string | null; message: string; manage: string | null };

/** What the Fleet pages and the header chip know of the captain's fleets. */
export interface FleetsView {
	/** This Mac is paired with a gateway. */
	paired: boolean;
	/** The fleets answer; null when this Mac is not paired, or the gateway has no fleets API. */
	list: FleetsList | null;
	/** Why the fleets could not be read, when they could not. */
	error: string | null;
	/** The fleet selected: the one the captain chose, else the one this Mac is in; null for none. */
	current: FleetEntry | null;
}

/**
 * The cookie that keeps the fleet the captain selected (its slug), or `NO_FLEET`: the one
 * fleet every page, the chat's `@` mentions, alerts and ship events use.
 */
export const FLEET_COOKIE = 'wh-fleet';

/** The fleet cookie's value when the captain selected no fleet: never a slug, which starts with a letter or digit. */
export const NO_FLEET = '-';

/**
 * The fleets Wheelhouse shows: team fleets only. There is no personal fleet ("Just me"):
 * the captain is in a fleet or in none, even where the gateway still keeps one for them.
 */
export const teamFleetsOf = (list: FleetsList): FleetsList => ({
	...list,
	fleets: list.fleets.filter((f) => f.kind === 'company'),
	canCreate: { ...list.canCreate, personal: false }
});

/**
 * The fleet selected: none when the captain chose none (`wanted` is `NO_FLEET`), else the
 * one chosen (`wanted`, from the cookie) while the captain is still in it, else the fleet
 * document's (`fallback`), else the first this Mac is in, else the first.
 */
export function chooseFleet(
	fleets: FleetEntry[],
	wanted: string | null | undefined,
	fallback?: string | null
): FleetEntry | null {
	if (wanted === NO_FLEET) return null;
	const by = (slug: string | null | undefined) =>
		slug ? (fleets.find((f) => f.slug === slug) ?? null) : null;
	return by(wanted) ?? by(fallback) ?? fleets.find((f) => f.thisShip) ?? fleets[0] ?? null;
}

/** This Mac was taken out of the fleet (by the captain, or an owner or admin on Fleetyard). */
export const accessRemoved = (f: FleetEntry | null): boolean =>
	!!f && f.kind === 'company' && !f.thisShip;

/** A role as the pages say it. */
export const roleWord = (role: string) =>
	role ? role.charAt(0).toUpperCase() + role.slice(1) : 'Member';

/** A fleet's address as a slug: lower-case letters, digits and dashes, from its name. */
export function slugFromName(name: string): string {
	return name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[̀-ͯ]/g, '')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/, '');
}

/** Two letters for a face: the first of the first two words. */
export const initials = (name: string) =>
	name
		.split(/\s+/)
		.filter(Boolean)
		.slice(0, 2)
		.map((w) => w[0]!.toUpperCase())
		.join('') || '?';

/** The fleets a machine of the captain's is in, for its chips (this Mac's, from the fleets answer). */
export const shipFleets = (list: FleetsList | null): FleetEntry[] =>
	list?.fleets.filter((f) => f.thisShip) ?? [];
