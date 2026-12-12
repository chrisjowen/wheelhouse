import { json } from '@sveltejs/kit';
import { SLUG } from '$lib/server/cloud/comms';
import { NO_STORE } from '$lib/server/http';
import { fleetMembersCloud } from '$lib/server/runtime';
import { parseHeardEvent, type HeardShipEvent, type ShipsHeard } from '$lib/shipevents';
import type { RequestHandler } from './$types';

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const cursorOf = (v: unknown) =>
	typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : null;
const heard = (v: unknown) =>
	(Array.isArray(v) ? v : []).map(parseHeardEvent).filter((e): e is HeardShipEvent => !!e);

/**
 * `?fleet=<slug>&after=<cursor>`: what its members' ships sent (docs/events.md in
 * wheelhouse-cloud, "Ships sending events"), which land in the fleet's comms. Without
 * `after`, the snapshot's `ships` (its latest 100) and the cursor to carry on from; with it,
 * the ship events among what came since. Works in Fleet's first version too.
 */
export const GET: RequestHandler = async ({ url }) => {
	const slug = url.searchParams.get('fleet') ?? '';
	const after = url.searchParams.get('after');
	const none = (message: string, status = 200) =>
		json({ events: [], cursor: null, message } satisfies ShipsHeard, {
			status,
			headers: NO_STORE
		});
	if (!SLUG.test(slug)) return none('Name one of your fleets.', 400);
	const cloud = await fleetMembersCloud();
	if (!cloud) return none('Fleet is off.', 404);
	const base = `/v1/fleets/${encodeURIComponent(slug)}/comms`;
	if (after && /^\d{1,15}$/.test(after)) {
		const got = await cloud.call('GET', `${base}?after=${after}&limit=200`);
		if (!got.ok) return none(got.message);
		const v = isObj(got.value) ? got.value : {};
		if (v.snapshotRequired === true) return json({ events: [], cursor: null } satisfies ShipsHeard);
		return json(
			{ events: heard(v.events), cursor: cursorOf(v.cursor) ?? Number(after) } satisfies ShipsHeard,
			{ headers: NO_STORE }
		);
	}
	const got = await cloud.call('GET', `${base}/snapshot`);
	if (!got.ok) return none(got.message);
	const v = isObj(got.value) ? got.value : {};
	return json({ events: heard(v.ships), cursor: cursorOf(v.cursor) } satisfies ShipsHeard, {
		headers: NO_STORE
	});
};
