import { json } from '@sveltejs/kit';
import { REMOTES_LOCAL_ONLY, viaRelay } from '$lib/server/cloud/remote';
import { NO_STORE, readJson } from '$lib/server/http';
import { shipEvents } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

const relayed = () => json({ message: REMOTES_LOCAL_ONLY }, { status: 403, headers: NO_STORE });
const missing = () =>
	json({ message: 'Wheelhouse is not set up yet.' }, { status: 503, headers: NO_STORE });

/**
 * "Share with your fleets" on Fleet → Membership: what this ship tells its fleets about its
 * work (cloud/ship-events.ts), and whether it is telling them now. Only on this computer.
 */
export const GET: RequestHandler = async ({ request }) => {
	if (viaRelay(request)) return relayed();
	const events = await shipEvents();
	if (!events) return missing();
	return json(await events.view(), { headers: NO_STORE });
};

/** `{ settings: { on, groups: { tasks, prs, screenshots, documents, previews } } }`. Captain-only. */
export const POST: RequestHandler = async ({ request }) => {
	if (viaRelay(request)) return relayed();
	const read = await readJson(request, 2048);
	if (!read.ok) return read.response;
	const events = await shipEvents();
	if (!events) return missing();
	const now = await events.settings();
	const asked = (read.body.settings ?? {}) as { on?: unknown; groups?: object };
	await events.save({
		on: asked.on ?? now.on,
		groups: { ...now.groups, ...(asked.groups ?? {}) }
	});
	return json(await events.view(), { headers: NO_STORE });
};
