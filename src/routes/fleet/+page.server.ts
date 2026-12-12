import { FLEET_FIRST_VERSION } from '$lib/fleet';
import { remotesPage } from '$lib/server/cloud/page';
import { fleetCloud, fleetMembersCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * Fleet's one page: remote control (whether it is started, its sessions), and the crew of the
 * team fleet the captain is looking at, its people and their machines, from Fleetyard. A
 * personal fleet is the captain alone, so a team fleet is shown first. The connection and the
 * fleets' names come from the layout. The page asks again (`fleet:members`) while it is open.
 * Beyond Fleet's first version, the Overview: the fleet's people and machines.
 */
export const load: PageServerLoad = async ({ request, parent, depends }) => {
	depends('fleet:members');
	const { fleets } = await parent();
	if (FLEET_FIRST_VERSION) {
		const teams = fleets.list?.fleets.filter((f) => f.kind === 'company') ?? [];
		const fleet =
			fleets.current?.kind === 'company'
				? fleets.current
				: (teams.find((f) => f.thisShip) ?? teams[0] ?? null);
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
