import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import type { RequestHandler } from './$types';

/**
 * Clear on the Fleet thread's bar: `{ upTo: { <fleet>: <seq> } }` dismisses every open
 * notification each fleet's thread showed (Fleetyard's `…/notifications/clear`), or
 * `{ ids: [{ fleet, id }] }` the ones one sender's thread showed.
 */
export const POST: RequestHandler = async ({ request }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 64 * 1024);
	if (!read.ok) return read.response;
	const { upTo, ids } = read.body;
	let cleared = 0;
	const problems: string[] = [];
	if (upTo && typeof upTo === 'object' && !Array.isArray(upTo)) {
		for (const [fleet, seq] of Object.entries(upTo)) {
			if (typeof seq !== 'number') continue;
			const got = await on.local.notify.clear(fleet, seq);
			if (got.ok) cleared += got.value.cleared;
			else problems.push(got.message);
		}
	} else if (Array.isArray(ids)) {
		for (const x of ids.slice(0, 200) as { fleet?: unknown; id?: unknown }[]) {
			if (typeof x?.fleet !== 'string' || typeof x?.id !== 'string') continue;
			const got = await on.local.notify.setState(x.fleet, x.id, 'dismissed');
			if (got.ok) cleared++;
			else problems.push(got.message);
		}
	} else return notifyRefuse('Send { upTo } or { ids }.', 400);
	return problems.length && !cleared
		? notifyRefuse(problems[0], 502)
		: json({ cleared, problems }, { headers: NO_STORE });
};
