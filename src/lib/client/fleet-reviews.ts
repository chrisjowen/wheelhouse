import { SESSION_HEADER } from '$lib/client/messages';
import type { FleetReviewAsk, FleetReviewOptIn, FleetReviewsView } from '$lib/comms';

/**
 * The task page's *Ask the fleet to review* and a project's *Ask the fleet to review PRs
 * from this project* (routes/api/fleet/comms/reviews). Null while Fleet is off or this
 * Mac is in no fleet: then neither shows.
 */

/**
 * After a failed ask (the route not there, or Wheelhouse not reached), nothing asks again
 * for a while, longer each time it fails again, so a page that redraws often never sends a
 * stream of failing requests. An answer that worked starts it over.
 */
let offUntil = 0;
let offFor = 0;
const OFF_FIRST_MS = 5 * 60_000;
const OFF_MOST_MS = 60 * 60_000;

function backOff() {
	offFor = Math.min(offFor ? offFor * 2 : OFF_FIRST_MS, OFF_MOST_MS);
	offUntil = Date.now() + offFor;
}

/** Forgets a back-off: for tests. */
export function resetFleetReviews() {
	offUntil = 0;
	offFor = 0;
}

/**
 * Where a task's PR or a project stands with the fleets. `on` is the layout's
 * `fleetComms`: while the route is not there (Fleet off, or in its first version), nothing
 * is asked at all. Null for no fleet reviews, whatever went wrong.
 */
export async function fleetReviews(
	q: { task: string } | { project: string },
	on: boolean,
	f: typeof fetch = fetch
): Promise<FleetReviewsView | null> {
	if (!on || Date.now() < offUntil) return null;
	const qs =
		'task' in q ? `task=${encodeURIComponent(q.task)}` : `project=${encodeURIComponent(q.project)}`;
	try {
		const r = await f(`/api/fleet/comms/reviews?${qs}`, {
			headers: { accept: 'application/json' }
		});
		if (!r.ok) {
			// A task Wheelhouse doesn't have is that task's alone; anything else is the route's.
			if (!(await noSuchTask(r))) backOff();
			return null;
		}
		const v = (await r.json().catch(() => null)) as Partial<FleetReviewsView> | null;
		offFor = 0;
		if (!v || !Array.isArray(v.fleets) || !v.fleets.length) return null;
		return {
			fleets: v.fleets,
			asked: Array.isArray(v.asked) ? v.asked : [],
			optIn: v.optIn ?? null
		};
	} catch {
		backOff();
		return null;
	}
}

const noSuchTask = async (r: Response) =>
	/no such task/i.test(
		((await r.json().catch(() => null)) as { message?: string } | null)?.message ?? ''
	);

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
