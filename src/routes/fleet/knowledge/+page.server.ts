import { localDevPortal } from '$lib/server/cloud/local';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Knowledge: the captain's teams that have a dev portal, beside the setup and
 * usage the layout reads. (The layout says why when the fleet switched it off.)
 */
export const load: PageServerLoad = async () => ({ teams: await localDevPortal().teams() });
