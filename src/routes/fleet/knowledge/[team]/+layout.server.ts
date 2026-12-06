import { cloudSettings, localDevPortal } from '$lib/server/cloud/local';
import { readTeamGraph } from '$lib/server/cloud/knowledge-graph';
import { KIND_ORDER } from '$lib/knowledge-portal';
import type { LayoutServerLoad } from './$types';

/**
 * A team's knowledge: its basics from the dev portal (counts by kind, what crews filed lately,
 * what is not known yet, what the captain owns), and the whole graph of its records, which comes
 * after the page has shown (it takes a search per kind the first time).
 */
export const load: LayoutServerLoad = async ({ params }) => {
	const overview = await localDevPortal().overview(params.team);
	const kinds = overview?.ok ? overview.value.counts.map((c) => c.type) : KIND_ORDER;
	return {
		team: params.team,
		overview,
		graph: readTeamGraph(cloudSettings(), params.team, kinds).catch(() => null)
	};
};
