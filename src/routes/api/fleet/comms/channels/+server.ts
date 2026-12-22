import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;

/**
 * A new channel in Fleet → Chat, the captain's own click (the crew chat contract, §5 `POST
 * …/comms/channels`): `{ fleet, name, purpose?, clientId? }`. The gateway normalises the name
 * and says which rule a refused one broke. Answers `{ topic, event, replay }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	const name = typeof b.name === 'string' ? b.name.trim() : '';
	if (!name || name.length > 60)
		return commsRefuse('Name the channel: 40 characters at most.', 400);
	if (b.purpose !== undefined && (typeof b.purpose !== 'string' || b.purpose.length > 200))
		return commsRefuse('A purpose is 200 characters at most.', 400);
	if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId)))
		return commsRefuse('clientId is 8 to 64 letters, digits, dashes or underscores.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/channels`, {
			name,
			...(typeof b.purpose === 'string' ? { purpose: b.purpose.trim() } : {}),
			...(b.clientId ? { clientId: b.clientId } : {})
		})
	);
};
