// The connector endpoint (protocol.md §4–§7): one authenticated WebSocket per paired device, with
// the gateway opening multiplexed streams over it.
import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { verifyE2EKeyBinding, type E2EKeyBinding } from '../e2e.js';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import {
	HEARTBEAT_MS,
	HOME_NAME,
	LIMITS,
	MAX_PINS,
	MIN_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	TLS_WINDOW,
	b64u,
	connectMessage,
	connectProtocolMessage,
	decodeFrame,
	encodeFrame,
	verify,
	type Activity,
	type Limits,
	type ResetCode
} from '../protocol.js';
import type { Device, Store } from '../store.js';
import { verifyTargetEncryptionKey } from '../hosted/lifecycle.js';

export const AUTH_TIMEOUT_MS = 10_000;
/** Relay sessions outlast a machine's sleep or a lost network this long (protocol.md §7). */
export const OFFLINE_GRACE_MS = 30 * 60_000;
const CONNECTS_PER_WINDOW = 30;
const CONNECT_WINDOW_MS = 10 * 60_000;
/** How long the gateway waits for a connector's answer about a session or its pins (protocol.md §8). */
export const CHALLENGE_WAIT_MS = 10_000;
export const VERIFY_WAIT_MS = 15_000;

/** The control messages a connector answers a gateway request with (protocol.md §6.6). */
const REPLIES: Record<string, string> = {
	'session.challenge': 'sessionId',
	'session.verified': 'sessionId',
	'pins.challenge': 'ref',
	'pins.updated': 'ref',
	'github.stored': 'ref',
	'github.forgotten': 'ref',
	'knowledge.stored': 'ref',
	'mates.updated': 'ref',
	'home.result': 'requestId',
	'home.drain.result': 'requestId'
};

/**
 * Features a connector may say it has in `auth` (protocol.md §4): `github`, take its owner's GitHub
 * credentials (§6.7); `ssh`, carry SSH to its own SSH server for the computers its owner approved (§6.8);
 * `pins-add`, take at once a pins change that only adds passkeys, signed over its list (§6.6); `home-lifecycle`,
 * execute typed, client-signed whole-home commands after checking its local signed mate list; `launch-envelope`,
 * accept a target-key-bound launch envelope; `e2e`, bind an online X25519 relay key to the device signing key (v3);
 * `session-bind`, take only sessions whose passkey signature binds the client's session key (v3, §11.2);
 * `fleet`, be told when what its fleet lets it use changes (§6.11); `sealed-origin`, be the TLS
 * endpoint for its own web origin, reached through `tls` byte streams and starting with its
 * certificate (v3, §12); `knowledge`, take the credentials for its person's teams' MCP
 * endpoints here (§6.13); `comms`, hear its fleets' comms on this socket (§6.15); and `notify`, hear its
 * person's notifications in those fleets on it too (docs/notifications.md, "Delivery").
 */
const FEATURES = ['github', 'ssh', 'pins-add', 'home-lifecycle', 'launch-envelope', 'e2e', 'session-bind', 'fleet', 'sealed-origin', 'knowledge', 'comms', 'notify'] as const;
export type Feature = (typeof FEATURES)[number];

export interface StreamHandler {
	/** The relay session the stream belongs to, so ending the session can reset it. */
	sessionId: string;
	onControl(msg: Record<string, unknown>): void;
	onData(kind: number, payload: Buffer): void;
	/** The stream can't continue: the socket dropped, or the session or device ended. */
	onGone(reason: 'link_closed' | 'session_ended'): void;
}

export class DeviceLink {
	readonly streams = new Map<number, StreamHandler>();
	private nextId = 1;
	readonly limits: Limits = {
		maxStreams: LIMITS.maxStreams,
		window: LIMITS.window,
		maxFrame: LIMITS.maxFrame,
		maxBody: LIMITS.maxBody,
		maxWsMessage: LIMITS.maxWsMessage
	};
	lastFrameAt = Date.now();
	lastPongAt = Date.now();
	readonly connectedAt = Date.now();
	closed = false;
	/** Requests waiting for the connector's answer, by reply type and session id or ref. */
	private waiting = new Map<string, (msg: Record<string, unknown> | undefined) => void>();

	constructor(
		readonly ws: WebSocket,
		readonly device: Device,
		readonly ip: string,
		/** The protocol version agreed in `ready`. */
		readonly protocol: number = PROTOCOL_VERSION,
		/** The credential ids of the passkeys the machine has pinned (protocol.md §4). */
		public pins: string[] = [],
		/** Connector capabilities: `github` (§6.7), `ssh` (§6.8), `pins-add` (§6.6), whole-home lifecycle, launch envelopes and `e2e` (§11). */
		readonly features: readonly Feature[] = [],
		readonly targetEncryptionKey?: string,
		readonly targetEncryptionKeySig?: string,
		readonly encryptionKey?: E2EKeyBinding,
		/**
		 * The connector carries relay streams on this socket (protocol.md §4, `serve`). One that doesn't
		 * is a ship in a fleet with remotes stopped: it hears `fleet.changed` and nothing else, and the
		 * gateway treats it as offline for everything it would otherwise ask of it.
		 */
		readonly serves: boolean = true
	) {}

	/** The fleet document version this connector was last told of (§6.11). */
	fleetVersion?: string;
	/**
	 * The machine's own origin (protocol.md §12.1), when the gateway took `sealed-origin` from it: its
	 * label and the machine domain it sits under (§12.7). Only then may `tls` streams be opened to it (§12.3).
	 */
	origin?: { label: string; domain: string };

	/** A signed pins change the machine holds until the user approves it there (protocol.md §6.6). */
	pendingPins?: { ref: string; at: number };
	/** What the user last decided on the machine about a pins change. */
	pinsDecision?: { approved: boolean; reason: string; at: number };
	/** The machine's last activity report (protocol.md §4.3), and when it came. */
	activity?: Activity & { at: number };

	/** The machine checks each session's passkey signature itself (protocol.md §6.6). */
	get verifiesSessions(): boolean {
		return this.protocol >= 2 && this.pins.length > 0;
	}

	/**
	 * Sends a request and resolves with the connector's answer of type `reply` for the same session
	 * id or ref, or undefined after `ms` or once the socket is gone.
	 */
	request(msg: Record<string, unknown>, reply: string, ms: number): Promise<Record<string, unknown> | undefined> {
		const key = `${reply}:${String(msg[REPLIES[reply]!])}`;
		this.waiting.get(key)?.(undefined);
		return new Promise((resolve) => {
			const timer = setTimeout(() => done(undefined), ms);
			const done = (v: Record<string, unknown> | undefined) => {
				clearTimeout(timer);
				if (this.waiting.get(key) === done) this.waiting.delete(key);
				resolve(v);
			};
			this.waiting.set(key, done);
			if (this.closed) return done(undefined);
			this.send(msg);
		});
	}

	/** A connector's answer to a request; false when it isn't one. */
	answer(msg: Record<string, unknown>): boolean {
		const field = REPLIES[msg.t as string];
		if (!field) return false;
		this.waiting.get(`${msg.t}:${String(msg[field])}`)?.(msg);
		return true;
	}

	send(msg: Record<string, unknown>): void {
		if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
		this.ws.send(JSON.stringify(msg));
	}

	sendData(kind: number, id: number, payload: Uint8Array): void {
		if (this.closed || this.ws.readyState !== WebSocket.OPEN) return;
		this.ws.send(encodeFrame(kind, id, payload));
	}

	/** Opens a stream, or returns undefined when the socket is at its stream limit. */
	open(handler: StreamHandler): number | undefined {
		if (this.closed || this.streams.size >= this.limits.maxStreams) return undefined;
		const id = this.nextId++;
		this.streams.set(id, handler);
		return id;
	}

	finish(id: number): void {
		this.streams.delete(id);
	}

	reset(id: number, code: ResetCode, message?: string): void {
		if (!this.streams.has(id)) return;
		this.streams.delete(id);
		this.send({ t: 'reset', id, code, ...(message ? { message } : {}) });
	}

	/** Resets every stream of one relay session, and tells a version-2 connector it ended. */
	endSession(sessionId: string): void {
		for (const [id, h] of [...this.streams]) {
			if (h.sessionId !== sessionId) continue;
			this.reset(id, 'session_ended');
			h.onGone('session_ended');
		}
		if (this.protocol >= 2) this.send({ t: 'session.end', sessionId });
	}

	close(code: number, reason = ''): void {
		if (this.closed) return;
		try {
			this.ws.close(code, reason);
		} catch {
			this.ws.terminate();
		}
		// Don't wait for the close handshake to fail the streams.
		this.drop();
	}

	/** Fails every stream and pending request once the socket is gone. */
	drop(): void {
		if (this.closed) return;
		this.closed = true;
		const streams = [...this.streams.values()];
		this.streams.clear();
		for (const h of streams) h.onGone('link_closed');
		for (const done of [...this.waiting.values()]) done(undefined);
	}
}

/** The fleet service (src/fleet.ts), when the composition has one: only then does the hub take `fleet`. */
export interface FleetHooks {
	/** A connector that asked for `fleet` is ready. */
	linked(link: DeviceLink): void;
}

/** A ship's knowledge access (src/knowledge.ts), when the composition has Docket: only then does the hub take `knowledge`. */
export interface KnowledgeHooks {
	/** A connector that asked for `knowledge` is ready. */
	linked(link: DeviceLink): void;
	/** It asked for fresh credentials (`knowledge.refresh`). */
	refresh(link: DeviceLink): void;
}

/** Fleet comms on the socket (src/comms/wire.ts), when the composition has them: only then does the hub take `comms`. */
export interface CommsHooks {
	/** A connector that asked for `comms` is ready. */
	linked(link: DeviceLink): void;
	/** It sent a comms message (`comms.since`, or `notify.since` with `notify`). */
	message(link: DeviceLink, msg: Record<string, unknown>): void;
	/** Whether the composition has notifications: only then does the hub take `notify`. */
	readonly notifies?: boolean;
}

/** Machine-terminated origins (protocol.md §12), when the composition has a certificate authority for them. */
export interface OriginHooks {
	/** The machine domain, `m.<GATEWAY host>`. */
	domain: string;
	/** The device's machine label, drawn once and kept (§12.1). */
	label(deviceId: string): Promise<string>;
	/** A connector with `sealed-origin` asked for its certificate (§12.2); answers with `cert.issued`. */
	certRequest(link: DeviceLink, msg: Record<string, unknown>): Promise<void>;
}

export interface HubEvents {
	/** A device came online or went offline. */
	onStatus?(deviceId: string, online: boolean): void;
	/** A device has been offline longer than the grace period. */
	onOfflineTooLong?(deviceId: string): void;
	/** The machine no longer serves one of its relay sessions (protocol.md §6.6, `session.expired`). */
	onSessionExpired?(deviceId: string, sessionId: string): void;
}

export class Hub {
	readonly links = new Map<string, DeviceLink>();
	private wss = new WebSocketServer({
		noServer: true,
		perMessageDeflate: false,
		// A WebSocket message frame carries at most 4 MiB of payload plus the 5-byte header.
		maxPayload: LIMITS.maxWsMessage + 5
	});
	private connects = new Map<string, number[]>();
	private offlineTimers = new Map<string, NodeJS.Timeout>();
	private heartbeat: NodeJS.Timeout;
	/** The highest version this gateway speaks; tests lower it to act as an older gateway. */
	protocol = PROTOCOL_VERSION;
	/** Set by a composition that answers `/v1/fleet` (src/fleet.ts). */
	fleet?: FleetHooks;
	/** Set by a composition that gives ships knowledge access (src/knowledge.ts). */
	knowledge?: KnowledgeHooks;
	/** Set by a composition with fleet comms (src/comms/wire.ts). */
	comms?: CommsHooks;
	/**
	 * Set by a composition that routes browsers' TLS to machines (protocol.md §12): the hub takes
	 * `sealed-origin` once this or `origins` is set. `domain` is the machine domain, `m.<GATEWAY host>`;
	 * `tlsWindow` is the `tls` stream window `ready.limits` announces (TLS_WINDOW unless set).
	 */
	sealedOrigin?: { domain: string; tlsWindow?: number };
	/** Set by a composition that issues machine origin certificates (src/relay/origin-certs.ts). */
	origins?: OriginHooks;

	constructor(
		private store: Store,
		private events: HubEvents = {},
		private heartbeatMs = HEARTBEAT_MS,
		private serverName = 'wheelhouse-cloud/0.1.0'
	) {
		this.heartbeat = setInterval(() => this.beat(), this.heartbeatMs);
		this.heartbeat.unref();
	}

	/** The device is connected and serving relay streams. */
	isOnline(deviceId: string): boolean {
		return !!this.link(deviceId);
	}

	/** The device's socket, while it serves relay streams; a ship that doesn't counts as offline. */
	link(deviceId: string): DeviceLink | undefined {
		const link = this.links.get(deviceId);
		return link?.serves ? link : undefined;
	}

	/**
	 * The serving socket of the machine whose label is `label` (protocol.md §12.1), while the hub has
	 * taken `sealed-origin` from it: the only machine a browser's TLS for that name may reach (§12.3).
	 */
	originLink(label: string): DeviceLink | undefined {
		for (const link of this.links.values()) if (link.serves && link.origin?.label === label) return link;
		return undefined;
	}

	/** The device's socket, whether or not it serves relay streams. */
	connected(deviceId: string): DeviceLink | undefined {
		return this.links.get(deviceId);
	}

	handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, ip: string): void {
		const mtlsIdentity = req as IncomingMessage & { mtlsDeviceId?: string; mtlsRole?: string };
		this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, ip, mtlsIdentity.mtlsDeviceId, mtlsIdentity.mtlsRole));
	}

	private accept(ws: WebSocket, ip: string, mtlsDeviceId?: string, mtlsRole?: string): void {
		const nonce = b64u(crypto.randomBytes(32));
		ws.send(
			JSON.stringify({ t: 'hello', protocol: this.protocol, nonce, server: this.serverName })
		);
		let link: DeviceLink | undefined;
		let authing = false;
		const authTimer = setTimeout(() => {
			if (!link) ws.close(4408, 'auth timeout');
		}, AUTH_TIMEOUT_MS);

		ws.on('message', async (data: RawData, isBinary: boolean) => {
			const buf = toBuffer(data);
			if (link) {
				link.lastFrameAt = Date.now();
				if (isBinary) this.onBinary(link, buf);
				else this.onText(link, buf);
				return;
			}
			// Before ready only one `auth` message is allowed.
			if (isBinary || authing) return ws.close(4400, 'expected auth');
			authing = true;
			const msg = parseControl(buf);
			if (!msg || msg.t !== 'auth') return ws.close(4400, 'expected auth');
			const result = await this.authenticate(msg, nonce, mtlsDeviceId, mtlsRole);
			clearTimeout(authTimer);
			if (ws.readyState !== WebSocket.OPEN) return;
			if ('close' in result) return ws.close(result.close, result.reason);
			const protocol = Math.min(msg.protocol as number, this.protocol);
			const features = featureList(msg.features).filter((feature) =>
				(feature !== 'launch-envelope' || !!result.targetEncryptionKey) && (feature !== 'e2e' || protocol >= 3) && (feature !== 'session-bind' || protocol >= 3) && (feature !== 'fleet' || !!this.fleet) && (feature !== 'knowledge' || !!this.knowledge) && (feature !== 'comms' || !!this.comms) && (feature !== 'notify' || (!!this.comms?.notifies && featureList(msg.features).includes('comms'))) && (feature !== 'sealed-origin' || (protocol >= 3 && (!!this.origins || !!this.sealedOrigin)))
			);
			let origin: DeviceLink['origin'];
			if (features.includes('sealed-origin')) {
				// The no-downgrade record (§12.7) and the machine's stable label (§12.1), before `ready` hands it over.
				try {
					origin = { label: await this.store.sealOrigin(result.device.id), domain: (this.origins ?? this.sealedOrigin)!.domain };
				} catch {
					return ws.close(1011, 'internal error');
				}
				if (ws.readyState !== WebSocket.OPEN) return;
			}
			link = this.online(ws, result.device, ip, String((msg.agent as { version?: unknown })?.version ?? ''), protocol, protocol >= 2 ? pinList(msg.pins) : [], features, result.targetEncryptionKey, result.targetEncryptionKeySig, protocol >= 3 ? result.e2eKey : undefined, msg.serve !== false, origin);
		});

		ws.on('close', () => {
			clearTimeout(authTimer);
			if (link) this.offline(link);
		});
		ws.on('error', () => ws.terminate());
	}

	private async authenticate(
		msg: Record<string, unknown>,
		nonce: string,
		mtlsDeviceId?: string,
		mtlsRole?: string
	): Promise<{ device: Device; targetEncryptionKey?: string; targetEncryptionKeySig?: string; e2eKey?: E2EKeyBinding } | { close: number; reason: string }> {
		if (typeof msg.protocol !== 'number' || !Number.isInteger(msg.protocol) || msg.protocol < MIN_PROTOCOL_VERSION) {
			return { close: 4426, reason: 'unsupported protocol' };
		}
		if (typeof msg.deviceId !== 'string' || typeof msg.sig !== 'string' || (mtlsDeviceId !== undefined && (mtlsRole !== 'machine-connector' || msg.deviceId !== mtlsDeviceId))) {
			return { close: 4401, reason: 'unknown device' };
		}
		const device = /^[0-9a-f-]{36}$/.test(msg.deviceId) ? await this.store.getDevice(msg.deviceId) : undefined;
		if (!device || !verify(device.public_key, connectMessage(nonce, device.id), msg.sig)) {
			return { close: 4401, reason: 'unknown device' };
		}
		if (device.revoked_at) return { close: 4403, reason: 'device revoked' };
		const announced = msg.protocol as number;
		const protocolSigValid = typeof msg.protocolSig === 'string' && verify(device.public_key, connectProtocolMessage(nonce, device.id, announced), msg.protocolSig);
		if (msg.protocolSig !== undefined && !protocolSigValid) return { close: 4400, reason: 'invalid protocol signature' };
		if (announced >= 3 && !protocolSigValid) return { close: 4400, reason: 'protocol v3 requires a signed protocol' };
		if (device.signed_v3_at && (announced < 3 || !protocolSigValid)) return { close: 4400, reason: 'this device requires a signed protocol-v3 connect' };
		if (protocolSigValid) await this.store.markDeviceSignedV3(device.id);
		if (Math.min(announced, this.protocol) >= 3 && !verifyE2EKeyBinding(msg.e2eKey, device.id, device.public_key)) {
			return { close: 4400, reason: 'invalid E2E key binding' };
		}
		const now = Date.now();
		const recent = (this.connects.get(device.id) ?? []).filter((t) => now - t < CONNECT_WINDOW_MS);
		recent.push(now);
		this.connects.set(device.id, recent);
		if (recent.length > CONNECTS_PER_WINDOW) return { close: 4429, reason: 'too many connects' };
		const targetEncryptionKey = typeof msg.targetEncryptionKey === 'string' && msg.targetEncryptionKey.length <= 256 ? msg.targetEncryptionKey : undefined;
		const targetEncryptionKeySig = typeof msg.targetEncryptionKeySig === 'string' && msg.targetEncryptionKeySig.length <= 128 ? msg.targetEncryptionKeySig : undefined;
		const hosted = await this.store.getHostedByDevice(device.id);
		const hasTargetEncryptionKey = !!hosted && msg.targetId === hosted.id && !!targetEncryptionKey && !!targetEncryptionKeySig &&
			verifyTargetEncryptionKey(hosted.id, targetEncryptionKey, targetEncryptionKeySig, device.public_key);
		return {
			device,
			...(hasTargetEncryptionKey ? { targetEncryptionKey, targetEncryptionKeySig } : {}),
			...(Math.min(announced, this.protocol) >= 3 ? { e2eKey: msg.e2eKey as E2EKeyBinding } : {})
		};
	}

	private online(ws: WebSocket, device: Device, ip: string, agentVersion: string, protocol: number, pins: string[], features: Feature[], targetEncryptionKey?: string, targetEncryptionKeySig?: string, encryptionKey?: E2EKeyBinding, serves = true, origin?: DeviceLink['origin']): DeviceLink {
		const previous = this.links.get(device.id);
		const link = new DeviceLink(ws, device, ip, protocol, pins, features, targetEncryptionKey, targetEncryptionKeySig, encryptionKey, serves);
		link.origin = origin;
		if (origin) link.limits.tlsWindow = this.sealedOrigin?.tlsWindow ?? TLS_WINDOW;
		this.links.set(device.id, link);
		void this.store.setHostedPins(device.id, pins).catch(() => {});
		if (previous) previous.close(4409, 'replaced by a newer connection');
		if (serves) {
			const timer = this.offlineTimers.get(device.id);
			if (timer) clearTimeout(timer);
			this.offlineTimers.delete(device.id);
		} else this.startGrace(device.id); // its relay sessions wait as they would for a machine offline
		link.send({
			t: 'ready',
			protocol,
			deviceId: device.id,
			heartbeatMs: this.heartbeatMs,
			limits: link.limits,
			features: features.filter((f) => f === 'fleet' || f === 'knowledge' || f === 'comms' || f === 'notify' || ((f === 'e2e' || f === 'sealed-origin') && protocol >= 3)),
			...(origin ? { origin } : {}),
			...(serves ? {} : { serve: false })
		});
		void this.store.deviceConnected(device.id, agentVersion).catch(() => {});
		void this.store
			.audit('device.connected', { userId: device.user_id, deviceId: device.id, ip, ...(serves ? {} : { detail: { serve: false } }) })
			.catch(() => {});
		if (serves) this.events.onStatus?.(device.id, true);
		else if (previous?.serves) this.events.onStatus?.(device.id, false);
		if (features.includes('fleet')) this.fleet?.linked(link);
		if (features.includes('knowledge')) this.knowledge?.linked(link);
		if (features.includes('comms')) this.comms?.linked(link);
		return link;
	}

	private offline(link: DeviceLink): void {
		link.drop();
		const id = link.device.id;
		if (this.links.get(id) !== link) return; // replaced, not offline
		this.links.delete(id);
		void this.store.deviceSeen(id).catch(() => {});
		void this.store
			.audit('device.disconnected', {
				userId: link.device.user_id,
				deviceId: id,
				ip: link.ip,
				detail: { seconds: Math.round((Date.now() - link.connectedAt) / 1000) }
			})
			.catch(() => {});
		if (link.serves) this.events.onStatus?.(id, false);
		this.startGrace(id);
	}

	/** Ends the device's relay sessions if it doesn't serve them again within the grace period; once at a time. */
	private startGrace(id: string): void {
		if (this.offlineTimers.has(id)) return;
		const timer = setTimeout(() => {
			this.offlineTimers.delete(id);
			if (!this.link(id)) this.events.onOfflineTooLong?.(id);
		}, OFFLINE_GRACE_MS);
		timer.unref();
		this.offlineTimers.set(id, timer);
	}

	/** Closes a revoked device's socket. */
	revoke(deviceId: string): void {
		const link = this.links.get(deviceId);
		if (!link) return;
		link.close(4403, 'device revoked');
		this.offline(link);
	}

	private onText(link: DeviceLink, buf: Buffer): void {
		if (buf.length > LIMITS.maxControl) return link.close(4400, 'control message too large');
		const msg = parseControl(buf);
		if (!msg) return link.close(4400, 'bad control message');
		switch (msg.t) {
			case 'ping':
				link.send({ t: 'pong', ts: msg.ts });
				return;
			case 'pong':
				link.lastPongAt = Date.now();
				return;
			case 'auth':
				return link.close(4400, 'already authenticated');
			case 'activity':
				link.activity = activityReport(msg);
				return;
			case 'cert.request':
				if (link.origin && this.origins) void this.origins.certRequest(link, msg).catch(() => {});
				return;
			case 'knowledge.refresh':
				if (link.features.includes('knowledge')) this.knowledge?.refresh(link);
				return;
			case 'comms.since':
				if (link.features.includes('comms')) this.comms?.message(link, msg);
				return;
			case 'notify.since':
				if (link.features.includes('notify')) this.comms?.message(link, msg);
				return;
		}
		if (link.protocol >= 2 && link.answer(msg)) return;
		if (link.protocol >= 2 && msg.t === 'pins.decided') return this.pinsDecided(link, msg);
		if (link.protocol >= 2 && msg.t === 'session.expired') {
			if (typeof msg.sessionId === 'string' && /^[0-9a-f-]{36}$/.test(msg.sessionId)) this.events.onSessionExpired?.(link.device.id, msg.sessionId);
			return;
		}
		if (typeof msg.id !== 'number') return; // unknown message types are ignored
		const handler = link.streams.get(msg.id);
		if (!handler) return; // late or unknown stream
		if (msg.t === 'reset') link.finish(msg.id);
		handler.onControl(msg);
	}

	/** The user approved or rejected a pins change on the machine (protocol.md §6.6). */
	private pinsDecided(link: DeviceLink, msg: Record<string, unknown>): void {
		const approved = msg.approved === true;
		const reason = approved ? 'approved' : typeof msg.reason === 'string' ? msg.reason.slice(0, 40) : 'rejected';
		if (Array.isArray(msg.pins)) {
			link.pins = pinList(msg.pins);
			void this.store.setHostedPins(link.device.id, link.pins).catch(() => {});
		}
		if (!link.pendingPins || link.pendingPins.ref === msg.ref) link.pendingPins = undefined;
		link.pinsDecision = { approved, reason, at: Date.now() };
		void this.store
			.audit(approved ? 'device.pins_updated' : 'device.pins_rejected', {
				userId: link.device.user_id,
				deviceId: link.device.id,
				ip: link.ip,
				detail: { passkeys: link.pins.length, ...(approved ? {} : { reason }) }
			})
			.catch(() => {});
	}

	private onBinary(link: DeviceLink, buf: Buffer): void {
		const frame = decodeFrame(buf);
		if (!frame) return link.close(4400, 'short frame');
		const handler = link.streams.get(frame.id);
		if (!handler) return;
		if (frame.kind < 1 || frame.kind > (link.protocol >= 3 ? 4 : 3)) {
			link.reset(frame.id, 'protocol', 'unknown frame kind');
			handler.onGone('link_closed');
			return;
		}
		handler.onData(frame.kind, frame.payload);
	}

	private beat(): void {
		const now = Date.now();
		for (const link of this.links.values()) {
			if (now - link.lastPongAt > 2.5 * this.heartbeatMs) {
				link.close(4408, 'heartbeat timeout');
				continue;
			}
			link.send({ t: 'ping', ts: now });
		}
	}

	close(): void {
		clearInterval(this.heartbeat);
		for (const t of this.offlineTimers.values()) clearTimeout(t);
		for (const link of this.links.values()) link.close(1001, 'gateway shutting down');
		this.wss.close();
	}
}

export function toBuffer(data: RawData): Buffer {
	if (Buffer.isBuffer(data)) return data;
	if (Array.isArray(data)) return Buffer.concat(data);
	return Buffer.from(data as ArrayBuffer);
}

/** The features a connector reports that this gateway knows; anything else is ignored. */
function featureList(v: unknown): Feature[] {
	return Array.isArray(v) ? FEATURES.filter((f) => v.includes(f)) : [];
}

/** The credential ids a connector reports as pinned; anything malformed counts as none. */
export function pinList(v: unknown): string[] {
	if (!Array.isArray(v) || v.length > MAX_PINS || !v.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 1024)) return [];
	return v as string[];
}

export function parseControl(buf: Buffer): Record<string, unknown> | undefined {
	try {
		const v = JSON.parse(buf.toString('utf8'));
		if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.t === 'string') return v;
	} catch {
		// fall through
	}
	return undefined;
}

/** A connector's activity report (protocol.md §4.3), with anything out of range clamped. */
function activityReport(msg: Record<string, unknown>): Activity & { at: number } {
	const cpu = Number(msg.cpu);
	const tasks = Number(msg.tasks);
	const homes = Array.isArray(msg.homes)
		? msg.homes
				.slice(0, 100)
				.filter((home): home is Record<string, unknown> => !!home && typeof home === 'object' && !Array.isArray(home))
				.filter((home) => typeof home.name === 'string' && HOME_NAME.test(home.name))
				.map((home) => ({ name: home.name as string, tasks: Number.isInteger(home.tasks) && Number(home.tasks) > 0 ? Math.min(Number(home.tasks), 1000) : 0 }))
				.filter((home, index, all) => all.findIndex((other) => other.name === home.name) === index)
		: undefined;
	const homeTasks = homes?.reduce((sum, home) => Math.min(1000, sum + home.tasks), 0) ?? 0;
	return {
		cpu: Number.isFinite(cpu) ? Math.min(1, Math.max(0, cpu)) : 0,
		tasks: Math.max(homeTasks, Number.isInteger(tasks) && tasks > 0 ? Math.min(tasks, 1000) : 0),
		...(homes ? { homes } : {}),
		at: Date.now()
	};
}
