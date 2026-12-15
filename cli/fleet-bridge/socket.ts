import { chmod, rm } from 'node:fs/promises';
import net from 'node:net';

/**
 * The running bridge's local door: newline-delimited JSON over a Unix socket in the bridge's
 * own 0700 directory, the socket itself 0600, so only this account's programs reach it, as
 * only they reach Infinitary's own door. A request is `{ id, method, params }` and is
 * answered `{ id, result }` or `{ id, error }`. The command line is its only client.
 */

export type Handler = (method: string, params: unknown) => Promise<unknown>;

/** Serves `handler` at `file`, replacing a stale socket; resolves once it listens. */
export async function serveSocket(file: string, handler: Handler): Promise<net.Server> {
	await rm(file, { force: true });
	const server = net.createServer((sock) => {
		let buf = '';
		const send = (m: unknown) => {
			if (!sock.destroyed) sock.write(JSON.stringify(m) + '\n');
		};
		sock.on('data', (chunk) => {
			buf += chunk.toString('utf8');
			if (buf.length > 1 << 20) return sock.destroy();
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				const line = buf.slice(0, nl);
				buf = buf.slice(nl + 1);
				let m: { id?: unknown; method?: unknown; params?: unknown };
				try {
					m = JSON.parse(line);
				} catch {
					continue;
				}
				if (typeof m.method !== 'string') continue;
				handler(m.method, m.params).then(
					(result) => send({ id: m.id, result }),
					(e: Error) => send({ id: m.id, error: e.message || String(e) })
				);
			}
		});
		sock.on('error', () => {});
	});
	await new Promise<void>((resolve, reject) => {
		server.once('error', reject);
		server.listen(file, () => resolve());
	});
	await chmod(file, 0o600);
	return server;
}

/** A client of the bridge's door: one connection, opened on first use, again after a loss. */
export class BridgeClient {
	private sock: net.Socket | null = null;
	private next = 1;
	private waiting = new Map<
		number,
		{ resolve: (v: unknown) => void; reject: (e: Error) => void }
	>();

	constructor(private file: string) {}

	private connect(): Promise<net.Socket> {
		if (this.sock && !this.sock.destroyed) return Promise.resolve(this.sock);
		return new Promise((resolve, reject) => {
			const sock = net.createConnection(this.file);
			let buf = '';
			sock.once('connect', () => {
				this.sock = sock;
				resolve(sock);
			});
			sock.on('data', (chunk) => {
				buf += chunk.toString('utf8');
				let nl: number;
				while ((nl = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, nl);
					buf = buf.slice(nl + 1);
					let m: { id?: number; result?: unknown; error?: string };
					try {
						m = JSON.parse(line);
					} catch {
						continue;
					}
					const w = m.id === undefined ? undefined : this.waiting.get(m.id);
					if (!w) continue;
					this.waiting.delete(m.id!);
					if (m.error !== undefined) w.reject(new Error(m.error));
					else w.resolve(m.result);
				}
			});
			const lost = (e?: Error) => {
				if (this.sock === sock) this.sock = null;
				for (const w of this.waiting.values()) w.reject(e ?? new Error('The bridge closed.'));
				this.waiting.clear();
				reject(e ?? new Error('The bridge closed.'));
			};
			sock.on('error', lost);
			sock.on('close', () => lost());
		});
	}

	/** One request; rejects when the bridge cannot be reached or refuses it. */
	async request<T = unknown>(method: string, params?: unknown, timeoutMs = 30_000): Promise<T> {
		const sock = await this.connect();
		const id = this.next++;
		return new Promise<T>((resolve, reject) => {
			const timer = setTimeout(() => {
				this.waiting.delete(id);
				reject(new Error('The bridge did not answer in time.'));
			}, timeoutMs);
			this.waiting.set(id, {
				resolve: (v) => {
					clearTimeout(timer);
					resolve(v as T);
				},
				reject: (e) => {
					clearTimeout(timer);
					reject(e);
				}
			});
			sock.write(JSON.stringify({ id, method, params: params ?? {} }) + '\n');
		});
	}

	close() {
		this.sock?.destroy();
		this.sock = null;
	}
}
