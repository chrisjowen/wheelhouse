import { FLEET_PLUGIN } from '$lib/server/plugins/fleet';
import { pluginUiUrl } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Chat: where the Fleet plugin's UI bundle, with Fleetyard's `<fleet-chat>` element,
 * is imported from. The page draws it in the browser, with Wheelhouse's own transport.
 */
export const load: PageServerLoad = async () => ({ ui: await pluginUiUrl(FLEET_PLUGIN) });
