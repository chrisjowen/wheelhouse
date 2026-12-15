import { readJson } from '$lib/server/http';
import { REVIEW_ID } from '$lib/fleetreview';
import { reviewAnswer, reviewRefuse, reviewsOn } from '$lib/server/cloud/preview-reviews-route';
import type { RequestHandler } from './$types';

/**
 * One request for feedback, the captain's calls on it (captain-only, agentauth.ts):
 * `{ action: "refresh" }` (Fleetyard's word now, after the passkey), `{ action: "extend",
 * minutes }`, `{ action: "remove", reviewer }` (their sessions end) and `{ action: "stop" }`
 * (every session ends, at once here, then on Fleetyard).
 */
export const POST: RequestHandler = async ({ params, request }) => {
	const on = await reviewsOn();
	if (!on.ok) return on.response;
	if (!REVIEW_ID.test(params.id)) return reviewRefuse('There is no such review here.', 404);
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	switch (b.action) {
		case 'refresh':
			return reviewAnswer(await on.reviews.refresh(params.id));
		case 'extend':
			return reviewAnswer(
				await on.reviews.extend(
					params.id,
					typeof b.minutes === 'number' && b.minutes > 0 ? b.minutes : 24 * 60
				)
			);
		case 'remove':
			if (typeof b.reviewer !== 'string' || !b.reviewer)
				return reviewRefuse('Name the reviewer.', 400);
			return reviewAnswer(await on.reviews.remove(params.id, b.reviewer));
		case 'stop':
			return reviewAnswer(await on.reviews.close(params.id, 'stopped'));
	}
	return reviewRefuse('Refresh, extend, remove or stop.', 400);
};
