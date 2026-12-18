import { fleetNotifyOn, getRuntime, localNotify } from '$lib/server/runtime';
import { serverInstance } from '$lib/server/session';
import { eventStream } from '$lib/server/sse';
import type { RequestHandler } from './$types';

/** Changes closer together than this are told once. */
const SETTLE_MS = 400;

/**
 * Server-sent events for `/tv`: `server` (which server process answers, so the TV
 * notices a restart), then `changed` whenever what the TV draws may have changed (the
 * fleet, messages, Soundings, the fleet's notifications), after which it reads
 * /api/tv/state again. A TV gets no WebSocket through Wheelhouse Cloud, and nothing
 * of the main event stream: only that something changed.
 */
export const GET: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	const notify = (await fleetNotifyOn()) ? localNotify().notify : null;
	return eventStream(request, (send) => {
		let settle: ReturnType<typeof setTimeout> | null = null;
		const changed = () => {
			if (settle) return;
			settle = setTimeout(() => {
				settle = null;
				send('event: changed\ndata: {}\n\n');
			}, SETTLE_MS);
		};
		send(`event: server\ndata: ${JSON.stringify({ id: serverInstance() })}\n\n`);
		const unsubs = runtime.configured
			? [
					runtime.collector.subscribe(changed),
					runtime.soundings.subscribe(changed),
					notify ? notify.subscribe(changed) : () => {}
				]
			: [];
		return () => {
			if (settle) clearTimeout(settle);
			for (const u of unsubs) u();
		};
	});
};
