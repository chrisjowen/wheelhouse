import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/** The people of the fleet the captain is looking at, from Fleetyard. */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	return { people: cloud && slug ? await cloud.people(slug) : null };
};
