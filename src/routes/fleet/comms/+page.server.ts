import { FLEET_PLUGIN } from '$lib/server/plugins/fleet';
import { pluginUiUrl } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Comms: where the Fleet plugin's UI bundle, Fleetyard's `<fleet-comms>` element,
 * is imported from. The page draws it in the browser, with Wheelhouse's own transport.
 */
export const load: PageServerLoad = async () => ({ ui: await pluginUiUrl(FLEET_PLUGIN) });
