import { redirect } from '@sveltejs/kit';
import { decisionsMoved } from '$lib/server/oldlinks';
import type { PageServerLoad } from './$types';

// Calls are answered in the Firstmate chat now, where they were asked; the task rail flags them.
export const load: PageServerLoad = ({ url }) => redirect(307, decisionsMoved(url));
