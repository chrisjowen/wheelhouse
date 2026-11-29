import { redirect } from '@sveltejs/kit';
import { localDevPortal } from '$lib/server/cloud/local';
import { portalHref } from '$lib/portal';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Knowledge: the captain's teams that have a dev portal, straight to the team
 * when there is only one. (The layout says why when the fleet switched it off.)
 */
export const load: PageServerLoad = async () => {
	const teams = await localDevPortal().teams();
	if (teams?.ok && teams.value.length === 1) redirect(307, portalHref(teams.value[0].slug));
	return { teams };
};
