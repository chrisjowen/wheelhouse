import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A channel archived or back in use, the captain's own click in Fleet → Chat (the crew chat
 * contract, §5 `POST …/comms/<topic>/archive`): `{ fleet, topic, archived }`. Answers
 * `{ topic, event?, changed }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.topic !== 'string' || !TOPIC.test(b.topic))
		return commsRefuse('That is not one of the fleet’s channels.', 400);
	if (typeof b.archived !== 'boolean') return commsRefuse('Say archived true or false.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/${b.topic}/archive`, {
			archived: b.archived
		})
	);
};
