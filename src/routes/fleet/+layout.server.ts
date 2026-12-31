import { error, redirect } from '@sveltejs/kit';
import { FLEET_FIRST_PAGES, FLEET_FIRST_VERSION, fleetPageFor } from '$lib/fleet';
import { FLEET_COOKIE, NO_FLEET } from '$lib/fleets';
import { fleetPage } from '$lib/server/cloud/page';
import { currentFleets, fleetChatOn, fleetOn } from '$lib/server/runtime';
import type { LayoutServerLoad } from './$types';

/** A fleet's slug, or `NO_FLEET`, as a link may name it. */
const wanted = (v: string) => v === NO_FLEET || /^[a-z0-9][a-z0-9._-]{0,62}$/.test(v);

/**
 * The pairing this Mac has, for the row's locked tabs and the Overview, and the captain's
 * fleets with the one selected (the fleet cookie, which the header's switcher sets). A link
 * that names a fleet (`?fleet=`, from a notification or Fleetyard's way back) selects it for
 * every page, as the switcher would, and opens the page without it. Fleet's pages are the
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
	const named = url.searchParams.get('fleet');
	if (named !== null) {
		if (wanted(named))
			cookies.set(FLEET_COOKIE, named, {
				path: '/',
				httpOnly: false,
				sameSite: 'lax',
				secure: false,
				maxAge: 60 * 60 * 24 * 365
			});
		const rest = new URL(url);
		rest.searchParams.delete('fleet');
		redirect(307, rest.pathname + rest.search);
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
		currentFleets(cookies.get(FLEET_COOKIE) ?? null)
	]);
	return { membership: view, relayGateway: gateway, fleets };
};
