import { readJson } from '$lib/server/http';
import { answer, notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import { line } from '$lib/notifications';
import type { RequestHandler } from './$types';

/**
 * The captain's own copy of a notification changed: `{ fleet, id, state, task? }`, where
 * `state` is `dismissed` (Dismiss), `open` (Undo, Bring back) or `handed_to_firstmate`
 * (Hand to Firstmate, then again with `task` once Firstmate started one).
 */
export const POST: RequestHandler = async ({ request }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const { fleet, id, state } = read.body;
	if (typeof fleet !== 'string' || typeof id !== 'string')
		return notifyRefuse('Name the notification: its fleet and id.', 400);
	if (state !== 'open' && state !== 'dismissed' && state !== 'handed_to_firstmate')
		return notifyRefuse('Choose open, dismissed or handed_to_firstmate.', 400);
	const t = read.body.task as Record<string, unknown> | undefined;
	const task =
		t && typeof t.id === 'string'
			? { id: t.id.slice(0, 128), title: line(t.title, 200) ?? t.id.slice(0, 128) }
			: null;
	return answer(await on.local.notify.setState(fleet, id, state, task));
};
