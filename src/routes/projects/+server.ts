import { redirect } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

// Every project's work is on the home page's task rail now; a project keeps its own page.
export const GET: RequestHandler = () => redirect(307, '/');
