import { redirect } from '@sveltejs/kit';
import { setupService } from '$lib/server/setup/service';
import { setupRefuses } from '$lib/server/setup/terminal';
import type { PageServerLoad } from './$types';

// The setup wizard: only for a browser on this computer, never through Wheelhouse Cloud
// (except on a cloud machine: see setup/cloud.ts). Anyone else is told how to finish it there.
export const load: PageServerLoad = async ({ request, getClientAddress }) => {
	if (setupRefuses(getClientAddress(), request.headers.get('x-wheelhouse-remote'))) {
		redirect(303, '/setup/elsewhere');
	}
	return { setup: await setupService().view() };
};
