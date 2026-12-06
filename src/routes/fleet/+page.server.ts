import { remotesPage } from '$lib/server/cloud/page';
import { fleetCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * The Overview's Remotes card (whether remote access is started), and for the fleet the
 * captain is looking at, its people and its machines, from Fleetyard.
 */
export const load: PageServerLoad = async ({ request, parent }) => {
	const { fleets } = await parent();
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	const [remote, people, machines] = await Promise.all([
		remotesPage(request).then((r) => r.view),
		cloud && slug ? cloud.people(slug) : null,
		cloud && slug ? cloud.machines(slug) : null
	]);
	return { remoteAccess: remote, people, machines };
};
