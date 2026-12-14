import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { answer, notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import type { RequestHandler } from './$types';

/**
 * Fleet → Alerts (cloud/notify-rules.ts): the captain's rules for what their ship's events
 * tell the fleet.
 *
 * - `GET`: the rules, each event kind's default, and Sent lately.
 * - `POST { rule }`: keeps a rule, new or changed (by its id); Firstmate's `fleet-alert`
 *   card's Keep this alert sends `made: { via: 'chat' }`.
 * - `POST { default: { on, send, to, as } }`: what an event no rule covers does.
 * - `DELETE ?id=<rule>`: deletes a rule.
 */
export const GET: RequestHandler = async () => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	return json(await on.local.rules.view(), { headers: NO_STORE });
};

export const POST: RequestHandler = async ({ request }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 16 * 1024);
	if (!read.ok) return read.response;
	const { rule, default: d } = read.body;
	if (rule) return answer(await on.local.rules.put(rule));
	if (d && typeof d === 'object') {
		const { on: kind, ...rest } = d as Record<string, unknown>;
		return answer(await on.local.rules.setDefault(kind, rest));
	}
	return notifyRefuse('Send { rule } or { default }.', 400);
};

export const DELETE: RequestHandler = async ({ url }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const id = url.searchParams.get('id') ?? '';
	return (await on.local.rules.remove(id))
		? json({ ok: true }, { headers: NO_STORE })
		: notifyRefuse('There is no such alert.', 404);
};
