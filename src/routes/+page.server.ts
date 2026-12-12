import { loadSlots } from '$lib/server/runtime';
import { slotKey } from '$lib/plugins/keys';
import type { PageServerLoad } from './$types';

// Plugin entries for the fleet: bridge.card cards follow Firstmate's replies that link them.
// A focused task's evidence is read in the browser, so focusing never waits on a load.
export const load: PageServerLoad = async () => ({
	slots: await loadSlots([slotKey.fleet]),
	slotsAt: Date.now()
});
