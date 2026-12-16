import { live } from './live.svelte';
import { SESSION_HEADER } from './messages';
import { sendToInbox } from './chat.svelte';
import {
	handId,
	handNote,
	type FleetNotification,
	type NotificationsView,
	type NotifyKind,
	type NotifyState,
	type NotifyTo,
	type NotifyAbout,
	type RuleDraft
} from '$lib/notifications';

/**
 * The browser's side of fleet notifications (lib/notifications.ts): the view as the event
 * stream last sent it (`live.notifications`), and what the captain does to a card or sends
 * by hand. Each change shows at once; the server's own update follows on the stream, and a
 * refused one is put back.
 */

type Result = { ok: true; value?: unknown } | { ok: false; error: string };

async function post(path: string, body: unknown, token: string, method = 'POST'): Promise<Result> {
	try {
		const res = await fetch(path, {
			method,
			headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
			body: method === 'DELETE' ? undefined : JSON.stringify(body)
		});
		const data = (await res.json().catch(() => null)) as { message?: string } | null;
		return res.ok
			? { ok: true, value: data }
			: { ok: false, error: data?.message ?? `Wheelhouse answered ${res.status}.` };
	} catch {
		return { ok: false, error: 'Could not reach the Wheelhouse server.' };
	}
}

/** The view now, or null while Fleet's notifications are off (or not heard yet). */
export const notifications = (): NotificationsView | null => live.notifications;

let asked = false;
/** Reads the view once, for a page that opened before the stream said (it says on connect). */
export async function loadNotifications(): Promise<void> {
	if (asked || live.notifications) return;
	asked = true;
	try {
		const res = await fetch('/api/fleet/notifications');
		if (res.ok && !live.notifications) live.notifications = (await res.json()) as NotificationsView;
	} catch {
		// the stream will say
	}
}

/** Changes the cards shown at once, before the server answers. */
function patch(match: (n: FleetNotification) => boolean, change: Partial<FleetNotification>) {
	const v = live.notifications;
	if (!v) return () => {};
	const before = v;
	live.notifications = {
		...v,
		notifications: v.notifications.map((n) => (match(n) ? { ...n, ...change } : n))
	};
	return () => {
		if (live.notifications && live.notifications !== before) live.notifications = before;
	};
}

const same = (n: Pick<FleetNotification, 'fleet' | 'id'>) => (x: FleetNotification) =>
	x.fleet === n.fleet && x.id === n.id;

/** Dismiss (or Undo, Bring back) one card. */
export async function setNotifyState(
	n: Pick<FleetNotification, 'fleet' | 'id'>,
	state: Exclude<NotifyState, 'expired'>,
	token: string,
	task: { id: string; title: string } | null = null
): Promise<Result> {
	const undo = patch(same(n), { state, stateAt: Date.now(), ...(task ? { task } : {}) });
	const r = await post(
		'/api/fleet/notifications/state',
		{ fleet: n.fleet, id: n.id, state, task },
		token
	);
	if (!r.ok) undo();
	return r;
}

/** Clear: every open card the thread shows (one sender's, or all of them). */
export async function clearNotifications(
	shown: readonly FleetNotification[],
	all: boolean,
	token: string
): Promise<Result> {
	const open = shown.filter((n) => n.state === 'open');
	if (!open.length) return { ok: true };
	// Made for this one change, never kept: a plain Set.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const ids = new Set(open.map((n) => `${n.fleet}/${n.id}`));
	const undo = patch((x) => ids.has(`${x.fleet}/${x.id}`), {
		state: 'dismissed',
		stateAt: Date.now()
	});
	const upTo: Record<string, number> = {};
	for (const n of open) upTo[n.fleet] = Math.max(upTo[n.fleet] ?? 0, n.seq);
	const r = await post(
		'/api/fleet/notifications/clear',
		all ? { upTo } : { ids: open.map((n) => ({ fleet: n.fleet, id: n.id })) },
		token
	);
	if (!r.ok) undo();
	return r;
}

/**
 * Hand to Firstmate: a note to Firstmate's inbox (request id `wh-notify-<id>`, so a second
 * tap sends nothing new), then the card says so.
 */
export async function handToFirstmate(n: FleetNotification, token: string): Promise<Result> {
	const sent = await sendToInbox(handNote(n), token, null, handId(n));
	if (!sent.ok) return { ok: false, error: sent.error };
	return setNotifyState(n, 'handed_to_firstmate', token);
}

/** A message the captain sent the fleet from the chat, shown where it was sent (`where`), this visit. */
export interface SentToFleet {
	id: string;
	at: number;
	/** The focused task's (`task:<id>`) or the thread's (`thread:<topic>`) conversation. */
	where: string;
	kind: NotifyKind;
	to: NotifyTo;
	title: string;
	body: string;
	/** How many it reached, when Fleetyard said. */
	recipients: number | null;
	/** The fleet it went to, kept when the captain is in several. */
	fleet?: string | null;
}
export const sentToFleet = $state<{ list: SentToFleet[] }>({ list: [] });

/** One sent by hand: an `@` mention in the chat (`manual`), `/notify` (`slash`), or a reply to a card. */
export async function sendNotification(
	body: {
		fleet?: string;
		kind: NotifyKind;
		to: NotifyTo;
		title: string;
		body?: string;
		about?: NotifyAbout;
		via: 'manual' | 'slash';
		re?: string;
	},
	token: string
): Promise<Result> {
	return post(
		'/api/fleet/notifications',
		{ ...body, clientId: `wh-${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}` },
		token
	);
}

/** "Send this to the fleet?": Send, Not this time, Always or Never. */
export async function answerAsk(
	id: string,
	choice: 'send' | 'skip' | 'always' | 'never',
	token: string
): Promise<Result> {
	const v = live.notifications;
	const before = v;
	if (v) live.notifications = { ...v, asks: v.asks.filter((a) => a.id !== id) };
	const r = await post('/api/fleet/notifications/asks', { id, choice }, token);
	if (!r.ok && before) live.notifications = before;
	return r;
}

/** The preview's Send a sample. */
export const sendSample = (kind: string, token: string) =>
	post('/api/fleet/notifications/sample', { kind }, token);

/** Keeps a rule (Keep this alert, or Fleet → Alerts). */
export const keepRule = (rule: Partial<RuleDraft> & Record<string, unknown>, token: string) =>
	post('/api/fleet/alerts', { rule }, token);

export const deleteRule = (id: string, token: string) =>
	post(`/api/fleet/alerts?id=${encodeURIComponent(id)}`, null, token, 'DELETE');

export const setKindDefault = (on: string, d: Record<string, unknown>, token: string) =>
	post('/api/fleet/alerts', { default: { on, ...d } }, token);
