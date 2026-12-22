import { error, redirect } from '@sveltejs/kit';
import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION, fleetPageFor } from '$lib/fleet';
import { FLEET_COOKIE } from '$lib/fleets';
import { fleetPage } from '$lib/server/cloud/page';
import { currentFleets, fleetChatOn, fleetOn } from '$lib/server/runtime';
import type { LayoutServerLoad } from './$types';

/**
 * The pairing this Mac has, for the row's locked tabs and the Overview, and the captain's
 * fleets (the fleet they are looking at: `?fleet=` in a link to one, else the fleet cookie). Fleet's pages are the
 * Fleet plugin's: while the captain has it off, they are not there. In Fleet's first version
 * Fleet is one page: a link to any other (Members, Remote control, an old bookmark, a
 * notification) opens it, on the part that link was for; Fleet → Chat and Fleet → People
 * are there while Crew chat is on.
 */
export const load: LayoutServerLoad = async ({ request, cookies, url }) => {
	if (!(await fleetOn())) {
		error(404, {
			message: 'Fleet is off. Turn it on in Settings → Plugins → Fleet.',
			action: { label: 'Open Settings → Plugins → Fleet', href: '/settings/plugins/fleet' }
		});
	}
	// Fleet → Chat is there in Fleet's first version too, while Crew chat is on, with People: the
	// fleet's members, which the chat leaves out. So is the review loop's page
	// (lib/reviewrequests.ts), while its switch is on (hooks.server.ts answers 404 for it otherwise).
	const chat =
		(url.pathname === '/fleet/chat' || url.pathname === '/fleet/people') && (await fleetChatOn());
	if (
		FLEET_FIRST_VERSION &&
		!chat &&
		!FLEET_FIRST_PAGES.includes(url.pathname) &&
		url.pathname !== '/fleet/reviews'
	)
		redirect(307, fleetPageFor(url));
	const [{ view, gateway }, fleets] = await Promise.all([
		fleetPage(request),
		currentFleets(url.searchParams.get('fleet') ?? cookies.get(FLEET_COOKIE) ?? null)
	]);
	return { membership: view, relayGateway: gateway, fleets };
};
