import type { FleetReviewFleet } from '../../comms';
import { shipFleets } from '../../fleets';
import { currentFleet, currentFleets, fleetCloud } from '../runtime';
import { commsRefuse } from './comms-route';

/**
 * What the `/api/fleet/comms/reviews*` routes share: Fleet on, and the fleets this Mac is
 * in, which are the only ones a PR of the captain's can be put to.
 */
export async function reviewFleets(): Promise<
	{ ok: true; fleets: FleetReviewFleet[] } | { ok: false; response: Response }
> {
	if (!(await fleetCloud()))
		return {
			ok: false,
			response: commsRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404)
		};
	const view = await currentFleets();
	return {
		ok: true,
		fleets: shipFleets(view.list).map((f) => ({ slug: f.slug, name: f.name }))
	};
}

/** The captain's own work, as Wheelhouse collected it: a PR is only ever one of theirs. */
export const ownFleet = () => currentFleet();
