import { currentTv } from '$lib/server/tvroute';
import { stepupKeys } from '$lib/server/stepup';
import type { PageServerLoad } from './$types';

/**
 * What the simple phone view draws first (lib/phone.ts), the TV's own views; after that
 * it reads /api/tv/ itself (lib/client/tv.svelte.ts). `passkey`: sensitive changes from
 * here need the captain's passkey (lib/server/stepup.ts), so the page asks for one
 * rather than a hold.
 */
export const load: PageServerLoad = async ({ request }) => ({
	tv: await currentTv(),
	passkey: (await stepupKeys(request)) !== null
});
