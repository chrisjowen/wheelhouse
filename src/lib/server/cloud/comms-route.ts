import { json } from '@sveltejs/kit';
import { NO_STORE } from '../http';
import { commsCloud } from '../runtime';
import { SLUG } from './comms';
import type { CloudFleets } from './fleets';
import type { FleetsResult } from '../../fleets';

/** What the `/api/fleet/comms*` routes share: the fleet asked about, and the answers. */

export const commsRefuse = (message: string, status: number) =>
	json({ message, code: null, manage: null }, { status, headers: NO_STORE });

/** The Fleet plugin's way to Fleetyard and the fleet named, or why there is none. */
export async function commsFleet(
	v: unknown
): Promise<{ ok: true; cloud: CloudFleets; slug: string } | { ok: false; response: Response }> {
	const cloud = await commsCloud();
	if (!cloud)
		return {
			ok: false,
			response: commsRefuse(
				'Fleet chat is off. Turn on Fleet in Settings → Plugins and Crew chat in Settings → Experimental.',
				404
			)
		};
	if (typeof v !== 'string' || !SLUG.test(v))
		return { ok: false, response: commsRefuse('Name one of your fleets.', 400) };
	return { ok: true, cloud, slug: v };
}

/** The gateway's answer as it came, or why there is none. */
export async function commsCall<T>(asked: Promise<FleetsResult<T>>): Promise<Response> {
	const got = await asked;
	return got.ok
		? json(got.value, { headers: NO_STORE })
		: json(got, { status: got.status || 502, headers: NO_STORE });
}

const mine = new Map<string, string>();

/**
 * The captain's own user id on the gateway, which the fleet's comms name people by: the
 * owner of this Mac in the fleet's machines (§6.14). Kept once known.
 */
export async function me(cloud: CloudFleets, slug: string): Promise<string | null> {
	const kept = mine.get(slug);
	if (kept) return kept;
	const got = await cloud.machines(slug);
	const id = got.ok ? (got.value.machines.find((m) => m.thisShip)?.owner.id ?? null) : null;
	if (id) mine.set(slug, id);
	return id;
}
