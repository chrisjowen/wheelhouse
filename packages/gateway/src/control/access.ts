// Contacting us about Fleetyard from the public pages (design.md, "The homepage"): the one thing
// anyone can write without signing in, so it is checked, capped per address, with a high ceiling overall.
import { HOUR } from '../store.js';

export const NOTE_MAX = 500;
export const NAME_MAX = 80;

/** GitHub's own rule for a login: letters, digits and single hyphens between them, up to 39. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/;
/** An address mail can be sent to, near enough: something@domain.tld, no spaces or angle brackets. */
const EMAIL = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[A-Za-z]{2,}$/;

export interface AccessForm {
	contact: string;
	note: string;
	/** Who is writing, if they say; kept at the front of the note. */
	name?: string;
}

export type CheckedRequest = { kind: 'github' | 'email'; contact: string; note: string };

/** The form's fields, trimmed, for showing it again. */
export function accessForm(body: Record<string, unknown>): AccessForm {
	return { contact: String(body.contact ?? '').trim().slice(0, 254), note: String(body.note ?? '').trim(), name: String(body.name ?? '').trim() };
}

/** A request to keep, or the sentence that says what to fix. */
export function checkRequest(form: AccessForm): CheckedRequest | string {
	const { contact, name = '' } = form;
	if (!contact) return 'Enter your GitHub username or your email address.';
	if (form.note.length > NOTE_MAX) return `Keep the note to ${NOTE_MAX} characters.`;
	if (/[\u0000-\u001f\u007f]/.test(form.note.replace(/[\r\n\t]/g, ''))) return 'The note has characters it cannot keep.';
	if (name.length > NAME_MAX) return `Keep the name to ${NAME_MAX} characters.`;
	if (/[\u0000-\u001f\u007f]/.test(name)) return 'The name has characters it cannot keep.';
	const note = name ? (form.note ? `${name}: ${form.note}` : name) : form.note;
	if (contact.includes('@') && !contact.startsWith('@')) {
		return EMAIL.test(contact) ? { kind: 'email', contact, note } : 'That email address does not look right.';
	}
	const login = contact.replace(/^@/, '');
	return GITHUB_LOGIN.test(login) ? { kind: 'github', contact: login, note } : 'That is not a GitHub username: letters, digits and single hyphens, up to 39.';
}

/** How many requests one address may make in a window, and the ceiling for everyone together. */
export interface AccessLimits {
	perIp: number;
	windowMs: number;
	ceiling: number;
	ceilingMs: number;
	/** What is counted, for the warning when the ceiling is hit. */
	what?: string;
}

export const ACCESS_LIMITS: AccessLimits = { perIp: 5, windowMs: HOUR, ceiling: 1000, ceilingMs: 24 * HOUR, what: 'requests for an invite' };

/** Accounts made by open sign-up (design.md, "Accounts and sign-in"): a few a day from one address, and a daily ceiling for everyone. */
export const SIGNUP_LIMITS: AccessLimits = { perIp: 5, windowMs: 24 * HOUR, ceiling: 1000, ceilingMs: 24 * HOUR, what: 'accounts made by open sign-up' };

/** Counts what it is told per address and overall, in memory; says so loudly when the ceiling is hit. */
export class AccessLimiter {
	private byIp = new Map<string, number[]>();
	private all: number[] = [];

	constructor(
		readonly limits: AccessLimits = ACCESS_LIMITS,
		private now: () => number = Date.now
	) {}

	/** Seconds until this address may ask again, or 0 when it may now. */
	wait(ip: string): number {
		const now = this.now();
		this.all = this.all.filter((t) => t > now - this.limits.ceilingMs);
		const mine = (this.byIp.get(ip) ?? []).filter((t) => t > now - this.limits.windowMs);
		if (mine.length) this.byIp.set(ip, mine);
		else this.byIp.delete(ip);
		const until = (first: number, windowMs: number) => Math.max(1, Math.ceil((first + windowMs - now) / 1000));
		if (mine.length >= this.limits.perIp) return until(mine[0]!, this.limits.windowMs);
		if (this.all.length >= this.limits.ceiling) return until(this.all[0]!, this.limits.ceilingMs);
		return 0;
	}

	note(ip: string) {
		const now = this.now();
		this.all.push(now);
		this.byIp.set(ip, [...(this.byIp.get(ip) ?? []), now]);
		if (this.all.length === this.limits.ceiling) {
			console.warn(`access: ${this.limits.ceiling} ${this.limits.what ?? 'requests'} in ${this.limits.ceilingMs / HOUR} h; refusing more until the oldest ages out`);
		}
	}

	/** Forgets addresses with nothing in the window; run periodically. */
	sweep() {
		const now = this.now();
		for (const [ip, ts] of this.byIp) if (ts.at(-1)! <= now - this.limits.windowMs) this.byIp.delete(ip);
		this.all = this.all.filter((t) => t > now - this.limits.ceilingMs);
	}
}
