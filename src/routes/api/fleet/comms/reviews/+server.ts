import { json } from '@sveltejs/kit';
import type { FleetReviewsView } from '$lib/comms';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localFleetReviews } from '$lib/server/cloud/local';
import { ownFleet, reviewFleets } from '$lib/server/cloud/reviews-route';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

/**
 * A task's PR put to a fleet for review (cloud/fleet-reviews.ts; wheelhouse-cloud
 * docs/protocol.md §6.14 `POST …/comms/reviews`).
 *
 * - `GET ?task=<id>`: the fleets this Mac is in, the ones the task's PR was put to, and
 *   whether its project asks for its PRs; `GET ?project=<id>`: the fleets and the project's
 *   setting alone.
 * - `POST { fleet, task }`: *Ask the fleet to review*, the captain's click on the task's
 *   page. The PR is the task's own, as Wheelhouse knows it, never an address the page
 *   sends: so only the captain's own PR reaches the fleet. Captain-only (agentauth.ts).
 *
 * Not there while Fleet is off.
 */
export const GET: RequestHandler = async ({ url }) => {
	const f = await reviewFleets();
	if (!f.ok) return f.response;
	const reviews = localFleetReviews();
	const taskId = url.searchParams.get('task');
	const projectId = url.searchParams.get('project');
	if (taskId) {
		const task = (await ownFleet()).tasks.find((t) => t.id === taskId);
		if (!task) return commsRefuse('There is no such task here.', 404);
		return json(
			{
				fleets: f.fleets,
				asked: await reviews.askedFor(task),
				optIn: await reviews.optIn(task.projectId)
			} satisfies FleetReviewsView,
			{ headers: NO_STORE }
		);
	}
	if (projectId)
		return json(
			{
				fleets: f.fleets,
				asked: [],
				optIn: await reviews.optIn(projectId)
			} satisfies FleetReviewsView,
			{ headers: NO_STORE }
		);
	return commsRefuse('Name a task or a project.', 400);
};

export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await reviewFleets();
	if (!f.ok) return f.response;
	if (typeof b.fleet !== 'string' || !f.fleets.some((x) => x.slug === b.fleet))
		return commsRefuse('Name one of the fleets this Mac is in.', 400);
	if (typeof b.task !== 'string')
		return commsRefuse('Name the task whose PR to put to the fleet.', 400);
	const task = (await ownFleet()).tasks.find((t) => t.id === b.task);
	if (!task) return commsRefuse('There is no such task here.', 404);
	const got = await localFleetReviews().ask(b.fleet, task);
	return got.ok
		? json({ asked: got.asked, opened: got.opened }, { headers: NO_STORE })
		: commsRefuse(got.message, got.status);
};
