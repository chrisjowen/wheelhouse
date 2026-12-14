// Fleet comms, live on Fleetyard (docs/design.md, "Fleet comms"): a browser's socket to one fleet's comms,
// `/fleets/<slug>/comms/live?after=<cursor>`. Control checks who it is (the session cookie, from this
// origin only); this checks they are in the fleet, on a plan with fleet chat. The socket first catches the
// browser up from its cursor (or sends a snapshot when it can't), then sends each event as it commits, so
// a browser that reconnects from the last cursor it saw misses nothing. It also says when someone's
// presence changes and when this person has read further in another window. The browser only listens:
// what it posts goes by POST.
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import type { Organization, OrgRole } from '../store.js';
import type { BusMessage } from './bus.js';
import type { Comms } from './comms.js';
import type { CommsEvent } from './store.js';

type Fleet = Organization & { role: OrgRole };

/** Where a fleet's live socket is. */
export const LIVE_PATH = /^\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/comms\/live$/;
/** How often the gateway says it is still there, and how often it checks the person may still listen. */
export const PING_MS = 25_000;
export const RECHECK_MS = 60_000;
/** One person's open sockets, at most, across their windows. */
export const MAX_SOCKETS = 12;
/** A catch-up longer than this many pages of events is sent as a snapshot instead. */
const MAX_PAGES = 10;
/** A browser this far behind on what it has been sent is dropped; it reconnects from its cursor. */
const MAX_BUFFERED = 1024 * 1024;

/** Why a socket closed, for the browser: signed out, not (or no longer) in the fleet, or fleet chat is off. */
export const CLOSE = { signedOut: 4401, off: 4403, gone: 4404, behind: 4408 } as const;

/** Who is asking, from Control: their user id, and whether their session is still good. */
export interface LiveCaller {
	userId: string;
	alive(): Promise<boolean>;
}

interface Client {
	ws: WebSocket;
	userId: string;
	/** The newest cursor sent; nothing at or before it is sent again. */
	cursor: number;
	/** Events heard while catching up, sent once it is done. */
	held: CommsEvent[] | null;
}

const refuse = (socket: Duplex, status: number, text: string): void => void socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);

export class CommsLive {
	private wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: 1024 });
	private open = new Map<string, number>();
	/** Set-Cookie for an upgrade whose session token rotated as it was checked. */
	private cookies = new WeakMap<IncomingMessage, string>();
	private clients = new Set<Client>();

	constructor(
		private comms: Comms,
		/** A fleet by its address, with this person's role in it; undefined when they aren't in it. */
		private fleetOf: (slug: string, userId: string) => Promise<Fleet | undefined>
	) {
		this.wss.on('headers', (headers, req) => {
			const cookie = this.cookies.get(req);
			if (cookie) headers.push(`Set-Cookie: ${cookie}`);
		});
	}

	/** Opens the socket for someone Control has checked, or answers why not. `cookie` is a rotated session's. */
	async upgrade(req: IncomingMessage, socket: Duplex, head: Buffer, slug: string, caller: LiveCaller, cookie?: string): Promise<void> {
		const fleet = await this.fleetOf(slug, caller.userId);
		if (!fleet) return refuse(socket, 404, 'Not Found');
		if (await this.comms.off(fleet, caller.userId)) return refuse(socket, 403, 'Forbidden');
		if ((this.open.get(caller.userId) ?? 0) >= MAX_SOCKETS) return refuse(socket, 429, 'Too Many Requests');
		const raw = new URL(req.url ?? '/', 'http://x').searchParams.get('after');
		const after = raw === null || raw === '' ? undefined : Number(raw);
		if (cookie) this.cookies.set(req, cookie);
		this.wss.handleUpgrade(req, socket, head, (ws) => void this.accept(ws, fleet, slug, caller, after));
	}

	private async accept(ws: WebSocket, fleet: Fleet, slug: string, caller: LiveCaller, after: number | undefined): Promise<void> {
		const { comms } = this;
		const userId = caller.userId;
		const client: Client = { ws, userId, cursor: 0, held: [] };
		this.clients.add(client);
		this.open.set(userId, (this.open.get(userId) ?? 0) + 1);
		let lastPong = Date.now();
		// Listen before catching up, so nothing committed in between is missed; the cursor drops repeats.
		const stop = comms.bus.subscribe(fleet.id, (m) => this.hear(client, fleet, m));
		const ping = setInterval(() => {
			if (Date.now() - lastPong > PING_MS * 3) return ws.terminate();
			ws.ping();
			this.send(client, { t: 'ping' });
		}, PING_MS);
		ping.unref();
		const recheck = setInterval(async () => {
			try {
				if (!(await caller.alive())) return ws.close(CLOSE.signedOut, 'signed out');
				const now = await this.fleetOf(slug, userId);
				if (!now) return ws.close(CLOSE.gone, 'not in this fleet');
				if (await comms.off(now, userId)) return ws.close(CLOSE.off, 'fleet chat is off');
			} catch {
				// check again next time
			}
		}, RECHECK_MS);
		recheck.unref();
		ws.on('pong', () => (lastPong = Date.now()));
		ws.on('message', () => {
			// The browser only listens.
		});
		ws.on('error', () => ws.terminate());
		ws.once('close', () => {
			clearInterval(ping);
			clearInterval(recheck);
			stop();
			this.clients.delete(client);
			const n = (this.open.get(userId) ?? 1) - 1;
			if (n > 0) this.open.set(userId, n);
			else this.open.delete(userId);
			comms.presence.closed(fleet.id, userId);
		});
		comms.presence.opened(fleet.id, userId);

		try {
			// Every event committed from here on reaches this socket, on whichever replica it was appended.
			await comms.bus.ready(fleet.id);
			let from = after;
			let caught = false;
			for (let page = 0; page < MAX_PAGES && from !== undefined; page++) {
				const r = await comms.since(fleet, userId, from);
				if (r.snapshotRequired) break;
				if (r.events.length) this.send(client, { t: 'events', events: r.events, cursor: r.cursor });
				client.cursor = r.cursor;
				from = r.cursor;
				if (!r.more) {
					caught = true;
					break;
				}
			}
			if (!caught) {
				const snapshot = await comms.snapshot(fleet, userId);
				client.cursor = snapshot.cursor;
				this.send(client, { t: 'snapshot', ...snapshot });
			}
			const held = client.held ?? [];
			client.held = null;
			for (const e of held) this.event(client, e);
			this.send(client, { t: 'live', cursor: client.cursor, people: await comms.people(fleet) });
		} catch (err) {
			console.error('comms: live catch-up:', (err as Error).message);
			ws.close(1011, 'catch-up failed');
		}
	}

	private hear(client: Client, fleet: Fleet, m: BusMessage): void {
		if (m.t === 'event') {
			if (client.held) client.held.push(m.event);
			else this.event(client, m.event);
		} else if (m.t === 'read') {
			if (m.user === client.userId) this.send(client, { t: 'read', topic: m.topic, cursor: m.cursor });
		} else if (m.t === 'presence' && !client.held) {
			void this.comms.people(fleet).then(
				(people) => this.send(client, { t: 'presence', people }),
				(err) => console.error('comms: presence:', (err as Error).message)
			);
		}
	}

	private event(client: Client, e: CommsEvent): void {
		if (e.cursor <= client.cursor) return;
		client.cursor = e.cursor;
		this.send(client, { t: 'event', event: this.comms.eventView(e, client.userId) });
	}

	private send(client: Client, msg: Record<string, unknown>): void {
		const { ws } = client;
		if (ws.readyState !== ws.OPEN) return;
		if (ws.bufferedAmount > MAX_BUFFERED) return ws.close(CLOSE.behind, 'too far behind');
		ws.send(JSON.stringify(msg));
	}

	/** How many sockets are open now. */
	get size(): number {
		return this.clients.size;
	}

	close(): void {
		for (const c of this.clients) c.ws.terminate();
		this.wss.close();
	}
}
