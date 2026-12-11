import { error, redirect } from '@sveltejs/kit';
import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION } from '$lib/fleet';
import { FLEET_COOKIE } from '$lib/fleets';
import { fleetPage } from '$lib/server/cloud/page';
import { currentFleets, fleetOn } from '$lib/server/runtime';
import type { LayoutServerLoad } from './$types';

/**
 * The pairing this Mac has, for the row's locked tabs and the Overview, and the captain's
 * fleets (the fleet they are looking at: `?fleet=` in a link to one, else the fleet cookie). Fleet's pages are the
 * Fleet plugin's: while the captain has it off, they are not there. In Fleet's first version
 * the Overview and Remotes are its only pages: a link to any other (an old bookmark, a
 * notification) opens the Overview.
 */
export const load: LayoutServerLoad = async ({ request, cookies, url }) => {
	if (!(await fleetOn())) {
		error(404, {
			message: 'Fleet is off. Turn it on in Settings → Plugins → Fleet.',
			action: { label: 'Open Settings → Plugins → Fleet', href: '/settings/plugins/fleet' }
		});
	}
	if (FLEET_FIRST_VERSION && !FLEET_FIRST_PAGES.includes(url.pathname)) redirect(307, '/fleet');
	const [{ view, gateway }, fleets] = await Promise.all([
		fleetPage(request),
		currentFleets(url.searchParams.get('fleet') ?? cookies.get(FLEET_COOKIE) ?? null)
	]);
	return { membership: view, relayGateway: gateway, fleets };
};
