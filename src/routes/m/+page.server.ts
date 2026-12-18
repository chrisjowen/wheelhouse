import { redirect } from '@sveltejs/kit';
import { currentTv } from '$lib/server/tvroute';
import { featureSettings } from '$lib/server/features';
import { stepupKeys } from '$lib/server/stepup';
import type { PageServerLoad } from './$types';

/**
 * What the simple phone view draws first (lib/phone.ts), the TV's own views; after that
 * it reads /api/tv/ itself (lib/client/tv.svelte.ts). `passkey`: sensitive changes from
 * here need the captain's passkey (lib/server/stepup.ts), so the page asks for one
 * rather than a hold. While the simple phone view is off (Settings → Experimental features),
 * /m opens the full Wheelhouse.
 */
export const load: PageServerLoad = async ({ request }) => {
	if (!(await featureSettings()).simplePhoneView) redirect(307, '/');
	return { tv: await currentTv(), passkey: (await stepupKeys(request)) !== null };
};
