import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

/**
 * The captain's own message, or their first mate's, deleted (the crew chat contract, §5 `POST
 * …/comms/delete`): `{ fleet, cursor }`. It keeps its place as "Message deleted". Answers
 * `{ event, post, replay }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.cursor !== 'number' || !Number.isSafeInteger(b.cursor) || b.cursor < 0)
		return commsRefuse('Name the message to delete.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/delete`, {
			cursor: b.cursor
		})
	);
};
