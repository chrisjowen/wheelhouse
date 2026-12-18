import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { previewTemplate } from '$lib/cloud';
import { reviewRefuse } from '$lib/server/cloud/preview-reviews-route';
import { localPreviewReviews } from '$lib/server/cloud/preview-reviews-route';
import type { RequestHandler } from './$types';

/**
 * What a fleet member's live review panel needs (lib/fleetreview.ts), only on
 * their own review relay session (hooks.server.ts): whose preview it is and
 * where their verdict goes, where they go back to (the review on Fleetyard),
 * what they may do, and the relay's preview template, the only page the panel
 * talks to.
 */
export const GET: RequestHandler = async ({ params, locals, request }) => {
	const r = locals.fleetReview;
	if (!r || r.review !== params.id) return reviewRefuse('This is a fleet member’s page.', 403);
	const review = await localPreviewReviews().get(params.id);
	if (!review) return reviewRefuse('This review is not open on this computer.', 404);
	return json(
		{
			id: review.id,
			task: review.task,
			note: review.note,
			fleet: review.fleet.name,
			asker: review.asker?.name ?? null,
			reviewer: r.reviewer.name,
			away: review.url,
			scribe: review.scribe,
			lookOnly: review.lookOnly,
			expiresAt: review.expiresAt,
			preview: previewTemplate(request.headers.get('x-wheelhouse-remote-preview'))
		},
		{ headers: NO_STORE }
	);
};
