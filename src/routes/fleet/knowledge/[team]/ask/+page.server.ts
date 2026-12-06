import { localDevPortal } from '$lib/server/cloud/local';
import type { PageServerLoad } from './$types';

/** A question asked of the team's Docket: the records it holds for it, or that it holds none. */
export const load: PageServerLoad = async ({ params, url }) => {
	const q = url.searchParams.get('q')?.trim().slice(0, 300) ?? '';
	return { q, answer: q ? await localDevPortal().ask(params.team, q) : null };
};
