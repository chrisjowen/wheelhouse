import { json } from '@sveltejs/kit';
import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import type { CommsEvent, CommsTopic } from '$lib/comms';
import { NO_STORE } from '$lib/server/http';
import type { RequestHandler } from './$types';

const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;
const CURSOR = /^\d{1,15}$/;

/**
 * Scrolling back in one of a fleet's topics, for Fleet → Chat's *Load earlier* (the crew chat
 * contract, §5 `GET …/comms/history`): `?fleet=<slug>&topic=<id>&before=<cursor>&limit=<n>`.
 * Answers `{ topic, events, more }`, the events oldest first.
 */
export const GET: RequestHandler = async ({ url }) => {
	const f = await commsFleet(url.searchParams.get('fleet'));
	if (!f.ok) return f.response;
	const topic = url.searchParams.get('topic') ?? '';
	if (!TOPIC.test(topic)) return commsRefuse('That is not one of the fleet’s topics.', 400);
	const before = url.searchParams.get('before');
	if (before !== null && !CURSOR.test(before))
		return commsRefuse('Give a cursor to read back from.', 400);
	const limit = Math.min(100, Math.max(1, Number(url.searchParams.get('limit')) || 50));
	const q = `topic=${topic}${before !== null ? `&before=${before}` : ''}&limit=${limit}`;
	const got = await f.cloud.ask<{ topic: CommsTopic; events: CommsEvent[]; more: boolean }>(
		'GET',
		`/v1/fleets/${encodeURIComponent(f.slug)}/comms/history?${q}`
	);
	if (!got.ok) return commsCall(Promise.resolve(got));
	return json(got.value, { headers: NO_STORE });
};
