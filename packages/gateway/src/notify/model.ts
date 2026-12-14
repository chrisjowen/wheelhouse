// Fleet notifications (docs/notifications.md): the words a notification is made of, apart from where it is
// kept. A notification is a card for one or more of a fleet's people: its kind, title and body, where it
// came from, what it is about, its actions, and a state for each recipient. Events are facts addressed
// to no one; a notification is addressed to someone and asks them for something, or tells them
// something they need to know.
import { randomId } from '../events/sources.js';
import { looksSecret } from '../teams/facts.js';

export const NOTIFY_SCHEMA = 'fleetyard-notifications.v1';

/** What a notification is for. `health` is never sent: Wheelhouse makes it from Soundings, on its own computer. */
export const NOTIFY_KINDS = ['review', 'verdict', 'question', 'waiting', 'alert', 'fyi', 'note'] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
export const isNotifyKind = (v: unknown): v is NotifyKind => (NOTIFY_KINDS as readonly unknown[]).includes(v);

/** One recipient's copy: open, dismissed (Dismiss or Clear), handed to their Firstmate, or expired. */
export const NOTIFY_STATES = ['open', 'dismissed', 'handed_to_firstmate', 'expired'] as const;
export type NotifyState = (typeof NOTIFY_STATES)[number];

/** How it was sent: a rule, a kind's default, a passage step, Tell the fleet, or `/notify`. */
export const VIAS = ['rule', 'default', 'passage', 'manual', 'slash'] as const;
export type Via = (typeof VIAS)[number];

export const ACTION_KINDS = ['hand_to_firstmate', 'open', 'reply'] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export interface Action {
	kind: ActionKind;
	label: string;
	href?: string;
}

const DAY = 86_400_000;

/**
 * Each kind: the chip Wheelhouse shows, its default actions (`open` is filled in from what it is about),
 * how long an open one lasts (null: until what it is about is done with), and whether it rings the
 * ship's bell.
 */
export const KINDS: Record<NotifyKind, { chip: string; label: string; actions: ActionKind[]; ttl: number | null; rings: boolean }> = {
	review: { chip: 'asks for your review', label: 'Review', actions: ['hand_to_firstmate', 'open', 'reply'], ttl: 14 * DAY, rings: true },
	verdict: { chip: 'first mate’s verdict', label: 'Verdict', actions: ['hand_to_firstmate', 'open'], ttl: null, rings: true },
	question: { chip: 'asks a question', label: 'Question', actions: ['reply', 'hand_to_firstmate'], ttl: 14 * DAY, rings: true },
	waiting: { chip: 'is blocked on you', label: 'Waiting', actions: ['reply', 'hand_to_firstmate'], ttl: 7 * DAY, rings: true },
	alert: { chip: 'something failed', label: 'Alert', actions: ['hand_to_firstmate', 'open'], ttl: 7 * DAY, rings: true },
	fyi: { chip: 'for your information', label: 'For your information', actions: ['open'], ttl: 3 * DAY, rings: false },
	note: { chip: 'sent you a note', label: 'Note', actions: ['reply'], ttl: 14 * DAY, rings: false }
};

/** A title, at most; a body, at most. */
export const MAX_TITLE = 120;
export const MAX_BODY = 1000;
/** Actions on one notification, at most. */
export const MAX_ACTIONS = 3;
const MAX_URL = 2048;
const MAX_LABEL = 40;

/** A notification's id: `ntf_` and 12 random base32 characters. */
export const newNotificationId = () => `ntf_${randomId(12)}`;
export const NOTIFICATION_ID = /^ntf_[a-z2-7]{12}$/;

/** What a notification is about, each part optional. */
export interface About {
	task?: { id: string; title: string; project?: string };
	pr?: { url: string; repo: string; number: number; title?: string };
	topic?: string;
	run?: { url: string; name?: string };
	release?: { url: string; tag?: string };
}

/** Who sent it to: everyone, named people, a team, or a rule's routing (src/notify/rules.ts). */
export type SentTo = Record<string, unknown>;

/** Where it came from. */
export interface Source {
	type: 'ship' | 'member' | 'source';
	member?: { id: string; name: string; login: string | null };
	ship?: { id: string; name: string } | null;
	source?: { id: string; name: string; preset: string };
	event: { id: string; kind: string; cursor?: number | null } | null;
	via: Via;
	rule?: { id: string; name: string };
}

/** A notification as one recipient reads it. */
export interface Notification {
	id: string;
	seq: number;
	kind: NotifyKind;
	title: string;
	body: string;
	source: Source;
	about: About;
	alsoFrom?: Source[];
	to: SentTo;
	actions: Action[];
	at: number;
	expiresAt: number | null;
	state: NotifyState;
	stateAt: number;
	task: { id: string; title: string } | null;
	re?: string;
	test?: true;
}

/**
 * One event as rules read it, whatever made it (docs/notifications.md, "The event"): a fleet source's
 * normalised delivery, or one of a member's ship events. Small, of named fields only: a webhook's body is
 * never kept, only this.
 */
export interface NormalEvent {
	/** The sender's own id: a delivery id, or the ship's event id. */
	id: string;
	kind: string;
	at: number;
	/** The fleet's source it came to; null for a member's ship. */
	source: { id: string; name: string; preset: string } | null;
	/** Who did it: a GitHub login and, when a member of the fleet has it, that member; for a ship, the member. */
	actor: { login?: string; member?: string; name?: string };
	ship?: { id: string; name: string } | null;
	/** Where a ship event sits in the fleet's comms. */
	cursor?: number;
	body: Record<string, unknown>;
}

/** Why a send was refused, with what to fix. */
export class NotifyBad extends Error {
	constructor(
		readonly code: 'bad_request' | 'looks_secret',
		message: string
	) {
		super(message);
	}
}

const obj = (v: unknown): Record<string, unknown> | undefined => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);

/** A line of plain text, trimmed and cut to `max`; empty when there is none. */
export const line = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');
/** Plain text that may run over lines, trimmed and cut to `max`. */
export const text = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim().slice(0, max) : '');

/** An http(s) address, or a Wheelhouse path (starting with one `/`); undefined for anything else. */
export function href(v: unknown): string | undefined {
	if (typeof v !== 'string' || !v || v.length > MAX_URL) return undefined;
	if (/^\/(?!\/)[\x21-\x7e]*$/.test(v)) return v;
	try {
		const u = new URL(v);
		return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : undefined;
	} catch {
		return undefined;
	}
}

/** What it is about, as given: each part checked, the rest dropped. Throws on a part that is there but wrong. */
export function checkAbout(raw: unknown): About {
	const a = obj(raw);
	if (raw !== undefined && raw !== null && !a) throw new NotifyBad('bad_request', 'about is { task?, pr?, topic? }.');
	const out: About = {};
	if (!a) return out;
	const t = obj(a.task);
	if (a.task !== undefined) {
		const id = line(t?.id, 128);
		const title = line(t?.title, 200);
		if (!id || !title) throw new NotifyBad('bad_request', 'about.task is { id, title, project? }.');
		const project = line(t?.project, 100);
		out.task = { id, title, ...(project ? { project } : {}) };
	}
	const p = obj(a.pr);
	if (a.pr !== undefined) {
		const url = href(p?.url);
		const repo = typeof p?.repo === 'string' ? p.repo.trim().toLowerCase() : '';
		const number = p?.number;
		if (!url || url.startsWith('/') || !/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(repo) || typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0) {
			throw new NotifyBad('bad_request', 'about.pr is { url, repo, number, title? }.');
		}
		const title = line(p?.title, 200);
		out.pr = { url, repo, number, ...(title ? { title } : {}) };
	}
	if (a.topic !== undefined) {
		if (typeof a.topic !== 'string' || !/^[0-9a-f-]{36}$/.test(a.topic)) throw new NotifyBad('bad_request', 'about.topic is a topic’s id.');
		out.topic = a.topic;
	}
	return out;
}

/** The kind's default actions, with `open` pointed at what it is about; none of them when there is nothing to open. */
export function defaultActions(kind: NotifyKind, about: About, opts: { reply?: boolean; replyTo?: string } = {}): Action[] {
	const out: Action[] = [];
	for (const k of KINDS[kind].actions) {
		if (k === 'hand_to_firstmate') out.push({ kind: k, label: 'Hand to Firstmate' });
		else if (k === 'reply') {
			if (opts.reply !== false) out.push({ kind: k, label: opts.replyTo ? `Reply to ${opts.replyTo}` : 'Reply' });
		} else {
			const target = openTarget(about);
			if (target) out.push({ kind: 'open', ...target });
		}
	}
	return out.slice(0, MAX_ACTIONS);
}

/** Where Open goes for what a notification is about, and what it says. */
export function openTarget(about: About): { label: string; href: string } | undefined {
	if (about.run) return { label: 'Open run', href: about.run.url };
	if (about.release) return { label: 'Open release', href: about.release.url };
	if (about.pr) return { label: 'Open PR', href: about.pr.url };
	return undefined;
}

/**
 * The actions a sender asked for, checked against the kind's: a sender may drop default actions and
 * add only `open` (docs/notifications.md, "Kinds"). None asked for gives the defaults.
 */
export function checkActions(raw: unknown, kind: NotifyKind, defaults: Action[]): Action[] {
	if (raw === undefined || raw === null) return defaults;
	if (!Array.isArray(raw) || raw.length > MAX_ACTIONS) throw new NotifyBad('bad_request', `actions is a list of at most ${MAX_ACTIONS}.`);
	const allowed = new Set(KINDS[kind].actions);
	return raw.map((a) => {
		const o = obj(a);
		const k = o?.kind;
		if (k !== 'open' && !(typeof k === 'string' && allowed.has(k as ActionKind))) throw new NotifyBad('bad_request', `A ${kind} notification’s actions are ${[...allowed].join(', ')}, or open.`);
		const label = line(o!.label, MAX_LABEL) || defaults.find((d) => d.kind === k)?.label || (k === 'open' ? 'Open' : 'Reply');
		if (k !== 'open') return { kind: k as ActionKind, label };
		const to = href(o!.href);
		if (!to) throw new NotifyBad('bad_request', 'An open action’s href is an http(s) address or a Wheelhouse path.');
		return { kind: 'open' as const, label, href: to };
	});
}

/** Refuses a title or body that looks like it holds a secret. */
export function guardSecrets(...parts: string[]): void {
	if (parts.some((p) => p && looksSecret(p))) throw new NotifyBad('looks_secret', 'This looks like a secret. Leave secrets out of a notification.');
}

/**
 * Fills a title or body template from what an event says: `{actor}`, `{repo}`, `{pr.number}`,
 * `{run.branch}` and so on, with `{{…}}` read the same. A name the event doesn't have is left empty.
 */
export function fill(template: string, vars: Record<string, unknown>): string {
	return template.replace(/\{\{?\s*([a-z][a-z0-9_.]{0,40})\s*\}?\}/gi, (_m, name: string) => {
		let v: unknown = vars;
		for (const part of name.split('.')) v = obj(v)?.[part];
		return typeof v === 'string' || typeof v === 'number' ? String(v) : Array.isArray(v) ? v.join(', ') : '';
	});
}

/** When an open one sent now expires, by its kind; null for one that waits on what it is about. */
export const expiresAt = (kind: NotifyKind, at: number) => (KINDS[kind].ttl === null ? null : at + KINDS[kind].ttl!);
