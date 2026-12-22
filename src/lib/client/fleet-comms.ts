import { SESSION_HEADER } from '$lib/client/messages';
import type {
	CommsEvent,
	CommsLive,
	CommsPage,
	CommsPerson,
	CommsSnapshot,
	CommsStreamEvent,
	CommsTopic
} from '$lib/comms';

/**
 * Wheelhouse's transport for Fleetyard's `<fleet-comms>` element (wheelhouse-cloud
 * docs/fleet-comms-element.md, "The transport"): everything goes through Wheelhouse's own
 * server. A snapshot, a catch-up, a post, a read and asking the captain's first mate to
 * review a PR are `/api/fleet/comms*`, which sign them with this Mac's pairing; what the fleet does live comes on Wheelhouse's own event
 * stream (`comms`), from the log this Mac's connector keeps as it hears the fleet on its
 * socket. While the connector isn't live, the element catches up every so often instead.
 */

/** The messages the element's `subscribe` hears (its `TransportMessage`). */
export type CommsMessage =
	| { t: 'event'; event: CommsEvent }
	| { t: 'presence'; people: CommsPerson[] }
	| { t: 'read'; topic: string; cursor: number }
	| { t: 'status'; state: CommsLive; text: string }
	| { t: 'stale' };

export interface CommsTransport {
	readonly me: string;
	snapshot(): Promise<CommsSnapshot>;
	since(cursor: number): Promise<CommsPage>;
	subscribe(from: number, fn: (m: CommsMessage) => void): () => void;
	post(p: {
		topic?: string;
		text: string;
		answer?: boolean;
		clientId: string;
		/** Who the message @mentions, people and first mates (`<fleet-chat>`). */
		mentions?: { id: string; mate: boolean }[];
	}): Promise<{ event: CommsEvent }>;
	markRead(topic: string, cursor: number): Promise<unknown>;
	headsDown(on: boolean): Promise<{ headsDown: boolean; people: CommsPerson[] } | null>;
	/** Sends the captain's own first mate to review a PR topic: only Wheelhouse can. */
	askMate(topic: string): Promise<{ event: CommsEvent; opened: boolean }>;
	// Crew chat (`<fleet-chat>`'s FleetChatTransport, the crew chat contract §7).
	history(topic: string, before: number): Promise<{ events: CommsEvent[]; more: boolean }>;
	createChannel(c: {
		name: string;
		purpose?: string;
		clientId: string;
	}): Promise<{ topic: CommsTopic; event: CommsEvent }>;
	renameChannel(
		topic: string,
		c: { name?: string; purpose?: string }
	): Promise<{ topic: CommsTopic }>;
	archiveChannel(topic: string, archived: boolean): Promise<{ topic: CommsTopic }>;
	editPost(cursor: number, text: string): Promise<{ post: CommsEvent }>;
	deletePost(cursor: number): Promise<{ post: CommsEvent }>;
}

export interface TransportDeps {
	slug: string;
	/** The page's session token, read at each change. */
	token: () => string;
	/** Fleet comms from Wheelhouse's event stream; returns a function that stops listening. */
	listen: (fn: (e: CommsStreamEvent) => void) => () => void;
	/** Something the element can't show itself, such as why Heads down didn't change. */
	notice?: (text: string) => void;
	fetch?: typeof fetch;
	/** How often to catch up while the connector isn't live. */
	pollMs?: number;
}

export const STATUS_TEXT: Record<CommsLive, string> = {
	live: 'Live',
	retry: 'Reconnecting…',
	off: 'Not live: catching up every half minute'
};

const POLL_MS = 30_000;

export function wheelhouseTransport(d: TransportDeps): CommsTransport {
	const get = d.fetch ?? ((...a: Parameters<typeof fetch>) => fetch(...a));
	const slug = encodeURIComponent(d.slug);
	let me = '';
	let live: CommsLive = 'off';

	async function ask<T>(url: string, body?: unknown): Promise<T> {
		let r: Response;
		try {
			r = await get(
				url,
				body === undefined
					? { headers: { accept: 'application/json' } }
					: {
							method: 'POST',
							headers: { 'content-type': 'application/json', [SESSION_HEADER]: d.token() },
							body: JSON.stringify({ fleet: d.slug, ...body })
						}
			);
		} catch {
			throw new Error('Wheelhouse could not be reached. Try again.');
		}
		const got = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
		if (!r.ok || !got)
			throw new Error(got?.message ?? `Wheelhouse could not do that (${r.status}).`);
		return got;
	}

	return {
		get me() {
			return me;
		},
		async snapshot() {
			const s = await ask<CommsSnapshot & { live?: CommsLive }>(`/api/fleet/comms?fleet=${slug}`);
			if (s.me) me = s.me;
			if (s.live) live = s.live;
			return s;
		},
		since: (cursor) => ask<CommsPage>(`/api/fleet/comms?fleet=${slug}&after=${cursor}`),
		subscribe(from, fn) {
			let floor = from;
			let poll: ReturnType<typeof setInterval> | null = null;
			const status = (state: CommsLive) => {
				live = state;
				fn({ t: 'status', state, text: STATUS_TEXT[state] });
				// Not hearing the fleet live: catch up now and then instead.
				if (state === 'live' && poll) {
					clearInterval(poll);
					poll = null;
				} else if (state !== 'live' && !poll) {
					poll = setInterval(() => fn({ t: 'stale' }), d.pollMs ?? POLL_MS);
				}
			};
			const stop = d.listen((e) => {
				if (e.fleet === '*') return fn({ t: 'stale' });
				if (e.fleet !== d.slug) return;
				switch (e.t) {
					case 'event':
						if (e.event.cursor <= floor) return;
						floor = e.event.cursor;
						return fn({ t: 'event', event: e.event });
					// The log started again from a snapshot: catch up from the cursor the view has.
					case 'reset':
						return fn({ t: 'stale' });
					case 'read':
						return fn({ t: 'read', topic: e.topic, cursor: e.cursor });
					case 'presence':
						return fn({ t: 'presence', people: e.people });
					case 'status':
						return status(e.state);
				}
			});
			status(live);
			// Whatever landed between the snapshot and now.
			fn({ t: 'stale' });
			return () => {
				stop();
				if (poll) clearInterval(poll);
			};
		},
		post: (p) => ask<{ event: CommsEvent }>('/api/fleet/comms', p),
		markRead: (topic, cursor) => ask('/api/fleet/comms/read', { topic, cursor }),
		askMate: (topic) =>
			ask<{ event: CommsEvent; opened: boolean }>('/api/fleet/comms/ask-review', { topic }),
		history: (topic, before) =>
			ask<{ events: CommsEvent[]; more: boolean }>(
				`/api/fleet/comms/history?fleet=${slug}&topic=${encodeURIComponent(topic)}&before=${before}`
			),
		createChannel: (c) =>
			ask<{ topic: CommsTopic; event: CommsEvent }>('/api/fleet/comms/channels', c),
		renameChannel: (topic, c) =>
			ask<{ topic: CommsTopic }>('/api/fleet/comms/channels/rename', { topic, ...c }),
		archiveChannel: (topic, archived) =>
			ask<{ topic: CommsTopic }>('/api/fleet/comms/channels/archive', { topic, archived }),
		editPost: (cursor, text) =>
			ask<{ post: CommsEvent }>('/api/fleet/comms/edit', { cursor, text }),
		deletePost: (cursor) => ask<{ post: CommsEvent }>('/api/fleet/comms/delete', { cursor }),
		async headsDown(on) {
			try {
				return await ask<{ headsDown: boolean; people: CommsPerson[] }>(
					'/api/fleet/comms/heads-down',
					{ on }
				);
			} catch (e) {
				d.notice?.((e as Error).message);
				return null;
			}
		}
	};
}
