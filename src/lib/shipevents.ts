/**
 * What a ship tells its fleets about its work (wheelhouse-cloud docs/events.md, "Ships
 * sending events"): a task dispatched, each step of its passage, a PR raised, merged or
 * closed, and a screenshot, a document or a preview it made. Each names the task it is about
 * and when; a screenshot, a document or a preview carries its name, its type and a link only,
 * never the file, and the gateway marks a link to the member's own computer `local`, since no
 * one else can open it. Wheelhouse sends them only while it is connected to a gateway, Fleet
 * is on and the captain shares that kind (Fleet → Membership, "Share with your fleets"). They
 * land in the fleet's comms, and Fleet → Members shows them, with each member's current
 * tasks (`people[].current`).
 */

/** The kinds, the one list both sides use (Fleetyard's `SHIP_EVENT_KINDS`). */
export const SHIP_EVENT_KINDS = [
	'ship.task.dispatched',
	'ship.task.step',
	'ship.pr.raised',
	'ship.pr.merged',
	'ship.pr.closed',
	'ship.screenshot.added',
	'ship.document.added',
	'ship.preview.ready'
] as const;
export type ShipEventKind = (typeof SHIP_EVENT_KINDS)[number];

export const isShipKind = (k: unknown): k is ShipEventKind =>
	(SHIP_EVENT_KINDS as readonly unknown[]).includes(k);

/** The task an event is about. */
export interface ShipTaskRef {
	id: string;
	title: string;
	project?: string;
}

/** A PR, as a ship names it. `title` is there when it was raised. */
export interface ShipPr {
	url: string;
	/** `owner/name`. */
	repo: string;
	number: number;
	title?: string;
}

/** A screenshot, a document or a preview: its name, its type and a link, never the file. */
export interface ShipItem {
	name: string;
	/** A media type: `image/png`, `text/markdown`, `text/html`. */
	type: string;
	url: string;
}

/** One event as this ship sends it (`POST /v1/fleets/<slug>/comms/ships`). */
export interface OutgoingShipEvent {
	/** The ship's own id for it, 8 to 64 of `A–Z a–z 0–9 - _`: the same id again lands once. */
	id: string;
	kind: ShipEventKind;
	/** When it happened, in milliseconds. */
	at: number;
	task: ShipTaskRef;
	/** `ship.task.step`: the step's name as the passage names it, and the passage's names. */
	step?: string;
	passage?: string[];
	pr?: ShipPr;
	item?: ShipItem;
}

/** The groups the captain shares or keeps back, each a switch. */
export const SHARE_GROUPS = ['tasks', 'prs', 'screenshots', 'documents', 'previews'] as const;
export type ShareGroup = (typeof SHARE_GROUPS)[number];

export const SHARE_GROUP_LABEL: Record<ShareGroup, { label: string; hint: string }> = {
	tasks: { label: 'Tasks & passage', hint: 'Each task dispatched, and each step it reaches' },
	prs: { label: 'Pull requests', hint: 'Raised, merged or closed, with their links' },
	screenshots: { label: 'Screenshots', hint: 'Names and links, never the image' },
	documents: { label: 'Documents', hint: 'Names and links, never the text' },
	previews: { label: 'Previews', hint: 'Their addresses, which open only on this computer' }
};

export function groupOf(kind: ShipEventKind): ShareGroup {
	if (kind.startsWith('ship.task.')) return 'tasks';
	if (kind.startsWith('ship.pr.')) return 'prs';
	if (kind === 'ship.screenshot.added') return 'screenshots';
	if (kind === 'ship.document.added') return 'documents';
	return 'previews';
}

/** What the captain shares with their fleets: everything, until they say otherwise. */
export interface ShareSettings {
	on: boolean;
	groups: Record<ShareGroup, boolean>;
}

export const DEFAULT_SHARE: ShareSettings = {
	on: true,
	groups: { tasks: true, prs: true, screenshots: true, documents: true, previews: true }
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Settings as stored or sent, filled in from the defaults where they say nothing. */
export function parseShare(v: unknown): ShareSettings {
	const o = isObj(v) ? v : {};
	const g = isObj(o.groups) ? o.groups : {};
	const groups = {} as Record<ShareGroup, boolean>;
	for (const k of SHARE_GROUPS)
		groups[k] = typeof g[k] === 'boolean' ? g[k] : DEFAULT_SHARE.groups[k];
	return { on: typeof o.on === 'boolean' ? o.on : DEFAULT_SHARE.on, groups };
}

export const shares = (s: ShareSettings, kind: ShipEventKind) => s.on && s.groups[groupOf(kind)];

/** "Share with your fleets" on Membership: the switches, and whether events are going out. */
export interface ShareView {
	settings: ShareSettings;
	/** Connected to a gateway with Fleet on: events go out as they happen. */
	sending: boolean;
	/** Why not, when they don't. */
	why: string | null;
	/** Waiting to go, after the connection dropped. */
	queued: number;
	lastSentAt: string | null;
	lastError: string | null;
}

/* What the fleet heard: ship events from its members, and each member's current tasks. */

/** A screenshot, a document or a preview, as the fleet heard of it. */
export interface HeardItem {
	kind: 'screenshot' | 'document' | 'preview';
	name: string;
	type: string;
	url: string | null;
	/** It opens only on the member's own computer. */
	local: boolean;
	at: string | null;
}

/** A PR, as the fleet heard of it, with where it is. */
export interface HeardPr {
	url: string;
	repo: string;
	number: number;
	title: string | null;
	state: 'open' | 'merged' | 'closed';
}

/** One ship event a member's ship sent, as Members shows it. */
export interface HeardShipEvent {
	cursor: number;
	kind: ShipEventKind;
	at: string;
	member: { id: string; name: string };
	ship: { id: string; name: string } | null;
	task: { id: string; title: string; project: string | null };
	step: string | null;
	pr: HeardPr | null;
	item: HeardItem | null;
}

/** What Fleet → Members' "From their ships" is sent (`/api/fleet/members/ships`), oldest first. */
export interface ShipsHeard {
	events: HeardShipEvent[];
	/** Where to ask from next, or null to start again from the snapshot. */
	cursor: number | null;
	/** Why there are none, when the gateway didn't say. */
	message?: string;
}

/** A member's task as their ships last told it (`people[].current`). */
export interface MemberTask {
	task: { id: string; title: string; project: string | null };
	ship: { id: string; name: string } | null;
	step: string | null;
	passage: string[];
	pr: HeardPr | null;
	items: HeardItem[];
	dispatchedAt: string | null;
	at: string | null;
}

/** One line of text as it may be shown: no control characters, at most `max` long. */
function text(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
	return s ? s.replace(/\s+/g, ' ').slice(0, max) : null;
}

/** An http(s) address, or null. */
function href(v: unknown): string | null {
	if (typeof v !== 'string' || v.length > 2048) return null;
	const u = URL.parse(v);
	return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
}

/** A time as Fleetyard sends it (milliseconds, or ISO), as ISO; null when it is neither. */
function iso(v: unknown): string | null {
	const t = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
	return Number.isFinite(t) && t > 0 ? new Date(t).toISOString() : null;
}

const ITEM_KIND: Partial<Record<ShipEventKind, HeardItem['kind']>> = {
	'ship.screenshot.added': 'screenshot',
	'ship.document.added': 'document',
	'ship.preview.ready': 'preview'
};

function heardTask(v: unknown): HeardShipEvent['task'] | null {
	if (!isObj(v)) return null;
	const id = text(v.id, 128);
	if (!id) return null;
	return { id, title: text(v.title) ?? id, project: text(v.project, 100) };
}

function heardShip(v: unknown): { id: string; name: string } | null {
	if (!isObj(v)) return null;
	const id = text(v.id, 64);
	return id ? { id, name: text(v.name) ?? 'their ship' } : null;
}

function heardPr(v: unknown, state: HeardPr['state'] = 'open'): HeardPr | null {
	if (!isObj(v)) return null;
	const url = href(v.url);
	const n = v.number;
	if (!url || typeof n !== 'number' || !Number.isSafeInteger(n) || n <= 0) return null;
	const s = v.state;
	return {
		url,
		repo: text(v.repo, 140) ?? '',
		number: n,
		title: text(v.title),
		state: s === 'merged' || s === 'closed' || s === 'open' ? s : state
	};
}

function heardItem(
	v: unknown,
	kind: HeardItem['kind'] | null,
	at: unknown = null
): HeardItem | null {
	if (!isObj(v)) return null;
	const k =
		kind ??
		(v.kind === 'screenshot' || v.kind === 'document' || v.kind === 'preview' ? v.kind : null);
	const name = text(v.name);
	if (!k || !name) return null;
	return {
		kind: k,
		name,
		type: text(v.type, 100) ?? '',
		url: href(v.url),
		local: v.local === true,
		at: iso(v.at ?? at)
	};
}

/**
 * A comms `<event>` (§6.14) that is one of the ship events, as Members shows it; null for
 * anything else.
 */
export function parseHeardEvent(v: unknown): HeardShipEvent | null {
	if (!isObj(v) || !isShipKind(v.kind) || !isObj(v.body)) return null;
	const cursor = v.cursor;
	if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor)) return null;
	const actor = isObj(v.actor) ? v.actor : null;
	const memberId = text(actor?.id, 64);
	const task = heardTask(v.body.task);
	const at = iso(v.at);
	if (!memberId || !task || !at) return null;
	const kind = v.kind;
	const itemKind = ITEM_KIND[kind] ?? null;
	return {
		cursor,
		kind,
		at,
		member: { id: memberId, name: text(actor?.name) ?? 'Someone' },
		ship: heardShip(v.body.ship),
		task,
		step: kind === 'ship.task.step' ? text(v.body.step, 40) : null,
		pr: kind.startsWith('ship.pr.')
			? heardPr(
					v.body.pr,
					kind === 'ship.pr.merged' ? 'merged' : kind === 'ship.pr.closed' ? 'closed' : 'open'
				)
			: null,
		item: itemKind ? heardItem(v.body.item, itemKind, v.at) : null
	};
}

/** A person's `current` from `GET /v1/fleets/<slug>/people`. */
export function parseMemberTasks(v: unknown): MemberTask[] {
	if (!Array.isArray(v)) return [];
	const out: MemberTask[] = [];
	for (const x of v.slice(0, 20)) {
		if (!isObj(x)) continue;
		const task = heardTask(x.task);
		if (!task) continue;
		out.push({
			task,
			ship: heardShip(x.ship),
			step: text(x.step, 40),
			passage: Array.isArray(x.passage)
				? x.passage
						.slice(0, 12)
						.map((s) => text(s, 40))
						.filter((s): s is string => !!s)
				: [],
			pr: heardPr(x.pr),
			items: Array.isArray(x.items)
				? x.items
						.slice(0, 10)
						.map((i) => heardItem(i, null))
						.filter((i): i is HeardItem => !!i)
				: [],
			dispatchedAt: iso(x.dispatchedAt),
			at: iso(x.at)
		});
	}
	return out;
}

/** What a ship event says, after the member's (or their ship's) name, for "From their ships". */
export function heardSays(e: HeardShipEvent): string {
	const t = `“${e.task.title}”`;
	switch (e.kind) {
		case 'ship.task.dispatched':
			return `started ${t}${e.task.project ? ` in ${e.task.project}` : ''}`;
		case 'ship.task.step':
			return `moved ${t} to ${e.step ?? 'a new step'}`;
		case 'ship.pr.raised':
			return `raised ${prName(e.pr)} for ${t}`;
		case 'ship.pr.merged':
			return `merged ${prName(e.pr)} for ${t}`;
		case 'ship.pr.closed':
			return `closed ${prName(e.pr)} for ${t}`;
		case 'ship.screenshot.added':
			return `added a screenshot to ${t}`;
		case 'ship.document.added':
			return `added a document to ${t}`;
		case 'ship.preview.ready':
			return `has a preview of ${t} ready`;
	}
}

export const prName = (pr: HeardPr | null) =>
	pr ? `${pr.repo ? pr.repo.split('/').at(-1) : 'PR'} #${pr.number}` : 'a PR';
