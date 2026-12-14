import {
	currentCrew,
	currentMessages,
	fleetLaterOn,
	fleetNotifyOn,
	getRuntime,
	localNotify,
	unconfiguredFleet,
	unconfiguredHealth
} from '$lib/server/runtime';
import type { CollectorEvent } from '$lib/server/collector/collector';
import type { BellEvent } from '$lib/server/bell/bell';
import { serverInstance } from '$lib/server/session';
import type { ShipAlert } from '$lib/types';
import type { CrewView } from '$lib/crew';
import type { SoundingsChat } from '$lib/soundings';
import type { RequestHandler } from './$types';
import { streamOpened } from '$lib/server/soundings/counters';
import { localComms } from '$lib/server/cloud/local';
import type { CommsStreamEvent } from '$lib/comms';
import type { NotificationsView } from '$lib/notifications';

const HEARTBEAT_MS = 15_000;

type StreamEvent =
	| CollectorEvent
	| BellEvent
	| { type: 'alerts'; data: ShipAlert[] }
	| { type: 'crew'; data: CrewView }
	| { type: 'soundings'; data: SoundingsChat }
	| { type: 'events-status'; data: { paused: boolean } }
	| { type: 'comms'; data: CommsStreamEvent }
	| { type: 'notifications'; data: NotificationsView };

/**
 * Each pushed event's data, serialised once for every open stream rather than
 * once per stream (the fleet alone is tens of KB), keyed by the data object
 * pushed.
 */
const serialized = new WeakMap<object, string>();

function eventData(e: StreamEvent): string {
	if (typeof e.data !== 'object' || e.data === null) return JSON.stringify(e.data);
	let s = serialized.get(e.data);
	if (s === undefined) {
		s = JSON.stringify(e.data);
		serialized.set(e.data, s);
	}
	return s;
}

/**
 * Server-sent events: which server process is answering (`server`, so a page
 * notices a restart), the current fleet, health, messages and recent ship's
 * bell alerts (`alerts`) on connect, then fleet, health and messages whenever
 * they change (a collector round that changed nothing pushes nothing), the open crew discussions (`crew`)
 * on connect and whenever they change, Soundings for the Firstmate chat (`soundings`:
 * whether it is on, and its cards) likewise, each new alert (`alert`) as the bell
 * raises it, and the id of a session question once it is answered
 * (`settled`), and, while Fleet is on, each line the connector writes to a fleet's
 * comms log (`comms`: an event, a read, who is around, whether it is live; see
 * cloud/comms.ts). A browser opens one of
 * these and its tabs share it (see lib/client/live.svelte.ts).
 */
export const GET: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	const messages = await currentMessages();
	const crew = await currentCrew();
	const comms = (await fleetLaterOn()) ? localComms() : null;
	// Fleet notifications (cloud/notifications.ts): the whole view, whenever it changes.
	const notify = (await fleetNotifyOn()) ? localNotify().notify : null;
	const encoder = new TextEncoder();
	let cleanup = () => {};

	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			let closed = false;
			// Counted for Soundings' vitals while it is open.
			const counted = streamOpened();
			const send = (chunk: string) => {
				if (closed) return;
				try {
					controller.enqueue(encoder.encode(chunk));
				} catch {
					cleanup();
				}
			};
			const event = (e: StreamEvent) => {
				send(`event: ${e.type}\ndata: ${eventData(e)}\n\n`);
			};

			send('retry: 3000\n\n');
			send(`event: server\ndata: ${JSON.stringify({ id: serverInstance() })}\n\n`);
			if (runtime.configured) {
				event({ type: 'fleet', data: runtime.collector.getFleet() });
				event({ type: 'health', data: runtime.collector.health() });
				event({ type: 'alerts', data: runtime.bell.recent() });
			} else {
				event({ type: 'fleet', data: unconfiguredFleet(runtime.error) });
				event({ type: 'health', data: unconfiguredHealth(runtime.error) });
			}
			event({ type: 'messages', data: messages });
			event({ type: 'crew', data: crew });
			const unsubscribe = runtime.configured ? runtime.collector.subscribe(event) : () => {};
			const uncrew = runtime.configured
				? runtime.crew.subscribe((data) => event({ type: 'crew', data }))
				: () => {};
			const unring = runtime.configured ? runtime.bell.subscribe(event) : () => {};
			const uncomms = comms
				? comms.tail.subscribe((fleet, r) => event({ type: 'comms', data: { fleet, ...r } }))
				: () => {};
			const unnotify = notify
				? notify.subscribe((data) => event({ type: 'notifications', data }))
				: () => {};
			if (notify)
				void notify
					.view()
					.then((data) => event({ type: 'notifications', data }))
					.catch(() => {});
			const unsound = runtime.configured
				? runtime.soundings.subscribe((data) => event({ type: 'soundings', data }))
				: () => {};
			if (runtime.configured)
				void runtime.soundings
					.chat()
					.then((data) => event({ type: 'soundings', data }))
					.catch(() => {});
			const eventsStatus = () => {
				if (runtime.configured && runtime.events)
					void runtime.events
						.view()
						.then((v) => event({ type: 'events-status', data: { paused: v.settings.paused } }))
						.catch(() => {});
			};
			eventsStatus();
			const heartbeat = setInterval(() => {
				send(': keep-alive\n\n');
				eventsStatus();
			}, HEARTBEAT_MS);
			cleanup = () => {
				if (closed) return;
				closed = true;
				counted();
				clearInterval(heartbeat);
				unsubscribe();
				uncrew();
				unring();
				uncomms();
				unnotify();
				unsound();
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
