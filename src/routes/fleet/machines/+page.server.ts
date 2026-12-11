import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * The Firstmates and machines of the fleet the captain is looking at, and its cloud policy
 * with the captain's cloud machines in it, from Fleetyard.
 */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	if (!cloud || !slug) return { machines: null, cloud: null };
	const [machines, cloudMachines] = await Promise.all([cloud.machines(slug), cloud.cloud(slug)]);
	return { machines, cloud: cloudMachines };
};
