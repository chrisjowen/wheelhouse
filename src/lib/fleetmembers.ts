import { roleWord, type FleetMachine, type FleetMachines, type FleetPeople } from './fleets';

/**
 * Fleet → Members: a fleet's people as a crew roster, each with their ships and what those
 * ships report, from the gateway's people and machines (wheelhouse-cloud docs/protocol.md
 * §6.14). A ship reports whether it is connected, its Wheelhouse version, whether its
 * Firstmate is linked and how many tasks are moving: never which tasks, so nothing here names
 * one. "From their ships" is what changed between two looks (a ship came online, its tasks
 * moved, it updated), on top of who joined the fleet and when, from the same answers.
 */

/** One of a member's ships in the fleet. */
export interface CrewShip {
	id: string;
	name: string;
	kind: 'computer' | 'hosted';
	/** The Wheelhouse it runs, as it reports it. */
	version: string | null;
	/** Its Firstmate is linked to the fleet. */
	firstmate: boolean;
	/** Connected now. */
	online: boolean;
	/** `Online`, `Working` or `Offline`. */
	word: string;
	/** Tasks it reports moving; null when it says nothing. */
	tasks: number | null;
	lastSeenAt: string | null;
	since: string | null;
	thisShip: boolean;
}

/** Someone in the fleet, with their ships. */
export interface CrewMember {
	id: string;
	name: string;
	login: string | null;
	/** Fleetyard's role: `owner`, `admin`, `member`, … */
	role: string;
	/** Any of their ships is connected now. */
	online: boolean;
	/** Tasks their ships report moving. */
	tasks: number;
	/** Their ships in the fleet, the one to show first first. */
	ships: CrewShip[];
	/** How many ships Fleetyard counts for them (the machines list may not have them all). */
	machines: number;
	joinedAt: string | null;
	/** It is the captain. */
	you: boolean;
}

/** A role as Members says it: Fleetyard's admin is a Manager. */
export function memberRole(role: string): string {
	return role === 'admin' ? 'Manager' : roleWord(role);
}

/** Owners and managers invite and remove people (on Fleetyard). */
export const managesPeople = (role: string) => role === 'owner' || role === 'admin';

const RANK: Record<string, number> = { owner: 0, admin: 1 };
const seen = (s: CrewShip) => (s.lastSeenAt ? Date.parse(s.lastSeenAt) || 0 : 0);

function ship(m: FleetMachine): CrewShip {
	return {
		id: m.id,
		name: m.name,
		kind: m.kind,
		version: m.agentVersion,
		firstmate: m.firstmateLink,
		online: m.status.tone !== 'off',
		word: m.status.word,
		tasks: m.status.tasks,
		lastSeenAt: m.lastSeenAt,
		since: m.since,
		thisShip: m.thisShip
	};
}

/**
 * The roster: everyone in the fleet with their ships (online first, then the one seen last),
 * the captain first, then owners, managers and everyone else, each by name.
 */
export function crewOf(people: FleetPeople, machines: FleetMachines | null): CrewMember[] {
	const all = machines?.machines ?? [];
	return people.people
		.map((p) => {
			const theirs = all.filter((m) => m.owner.id === p.id);
			const ships = theirs
				.map(ship)
				.sort((a, b) => Number(b.online) - Number(a.online) || seen(b) - seen(a));
			return {
				id: p.id,
				name: p.name,
				login: p.login,
				role: p.role,
				online: p.online,
				tasks: p.tasks,
				ships,
				machines: Math.max(p.machines, ships.length),
				joinedAt: p.joinedAt,
				you: theirs.some((m) => m.yours)
			};
		})
		.sort(
			(a, b) =>
				Number(b.you) - Number(a.you) ||
				(RANK[a.role] ?? 2) - (RANK[b.role] ?? 2) ||
				a.name.localeCompare(b.name)
		);
}

/** The counts across the top. */
export function crewGlance(crew: CrewMember[]) {
	const ships = crew.flatMap((m) => m.ships);
	return {
		members: crew.length,
		shipsOnline: ships.filter((s) => s.online).length,
		ships: ships.length,
		tasks: crew.reduce((n, m) => n + m.tasks, 0)
	};
}

/** When a member's ships were last seen, for one that is offline. */
export function lastSeen(m: CrewMember): string | null {
	const at = m.ships.map((s) => s.lastSeenAt).filter((s): s is string => !!s);
	return at.sort().at(-1) ?? null;
}

/** One thing from a member's ships, for "From their ships". */
export interface ShipEvent {
	id: string;
	at: string;
	kind:
		'joined' | 'ship-joined' | 'ship-left' | 'online' | 'offline' | 'tasks' | 'updated' | 'left';
	member: { id: string; name: string };
	/** The ship it is about, if it is about one. */
	ship: string | null;
	/** What happened, after the member's (or their ship's) name. */
	says: string;
}

const first = (name: string) => name.split(/\s+/)[0] || name;

/** Who an event is about, as its line starts: "Priya", or "Priya’s ship". */
export const eventWho = (e: ShipEvent) =>
	e.ship ? `${first(e.member.name)}’s ship` : e.member.name;

const tasksSay = (n: number, was: number) =>
	n === 0
		? `has no tasks moving now (was ${was})`
		: `has ${n} ${n === 1 ? 'task' : 'tasks'} moving (was ${was})`;

/**
 * What the fleet's answers already tell, newest first: who joined it and when, and when each
 * ship joined it. At most `max`.
 */
export function crewHistory(crew: CrewMember[], max = 12): ShipEvent[] {
	const events: ShipEvent[] = [];
	for (const m of crew) {
		const member = { id: m.id, name: m.name };
		if (m.joinedAt)
			events.push({
				id: `joined:${m.id}`,
				at: m.joinedAt,
				kind: 'joined',
				member,
				ship: null,
				says: 'joined the fleet'
			});
		for (const s of m.ships)
			if (s.since)
				events.push({
					id: `ship-joined:${s.id}`,
					at: s.since,
					kind: 'ship-joined',
					member,
					ship: s.name,
					says: 'joined the fleet'
				});
	}
	return events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, max);
}

/**
 * What changed between two looks at the roster, as events at `at`: people who joined or left,
 * ships that joined or left the fleet, came online or went offline, moved tasks or updated.
 */
export function crewChanges(before: CrewMember[], after: CrewMember[], at: string): ShipEvent[] {
	const events: ShipEvent[] = [];
	const add = (
		kind: ShipEvent['kind'],
		member: CrewMember,
		shipName: string | null,
		says: string,
		key: string
	) =>
		events.push({
			id: `${kind}:${key}:${at}`,
			at,
			kind,
			member: { id: member.id, name: member.name },
			ship: shipName,
			says
		});
	const was = new Map(before.map((m) => [m.id, m]));
	const now = new Set(after.map((m) => m.id));
	for (const m of after) {
		const old = was.get(m.id);
		if (!old) {
			add('joined', m, null, 'joined the fleet', m.id);
			continue;
		}
		const oldShips = new Map(old.ships.map((s) => [s.id, s]));
		for (const s of m.ships) {
			const o = oldShips.get(s.id);
			if (!o) {
				add('ship-joined', m, s.name, 'joined the fleet', s.id);
				continue;
			}
			if (o.online !== s.online)
				add(
					s.online ? 'online' : 'offline',
					m,
					s.name,
					s.online ? 'came online' : 'went offline',
					s.id
				);
			if (s.version && o.version && s.version !== o.version)
				add('updated', m, s.name, `updated to Wheelhouse ${s.version}`, s.id);
			if (s.tasks !== null && o.tasks !== null && s.tasks !== o.tasks)
				add('tasks', m, s.name, tasksSay(s.tasks, o.tasks), s.id);
		}
		const ids = new Set(m.ships.map((s) => s.id));
		for (const o of old.ships)
			if (!ids.has(o.id)) add('ship-left', m, o.name, 'left the fleet', o.id);
	}
	for (const old of before) if (!now.has(old.id)) add('left', old, null, 'left the fleet', old.id);
	return events;
}

/** An invite's address as Fleetyard takes it: an email, or a GitHub login with its `@`. */
export type InviteAddress =
	{ ok: true; kind: 'email' | 'github'; address: string } | { ok: false; why: string };

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const LOGIN = /^@[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;

/**
 * Check an address typed to invite: an email, or `@login`. Someone in the fleet already, or
 * with an invite waiting, is refused.
 */
export function inviteAddress(
	typed: string,
	crew: CrewMember[],
	waiting: { address: string | null }[]
): InviteAddress {
	const s = typed.trim();
	if (!s) return { ok: false, why: 'Type an email address or a GitHub login.' };
	const kind = EMAIL.test(s) ? 'email' : LOGIN.test(s) ? 'github' : null;
	if (!kind)
		return {
			ok: false,
			why: s.includes('@')
				? 'That is not an email address or a GitHub login (like @octocat).'
				: 'A GitHub login starts with @, like @octocat.'
		};
	const key = s.toLowerCase();
	if (kind === 'github' && crew.some((m) => m.login && `@${m.login.toLowerCase()}` === key))
		return { ok: false, why: `${s} is in the fleet already.` };
	if (
		waiting.some((w) => {
			const a = w.address?.toLowerCase();
			return a === key || (kind === 'github' && a === key.slice(1));
		})
	)
		return { ok: false, why: `${s} has an invite waiting already.` };
	return { ok: true, kind, address: s };
}
