import { redirect } from '@sveltejs/kit';
import { harbourMoved } from '$lib/server/oldlinks';
import type { PageServerLoad } from './$types';

// The Harbour board is the home page's task rail now; one project's work keeps its own page.
export const load: PageServerLoad = ({ url }) => redirect(307, harbourMoved(url));
