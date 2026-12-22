import { createHash, randomBytes } from 'node:crypto';
import type {
	CloudMachine,
	CloudMachineChanged,
	EventRoute,
	FleetCloud,
	FleetEntry,
	FleetEvents,
	FleetInviteLookup,
	FleetInviteOut,
	FleetInviteWaiting,
	FleetJoined,
	FleetMachine,
	FleetMachineChanged,
	FleetMachines,
	FleetMade,
	FleetPeople,
	FleetPerson,
	FleetRef,
	FleetsList,
	FleetsResult
} from '../../fleets';
import {
	parseChannelChanged,
	parseChannelMade,
	parseCommsAsk,
	parseCommsHistory,
	parseCommsPage,
	parseCommsPosted,
	parseCommsRead,
	parseCommsReview,
	parseCommsReviewState,
	parseCommsSnapshot,
	parseCommsVerdict,
	parseHeadsDown,
	parsePostChanged
} from './comms';
import type { FleetSync } from './fleet';
import { parseMemberTasks } from '../../shipevents';
import { parseCounts, parseLists, parseRequestAnswer } from '../../reviewrequests';
import { b64u, fleetsSig, type DeviceKey } from './protocol';
import type { CloudSettings } from './settings';

/**
 * The captain's fleets through this Mac's pairing (wheelhouse-cloud docs/protocol.md
 * §6.14): `GATEWAY/v1/fleets`, each request signed with the device key over its
 * method, path with query and body, as a dev portal request is, under its own
 * context. The gateway acts for the ship's person, within their role in each fleet.
 * It is the Fleet plugin's `cloud` capability: Wheelhouse holds the key and signs,
 * and the plugin never sees it.
 *
 * A change (any POST) is sent only when the captain asked for it in their own browser
 * session (the route checks; protocol.md §6.14 MUST), never for an agent or a crew:
 * a provider's `ctx.cloud.fleets` reads only. The one exception is the captain's own
 * standing word: a project they opted in asks the fleet to review its PRs, and a PR they
 * put to the fleet says when it merges or closes (cloud/fleet-reviews.ts), as §6.14
 * allows for `…/comms/reviews*`. And one post is an agent's: the captain's Firstmate
 * answers a review the captain asked it for with its verdict (`…/comms/<topic>/verdict`,
 * cloud/mate-reviews.ts), once per ask. After a change the fleet document is
 * asked for again, so the menu, the chip and the knowledge follow at once.
 */

export const FLEETS_SCHEMA = 'fleetyard-fleets.v1';

/** A body sent, at most (the gateway takes 16 KB). */
const MAX_REQUEST = 16 * 1024;
/** An answer is a few dozen kilobytes; a big fleet's machines, at most this. */
const MAX_BODY = 1024 * 1024;
const TIMEOUT_MS = 10_000;

/**
 * The requests §6.14 has, and no other: the list, making a fleet, an invite looked up
 * or used, a fleet's people and machines, one of the captain's machines taken out of a
 * fleet or put back, the fleet's cloud policy with the captain's cloud machines in it
 * (one switched ephemeral or deleted), its events with where each source reaches
 * the captain, and its comms: catching up from a cursor, a snapshot, a message, a read,
 * Heads down, a PR of the captain's put to the fleet for review and where it is, their
 * first mate sent to review a PR, and its verdict; what this ship's work did, sent to
 * the fleet's comms (docs/events.md, "Ships sending events"); and the captain's fleet
 * notifications: read from a seq, sent, Sent lately, one's state changed, and Clear
 * (docs/notifications.md); crew chat (the crew chat contract): a topic's history, a channel
 * made, renamed, archived or unarchived, and a message edited or deleted; the captain's
 * requests for feedback on a live preview: asked, read, extended or a reviewer removed,
 * closed, and a reviewer's verdict; and the review loop's requests (lib/reviewrequests.ts):
 * asked, listed, counted, accepted or declined, the first pass, the verdict, applied and closed.
 */
const PATHS: { method: 'GET' | 'POST'; pattern: RegExp }[] = [
	{ method: 'GET', pattern: /^\/v1\/fleets$/ },
	{ method: 'POST', pattern: /^\/v1\/fleets$/ },
	{ method: 'POST', pattern: /^\/v1\/fleets\/(?:invite|join)$/ },
	{ method: 'GET', pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/(?:people|machines)$/ },
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/machines\/[0-9a-f-]{36}\/(?:remove|connect)$/
	},
	{ method: 'GET', pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/(?:cloud|events)$/ },
	{
		method: 'POST',
		pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/cloud\/[0-9a-f-]{36}\/(?:ephemeral|delete)$/
	},
	{ method: 'POST', pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/events\/routes$/ },
	{
		method: 'GET',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms(?:\?after=\d{1,15}(?:&limit=\d{1,3})?)?$/
	},
	{ method: 'GET', pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms\/snapshot$/ },
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms(?:\/read|\/heads-down|\/reviews|\/reviews\/state|\/ships)?$/
	},
	{
		method: 'POST',
		pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms\/[0-9a-f-]{36}\/(?:ask|verdict)$/
	},
	{
		method: 'GET',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms\/history\?topic=[A-Za-z0-9_-]{1,64}(?:&before=\d{1,15})?(?:&limit=\d{1,3})?$/
	},
	{
		method: 'POST',
		pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms\/(?:channels|edit|delete)$/
	},
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/comms\/[A-Za-z0-9_-]{1,64}\/(?:rename|archive)$/
	},
	{
		method: 'GET',
		pattern: /^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/notifications(?:\?after=\d{1,15}|\/sent)?$/
	},
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/notifications(?:\/clear|\/[A-Za-z0-9_:-]{4,80}\/state)?$/
	},
	{
		method: 'GET',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/preview-reviews(?:\/prv_[A-Za-z0-9]{4,40})?$/
	},
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/preview-reviews(?:\/prv_[A-Za-z0-9]{4,40}(?:\/close|\/verdict)?)?$/
	},
	{
		method: 'GET',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/review-requests(?:\/rrq_[a-z0-9]{8,32}|\/counts\?days=(?:\d{1,3}|all))?$/
	},
	{
		method: 'POST',
		pattern:
			/^\/v1\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/review-requests(?:\/rrq_[a-z0-9]{8,32}\/(?:accept|decline|first-pass|verdict|applied|close))?$/
	}
];

/** Whether `method path` is one of §6.14's requests. */
export const fleetsRequest = (method: string, path: string): method is 'GET' | 'POST' =>
	PATHS.some((p) => p.method === method && p.pattern.test(path));

/** What the gateway answered, as it came: its body, or why there is none. */
export type FleetsAnswer =
	| { ok: true; status: number; value: unknown }
	| { ok: false; status: number; code: string | null; message: string; manage: string | null };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One line of text from the gateway as it may be shown: no control characters, at most `max` long. */
function line(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
	return s ? s.replace(/\s+/g, ' ').slice(0, max) : null;
}

/** An address a page may link to: http or https only. */
function href(v: unknown): string | null {
	const s = line(v, 2000);
	const u = s ? URL.parse(s) : null;
	return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
}

/**
 * A time as the pages take it, an ISO string: Fleetyard sends milliseconds since the epoch
 * (its database's numbers, sometimes as digits), and an ISO string is kept as it is.
 */
function stamp(v: unknown): string | null {
	const n =
		typeof v === 'number' ? v : typeof v === 'string' && /^\d{9,16}$/.test(v) ? Number(v) : NaN;
	if (Number.isFinite(n) && n > 0) {
		const d = new Date(n < 1e12 ? n * 1000 : n);
		return Number.isNaN(d.getTime()) ? null : d.toISOString();
	}
	const s = line(v, 40);
	return s && !Number.isNaN(Date.parse(s)) ? s : null;
}

const count = (v: unknown) =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0;

const list = <T>(v: unknown, max: number, each: (x: unknown) => T | null): T[] =>
	Array.isArray(v)
		? v
				.slice(0, max)
				.map(each)
				.filter((x): x is T => x !== null)
		: [];

const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const ID = /^[0-9a-f-]{36}$/;

function fleetRef(v: unknown): FleetRef | null {
	if (!isObj(v)) return null;
	const slug = line(v.slug, 64);
	if (!slug || !SLUG.test(slug)) return null;
	return {
		id: line(v.id, 64) ?? '',
		slug,
		name: line(v.name, 80) ?? slug,
		kind: v.kind === 'personal' ? 'personal' : 'company',
		role: line(v.role, 20) ?? 'member'
	};
}

function fleetEntry(v: unknown): FleetEntry | null {
	const ref = fleetRef(v);
	if (!ref || !isObj(v)) return null;
	return {
		...ref,
		thisShip: ref.kind === 'personal' || v.thisShip === true,
		manage: href(v.manage),
		// The review loop is on for the captain in this fleet (Fleetyard's switch and fleet chat).
		...(v.reviewLoop === true ? { reviewLoop: true } : {})
	};
}

function slugName(v: unknown): { slug: string; name: string } | null {
	if (!isObj(v)) return null;
	const slug = line(v.slug, 64);
	return slug ? { slug, name: line(v.name, 80) ?? slug } : null;
}

function waiting(v: unknown): FleetInviteWaiting | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	const fleet = slugName(v.fleet);
	if (!id || !fleet) return null;
	return {
		id,
		fleet,
		role: line(v.role, 20) ?? 'member',
		inviter: line(v.inviter, 80),
		expiresAt: stamp(v.expiresAt)
	};
}

/** `GET /v1/fleets`, checked and trimmed. */
export function parseFleetsList(v: unknown): FleetsList | null {
	if (!isObj(v) || v.schema !== FLEETS_SCHEMA || !isObj(v.ship) || !Array.isArray(v.fleets))
		return null;
	const shipId = line(v.ship.id, 64);
	if (!shipId) return null;
	const can = isObj(v.canCreate) ? v.canCreate : {};
	return {
		ship: {
			id: shipId,
			name: line(v.ship.name, 80) ?? '',
			kind: v.ship.kind === 'hosted' ? 'hosted' : 'computer'
		},
		fleets: list(v.fleets, 64, fleetEntry),
		waiting: list(v.waiting, 64, waiting),
		canCreate: { team: can.team === true, personal: can.personal === true },
		console: href(v.console)
	};
}

function person(v: unknown): FleetPerson | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id) return null;
	return {
		id,
		name: line(v.name, 80) ?? line(v.login, 64) ?? 'Someone',
		login: line(v.login, 64),
		role: line(v.role, 20) ?? 'member',
		joinedAt: stamp(v.joinedAt),
		online: v.online === true,
		machines: count(v.machines),
		tasks: count(v.tasks),
		current: parseMemberTasks(v.current)
	};
}

function inviteOut(v: unknown): FleetInviteOut | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id) return null;
	return {
		id,
		kind: line(v.kind, 20) ?? 'person',
		address: line(v.address, 200),
		role: line(v.role, 20) ?? 'member',
		createdAt: stamp(v.createdAt),
		expiresAt: stamp(v.expiresAt)
	};
}

/** `POST /v1/fleets/<slug>/comms/ships`: how many of the events the gateway took. */
export function parseShipsSent(v: unknown): { accepted: number } | null {
	if (!isObj(v)) return null;
	return { accepted: count(v.accepted) };
}

/** `GET /v1/fleets/<slug>/people`, checked and trimmed. */
export function parseFleetPeople(v: unknown): FleetPeople | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	if (!fleet || !Array.isArray(v.people)) return null;
	return {
		fleet,
		people: list(v.people, 500, person),
		waiting: Array.isArray(v.waiting) ? list(v.waiting, 200, inviteOut) : null,
		manage: href(v.manage)
	};
}

function machine(v: unknown): FleetMachine | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id || !isObj(v.owner)) return null;
	const s = isObj(v.status) ? v.status : {};
	const tone = s.tone === 'good' || s.tone === 'work' ? s.tone : 'off';
	const ids = list(v.ids, 8, (x) => {
		const i = line(x, 64);
		return i && ID.test(i) ? i : null;
	});
	return {
		id,
		ids: ids.length ? ids : [id],
		name: line(v.name, 80) ?? 'A machine',
		kind: v.kind === 'hosted' ? 'hosted' : 'computer',
		platform: line(v.platform, 40),
		agentVersion: line(v.agentVersion, 40),
		firstmateLink: v.firstmateLink === true,
		owner: {
			id: line(v.owner.id, 64) ?? '',
			name: line(v.owner.name, 80) ?? line(v.owner.login, 64) ?? 'Someone',
			login: line(v.owner.login, 64)
		},
		yours: v.yours === true,
		thisShip: v.thisShip === true,
		status: {
			word: line(s.word, 30) ?? (tone === 'off' ? 'Offline' : 'Online'),
			tone,
			tasks: typeof s.tasks === 'number' ? count(s.tasks) : null
		},
		lastSeenAt: stamp(v.lastSeenAt),
		since: stamp(v.since)
	};
}

/** `GET /v1/fleets/<slug>/machines`, checked and trimmed. */
export function parseFleetMachines(v: unknown): FleetMachines | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	if (!fleet || !Array.isArray(v.machines)) return null;
	return {
		fleet,
		machines: list(v.machines, 500, machine),
		yoursOutside: list(v.yoursOutside, 100, machine),
		manage: href(v.manage)
	};
}

/** `POST /v1/fleets/invite`, checked and trimmed. */
export function parseInviteLookup(v: unknown): FleetInviteLookup | null {
	if (!isObj(v) || !isObj(v.invite)) return null;
	const i = v.invite;
	const fleet = slugName(i.fleet);
	if (!fleet) return null;
	return {
		fleet,
		role: line(i.role, 20) ?? 'member',
		inviter: line(i.inviter, 80),
		expiresAt: stamp(i.expiresAt),
		already: i.already === true
	};
}

/** `POST /v1/fleets`, checked and trimmed. */
export function parseFleetMade(v: unknown): FleetMade | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	if (!fleet) return null;
	return {
		fleet,
		invited: list(v.invited, 20, (x) => {
			if (!isObj(x)) return null;
			const address = line(x.address, 200);
			return address ? { address, mailed: x.mailed === true } : null;
		}),
		manage: href(v.manage)
	};
}

/** `POST /v1/fleets/join`, checked and trimmed. */
export function parseFleetJoined(v: unknown): FleetJoined | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	return fleet ? { fleet, already: v.already === true, manage: href(v.manage) } : null;
}

/** `POST …/machines/<id>/remove|connect`, checked and trimmed. */
export function parseMachineChanged(v: unknown): FleetMachineChanged | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	const m = machine(v.machine);
	if (!fleet || !m || !isObj(v.machine)) return null;
	return { fleet, machine: { ...m, inFleet: v.machine.inFleet === true } };
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

function cloudMachine(v: unknown): CloudMachine | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id || !ID.test(id)) return null;
	const slug = line(v.launchedFor, 64);
	return {
		id,
		name: line(v.name, 80) ?? 'A cloud machine',
		size: line(v.size, 20) ?? '',
		region: line(v.region, 40) ?? '',
		crew: v.crew === 'firstmate' ? 'firstmate' : 'second-mate',
		state: line(v.state, 20) ?? 'failed',
		reachable: v.reachable === true,
		ephemeral: v.ephemeral === true,
		launchedFor: slug && SLUG.test(slug) ? slug : null,
		createdAt: num(v.createdAt),
		runningSince: num(v.runningSince),
		stopReason: line(v.stopReason, 40)
	};
}

/** `GET /v1/fleets/<slug>/cloud`, checked and trimmed. */
export function parseFleetCloud(v: unknown): FleetCloud | null {
	if (!isObj(v) || !isObj(v.policy) || !Array.isArray(v.machines)) return null;
	const fleet = fleetRef(v.fleet);
	if (!fleet) return null;
	const p = v.policy;
	const cap = num(p.capCents);
	return {
		fleet,
		policy: {
			on: p.on === true,
			who: p.who === 'everyone' || p.who === 'owners' ? p.who : 'admins',
			capCents: cap === null ? null : count(cap),
			spentCents: count(p.spentCents),
			ephemeralDefault: p.ephemeralDefault !== false
		},
		canLaunch: v.canLaunch === true,
		why: line(v.why, 300),
		machines: list(v.machines, 100, cloudMachine),
		manage: href(v.manage)
	};
}

/** `POST …/cloud/<id>/ephemeral|delete`, checked and trimmed. */
export function parseCloudMachineChanged(v: unknown): CloudMachineChanged | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	const machine = cloudMachine(v.machine);
	return fleet && machine ? { fleet, machine } : null;
}

const route = (v: unknown): EventRoute => (v === 'brief' || v === 'off' ? v : 'firstmate');

/** `GET /v1/fleets/<slug>/events` (and `POST …/events/routes`), checked and trimmed. */
export function parseFleetEvents(v: unknown): FleetEvents | null {
	if (!isObj(v)) return null;
	const fleet = fleetRef(v.fleet);
	if (!fleet) return null;
	return {
		fleet,
		on: v.on === true,
		why: line(v.why, 300),
		delivering: v.delivering === true,
		sources: list(v.sources, 200, (x) => {
			if (!isObj(x)) return null;
			const id = line(x.id, 64);
			return id && ID.test(id)
				? {
						id,
						name: line(x.name, 80) ?? 'A source',
						preset: line(x.preset, 30) ?? 'custom',
						paused: x.paused === true,
						route: route(x.route)
					}
				: null;
		}),
		feed: list(v.feed, 200, (x) => {
			if (!isObj(x) || !isObj(x.source)) return null;
			const id = line(x.id, 40);
			const at = num(x.at);
			const source = line(x.source.id, 64);
			return id && at !== null && source
				? {
						id,
						at,
						source: { id: source, name: line(x.source.name, 80) ?? 'A source' },
						kind: line(x.kind, 120) ?? '',
						outcome: line(x.outcome, 30) ?? 'accepted',
						route: route(x.route)
					}
				: null;
		}),
		manage: href(v.manage)
	};
}

/** The parser for an answer to `method path`. */
export function parserFor(method: string, path: string): ((v: unknown) => unknown) | null {
	if (!fleetsRequest(method, path)) return null;
	// Fleet notifications (docs/notifications.md): server/cloud/notifications.ts reads each answer itself.
	if (/\/notifications(?:\/|\?|$)/.test(path)) return (v) => (isObj(v) ? v : null);
	// Requests for feedback on a live preview: server/cloud/preview-reviews.ts reads each answer itself.
	if (/\/preview-reviews(?:\/|$)/.test(path)) return (v) => (isObj(v) ? v : null);
	if (/\/review-requests\/counts\?/.test(path)) return parseCounts;
	if (/\/review-requests(?:\/rrq_[a-z0-9]{8,32}(?:\/[a-z-]+)?)$/.test(path))
		return parseRequestAnswer;
	if (/\/review-requests$/.test(path)) return method === 'GET' ? parseLists : parseRequestAnswer;
	const mate = /\/comms\/[0-9a-f-]{36}\/(ask|verdict)$/.exec(path);
	if (mate) return mate[1] === 'ask' ? parseCommsAsk : parseCommsVerdict;
	if (path.endsWith('/comms/ships')) return parseShipsSent;
	// Crew chat (the crew chat contract, §5).
	if (/\/comms\/history\?/.test(path)) return parseCommsHistory;
	if (path.endsWith('/comms/channels')) return parseChannelMade;
	if (/\/comms\/[A-Za-z0-9_-]{1,64}\/(?:rename|archive)$/.test(path)) return parseChannelChanged;
	if (/\/comms\/(?:edit|delete)$/.test(path)) return parsePostChanged;
	const comms = /\/comms(?:\/(snapshot|read|heads-down|reviews|reviews\/state))?(?:\?|$)/.exec(
		path
	);
	if (comms) {
		if (comms[1] === 'snapshot') return parseCommsSnapshot;
		if (comms[1] === 'reviews') return parseCommsReview;
		if (comms[1] === 'reviews/state') return parseCommsReviewState;
		if (comms[1] === 'read') return parseCommsRead;
		if (comms[1] === 'heads-down') return parseHeadsDown;
		return method === 'GET' ? parseCommsPage : parseCommsPosted;
	}
	if (path === '/v1/fleets') return method === 'GET' ? parseFleetsList : parseFleetMade;
	if (path === '/v1/fleets/invite') return parseInviteLookup;
	if (path === '/v1/fleets/join') return parseFleetJoined;
	if (path.endsWith('/people')) return parseFleetPeople;
	if (path.endsWith('/machines')) return parseFleetMachines;
	if (path.endsWith('/cloud')) return parseFleetCloud;
	if (path.endsWith('/events') || path.endsWith('/events/routes')) return parseFleetEvents;
	if (/\/cloud\/[0-9a-f-]{36}\//.test(path)) return parseCloudMachineChanged;
	return parseMachineChanged;
}

/** Why the gateway would not, in the captain's words; its own message where it gave one. */
function refusal(status: number, code: string | null, message: string | null): string {
	switch (code) {
		case 'rate_limited':
			return 'Fleetyard asked this Mac to slow down. Try again in a few minutes.';
		case 'unknown_device':
			return 'Fleetyard no longer knows this Mac. Connect it again in Fleet → Remotes.';
	}
	if (message) return message;
	if (status === 404) return 'There is no such fleet, or you are not in it.';
	return `Fleetyard answered ${status}.`;
}

export interface FleetsDeps {
	fetch?: typeof fetch;
	now?: () => number;
}

/** §6.14: one signed request of the fleets API: the answer's body, or why there is none. */
export async function fleetsCall(
	gateway: string,
	deviceId: string,
	key: DeviceKey,
	method: 'GET' | 'POST',
	path: string,
	body: unknown,
	deps: FleetsDeps = {}
): Promise<FleetsAnswer> {
	const raw = method === 'POST' ? Buffer.from(JSON.stringify(body ?? {}), 'utf8') : Buffer.alloc(0);
	if (raw.length > MAX_REQUEST)
		return {
			ok: false,
			status: 413,
			code: 'too_large',
			message: 'That is too much to send.',
			manage: null
		};
	const ts = (deps.now ?? Date.now)();
	const nonce = b64u(randomBytes(18));
	const sha = createHash('sha256').update(raw).digest('base64url');
	const url = new URL(path, gateway);
	let r: Response;
	try {
		r = await (deps.fetch ?? fetch)(url.href, {
			method,
			headers: {
				accept: 'application/json',
				...(method === 'POST' ? { 'content-type': 'application/json' } : {}),
				'X-WHC-Device': deviceId,
				'X-WHC-Ts': String(ts),
				'X-WHC-Nonce': nonce,
				'X-WHC-Sig': fleetsSig(key, deviceId, ts, nonce, method, url.pathname + url.search, sha)
			},
			...(method === 'POST' ? { body: new Uint8Array(raw) } : {}),
			redirect: 'error',
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
	} catch {
		return {
			ok: false,
			status: 0,
			code: null,
			message: 'Fleetyard could not be reached. Try again in a minute.',
			manage: null
		};
	}
	const length = Number(r.headers.get('content-length'));
	const text =
		Number.isFinite(length) && length > MAX_BODY ? null : await r.text().catch(() => null);
	let parsed: unknown = null;
	try {
		parsed = text !== null && text.length <= MAX_BODY ? JSON.parse(text) : null;
	} catch {
		parsed = null;
	}
	if (r.status === 200 || r.status === 201) {
		return parsed === null
			? {
					ok: false,
					status: 502,
					code: null,
					message: 'Fleetyard’s answer could not be read.',
					manage: null
				}
			: { ok: true, status: r.status, value: parsed };
	}
	const err = isObj(parsed) ? parsed : {};
	const code = line(err.error, 40);
	return {
		ok: false,
		status: r.status,
		code,
		message: refusal(r.status, code, line(err.message, 300)),
		manage: href(err.manage)
	};
}

/**
 * This Mac's way to the captain's fleets: while it is paired, through the gateway it is
 * paired with, signed with its key.
 */
export class CloudFleets {
	constructor(
		private settings: CloudSettings,
		private fleet: FleetSync,
		private deps: FleetsDeps = {}
	) {}

	/**
	 * One §6.14 request, as it came back. `POST`s are for the captain's own browser
	 * session only: the caller checks that before it asks.
	 */
	async call(method: string, path: string, body?: unknown): Promise<FleetsAnswer> {
		const refused = (status: number, code: string, message: string): FleetsAnswer => ({
			ok: false,
			status,
			code,
			message,
			manage: null
		});
		if (!fleetsRequest(method, path))
			return refused(
				404,
				'not_found',
				`${method} ${path} is not one of Fleetyard’s fleet requests.`
			);
		const { settings } = await this.settings.read();
		const device = settings.device;
		if (!device)
			return refused(409, 'not_paired', 'Connect this Mac first: Fleet works through its pairing.');
		const found = await this.settings.findKey();
		if (!found)
			return refused(
				409,
				'no_key',
				'This Mac’s key is missing: connect it again in Fleet → Remotes.'
			);
		const got = await fleetsCall(
			device.gateway,
			device.id,
			found.key,
			method,
			path,
			body,
			this.deps
		);
		// A change to fleets or machines moves which fleets this Mac is in: ask for the fleet
		// document again now. A cloud machine, an event route, comms or a preview review change nothing there.
		if (
			got.ok &&
			method === 'POST' &&
			!/\/(?:cloud|events)\/|\/(?:comms|preview-reviews|review-requests)(?:\/|$)/.test(path)
		)
			await this.fleet.refresh({ force: true }).catch(() => null);
		return got;
	}

	/** The same, checked and trimmed to what the pages show. */
	async ask<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<FleetsResult<T>> {
		const got = await this.call(method, path, body);
		if (!got.ok) return got;
		const value = parserFor(method, path)?.(got.value) ?? null;
		return value === null
			? {
					ok: false,
					status: 502,
					code: null,
					message: 'Fleetyard’s answer is not one this Wheelhouse understands.',
					manage: null
				}
			: { ok: true, value: value as T };
	}

	people(slug: string) {
		return this.ask<FleetPeople>('GET', `/v1/fleets/${encodeURIComponent(slug)}/people`);
	}

	machines(slug: string) {
		return this.ask<FleetMachines>('GET', `/v1/fleets/${encodeURIComponent(slug)}/machines`);
	}

	cloud(slug: string) {
		return this.ask<FleetCloud>('GET', `/v1/fleets/${encodeURIComponent(slug)}/cloud`);
	}

	events(slug: string) {
		return this.ask<FleetEvents>('GET', `/v1/fleets/${encodeURIComponent(slug)}/events`);
	}
}
