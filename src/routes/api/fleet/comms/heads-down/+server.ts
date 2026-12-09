import { json } from '@sveltejs/kit';
import { commsCall, commsFleet, commsRefuse } from '$lib/server/cloud/comms-route';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

/**
 * Heads down on or off for the captain, here in their own browser: `{ fleet, on }`. The
 * fleet sees them as busy, for up to 12 hours. A gateway that doesn't take it from a
 * computer yet is answered with where to set it instead.
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await commsFleet(b.fleet);
	if (!f.ok) return f.response;
	if (typeof b.on !== 'boolean') return commsRefuse('Say whether to turn it on or off.', 400);
	const got = await f.cloud.ask(
		'POST',
		`/v1/fleets/${encodeURIComponent(f.slug)}/comms/heads-down`,
		{
			on: b.on
		}
	);
	if (!got.ok && got.status === 404)
		return json(
			{
				message: 'Fleetyard doesn’t take Heads down from Wheelhouse yet: set it on fleetyard.io.',
				code: 'not_here',
				manage: null
			},
			{ status: 404, headers: NO_STORE }
		);
	return commsCall(Promise.resolve(got));
};
