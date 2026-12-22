import { json } from '@sveltejs/kit';
import { fromAgent } from '$lib/server/agentauth';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localReviewRequests } from '$lib/server/cloud/local';
import { NO_STORE, readJson } from '$lib/server/http';
import { fleetMembersCloud } from '$lib/server/runtime';
import { isRequestId, LIMITS } from '$lib/reviewrequests';
import type { RequestHandler } from './$types';

/**
 * The first mate applied a teammate's verdict on the captain's PR (`wheelhouse fleet applied`;
 * lib/reviewrequests.ts): `{ commit?, note? }`. The agent token's alone (agentauth.ts), and
 * only for a verdict the captain sent it to apply here, once. Answers `{ fleet, request }`.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	if (!fromAgent(request))
		return commsRefuse('Only your first mate says so, with `wheelhouse fleet applied`.', 403);
	if (!isRequestId(params.id)) return commsRefuse('That is not a review request.', 404);
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	if (!(await fleetMembersCloud()))
		return commsRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404);
	const commit = typeof b.commit === 'string' ? b.commit.trim() : '';
	if (commit && !/^[0-9a-f]{7,40}$/i.test(commit))
		return commsRefuse('A commit is its hash, 7 to 40 hex characters.', 400);
	const note = typeof b.note === 'string' ? b.note.trim() : '';
	if (note.length > LIMITS.appliedNote)
		return commsRefuse(`A note is at most ${LIMITS.appliedNote} characters.`, 400);
	const got = await localReviewRequests().applied(
		params.id,
		{ commit: commit ? commit.toLowerCase() : null, note: note || null },
		{ agent: true }
	);
	return got.ok
		? json({ fleet: got.fleet, request: got.request, replay: got.replay }, { headers: NO_STORE })
		: commsRefuse(got.message, got.status);
};
