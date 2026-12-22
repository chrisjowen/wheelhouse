import { json } from '@sveltejs/kit';
import type { CommsEvent, CommsSnapshot } from '$lib/comms';
import { fromAgent } from '$lib/server/agentauth';
import { commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const CHANNEL = /^#?[A-Za-z0-9_-]{1,64}$/;

/**
 * The captain's first mate talking in Fleet → Chat (`wheelhouse fleet chat post`; the crew chat
 * contract, §5 `POST …/comms` with `mate: true`): `{ fleet, channel?, text, clientId? }`, where
 * `channel` is a topic id, a channel's name (`ledger` or `#ledger`) or `crew`, the Crew room,
 * which is the default. The fleet reads it as "<First name>'s first mate". It is the agent
 * token's alone (agentauth.ts): a page posts as the captain, never as their first mate.
 * Answers `{ fleet, topic, event, replay }`.
 */
export const POST: RequestHandler = async ({ request }) => {
	if (!fromAgent(request))
		return commsRefuse(
			'Only your first mate posts as itself, with `wheelhouse fleet chat post`.',
			403
		);
	const read = await readJson(request, 16 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	const text = typeof b.text === 'string' ? b.text.trim() : '';
	if (!text) return commsRefuse('Write something to post.', 400);
	if (text.length > 4000) return commsRefuse('That is too long: 4,000 characters at most.', 400);
	const channel = b.channel === undefined ? 'crew' : b.channel;
	if (typeof channel !== 'string' || !CHANNEL.test(channel))
		return commsRefuse('Name a channel: its name, its id, or crew for the Crew room.', 400);
	if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId)))
		return commsRefuse('clientId is 8 to 64 letters, digits, dashes or underscores.', 400);
	const slug = encodeURIComponent(f.slug);
	const snap = await f.cloud.ask<CommsSnapshot>('GET', `/v1/fleets/${slug}/comms/snapshot`);
	if (!snap.ok) return json(snap, { status: snap.status || 502, headers: NO_STORE });
	const name = channel.replace(/^#/, '').toLowerCase();
	const topic =
		name === 'crew' || name === 'crew-room'
			? snap.value.topics.find((t) => t.kind === 'crew_room')
			: (snap.value.topics.find((t) => t.id === channel) ??
				snap.value.topics.find(
					(t) => t.kind === 'channel' && t.state === 'open' && t.title === name
				));
	if (!topic) return commsRefuse(`The fleet has no open channel called ${channel}.`, 404);
	const got = await f.cloud.ask<{ event: CommsEvent; replay: boolean }>(
		'POST',
		`/v1/fleets/${slug}/comms`,
		{
			text,
			mate: true,
			...(topic.kind === 'crew_room' ? {} : { topic: topic.id }),
			...(b.clientId ? { clientId: b.clientId } : {})
		}
	);
	return got.ok
		? json(
				{
					fleet: f.slug,
					topic: { id: topic.id, kind: topic.kind, title: topic.title },
					...got.value
				},
				{ headers: NO_STORE }
			)
		: json(got, { status: got.status || 502, headers: NO_STORE });
};
