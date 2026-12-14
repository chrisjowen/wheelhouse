import { readJson } from '$lib/server/http';
import { answer, notifyOn, notifyRefuse } from '$lib/server/cloud/notify-route';
import type { RequestHandler } from './$types';

/**
 * The captain's answer to "Send this to the fleet?" (an alert set to Ask me first):
 * `{ id, choice }`, where `choice` is `send`, `skip` (Not this time), `always` or `never`.
 */
export const POST: RequestHandler = async ({ request }) => {
	const on = await notifyOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const { id, choice } = read.body;
	if (typeof id !== 'string' || !['send', 'skip', 'always', 'never'].includes(choice as string))
		return notifyRefuse('Name the send and choose send, skip, always or never.', 400);
	return answer(await on.local.rules.answer(id, choice as 'send' | 'skip' | 'always' | 'never'));
};
