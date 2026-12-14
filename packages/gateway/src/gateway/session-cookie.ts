import crypto from 'node:crypto';

const MAX_REVOKED_SESSIONS = 10_000;

interface SessionPayload {
	sub: string;
	sid: string;
	exp: number;
}

function parseCookies(header: string | undefined): Map<string, string> {
	const cookies = new Map<string, string>();
	for (const part of (header ?? '').split(';')) {
		const at = part.indexOf('=');
		if (at > 0) cookies.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
	}
	return cookies;
}

/** A cookie's value from a request's Cookie header. */
export function requestCookie(request: Request, name: string): string | undefined {
	return parseCookies(request.headers.get('cookie') ?? undefined).get(name);
}

/**
 * The headless Gateway's own sign-in sessions: an HMAC-signed cookie naming the subject and a
 * session id, with a key made at start-up (so a restart signs everyone out) and revocation by
 * session id until the cookie would have expired anyway.
 */
export class SessionCookies {
	private readonly key = crypto.randomBytes(32);
	private revoked = new Map<string, number>();

	constructor(
		readonly name: string,
		readonly ttlMs: number,
		/** Strict where sign-in stays on this origin; Lax where a provider's redirect leads back to it. */
		private readonly sameSite: 'Strict' | 'Lax' = 'Strict'
	) {}

	/** The live session a request's cookie names, if its signature and expiry check out and it was not revoked. */
	read(request: Request): { sub: string; sid: string } | undefined {
		const token = requestCookie(request, this.name);
		if (!token) return undefined;
		const dot = token.lastIndexOf('.');
		if (dot < 1) return undefined;
		const body = token.slice(0, dot);
		const supplied = Buffer.from(token.slice(dot + 1), 'base64url');
		const expected = crypto.createHmac('sha256', this.key).update(body).digest();
		if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) return undefined;
		try {
			const session = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as SessionPayload;
			if (typeof session.sub !== 'string' || !session.sub || typeof session.sid !== 'string' || !session.sid) return undefined;
			if (session.exp <= Date.now() || (this.revoked.get(session.sid) ?? 0) > Date.now()) return undefined;
			return { sub: session.sub, sid: session.sid };
		} catch {
			return undefined;
		}
	}

	issue(sub: string, sid: string, secure: boolean): string {
		const body = Buffer.from(JSON.stringify({ sub, sid, exp: Date.now() + this.ttlMs })).toString('base64url');
		const signature = crypto.createHmac('sha256', this.key).update(body).digest('base64url');
		return `${this.name}=${body}.${signature}; Path=/; HttpOnly; SameSite=${this.sameSite}; Max-Age=${Math.floor(this.ttlMs / 1000)}${secure ? '; Secure' : ''}`;
	}

	clear(secure: boolean): string {
		return `${this.name}=; Path=/; HttpOnly; SameSite=${this.sameSite}; Max-Age=0${secure ? '; Secure' : ''}`;
	}

	revoke(sid: string) {
		this.revoked.set(sid, Date.now() + this.ttlMs);
	}

	/** Forgets revocations of sessions that have expired by now, and the oldest beyond a cap. */
	trim() {
		const now = Date.now();
		for (const [sid, expires] of this.revoked) if (expires <= now) this.revoked.delete(sid);
		while (this.revoked.size > MAX_REVOKED_SESSIONS) this.revoked.delete(this.revoked.keys().next().value!);
	}
}
