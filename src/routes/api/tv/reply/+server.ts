import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { getRuntime } from '$lib/server/runtime';
import { validateSend } from '$lib/server/store/messenger';
import { REPLY_MAX } from '$lib/tv';
import type { RequestHandler } from './$types';

/**
 * A short reply from the TV to Firstmate, as a message through its inbox (never typed
 * into its session): `{ text, taskId? }` with an Idempotency-Key header, at most
 * REPLY_MAX characters, marked as sent from the TV. About a task, it names the task.
 */
export const POST: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	if (!runtime.messenger) {
		const reason = runtime.collector.health().messaging.reason ?? 'Messaging is not set up.';
		return json({ message: reason }, { status: 503, headers: NO_STORE });
	}
	const read = await readJson(request, 4 * 1024);
	if (!read.ok) return read.response;
	const { text, taskId } = read.body;
	if (typeof text !== 'string' || !text.trim() || text.length > REPLY_MAX) {
		return json(
			{ message: `A reply from the TV is 1 to ${REPLY_MAX} characters.` },
			{ status: 400, headers: NO_STORE }
		);
	}
	// A second mate's task (`<task>@<mate>`) is answered from a laptop or phone, not the TV.
	const about = typeof taskId === 'string' && !taskId.includes('@') ? taskId : null;
	const valid = validateSend(
		request.headers.get('idempotency-key'),
		`From the TV: ${text.trim()}`,
		about
	);
	if (!valid.ok) return json({ message: valid.error }, { status: valid.status, headers: NO_STORE });
	const r = await runtime.messenger.send(valid.input);
	if (!r.ok) return json({ message: r.error }, { status: r.status, headers: NO_STORE });
	return json(
		{ replay: !r.created, delivery: r.message.delivery },
		{ status: r.created ? 201 : 200, headers: NO_STORE }
	);
};
