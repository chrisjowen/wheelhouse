// Things a page does once, however often the browser sends or loads it again: a form that makes
// something (one-time form tokens), and a result shown once on the page a POST redirects to
// (flashes). Both live in memory, bound to the control session; the gateway runs as one replica
// (design.md, "Relay"), and a restart only costs a form sent again or a result not shown.
import crypto from 'node:crypto';

/** How long a form stays good to send: an admin page left open all day still works. */
export const FORM_TTL = 12 * 60 * 60_000;
/** How long a result waits for the page that shows it. */
export const FLASH_TTL = 10 * 60_000;
export const MAX_ONCE = 10_000;

interface Entry<T> {
	session: string;
	expires: number;
	value: T;
}

/** Entries of one lifetime, so insertion order is expiry order: puts drop from the front while expired or full. */
class Expiring<T> {
	private entries = new Map<string, Entry<T>>();

	constructor(
		private ttl: number,
		private now: () => number
	) {}

	put(session: string, value: T): string {
		const now = this.now();
		for (const [k, v] of this.entries) {
			if (v.expires >= now && this.entries.size < MAX_ONCE) break;
			this.entries.delete(k);
		}
		const id = crypto.randomBytes(18).toString('base64url');
		this.entries.set(id, { session, expires: now + this.ttl, value });
		return id;
	}

	get(id: string, session: string): Entry<T> | undefined {
		const e = this.entries.get(id);
		return e && e.session === session && e.expires >= this.now() ? e : undefined;
	}

	delete(id: string) {
		this.entries.delete(id);
	}
}

/**
 * One-time form tokens: each form that makes something carries one, and the first send with it
 * does the work. A send again with the same token (a double click, a reload, a back-and-resend)
 * gets the first one's result instead of making another.
 */
export class OnceForms<R> {
	private tokens: Expiring<{ result?: Promise<R> }>;

	constructor(now: () => number = Date.now) {
		this.tokens = new Expiring(FORM_TTL, now);
	}

	issue(session: string): string {
		return this.tokens.put(session, {});
	}

	/** Runs `work` for the first send with this token; undefined for a token that is unknown, expired or someone else's. */
	run(token: unknown, session: string, work: () => Promise<R>): Promise<R> | undefined {
		const e = typeof token === 'string' ? this.tokens.get(token, session) : undefined;
		if (!e) return undefined;
		// Claimed before the first await, so a send that arrives while the first is working waits for it.
		if (!e.value.result) {
			e.value.result = work();
			// A failure leaves the form good to send again.
			e.value.result.catch(() => (e.value.result = undefined));
		}
		return e.value.result;
	}
}

/** Results shown once, on the plain page a POST redirects to: a reload or a later visit shows nothing. */
export class Flashes<T> {
	private flashes: Expiring<T>;

	constructor(now: () => number = Date.now) {
		this.flashes = new Expiring(FLASH_TTL, now);
	}

	put(session: string, value: T): string {
		return this.flashes.put(session, value);
	}

	take(id: string | null, session: string): T | undefined {
		const e = id ? this.flashes.get(id, session) : undefined;
		if (!e) return undefined;
		this.flashes.delete(id!);
		return e.value;
	}
}
