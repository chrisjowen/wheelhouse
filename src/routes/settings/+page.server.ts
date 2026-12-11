import { redirect } from '@sveltejs/kit';
import type { PageServerLoad } from './$types';

// Settings opens on its first page, Firstmate.
export const load: PageServerLoad = async () => redirect(307, '/settings/firstmate');
