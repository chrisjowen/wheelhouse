import { json } from '@sveltejs/kit';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localFleetReviews } from '$lib/server/cloud/local';
import { ownFleet, reviewFleets } from '$lib/server/cloud/reviews-route';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

/**
 * A project's *Ask the fleet to review PRs from this project* (cloud/fleet-reviews.ts):
 * `{ project, fleet }` turns it on for one of the fleets this Mac is in, `{ project,
 * fleet: null }` turns it off. Off unless the captain turns it on, here in their own
 * browser (captain-only, agentauth.ts). The PRs the project's tasks already have are left
 * alone; each one raised after is put to the fleet once it is ready (not a draft).
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await reviewFleets();
	if (!f.ok) return f.response;
	const fleet = await ownFleet();
	if (typeof b.project !== 'string' || !fleet.projects.some((p) => p.id === b.project))
		return commsRefuse('There is no such project here.', 404);
	if (
		b.fleet !== null &&
		(typeof b.fleet !== 'string' || !f.fleets.some((x) => x.slug === b.fleet))
	)
		return commsRefuse('Name one of the fleets this Mac is in.', 400);
	const existing = fleet.tasks
		.filter((t) => t.projectId === b.project && t.pr)
		.map((t) => t.pr!.url);
	const optIn = await localFleetReviews().setOptIn(b.project, b.fleet, existing);
	return json({ optIn }, { headers: NO_STORE });
};
