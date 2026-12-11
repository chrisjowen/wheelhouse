import { fleetMembersCloud } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Members: the people of the fleet the captain is looking at and their machines,
 * from Fleetyard. A personal fleet is the captain alone, so a team fleet is shown first.
 * The page asks again (`fleet:members`) while it is open.
 */
export const load: PageServerLoad = async ({ parent, depends }) => {
	depends('fleet:members');
	const { fleets } = await parent();
	const teams = fleets.list?.fleets.filter((f) => f.kind === 'company') ?? [];
	const fleet =
		fleets.current?.kind === 'company'
			? fleets.current
			: (teams.find((f) => f.thisShip) ?? teams[0] ?? null);
	const cloud = fleet ? await fleetMembersCloud() : null;
	const [people, machines] =
		cloud && fleet
			? await Promise.all([cloud.people(fleet.slug), cloud.machines(fleet.slug)])
			: [null, null];
	return { fleet, people, machines };
};
