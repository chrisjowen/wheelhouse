import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { liveSession } from '$lib/server/live/sessions';
import type { RequestHandler } from './$types';
import { eventStream } from '$lib/server/sse';

/** Server-sent events for one discussion: the crew's reply as it streams (`delta`), `tool`, `done`, `gone`. */
export const GET: RequestHandler = async ({ params, request }) => {
	const session = liveSession(params.id);
	if (!session) return json({ message: 'No such discussion.' }, { status: 404, headers: NO_STORE });
	return eventStream(
		request,
		(send) => session.crew.on((e) => send(`data: ${JSON.stringify(e)}\n\n`)),
		{ retryMs: 2000 }
	);
};
