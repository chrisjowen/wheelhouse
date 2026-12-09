import { json } from '@sveltejs/kit';
import { fromAgent } from '$lib/server/agentauth';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localMateReviews } from '$lib/server/cloud/local';
import { checkVerdict, TOPIC_ID } from '$lib/server/cloud/mate-reviews';
import { NO_STORE, readJson } from '$lib/server/http';
import { fleetCloud } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

/**
 * The captain's first mate's verdict on a PR the captain asked it to review
 * (`wheelhouse fleet verdict`; cloud/mate-reviews.ts; wheelhouse-cloud docs/protocol.md
 * §6.14 `POST …/<topic>/verdict`): `{ topic, verdict, summary, notes? }`. The one fleet
 * post an agent makes, so it is the agent token's alone (agentauth.ts), not a page's, and
 * only for a topic the captain asked about from here, once per ask. Answers
 * `{ fleet, topic, event, replay }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!fromAgent(request))
		return commsRefuse(
			'Only your first mate posts a verdict, with `wheelhouse fleet verdict`.',
			403
		);
	const read = await readJson(request, 8192);
	if (!read.ok) return read.response;
	const b = read.body;
	if (!(await fleetCloud()))
		return commsRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404);
	if (typeof b.topic !== 'string' || !TOPIC_ID.test(b.topic))
		return commsRefuse('Name the PR topic the captain asked you to review.', 400);
	const v = checkVerdict(b);
	if (!v.ok) return commsRefuse(v.message, 400);
	const got = await localMateReviews().verdict(b.topic, v.input);
	return got.ok
		? json(
				{ fleet: got.fleet, topic: got.topic, event: got.event, replay: got.replay },
				{ headers: NO_STORE }
			)
		: commsRefuse(got.message, got.status);
};
