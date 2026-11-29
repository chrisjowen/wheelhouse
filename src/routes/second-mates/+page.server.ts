import { featureSettings } from '$lib/server/features';
import type { PageServerLoad } from './$types';

/** Adding one is Fleet → Second mates' Launch, there while Fleet is on. */
export const load: PageServerLoad = async () => ({
	fleet: (await featureSettings()).fleet
});
