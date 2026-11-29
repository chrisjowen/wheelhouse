import { remotesPage } from '$lib/server/cloud/page';
import type { PageServerLoad } from './$types';

/** The Overview's Remotes card: whether remote access is started. */
export const load: PageServerLoad = async ({ request }) => ({
	remote: (await remotesPage(request)).view
});
