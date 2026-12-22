import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

/**
 * The captain's own message, or their first mate's, with new text (the crew chat contract, §5
 * `POST …/comms/edit`): `{ fleet, cursor, text }`. Answers `{ event, post, changed }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 16 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.cursor !== 'number' || !Number.isSafeInteger(b.cursor) || b.cursor < 0)
		return commsRefuse('Name the message to change.', 400);
	const text = typeof b.text === 'string' ? b.text.trim() : '';
	if (!text) return commsRefuse('Write something, or delete the message.', 400);
	if (text.length > 4000) return commsRefuse('That is too long: 4,000 characters at most.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/edit`, {
			cursor: b.cursor,
			text
		})
	);
};
