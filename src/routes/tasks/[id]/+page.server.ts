import { redirect } from '@sveltejs/kit';
import { taskPageMoved } from '$lib/server/oldlinks';
import type { PageServerLoad } from './$types';

// A task's page is the home page focused on the task, its switches over the chat about it.
export const load: PageServerLoad = ({ params, url }) =>
	redirect(307, taskPageMoved(params.id, url));
