/**
 * Fleet notifications (wheelhouse-cloud docs/notifications.md): what the browser and the
 * server share.
 *
 * Three words, kept apart:
 *
 * - An **event** is a fact: something happened on a member's ship (`ship.*`,
 *   lib/shipevents.ts), in the fleet's comms (`review.*`, …) or at one of the fleet's event
 *   sources (`github.*`, `custom.*`). It is addressed to no one.
 * - A **rule** says "when this kind of event happens on these projects, send this kind of
 *   notification to these people", with "send it" or "ask me first". A member's rules live
 *   in their own Wheelhouse (server/cloud/notify-rules.ts) and run there; a source's live on
 *   Fleetyard.
 * - A **notification** is a card for one or more people, made by a rule that fired, sent by
 *   hand (Tell the fleet, `/notify`) or by a passage's Notify the fleet step. Fleetyard keeps
 *   it and each recipient's state; this Wheelhouse draws it in the chat's Fleet thread,
 *   grouped on the task rail by who (or what) sent it.
 *
 * Everything here is pure, so it is unit-tested.
 */
import { parseNote, REQUEST_ID, type RequestNote, type RequestVerdict } from './reviewrequests';
import type { ShipEventKind } from './shipevents';

export const NOTIFICATIONS_SCHEMA = 'fleetyard-notifications.v1';
/** What the Fleet thread reads from this Wheelhouse (`GET /api/fleet/notifications`). */
export const NOTIFY_VIEW_SCHEMA = 'wheelhouse-notifications.v1';

/* --------------------------------------------------------------- the shapes */

export const NOTIFY_KINDS = [
	'review',
	'verdict',
	'question',
	'waiting',
	'alert',
	'fyi',
	'note',
	'health'
] as const;
export type NotifyKind = (typeof NOTIFY_KINDS)[number];
export const isNotifyKind = (v: unknown): v is NotifyKind =>
	(NOTIFY_KINDS as readonly unknown[]).includes(v);

export type NotifyState = 'open' | 'dismissed' | 'handed_to_firstmate' | 'expired';
const STATES: readonly NotifyState[] = ['open', 'dismissed', 'handed_to_firstmate', 'expired'];

export type NotifyVia = 'rule' | 'default' | 'passage' | 'manual' | 'slash';
const VIAS: readonly NotifyVia[] = ['rule', 'default', 'passage', 'manual', 'slash'];

export type SourceType = 'ship' | 'member' | 'source' | 'local';
const SOURCE_TYPES: readonly SourceType[] = ['ship', 'member', 'source', 'local'];

export interface NotifyMember {
	id: string;
	name: string;
	login: string | null;
}

/** Where a notification came from. */
export interface NotifySource {
	type: SourceType;
	/** `ship` and `member`: the person. */
	member: NotifyMember | null;
	/** `ship` (and `local`): the computer. */
	ship: { id: string; name: string } | null;
	/** `source`: the fleet's event source, such as a GitHub webhook. */
	source: { id: string; name: string; preset: string } | null;
	/** The event it came from; null for a note sent by hand. */
	event: { id: string; kind: string; cursor: number | null } | null;
	via: NotifyVia;
	rule: { id: string; name: string } | null;
}

export interface NotifyPr {
	url: string;
	repo: string;
	number: number;
	title?: string;
}

/** What a notification concerns, each part optional. */
export interface NotifyAbout {
	task?: { id: string; title: string; project?: string };
	pr?: NotifyPr;
	topic?: string;
	/** Added by this Wheelhouse: the task or PR is one of the captain's own. */
	yours?: boolean;
	/** A request for feedback on a live preview (lib/fleetreview.ts), and the review on Fleetyard. */
	previewReview?: { id: string; url: string | null };
	/** A request of the fleet review loop (lib/reviewrequests.ts), and its page on Fleetyard. */
	reviewRequest?: { id: string; url: string | null };
}

/** A fleet member's verdict on the captain's live preview, on its `verdict` notification. */
export interface NotifyReview {
	verdict: 'approve' | 'changes';
	reviewer: { id: string; name: string };
	summary: string;
	/** The session the verdict came from, kept on the captain's computer. */
	session: { id: string };
}

/** A teammate's verdict on the captain's PR (lib/reviewrequests.ts), on its `verdict` notification. */
export interface NotifyPrReview {
	verdict: RequestVerdict;
	reviewer: { id: string; name: string; login: string | null };
	summary: string;
	notes: RequestNote[];
	/** Posted to GitHub as the reviewer's PR review, and where; null when not asked to be. */
	github: { posted: boolean; url: string | null } | null;
	request: string;
}

/** Who a notification was sent to, as sent. */
export type NotifyTo =
	{ fleet: true } | { people: string[] } | { team: string } | Record<string, unknown>;

export type ActionKind = 'hand_to_firstmate' | 'open' | 'reply';
export interface NotifyAction {
	kind: ActionKind;
	label: string;
	href?: string;
}

/** One notification, as its recipient reads it, with the fleet it is in. */
export interface FleetNotification {
	id: string;
	/** The fleet (its slug) it came through: added by this Wheelhouse. */
	fleet: string;
	seq: number;
	kind: NotifyKind;
	title: string;
	body: string;
	source: NotifySource;
	about: NotifyAbout;
	alsoFrom: NotifySource[];
	to: NotifyTo;
	actions: NotifyAction[];
	at: number;
	expiresAt: number | null;
	state: NotifyState;
	stateAt: number;
	/** The task Firstmate started from it, once handed. */
	task: { id: string; title: string } | null;
	/** A sample sent to the person testing alone (Send a sample event, Try it). */
	test?: boolean;
	/** Its reply goes back to this notification. */
	re?: string | null;
	/** A fleet member's verdict on the captain's live preview (lib/fleetreview.ts). */
	review?: NotifyReview;
	/** A teammate's verdict on the captain's PR, from the review loop (lib/reviewrequests.ts). */
	prReview?: NotifyPrReview;
}

/** §6.14's `GET …/notifications?after=`. */
export interface NotifyPage {
	notifications: Omit<FleetNotification, 'fleet'>[];
	seq: number;
	more: boolean;
}

/** What the browser reads: every fleet's notifications, newest last, and whether they can be had. */
export interface NotificationsView {
	schema: typeof NOTIFY_VIEW_SCHEMA;
	/** Fleet is on and this Wheelhouse can reach Fleetyard's notifications (or its preview stand-in). */
	on: boolean;
	/** Why there are none to read, in plain words, when there is a reason. */
	problem: string | null;
	fleets: { slug: string; name: string }[];
	notifications: FleetNotification[];
	/** Sends of the captain's own rules waiting on "ask me first". */
	asks: PendingSend[];
	/** Read from the preview's stand-in for Fleetyard, which can send samples. */
	preview?: boolean;
}

/* ------------------------------------------------------------- parse */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** One line of text as it may be shown: no control characters, at most `max` long. */
export function line(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim();
	return s ? s.replace(/\s+/g, ' ').slice(0, max) : null;
}

/** Plain text that keeps its line breaks, at most `max` long. */
function text(v: unknown, max: number): string {
	if (typeof v !== 'string') return '';
	return (
		v
			// eslint-disable-next-line no-control-regex
			.replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, ' ')
			.trim()
			.slice(0, max)
	);
}

const ms = (v: unknown): number | null =>
	typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null;

/** An address a page may open: http(s), or a Wheelhouse path. */
export function safeHref(v: unknown): string | null {
	const s = line(v, 2000);
	if (!s) return null;
	if (s.startsWith('/') && !s.startsWith('//')) return s;
	const u = URL.parse(s);
	return u && (u.protocol === 'https:' || u.protocol === 'http:') ? u.href : null;
}

function member(v: unknown): NotifyMember | null {
	if (!isObj(v)) return null;
	const id = line(v.id, 64);
	if (!id) return null;
	return { id, name: line(v.name) ?? 'Someone', login: line(v.login, 64) };
}

function source(v: unknown): NotifySource | null {
	if (!isObj(v)) return null;
	const type = SOURCE_TYPES.includes(v.type as SourceType) ? (v.type as SourceType) : null;
	if (!type) return null;
	const ship =
		isObj(v.ship) && line(v.ship.id, 64)
			? { id: line(v.ship.id, 64)!, name: line(v.ship.name) ?? 'a ship' }
			: null;
	const src =
		isObj(v.source) && line(v.source.id, 64)
			? {
					id: line(v.source.id, 64)!,
					name: line(v.source.name) ?? 'An event source',
					preset: line(v.source.preset, 40) ?? 'custom'
				}
			: null;
	const event =
		isObj(v.event) && line(v.event.id, 128) && line(v.event.kind, 80)
			? {
					id: line(v.event.id, 128)!,
					kind: line(v.event.kind, 80)!,
					cursor: typeof v.event.cursor === 'number' ? v.event.cursor : null
				}
			: null;
	const rule =
		isObj(v.rule) && line(v.rule.id, 64)
			? { id: line(v.rule.id, 64)!, name: line(v.rule.name, 120) ?? 'A rule' }
			: null;
	return {
		type,
		member: member(v.member),
		ship,
		source: src,
		event,
		via: VIAS.includes(v.via as NotifyVia) ? (v.via as NotifyVia) : 'manual',
		rule
	};
}

function pr(v: unknown): NotifyPr | null {
	if (!isObj(v)) return null;
	const url = safeHref(v.url);
	if (!url || url.startsWith('/')) return null;
	const n = typeof v.number === 'number' && Number.isSafeInteger(v.number) ? v.number : 0;
	const title = line(v.title, 300);
	return { url, repo: line(v.repo, 200) ?? '', number: n, ...(title ? { title } : {}) };
}

function about(v: unknown): NotifyAbout {
	if (!isObj(v)) return {};
	const out: NotifyAbout = {};
	if (isObj(v.task) && line(v.task.id, 128)) {
		const project = line(v.task.project, 100);
		out.task = {
			id: line(v.task.id, 128)!,
			title: line(v.task.title, 200) ?? line(v.task.id, 128)!,
			...(project ? { project } : {})
		};
	}
	const p = pr(v.pr);
	if (p) out.pr = p;
	const topic = line(v.topic, 64);
	if (topic) out.topic = topic;
	if (v.yours === true) out.yours = true;
	// Fleetyard's `preview_review`, or `previewReview` as this Wheelhouse keeps it.
	const pv = isObj(v.preview_review)
		? v.preview_review
		: isObj(v.previewReview)
			? v.previewReview
			: null;
	const pvId = pv ? line(pv.id, 64) : null;
	if (pv && pvId && /^prv_[A-Za-z0-9]{4,40}$/.test(pvId))
		out.previewReview = { id: pvId, url: safeHref(pv.url) };
	// Fleetyard's `review_request`, or `reviewRequest` as this Wheelhouse keeps it.
	const rr = isObj(v.review_request)
		? v.review_request
		: isObj(v.reviewRequest)
			? v.reviewRequest
			: null;
	if (rr && typeof rr.id === 'string' && REQUEST_ID.test(rr.id))
		out.reviewRequest = { id: rr.id, url: safeHref(rr.url) };
	return out;
}

/** A teammate's verdict on a PR: Fleetyard's `review` with `kind: "pr"`, or `prReview` as kept here. */
function prReview(v: unknown): NotifyPrReview | null {
	if (!isObj(v) || (v.kind !== 'pr' && v.kind !== undefined)) return null;
	if (v.verdict !== 'approve' && v.verdict !== 'comments' && v.verdict !== 'changes') return null;
	if (typeof v.request !== 'string' || !REQUEST_ID.test(v.request)) return null;
	const reviewer = isObj(v.reviewer) ? v.reviewer : {};
	const id = line(reviewer.id, 128);
	if (!id) return null;
	const gh = isObj(v.github) ? v.github : null;
	return {
		verdict: v.verdict,
		reviewer: { id, name: line(reviewer.name, 80) ?? 'Someone', login: line(reviewer.login, 64) },
		summary: text(v.summary, 2000),
		notes: Array.isArray(v.notes)
			? v.notes
					.slice(0, 50)
					.map(parseNote)
					.filter((n): n is RequestNote => !!n)
			: [],
		github: gh ? { posted: gh.posted === true, url: safeHref(gh.url) } : null,
		request: v.request
	};
}

const prReviewOf = (v: Obj) =>
	isObj(v.review) && v.review.kind === 'pr' ? prReview(v.review) : prReview(v.prReview);

function notifyReview(v: unknown): NotifyReview | null {
	if (!isObj(v) || (v.verdict !== 'approve' && v.verdict !== 'changes')) return null;
	const reviewer = isObj(v.reviewer) ? v.reviewer : {};
	const id = line(reviewer.id, 128);
	const session = isObj(v.session) ? line(v.session.id, 160) : null;
	if (!id || !session) return null;
	return {
		verdict: v.verdict,
		reviewer: { id, name: line(reviewer.name, 80) ?? 'Someone' },
		summary: text(v.summary, 1000),
		session: { id: session }
	};
}

function to(v: unknown): NotifyTo {
	if (!isObj(v)) return { fleet: true };
	if (v.fleet === true) return { fleet: true };
	if (Array.isArray(v.people))
		return {
			people: v.people
				.map((p) => line(p, 64))
				.filter((p): p is string => !!p)
				.slice(0, 50)
		};
	if (typeof v.team === 'string' && line(v.team, 64)) return { team: line(v.team, 64)! };
	return v;
}

function action(v: unknown): NotifyAction | null {
	if (!isObj(v)) return null;
	const kind = v.kind;
	if (kind !== 'hand_to_firstmate' && kind !== 'open' && kind !== 'reply') return null;
	const label = line(v.label, 40) ?? ACTION_LABEL[kind];
	if (kind !== 'open') return { kind, label };
	const href = safeHref(v.href);
	return href ? { kind, label, href } : null;
}

const ACTION_LABEL: Record<ActionKind, string> = {
	hand_to_firstmate: 'Hand to Firstmate',
	open: 'Open',
	reply: 'Reply'
};

/** One notification from Fleetyard, checked, in the fleet it came through; null when it is not one. */
export function parseNotification(v: unknown, fleet: string): FleetNotification | null {
	if (!isObj(v)) return null;
	const id = typeof v.id === 'string' && /^[A-Za-z0-9_:-]{4,80}$/.test(v.id) ? v.id : null;
	const kind = isNotifyKind(v.kind) ? v.kind : null;
	const src = source(v.source);
	const title = line(v.title, 120);
	if (!id || !kind || !src || !title) return null;
	const at = ms(v.at) ?? 0;
	const task =
		isObj(v.task) && line(v.task.id, 128)
			? { id: line(v.task.id, 128)!, title: line(v.task.title, 200) ?? line(v.task.id, 128)! }
			: null;
	return {
		id,
		fleet,
		seq: typeof v.seq === 'number' && Number.isSafeInteger(v.seq) ? v.seq : 0,
		kind,
		title,
		body: text(v.body, 1000),
		source: src,
		about: about(v.about),
		alsoFrom: Array.isArray(v.alsoFrom)
			? v.alsoFrom
					.map(source)
					.filter((s): s is NotifySource => !!s)
					.slice(0, 5)
			: [],
		to: to(v.to),
		actions: Array.isArray(v.actions)
			? v.actions
					.map(action)
					.filter((a): a is NotifyAction => !!a)
					.slice(0, 3)
			: defaultActions(kind, null),
		at,
		expiresAt: ms(v.expiresAt),
		state: STATES.includes(v.state as NotifyState) ? (v.state as NotifyState) : 'open',
		stateAt: ms(v.stateAt) ?? at,
		task,
		...(v.test === true ? { test: true } : {}),
		...(typeof v.re === 'string' ? { re: line(v.re, 80) } : {}),
		...(notifyReview(v.review) ? { review: notifyReview(v.review)! } : {}),
		...(prReviewOf(v) ? { prReview: prReviewOf(v)! } : {})
	};
}

/** §6.14's `GET …/notifications?after=`, or null when it is not one. */
export function parseNotifyPage(
	v: unknown,
	fleet: string
): (NotifyPage & { list: FleetNotification[] }) | null {
	if (!isObj(v) || !Array.isArray(v.notifications)) return null;
	const list = v.notifications
		.slice(0, 1000)
		.map((n) => parseNotification(n, fleet))
		.filter((n): n is FleetNotification => !!n);
	const seq =
		typeof v.seq === 'number' && Number.isSafeInteger(v.seq)
			? v.seq
			: Math.max(0, ...list.map((n) => n.seq));
	return { notifications: list, list, seq, more: v.more === true };
}

/* ------------------------------------------------------------ the kinds */

export interface KindWords {
	/** The card's chip after who sent it: "asks for your review". */
	chip: string;
	/** A short name, for menus. */
	name: string;
	/** Its colour, as the theme's tokens name them. */
	tone: 'sea' | 'gold' | 'warning' | 'danger' | 'teal' | 'muted';
}

export const KIND_WORDS: Record<NotifyKind, KindWords> = {
	review: { chip: 'asks for your review', name: 'Review request', tone: 'sea' },
	verdict: { chip: 'first mate’s verdict on your PR', name: 'Verdict', tone: 'gold' },
	question: { chip: 'asks a question', name: 'Question', tone: 'sea' },
	waiting: { chip: 'is blocked on you', name: 'Blocked', tone: 'warning' },
	alert: { chip: 'something failed', name: 'Alert', tone: 'danger' },
	fyi: { chip: 'for your information', name: 'For your information', tone: 'muted' },
	note: { chip: 'sent a note', name: 'Note', tone: 'teal' },
	health: { chip: 'wants a look', name: 'Health', tone: 'warning' }
};

/**
 * A notification's words: its kind's, but for a request for feedback on a live preview
 * (lib/fleetreview.ts), whose `review` asks you to look at someone's preview and whose
 * `verdict` is a fleet member's on yours, not a first mate's on a PR.
 */
export function wordsOf(n: Pick<FleetNotification, 'kind' | 'about'>): KindWords {
	if (n.about.previewReview && n.kind === 'review')
		return { ...KIND_WORDS.review, chip: 'asks for your review of a live preview' };
	if (n.about.reviewRequest && n.kind === 'review')
		return { ...KIND_WORDS.review, chip: 'asks you to review their PR' };
	if (n.about.reviewRequest && n.kind === 'verdict')
		return { ...KIND_WORDS.verdict, chip: 'verdict on your PR' };
	if (n.about.previewReview && n.kind === 'verdict')
		return { ...KIND_WORDS.verdict, chip: 'verdict on your live preview' };
	return KIND_WORDS[n.kind];
}

/** The kinds a member can send (not `health`, which never leaves the computer, nor `verdict`, which is built in). */
export const SENDABLE_KINDS: NotifyKind[] = [
	'review',
	'question',
	'waiting',
	'alert',
	'fyi',
	'note'
];

/** A kind's default actions (docs/notifications.md, "Kinds"), with the PR's when there is one. */
export function defaultActions(kind: NotifyKind, prUrl: string | null, who = ''): NotifyAction[] {
	const hand: NotifyAction = { kind: 'hand_to_firstmate', label: 'Hand to Firstmate' };
	const open: NotifyAction[] = prUrl ? [{ kind: 'open', label: 'Open PR', href: prUrl }] : [];
	const reply: NotifyAction = { kind: 'reply', label: who ? `Reply to ${who}` : 'Reply' };
	switch (kind) {
		case 'review':
			return [hand, ...open, reply];
		case 'verdict':
			return [hand, ...open];
		case 'question':
		case 'waiting':
			return [reply, hand];
		case 'alert':
			return [hand, ...open];
		case 'fyi':
			return open;
		case 'note':
			return [reply];
		case 'health':
			return [hand];
	}
}

/** How long a kind lasts, unless its PR, question or task ends it first (Fleetyard sets it; this is the preview's). */
export const KIND_TTL_DAYS: Record<NotifyKind, number | null> = {
	review: 14,
	verdict: 14,
	question: 14,
	waiting: 7,
	alert: 7,
	fyi: 3,
	note: 14,
	health: null
};

/* -------------------------------------------------- who sent it: the rail */

/** The person or source a notification came from, as the rail groups it. */
export interface Sender {
	/** `m:<login or id>` for a member, `s:<source id>` for an event source, `local` for this computer. */
	key: string;
	name: string;
	/** Their ship, or the source's preset ("GitHub"). */
	sub: string | null;
	type: 'member' | 'source' | 'local';
}

const PRESETS: Record<string, string> = { github: 'GitHub', custom: 'Custom' };
export const presetName = (p: string) => PRESETS[p] ?? p;

export function senderOf(n: Pick<FleetNotification, 'source'>): Sender {
	const s = n.source;
	if (s.type === 'source' && s.source)
		return {
			key: `s:${s.source.id}`,
			name: s.source.name,
			sub: presetName(s.source.preset),
			type: 'source'
		};
	if (s.type === 'local')
		return { key: 'local', name: 'This computer', sub: s.ship?.name ?? null, type: 'local' };
	const m = s.member;
	return {
		key: `m:${m?.login ?? m?.id ?? 'someone'}`,
		name: m?.name.split(/\s+/)[0] || 'Someone',
		sub: s.ship?.name ?? null,
		type: 'member'
	};
}

/**
 * Who a reply to a notification goes to: the person who sent it (from their ship or by
 * hand), by their login. An event source, this computer and someone Fleetyard has no login
 * for have no one to reply to, and the card says why.
 */
export function replyTarget(
	n: Pick<FleetNotification, 'source'>
): { ok: true; login: string; name: string } | { ok: false; why: string } {
	const who = senderOf(n);
	if (who.type === 'source')
		return {
			ok: false,
			why: `Sent by ${who.name}${who.sub ? ` (${who.sub})` : ''}, not a person: no one to reply to.`
		};
	if (who.type === 'local') return { ok: false, why: 'Sent by this computer: no one to reply to.' };
	const login = n.source.member?.login;
	return login
		? { ok: true, login, name: who.name }
		: { ok: false, why: `${who.name} has no Fleetyard login to reply to.` };
}

/** The Fleet thread's topic, and each sender's own (`fleet~m:maya`): the chat's thread keys. */
export const FLEET = 'fleet';
export const senderTopic = (key: string) => `${FLEET}~${key}`;
export const isFleetTopic = (t: string | null | undefined) =>
	t === FLEET || (!!t && t.startsWith(`${FLEET}~`));
/** The sender a thread key reads, or null for the whole Fleet thread (or another thread). */
export const topicSender = (t: string | null | undefined) =>
	t && t.startsWith(`${FLEET}~`) ? t.slice(FLEET.length + 1) : null;

/** Whether a notification still asks for a look: open, and not past its time. */
export const isOpen = (n: Pick<FleetNotification, 'state' | 'expiresAt'>, now: number) =>
	n.state === 'open' && (n.expiresAt === null || n.expiresAt > now);

/** Whether the Fleet thread hides it until Show handled: dismissed, or expired. */
export const isGone = (n: Pick<FleetNotification, 'state' | 'expiresAt'>, now: number) =>
	n.state === 'dismissed' ||
	n.state === 'expired' ||
	(n.state === 'open' && n.expiresAt !== null && n.expiresAt <= now);

/** One sender's row on the rail. */
export interface SenderRow {
	sender: Sender;
	open: number;
	/** The newest open one's kind and title, for the row's second line. */
	lead: Pick<FleetNotification, 'kind' | 'title' | 'at' | 'about'> | null;
	last: number;
}

/**
 * The rail's From the fleet rows: each sender with open notifications that are not about
 * one of the captain's own tasks (those sit under the task), newest first.
 */
export function senderRows(list: readonly FleetNotification[], now: number): SenderRow[] {
	const rows = new Map<string, SenderRow>();
	for (const n of list) {
		if (!isOpen(n, now) || n.about.yours) continue;
		const sender = senderOf(n);
		const r = rows.get(sender.key) ?? { sender, open: 0, lead: null, last: 0 };
		r.open++;
		if (!r.lead || n.at >= r.lead.at)
			r.lead = { kind: n.kind, title: n.title, at: n.at, about: n.about };
		r.last = Math.max(r.last, n.at);
		rows.set(sender.key, r);
	}
	return [...rows.values()].sort((a, b) => b.last - a.last);
}

/** The open notifications about each of the captain's own tasks, by task id. */
export function byTask(
	list: readonly FleetNotification[],
	now: number
): Map<string, FleetNotification[]> {
	const out = new Map<string, FleetNotification[]>();
	for (const n of list) {
		const id = n.about.yours ? n.about.task?.id : undefined;
		if (!id || !isOpen(n, now)) continue;
		out.set(id, [...(out.get(id) ?? []), n]);
	}
	return out;
}

/**
 * Marks what is the captain's own: a notification about one of their tasks, or a PR one of
 * their tasks has, gets `yours` and that task (docs/notifications.md: Fleetyard can't know).
 */
export function markYours<T extends Pick<FleetNotification, 'about'>>(
	list: readonly T[],
	tasks: readonly {
		id: string;
		shortTitle?: string;
		title: string;
		projectId?: string;
		pr?: { url: string } | null;
	}[]
): T[] {
	return list.map((n) => {
		const byId = n.about.task ? tasks.find((t) => t.id === n.about.task!.id) : undefined;
		const byPr = n.about.pr ? tasks.find((t) => t.pr?.url === n.about.pr!.url) : undefined;
		const t = byId ?? byPr;
		if (!t) return n;
		return {
			...n,
			about: {
				...n.about,
				yours: true,
				task: n.about.task ?? {
					id: t.id,
					title: t.shortTitle || t.title,
					...(t.projectId ? { project: t.projectId } : {})
				}
			}
		};
	});
}

/** The rail's Fleet row: how many are open, how many ask something of the captain, and from whom. */
export function fleetSummary(list: readonly FleetNotification[], now: number) {
	const open = list.filter((n) => isOpen(n, now));
	const asking = open.filter((n) => n.kind !== 'fyi' && n.kind !== 'note');
	const names = [...new Set(open.map((n) => senderOf(n).name))];
	return { open: open.length, asking: asking.length, names };
}

/** The kinds that ring the ship's bell: each asks something of the captain (`fyi` and `note` don't). */
export const RINGS: readonly NotifyKind[] = ['review', 'verdict', 'question', 'waiting', 'alert'];

/** A new notification as a ship's bell alert (kind `fleet`), opening the Fleet thread. */
export function fleetAlert(n: FleetNotification) {
	const who = senderOf(n);
	return {
		id: `fleet:${n.fleet}:${n.id}`,
		kind: 'fleet' as const,
		taskId: null,
		projectId: n.about.task?.project ?? null,
		title: `${who.name} ${wordsOf(n).chip}`.slice(0, 120),
		text: n.title,
		captain: n.kind !== 'alert',
		actions: [
			{
				kind: 'open' as const,
				label: 'Open the Fleet thread',
				href: `/?thread=${FLEET}`,
				external: false
			},
			{
				kind: 'note' as const,
				label: 'Hand to Firstmate',
				text: handNote(n),
				requestId: handId(n),
				sent: 'Handed to Firstmate'
			}
		]
	};
}

/* ------------------------------------------------------- Hand to Firstmate */

/** Every Hand to Firstmate starts with this request id, so a second tap sends nothing new. */
export const HAND_ASK = 'wh-notify-';
export const handId = (n: Pick<FleetNotification, 'id'>) => `${HAND_ASK}${n.id}`;

const HAND_ASKS: Record<NotifyKind, string> = {
	review:
		'Please review it for me: read the PR, and draft the review you would leave, for me to check before anything is posted.',
	verdict: 'Please address it: start a task on that PR to work through the changes asked for.',
	question: 'Please look into it and draft an answer for me.',
	waiting: 'Please see what they are waiting on and start a task to unblock them.',
	alert: 'Please find out what failed and why, and start a task to fix it.',
	fyi: 'Nothing is asked: tell me if it touches any of our work.',
	note: 'Please take it on as a task if there is something to do.',
	health: 'Please look into it.'
};

/** The note Firstmate gets: who sent it, what about, the PR or task, and the body. */
export function handNote(n: FleetNotification): string {
	const who = senderOf(n);
	const from =
		who.type === 'source'
			? `${who.name} (${who.sub ?? 'an event source'})`
			: `${n.source.member?.name ?? who.name}${n.source.ship ? ` (their ship ${n.source.ship.name})` : ''}`;
	const lines = [`A fleet notification from ${from}, ${wordsOf(n).chip}: ${n.title}`];
	if (n.body) lines.push(n.body);
	if (n.about.pr)
		lines.push(`PR: ${n.about.pr.url}${n.about.pr.title ? ` (${n.about.pr.title})` : ''}`);
	if (n.about.task)
		lines.push(
			`Their task: ${n.about.task.title}${n.about.task.project ? ` (project ${n.about.task.project})` : ''}`
		);
	if (n.source.rule) lines.push(`Sent by their rule "${n.source.rule.name}".`);
	lines.push(HAND_ASKS[n.kind]);
	lines.push(`Reply to this note naming the task you start. (Fleet notification ${n.id}.)`);
	return lines.join('\n');
}

/** The task Firstmate's reply names (its id, its PR or its preview), when it names one of the fleet's. */
export function startedTask<T extends { id: string; title: string; shortTitle?: string }>(
	reply: string | null | undefined,
	tasks: readonly T[]
): T | null {
	if (!reply) return null;
	const words = reply.toLowerCase();
	return (
		tasks.find(
			(t) =>
				t.id.length >= 3 &&
				new RegExp(`(^|[^a-z0-9-])${escape(t.id.toLowerCase())}($|[^a-z0-9-])`).test(words)
		) ?? null
	);
}
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/* ------------------------------------------------------------- sending */

/** A notification to send (`POST …/notifications`). Fleetyard fills in the rest. */
export interface OutgoingNotification {
	clientId: string;
	kind: NotifyKind;
	to: NotifyTo;
	title: string;
	body?: string;
	about?: NotifyAbout;
	actions?: NotifyAction[];
	source: {
		via: NotifyVia;
		event?: { id: string; kind: string };
		rule?: { id: string; name: string };
	};
	re?: string;
}

/** What `/notify` (and Tell the fleet's recipient box) understands as recipients. */
export function parseRecipients(word: string): NotifyTo | null {
	const w = word.trim().replace(/^@/, '');
	if (!w) return null;
	if (/^(fleet|everyone|all)$/i.test(w)) return { fleet: true };
	const team = /^team[:/](.+)$/i.exec(w);
	if (team)
		return /^[a-z0-9][a-z0-9._-]{0,62}$/i.test(team[1]) ? { team: team[1].toLowerCase() } : null;
	const people = w
		.split(',')
		.map((p) => p.trim().replace(/^@/, ''))
		.filter(Boolean);
	return people.length && people.every((p) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(p))
		? { people }
		: null;
}

/** Who a notification goes to, in words: "the fleet", "Maya and Jonas", "the platform team". */
export function toWords(t: NotifyTo): string {
	if ('fleet' in t && t.fleet === true) return 'the fleet';
	if ('team' in t && typeof t.team === 'string') return `the ${t.team} team`;
	if ('people' in t && Array.isArray(t.people)) {
		const p = t.people as string[];
		return p.length <= 1 ? (p[0] ?? 'no one') : `${p.slice(0, -1).join(', ')} and ${p.at(-1)}`;
	}
	if ('requested_reviewers' in t) return 'the requested reviewers';
	if ('pr_author' in t) return 'the PR’s author';
	if ('actor' in t) return 'whoever did it';
	if ('role' in t) return `every ${String(t.role)}`;
	return 'the fleet';
}

/** `/notify <fleet | login | team:slug> <message>`: what it sends, or why it can't. */
export type NotifyCommand =
	| { ok: true; to: NotifyTo; kind: NotifyKind; title: string; body: string }
	| { ok: false; why: string };

export const NOTIFY_USAGE = 'Use /notify <fleet | login | team:slug> <message>.';

export function parseNotifyCommand(text: string): NotifyCommand | null {
	const m = /^\/notify(?:\s+([\s\S]*))?$/i.exec(text.trim());
	if (!m) return null;
	const rest = (m[1] ?? '').trim();
	const space = rest.search(/\s/);
	if (!rest || space < 0) return { ok: false, why: NOTIFY_USAGE };
	const to = parseRecipients(rest.slice(0, space));
	if (!to)
		return {
			ok: false,
			why: `“${rest.slice(0, space)}” is not someone to notify. ${NOTIFY_USAGE}`
		};
	const message = rest.slice(space).trim();
	const kind: NotifyKind = /\?\s*$/.test(message)
		? 'question'
		: /\b(blocked|stuck)\b/i.test(message)
			? 'waiting'
			: 'note';
	const { title, body } = titleBody(message);
	return { ok: true, to, kind, title, body };
}

/** A message as a title (its first line, at most 120) and the rest as the body. */
export function titleBody(message: string): { title: string; body: string } {
	const m = message.trim();
	const first = m.split('\n')[0].trim();
	if (first.length <= 120 && !m.slice(first.length).trim()) return { title: first, body: '' };
	if (first.length <= 120)
		return { title: first, body: m.slice(first.length).trim().slice(0, 1000) };
	return { title: `${first.slice(0, 117).trimEnd()}…`, body: m.slice(0, 1000) };
}

/* -------------------------------------------------- @mentions in the chat */

/**
 * Who one or more `@` mentions in the chat's box send to, together: the fleet if any names it,
 * else the people named; a team only on its own (one notification has one kind of recipient).
 */
export function mentionsTo(list: readonly NotifyTo[]): NotifyTo | null {
	if (!list.length) return null;
	if (list.some((t) => 'fleet' in t && t.fleet === true)) return { fleet: true };
	const teams = list.filter((t) => 'team' in t && typeof t.team === 'string');
	if (teams.length) return teams.length === list.length && teams.length === 1 ? teams[0] : null;
	const people = list.flatMap((t) => ('people' in t ? (t.people as string[]) : []));
	return people.length ? { people: [...new Set(people)] } : null;
}

/** A mention's words in the box: `@fleet`, `@maya`, `@team:platform`. */
export function mentionLabel(to: NotifyTo): string {
	if ('fleet' in to && to.fleet === true) return '@fleet';
	if ('team' in to && typeof to.team === 'string') return `@team:${to.team}`;
	if ('people' in to && Array.isArray(to.people)) return `@${(to.people as string[]).join(', @')}`;
	return '@fleet';
}

const ABOUT_TITLES: Partial<Record<NotifyKind, (t: string) => string>> = {
	review: (t) => `Review: ${t}`,
	question: (t) => `A question about ${t}`,
	waiting: (t) => `Blocked: ${t}`,
	alert: (t) => `Something failed: ${t}`,
	fyi: (t) => `For your information: ${t}`
};

/**
 * What a message to the fleet says: about a task, a kind other than a note is titled by the
 * task ("Review: <task>") with the words as its body; otherwise the words are title and body.
 * Null when there is nothing to say.
 */
export function fleetMessage(
	kind: NotifyKind,
	words: string,
	taskTitle: string | null
): { title: string; body: string } | null {
	const w = words.trim();
	const head = taskTitle ? ABOUT_TITLES[kind]?.(taskTitle) : undefined;
	if (head) return { title: head.slice(0, 120), body: w.slice(0, 1000) };
	return w ? titleBody(w) : null;
}

/** A task (and its PR, when on GitHub) as a notification is about it. */
export function aboutTask(task: {
	id: string;
	shortTitle: string;
	projectId: string;
	pr?: { url: string } | null;
}): NotifyAbout {
	const pr = task.pr?.url && /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(task.pr.url);
	return {
		task: {
			id: task.id,
			title: task.shortTitle,
			...(task.projectId !== 'unassigned' ? { project: task.projectId } : {})
		},
		...(pr && task.pr
			? { pr: { url: task.pr.url, repo: pr[1], number: Number(pr[2]), title: task.shortTitle } }
			: {})
	};
}

/**
 * The team fleet a message sent by hand goes to: the one picked (beside the mention), the
 * captain's only one, or the current fleet while it is one of them. With several and none of
 * those, nothing guesses between them: the answer says to pick one.
 */
export function handFleet(
	fleets: readonly { slug: string; name: string }[],
	picked: string | null,
	current: string | null
): { ok: true; slug: string } | { ok: false; why: string } {
	if (picked)
		return fleets.some((f) => f.slug === picked)
			? { ok: true, slug: picked }
			: { ok: false, why: 'Name one of your fleets.' };
	if (!fleets.length) return { ok: false, why: 'This computer is in no team fleet yet.' };
	if (fleets.length === 1) return { ok: true, slug: fleets[0].slug };
	if (current && fleets.some((f) => f.slug === current)) return { ok: true, slug: current };
	return {
		ok: false,
		why: `You are in ${fleets.length} fleets (${fleets.map((f) => f.name).join(', ')}): pick the one to tell beside the mention.`
	};
}

/* ---------------------------------------------------------------- rules */

/** The event kinds a member's rule can be on: their ship's, and `ship.task.waiting` once it is sent. */
export const RULE_EVENTS: {
	kind: ShipEventKind | 'ship.task.waiting';
	name: string;
	offered: boolean;
}[] = [
	{ kind: 'ship.pr.raised', name: 'A PR is raised', offered: true },
	{ kind: 'ship.pr.merged', name: 'A PR merges', offered: true },
	{ kind: 'ship.pr.closed', name: 'A PR is closed', offered: true },
	{ kind: 'ship.preview.ready', name: 'A preview is ready', offered: true },
	{ kind: 'ship.task.waiting', name: 'A task is blocked', offered: true },
	{ kind: 'ship.task.step', name: 'A task reaches a step', offered: true },
	{ kind: 'ship.document.added', name: 'A report is written', offered: true },
	{ kind: 'ship.task.dispatched', name: 'A task is dispatched', offered: false },
	{ kind: 'ship.screenshot.added', name: 'A screenshot is taken', offered: false }
];
export type RuleEvent = (typeof RULE_EVENTS)[number]['kind'];
export const isRuleEvent = (v: unknown): v is RuleEvent => RULE_EVENTS.some((e) => e.kind === v);
export const eventName = (k: string) => RULE_EVENTS.find((e) => e.kind === k)?.name ?? k;

export type SendMode = 'auto' | 'ask' | 'off';
export const SEND_WORDS: Record<SendMode, string> = {
	auto: 'Send automatically',
	ask: 'Ask me first',
	off: 'Don’t send'
};

/** A member's rule (docs/notifications.md, "Rules"). */
export interface NotifyRule {
	id: string;
	name: string;
	on: RuleEvent;
	/** Projects it covers; null for all. */
	projects: string[] | null;
	/** For `ship.task.step`: the step's name, such as "Landed". */
	match: string | null;
	to: NotifyTo;
	as: NotifyKind;
	send: SendMode;
	title: string | null;
	enabled: boolean;
	made: { via: 'chat' | 'settings' | 'passage'; at: number; words?: string };
	fired: number;
	lastFiredAt: number | null;
}

/** What an event kind does when no rule covers it. */
export interface KindDefault {
	send: SendMode;
	to: NotifyTo;
	as: NotifyKind;
}

/** Until the captain chooses (docs/notifications.md): nothing goes anywhere they haven't seen once. */
export const DEFAULTS: Record<RuleEvent, KindDefault> = {
	'ship.pr.raised': { send: 'ask', to: { fleet: true }, as: 'review' },
	'ship.task.waiting': { send: 'ask', to: { fleet: true }, as: 'waiting' },
	'ship.preview.ready': { send: 'ask', to: { fleet: true }, as: 'fyi' },
	'ship.pr.merged': { send: 'off', to: { fleet: true }, as: 'fyi' },
	'ship.pr.closed': { send: 'off', to: { fleet: true }, as: 'fyi' },
	'ship.document.added': { send: 'off', to: { fleet: true }, as: 'fyi' },
	'ship.task.step': { send: 'off', to: { fleet: true }, as: 'fyi' },
	'ship.task.dispatched': { send: 'off', to: { fleet: true }, as: 'fyi' },
	'ship.screenshot.added': { send: 'off', to: { fleet: true }, as: 'fyi' }
};

/** The event a rule looks at: a ship event, or the step a passage reached. */
export interface RuleInput {
	id: string;
	kind: RuleEvent;
	task: { id: string; title: string; project?: string };
	step?: string;
	pr?: NotifyPr;
	item?: { name: string; url: string };
}

export type Decision = {
	send: 'auto' | 'ask';
	to: NotifyTo;
	as: NotifyKind;
	via: 'rule' | 'default' | 'passage';
	rule: NotifyRule | null;
} | null;

/**
 * What a ship event does: the first rule that matches wins (one for its project before one
 * for all projects, then the newest), else its kind's default; null when it sends nothing.
 */
export function decide(
	e: RuleInput,
	rules: readonly NotifyRule[],
	defaults: Partial<Record<RuleEvent, KindDefault>> = {}
): Decision {
	const matches = rules
		.filter(
			(r) =>
				r.enabled &&
				r.on === e.kind &&
				(!r.projects || (!!e.task.project && r.projects.includes(e.task.project))) &&
				(!r.match || (e.step ?? '').toLowerCase() === r.match.toLowerCase())
		)
		.sort((a, b) => Number(!a.projects) - Number(!b.projects) || b.made.at - a.made.at);
	const rule = matches[0];
	if (rule)
		return rule.send === 'off'
			? null
			: {
					send: rule.made.via === 'passage' ? 'auto' : rule.send,
					to: rule.to,
					as: rule.as,
					via: rule.made.via === 'passage' ? 'passage' : 'rule',
					rule
				};
	const d = defaults[e.kind] ?? DEFAULTS[e.kind];
	return d.send === 'off' ? null : { send: d.send, to: d.to, as: d.as, via: 'default', rule: null };
}

/** The title a rule's notification gets: its own template, else the kind's words over the event. */
export function ruleTitle(e: RuleInput, as: NotifyKind, template: string | null = null): string {
	const what = e.pr?.title || e.task.title;
	if (template)
		return (
			line(
				template
					.replaceAll('{task}', e.task.title)
					.replaceAll('{project}', e.task.project ?? '')
					.replaceAll('{step}', e.step ?? '')
					.replaceAll('{pr}', e.pr ? `${e.pr.repo}#${e.pr.number}` : '')
					.replaceAll('{title}', what),
				120
			) ?? what
		);
	const words: Partial<Record<RuleEvent, string>> = {
		'ship.pr.raised': as === 'review' ? `Review: ${what}` : `PR raised: ${what}`,
		'ship.pr.merged': `Merged: ${what}`,
		'ship.pr.closed': `Closed: ${what}`,
		'ship.preview.ready': `Preview ready: ${e.task.title}`,
		'ship.task.waiting': `Blocked: ${e.task.title}`,
		'ship.task.step': `${e.task.title} reached ${e.step ?? 'a step'}`,
		'ship.document.added': `Report written: ${e.task.title}`,
		'ship.task.dispatched': `Started: ${e.task.title}`
	};
	return (line(words[e.kind] ?? what, 120) ?? what).slice(0, 120);
}

/** The notification a decision sends for an event. */
export function ruleNotification(
	e: RuleInput,
	d: NonNullable<Decision>,
	clientId: string
): OutgoingNotification {
	const href = e.pr?.url ?? e.item?.url ?? null;
	const actions = defaultActions(d.as, e.pr?.url ?? null).filter((a) => a.kind !== 'open');
	if (href)
		actions.splice(d.as === 'fyi' ? 0 : 1, 0, {
			kind: 'open',
			label: e.pr ? 'Open PR' : 'Open',
			href
		});
	return {
		clientId,
		kind: d.as,
		to: d.to,
		title: ruleTitle(e, d.as, d.rule?.title ?? null),
		body: e.pr?.title && e.pr.title !== e.task.title ? e.pr.title : '',
		about: {
			task: e.task,
			...(e.pr ? { pr: e.pr } : {})
		},
		actions: actions.slice(0, 3),
		source: {
			via: d.via,
			event: { id: e.id, kind: e.kind },
			...(d.rule ? { rule: { id: d.rule.id, name: d.rule.name } } : {})
		}
	};
}

/** A rule's plain words: "When a PR is raised on tidepool, ask the fleet for review, automatically." */
export function ruleWords(
	r: Pick<NotifyRule, 'on' | 'projects' | 'match' | 'to' | 'as' | 'send'>
): string {
	const on = r.on === 'ship.task.step' && r.match ? `A task reaches ${r.match}` : eventName(r.on);
	const where = r.projects?.length ? ` on ${r.projects.join(', ')}` : '';
	return `${on}${where} → ${KIND_WORDS[r.as].name.toLowerCase()} to ${toWords(r.to)}`;
}

/** "Send this to the fleet?": a rule's (or default's) send waiting on the captain. */
export interface PendingSend {
	id: string;
	fleet: string;
	/** The fleet's name, when it was known. */
	fleetName?: string;
	at: number;
	event: { id: string; kind: string };
	draft: OutgoingNotification;
	rule: { id: string; name: string } | null;
	/** The event kind, so Always and Never can change its rule or default. */
	on: RuleEvent;
	project: string | null;
}

/** A sent notification, as Sent lately lists it. */
export interface SentRecord {
	id: string | null;
	fleet: string;
	/** The fleet's name, when it was known. */
	fleetName?: string;
	at: number;
	kind: NotifyKind;
	title: string;
	to: NotifyTo;
	via: NotifyVia;
	rule: string | null;
	/** How many it reached, and how many handed it to their Firstmate, when Fleetyard said. */
	recipients: number | null;
	handed: number | null;
	error: string | null;
}

/* ------------------------------------------------ rules from plain words */

/**
 * Firstmate's proposal of a rule, at the end of a reply: a fenced `fleet-alert` block,
 * which the chat shows as a card with **Keep this alert**.
 *
 *     ```fleet-alert
 *     name: PRs on tidepool → fleet review
 *     on: ship.pr.raised
 *     projects: tidepool
 *     to: fleet
 *     as: review
 *     send: auto
 *     ```
 *
 * `projects` is a comma list or `all`; `to` is `fleet`, logins (`maya, jonas`) or
 * `team:<slug>`; `match` names a step for `ship.task.step`; `send` is `auto` or `ask`. A
 * block with any other line, or a value that isn't one of these, is not a proposal and
 * shows as the code block it is.
 */
export type RuleDraft = Pick<
	NotifyRule,
	'name' | 'on' | 'projects' | 'match' | 'to' | 'as' | 'send' | 'title'
>;

const ALERT_BLOCK = /^```fleet-alert[ \t]*\r?\n([\s\S]*?)\r?\n?```[ \t]*$/gm;
const ALERT_FIELDS = ['name', 'on', 'projects', 'match', 'to', 'as', 'send', 'title'];

export function parseAlertBlock(body: string): RuleDraft | null {
	const f = new Map<string, string>();
	for (const raw of body.split(/\r?\n/)) {
		const l = raw.trim();
		if (!l) continue;
		const m = /^([a-z]+)\s*:\s*(.*)$/i.exec(l);
		if (!m) return null;
		const k = m[1].toLowerCase();
		if (!ALERT_FIELDS.includes(k) || f.has(k)) return null;
		f.set(k, m[2].trim());
	}
	const on = f.get('on');
	const as = f.get('as') ?? (on ? DEFAULTS[on as RuleEvent]?.as : undefined);
	if (!isRuleEvent(on) || !isNotifyKind(as) || as === 'health' || as === 'verdict') return null;
	const to = parseRecipients(f.get('to') ?? 'fleet');
	const send = (f.get('send') ?? 'ask') as SendMode;
	if (!to || (send !== 'auto' && send !== 'ask')) return null;
	const projectsWord = f.get('projects') ?? 'all';
	const projects = /^(all|any|\*)?$/i.test(projectsWord)
		? null
		: projectsWord.split(/[\s,]+/).filter(Boolean);
	if (projects && !projects.every((p) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(p))) return null;
	const match = f.get('match') || null;
	const draft = { on, projects, match, to, as, send };
	return {
		...draft,
		name: line(f.get('name'), 80) ?? ruleWords(draft),
		title: line(f.get('title'), 120)
	};
}

/** A reply's proposals, in order, and its words without their blocks. */
export function fleetAlerts(text: string): { words: string; alerts: RuleDraft[] } {
	if (!text.includes('```fleet-alert')) return { words: text, alerts: [] };
	const alerts: RuleDraft[] = [];
	const words = text.replace(ALERT_BLOCK, (block, body: string) => {
		const r = parseAlertBlock(body);
		if (!r) return block;
		alerts.push(r);
		return '';
	});
	return alerts.length
		? { words: words.replace(/\n{3,}/g, '\n\n').trim(), alerts }
		: { words: text, alerts };
}

/** Whether a kept rule is the one a proposal describes. */
export const sameRule = (a: RuleDraft, b: RuleDraft) =>
	a.on === b.on &&
	a.as === b.as &&
	(a.match ?? '') === (b.match ?? '') &&
	JSON.stringify(a.projects ?? null) === JSON.stringify(b.projects ?? null) &&
	JSON.stringify(a.to) === JSON.stringify(b.to);

/** The words the Fleet alerts panel sends Firstmate, to turn the captain's plain words into a rule. */
export function alertAsk(words: string): string {
	return [
		`Set up a fleet alert: ${words.trim()}`,
		'Answer with a fleet-alert block (see the manage-wheelhouse chat reference) for me to keep, and say in a line what it will do.'
	].join('\n');
}
