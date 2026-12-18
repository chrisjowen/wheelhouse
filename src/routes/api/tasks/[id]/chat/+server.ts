import { TASK_ID } from '$lib/server/firstmate/adapter';
import { getRuntime, unavailableFirstmate } from '$lib/server/runtime';
import type { FeedEvent } from '$lib/server/sessions/transcript';
import type { RequestHandler } from './$types';
import { eventStream } from '$lib/server/sse';

/**
 * Server-sent events for a task's Chat: its worker's own conversation, as
 * /api/firstmate/chat sends Firstmate's (`session`, `reset`, `records`,
 * `replace`, `synced`), from its transcript (lib/server/crew/feeds.ts).
 * Read-only. A second mate's task (`<task>@<mate>`) is not followed yet: its
 * `session` says so.
 */
export const GET: RequestHandler = async ({ params, request }) => {
	const runtime = await getRuntime();
	const unread = !runtime.configured
		? runtime.error
		: params.id.includes('@')
			? 'Wheelhouse cannot show a second mate’s worker’s conversation yet.'
			: !TASK_ID.test(params.id)
				? 'The task id is not valid.'
				: null;
	const feed = runtime.configured && !unread ? runtime.workerFeeds.feed(params.id) : null;
	return eventStream(request, (send) => {
		const event = (e: FeedEvent) => send(`event: ${e.type}\ndata: ${JSON.stringify(e.data)}\n\n`);
		return feed
			? feed.subscribe(event)
			: (event({ type: 'session', data: unavailableFirstmate(unread ?? '') }),
				event({ type: 'synced', data: null }),
				() => {});
	});
};
