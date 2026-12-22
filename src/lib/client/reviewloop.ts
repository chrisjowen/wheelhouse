import { SESSION_HEADER } from '$lib/client/messages';
import type {
	FirstPassDraft,
	PrLoopView,
	RequestGithub,
	RequestNote,
	RequestVerdict,
	ReviewLoopView,
	ReviewRequest
} from '$lib/reviewrequests';

/**
 * The pages' way to the fleet review loop (routes/api/fleet/review-requests;
 * lib/reviewrequests.ts). `on` is the layout's `features.reviewLoop`: while it is off, nothing
 * is asked at all. A read that fails answers null: then nothing of the loop shows.
 */

export const reviewLoopOn = (data: Record<string, unknown>): boolean =>
	(data.features as { reviewLoop?: boolean } | undefined)?.reviewLoop === true &&
	((data.navSections as string[] | undefined) ?? []).includes('fleet/menu') &&
	data.fleetJoined === true &&
	!data.fleetReview;

async function read<T>(path: string, f: typeof fetch): Promise<T | null> {
	try {
		const r = await f(path, { headers: { accept: 'application/json' } });
		return r.ok ? ((await r.json()) as T) : null;
	} catch {
		return null;
	}
}

/** Every fleet the loop is on in, with the lists and this computer's drafts. */
export const loopView = (f: typeof fetch = fetch) =>
	read<ReviewLoopView>('/api/fleet/review-requests', f);

/** A task's PR: the teammates to ask, and what was asked about it. */
export const prLoop = (task: string, f: typeof fetch = fetch) =>
	read<PrLoopView>(`/api/fleet/review-requests?task=${encodeURIComponent(task)}`, f);

async function send<T>(path: string, body: object, token: string, f: typeof fetch): Promise<T> {
	const r = await f(path, {
		method: 'POST',
		headers: { 'content-type': 'application/json', [SESSION_HEADER]: token },
		body: JSON.stringify(body)
	});
	const v = (await r.json().catch(() => ({}))) as T & { message?: string };
	if (!r.ok) throw new Error(v.message || `Fleetyard said no (${r.status}).`);
	return v;
}

type Answer = { request: ReviewRequest; replay?: boolean; github?: RequestGithub | null };

/** *Ask the fleet to review* on a task's PR: a teammate by login, or anyone. */
export const askReview = (
	input: { fleet: string; task: string; to: string; note: string },
	token: string,
	f: typeof fetch = fetch
) => send<Answer>('/api/fleet/review-requests', input, token, f);

const act = <T = Answer>(
	fleet: string,
	id: string,
	action: string,
	body: object,
	token: string,
	f: typeof fetch = fetch
) =>
	send<T>(
		`/api/fleet/review-requests/${encodeURIComponent(id)}`,
		{ fleet, action, ...body },
		token,
		f
	);

export const accept = (fleet: string, id: string, token: string, f: typeof fetch = fetch) =>
	act<Answer & { noted: boolean; noteError: string | null }>(fleet, id, 'accept', {}, token, f);

export const askFirstPassAgain = (fleet: string, id: string, token: string) =>
	act<Answer & { noted: boolean; noteError: string | null }>(fleet, id, 'first-pass', {}, token);

export const decline = (fleet: string, id: string, token: string, reason = '') =>
	act(fleet, id, 'decline', reason ? { reason } : {}, token);

export const saveDraft = (
	fleet: string,
	id: string,
	draft: { verdict: RequestVerdict | null; summary: string; notes: RequestNote[] },
	token: string
) => act<{ draft: FirstPassDraft }>(fleet, id, 'draft', draft, token);

export const sendVerdict = (
	fleet: string,
	id: string,
	v: { verdict: RequestVerdict; summary: string; notes: RequestNote[]; github: boolean },
	token: string
) => act(fleet, id, 'verdict', v, token);

export const applyWithFirstmate = (
	fleet: string,
	id: string,
	task: string | null,
	token: string,
	f: typeof fetch = fetch
) => act<{ request: ReviewRequest }>(fleet, id, 'apply', task ? { task } : {}, token, f);

export const markApplied = (fleet: string, id: string, token: string) =>
	act(fleet, id, 'applied', {}, token);

export const withdraw = (fleet: string, id: string, token: string) =>
	act(fleet, id, 'close', { reason: 'withdrawn' }, token);

/** The reviewer's page for a request, on Fleet → Reviews. */
export const reviewHref = (id: string) => `/fleet/reviews?request=${encodeURIComponent(id)}`;
