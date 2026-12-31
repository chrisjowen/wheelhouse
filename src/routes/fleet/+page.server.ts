import { FLEET_FIRST_VERSION } from '$lib/fleet';
import { remotesPage } from '$lib/server/cloud/page';
import { fleetCloud, fleetMembersCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * Fleet's one page: remote control (whether it is started, its sessions), and the crew of the
 * fleet selected in the header's switcher, its people and their machines, from Fleetyard; none
 * while no fleet is selected. The connection and the fleets come from the layout. The page asks
 * again (`fleet:members`) while it is open. Beyond Fleet's first version, the Overview: the
 * fleet's people and machines.
 */
export const load: PageServerLoad = async ({ request, parent, depends }) => {
	depends('fleet:members');
	const { fleets } = await parent();
	if (FLEET_FIRST_VERSION) {
		const fleet = fleets.current;
		const cloud = fleet ? await fleetMembersCloud() : null;
		const [remote, people, machines] = await Promise.all([
			remotesPage(request).then((r) => r.view),
			cloud && fleet ? cloud.people(fleet.slug) : null,
			cloud && fleet ? cloud.machines(fleet.slug) : null
		]);
		return { remoteAccess: remote, fleet, people, machines };
	}
	const slug = fleets.current?.slug ?? null;
	const cloud = slug ? await fleetCloud() : null;
	const [remote, people, machines] = await Promise.all([
		remotesPage(request).then((r) => r.view),
		cloud && slug ? cloud.people(slug) : null,
		cloud && slug ? cloud.machines(slug) : null
	]);
	return { remoteAccess: remote, fleet: null, people, machines };
};
