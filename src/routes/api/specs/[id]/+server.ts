import { json } from '@sveltejs/kit';
import { getRuntime } from '$lib/server/runtime';
import { NO_STORE, readJson } from '$lib/server/http';
import { readPatch } from '$lib/server/firstmate/specs';
import type { RequestHandler } from './$types';

/**
 * Changes a New task conversation: its title or project, the Create task
 * asked (`askedAt`, `after`), the task linked (`taskId`), the newest draft
 * (`draft`, `draftAt`), or removes it (`status: 'removed'`) and brings it back
 * (`status: 'open'`). Removing only hides it: the task made from it, and
 * Firstmate's own conversation, are untouched. Guarded in hooks.server.ts.
 */
export const PATCH: RequestHandler = async ({ request, params }) => {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	if (!runtime.specs)
		return json(
			{ message: 'New task conversations are not kept here.' },
			{ status: 503, headers: NO_STORE }
		);
	const read = await readJson(request, 131_072);
	if (!read.ok) return read.response;
	const patch = readPatch(read.body);
	if (typeof patch === 'string')
		return json({ message: patch }, { status: 400, headers: NO_STORE });
	const spec = await runtime.specs.update(params.id, patch);
	if (!spec) return json({ message: 'No such conversation.' }, { status: 404, headers: NO_STORE });
	return json({ spec }, { headers: NO_STORE });
};
