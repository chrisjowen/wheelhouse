import { commsCloud, fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * The people of the fleet the captain is looking at, from Fleetyard. In Fleet's first version it is
 * there while Crew chat is on, through the connection the chat keeps.
 */
export const load: PageServerLoad = async ({ parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? ((await fleetCloud()) ?? (await commsCloud())) : null;
	return { people: cloud && slug ? await cloud.people(slug) : null };
};
