import { redirect } from '@sveltejs/kit';
import { loadSlots } from '$lib/server/runtime';
import { slotKey } from '$lib/plugins/keys';
import { simpleRedirect, VIEW_COOKIE } from '$lib/phone';
import { featureSettings } from '$lib/server/features';
import type { PageServerLoad } from './$types';

// Plugin entries for the fleet: bridge.card cards follow Firstmate's replies that link them.
// A focused task's evidence is read in the browser, so focusing never waits on a load.
// While the simple phone view is on (Settings → Experimental features), a phone that hasn't
// chosen the full Wheelhouse opens it instead (lib/phone.ts).
export const load: PageServerLoad = async ({ request, cookies, url, untrack }) => {
	const phoneView = (await featureSettings()).simplePhoneView;
	const simple = untrack(() =>
		phoneView
			? simpleRedirect(request.headers.get('user-agent') ?? '', cookies.get(VIEW_COOKIE), url)
			: null
	);
	if (simple) redirect(307, simple);
	return { slots: await loadSlots([slotKey.fleet]), slotsAt: Date.now() };
};
