import {
	currentCrew,
	currentFleet,
	getRuntime,
	currentHealth,
	currentHeadroom,
	currentInbox,
	currentAddressRewrites,
	currentHostedPreviews,
	currentPullRequestTabs,
	currentReviewSurface
} from '$lib/server/runtime';
import { fleetyardLink } from '$lib/server/cloud/fleetyard';
import { cloudSettings } from '$lib/server/cloud/local';
import { remoteView, viaRelay } from '$lib/server/cloud/remote';
import { sessionToken } from '$lib/server/session';
import { featureSettings } from '$lib/server/features';
import { readMateNames } from '$lib/server/matenames';
import type { LayoutServerLoad } from './$types';

export const load: LayoutServerLoad = async ({ request }) => {
	const features = await featureSettings();
	return {
		features,
		fleet: await currentFleet(),
		// Second mates' display names (Wheelhouse's own config; ids stay as they are).
		mateNames: await readMateNames(),
		eventsPaused: features.fleet
			? await getRuntime().then((r) =>
					r.configured && r.events ? r.events.view().then((v) => v.settings.paused) : false
				)
			: false,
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
		remote: features.fleet ? remoteView(request) : null,
		// This ship has joined a fleet through a gateway (it is paired there), which Fleet's pages
		// other than its Overview reach through: until then the menu shows them locked.
		fleetJoined: features.fleet
			? viaRelay(request) || !!(await cloudSettings().read()).settings.device
			: false,
		// The page came through Wheelhouse Cloud: it watches its remote session and recovers in place.
		relayed: viaRelay(request),
		// Set when that page is on a machine the cloud product made: the header's way back to Fleetyard.
		fleetyard: features.fleet ? await fleetyardLink(request) : null,
		// Issued only to pages Wheelhouse serves; mutating requests must echo it.
		sessionToken: sessionToken()
	};
};
