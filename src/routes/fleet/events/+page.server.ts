import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/** The events of the fleet the captain is looking at, and where each source reaches them, from Fleetyard. */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	return { events: cloud && slug ? await cloud.events(slug) : null };
};
