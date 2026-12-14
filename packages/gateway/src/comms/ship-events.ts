// Ships sending events (docs/events.md, "Ships sending events"): what a member's Firstmate did, sent by
// their Wheelhouse while it is connected and they switched it on, and kept in the fleet's comms, in its
// ships topic. This is the one list of kinds and their shapes, how one sent is checked, how many a ship
// may send, and each member's current tasks folded from them.
import { looksSecret } from '../teams/facts.js';

export const SHIP_EVENT_KINDS = [
	'ship.task.dispatched',
	'ship.task.step',
	'ship.task.waiting',
	'ship.pr.raised',
	'ship.pr.merged',
	'ship.pr.closed',
	'ship.screenshot.added',
	'ship.document.added',
	'ship.preview.ready'
] as const;
export type ShipEventKind = (typeof SHIP_EVENT_KINDS)[number];

/** Events one request carries, at most. */
export const MAX_SHIP_EVENTS = 25;
/** Events one ship may send in a window. */
export const SHIP_EVENTS_PER_WINDOW = 600;
export const SHIP_EVENT_WINDOW_MS = 10 * 60_000;
/** How far ahead of the gateway's clock, and behind it, a ship's `at` is taken as given; beyond, it is now. */
const AHEAD_MS = 5 * 60_000;
const BEHIND_MS = 86_400_000;
/** A member's current tasks, at most, and a task's items. */
export const CURRENT_TASKS = 10;
const TASK_ITEMS = 10;

const ID = /^[A-Za-z0-9_-]{8,64}$/;
const REPO = /^[a-z0-9_.-]+\/[a-z0-9_.-]+$/;
const MEDIA_TYPE = /^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/;
const MAX_URL = 2048;
const MAX_PASSAGE = 12;
const MAX_WAITING_WHY = 300;
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;

const PR_KINDS: readonly string[] = ['ship.pr.raised', 'ship.pr.merged', 'ship.pr.closed'];
const ITEM_KINDS: readonly string[] = ['ship.screenshot.added', 'ship.document.added', 'ship.preview.ready'];

/** One event as sent, checked: its id, kind, when, and its body (the ship is added by whoever takes it). */
export interface ShipEvent {
	id: string;
	kind: ShipEventKind;
	at: number;
	body: Record<string, unknown>;
}

/** Why one event was refused. */
export class Bad extends Error {
	constructor(
		readonly code: 'bad_request' | 'looks_secret',
		message: string
	) {
		super(message);
	}
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** A trimmed one-line string of 1 to `max` characters, or undefined when it isn't there and may not be. */
function text(v: unknown, field: string, max: number, optional = false): string | undefined {
	if (v === undefined && optional) return undefined;
	const s = typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '';
	if (!s || s.length > max) throw new Bad('bad_request', `${field} is 1 to ${max} characters.`);
	return s;
}

/** An http(s) address; `local` when it opens only on the member's own computer. */
function link(v: unknown, field: string): { url: string; local: boolean } {
	let u: URL | undefined;
	try {
		if (typeof v === 'string' && v.length <= MAX_URL) u = new URL(v);
	} catch {
		// refused below
	}
	if (!u || (u.protocol !== 'http:' && u.protocol !== 'https:')) throw new Bad('bad_request', `${field} is an http(s) address.`);
	return { url: u.href, local: isLocal(u.hostname) };
}

/** Whether a host is the member's own computer: localhost, a .localhost name, 127.0.0.0/8, ::1 or 0.0.0.0. */
export function isLocal(host: string): boolean {
	const h = host.toLowerCase().replace(/^\[|\]$/g, '');
	return h === 'localhost' || h.endsWith('.localhost') || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h === '::1' || h === '0.0.0.0';
}

/** Checks one event a ship sent; throws Bad, naming what is wrong. */
export function checkShipEvent(raw: unknown, now: number): ShipEvent {
	const e = obj(raw);
	if (!e) throw new Bad('bad_request', 'An event is an object.');
	if (typeof e.id !== 'string' || !ID.test(e.id)) throw new Bad('bad_request', 'id is 8 to 64 letters, digits, dashes or underscores.');
	if (!(SHIP_EVENT_KINDS as readonly unknown[]).includes(e.kind)) throw new Bad('bad_request', `kind is one of ${SHIP_EVENT_KINDS.join(', ')}.`);
	const kind = e.kind as ShipEventKind;
	const at = typeof e.at === 'number' && Number.isSafeInteger(e.at) && e.at <= now + AHEAD_MS && e.at >= now - BEHIND_MS ? e.at : now;
	const t = obj(e.task);
	if (!t) throw new Bad('bad_request', 'task is { id, title, project? }.');
	const task = { id: text(t.id, 'task.id', 128)!, title: text(t.title, 'task.title', 200)!, ...(t.project !== undefined ? { project: text(t.project, 'task.project', 100) } : {}) };
	const body: Record<string, unknown> = { task };
	const words = [task.title, task.project ?? ''];
	if (kind === 'ship.task.step') {
		body.step = text(e.step, 'step', 40);
		if (e.passage !== undefined) {
			if (!Array.isArray(e.passage) || e.passage.length > MAX_PASSAGE) throw new Bad('bad_request', `passage is a list of at most ${MAX_PASSAGE} step names.`);
			body.passage = e.passage.map((s) => text(s, 'passage', 40));
		}
		words.push(body.step as string, ...((body.passage as string[] | undefined) ?? []));
	}
	if (kind === 'ship.task.waiting') {
		// What the task is blocked on: someone, by their GitHub login, and why (docs/notifications.md, "The event").
		const w = obj(e.waiting);
		if (!w) throw new Bad('bad_request', 'waiting is { on?, why }.');
		const why = text(w.why, 'waiting.why', MAX_WAITING_WHY)!;
		if (w.on !== undefined && (typeof w.on !== 'string' || !LOGIN.test(w.on))) throw new Bad('bad_request', 'waiting.on is a GitHub login.');
		body.waiting = { ...(w.on ? { on: w.on } : {}), why };
		words.push(why);
	}
	if (PR_KINDS.includes(kind)) {
		const p = obj(e.pr);
		if (!p) throw new Bad('bad_request', 'pr is { url, repo, number, title }.');
		const repo = typeof p.repo === 'string' ? p.repo.trim().toLowerCase() : '';
		if (!REPO.test(repo)) throw new Bad('bad_request', 'pr.repo is owner/name.');
		if (typeof p.number !== 'number' || !Number.isSafeInteger(p.number) || p.number <= 0) throw new Bad('bad_request', 'pr.number is the PR’s number.');
		const title = text(p.title, 'pr.title', 200, kind !== 'ship.pr.raised');
		const url = link(p.url, 'pr.url').url;
		body.pr = { url, repo, number: p.number, ...(title ? { title } : {}) };
		words.push(url, title ?? '');
	}
	if (ITEM_KINDS.includes(kind)) {
		const i = obj(e.item);
		if (!i) throw new Bad('bad_request', 'item is { name, type, url }.');
		const name = text(i.name, 'item.name', 200)!;
		const type = typeof i.type === 'string' ? i.type.trim().toLowerCase() : '';
		if (type.length > 100 || !MEDIA_TYPE.test(type)) throw new Bad('bad_request', 'item.type is a media type, such as image/png.');
		const l = link(i.url, 'item.url');
		body.item = { name, type, url: l.url, local: l.local };
		words.push(name, l.url);
	}
	if (words.some(looksSecret)) throw new Bad('looks_secret', 'This looks like a secret. Leave secrets out of what a ship sends.');
	return { id: e.id, kind, at, body };
}

/** How many events each ship has sent lately, so none sends more than its share. */
export class ShipEventLimit {
	private sent = new Map<string, number[]>();

	constructor(
		private limit = SHIP_EVENTS_PER_WINDOW,
		private windowMs = SHIP_EVENT_WINDOW_MS
	) {}

	/** Takes one of this ship's events if it has any left in the window; whether it did. */
	take(shipId: string, now = Date.now()): boolean {
		const recent = (this.sent.get(shipId) ?? []).filter((t) => now - t < this.windowMs);
		const ok = recent.length < this.limit;
		if (ok) recent.push(now);
		this.sent.set(shipId, recent);
		return ok;
	}

	sweep(now = Date.now()): void {
		for (const [k, ts] of this.sent) if (!ts.length || now - ts.at(-1)! >= this.windowMs) this.sent.delete(k);
	}
}

/** One of a member's tasks as their ships' events tell it. */
export interface CurrentTask {
	task: { id: string; title: string; project?: string };
	ship: { id: string; name: string } | null;
	step: string | null;
	passage?: string[];
	pr?: { url: string; repo: string; number: number; title?: string; state: 'open' | 'merged' | 'closed' };
	items: { kind: 'screenshot' | 'document' | 'preview'; name: string; type: string; url: string; local: boolean; at: number }[];
	dispatchedAt: number | null;
	at: number;
}

/**
 * Each member's current tasks from their ships' events, oldest first in: the latest step, the latest PR
 * raised and where it is, its screenshots, documents and previews. The latest `perPerson`, latest
 * activity first.
 */
export function currentTasks(events: { kind: string; actor_user: string | null; body: Record<string, unknown>; at: number }[], perPerson = CURRENT_TASKS): Map<string, CurrentTask[]> {
	const tasks = new Map<string, { user: string; t: CurrentTask }>();
	for (const e of events) {
		const task = obj(e.body.task) as CurrentTask['task'] | undefined;
		if (!e.actor_user || !task || typeof task.id !== 'string') continue;
		const key = `${e.actor_user}\n${task.id}`;
		const t = tasks.get(key)?.t ?? { task, ship: null, step: null, items: [], dispatchedAt: null, at: e.at };
		tasks.set(key, { user: e.actor_user, t });
		t.task = task;
		t.ship = (obj(e.body.ship) as CurrentTask['ship']) ?? t.ship;
		t.at = Math.max(t.at, e.at);
		if (e.kind === 'ship.task.dispatched') t.dispatchedAt ??= e.at;
		if (e.kind === 'ship.task.step') {
			t.step = String(e.body.step);
			if (Array.isArray(e.body.passage)) t.passage = e.body.passage as string[];
		}
		const pr = obj(e.body.pr) as Omit<NonNullable<CurrentTask['pr']>, 'state'> | undefined;
		if (pr && e.kind === 'ship.pr.raised') t.pr = { ...pr, state: 'open' };
		if (pr && (e.kind === 'ship.pr.merged' || e.kind === 'ship.pr.closed')) {
			const same = t.pr && t.pr.repo === pr.repo && t.pr.number === pr.number;
			t.pr = { ...(same ? t.pr : {}), ...pr, state: e.kind === 'ship.pr.merged' ? 'merged' : 'closed' };
		}
		const item = obj(e.body.item) as Omit<CurrentTask['items'][number], 'kind' | 'at'> | undefined;
		if (item && ITEM_KINDS.includes(e.kind)) {
			t.items.push({ kind: e.kind.split('.')[1] as CurrentTask['items'][number]['kind'], ...item, at: e.at });
			if (t.items.length > TASK_ITEMS) t.items.shift();
		}
	}
	const out = new Map<string, CurrentTask[]>();
	for (const { user, t } of tasks.values()) out.set(user, [...(out.get(user) ?? []), t]);
	for (const [user, list] of out) out.set(user, list.sort((a, b) => b.at - a.at).slice(0, perPerson));
	return out;
}
