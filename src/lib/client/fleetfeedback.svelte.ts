import { SESSION_HEADER } from './messages';
import { reviewLive, type PreviewReview } from '$lib/fleetreview';

/**
 * Request feedback from fleet, in the captain's browser (lib/fleetreview.ts): each
 * task's requests as `/api/fleet/preview-reviews` keeps them, the sheet that is
 * open (asking, or managing one out for feedback), and the calls they make. One
 * shared state, so the Review ▾ menu, the strip under the preview and the sheet
 * agree. A request waiting for the captain's passkey is asked about again every
 * few seconds until Fleetyard opens it.
 */

export interface FleetPeople {
	fleets: {
		slug: string;
		name: string;
		people: { id: string; name: string; login: string | null }[];
		/** What the fleet allows. */
		limits: { maxMinutes: number; interact: boolean; scribe: boolean };
		mayAsk: boolean;
		why: string | null;
	}[];
	message: string | null;
}

/** The preview a request is about. */
export interface FeedbackTask {
	id: string;
	title: string;
	url: string;
}

const POLL_MS = 3000;
const POLL_FOR_MS = 10 * 60_000;

async function call<T>(
	path: string,
	token: string,
	body?: object
): Promise<{ ok: true; value: T } | { ok: false; error: string }> {
	try {
		const r = await fetch(path, {
			method: body ? 'POST' : 'GET',
			headers: body ? { 'content-type': 'application/json', [SESSION_HEADER]: token } : {},
			...(body ? { body: JSON.stringify(body) } : {})
		});
		const data = (await r.json().catch(() => null)) as (T & { message?: string }) | null;
		if (!r.ok || !data)
			return { ok: false, error: data?.message ?? `Wheelhouse answered ${r.status}.` };
		return { ok: true, value: data };
	} catch {
		return { ok: false, error: 'Could not reach the Wheelhouse server.' };
	}
}

class FleetFeedback {
	/** Each task's requests, newest first. */
	reviews = $state<Record<string, PreviewReview[]>>({});
	/** The sheet open now, and for which preview. */
	sheet = $state<{ kind: 'request' | 'manage'; task: FeedbackTask } | null>(null);
	people = $state<FleetPeople | null>(null);
	private polls = new Map<string, ReturnType<typeof setTimeout>>();
	/** The page's session token, which the refreshes this makes by itself carry. */
	private token = '';

	/** The request out for feedback on a task now: open, or waiting for the passkey. */
	current(taskId: string): PreviewReview | null {
		const list = this.reviews[taskId] ?? [];
		return list.find((r) => reviewLive(r)) ?? list.find((r) => r.state === 'pending') ?? null;
	}

	/** The latest request for a task, whatever its state (the strip shows a stopped one too). */
	latest(taskId: string): PreviewReview | null {
		return this.reviews[taskId]?.[0] ?? null;
	}

	async load(taskId: string, token: string): Promise<void> {
		if (token) this.token = token;
		const got = await call<{ reviews: PreviewReview[] }>(
			`/api/fleet/preview-reviews?task=${encodeURIComponent(taskId)}`,
			''
		);
		if (got.ok) this.reviews = { ...this.reviews, [taskId]: got.value.reviews };
		const waiting = this.current(taskId);
		if (waiting?.state === 'pending') this.watch(waiting, Date.now());
	}

	async loadPeople(): Promise<FleetPeople> {
		const got = await call<FleetPeople>('/api/fleet/preview-reviews/who', '');
		this.people = got.ok ? got.value : { fleets: [], message: got.error };
		return this.people;
	}

	private keep(r: PreviewReview) {
		const list = this.reviews[r.task.id] ?? [];
		this.reviews = { ...this.reviews, [r.task.id]: [r, ...list.filter((x) => x.id !== r.id)] };
	}

	/**
	 * Ask: Fleetyard answers with the request waiting for the passkey, whose page opens in
	 * `confirmTab` (opened by the click, so the browser lets it), and it is watched until open.
	 */
	async ask(
		token: string,
		a: {
			task: string;
			fleet: string;
			reviewers: string[] | 'everyone';
			minutes: number;
			lookOnly: boolean;
			scribe: boolean;
			note: string;
		},
		confirmTab: Window | null
	): Promise<{ ok: true; review: PreviewReview } | { ok: false; error: string }> {
		this.token = token;
		const got = await call<PreviewReview>('/api/fleet/preview-reviews', token, a);
		if (!got.ok) {
			confirmTab?.close();
			return got;
		}
		this.keep(got.value);
		if (got.value.confirm) {
			if (confirmTab) confirmTab.location.href = got.value.confirm;
			else window.open(got.value.confirm, '_blank', 'noopener');
		} else confirmTab?.close();
		if (got.value.state === 'pending') this.watch(got.value, Date.now());
		return { ok: true, review: got.value };
	}

	private watch(r: PreviewReview, since: number) {
		if (this.polls.has(r.id)) return;
		const tick = async () => {
			this.polls.delete(r.id);
			const now = await this.act(r.id, this.token, { action: 'refresh' });
			if (now.ok && now.review.state === 'pending' && Date.now() - since < POLL_FOR_MS)
				this.polls.set(r.id, setTimeout(tick, POLL_MS));
		};
		this.polls.set(r.id, setTimeout(tick, POLL_MS));
	}

	/** Refresh, extend, remove a reviewer, or stop. */
	async act(
		id: string,
		token: string,
		body:
			| { action: 'refresh' }
			| { action: 'extend'; minutes: number }
			| { action: 'remove'; reviewer: string }
			| { action: 'stop' }
	): Promise<{ ok: true; review: PreviewReview } | { ok: false; error: string }> {
		if (token) this.token = token;
		const got = await call<PreviewReview>(`/api/fleet/preview-reviews/${id}`, token, body);
		if (!got.ok) return got;
		this.keep(got.value);
		return { ok: true, review: got.value };
	}

	/** Pass a reviewer's verdict to Firstmate, for the same task. */
	async pass(
		id: string,
		reviewer: string,
		token: string
	): Promise<{ ok: true } | { ok: false; error: string }> {
		const got = await call<{ passedAt: string | null }>(
			`/api/fleet/preview-reviews/${id}/pass`,
			token,
			{ reviewer }
		);
		if (!got.ok) return got;
		for (const list of Object.values(this.reviews)) {
			const r = list.find((x) => x.id === id);
			const v = r?.verdicts.find((x) => x.reviewer.id === reviewer);
			if (r && v) {
				v.passedAt = got.value.passedAt ?? new Date().toISOString();
				this.keep({ ...r });
			}
		}
		return { ok: true };
	}
}

export const fleetFeedback = new FleetFeedback();

/** Whether the fleet can be asked from this page: Fleet on and this Mac paired (the root layout's data). */
export const fleetFeedbackOn = (data: Record<string, unknown>) =>
	((data.navSections as string[] | undefined) ?? []).includes('fleet/menu') &&
	data.fleetJoined === true &&
	!data.fleetReview;
