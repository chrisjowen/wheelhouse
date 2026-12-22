import { json } from '@sveltejs/kit';
import { fromAgent } from '$lib/server/agentauth';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localReviewRequests } from '$lib/server/cloud/local';
import { NO_STORE, readJson } from '$lib/server/http';
import { fleetMembersCloud } from '$lib/server/runtime';
import { checkNotes, isRequestId, isVerdict, LIMITS } from '$lib/reviewrequests';
import type { RequestHandler } from './$types';

/**
 * The first mate's first pass on a review request the captain accepted here
 * (`wheelhouse fleet first-pass`; lib/reviewrequests.ts): `{ summary, verdict?, notes? }`. The
 * draft stays on this computer for the captain to edit; Fleetyard hears how many notes it made.
 * The agent token's alone (agentauth.ts), and only for a request the captain accepted here.
 * Answers `{ fleet, request, draft }`.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	if (!fromAgent(request))
		return commsRefuse(
			'Only your first mate makes the first pass, with `wheelhouse fleet first-pass`.',
			403
		);
	if (!isRequestId(params.id)) return commsRefuse('That is not a review request.', 404);
	const read = await readJson(request, 64 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	if (!(await fleetMembersCloud()))
		return commsRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404);
	const summary = typeof b.summary === 'string' ? b.summary.trim() : '';
	if (!summary) return commsRefuse('Say in a line or two what you found.', 400);
	if (summary.length > LIMITS.summary)
		return commsRefuse(`A summary is at most ${LIMITS.summary} characters.`, 400);
	if (b.verdict !== undefined && b.verdict !== null && !isVerdict(b.verdict))
		return commsRefuse('The verdict is approve, comments or changes.', 400);
	const notes = checkNotes(b.notes);
	if (!notes.ok) return commsRefuse(notes.message, 400);
	const got = await localReviewRequests().firstPass(params.id, {
		summary,
		verdict: isVerdict(b.verdict) ? b.verdict : null,
		notes: notes.notes.map(({ mine: _, ...n }) => n)
	});
	return got.ok
		? json({ fleet: got.fleet, request: got.request, draft: got.draft }, { headers: NO_STORE })
		: commsRefuse(got.message, got.status);
};
