import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { REVIEW_ID } from '$lib/fleetreview';
import { noteFirstmate, reviewRefuse, reviewsOn } from '$lib/server/cloud/preview-reviews-route';
import type { RequestHandler } from './$types';

/**
 * Pass to Firstmate: a fleet member's verdict on the captain's preview goes to
 * Firstmate for the same task, as the live review's own pack does, in the
 * reviewer's name (`{ reviewer }`). Captain-only (agentauth.ts); once per verdict,
 * so a second tap sends nothing new.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const on = await reviewsOn();
	if (!on.ok) return on.response;
	if (!REVIEW_ID.test(params.id)) return reviewRefuse('There is no such review here.', 404);
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const who = read.body.reviewer;
	if (typeof who !== 'string' || !who) return reviewRefuse('Name the reviewer.', 400);
	const review = await on.reviews.get(params.id);
	const verdict = review?.verdicts.find((v) => v.reviewer.id === who);
	if (!review || !verdict) return reviewRefuse('No verdict from them has come back.', 404);
	const sent = await noteFirstmate(
		`wh-fleet-review-${review.id}-${verdict.session.id}-${Date.parse(verdict.at).toString(36)}`.slice(
			0,
			160
		),
		verdict.message,
		review.task.id
	);
	if (!sent.ok) return reviewRefuse(sent.message, 502);
	const passed = await on.reviews.passed(review.id, who);
	return json({ passedAt: passed?.passedAt ?? null }, { headers: NO_STORE });
};
