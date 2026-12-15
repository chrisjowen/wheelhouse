import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { readSubmission } from '$lib/server/cloud/preview-reviews';
import { reviewRefuse } from '$lib/server/cloud/preview-reviews-route';
import { localPreviewReviews } from '$lib/server/cloud/preview-reviews-route';
import type { RequestHandler } from './$types';

/** The pack's screenshots ride along, so this is near the body limit (as the live review's save). */
const MAX_REQUEST_BYTES = 24 * 1024 * 1024;

/**
 * A fleet member's verdict from their live review panel (lib/fleetreview.ts):
 * Send to <the captain> with the pack, or Approve. Only on their own review relay
 * session (hooks.server.ts), whose reviewer is the one the gateway verified: never
 * a reviewer named in the body. The session is kept here, and the captain sees the
 * verdict first; nothing goes to any Firstmate.
 */
export const POST: RequestHandler = async ({ params, locals, request }) => {
	const r = locals.fleetReview;
	if (!r || r.review !== params.id) return reviewRefuse('This is a fleet member’s page.', 403);
	const read = await readJson(request, MAX_REQUEST_BYTES);
	if (!read.ok) return read.response;
	const s = readSubmission(read.body);
	if (!s.ok) return reviewRefuse(s.error, 400);
	try {
		const got = await localPreviewReviews().submit(params.id, r.reviewer, s.value, r.proof);
		if (!got.ok) return reviewRefuse(got.message, got.status);
		return json(
			{
				verdict: got.value.verdict.verdict,
				at: got.value.verdict.at,
				to: got.value.review.asker?.name ?? null,
				fleet: got.value.review.fleet.name,
				delivered: got.value.delivered === null
			},
			{ headers: NO_STORE }
		);
	} catch (error) {
		return reviewRefuse(`Wheelhouse could not keep the review: ${(error as Error).message}`, 500);
	}
};
