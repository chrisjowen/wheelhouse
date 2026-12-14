// A raw byte stream over a device link (protocol.md §6.8): the gateway's end of a `tcp` stream to
// the machine's SSH server, which the caller splices to a paired computer's dial socket (§6.9), or
// to the TLS server for the machine's own origin, spliced to a browser's TLS connection (§12.3).
import { CREDIT_BATCH, FRAME_HTTP, TLS_WINDOW, machineHost, type ResetCode, type TcpTarget } from '../protocol.js';
import type { DeviceLink } from './hub.js';

/** How long the connector has to answer a `tcp` with `tcp.accept`. */
export const TCP_ACCEPT_TIMEOUT_MS = 15_000;

export interface TcpEvents {
	/** The machine connected to its SSH server, or took the TLS connection: bytes may flow. */
	accepted(): void;
	/** Bytes from the machine; call `passed` once they are handed on, so they are credited back. */
	data(payload: Buffer, passed: () => void): void;
	/** The machine will send no more (its side half-closed). */
	end(): void;
	/** The stream ended before both sides finished: refused, reset, or the link went. */
	gone(why: ResetCode | 'link_closed' | 'session_ended', message?: string): void;
	/** The machine has credited enough that writing may go on. */
	drain(): void;
}

export interface TcpStream {
	id: number;
	/** Sends bytes to the machine; false once the credit window is used up (wait for `drain`). */
	write(chunk: Buffer): boolean;
	/** This side will send no more. */
	end(): void;
	/** Cancels the stream. */
	reset(code: ResetCode): void;
}

/**
 * Opens a `tcp` stream on the link, or returns undefined when the link is at its stream limit. The
 * stream finishes once both sides have sent `tcp.end`, or as soon as either resets it.
 */
export function openTcp(link: DeviceLink, o: { sessionId: string; target: TcpTarget; auth?: unknown; client?: { ip: string }; events: TcpEvents }): TcpStream | undefined {
	// One `tls` stream carries a whole HTTP/2 connection, so it gets its own, larger window (§12.3).
	const window = o.target.kind === 'tls' ? (link.limits.tlsWindow ?? TLS_WINDOW) : link.limits.window;
	let sentUncredited = 0;
	let recvUncredited = 0;
	let pendingCredit = 0;
	let accepted = false;
	let ended = false;
	let peerEnded = false;
	let done = false;

	const finish = () => {
		done = true;
		clearTimeout(acceptTimer);
		link.finish(id!);
	};
	const fail = (code: ResetCode) => {
		if (done) return;
		link.reset(id!, code);
		finish();
		o.events.gone(code);
	};
	const maybeFinish = () => {
		if (ended && peerEnded && !done) finish();
	};

	const id = link.open({
		sessionId: o.sessionId,
		onControl(msg) {
			if (done) return;
			switch (msg.t) {
				case 'tcp.accept':
					if (accepted) return;
					accepted = true;
					clearTimeout(acceptTimer);
					o.events.accepted();
					return;
				case 'tcp.end':
					if (!accepted || peerEnded) return fail('protocol');
					peerEnded = true;
					o.events.end();
					maybeFinish();
					return;
				case 'credit': {
					const n = Number(msg.bytes);
					const before = sentUncredited;
					if (Number.isFinite(n) && n > 0) sentUncredited = Math.max(0, sentUncredited - n);
					if (before >= window && sentUncredited < window) o.events.drain();
					return;
				}
				case 'reset':
					done = true;
					clearTimeout(acceptTimer);
					o.events.gone((msg.code as ResetCode) ?? 'internal', typeof msg.message === 'string' ? msg.message.slice(0, 200) : undefined);
					return;
			}
		},
		onData(kind, payload) {
			if (done) return;
			if (kind !== FRAME_HTTP || !accepted || peerEnded || payload.length > link.limits.maxFrame) return fail('protocol');
			recvUncredited += payload.length;
			if (recvUncredited > window + link.limits.maxFrame) return fail('protocol');
			o.events.data(payload, () => {
				recvUncredited -= payload.length;
				pendingCredit += payload.length;
				if (done) return;
				if (pendingCredit >= CREDIT_BATCH || recvUncredited === 0) {
					link.send({ t: 'credit', id, bytes: pendingCredit });
					pendingCredit = 0;
				}
			});
		},
		onGone(reason) {
			if (done) return;
			done = true;
			clearTimeout(acceptTimer);
			o.events.gone(reason);
		}
	});
	if (id === undefined) return undefined;

	const acceptTimer = setTimeout(() => {
		if (!accepted) fail('timeout');
	}, TCP_ACCEPT_TIMEOUT_MS);
	acceptTimer.unref();

	// `auth` is the dialling computer's own signature, which the machine checks (§6.8); a `tls`
	// stream carries the browser's address instead, for the machine's own limits and log (§12.3).
	link.send(o.target.kind === 'tls' ? { t: 'tcp', id, target: o.target, client: o.client ?? null } : { t: 'tcp', id, target: o.target, auth: o.auth ?? null });

	return {
		id,
		write(chunk) {
			if (done || ended) return false;
			for (let off = 0; off < chunk.length; off += link.limits.maxFrame) {
				const part = chunk.subarray(off, off + link.limits.maxFrame);
				link.sendData(FRAME_HTTP, id, part);
				sentUncredited += part.length;
			}
			return sentUncredited < window;
		},
		end() {
			if (done || ended) return;
			ended = true;
			link.send({ t: 'tcp.end', id });
			maybeFinish();
		},
		reset(code) {
			if (done) return;
			link.reset(id, code);
			finish();
		}
	};
}

/**
 * Opens a `tls` stream (protocol.md §12.3) for a browser's TLS connection to one of the machine's
 * own names: `host` is the SNI and `ip` the browser's address. The gateway only carries the records;
 * the caller writes the bytes it already read, the ClientHello, first. Returns undefined, so the
 * caller closes the connection, unless the gateway took `sealed-origin` from this machine, `host` is
 * its app or a preview name, and the link has room for another stream.
 */
export function openTls(link: DeviceLink, o: { host: string; ip: string; events: TcpEvents }): TcpStream | undefined {
	if (!link.origin || !link.serves) return undefined;
	const host = o.host.toLowerCase();
	if (machineHost(host, link.origin.domain)?.label !== link.origin.label) return undefined;
	// Not a relay session's: ending a relay session never resets it.
	return openTcp(link, { sessionId: `tls:${host}`, target: { kind: 'tls', host }, client: { ip: o.ip }, events: o.events });
}
