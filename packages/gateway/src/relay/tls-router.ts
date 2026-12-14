// The gateway's listener for browsers' TLS connections to machines' own origins (protocol.md §12.3):
// it reads the server name from the ClientHello without decrypting anything, and carries the TLS
// records unchanged over a `tls` stream to the machine that serves that name. It is a plain TCP
// listener: it holds no key and no certificate for these names, and never terminates their TLS.
import net from 'node:net';
import { machineHost } from '../protocol.js';
import type { Store } from '../store.js';
import type { DeviceLink, Hub } from './hub.js';
import { openTls, type TcpStream } from './tcp.js';

/** A TLS record's header: content type, legacy version, length. */
const RECORD_HEADER = 5;
const HANDSHAKE = 0x16;
const CLIENT_HELLO = 0x01;
const SERVER_NAME = 0x0000;
const HOST_NAME = 0x00;

export interface TlsRouterLimits {
	/** How long the browser has to send its whole first record (§12.10). */
	helloMs: number;
	/** The largest first record read (§12.10): TLS's own 2^14-byte record limit. */
	helloBytes: number;
	/** New connections per client IP, and per machine, in `windowMs` (§12.10). */
	perIp: number;
	perMachine: number;
	windowMs: number;
	/** A stream with no bytes either way this long is reset with `timeout` (§12.3). */
	idleMs: number;
}

export const TLS_ROUTER_LIMITS: TlsRouterLimits = {
	helloMs: 10_000,
	helloBytes: 16 * 1024,
	perIp: 120,
	perMachine: 600,
	windowMs: 60_000,
	idleMs: 5 * 60_000
};

/** What a first record says: wait for more bytes, the server name it asks for, or close. */
export type ClientHelloRead = { more: true } | { sni: string } | { refuse: string };

/**
 * Reads the server name (SNI) from the first TLS record, a ClientHello, as protocol.md §12.3 says:
 * the record and the ClientHello in it are only parsed, never decrypted (a ClientHello isn't
 * encrypted). The whole ClientHello must sit in the first record, of at most `maxRecord` bytes.
 */
export function readClientHello(buf: Buffer, maxRecord = TLS_ROUTER_LIMITS.helloBytes): ClientHelloRead {
	if (buf.length >= 1 && buf[0] !== HANDSHAKE) return { refuse: 'not a TLS handshake' };
	if (buf.length < RECORD_HEADER) return { more: true };
	const length = buf.readUInt16BE(3);
	if (buf[1] !== 0x03 || length > maxRecord) return { refuse: 'first record too large' };
	if (buf.length < RECORD_HEADER + length) return { more: true };
	const record = buf.subarray(RECORD_HEADER, RECORD_HEADER + length);
	if (record.length < 4 || record[0] !== CLIENT_HELLO) return { refuse: 'not a ClientHello' };
	const hello = record.subarray(4, 4 + record.readUIntBE(1, 3));
	if (hello.length !== record.readUIntBE(1, 3)) return { refuse: 'ClientHello beyond the first record' };
	// legacy_version, random, then the session id, cipher suites and compression methods.
	let at = 2 + 32;
	const skip = (lengthBytes: number) => {
		if (at + lengthBytes > hello.length) return false;
		at += lengthBytes + hello.readUIntBE(at, lengthBytes);
		return at <= hello.length;
	};
	if (!skip(1) || !skip(2) || !skip(1)) return { refuse: 'malformed ClientHello' };
	if (at + 2 > hello.length) return { refuse: 'no server name' };
	const end = at + 2 + hello.readUInt16BE(at);
	if (end > hello.length) return { refuse: 'malformed ClientHello' };
	at += 2;
	while (at + 4 <= end) {
		const type = hello.readUInt16BE(at);
		const size = hello.readUInt16BE(at + 2);
		const body = hello.subarray(at + 4, at + 4 + size);
		at += 4 + size;
		if (at > end) return { refuse: 'malformed ClientHello' };
		if (type !== SERVER_NAME) continue;
		// server_name_list: one host_name entry is all a browser sends (RFC 6066 §3).
		if (body.length < 5 || body.readUInt16BE(0) !== body.length - 2 || body[2] !== HOST_NAME) return { refuse: 'malformed server name' };
		const name = body.subarray(5, 5 + body.readUInt16BE(3));
		if (name.length !== body.readUInt16BE(3) || 5 + name.length !== body.length) return { refuse: 'malformed server name' };
		const sni = name.toString('latin1').toLowerCase();
		if (!/^[a-z0-9.-]{1,253}$/.test(sni)) return { refuse: 'malformed server name' };
		return { sni };
	}
	return { refuse: 'no server name' };
}

/** PROXY protocol version 2's signature (haproxy.org's proxy-protocol.txt §2.2). */
const PROXY_V2 = Buffer.from('0d0a0d0a000d0a515549540a', 'hex');
const PROXY_V1 = Buffer.from('PROXY ', 'latin1');
/** A version 1 header's longest line, CRLF included (§2.1). */
const PROXY_V1_MAX = 107;

/** What a PROXY protocol header says: wait for more bytes, the browser's address and the header's length, or close. */
export type ProxyHeaderRead = { more: true } | { ip?: string; length: number } | { refuse: string };

/**
 * Reads the PROXY protocol header (version 1 or 2) a TCP passthrough in front sends before the
 * browser's bytes, for the browser's address. `ip` is absent for a connection the proxy made itself
 * (version 2 LOCAL, or version 1 UNKNOWN), such as a health check.
 */
export function readProxyHeader(buf: Buffer): ProxyHeaderRead {
	const prefix = (sig: Buffer) => buf.subarray(0, sig.length).equals(sig.subarray(0, Math.min(buf.length, sig.length)));
	if (prefix(PROXY_V2)) {
		if (buf.length < 16) return { more: true };
		const command = buf[12]!;
		if (command >> 4 !== 2 || (command & 0x0f) > 1) return { refuse: 'bad PROXY header' };
		const length = 16 + buf.readUInt16BE(14);
		if (buf.length < length) return { more: true };
		if ((command & 0x0f) === 0) return { length };
		const family = buf[13]!;
		if (family === 0x11 && length >= 16 + 12) return { ip: [...buf.subarray(16, 20)].join('.'), length };
		if (family === 0x21 && length >= 16 + 36) {
			const groups = [...Array(8).keys()].map((i) => buf.readUInt16BE(16 + i * 2).toString(16));
			return { ip: new URL(`http://[${groups.join(':')}]`).hostname.slice(1, -1), length };
		}
		return { length };
	}
	if (prefix(PROXY_V1)) {
		const end = buf.indexOf('\r\n');
		if (end < 0) return buf.length < PROXY_V1_MAX ? { more: true } : { refuse: 'bad PROXY header' };
		if (end + 2 > PROXY_V1_MAX) return { refuse: 'bad PROXY header' };
		const [, family, source] = buf.subarray(0, end).toString('latin1').split(' ');
		if (family === 'UNKNOWN') return { length: end + 2 };
		if ((family === 'TCP4' && net.isIPv4(source ?? '')) || (family === 'TCP6' && net.isIPv6(source ?? ''))) return { ip: source!.replace(/^::ffff:/, ''), length: end + 2 };
		return { refuse: 'bad PROXY header' };
	}
	return { refuse: 'no PROXY header' };
}

/** Counts in a sliding window per key. */
class Window {
	private seen = new Map<string, number[]>();
	constructor(
		private limit: number,
		private ms: number
	) {}
	/** Counts one more for `key`; false once that is over the limit. */
	allow(key: string, now = Date.now()): boolean {
		const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.ms);
		recent.push(now);
		this.seen.set(key, recent.length > this.limit ? recent.slice(-this.limit - 1) : recent);
		return recent.length <= this.limit;
	}
	sweep(now = Date.now()): void {
		for (const [key, times] of this.seen) if (!times.some((t) => now - t < this.ms)) this.seen.delete(key);
	}
}

export interface TlsRouterOptions {
	/** The machine domain, `m.<GATEWAY host>` (§12.1). */
	domain: string;
	/** Whether the machine's owner may have a sealed origin (`remotes.sealed`); every owner when unset. */
	entitled?: (userId: string) => Promise<boolean>;
	limits?: Partial<TlsRouterLimits>;
	/**
	 * Every connection starts with a PROXY protocol header from the TCP passthrough in front, which
	 * names the browser's address (deploy.md, "Machine origins"); one without it is closed.
	 */
	proxyProtocol?: boolean;
}

/**
 * Routes browsers' TLS connections to the machines whose names they ask for (protocol.md §12.3). It
 * closes a connection, sending nothing, whenever it can't route it: the gateway has no certificate
 * for these names, so it can't answer with a page.
 */
export class TlsRouter {
	readonly server: net.Server;
	readonly limits: TlsRouterLimits;
	private perIp: Window;
	private perMachine: Window;
	private sockets = new Set<net.Socket>();

	constructor(
		private store: Store,
		private hub: Hub,
		private opts: TlsRouterOptions
	) {
		this.limits = { ...TLS_ROUTER_LIMITS, ...opts.limits };
		this.perIp = new Window(this.limits.perIp, this.limits.windowMs);
		this.perMachine = new Window(this.limits.perMachine, this.limits.windowMs);
		this.server = net.createServer({ allowHalfOpen: true }, (socket) => this.accept(socket));
	}

	/** Drops counts no window needs any more. */
	sweep(): void {
		this.perIp.sweep();
		this.perMachine.sweep();
	}

	/** Stops listening and drops every connection. */
	async close(): Promise<void> {
		for (const socket of this.sockets) socket.destroy();
		if (this.server.listening) await new Promise<void>((resolve) => this.server.close(() => resolve()));
	}

	private accept(socket: net.Socket): void {
		this.sockets.add(socket);
		socket.once('close', () => this.sockets.delete(socket));
		socket.on('error', () => socket.destroy());
		let ip = (socket.remoteAddress ?? '').replace(/^::ffff:/, '');
		// Behind a PROXY protocol passthrough, the browser's address comes in its header first.
		let proxied = !this.opts.proxyProtocol;
		if (proxied && !this.perIp.allow(ip)) return void socket.destroy();
		const chunks: Buffer[] = [];
		let read = 0;
		let routing = false;
		const timer = setTimeout(() => socket.destroy(), this.limits.helloMs);
		timer.unref();
		socket.once('close', () => clearTimeout(timer));
		const onData = (chunk: Buffer) => {
			if (routing) return;
			chunks.push(chunk);
			read += chunk.length;
			if (!proxied) {
				const header = readProxyHeader(Buffer.concat(chunks, read));
				if ('more' in header) return;
				if ('refuse' in header) return void socket.destroy();
				proxied = true;
				if (header.ip) ip = header.ip;
				if (!this.perIp.allow(ip)) return void socket.destroy();
				const rest = Buffer.concat(chunks, read).subarray(header.length);
				chunks.splice(0, chunks.length, rest);
				read = rest.length;
				if (!read) return;
			}
			const hello = readClientHello(Buffer.concat(chunks, read), this.limits.helloBytes);
			if ('more' in hello) return;
			if ('refuse' in hello) return void socket.destroy();
			routing = true;
			clearTimeout(timer);
			socket.removeListener('data', onData);
			socket.pause();
			this.route(socket, ip, hello.sni, Buffer.concat(chunks, read)).catch((err) => {
				console.error('tls route failed:', (err as Error).message);
				socket.destroy();
			});
		};
		socket.on('data', onData);
		socket.on('end', () => {
			if (!routing) socket.destroy();
		});
	}

	/** The machine that serves `host`, if it may be reached now. */
	private async machine(host: string): Promise<DeviceLink | undefined> {
		const name = machineHost(host, this.opts.domain);
		const link = name && this.hub.originLink(name.label);
		if (!link) return undefined;
		if (this.opts.entitled && !(await this.opts.entitled(link.device.user_id))) return undefined;
		// It may have reconnected, or gone, while its owner's entitlements were read.
		return this.hub.originLink(name.label) === link ? link : undefined;
	}

	private async route(socket: net.Socket, ip: string, host: string, head: Buffer): Promise<void> {
		const link = await this.machine(host);
		if (!link || socket.destroyed || !this.perMachine.allow(link.device.id)) return void socket.destroy();
		const start = Date.now();
		let bytesIn = 0;
		let bytesOut = 0;
		let accepted = false;
		let browserEnded = false;
		let machineEnded = false;
		let finished = false;
		let ending = '';
		const stream: TcpStream | undefined = openTls(link, {
			host,
			ip,
			events: {
				accepted: () => {
					accepted = true;
					// The bytes already read, the ClientHello, go first and unchanged (§12.3).
					bytesIn += head.length;
					if (!stream!.write(head)) return;
					socket.resume();
				},
				data: (payload, passed) => {
					bytesOut += payload.length;
					if (socket.destroyed) return passed();
					socket.write(payload, () => passed());
				},
				end: () => {
					machineEnded = true;
					finished = browserEnded;
					socket.end();
				},
				gone: (why) => {
					finished = true;
					ending ||= accepted ? why : `machine_${why}`;
					socket.destroy();
				},
				drain: () => socket.resume()
			}
		});
		if (!stream) return void socket.destroy();
		socket.on('data', (chunk: Buffer) => {
			bytesIn += chunk.length;
			if (!stream.write(chunk)) socket.pause();
		});
		socket.on('end', () => {
			browserEnded = true;
			finished = machineEnded;
			stream.end();
		});
		socket.setTimeout(this.limits.idleMs, () => {
			ending ||= 'timeout';
			finished = true;
			stream.reset('timeout');
			socket.destroy();
		});
		socket.once('close', () => {
			if (!finished) stream.reset('cancelled');
			// What the gateway keeps of a `tls` stream (§12.9): who it reached, from where, for how long, how many bytes.
			void this.store
				.audit('origin.tls', {
					userId: link.device.user_id,
					deviceId: link.device.id,
					ip,
					detail: { start, seconds: Math.round((Date.now() - start) / 1000), bytesIn, bytesOut, end: ending || (finished ? 'closed' : 'browser_closed') }
				})
				.catch(() => {});
		});
	}
}
