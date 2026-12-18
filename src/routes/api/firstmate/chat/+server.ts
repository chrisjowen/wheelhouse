import { getRuntime, unavailableFirstmate } from '$lib/server/runtime';
import type { FeedEvent } from '$lib/server/sessions/transcript';
import type { RequestHandler } from './$types';
import { eventStream } from '$lib/server/sse';

/**
 * Server-sent events for the chat: `session` (where the Firstmate session
 * stands), `reset` (which transcript is followed; the page starts over),
 * `records` (transcript records, oldest first, as they are written), and
 * `synced` (this page now has the transcript as it stands).
 */
export const GET: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	return eventStream(request, (send) => {
		const event = (e: FeedEvent) => send(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
		return runtime.configured
			? runtime.chat.subscribe(event)
			: (event({ type: 'session', data: unavailableFirstmate(runtime.error) }),
				event({ type: 'synced', data: null }),
				() => {});
	});
};
