import { fleetPage, remotesPage } from '$lib/server/cloud/page';
import type { PageServerLoad } from './$types';

/**
 * Settings → Remote access: remote access, and the pairing with the gateway it and the Fleet
 * plugin share (the gateways, and leaving). Wheelhouse's own, whether or not Fleet is on.
 */
export const load: PageServerLoad = async ({ request }) => {
	const [remote, fleet] = await Promise.all([remotesPage(request), fleetPage(request)]);
	return { ...remote, membership: fleet.view };
};
