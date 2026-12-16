import { addId } from '$lib/client/bell.svelte';

/**
 * Crossing things off in the chat and the bell's pane, and taking it back:
 *
 * - `undo`: the one toast that says what was just closed or dismissed, with Undo, for a
 *   few seconds (UndoToast, in the layout). A newer one replaces it.
 * - `closedPreviews`: the chat's preview boxes the captain closed, by their key (a task's
 *   id, or the address), remembered in this browser; a closed box stays a line that opens it again.
 * - `fleetReplies`: what the captain replied to a fleet notification from its card,
 *   remembered in this browser so the card still shows it after a reload.
 */

const UNDO_MS = 8000;

class Undo {
	current = $state<{ id: number; text: string; undo: () => void } | null>(null);
	private timer: ReturnType<typeof setTimeout> | null = null;
	private next = 0;

	show(text: string, undo: () => void): void {
		if (this.timer) clearTimeout(this.timer);
		const id = ++this.next;
		this.current = { id, text, undo };
		this.timer = setTimeout(() => {
			if (this.current?.id === id) this.current = null;
		}, UNDO_MS);
	}

	/** Undo what the toast says, once. */
	take(): void {
		const c = this.current;
		this.current = null;
		c?.undo();
	}

	close(): void {
		this.current = null;
	}
}
export const undo = new Undo();

function read<T>(key: string, fallback: T): T {
	try {
		const v = localStorage.getItem(key);
		return v ? (JSON.parse(v) as T) : fallback;
	} catch {
		return fallback;
	}
}
function write(key: string, value: unknown): void {
	try {
		localStorage.setItem(key, JSON.stringify(value));
	} catch {
		// storage unavailable: it lasts for this page only
	}
}

export const CLOSED_PREVIEWS_KEY = 'wheelhouse-closed-previews';

// Read once when the page loads (never inside a derived, where state may not change).
class ClosedPreviews {
	keys = $state<string[]>(read<string[]>(CLOSED_PREVIEWS_KEY, []));

	has(key: string): boolean {
		return this.keys.includes(key);
	}

	set(key: string, closed: boolean): void {
		const list = this.keys.filter((k) => k !== key);
		if (closed) addId(list, key, 300);
		this.keys = list;
		write(CLOSED_PREVIEWS_KEY, list);
	}
}
export const closedPreviews = new ClosedPreviews();

export const FLEET_REPLIES_KEY = 'wheelhouse-fleet-replies';
export interface FleetReply {
	text: string;
	at: number;
}

class FleetReplies {
	byId = $state<Record<string, FleetReply[]>>(
		read<Record<string, FleetReply[]>>(FLEET_REPLIES_KEY, {})
	);

	of(id: string): FleetReply[] {
		return this.byId[id] ?? [];
	}

	add(id: string, text: string, at = Date.now()): void {
		const next = { ...this.byId, [id]: [...(this.byId[id] ?? []), { text, at }] };
		// The newest 200 notifications' replies.
		const ids = Object.keys(next);
		for (const old of ids.slice(0, Math.max(0, ids.length - 200))) delete next[old];
		this.byId = next;
		write(FLEET_REPLIES_KEY, next);
	}
}
export const fleetReplies = new FleetReplies();

/**
 * A reply asked for from elsewhere (the bell's Reply on a fleet alert): the card with this
 * notification id opens its reply box and comes into view, once it is drawn.
 */
export const replyAsk = $state<{ id: string | null }>({ id: null });
