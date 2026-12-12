import type { RequestEvent } from '@sveltejs/kit';

/**
 * Where the addresses of pages folded into the home page (the Bridge) go now.
 * The Harbour board, the Decisions page, On deck's own page and a task's page
 * all became the home page's task rail and its focus on a task: `/?task=<id>`
 * (`&tab=` for one of the task's switches), and `/?decision=<card id>` for a
 * call, brought into view in the chat where it is answered.
 */

const home = (q: Record<string, string | null>) => {
	const params = new URLSearchParams();
	for (const [k, v] of Object.entries(q)) if (v) params.set(k, v);
	const s = params.toString();
	return s ? `/?${s}` : '/';
};

/**
 * A task's page: the home page focused on it, on the tab its link named (a
 * full-screen preview on Live preview). The browser keeps a link's `#anchor`
 * across the redirect itself.
 */
export function taskPageMoved(id: string, url: URL): string {
	const tab =
		url.searchParams.get('tab') ?? (url.searchParams.get('full') === '1' ? 'preview' : null);
	return home({ task: id, tab });
}

/** The Harbour: the home page (on the task an old link named); one project's work keeps its own page. */
export function harbourMoved(url: URL): string {
	const project = url.searchParams.get('project');
	const task = url.searchParams.get('task');
	if (project && !task) return `/projects/${encodeURIComponent(project)}`;
	return home({ task });
}

/** The Decisions page: the call it opened on, in the chat; else the task it was filtered to; else the home page. */
export function decisionsMoved(url: URL): string {
	const card = url.searchParams.get('d');
	if (card) return home({ decision: card });
	return home({ task: url.searchParams.get('task') });
}

/**
 * Where an address from when a task opened in a side panel over another page
 * (`/projects/lumen?task=<id>`, say) goes now: the home page focused on that
 * task. Only a page opened in the browser; the home page, requests to the API
 * and plugins keep their own `?task=`.
 */
export function oldTaskLink(event: Pick<RequestEvent, 'request' | 'url' | 'isDataRequest'>) {
	const { request, url } = event;
	if (request.method !== 'GET' && request.method !== 'HEAD') return null;
	if (event.isDataRequest || !request.headers.get('accept')?.includes('text/html')) return null;
	const id = url.searchParams.get('task');
	if (
		!id ||
		url.pathname === '/' ||
		/^\/(api|plugins|tasks|harbour|inbox)(\/|$)/.test(url.pathname)
	)
		return null;
	return home({ task: id });
}
