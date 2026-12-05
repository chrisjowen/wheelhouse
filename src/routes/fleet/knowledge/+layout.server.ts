import { error } from '@sveltejs/kit';
import { switchedOff, type FleetView } from '$lib/fleet';
import { cloudSettings, localDevPortal } from '$lib/server/cloud/local';
import { readKnowledgeSetup } from '$lib/server/cloud/knowledge-setup';
import type { LayoutServerLoad } from './$types';

/**
 * Fleet → Knowledge: the team's dev portal, while the fleet's dev portal (`knowledge`)
 * is on for this ship. Switched off by the fleet, it says why instead; with no fleet
 * document that has it, it is not there.
 */
export const load: LayoutServerLoad = async ({ parent, depends }) => {
	depends('wh:knowledge');
	const { membership } = await parent();
	const view = membership as FleetView | null;
	const shown = await localDevPortal()
		.shown()
		.catch(() => false);
	const off = shown ? null : switchedOff(view, 'knowledge');
	if (!shown && !off) error(404, 'Not found');
	return {
		knowledgeOff: off,
		// The crew reads the dev portal here but does not file into it.
		filingOff: shown ? switchedOff(view, 'knowledge.write') : null,
		// This ship's connection to its teams' knowledge, the captain's choices, usage and setup.
		knowledge: shown ? await readKnowledgeSetup(cloudSettings()) : null
	};
};
