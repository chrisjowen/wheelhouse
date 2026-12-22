import { roleWord, type FleetMachine, type FleetMachines, type FleetPeople } from './fleets';
import { heardSays, prName, type HeardShipEvent, type MemberTask } from './shipevents';

/**
 * Fleet → Members: a fleet's people as a crew roster, each with their ships and what those
 * ships report, from the gateway's people and machines (wheelhouse-cloud docs/protocol.md
 * §6.14). A ship reports whether it is connected, its Wheelhouse version, whether its
 * Firstmate is linked and how many tasks are moving. A ship whose captain shares their work
 * (lib/shipevents.ts) also tells the fleet each task it dispatched, the step each has reached
 * and its PR, screenshots, documents and previews: the member's `current` tasks, and lines of
 * their own in "From their ships". Those lines join what changed between two looks (a ship
 * came online, its tasks moved, it updated) and who joined the fleet and when.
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
	/** Their latest tasks, as their ships told the fleet; empty when they tell none. */
	current: MemberTask[];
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

/** A task their ships told of that has not landed or closed yet. */
export const moving = (t: MemberTask) =>
	t.pr?.state !== 'merged' && t.pr?.state !== 'closed' && t.step !== 'Landed';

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
				tasks: Math.max(p.tasks, (p.current ?? []).filter(moving).length),
				ships,
				machines: Math.max(p.machines, ships.length),
				joinedAt: p.joinedAt,
				you: theirs.some((m) => m.yours),
				current: p.current ?? []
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
	kind: ShipEventKindShown;
	member: { id: string; name: string };
	/** The ship it is about, if it is about one. */
	ship: string | null;
	/** What happened, after the member's (or their ship's) name. */
	says: string;
	/** Where it leads: a PR, a screenshot, a document or a preview. `local` opens only on their computer. */
	link?: { url: string | null; label: string; local: boolean } | null;
}

/** The roster's own changes, then what a member's ships told of their work. */
export type ShipEventKindShown =
	| 'joined'
	| 'ship-joined'
	| 'ship-left'
	| 'online'
	| 'offline'
	| 'tasks'
	| 'updated'
	| 'left'
	| 'task'
	| 'step'
	| 'pr'
	| 'merged'
	| 'closed'
	| 'screenshot'
	| 'document'
	| 'preview';

const SHOWN: Record<HeardShipEvent['kind'], ShipEventKindShown> = {
	'ship.task.dispatched': 'task',
	'ship.task.step': 'step',
	'ship.pr.raised': 'pr',
	'ship.pr.merged': 'merged',
	'ship.pr.closed': 'closed',
	'ship.screenshot.added': 'screenshot',
	'ship.document.added': 'document',
	'ship.preview.ready': 'preview'
};

/** A ship event from the fleet's comms as a line of "From their ships". */
export function heardLine(e: HeardShipEvent): ShipEvent {
	const link = e.pr
		? { url: e.pr.url, label: prName(e.pr), local: false }
		: e.item
			? { url: e.item.url, label: e.item.name, local: e.item.local }
			: null;
	return {
		id: `heard:${e.cursor}`,
		at: e.at,
		kind: SHOWN[e.kind],
		member: e.member,
		ship: e.ship?.name ?? null,
		says: heardSays(e),
		link
	};
}

/**
 * How many of the fleet's tasks landed today (local time), from what members' ships told:
 * null when no ship tells its tasks, so the count says "not reported yet".
 */
export function landedToday(
	crew: CrewMember[],
	heard: HeardShipEvent[],
	now: number
): number | null {
	const told = crew.some((m) => m.current.length) || heard.length > 0;
	if (!told) return null;
	const day = new Date(now).toDateString();
	const today = (at: string | null) => !!at && new Date(at).toDateString() === day;
	const ids = new Set<string>();
	for (const m of crew)
		for (const t of m.current)
			if (t.pr?.state === 'merged' && today(t.at)) ids.add(`${m.id}:${t.task.id}`);
	for (const e of heard)
		if (e.kind === 'ship.pr.merged' && today(e.at)) ids.add(`${e.member.id}:${e.task.id}`);
	return ids.size;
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

/**
 * A change to a fleet's people, asked for in Wheelhouse and done on Fleetyard: inviting someone,
 * cancelling an invite, changing a role or removing someone. Wheelhouse never makes it itself;
 * it opens Fleetyard's hand-off page, which shows exactly what will happen and does it only once
 * the captain confirms with their passkey (wheelhouse-cloud docs/protocol.md §6.14, "Hand-off
 * links"), so a computer's connection alone can't add or take out anyone.
 */
export type Handoff =
	| { action: 'invite'; address: string; role: 'member' | 'manager' }
	| { action: 'cancel'; invite: string }
	| { action: 'role'; person: string; role: 'member' | 'manager' }
	| { action: 'remove'; person: string };

/**
 * Fleetyard's hand-off page for `change` in the fleet `slug`, on `gateway` (its origin), coming
 * back to `back` once done or cancelled; without `back` the captain stays on Fleetyard.
 */
export function handoffLink(
	gateway: string,
	slug: string,
	change: Handoff,
	back: string | null
): string {
	const q = new URLSearchParams();
	if (change.action === 'invite') {
		q.set('address', change.address);
		if (change.role === 'manager') q.set('role', 'manager');
	} else if (change.action === 'cancel') q.set('invite', change.invite);
	else {
		q.set('person', change.person);
		if (change.action === 'role') q.set('role', change.role);
	}
	if (back) q.set('return', back);
	return `${gateway.replace(/\/+$/, '')}/fleets/${encodeURIComponent(slug)}/confirm/${change.action}?${q}`;
}

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Where Fleetyard sends the captain back to: this fleet's crew on Fleet, where Wheelhouse is open.
 * Fleetyard goes back only to this computer (127.0.0.1, localhost or [::1]), so from anywhere
 * else (a relay, a tailnet) there is none and the captain stays on Fleetyard.
 */
export function handoffReturn(here: URL, slug: string): string | null {
	if (!LOOPBACK.has(here.hostname) || here.username) return null;
	return `${here.origin}/fleet?fleet=${encodeURIComponent(slug)}`;
}

const DONE: Record<Handoff['action'], string> = {
	invite: 'Invite sent. It shows under Waiting invites until they accept it.',
	cancel: 'Invite cancelled.',
	role: 'Role changed.',
	remove: 'Removed from the fleet.'
};

/**
 * What Fleetyard said on the way back (`fleetyard=done&action=…`, or `fleetyard=cancelled`), as
 * Members says it; null when the page wasn't opened from Fleetyard.
 */
export function handoffResult(params: URLSearchParams): string | null {
	const got = params.get('fleetyard');
	if (got === 'cancelled') return 'Cancelled on Fleetyard: nothing changed.';
	if (got !== 'done') return null;
	const action = params.get('action') ?? '';
	return Object.hasOwn(DONE, action) ? DONE[action as Handoff['action']] : 'Done on Fleetyard.';
}

/** An invite Fleetyard just made, from the way back: its id and the welcome link to send. */
export interface InviteSent {
	invite: string;
	/** Fleetyard's welcome page for it (`<gateway>/welcome/<invite>`): only the invited can use it. */
	welcome: string;
}

const INVITE_ID = /^[A-Za-z0-9_-]{4,80}$/;
const urlOf = (s: string): URL | null => {
	try {
		return new URL(s);
	} catch {
		return null;
	}
};

/**
 * The invite on the way back from Fleetyard's invite page (`fleetyard=done&action=invite&invite=…
 * &welcome=…`), for Members to show the link to send and how the invite is getting on. The id
 * must be a short token and the link Fleetyard's welcome page for that id, on `gateway` when it
 * is known; otherwise null, and Members says only that the invite was sent.
 */
export function handoffInvite(params: URLSearchParams, gateway?: string | null): InviteSent | null {
	if (params.get('fleetyard') !== 'done' || params.get('action') !== 'invite') return null;
	const invite = params.get('invite') ?? '';
	if (!INVITE_ID.test(invite)) return null;
	const url = urlOf(params.get('welcome') ?? '');
	if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return null;
	if (url.username || url.password || url.pathname !== `/welcome/${invite}`) return null;
	if (gateway && urlOf(gateway)?.origin !== url.origin) return null;
	return { invite, welcome: `${url.origin}${url.pathname}` };
}

/** How an invite is getting on, from the fleet's people: Invited, then Joined, then First mate connected. */
export interface InviteProgress {
	/** They took the invite: it is gone from the waiting ones (and, when it named a login, they are in the fleet). */
	joined: boolean;
	/** Their first mate is connected: a ship of theirs is in the fleet and online. */
	connected: boolean;
	/** Who took it, once found among the people. */
	who: string | null;
	/** The invite named a GitHub login, so the person who took it can be found; not for an email. */
	known: boolean;
}

/**
 * Where the invite `invite`, sent to `address` (as the waiting invites showed it; null when it
 * never showed), has got to. A `@login` is found among the people by their login; an email
 * can't be, so it counts as joined once the invite stops waiting, and its first mate is never
 * seen here.
 */
export function inviteProgress(
	people: FleetPeople,
	invite: string,
	address: string | null
): InviteProgress {
	const waits = (people.waiting ?? []).some((w) => w.id === invite);
	const login = address && !EMAIL.test(address) ? address.replace(/^@/, '').toLowerCase() : null;
	if (!login) return { joined: !waits, connected: false, who: null, known: false };
	const p = waits ? null : people.people.find((x) => x.login?.toLowerCase() === login);
	return {
		joined: !!p,
		connected: !!p && p.online && p.machines >= 1,
		who: p?.name ?? null,
		known: true
	};
}
