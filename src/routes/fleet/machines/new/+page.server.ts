import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/** The fleet's cloud policy, for whether the captain may launch a cloud machine for it now. */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	return { cloud: cloud && slug ? await cloud.cloud(slug) : null };
};
