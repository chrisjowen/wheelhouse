import { fleetPage, remotesPage } from '$lib/server/cloud/page';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Remotes: remote access, and the pairing with the gateway that carries it and the
 * rest of Fleet (the gateways, and leaving).
 */
export const load: PageServerLoad = async ({ request }) => {
	const [remote, fleet] = await Promise.all([remotesPage(request), fleetPage(request)]);
	return { ...remote, membership: fleet.view };
};
