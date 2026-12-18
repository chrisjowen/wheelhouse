import http from 'node:http';
import net from 'node:net';
import { promisify } from 'node:util';
import zlib from 'node:zlib';
import { loopbackPreview } from '$lib/preview';
import recorderSource from './recorder.js?raw';
import troubleSource from '../../trouble.js?raw';
import shooterSource from 'modern-screenshot/dist/index.js?raw';

/**
 * A live review's view of a preview (see lib/livereview.ts): the task's
 * loopback preview, served again from a port of its own on 127.0.0.1 with the
 * recorder added to every HTML page. The captain uses this copy as the page
 * itself, full screen in the browser; the recorder draws the review's
 * floating button and panel over it and hears what the captain does. Everything
 * else passes through unchanged (WebSockets too, for a dev server's reloads),
 * except that headers that would stop the recorder or its panel (a content
 * security policy, X-Frame-Options) are dropped.
 *
 * The recorder exists only here, added to pages as they pass through: nothing
 * is written to the project, its files or its build, so none of it can reach
 * a deployed site.
 *
 * One proxy per preview origin, Wheelhouse origin and task, made on first use
 * and closed after it has been idle for a while. The recorder only ever talks
 * to the Wheelhouse origin it was made for.
 */

export const RECORDER_PATH = '/__wheelhouse/live-review/recorder.js';
export const SHOOTER_PATH = '/__wheelhouse/live-review/screenshot.js';
const IDLE_MS = 30 * 60_000;
const HTML_MAX_BYTES = 8 * 1024 * 1024;

interface Proxy {
	server: http.Server;
	origin: string;
	last: number;
	/** Where the panel's way back to Wheelhouse goes: the page the preview was opened from. */
	back: string;
}

/** The task a recorded copy is for, which the recorder's panel reviews. */
export interface ReviewFor {
	task: string;
	title: string;
	/** The preview's own address, which the feedback pack names. */
	preview: string;
	/** A path on Wheelhouse to go back to. */
	back: string;
	/**
	 * A fleet member's review of the captain's preview, relayed (lib/fleetreview.ts):
	 * its id, which the panel submits to, and where the reviewer goes back to
	 * (the review on Fleetyard) in place of Wheelhouse.
	 */
	fleet?: { review: string; away: string | null };
}

/**
 * The origin a relayed request's page is shown at (the connector's X-Wheelhouse-Remote-Origin,
 * which it sets after dropping any the browser sent): https, or http on a gateway run locally.
 */
function relayOrigin(v: string | string[] | undefined): string | null {
	const u = typeof v === 'string' ? URL.parse(v) : null;
	return u && (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === v
		? u.origin
		: null;
}

/**
 * Where a fleet review's reviewer goes back to (the review on Fleetyard), set by the
 * reviews' store: the recorder asks it for the review each relayed request names.
 */
let fleetAway: (review: string) => string | null = () => null;
export function setFleetAway(away: (review: string) => string | null): void {
	fleetAway = away;
}

/**
 * The review a fleet copy's recorder is for, from the review the connector stamped
 * on the request (X-Wheelhouse-Fleet-Review): one copy serves the task's open
 * review whatever its id, and each reviewer's panel on their own relay host.
 */
function fleetRecorder(
	req: http.IncomingMessage,
	review: ReviewFor
): { parent: string | null; review: ReviewFor } {
	const id = req.headers['x-wheelhouse-fleet-review'];
	const ok = typeof id === 'string' && /^prv_[A-Za-z0-9]{4,40}$/.test(id);
	return {
		parent: relayOrigin(req.headers['x-wheelhouse-remote-origin']),
		review: { ...review, fleet: ok ? { review: id, away: fleetAway(id) } : undefined }
	};
}

/**
 * The recorder as served for one proxy: lib/trouble.js's watcher (shared with Soundings'
 * beacon) and the recorder in one scope, with its Wheelhouse origin and task filled in.
 */
export function recorderFor(parentOrigin: string, review: ReviewFor | null): string {
	// Safe inside a script: no tag can close it, no line separator can end the literal early.
	const json = JSON.stringify(review)
		.replaceAll('<', '\\u003c')
		.replaceAll('\u2028', '\\u2028')
		.replaceAll('\u2029', '\\u2029');
	const trouble = troubleSource.replace(/^export function watchTrouble/m, 'function watchTrouble');
	return `(() => {\n${trouble}\n${recorderSource}\n})();\n`
		.replaceAll('__WHEELHOUSE_ORIGIN__', parentOrigin)
		.replace("'__WHEELHOUSE_REVIEW__'", () => json);
}

const proxies = new Map<string, Promise<Proxy>>();
/** The ports of each task's fleet review copy, which its reviewers' relay sessions may reach. */
const reviewPorts = new Map<string, Set<number>>();
/** The port each task's fleet review copy listens on, or last did: Fleetyard's grant names it. */
const fleetPorts = new Map<string, number>();

/** The ports a task's fleet review copy listens on now (the connector's check). */
export function reviewProxyPorts(task: string): number[] {
	return [...(reviewPorts.get(task) ?? [])];
}

/** The recorder's script tag, first thing in the page's head. */
export function injectRecorder(html: string): string {
	const tag = `<script src="${RECORDER_PATH}" data-wheelhouse-live-review></script>`;
	const head = /<head(?:\s[^>]*)?>/i.exec(html);
	if (head)
		return (
			html.slice(0, head.index + head[0].length) + tag + html.slice(head.index + head[0].length)
		);
	const doctype = /<!doctype[^>]*>/i.exec(html);
	if (doctype)
		return (
			html.slice(0, doctype.index + doctype[0].length) +
			tag +
			html.slice(doctype.index + doctype[0].length)
		);
	return tag + html;
}

const gunzip = promisify(zlib.gunzip);
const inflate = promisify(zlib.inflate);
const brotli = promisify(zlib.brotliDecompress);

async function decoded(body: Buffer, encoding: string | undefined): Promise<Buffer> {
	const e = (encoding ?? '').trim().toLowerCase();
	if (e === 'gzip' || e === 'x-gzip') return gunzip(body);
	if (e === 'deflate') return inflate(body);
	if (e === 'br') return brotli(body);
	return body;
}

/** Response headers as the framed copy sends them. */
function passedHeaders(
	headers: http.IncomingHttpHeaders,
	upstream: URL,
	self: string
): http.OutgoingHttpHeaders {
	const out: http.OutgoingHttpHeaders = { ...headers };
	delete out['content-security-policy'];
	delete out['content-security-policy-report-only'];
	delete out['x-frame-options'];
	if (typeof out.location === 'string' && out.location.startsWith(upstream.origin)) {
		out.location = self + out.location.slice(upstream.origin.length);
	}
	return out;
}

function serveScript(res: http.ServerResponse, source: string) {
	res.writeHead(200, {
		'content-type': 'text/javascript; charset=utf-8',
		'cache-control': 'no-store'
	});
	res.end(source);
}

function start(
	upstream: URL,
	parentOrigin: string,
	review: ReviewFor | null,
	key: string
): Promise<Proxy> {
	const proxy: Proxy = {
		server: http.createServer(),
		origin: '',
		last: Date.now(),
		back: review?.back ?? '/'
	};
	const { server } = proxy;
	server.on('request', (req, res) => {
		proxy.last = Date.now();
		const path = (req.url ?? '/').split('?')[0];
		if (path === RECORDER_PATH) {
			// A fleet review's panel is on the reviewer's own relay host, which each request names.
			if (review?.fleet) {
				const f = fleetRecorder(req, review);
				return serveScript(res, f.parent && f.review.fleet ? recorderFor(f.parent, f.review) : '');
			}
			return serveScript(
				res,
				recorderFor(parentOrigin, review ? { ...review, back: proxy.back } : null)
			);
		}
		if (path === SHOOTER_PATH) return serveScript(res, shooterSource);
		const headers: http.IncomingHttpHeaders = {
			...req.headers,
			host: upstream.host,
			'accept-encoding': 'gzip, deflate, br'
		};
		if (typeof headers.origin === 'string') headers.origin = upstream.origin;
		delete headers.referer;
		// What the connector says of a relayed request (who, from where) is not the app's to see.
		for (const name of Object.keys(headers))
			if (name.startsWith('x-wheelhouse-')) delete headers[name];
		const out = http.request(
			{
				hostname: upstream.hostname,
				port: upstream.port,
				path: req.url,
				method: req.method,
				headers
			},
			(r) => {
				const h = passedHeaders(r.headers, upstream, proxy.origin);
				if (!String(r.headers['content-type'] ?? '').includes('text/html')) {
					res.writeHead(r.statusCode ?? 200, h);
					r.pipe(res);
					return;
				}
				const chunks: Buffer[] = [];
				let size = 0;
				r.on('data', (c: Buffer) => {
					size += c.length;
					if (size <= HTML_MAX_BYTES) chunks.push(c);
				});
				r.on('end', async () => {
					try {
						if (size > HTML_MAX_BYTES) throw new Error('too large');
						const html = await decoded(Buffer.concat(chunks), r.headers['content-encoding']);
						const body = Buffer.from(injectRecorder(html.toString('utf8')));
						delete h['content-encoding'];
						delete h['transfer-encoding'];
						h['content-length'] = body.length;
						res.writeHead(r.statusCode ?? 200, h);
						res.end(body);
					} catch {
						res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' });
						res.end('Wheelhouse could not read this page to record it.');
					}
				});
			}
		);
		out.on('error', () => {
			if (res.headersSent) return res.destroy();
			res.writeHead(502, { 'content-type': 'text/html; charset=utf-8' });
			res.end(
				injectRecorder(
					'<!doctype html><html><head><title>Preview stopped</title></head><body style="font:15px system-ui;padding:40px;color:#555">The preview did not answer.</body></html>'
				)
			);
		});
		req.pipe(out);
	});
	// WebSockets (a dev server's live reload) go straight through.
	server.on('upgrade', (req, socket, head) => {
		proxy.last = Date.now();
		const up = net.connect(Number(upstream.port) || 80, upstream.hostname, () => {
			const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
			for (let i = 0; i < req.rawHeaders.length; i += 2) {
				const name = req.rawHeaders[i];
				lines.push(
					`${name}: ${name.toLowerCase() === 'host' ? upstream.host : req.rawHeaders[i + 1]}`
				);
			}
			up.write(lines.join('\r\n') + '\r\n\r\n');
			if (head.length) up.write(head);
			up.pipe(socket);
			socket.pipe(up);
		});
		up.on('error', () => socket.destroy());
		socket.on('error', () => up.destroy());
	});
	return new Promise((resolve, reject) => {
		// A fleet review's copy comes back on the port Fleetyard knows, when that port is free.
		const port = review?.fleet ? (fleetPorts.get(review.task) ?? 0) : 0;
		server.once('error', (e: NodeJS.ErrnoException) => {
			if (port && e.code === 'EADDRINUSE') {
				server.once('error', reject);
				server.listen(0, '127.0.0.1');
			} else reject(e);
		});
		server.listen(port, '127.0.0.1', () => {
			const address = server.address() as net.AddressInfo;
			proxy.origin = `http://127.0.0.1:${address.port}`;
			const fleet = review?.fleet ? review.task : undefined;
			if (fleet) reviewPorts.set(fleet, (reviewPorts.get(fleet) ?? new Set()).add(address.port));
			server.once('close', () => reviewPorts.get(fleet ?? '')?.delete(address.port));
			if (fleet) fleetPorts.set(fleet, address.port);
			const idle = setInterval(() => {
				// A fleet review's copy stays while the review is open: it is closed with it.
				if (fleet || Date.now() - proxy.last < IDLE_MS) return;
				clearInterval(idle);
				server.close();
				server.closeAllConnections();
				proxies.delete(key);
			}, 60_000);
			idle.unref();
			resolve(proxy);
		});
	});
}

/**
 * The address of the recorded copy of a loopback preview, for Wheelhouse
 * served at `parentOrigin`: the preview's own path on the proxy's origin. With
 * `review`, the copy is for that task's review, and its recorder draws the
 * review's panel on the page. Refused for anything not on this machine.
 */
export async function recordedPreview(
	previewUrl: string,
	parentOrigin: string,
	review: ReviewFor | null = null
): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
	const target = loopbackPreview(previewUrl);
	if (!target.ok) return { ok: false, error: target.reason };
	const upstream = new URL(target.url);
	const parent = URL.parse(parentOrigin);
	if (!parent || !['127.0.0.1', 'localhost', '[::1]'].includes(parent.hostname)) {
		return {
			ok: false,
			error: 'Live review works only when Wheelhouse is opened on this computer.'
		};
	}
	const key = `${upstream.origin} ${parent.origin} ${review?.task ?? ''}`;
	let p = proxies.get(key);
	if (!p) {
		p = start(upstream, parent.origin, review, key);
		proxies.set(key, p);
		p.catch(() => proxies.delete(key));
	}
	try {
		const proxy = await p;
		proxy.last = Date.now();
		if (review) proxy.back = review.back;
		return { ok: true, url: proxy.origin + upstream.pathname + upstream.search + upstream.hash };
	} catch {
		return { ok: false, error: 'Wheelhouse could not open a port to record the preview.' };
	}
}

/**
 * A task's recording copy of its preview for the fleet (lib/fleetreview.ts): one
 * for the task's open review, for every reviewer, whose recorder frames the panel
 * from each reviewer's own relay host. It listens on `port` when given and free
 * (the port Fleetyard's grant names, after a restart), and stays until the review
 * closes.
 */
export async function fleetReviewProxy(
	previewUrl: string,
	task: { id: string; title: string },
	port: number | null = null
): Promise<{ ok: true; port: number; url: string } | { ok: false; error: string }> {
	const target = loopbackPreview(previewUrl);
	if (!target.ok) return { ok: false, error: target.reason };
	const upstream = new URL(target.url);
	const key = `fleet ${task.id}`;
	if (port && !fleetPorts.has(task.id)) fleetPorts.set(task.id, port);
	let p = proxies.get(key);
	if (!p) {
		const review: ReviewFor = {
			task: task.id,
			title: task.title,
			preview: previewUrl,
			back: '/',
			fleet: { review: '', away: null }
		};
		p = start(upstream, '', review, key);
		proxies.set(key, p);
		p.catch(() => proxies.delete(key));
	}
	try {
		const proxy = await p;
		const at = Number(new URL(proxy.origin).port);
		return { ok: true, port: at, url: proxy.origin + upstream.pathname + upstream.search };
	} catch {
		return { ok: false, error: 'Wheelhouse could not open a port to share the preview.' };
	}
}

/** Close a task's fleet review copy: its reviewers can reach nothing of it any more. */
export async function closeFleetReviewProxy(task: string): Promise<void> {
	const key = `fleet ${task}`;
	const p = proxies.get(key);
	proxies.delete(key);
	fleetPorts.delete(task);
	const proxy = await p?.catch(() => null);
	if (!proxy) return;
	proxy.server.closeAllConnections();
	await new Promise<void>((r) => proxy.server.close(() => r()));
}

/** Close every proxy (tests, and shutdown). */
export async function closeRecordedPreviews(): Promise<void> {
	const all = [...proxies.values()];
	proxies.clear();
	reviewPorts.clear();
	fleetPorts.clear();
	for (const p of all) {
		const proxy = await p.catch(() => null);
		if (!proxy) continue;
		proxy.server.closeAllConnections();
		await new Promise<void>((r) => proxy.server.close(() => r()));
	}
}
