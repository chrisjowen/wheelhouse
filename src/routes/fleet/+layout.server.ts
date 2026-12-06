import { error } from '@sveltejs/kit';
import { fleetPage } from '$lib/server/cloud/page';
import { fleetOn } from '$lib/server/runtime';
import type { LayoutServerLoad } from './$types';

/**
 * The fleet this ship is in, for the row's locked tabs and the Overview. Fleet's pages are the
 * Fleet plugin's: while the captain has it off, they are not there.
 */
export const load: LayoutServerLoad = async ({ request }) => {
	if (!(await fleetOn())) {
		error(404, {
			message: 'Fleet is off. Turn it on in Settings → Plugins → Fleet.',
			action: { label: 'Open Settings → Plugins → Fleet', href: '/settings/plugins/fleet' }
		});
	}
	const { view, gateway } = await fleetPage(request);
	return { membership: view, relayGateway: gateway };
};
