import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// On deck is the home page's task rail now (a sheet on a phone).
export const load: PageServerLoad = () => redirect(307, '/');
