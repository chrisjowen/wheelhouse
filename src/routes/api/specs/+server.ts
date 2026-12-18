import { json } from '@sveltejs/kit';
import { getRuntime } from '$lib/server/runtime';
import { NO_STORE, readJson } from '$lib/server/http';
import { readPatch } from '$lib/server/firstmate/specs';
import type { RequestHandler } from './$types';

const NO_STORE_HERE =
	'The Wheelhouse state directory is inside the Firstmate home, so New task conversations cannot be kept.';

/** The New task conversations (lib/chat/specs.ts), removed ones included, oldest first. */
export const GET: RequestHandler = async () => {
	const runtime = await getRuntime();
	const specs = runtime.configured ? (runtime.specs?.list() ?? []) : [];
	return json({ available: !!(runtime.configured && runtime.specs), specs }, { headers: NO_STORE });
};

/**
 * Starts a New task conversation, with an optional `{ title, project }`. Nothing
 * is sent to Firstmate until the captain writes in it. Guarded in hooks.server.ts.
 */
export const POST: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	if (!runtime.specs) return json({ message: NO_STORE_HERE }, { status: 503, headers: NO_STORE });
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const patch = readPatch({
		...('title' in read.body ? { title: read.body.title } : {}),
		...('project' in read.body ? { project: read.body.project } : {})
	});
	if (typeof patch === 'string')
		return json({ message: patch }, { status: 400, headers: NO_STORE });
	const spec = await runtime.specs.create(patch);
	return json({ spec }, { status: 201, headers: NO_STORE });
};
