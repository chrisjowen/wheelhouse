import { page } from '$app/state';
import type { FleetView, Health, MessagesView, ShipAlert } from '$lib/types';
import type { CrewView } from '$lib/crew';
import type { SoundingsChat } from '$lib/soundings';
import type { CommsStreamEvent } from '$lib/comms';
import type { NotificationsView } from '$lib/notifications';
import { watchedStream, type Connection } from './stream';

/**
 * Live fleet, health, messages, crew discussions, Soundings' chat cards and ship's bell alerts as they stream, from
 * the server's SSE stream (/api/events). Pages render the server-loaded data
 * first and switch to the live copy once the stream delivers.
 *
 * One stream per browser, not per tab: browsers allow only six connections to
 * a server, and a stream per tab used them up and hung navigation. The tabs
 * elect a leader with a Web Lock; the leader holds the one EventSource and
 * passes every event to the other tabs over a BroadcastChannel. When the
 * leader's tab closes its lock is released and another tab takes over. A
 * browser without Web Locks or BroadcastChannel gives each tab its own stream.
 *
 * The stream also says which server process is answering (`server`). When the
 * stream comes back from a different one - Wheelhouse restarted its server -
 * every tab runs its `onRestart` handlers, so pages reload their data and the
 * new launch's session token without the captain reloading by hand.
 *
 * Fleet comms (`comms`) go to `onComms` listeners as they come, in every tab, and are
 * not kept: a page asks for what it missed from a cursor. When the stream comes back
 * after a drop, they hear `{ fleet: '*', t: 'stale' }`, so they do.
 */

export type AlertEvent =
	/** fresh: newly raised, so it rings; else it is shown quietly or not at all. */
	| { type: 'alert'; data: ShipAlert; fresh: boolean }
	/** Recent alerts, for a page that has just connected; fresh as above. */
	| { type: 'alerts'; data: { alert: ShipAlert; fresh: boolean }[] }
	/** A session question was answered: its alert's id. */
	| { type: 'settled'; data: string };

type StreamEvent =
	| { type: 'events-status'; data: { paused: boolean } }
	| { type: 'fleet'; data: FleetView }
	| { type: 'health'; data: Health }
	| { type: 'messages'; data: MessagesView }
	| { type: 'crew'; data: CrewView }
	/** Soundings' cards for the Firstmate chat. */
	| { type: 'soundings'; data: SoundingsChat }
	/** Which server process is answering: a new id means Wheelhouse restarted. */
	| { type: 'server'; data: { id: string } }
	/** A line of a fleet's comms log (Fleet → Comms). */
	| { type: 'comms'; data: CommsStreamEvent }
	/** Fleet notifications, for the chat's Fleet thread and the rail (lib/notifications.ts). */
	| { type: 'notifications'; data: NotificationsView }
	| AlertEvent;

type ChannelMessage =
	| { t: 'event'; e: StreamEvent }
	| { t: 'connection'; state: Connection }
	/** A tab that has just opened asks the leader for what it has. */
	| { t: 'hello' };

const CHANNEL = 'wheelhouse-live';
const LOCK = 'wheelhouse-live-leader';
/** A recent alert counts as news, and rings, only when it was raised this lately (a short drop). */
const CATCH_UP_MS = 2 * 60_000;
/** How many recent alerts the leader keeps for tabs that open later (the server sends as many). */
const RECENT_KEPT = 40;

export class Live {
	// Raw: each event replaces the whole view and nothing edits one in place, so
	// there is no need to wrap every task and message in a deep proxy.
	fleet = $state.raw<FleetView | null>(null);
	eventsPaused = $state<boolean | null>(null);
	health = $state<Health | null>(null);
	messages = $state.raw<MessagesView | null>(null);
	crew = $state<CrewView | null>(null);
	soundings = $state.raw<SoundingsChat>({
		on: false,
		cards: [],
		clearedAt: null,
		dismissed: []
	});
	/** Fleet notifications; null until the stream says (none while Fleet's notifications are off). */
	notifications = $state.raw<NotificationsView | null>(null);
	/** Our own connection to the Wheelhouse server (not Firstmate's state). */
	connection = $state<Connection>('connecting');
	/** Ticks every 15 s so relative times stay current. */
	now = $state(Date.now());
	/** Bumps on every fleet event (the server sends one only when the fleet changed), for pages that refetch detail. */
	revision = $state(0);
	/** This tab holds the browser's one stream. */
	leader = $state(false);

	/**
	 * Set by the ship's bell: called once, in the leader, for each alert the
	 * stream delivers; true when this browser has not rung it before.
	 */
	claim: (alert: ShipAlert) => boolean = () => true;

	// Plumbing, not page state: nothing renders from these.
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	private alertListeners = new Set<(e: AlertEvent) => void>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	private restartListeners = new Set<() => void>();
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	private commsListeners = new Set<(e: CommsStreamEvent) => void>();
	/** The server process this page has been talking to. */
	private serverId: string | null = null;
	/** The leader's latest of each event, for tabs that open later. */
	private latest: {
		fleet?: FleetView;
		'events-status'?: { paused: boolean };
		health?: Health;
		messages?: MessagesView;
		crew?: CrewView;
		soundings?: SoundingsChat;
		notifications?: NotificationsView;
		server?: { id: string };
	} = {};
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	private recentAlerts = new Map<string, ShipAlert>();
	private channel: BroadcastChannel | null = null;
	private stop: (() => void) | null = null;

	/** Alerts as they arrive, in every tab. */
	onAlert(fn: (e: AlertEvent) => void): () => void {
		this.alertListeners.add(fn);
		return () => this.alertListeners.delete(fn);
	}

	/** Fleet comms as they arrive, in every tab (Fleet → Comms). */
	onComms(fn: (e: CommsStreamEvent) => void): () => void {
		this.commsListeners.add(fn);
		return () => this.commsListeners.delete(fn);
	}

	/** Called in every tab when the stream comes back from a restarted server. */
	onRestart(fn: () => void): () => void {
		this.restartListeners.add(fn);
		return () => this.restartListeners.delete(fn);
	}

	connect(): () => void {
		if (this.stop) return () => {};
		const clock = setInterval(() => (this.now = Date.now()), 15_000);
		const shared = typeof BroadcastChannel !== 'undefined' && !!globalThis.navigator?.locks;
		const end = shared ? this.share() : this.lead();
		this.stop = () => {
			clearInterval(clock);
			end();
			this.stop = null;
		};
		return this.stop;
	}

	/** Join the browser's shared stream: lead when this tab gets the lock, else follow. */
	private share(): () => void {
		const channel = new BroadcastChannel(CHANNEL);
		this.channel = channel;
		channel.onmessage = (m: MessageEvent<ChannelMessage>) => {
			const msg = m.data;
			if (msg.t === 'hello') {
				if (this.leader) this.replay();
			} else if (msg.t === 'connection') {
				if (!this.leader) this.connection = msg.state;
			} else if (!this.leader) {
				this.apply(msg.e);
			}
		};
		const abort = new AbortController();
		let release = () => {};
		navigator.locks
			.request(LOCK, { signal: abort.signal }, () => {
				const stopStream = this.lead();
				return new Promise<void>((resolve) => {
					release = () => {
						stopStream();
						resolve();
					};
				});
			})
			.catch(() => {
				// aborted: this tab closed before it led
			});
		channel.postMessage({ t: 'hello' } satisfies ChannelMessage);
		return () => {
			abort.abort();
			release();
			channel.close();
			this.channel = null;
		};
	}

	/** Hold the stream: apply each event here and pass it to the other tabs. */
	private lead(): () => void {
		this.leader = true;
		let opened = false;
		const state = (s: Connection) => {
			// Back after a drop: comms heard nothing meanwhile, so each page catches up.
			if (s === 'open' && opened && this.connection !== 'open') {
				const stale: StreamEvent = { type: 'comms', data: { fleet: '*', t: 'stale' } };
				this.apply(stale);
				this.post({ t: 'event', e: stale });
			}
			if (s === 'open') opened = true;
			this.connection = s;
			this.post({ t: 'connection', state: s });
		};
		const listen = (es: EventSource) => {
			const on = (type: StreamEvent['type'], make: (data: unknown) => StreamEvent) =>
				es.addEventListener(type, (e) => {
					const ev = make(JSON.parse((e as MessageEvent).data));
					this.remember(ev);
					this.apply(ev);
					this.post({ t: 'event', e: ev });
					if (ev.type === 'fleet') state('open');
				});
			on('server', (data) => ({ type: 'server', data: data as { id: string } }));
			on('events-status', (data) => ({ type: 'events-status', data: data as { paused: boolean } }));
			on('fleet', (data) => ({ type: 'fleet', data: data as FleetView }));
			on('health', (data) => ({ type: 'health', data: data as Health }));
			on('messages', (data) => ({ type: 'messages', data: data as MessagesView }));
			on('crew', (data) => ({ type: 'crew', data: data as CrewView }));
			on('soundings', (data) => ({ type: 'soundings', data: data as SoundingsChat }));
			on('notifications', (data) => ({ type: 'notifications', data: data as NotificationsView }));
			on('alert', (data) => ({
				type: 'alert',
				data: data as ShipAlert,
				fresh: this.claim(data as ShipAlert)
			}));
			on('settled', (data) => ({ type: 'settled', data: data as string }));
			on('comms', (data) => ({ type: 'comms', data: data as CommsStreamEvent }));
			on('alerts', (data) => ({
				type: 'alerts',
				data: (data as ShipAlert[]).map((alert) => {
					const claimed = this.claim(alert);
					return { alert, fresh: claimed && Date.now() - Date.parse(alert.at) <= CATCH_UP_MS };
				})
			}));
		};
		const close = watchedStream('/api/events', listen, state);
		return () => {
			close();
			this.leader = false;
		};
	}

	private remember(ev: StreamEvent): void {
		if (ev.type === 'alert') this.recentAlerts.set(ev.data.id, ev.data);
		else if (ev.type === 'settled') this.recentAlerts.delete(ev.data);
		else if (ev.type === 'alerts')
			for (const a of ev.data) this.recentAlerts.set(a.alert.id, a.alert);
		else if (ev.type === 'comms') return;
		else this.latest[ev.type] = ev.data as never;
		for (const id of [...this.recentAlerts.keys()].slice(0, -RECENT_KEPT)) {
			this.recentAlerts.delete(id);
		}
	}

	/** A tab has just opened: send it what the leader has (alerts as old news). */
	private replay(): void {
		this.post({ t: 'connection', state: this.connection });
		if (this.latest['events-status'])
			this.post({ t: 'event', e: { type: 'events-status', data: this.latest['events-status'] } });
		if (this.latest.fleet) this.post({ t: 'event', e: { type: 'fleet', data: this.latest.fleet } });
		if (this.latest.health)
			this.post({ t: 'event', e: { type: 'health', data: this.latest.health } });
		if (this.latest.messages)
			this.post({ t: 'event', e: { type: 'messages', data: this.latest.messages } });
		if (this.latest.crew) this.post({ t: 'event', e: { type: 'crew', data: this.latest.crew } });
		if (this.latest.soundings)
			this.post({ t: 'event', e: { type: 'soundings', data: this.latest.soundings } });
		if (this.latest.notifications)
			this.post({ t: 'event', e: { type: 'notifications', data: this.latest.notifications } });
		if (this.latest.server)
			this.post({ t: 'event', e: { type: 'server', data: this.latest.server } });
		const alerts = [...this.recentAlerts.values()].map((alert) => ({ alert, fresh: false }));
		this.post({ t: 'event', e: { type: 'alerts', data: alerts } });
	}

	private apply(ev: StreamEvent): void {
		switch (ev.type) {
			case 'events-status':
				this.eventsPaused = ev.data.paused;
				break;
			case 'fleet':
				this.fleet = ev.data;
				this.revision++;
				this.connection = 'open';
				break;
			case 'health':
				this.health = ev.data;
				break;
			case 'messages':
				this.messages = ev.data;
				break;
			case 'crew':
				this.crew = ev.data;
				break;
			case 'soundings':
				this.soundings = ev.data;
				break;
			case 'notifications':
				this.notifications = ev.data;
				break;
			case 'comms':
				for (const fn of this.commsListeners) fn(ev.data);
				break;
			case 'server': {
				const restarted = this.serverId !== null && this.serverId !== ev.data.id;
				this.serverId = ev.data.id;
				if (restarted) for (const fn of this.restartListeners) fn();
				break;
			}
			default:
				for (const fn of this.alertListeners) fn(ev);
		}
	}

	private post(msg: ChannelMessage): void {
		try {
			this.channel?.postMessage(msg);
		} catch {
			// the channel closed with the tab
		}
	}
}

export const live = new Live();

/** The freshest fleet view: live when connected, else what the server rendered. */
export function currentFleet(): FleetView | null {
	return live.fleet ?? (page.data.fleet as FleetView | undefined) ?? null;
}

export function currentHealth(): Health | null {
	return live.health ?? (page.data.health as Health | undefined) ?? null;
}

export function currentMessages(): MessagesView | null {
	return live.messages ?? (page.data.messages as MessagesView | undefined) ?? null;
}

/** The open crew discussions: live when connected, else what the server rendered. */
export function currentCrew(): CrewView | null {
	return live.crew ?? (page.data.crew as CrewView | undefined) ?? null;
}
