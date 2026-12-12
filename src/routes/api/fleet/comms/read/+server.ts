import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * How far the captain has read a topic of a fleet's comms, here in their own browser
 * (§6.14 `POST …/comms/read`): `{ fleet, topic, cursor }`. Fleetyard shows the same unread
 * dots, and tells this Mac's other windows.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.topic !== 'string' || !TOPIC.test(b.topic))
		return commsRefuse('That is not one of the fleet’s topics.', 400);
	if (typeof b.cursor !== 'number' || !Number.isSafeInteger(b.cursor) || b.cursor < 0)
		return commsRefuse('Say how far it was read.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/read`, {
			topic: b.topic,
			cursor: b.cursor
		})
	);
};
