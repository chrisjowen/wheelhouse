import type { PageServerLoad } from './$types';

/** Every record of the team's knowledge, by kind: the records come from the layout's graph. */
export const load: PageServerLoad = async ({ url }) => ({
	kind: url.searchParams.get('kind')?.slice(0, 40) ?? ''
});
