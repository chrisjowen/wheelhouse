import { streamOpened } from './soundings/counters';

const HEARTBEAT_MS = 15_000;
/** How much the stream itself buffers before it counts as behind (desiredSize counts bytes). */
const HIGH_WATER_BYTES = 64 * 1024;
/**
 * A client this far behind has stopped reading (a sleeping laptop, a frozen tab): its
 * stream errors, which drops what is queued and lets EventSource reconnect when it wakes.
 */
export const MAX_QUEUED_BYTES = 2 * 1024 * 1024;

export interface EventStreamOptions {
	/** The reconnect delay the client is told (`retry:`), in ms. */
	retryMs?: number;
	heartbeatMs?: number;
}

/**
 * A server-sent event response. `open` starts the route's subscriptions with
 * `send` (one complete SSE chunk, such as `event: x\ndata: {}\n\n`) and returns
 * what stops them, which runs once: when the client goes, the request aborts,
 * or the client stops reading. Every chunk, the heartbeat included, goes through
 * one bound on what may queue, so no stream grows without limit.
 */
export function eventStream(
	request: Request,
	open: (send: (chunk: string) => void) => () => void,
	opts: EventStreamOptions = {}
): Response {
	const encoder = new TextEncoder();
	let cleanup = () => {};
	const stream = new ReadableStream<Uint8Array>(
		{
			start(controller) {
				let closed = false;
				let stop: (() => void) | null = null;
				// Counted for Soundings' vitals while it is open.
				const counted = streamOpened();
				const heartbeat = setInterval(
					() => send(': keep-alive\n\n'),
					opts.heartbeatMs ?? HEARTBEAT_MS
				);
				const end = (stalled: boolean) => {
					if (closed) return;
					closed = true;
					counted();
					clearInterval(heartbeat);
					stop?.();
					try {
						if (stalled) controller.error(new Error('The client stopped reading.'));
						else controller.close();
					} catch {
						// already closed
					}
				};
				cleanup = () => end(false);
				const send = (chunk: string) => {
					if (closed) return;
					const queued = HIGH_WATER_BYTES - (controller.desiredSize ?? HIGH_WATER_BYTES);
					if (queued > MAX_QUEUED_BYTES) {
						end(true);
						return;
					}
					try {
						controller.enqueue(encoder.encode(chunk));
					} catch {
						end(false);
					}
				};
				send(`retry: ${opts.retryMs ?? 3000}\n\n`);
				const off = open(send);
				// It may have ended while opening.
				if (closed) return off();
				stop = off;
				request.signal.addEventListener('abort', () => end(false));
			},
			cancel() {
				cleanup();
			}
		},
		new ByteLengthQueuingStrategy({ highWaterMark: HIGH_WATER_BYTES })
	);
	return new Response(stream, {
		headers: {
			'content-type': 'text/event-stream; charset=utf-8',
			'cache-control': 'no-store',
			connection: 'keep-alive',
			'x-accel-buffering': 'no'
		}
	});
}
