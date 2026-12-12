import { SESSION_HEADER } from '$lib/client/messages';
import type { FleetReviewAsk, FleetReviewOptIn, FleetReviewsView } from '$lib/comms';

/**
 * The task page's *Ask the fleet to review* and a project's *Ask the fleet to review PRs
 * from this project* (routes/api/fleet/comms/reviews). Null while Fleet is off or this
 * Mac is in no fleet: then neither shows.
 */

/**
 * When the route answered that it is not there (Fleet is off): until then, and for a
 * few minutes after, nothing asks again, so a page that redraws often never sends a
 * stream of failing requests.
 */
let offUntil = 0;
const OFF_FOR_MS = 5 * 60_000;

export async function fleetReviews(
	q: { task: string } | { project: string },
	f: typeof fetch = fetch
): Promise<FleetReviewsView | null> {
	if (Date.now() < offUntil) return null;
	const qs =
		'task' in q ? `task=${encodeURIComponent(q.task)}` : `project=${encodeURIComponent(q.project)}`;
	try {
		const r = await f(`/api/fleet/comms/reviews?${qs}`, {
			headers: { accept: 'application/json' }
		});
		if (r.status === 404) offUntil = Date.now() + OFF_FOR_MS;
		if (!r.ok) return null;
		const v = (await r.json()) as FleetReviewsView;
		return v.fleets.length ? v : null;
	} catch {
		return null;
	}
}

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

/** Puts the task's PR to a fleet; its review topic, opened or as it was. */
export const askFleet = (fleet: string, task: string, token: string, f: typeof fetch = fetch) =>
	send<{ asked: FleetReviewAsk; opened: boolean }>(
		'/api/fleet/comms/reviews',
		{ fleet, task },
		token,
		f
	);

/** Turns a project's *Ask the fleet to review PRs* on for a fleet, or off (null). */
export const setProjectReviews = (
	project: string,
	fleet: string | null,
	token: string,
	f: typeof fetch = fetch
) =>
	send<{ optIn: FleetReviewOptIn | null }>(
		'/api/fleet/comms/reviews/project',
		{ project, fleet },
		token,
		f
	);

/** Where a PR put to a fleet stands, in a few words. */
export function askedLine(a: Pick<FleetReviewAsk, 'state' | 'auto'>): string {
	const how = a.auto ? 'Asked by this project’s setting' : 'Review asked';
	return a.state === 'open' ? `${how}, open` : `${how}, ${a.state}`;
}

/** The review topic on Fleet → Comms. */
export const topicHref = (a: Pick<FleetReviewAsk, 'fleet' | 'topic'>) =>
	`/fleet/comms?fleet=${encodeURIComponent(a.fleet)}&topic=${encodeURIComponent(a.topic)}`;
