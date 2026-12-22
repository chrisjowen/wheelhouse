import { json } from '@sveltejs/kit';
import type { CommsLive, CommsPage, CommsSnapshot } from '$lib/comms';
import { commsCall, commsFleet, commsRefuse, me } from '$lib/server/cloud/comms-route';
import { cloudSettings, localComms } from '$lib/server/cloud/local';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const MAX_REQUEST_BYTES = 16 * 1024;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const TOPIC = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * A fleet's comms for Fleet → Comms (wheelhouse-cloud docs/protocol.md §6.14), through
 * this Mac's pairing:
 *
 * - `GET ?fleet=<slug>`: a snapshot to draw from scratch, with `me` (the captain's own
 *   user id, so the view says "You") and `live` (whether this Mac's connection hears the
 *   fleet now: `live`, `retry` or `off`).
 * - `GET ?fleet=<slug>&after=<cursor>`: the events after a cursor, from the log the
 *   connector keeps (cloud/comms.ts) while it hears the fleet live and has them, else
 *   from the gateway.
 *
 * Not there while Fleet is off.
 */
export const GET: RequestHandler = async ({ url }) => {
	const f = await commsFleet(url.searchParams.get('fleet'));
	if (!f.ok) return f.response;
	const { cloud, slug } = f;
	const after = url.searchParams.get('after');
	if (after !== null) {
		if (!/^\d{1,15}$/.test(after)) return commsRefuse('Give a cursor to catch up from.', 400);
		const kept =
			(await liveness(slug)) === 'live' ? await localComms().log.since(slug, Number(after)) : null;
		if (kept) return json(kept satisfies CommsPage, { headers: NO_STORE });
		return commsCall<CommsPage>(
			cloud.ask('GET', `/v1/fleets/${encodeURIComponent(slug)}/comms?after=${after}`)
		);
	}
	const got = await cloud.ask<CommsSnapshot>(
		'GET',
		`/v1/fleets/${encodeURIComponent(slug)}/comms/snapshot`
	);
	if (!got.ok) return json(got, { status: got.status || 502, headers: NO_STORE });
	const [who, live] = await Promise.all([me(cloud, slug), liveness(slug)]);
	return json({ ...got.value, ...(who ? { me: who } : {}), live }, { headers: NO_STORE });
};

/** Whether this Mac's connection hears the fleet now: its log says live, and it is connected. */
async function liveness(slug: string): Promise<CommsLive> {
	const [log, status] = await Promise.all([
		localComms().log.read(slug),
		cloudSettings().readStatus()
	]);
	if (status?.state !== 'online') return status?.state === 'connecting' ? 'retry' : 'off';
	return log.status ?? 'off';
}

/**
 * A message from the captain, written here in their own browser (the session token and
 * Origin are checked in hooks.server.ts, captain-only in agentauth.ts, as §6.14 requires):
 * `{ fleet, text, topic?, answer?, clientId?, mentions? }`, in the crew room or an open topic. The
 * answer is the event it made, which the view shows at once.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, MAX_REQUEST_BYTES);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	const text = typeof b.text === 'string' ? b.text.trim() : '';
	if (!text) return commsRefuse('Write something to post.', 400);
	if (text.length > 4000) return commsRefuse('That is too long: 4,000 characters at most.', 400);
	if (b.topic !== undefined && (typeof b.topic !== 'string' || !TOPIC.test(b.topic)))
		return commsRefuse('That is not one of the fleet’s topics.', 400);
	if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId)))
		return commsRefuse('clientId is 8 to 64 letters, digits, dashes or underscores.', 400);
	const mentions = mentionsOf(b.mentions);
	return commsCall(
		f.cloud.ask('POST', `/v1/fleets/${encodeURIComponent(f.slug)}/comms`, {
			text,
			...(b.topic ? { topic: b.topic } : {}),
			...(b.answer === true ? { answer: true } : {}),
			...(b.clientId ? { clientId: b.clientId } : {}),
			...(mentions.length ? { mentions } : {})
		})
	);
};

/** Who a chat message @mentions (`<fleet-chat>`), as the gateway takes them: 20 at most. */
function mentionsOf(v: unknown): { id: string; mate: boolean }[] {
	if (!Array.isArray(v)) return [];
	const out = new Map<string, { id: string; mate: boolean }>();
	for (const m of v.slice(0, 20)) {
		if (typeof m !== 'object' || m === null) continue;
		const { id, mate } = m as { id?: unknown; mate?: unknown };
		if (typeof id !== 'string' || !TOPIC.test(id)) continue;
		out.set(`${id}:${mate === true}`, { id, mate: mate === true });
	}
	return [...out.values()];
}
