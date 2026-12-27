import { redirect } from '@sveltejs/kit';
import { getRuntime } from '$lib/server/runtime';
import { cloudSignInPending } from '$lib/server/setup/cloud';
import { setupRefuses } from '$lib/server/setup/terminal';
import type { PageServerLoad } from './$types';

// What a browser that setup refuses sees while this Wheelhouse has no Firstmate (hooks.server.ts
// sends its pages to /setup, which sends it here): setup has to be finished on the computer itself.
// A browser on this computer goes to the wizard, and once Firstmate is set up, to Wheelhouse.
export const load: PageServerLoad = async ({ request, getClientAddress }) => {
	if (!setupRefuses(getClientAddress(), request.headers.get('x-wheelhouse-remote'))) {
		redirect(303, '/setup');
	}
	if ((await getRuntime()).configured && !cloudSignInPending(process.env)) redirect(303, '/');
	return {};
};
