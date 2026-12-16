import { redirect } from '@sveltejs/kit';
import { loadSlots } from '$lib/server/runtime';
import { slotKey } from '$lib/plugins/keys';
import { simpleRedirect, VIEW_COOKIE } from '$lib/phone';
import type { PageServerLoad } from './$types';

// Plugin entries for the fleet: bridge.card cards follow Firstmate's replies that link them.
// A focused task's evidence is read in the browser, so focusing never waits on a load.
// A phone that hasn't chosen the full Wheelhouse opens the simple view instead (lib/phone.ts).
export const load: PageServerLoad = async ({ request, cookies, url, untrack }) => {
	const simple = untrack(() =>
		simpleRedirect(request.headers.get('user-agent') ?? '', cookies.get(VIEW_COOKIE), url)
	);
	if (simple) redirect(307, simple);
	return { slots: await loadSlots([slotKey.fleet]), slotsAt: Date.now() };
};
