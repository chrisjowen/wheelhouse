import { fleetNotifyOn, getRuntime, localNotify } from '$lib/server/runtime';
import { serverInstance } from '$lib/server/session';
import type { RequestHandler } from './$types';

const HEARTBEAT_MS = 15_000;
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
	const encoder = new TextEncoder();
	let cleanup = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			let settle: ReturnType<typeof setTimeout> | null = null;
			const send = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					cleanup();
				}
			};
			const changed = () => {
				if (settle) return;
				settle = setTimeout(() => {
					settle = null;
					send('event: changed\ndata: {}\n\n');
				}, SETTLE_MS);
			};
			send('retry: 3000\n\n');
			send(`event: server\ndata: ${JSON.stringify({ id: serverInstance() })}\n\n`);
			const unsubs = runtime.configured
				? [
						runtime.collector.subscribe(changed),
						runtime.soundings.subscribe(changed),
						notify ? notify.subscribe(changed) : () => {}
					]
				: [];
			const heartbeat = setInterval(() => send(': keep-alive\n\n'), HEARTBEAT_MS);
			cleanup = () => {
				if (closed) return;
				closed = true;
				clearInterval(heartbeat);
				if (settle) clearTimeout(settle);
				for (const u of unsubs) u();
				try {
					controller.close();
				} catch {
					// already closed
				}
			};
			request.signal.addEventListener('abort', () => cleanup());
		},
		cancel() {
			cleanup();
		}
	});
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-store',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
};
