import { localDevPortal } from '$lib/server/cloud/local';
import type { PageServerLoad } from './$types';

/** One record of a team's knowledge: what it is, how it connects, how it touches the captain, and its evidence. */
export const load: PageServerLoad = async ({ params }) => ({
	record: await localDevPortal().record(params.team, params.id)
});
