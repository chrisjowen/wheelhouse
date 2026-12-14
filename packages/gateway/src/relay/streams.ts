// Relaying one browser HTTP request or WebSocket over a device link (protocol.md §6).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { isE2EEnvelope, type E2EEnvelope } from '../e2e.js';
import {
	CREDIT_BATCH,
	FRAME_E2E,
	FRAME_HTTP,
	FRAME_WS_BINARY,
	FRAME_WS_TEXT,
	HOP_BY_HOP,
	LIMITS,
	isValidHeaderList,
	truncateReason,
	wireCloseCode,
	type HeaderList,
	type RelayContext,
	type ResetCode,
	type Target
} from '../protocol.js';
import { toBuffer, type DeviceLink } from './hub.js';

export const RES_TIMEOUT_MS = 60_000;
export const HTTP_IDLE_MS = 5 * 60_000;
export const WS_ACCEPT_TIMEOUT_MS = 15_000;

export interface Meter {
	bytesIn(n: number): void;
	bytesOut(n: number): void;
}

const RESET_STATUS: Partial<Record<ResetCode, number>> = {
	refused: 403,
	unreachable: 502,
	timeout: 504,
	too_large: 413,
	limit: 503,
	protocol: 502,
	internal: 502
};

/** Drops hop-by-hop headers, including any the Connection header names. */
function withoutHopByHop(headers: HeaderList): HeaderList {
	const named = new Set<string>();
	for (const [k, v] of headers) {
		if (k === 'connection') for (const t of v.split(',')) named.add(t.trim().toLowerCase());
	}
	return headers.filter(([k]) => !HOP_BY_HOP.has(k) && !named.has(k));
}

/** The browser's headers as the connector should see them (protocol.md §6.3). */
export function forwardableHeaders(headers: HeaderList, opts: { websocket?: boolean } = {}): HeaderList {
	const out: HeaderList = [];
	for (const [k, v] of withoutHopByHop(headers)) {
		if (k === 'host' || k === 'forwarded' || k === 'x-real-ip') continue;
		if (k.startsWith('x-forwarded-') || k.startsWith('x-wheelhouse-remote')) continue;
		if (opts.websocket && k.startsWith('sec-websocket-')) continue;
		if (k === 'cookie') {
			const kept = v
				.split(';')
				.map((c) => c.trim())
				.filter((c) => c && !c.startsWith('__Host-whc_'));
			if (kept.length) out.push([k, kept.join('; ')]);
			continue;
		}
		out.push([k, v]);
	}
	return out;
}

/** The connector's response headers as the browser should see them. */
export function responseHeaders(headers: HeaderList): HeaderList {
	const out: HeaderList = [];
	for (const [k, v] of withoutHopByHop(headers)) {
		if (k === 'set-cookie') {
			const name = v.split('=', 1)[0]!.trim();
			if (name.startsWith('__Host-whc_')) continue;
			out.push([k, v.replace(/;\s*domain=[^;]*/gi, '')]);
			continue;
		}
		out.push([k, v]);
	}
	return out;
}

function errorPage(res: ServerResponse, status: number, text: string): void {
	if (res.headersSent) {
		res.destroy();
		return;
	}
	res.writeHead(status, {
		'content-type': 'text/plain; charset=utf-8',
		'cache-control': 'no-store'
	});
	res.end(text + '\n');
}

const STATUS_TEXT: Record<number, string> = {
	403: 'Refused by the machine.',
	413: 'Too large.',
	502: 'The machine could not answer.',
	503: 'The machine is busy; try again.',
	504: 'The machine did not answer in time.'
};

export function relayHttp(
	link: DeviceLink,
	req: IncomingMessage,
	res: ServerResponse,
	r: {
		target: Target;
		path: string;
		headers: HeaderList;
		originChecked: boolean;
		relay: RelayContext;
		meter: Meter;
		/** The relay cookie's new value when this request rotated it; that response is never cached. */
		cookie?: string;
	}
): void {
	const window = link.limits.window;
	let sentUncredited = 0;
	let recvUncredited = 0;
	let pendingCredit = 0;
	let bodyBytes = 0;
	let gotRes = false;
	let done = false;
	let resTimer: NodeJS.Timeout | undefined;
	let idleTimer: NodeJS.Timeout | undefined;

	const finish = () => {
		done = true;
		clearTimeout(resTimer);
		clearTimeout(idleTimer);
		link.finish(id!);
	};
	const touch = () => {
		if (!gotRes || done) return;
		clearTimeout(idleTimer);
		idleTimer = setTimeout(() => {
			link.reset(id!, 'timeout');
			finish();
			res.destroy();
		}, HTTP_IDLE_MS);
	};
	const fail = (code: ResetCode, status?: number) => {
		if (done) return;
		link.reset(id!, code);
		finish();
		if (status) errorPage(res, status, STATUS_TEXT[status] ?? 'Relay error.');
		else res.destroy();
	};

	const id = link.open({
		sessionId: r.relay.sessionId,
		onControl(msg) {
			if (done) return;
			switch (msg.t) {
				case 'res': {
					const status = msg.status;
					if (gotRes || typeof status !== 'number' || status < 200 || status > 599 || !isValidHeaderList(msg.headers)) {
						return fail('protocol', 502);
					}
					gotRes = true;
					clearTimeout(resTimer);
					const flat: string[] = [];
					for (const [k, v] of responseHeaders(msg.headers)) if (!(r.cookie && k === 'cache-control')) flat.push(k, v);
					if (r.cookie) flat.push('set-cookie', r.cookie, 'cache-control', 'no-store');
					try {
						res.writeHead(status, flat);
					} catch {
						return fail('protocol', 502);
					}
					touch();
					return;
				}
				case 'res.end':
					if (!gotRes) return fail('protocol', 502);
					finish();
					res.end();
					return;
				case 'reset': {
					done = true;
					clearTimeout(resTimer);
					clearTimeout(idleTimer);
					const status = RESET_STATUS[msg.code as ResetCode];
					if (status && !gotRes) errorPage(res, status, STATUS_TEXT[status] ?? 'Relay error.');
					else res.destroy();
					return;
				}
				case 'credit': {
					const n = Number(msg.bytes);
					if (Number.isFinite(n) && n > 0) sentUncredited = Math.max(0, sentUncredited - n);
					if (sentUncredited < window && req.isPaused()) req.resume();
					touch();
					return;
				}
			}
		},
		onData(kind, payload) {
			if (done) return;
			if (kind !== FRAME_HTTP || !gotRes || payload.length > link.limits.maxFrame) return fail('protocol');
			recvUncredited += payload.length;
			if (recvUncredited > window + link.limits.maxFrame) return fail('protocol');
			r.meter.bytesOut(payload.length);
			touch();
			res.write(payload, () => {
				recvUncredited -= payload.length;
				pendingCredit += payload.length;
				if (pendingCredit >= CREDIT_BATCH || res.writableLength === 0) {
					link.send({ t: 'credit', id, bytes: pendingCredit });
					pendingCredit = 0;
				}
			});
		},
		onGone(reason) {
			if (done) return;
			done = true;
			clearTimeout(resTimer);
			clearTimeout(idleTimer);
			if (!gotRes) errorPage(res, 502, reason === 'session_ended' ? 'The session has ended.' : 'The machine went offline.');
			else res.destroy();
		}
	});
	if (id === undefined) return errorPage(res, 503, STATUS_TEXT[503]!);

	const declared = Number(req.headers['content-length'] ?? 0);
	if (declared > link.limits.maxBody) {
		link.finish(id);
		return errorPage(res, 413, STATUS_TEXT[413]!);
	}
	const hasBody = declared > 0 || req.headers['transfer-encoding'] !== undefined;

	link.send({
		t: 'req',
		id,
		target: r.target,
		method: req.method,
		path: r.path,
		headers: r.headers,
		body: hasBody,
		originChecked: r.originChecked,
		relay: r.relay
	});
	resTimer = setTimeout(() => fail('timeout', 504), RES_TIMEOUT_MS);

	res.on('close', () => {
		if (!done) fail('cancelled');
	});

	if (!hasBody) return;
	req.on('data', (chunk: Buffer) => {
		if (done) return;
		bodyBytes += chunk.length;
		if (bodyBytes > link.limits.maxBody) return fail('too_large', 413);
		r.meter.bytesIn(chunk.length);
		for (let off = 0; off < chunk.length; off += link.limits.maxFrame) {
			const part = chunk.subarray(off, off + link.limits.maxFrame);
			link.sendData(FRAME_HTTP, id, part);
			sentUncredited += part.length;
		}
		if (sentUncredited >= window) req.pause();
	});
	req.on('end', () => {
		if (!done) link.send({ t: 'req.end', id });
	});
}

/** Relays sealed HTTP envelopes in bounded binary chunks; only routing metadata is control-plane visible. */
export function relayE2EHttp(
	link: DeviceLink,
	res: ServerResponse,
	r: { target: Target; streamId: string; envelope: E2EEnvelope; relay: RelayContext; meter: Meter }
): void {
	const requestBytes = Buffer.from(JSON.stringify(r.envelope));
	const maxTransfer = 45 * 1024 * 1024;
	if (requestBytes.length > maxTransfer) return errorPage(res, 413, STATUS_TEXT[413]!);
	let done = false;
	let requestOffset = 0;
	let requestUncredited = 0;
	let requestEnded = false;
	let responseStarted = false;
	let responseLength = 0;
	let responseSize = 0;
	const responseChunks: Buffer[] = [];
	const timer = setTimeout(() => fail('timeout', 504), RES_TIMEOUT_MS);
	const finish = () => {
		done = true;
		clearTimeout(timer);
		link.finish(id!);
	};
	const fail = (code: ResetCode, status?: number) => {
		if (done) return;
		link.reset(id!, code);
		finish();
		if (status) errorPage(res, status, STATUS_TEXT[status] ?? 'Relay error.');
		else res.destroy();
	};
	const pumpRequest = () => {
		if (done || id === undefined) return;
		while (requestOffset < requestBytes.length && requestUncredited < link.limits.window) {
			const end = Math.min(requestBytes.length, requestOffset + link.limits.maxFrame, requestOffset + link.limits.window - requestUncredited);
			const part = requestBytes.subarray(requestOffset, end);
			link.sendData(FRAME_E2E, id, part);
			requestOffset = end;
			requestUncredited += part.length;
		}
		if (requestOffset === requestBytes.length && !requestEnded) {
			requestEnded = true;
			link.send({ t: 'e2e.req.end', id, streamId: r.streamId });
		}
	};
	const id = link.open({
		sessionId: r.relay.sessionId,
		onControl(msg) {
			if (done) return;
			if (msg.t === 'reset') return fail(msg.code as ResetCode, RESET_STATUS[msg.code as ResetCode] ?? 502);
			if (msg.t === 'credit') {
				const n = Number(msg.bytes);
				if (Number.isFinite(n) && n > 0) requestUncredited = Math.max(0, requestUncredited - n);
				return pumpRequest();
			}
			if (msg.t === 'e2e.res.start') {
				if (responseStarted || msg.streamId !== r.streamId || msg.keyId !== r.envelope.keyId || msg.clientKey !== r.envelope.clientKey || msg.sequence !== 0 ||
					typeof msg.length !== 'number' || !Number.isSafeInteger(msg.length) || msg.length < 1 || msg.length > maxTransfer) return fail('protocol', 502);
				responseStarted = true;
				responseLength = msg.length;
				return;
			}
			if (msg.t === 'e2e.res.end') {
				if (!responseStarted || msg.streamId !== r.streamId || responseSize !== responseLength) return fail('protocol', 502);
				let response: unknown;
				try {
					response = JSON.parse(Buffer.concat(responseChunks, responseSize).toString('utf8'));
				} catch {
					return fail('protocol', 502);
				}
				if (!isE2EEnvelope(response) || response.keyId !== r.envelope.keyId || response.clientKey !== r.envelope.clientKey || response.sequence !== 0) return fail('protocol', 502);
				const payload = Buffer.from(JSON.stringify({ streamId: r.streamId, envelope: response }));
				r.meter.bytesOut(responseSize);
				finish();
				res.writeHead(200, { 'content-type': 'application/vnd.wheelhouse.e2e+json', 'cache-control': 'no-store', 'content-length': payload.length });
				res.end(payload);
			}
		},
		onData(kind, payload) {
			if (!responseStarted || kind !== FRAME_E2E || payload.length > link.limits.maxFrame || responseSize + payload.length > responseLength) return fail('protocol', 502);
			responseChunks.push(payload);
			responseSize += payload.length;
			link.send({ t: 'credit', id, bytes: payload.length });
		},
		onGone(reason) {
			if (!done) fail(reason === 'session_ended' ? 'session_ended' : 'unreachable', 502);
		}
	});
	if (id === undefined) {
		clearTimeout(timer);
		return errorPage(res, 503, STATUS_TEXT[503]!);
	}
	res.on('close', () => {
		if (!done) fail('cancelled');
	});
	r.meter.bytesIn(requestBytes.length);
	link.send({ t: 'e2e.req', id, target: r.target, deviceId: link.device.id, sessionId: r.relay.sessionId, streamId: r.streamId, relay: r.relay });
	pumpRequest();
}

/** A WebSocket tunnel whose init and every app message remain opaque to the gateway. */
export function relayE2EWebSocket(
	link: DeviceLink,
	req: IncomingMessage,
	socket: Duplex,
	head: Buffer,
	r: { target: Target; relay: RelayContext; meter: Meter }
): void {
	const protocols = (req.headers['sec-websocket-protocol'] ?? '').split(',').map((p) => p.trim()).filter(Boolean);
	if (!protocols.includes('wheelhouse.e2e.v1')) {
		socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
		return;
	}
	(req as IncomingMessage & { whcProtocol?: string | null }).whcProtocol = 'wheelhouse.e2e.v1';
	browserWss.handleUpgrade(req, socket, head, (browser) => {
		let id: number | undefined;
		let streamId = '';
		let initialized = false;
		let done = false;
		let sentUncredited = 0;
		let initTimer: NodeJS.Timeout | undefined;
		const finish = () => {
			done = true;
			clearTimeout(initTimer);
			if (id !== undefined) link.finish(id);
		};
		const fail = (code: ResetCode) => {
			if (done) return;
			if (id !== undefined) link.reset(id, code);
			finish();
			if (browser.readyState === WebSocket.OPEN) browser.close(1011);
		};
		initTimer = setTimeout(() => fail('timeout'), WS_ACCEPT_TIMEOUT_MS);
		browser.on('message', (data: RawData, isBinary: boolean) => {
			if (done) return;
			const payload = toBuffer(data);
			if (payload.length > LIMITS.maxWsMessage) return fail('too_large');
			if (id === undefined) {
				let packet: Record<string, unknown>;
				try {
					packet = JSON.parse(payload.toString('utf8'));
				} catch {
					return fail('protocol');
				}
				if (!packet || typeof packet !== 'object' || Array.isArray(packet) || Object.keys(packet).length !== 2 || !Object.hasOwn(packet, 'streamId') || !Object.hasOwn(packet, 'envelope') || typeof packet.streamId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(packet.streamId) || !isE2EEnvelope(packet.envelope)) return fail('protocol');
				streamId = packet.streamId;
				id = link.open({
					sessionId: r.relay.sessionId,
					onControl(msg) {
						if (done) return;
						if (msg.t === 'ws.accept') {
							initialized = true;
							clearTimeout(initTimer);
							browser.send('{"t":"ready"}');
							return;
						}
						if (msg.t === 'ws.close') {
							finish();
							if (browser.readyState === WebSocket.OPEN) browser.close(1000);
							return;
						}
						if (msg.t === 'credit') {
							const n = Number(msg.bytes);
							if (Number.isFinite(n) && n > 0) sentUncredited = Math.max(0, sentUncredited - n);
							if (sentUncredited < link.limits.window && browser.isPaused) browser.resume();
							return;
						}
						if (msg.t === 'reset') return fail(msg.code as ResetCode);
					},
					onData(kind, data) {
						if (!initialized || kind !== FRAME_E2E || data.length > LIMITS.maxWsMessage) return fail('protocol');
						r.meter.bytesOut(data.length);
						browser.send(data, { binary: true }, () => link?.send({ t: 'credit', id, bytes: data.length }));
					},
					onGone() {
						if (!done) {
							finish();
							if (browser.readyState === WebSocket.OPEN) browser.close(1011);
						}
					}
				});
				if (id === undefined) return fail('limit');
				r.meter.bytesIn(payload.length);
				link.send({ t: 'e2e.ws', id, target: r.target, deviceId: link.device.id, sessionId: r.relay.sessionId, streamId, envelope: packet.envelope, relay: r.relay });
				return;
			}
			if (!initialized || !isBinary) return fail('protocol');
			r.meter.bytesIn(payload.length);
			link.sendData(FRAME_E2E, id!, payload);
			sentUncredited += payload.length;
			if (sentUncredited >= link.limits.window) browser.pause();
		});
		browser.on('close', (code: number) => {
			if (!done) {
				if (id !== undefined) link.send({ t: 'ws.close', id, code: wireCloseCode(code), reason: '' });
				finish();
			}
		});
		browser.on('error', () => fail('internal'));
	});
}

const browserWss = new WebSocketServer({
	noServer: true,
	perMessageDeflate: false,
	maxPayload: 4 * 1024 * 1024,
	handleProtocols: (_protocols, req) => (req as IncomingMessage & { whcProtocol?: string | null }).whcProtocol ?? false
});

function rejectUpgrade(socket: Duplex, status: number, text: string) {
	if (socket.destroyed) return;
	socket.end(
		`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`
	);
}

export function relayWebSocket(
	link: DeviceLink,
	req: IncomingMessage,
	socket: Duplex,
	head: Buffer,
	r: {
		target: Target;
		path: string;
		headers: HeaderList;
		protocols: string[];
		relay: RelayContext;
		meter: Meter;
		onOpen(): void;
	}
): void {
	const window = link.limits.window;
	let browser: WebSocket | undefined;
	let accepted = false;
	let done = false;
	let sentUncredited = 0;
	let pendingCredit = 0;

	const finish = () => {
		done = true;
		clearTimeout(acceptTimer);
		link.finish(id!);
	};

	const id = link.open({
		sessionId: r.relay.sessionId,
		onControl(msg) {
			if (done) return;
			switch (msg.t) {
				case 'ws.accept': {
					if (accepted) return;
					accepted = true;
					clearTimeout(acceptTimer);
					const chosen = msg.protocol;
					if (chosen !== null && chosen !== undefined && (typeof chosen !== 'string' || !r.protocols.includes(chosen))) {
						link.reset(id!, 'protocol');
						finish();
						return rejectUpgrade(socket, 502, 'Bad Gateway');
					}
					(req as IncomingMessage & { whcProtocol?: string | null }).whcProtocol = (chosen as string | null) ?? null;
					browserWss.handleUpgrade(req, socket, head, (ws) => {
						if (done) return ws.close(1012);
						browser = ws;
						r.onOpen();
						ws.on('message', (data: RawData, isBinary: boolean) => {
							if (done) return;
							const buf = toBuffer(data);
							r.meter.bytesIn(buf.length);
							link.sendData(isBinary ? FRAME_WS_BINARY : FRAME_WS_TEXT, id!, buf);
							sentUncredited += buf.length;
							if (sentUncredited >= window) ws.pause();
						});
						ws.on('close', (code: number, reason: Buffer) => {
							if (done) return;
							link.send({ t: 'ws.close', id, code: wireCloseCode(code), reason: truncateReason(reason.toString('utf8')) });
							finish();
						});
						ws.on('error', () => ws.terminate());
					});
					return;
				}
				case 'ws.close': {
					finish();
					const code = wireCloseCode(Number(msg.code) || 1000);
					const reason = truncateReason(typeof msg.reason === 'string' ? msg.reason : '');
					if (browser) browser.close(code, reason);
					else rejectUpgrade(socket, 502, 'Bad Gateway');
					return;
				}
				case 'reset': {
					done = true;
					clearTimeout(acceptTimer);
					if (browser) return browser.close(1011);
					const status =
						typeof msg.status === 'number' && msg.status >= 400 && msg.status <= 599
							? msg.status
							: (RESET_STATUS[msg.code as ResetCode] ?? 502);
					return rejectUpgrade(socket, status, 'Relay refused');
				}
				case 'credit': {
					const n = Number(msg.bytes);
					if (Number.isFinite(n) && n > 0) sentUncredited = Math.max(0, sentUncredited - n);
					if (browser && sentUncredited < window && browser.isPaused) browser.resume();
					return;
				}
			}
		},
		onData(kind, payload) {
			if (done) return;
			if (!browser || kind === FRAME_HTTP) {
				link.reset(id!, 'protocol');
				finish();
				if (browser) browser.close(1011);
				else rejectUpgrade(socket, 502, 'Bad Gateway');
				return;
			}
			r.meter.bytesOut(payload.length);
			browser.send(payload, { binary: kind === FRAME_WS_BINARY }, () => {
				pendingCredit += payload.length;
				if (pendingCredit >= CREDIT_BATCH || (browser?.bufferedAmount ?? 0) === 0) {
					link.send({ t: 'credit', id, bytes: pendingCredit });
					pendingCredit = 0;
				}
			});
		},
		onGone(reason) {
			if (done) return;
			done = true;
			clearTimeout(acceptTimer);
			if (browser) browser.close(reason === 'session_ended' ? 1008 : 1012, reason === 'session_ended' ? 'session ended' : 'machine offline');
			else rejectUpgrade(socket, 502, 'Bad Gateway');
		}
	});
	if (id === undefined) return rejectUpgrade(socket, 503, 'Service Unavailable');

	const acceptTimer = setTimeout(() => {
		if (done || accepted) return;
		link.reset(id, 'timeout');
		finish();
		rejectUpgrade(socket, 504, 'Gateway Timeout');
	}, WS_ACCEPT_TIMEOUT_MS);

	socket.on('close', () => {
		if (!accepted && !done) {
			link.reset(id, 'cancelled');
			finish();
		}
	});

	link.send({
		t: 'ws',
		id,
		target: r.target,
		path: r.path,
		headers: r.headers,
		protocols: r.protocols,
		originChecked: true,
		relay: r.relay
	});
}
