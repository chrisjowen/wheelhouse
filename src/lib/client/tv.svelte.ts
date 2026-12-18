import { remoteAddress, type RemoteView } from '$lib/cloud';
import type { TvState, TvTaskDetail } from '$lib/tv';
import { SESSION_HEADER } from './messages';

/**
 * The TV's own connection to Wheelhouse (lib/tv.ts): what it draws, read from
 * /api/tv/state again whenever /api/tv/events says something changed (and
 * every few minutes regardless, which also keeps a screen's relay session
 * alive while the TV sits on its ambient screen), and its few writes. It uses
 * nothing of the main app's stream: through Wheelhouse Cloud a TV reaches
 * only /tv and /api/tv/.
 */

const KEEPALIVE_MS = 4 * 60_000;

/** A request id without crypto.randomUUID, which a TV's plain-http page may not have. */
const requestId = () =>
	`tv-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}${Math.random().toString(36).slice(2, 10)}`;

export type Answer = { ok: true } | { ok: false; phone: boolean; message: string };

class TvStore {
	state = $state<TvState | null>(null);
	/** The stream is down: the TV says so in its corner and keeps trying. */
	offline = $state(false);
	private token = '';
	private source: EventSource | null = null;
	private server: string | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private loading: Promise<void> | null = null;

	start(seed: TvState | null, token: string): () => void {
		if (seed) this.state = seed;
		this.token = token;
		this.connect();
		this.timer = setInterval(() => void this.load(), KEEPALIVE_MS);
		return () => {
			this.source?.close();
			this.source = null;
			if (this.timer) clearInterval(this.timer);
		};
	}

	private connect() {
		if (typeof EventSource === 'undefined') return;
		const es = new EventSource('/api/tv/events');
		this.source = es;
		es.addEventListener('server', (e) => {
			const id = (JSON.parse((e as MessageEvent).data) as { id: string }).id;
			// A restarted server: everything again (its session token too, with the page).
			if (this.server && this.server !== id) location.reload();
			this.server = id;
			this.offline = false;
			void this.load();
		});
		es.addEventListener('changed', () => void this.load());
		es.onerror = () => {
			this.offline = es.readyState !== EventSource.OPEN;
		};
	}

	load(): Promise<void> {
		this.loading ??= fetch('/api/tv/state', { credentials: 'same-origin' })
			.then((r) => (r.ok ? (r.json() as Promise<TvState>) : null))
			.then((s) => {
				if (s) this.state = s;
			})
			.catch(() => {})
			.finally(() => (this.loading = null));
		return this.loading;
	}

	async task(id: string): Promise<TvTaskDetail | null> {
		try {
			const r = await fetch(`/api/tv/tasks/${encodeURIComponent(id)}`, {
				credentials: 'same-origin'
			});
			return r.ok ? ((await r.json()) as TvTaskDetail) : null;
		} catch {
			return null;
		}
	}

	private async post(path: string, body: unknown): Promise<Answer> {
		try {
			const r = await fetch(path, {
				method: 'POST',
				credentials: 'same-origin',
				headers: {
					'content-type': 'application/json',
					'idempotency-key': requestId(),
					[SESSION_HEADER]: this.token
				},
				body: JSON.stringify(body)
			});
			if (r.ok) {
				void this.load();
				return { ok: true };
			}
			const b = (await r.json().catch(() => ({}))) as { error?: string; message?: string };
			return {
				ok: false,
				phone: b.error === 'needs_phone',
				message: b.message ?? 'That didn’t go through.'
			};
		} catch {
			return { ok: false, phone: false, message: 'Wheelhouse can’t be reached.' };
		}
	}

	decide(
		cardId: string,
		action: 'approve' | 'decline',
		extra: { pick?: string; note?: string } = {}
	) {
		return this.post('/api/tv/decide', { cardId, action, ...extra });
	}

	reply(text: string, taskId: string | null) {
		return this.post('/api/tv/reply', { text, ...(taskId ? { taskId } : {}) });
	}
}

export const tv = new TvStore();

/**
 * Send a decision that needs a passkey to the captain's phone (wheelhouse-cloud
 * docs/screens.md, "Send to my phone"): the relay's own endpoint, on a screen's
 * session only. It answers a link and a QR code of it, which My machines shows
 * too; else why not (the TV is not on Wheelhouse Cloud, or the gateway refused).
 */
export async function handoff(
	title: string,
	next: string
): Promise<{ url: string; qr: string } | { message: string }> {
	try {
		const r = await fetch('/__whc/screen/handoff', {
			method: 'POST',
			credentials: 'same-origin',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title: title.slice(0, 120), next })
		});
		const b = (await r.json().catch(() => ({}))) as { url?: string; qr?: string; message?: string };
		if (r.ok && b.url && b.qr) return { url: b.url, qr: b.qr };
		return { message: b.message ?? 'Your phone can’t be reached from here right now.' };
	} catch {
		return { message: 'Your phone can’t be reached from here right now.' };
	}
}

/** Where a preview on Wheelhouse's computer opens for this page: on the relay's host for its port, through the cloud. */
export function previewHref(url: string, remote: RemoteView | null | undefined): string {
	return remote ? remoteAddress(url, remote, location.origin) : url;
}

/**
 * Where "Sign out this TV" goes: the gateway's own TV page, held there (`?stay`) so it
 * offers Sign out rather than opening the machine again. Read from the relay's session
 * endpoint, which points a screen's session back to it. Null when not on the cloud.
 */
export async function signOutHref(): Promise<string | null> {
	try {
		const r = await fetch('/__whc/session', { credentials: 'same-origin' });
		const b = (await r.json().catch(() => ({}))) as { resume?: string };
		const u = b.resume ? URL.parse(b.resume) : null;
		if (!u || u.pathname !== '/tv') return null;
		u.search = '?stay';
		return u.href;
	} catch {
		return null;
	}
}
