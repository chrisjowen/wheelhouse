import {
	currentCrew,
	currentFleet,
	currentHealth,
	currentHeadroom,
	currentInbox,
	currentAddressRewrites,
	currentHostedPreviews,
	currentPullRequestTabs,
	currentReviewSurface,
	currentNavSections,
	currentFleets,
	fleetChatOn,
	fleetCloud
} from '$lib/server/runtime';
import { FLEET_FIRST_VERSION } from '$lib/fleet';
import { FLEET_CHAT_SECTION } from '$lib/nav';
import { FLEET_COOKIE, type FleetsView } from '$lib/fleets';
import { fleetyardLink } from '$lib/server/cloud/fleetyard';
import { cloudSettings } from '$lib/server/cloud/local';
import { readKnowledgeChip } from '$lib/server/cloud/knowledge-setup';
import { remoteView, viaRelay } from '$lib/server/cloud/remote';
import { reviewToken } from '$lib/server/cloud/review-guard';
import { sessionToken } from '$lib/server/session';
import { featureSettings } from '$lib/server/features';
import { readMateNames } from '$lib/server/matenames';
import type { LayoutServerLoad } from './$types';

/**
 * The header's fleet chip, while Fleet is on: kept a minute by the Fleet plugin, and never
 * held up on a slow gateway (the chip waits for the next page then).
 */
async function fleetChip(wanted: string | null): Promise<FleetsView | null> {
	const late = new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500).unref?.());
	return Promise.race([currentFleets(wanted).catch(() => null), late]);
}

export const load: LayoutServerLoad = async ({ request, cookies, locals, url }) => {
	const features = await featureSettings();
	// A fleet member's live review panel (lib/fleetreview.ts) gets none of the captain's data: only
	// the switches, where previews open through the relay, and a token for that review alone.
	if (locals.fleetReview)
		return {
			features,
			remote: remoteView(request),
			relayed: true,
			fleetReview: true,
			sessionToken: reviewToken(locals.fleetReview)
		} as never;
	// A TV (lib/tv.ts) reads its own API: none of this, only where previews open and the token.
	if (locals.screen)
		return {
			features,
			remote: remoteView(request),
			relayed: true,
			fleetReview: false,
			screen: locals.screen,
			sessionToken: sessionToken()
		} as never;
	// The bundled plugins' menu sections that are on: Fleet's, unless the captain turned it off,
	// and Fleet → Chat while Crew chat is on too.
	const navSections = [...(await currentNavSections())];
	const fleet = navSections.includes('fleet/menu');
	if (fleet && features.crewChat && (await fleetChatOn())) navSections.push(FLEET_CHAT_SECTION);
	return {
		navSections,
		features,
		fleet: await currentFleet(),
		// Second mates' display names (Wheelhouse's own config; ids stay as they are).
		mateNames: await readMateNames(),
		health: await currentHealth(),
		// The header warns, from any page, only when an allowance will run out before it resets.
		atRisk: (await currentHeadroom()).atRisk,
		// The decision inbox: the header's count and the home rail's stack, then live in the browser.
		inbox: await currentInbox(),
		// The open crew discussions: the menu's Crew entry shows only while one is open.
		crew: await currentCrew(),
		// Where addresses on this computer open instead, while a plugin's address rewrite is on.
		addressRewrites: await currentAddressRewrites(),
		// Set when Wheelhouse runs in a hosted dev environment: where it serves those addresses' ports.
		hosted: await currentHostedPreviews(),
		// Where each project's pull requests open for review: a plugin's tab while one is on, else GitHub.
		pullRequestTabs: await currentPullRequestTabs(),
		// The plugin that is the review surface, which stands in for the preview helper and board links.
		reviewSurface: await currentReviewSurface(),
		// Set when the page came through Wheelhouse Cloud: where previews on this machine open for it.
		remote: remoteView(request),
		// This ship has joined a fleet through a gateway (it is paired there), which Fleet's pages
		// other than its Overview reach through: until then the menu shows them locked.
		fleetJoined: viaRelay(request) || !!(await cloudSettings().read()).settings.device,
		// The header's team chip (the Fleet plugin's): the team this ship works for, while it
		// reaches a team's knowledge and Fleet is on (Fleet's first version has none).
		knowledgeTeam:
			fleet && !FLEET_FIRST_VERSION
				? await readKnowledgeChip(cloudSettings()).catch(() => null)
				: null,
		// Fleet's comms routes are there (Fleet on, past its first version, with `cloud`): until
		// then a task's and a project's *Ask the fleet to review* never ask /api/fleet/comms/reviews.
		fleetComms: (await fleetCloud()) !== null,
		// The header's fleet switcher: the fleet selected, and the captain's others. A link naming a
		// fleet (`?fleet=`) selects it (fleet/+layout.server.ts sets the cookie and drops it), so the
		// switcher reads it too: it follows that link, and reads the cookie again once it is gone.
		fleetChip: fleet
			? await fleetChip(url.searchParams.get('fleet') ?? cookies.get(FLEET_COOKIE) ?? null)
			: null,
		// The page came through Wheelhouse Cloud: it watches its remote session and recovers in place.
		relayed: viaRelay(request),
		// Set when that page is on a machine the cloud product made: the header's way back to Fleetyard.
		fleetyard: await fleetyardLink(request),
		// A fleet member's live review panel, relayed (above): never this page.
		fleetReview: false,
		// Issued only to pages Wheelhouse serves; mutating requests must echo it.
		sessionToken: sessionToken()
	};
};
