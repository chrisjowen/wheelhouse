import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A channel's new name or purpose, the captain's own change in Fleet → Chat (the crew chat
 * contract, §5 `POST …/comms/<topic>/rename`): `{ fleet, topic, name?, purpose? }`, at least
 * one. Answers `{ topic, event?, changed }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.topic !== 'string' || !TOPIC.test(b.topic))
		return commsRefuse('That is not one of the fleet’s channels.', 400);
	const name = typeof b.name === 'string' ? b.name.trim() : undefined;
	const purpose = typeof b.purpose === 'string' ? b.purpose.trim() : undefined;
	if (name === undefined && purpose === undefined)
		return commsRefuse('Give the channel a new name or purpose.', 400);
	if ((name !== undefined && (!name || name.length > 60)) || (purpose?.length ?? 0) > 200)
		return commsRefuse('A name is 40 characters at most, a purpose 200.', 400);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms/${b.topic}/rename`, {
			...(name !== undefined ? { name } : {}),
			...(purpose !== undefined ? { purpose } : {})
		})
	);
};
