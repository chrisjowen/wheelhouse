import { cloudSettings } from '$lib/server/cloud/local';
import { readKnowledgeView } from '$lib/server/cloud/knowledge';
import type { PageServerLoad } from './$types';

/** Fleet → Knowledge: what the connector keeps of this ship's knowledge access, never a token. */
export const load: PageServerLoad = async ({ depends }) => {
	depends('wh:knowledge');
	return { knowledge: await readKnowledgeView(cloudSettings()) };
};
