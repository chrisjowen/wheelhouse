// Relay hosts: <label>.<domain> serves the machine's Wheelhouse and <label>-p<N>.<domain> its
// preview on local port N. Each host has its own __Host- cookie (design.md, "Sessions").
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { controlOrigin, previewOriginTemplate, relayOrigin, type Config } from '../config.js';
import { isE2EEnvelope } from '../e2e.js';
import { LIMITS, headerPairs, safeNext, type RelayContext, type Target } from '../protocol.js';
import { CONTROL_IDLE, RELAY_IDLE, hashToken, newToken, type RelaySession, type Rotating, type Store } from '../store.js';
import type { Hub } from './hub.js';
import type { UsageMetrics } from '../usage-metrics.js';
import { forwardableHeaders, relayE2EHttp, relayE2EWebSocket, relayHttp, relayWebSocket, type Meter } from './streams.js';

export { safeNext };

export const RELAY_COOKIE = '__Host-whc_relay';
export const TICKET_TTL_MS = 60_000;
const VALIDITY_CACHE_MS = 5_000;
const FLUSH_MS = 15_000;

interface Ticket {
	sessionId: string;
	label: string;
	port: number;
	next: string;
	expires: number;
}

interface Activity {
	lastAt: number;
	requests: number;
	sockets: number;
	bytesIn: number;
	bytesOut: number;
}

interface Valid {
	session: RelaySession;
	userName: string;
	/** The port the cookie was entered for, and its row (for rotating it). */
	port: number;
	entry: Rotating;
}

async function readLimitedBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
		size += part.length;
		if (size > maxBytes) throw new Error('request too large');
		chunks.push(part);
	}
	return Buffer.concat(chunks);
}

export function parseCookies(header: string | undefined): Map<string, string> {
	const out = new Map<string, string>();
	if (!header) return out;
	for (const part of header.split(';')) {
		const i = part.indexOf('=');
		if (i < 0) continue;
		const k = part.slice(0, i).trim();
		if (!out.has(k)) out.set(k, part.slice(i + 1).trim());
	}
	return out;
}

interface Grant {
	/** relay session id */
	s: string;
	/** preview host, <label>-p<N> */
	h: string;
	/** where to go after entering */
	n: string;
	/** expiry, ms */
	e: number;
	/** nonce */
	r: string;
}

export class Relay {
	/** Single-use tickets that "Open machine" hands to the app host. */
	private tickets = new Map<string, Ticket>();
	/** Preview grants are signed (design.md, "Entering a preview host"); their nonces are single use. */
	private grantKey: Buffer;
	private usedNonces = new Map<string, number>();
	private cache = new Map<string, { at: number; valid: Valid | null }>();
	private activity = new Map<string, Activity>();
	private flushTimer: NodeJS.Timeout;
	/** The gateway's own pages also render inside the installed app's frame (design.md, "Installed app"). */
	private pageCsp: string;

	constructor(
		private config: Config,
		private store: Store,
		private hub: Hub,
		grantKey?: Buffer,
		private allowSealedRelay?: (userId: string) => Promise<boolean>,
		private usageMetrics?: UsageMetrics
	) {
		this.grantKey = grantKey ?? crypto.randomBytes(32);
		this.pageCsp = `default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'self' ${controlOrigin(config)}; base-uri 'none'; form-action 'none'`;
		this.flushTimer = setInterval(() => void this.flush(), FLUSH_MS);
		this.flushTimer.unref();
	}

	/** Mints the single-use ticket that "Open machine" redirects to. Returns the entry URL. */
	mintTicket(session: RelaySession, port: number, next: string): string {
		const token = newToken();
		this.tickets.set(hashToken(token), {
			sessionId: session.id,
			label: session.label,
			port,
			next: safeNext(next),
			expires: Date.now() + TICKET_TTL_MS
		});
		this.sweepTickets();
		return `${relayOrigin(this.config, session.label, port || undefined)}/__whc/enter?ticket=${token}`;
	}

	private sweepTickets() {
		const now = Date.now();
		for (const [k, t] of this.tickets) if (t.expires < now) this.tickets.delete(k);
		for (const [k, e] of this.usedNonces) if (e < now) this.usedNonces.delete(k);
	}

	private mac(payload: string): string {
		return crypto.createHmac('sha256', this.grantKey).update(payload).digest('base64url');
	}

	/** A preview grant for one preview host of a live relay session. */
	mintGrant(session: RelaySession, port: number, next: string): string {
		const grant: Grant = {
			s: session.id,
			h: `${session.label}-p${port}`,
			n: next,
			e: Date.now() + TICKET_TTL_MS,
			r: crypto.randomBytes(16).toString('base64url')
		};
		const payload = Buffer.from(JSON.stringify(grant)).toString('base64url');
		this.sweepTickets();
		return `${payload}.${this.mac(payload)}`;
	}

	/** Checks a grant's signature, host, next and expiry, and spends its nonce. */
	private takeGrant(token: string, label: string, port: number, next: string | null): Grant | undefined {
		const [payload, mac] = token.split('.');
		if (!payload || !mac) return undefined;
		const want = Buffer.from(this.mac(payload));
		const got = Buffer.from(mac);
		if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return undefined;
		let g: Grant;
		try {
			g = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
		} catch {
			return undefined;
		}
		if (g.h !== `${label}-p${port}` || g.n !== next || safeNext(next) !== next || g.e < Date.now()) return undefined;
		if (this.usedNonces.has(g.r)) return undefined;
		this.usedNonces.set(g.r, g.e);
		return g;
	}

	private takeTicket(token: string, label: string, port: number): Ticket | undefined {
		const key = hashToken(token);
		const t = this.tickets.get(key);
		this.tickets.delete(key);
		if (!t || t.expires < Date.now() || t.label !== label || t.port !== port) return undefined;
		return t;
	}

	/** Drops cached validity, after anything ends or is revoked. */
	invalidate() {
		this.cache.clear();
	}

	/** Ends relay sessions and their streams, and audits each. */
	async endSessions(
		where: Parameters<Store['endRelaySessions']>[0],
		reason: string,
		ip = ''
	): Promise<number> {
		await this.flush();
		const ended = await this.store.endRelaySessions(where, reason);
		this.invalidate();
		for (const s of ended) {
			this.hub.link(s.device_id)?.endSession(s.id);
			this.activity.delete(s.id);
			await this.store.audit('relay.ended', {
				userId: s.user_id,
				deviceId: s.device_id,
				ip,
				detail: {
					session: s.id,
					reason,
					seconds: Math.round((Date.now() - s.created_at) / 1000),
					requests: s.requests,
					sockets: s.sockets,
					bytesIn: s.bytes_in,
					bytesOut: s.bytes_out
				}
			});
		}
		return ended.length;
	}

	/** Ends sessions that have expired or gone idle, or whose control session went idle; run periodically. */
	async sweep(): Promise<void> {
		await this.flush();
		const now = Date.now();
		const live = await this.store.db.query<RelaySession>(
			`select r.* from relay_sessions r join sessions s on s.id = r.control_session_id
			 where r.ended_at is null and (r.expires_at <= $1 or r.last_seen_at <= $2 or s.last_seen_at <= $3)`,
			[now, now - RELAY_IDLE, now - CONTROL_IDLE]
		);
		for (const s of live) {
			const reason = s.expires_at <= now ? 'expired' : s.last_seen_at <= now - RELAY_IDLE ? 'idle' : 'control_session_idle';
			await this.endSessions({ id: s.id }, reason);
		}
	}

	private meter(sessionId: string, kind: 'request' | 'socket'): Meter {
		const a = this.activity.get(sessionId) ?? { lastAt: 0, requests: 0, sockets: 0, bytesIn: 0, bytesOut: 0 };
		this.activity.set(sessionId, a);
		a.lastAt = Date.now();
		if (kind === 'request') a.requests++;
		return {
			bytesIn: (n) => {
				a.bytesIn += n;
				a.lastAt = Date.now();
				this.usageMetrics?.relayBytesIn(n);
			},
			bytesOut: (n) => {
				a.bytesOut += n;
				a.lastAt = Date.now();
				this.usageMetrics?.relayBytesOut(n);
			}
		};
	}

	async flush(): Promise<void> {
		const pending = [...this.activity];
		for (const [id, a] of pending) {
			if (!a.requests && !a.sockets && !a.bytesIn && !a.bytesOut && !a.lastAt) continue;
			const delta = { requests: a.requests, sockets: a.sockets, bytesIn: a.bytesIn, bytesOut: a.bytesOut };
			a.requests = a.sockets = a.bytesIn = a.bytesOut = 0;
			a.lastAt = 0;
			await this.store.touchRelaySession(id, delta).catch(() => {});
		}
	}

	private async validate(token: string | undefined, label: string, port: number): Promise<Valid | null> {
		if (!token) return null;
		const key = hashToken(token);
		const hit = this.cache.get(key);
		let valid: Valid | null;
		if (hit && Date.now() - hit.at < VALIDITY_CACHE_MS) valid = hit.valid;
		else {
			const row = await this.store.lookupRelayEntry(token);
			valid = null;
			if (
				row &&
				!row.ended_at &&
				row.expires_at > Date.now() &&
				!row.cs_ended_at &&
				row.cs_expires_at > Date.now() &&
				Date.now() - row.cs_last_seen_at < CONTROL_IDLE &&
				!row.u_disabled &&
				!row.d_revoked_at
			) {
				valid = { session: row, userName: row.u_name, port: row.entry_port, entry: row.entry };
			}
			this.cache.set(key, { at: Date.now(), valid });
		}
		if (!valid) return null;
		if (valid.session.label !== label || valid.port !== port) return null;
		const lastAt = Math.max(valid.session.last_seen_at, this.activity.get(valid.session.id)?.lastAt ?? 0);
		if (Date.now() - lastAt > RELAY_IDLE) return null;
		return valid;
	}

	/** The Set-Cookie for a relay cookie this request rotated (design.md, "Sessions"), if it did. */
	private async rotated(valid: Valid, token: string): Promise<string | undefined> {
		const fresh = await this.store.rotateRelayEntry(valid.entry, token);
		if (!fresh) return undefined;
		this.cache.delete(hashToken(token));
		return this.cookie(fresh, valid.session.expires_at - Date.now());
	}

	/**
	 * Where "Sign in again" goes for this relay host (design.md, "Coming back to a session"): the
	 * control plane opens the same machine again and returns to `next`, a path on the app host.
	 */
	private resumeUrl(label: string, next = '/'): string {
		return `${controlOrigin(this.config)}/resume/${label}${next === '/' ? '' : `?next=${encodeURIComponent(next)}`}`;
	}

	private context(s: RelaySession, userName: string): RelayContext {
		return {
			sessionId: s.id,
			user: { id: s.user_id, name: userName },
			origin: relayOrigin(this.config, s.label),
			previewOrigin: previewOriginTemplate(this.config, s.label)
		};
	}

	/** `refresh`: seconds until the page loads `refreshTo` (or itself) again. */
	private page(
		res: ServerResponse,
		status: number,
		title: string,
		body: string,
		opts: { headers?: Record<string, string>; refresh?: number; refreshTo?: string } = {}
	) {
		res.writeHead(status, {
			'content-type': 'text/html; charset=utf-8',
			'cache-control': 'no-store',
			'content-security-policy': this.pageCsp,
			'x-content-type-options': 'nosniff',
			'referrer-policy': 'no-referrer',
			...opts.headers
		});
		const refresh = opts.refresh === undefined ? '' : `<meta http-equiv="refresh" content="${opts.refresh}${opts.refreshTo ? `;url=${opts.refreshTo}` : ''}">`;
		res.end(
			`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${refresh}<title>${title}</title>` +
				`<style>body{font:16px/1.5 system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#1d2433}a{color:#2456d6}` +
				`.button{display:inline-block;padding:.5rem 1rem;border-radius:.5rem;background:#2456d6;color:#fff;text-decoration:none}</style>` +
				`<h1 style="font-size:1.3rem">${title}</h1><p>${body}</p>`
		);
	}

	/**
	 * The relay session is over (design.md, "Coming back to a session"). "Sign in again" opens the same
	 * machine again and comes back to `next`. A page loaded in its own tab goes there by itself; inside
	 * the installed app's frame it takes a press, which navigates the whole app. Every answer says
	 * `x-whc-session: ended`, so the page's own script can tell this from the machine refusing it.
	 */
	private ended(req: IncomingMessage, res: ServerResponse, label: string, port: number, next: string, status = 401) {
		const resume = this.resumeUrl(label, port ? '/' : next);
		const top = req.method === 'GET' && req.headers['sec-fetch-dest'] === 'document';
		this.page(
			res,
			status,
			'This session has ended',
			`<a class="button" href="${resume}" target="_top">Sign in again</a></p>` +
				`<p>It opens this machine again and comes back here. Or open it from <a href="${controlOrigin(this.config)}/machines" target="_top">My machines</a>.`,
			{ headers: { 'x-whc-session': 'ended' }, ...(top ? { refresh: 0, refreshTo: resume } : {}) }
		);
	}

	private async mtlsOwnerMatches(req: IncomingMessage, userId: string): Promise<boolean> {
		const identity = req as IncomingMessage & { mtlsDeviceId?: string; mtlsRole?: string };
		if (!identity.mtlsDeviceId) return true;
		if (identity.mtlsRole !== 'wheelhouse-client') return false;
		const device = await this.store.getDevice(identity.mtlsDeviceId);
		return !!device && !device.revoked_at && device.user_id === userId;
	}

	private cookie(token: string, maxAgeMs: number): string {
		return `${RELAY_COOKIE}=${token}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${Math.max(1, Math.floor(maxAgeMs / 1000))}`;
	}

	async handleRequest(req: IncomingMessage, res: ServerResponse, label: string, port: number, ip: string) {
		const url = new URL(req.url ?? '/', 'http://relay');
		const own = relayOrigin(this.config, label, port || undefined);

		if (url.pathname === '/__whc/enter') {
			if (req.method !== 'GET') return this.page(res, 405, 'Not allowed', '');
			let sessionId: string | undefined;
			let next = '/';
			const grant = url.searchParams.get('grant');
			if (grant !== null) {
				const g = port ? this.takeGrant(grant, label, port, url.searchParams.get('next')) : undefined;
				if (!g) return this.page(res, 403, 'Preview link not valid', 'Open the preview again from Wheelhouse.');
				sessionId = g.s;
				next = g.n;
			} else {
				const ticket = this.takeTicket(url.searchParams.get('ticket') ?? '', label, port);
				if (!ticket) return this.ended(req, res, label, port, '/');
				sessionId = ticket.sessionId;
				next = ticket.next;
			}
			const session = await this.store.getRelaySession(sessionId);
			if (!session || session.label !== label || session.ended_at || session.expires_at <= Date.now()) {
				return this.ended(req, res, label, port, '/', grant !== null ? 403 : 401);
			}
			if (!(await this.mtlsOwnerMatches(req, session.user_id))) return this.ended(req, res, label, port, '/');
			const cookie = await this.store.addRelayEntry(session.id, port);
			res.setHeader('set-cookie', this.cookie(cookie, session.expires_at - Date.now()));
			await this.store.audit('relay.entered', {
				userId: session.user_id,
				deviceId: session.device_id,
				ip,
				detail: { session: session.id, host: port ? `preview:${port}` : 'app' }
			});
			res.writeHead(302, { location: safeNext(next), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
			return res.end();
		}

		const token = parseCookies(req.headers.cookie).get(RELAY_COOKIE);
		const valid = await this.validate(token, label, port);
		if (valid && !(await this.mtlsOwnerMatches(req, valid.session.user_id))) return this.ended(req, res, label, port, '/');

		// The app host mints a preview grant for a preview host of the same live session
		// (design.md: entering a preview needs the relay session, not a new step-up).
		if (url.pathname === '/__whc/preview' && port === 0) {
			if (req.method !== 'GET') return this.page(res, 405, 'Not allowed', '');
			const rawPort = url.searchParams.get('port') ?? '';
			const p = /^\d{1,5}$/.test(rawPort) ? Number(rawPort) : NaN;
			const next = url.searchParams.get('next') ?? '/';
			if (!(p >= 1 && p <= 65535) || safeNext(next) !== next) return this.page(res, 400, 'Bad preview link', '');
			if (!valid) return this.ended(req, res, label, port, '/', 403);
			const grant = this.mintGrant(valid.session, p, next);
			const location = `${relayOrigin(this.config, label, p)}/__whc/enter?grant=${grant}&next=${encodeURIComponent(next)}`;
			res.writeHead(302, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
			return res.end();
		}

		// Coming back to a session (design.md): where the page's own script sends the browser when its
		// session has ended, and what it asks to tell that from the machine being offline.
		if (url.pathname === '/__whc/resume') {
			if (req.method !== 'GET') return this.page(res, 405, 'Not allowed', '');
			const next = safeNext(url.searchParams.get('next') ?? '/');
			if (!valid) return this.ended(req, res, label, port, next);
			res.writeHead(302, { location: next, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
			return res.end();
		}
		if (url.pathname === '/__whc/session') {
			if (req.method !== 'GET') return this.page(res, 405, 'Not allowed', '');
			const body = valid
				? { live: true, machine: this.hub.link(valid.session.device_id) ? 'online' : 'offline', expiresAt: valid.session.expires_at }
				: { live: false };
			res.writeHead(200, {
				'content-type': 'application/json',
				'cache-control': 'no-store',
				'x-content-type-options': 'nosniff',
				...(valid ? {} : { 'x-whc-session': 'ended' })
			});
			return res.end(JSON.stringify({ ...body, resume: this.resumeUrl(label) }));
		}

		if (url.pathname === '/__whc/e2e/http') {
			if (url.search) return this.page(res, 400, 'Bad request', '');
			if (req.method !== 'POST') return this.page(res, 405, 'Not allowed', '');
			if (!valid) return this.ended(req, res, label, port, '/');
			if (this.allowSealedRelay && !(await this.allowSealedRelay(valid.session.user_id))) return this.page(res, 403, 'Sealed remotes unavailable', '');
			if (req.headers.origin !== own) return this.page(res, 403, 'Refused', 'Cross-origin request refused.');
			if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/vnd.wheelhouse.e2e+json')) return this.page(res, 415, 'Unsupported media type', '');
			let raw: Buffer;
			try {
				raw = await readLimitedBody(req, 45 * 1024 * 1024);
			} catch {
				return this.page(res, 413, 'Too large', '');
			}
			let packet: Record<string, unknown>;
			try {
				packet = JSON.parse(raw.toString('utf8'));
			} catch {
				return this.page(res, 400, 'Bad request', '');
			}
			if (!packet || typeof packet !== 'object' || Array.isArray(packet) || Object.keys(packet).length !== 2 || !Object.hasOwn(packet, 'streamId') || !Object.hasOwn(packet, 'envelope') || typeof packet.streamId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(packet.streamId) || !isE2EEnvelope(packet.envelope)) {
				return this.page(res, 400, 'Bad request', '');
			}
			const link = this.hub.link(valid.session.device_id);
			if (!link) return this.page(res, 502, 'The machine is offline', 'Its connector is not connected right now.');
			if (link.protocol < 3 || !link.encryptionKey || link.encryptionKey.keyId !== packet.envelope.keyId || !link.features.includes('e2e')) {
				return this.page(res, 409, 'E2E protocol unavailable', 'Reconnect a protocol-v3 Wheelhouse connector and refresh the trusted target key.');
			}
			const meter = this.meter(valid.session.id, 'request');
			meter.bytesIn(raw.length);
			return relayE2EHttp(link, res, {
				target: port ? { kind: 'port', port } : { kind: 'app' },
				streamId: packet.streamId,
				envelope: packet.envelope,
				relay: this.context(valid.session, valid.userName),
				meter
			});
		}

		// Everything under /__whc/ belongs to the gateway and is never relayed (protocol.md §6.3).
		if (url.pathname.startsWith('/__whc/')) return this.page(res, 404, 'Not found', '');

		if (!valid) {
			if (port && req.method === 'GET') {
				// A preview host without its cookie yet: get a grant from the app host.
				const next = safeNext(req.url);
				const location = `${relayOrigin(this.config, label)}/__whc/preview?port=${port}&next=${encodeURIComponent(next)}`;
				res.writeHead(302, { location, 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' });
				return res.end();
			}
			return this.ended(req, res, label, port, safeNext(req.url));
		}

		// CSRF (design.md, "CSRF"): unsafe methods need our own Origin, or no Origin and no
		// cross-site Sec-Fetch-Site.
		const origin = req.headers.origin;
		const safeMethod = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
		if (!safeMethod) {
			const fetchSite = req.headers['sec-fetch-site'];
			if (origin !== undefined ? origin !== own : fetchSite !== undefined && fetchSite !== 'same-origin') {
				return this.page(res, 403, 'Refused', 'Cross-origin request refused.');
			}
		}
		if ((req.url ?? '/').length > LIMITS.maxPath) return this.page(res, 414, 'Too long', '');

		const link = this.hub.link(valid.session.device_id);
		if (!link) {
			return this.page(res, 502, 'The machine is offline', 'Its connector is not connected right now. This page tries again by itself and works once it reconnects.', {
				refresh: req.method === 'GET' ? 5 : undefined
			});
		}
		if (link.protocol >= 3) return this.page(res, 426, 'Trusted Wheelhouse client required', 'This machine requires the protocol-v3 sealed relay. Use the installed Wheelhouse client; gateway-served browser code is not trusted for E2E sessions.');

		const headers = headerPairs(req.rawHeaders);
		const target: Target = port ? { kind: 'port', port } : { kind: 'app' };
		relayHttp(link, req, res, {
			target,
			path: req.url ?? '/',
			headers: forwardableHeaders(headers),
			originChecked: origin !== undefined && origin === own,
			relay: this.context(valid.session, valid.userName),
			meter: this.meter(valid.session.id, 'request'),
			cookie: await this.rotated(valid, token!)
		});
	}

	async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, label: string, port: number) {
		const reject = (status: number, text: string) =>
			socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
		if ((req.url ?? '/').length > LIMITS.maxPath) return reject(414, 'URI Too Long');
		const upgradeUrl = new URL(req.url ?? '/', 'http://relay');
		const pathname = upgradeUrl.pathname;
		const own = relayOrigin(this.config, label, port || undefined);
		if (req.headers.origin !== own) return reject(403, 'Forbidden');
		const valid = await this.validate(parseCookies(req.headers.cookie).get(RELAY_COOKIE), label, port);
		if (!valid || !(await this.mtlsOwnerMatches(req, valid.session.user_id))) {
			return socket.end('HTTP/1.1 401 Unauthorized\r\nX-Whc-Session: ended\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
		}
		const link = this.hub.link(valid.session.device_id);
		if (!link) return reject(502, 'Bad Gateway');
		if (pathname === '/__whc/e2e/ws') {
			if (upgradeUrl.search) return reject(400, 'Bad Request');
			if (this.allowSealedRelay && !(await this.allowSealedRelay(valid.session.user_id))) return reject(403, 'Forbidden');
			if (link.protocol < 3 || !link.encryptionKey || !link.features.includes('e2e')) return reject(409, 'E2E protocol unavailable');
			return relayE2EWebSocket(link, req, socket, head, {
				target: port ? { kind: 'port', port } : { kind: 'app' },
				relay: this.context(valid.session, valid.userName),
				meter: this.meter(valid.session.id, 'socket')
			});
		}
		if (pathname.startsWith('/__whc/')) return reject(404, 'Not Found');
		if (link.protocol >= 3) return reject(426, 'Trusted Wheelhouse client required');
		const protocols = (req.headers['sec-websocket-protocol'] ?? '')
			.split(',')
			.map((p) => p.trim())
			.filter(Boolean);
		const meter = this.meter(valid.session.id, 'request');
		relayWebSocket(link, req, socket, head, {
			target: port ? { kind: 'port', port } : { kind: 'app' },
			path: req.url ?? '/',
			headers: forwardableHeaders(headerPairs(req.rawHeaders), { websocket: true }),
			protocols,
			relay: this.context(valid.session, valid.userName),
			meter,
			onOpen: () => {
				const a = this.activity.get(valid.session.id);
				if (a) a.sockets++;
			}
		});
	}

	close() {
		clearInterval(this.flushTimer);
	}
}

