import { json } from '@sveltejs/kit';
import { commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { localMateReviews } from '$lib/server/cloud/local';
import { TOPIC_ID, type SendNote } from '$lib/server/cloud/mate-reviews';
import { NO_STORE, readJson } from '$lib/server/http';
import { getRuntime } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

/**
 * *Ask my first mate to review*, the captain's click on a PR topic in Fleet → Comms
 * (cloud/mate-reviews.ts; wheelhouse-cloud docs/protocol.md §6.14 `POST …/<topic>/ask`):
 * `{ fleet, topic }`. The fleet hears `review.asked`, and Firstmate gets one note to
 * review the PR and answer with `wheelhouse fleet verdict`. Captain-only (agentauth.ts):
 * it instructs the captain's own Firstmate. Answers `{ topic, event, opened }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.topic !== 'string' || !TOPIC_ID.test(b.topic))
		return commsRefuse('That is not one of the fleet’s PR reviews.', 400);
	const runtime = await getRuntime();
	const messenger = runtime.configured ? runtime.messenger : null;
	const note: SendNote | null = messenger
		? async (requestId, text) => {
				const r = await messenger.send({ requestId, text, taskId: null });
				if (!r.ok) return { ok: false, error: r.error };
				return r.message.delivery === 'failed'
					? { ok: false, error: r.message.deliveryDetail ?? undefined }
					: { ok: true };
			}
		: null;
	const got = await localMateReviews().ask(f.slug, b.topic, note);
	return got.ok
		? json({ topic: got.topic, event: got.event, opened: got.opened }, { headers: NO_STORE })
		: commsRefuse(got.message, got.status);
};
