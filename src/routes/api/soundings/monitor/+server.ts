import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { getRuntime } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

/**
 * The Monitor on the Health page (part of the experimental `soundings`
 * feature; hooks.server.ts answers 404 while it is off): what is running on
 * this computer right now, as Claude sessions, Firstmate agent windows and the
 * programs the sessions started. Read-only: it runs `ps` and `tmux list-*` and
 * reads Claude's session files, and every command line is masked first.
 */
export const GET: RequestHandler = async () => {
	const r = await getRuntime();
	if (!r.configured) return json({ message: r.error }, { status: 503, headers: NO_STORE });
	return json(await r.monitor.snapshot(), { headers: NO_STORE });
};
