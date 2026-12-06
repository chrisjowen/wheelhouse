import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/** The Firstmates and machines of the fleet the captain is looking at, from Fleetyard. */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	return { machines: cloud && slug ? await cloud.machines(slug) : null };
};
