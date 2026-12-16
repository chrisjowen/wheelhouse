import {
	assertionProblem,
	newChallenge,
	parsePasskeys,
	type ChallengePurpose,
	type PinnedPasskey
} from './passkeys';
import { MAX_GRANT_MS, MAX_GRANTS, screenId, screenName, type ScreenGrant } from './screens';

/**
 * Which relay sessions this machine serves (§6.6 of the protocol, version 2).
 * A machine with pinned passkeys answers each session the gateway wants to
 * open with a fresh challenge, checks the captain's passkey signature over it
 * itself, and serves only a session it verified: for at most 30 days after it
 * was signed, while a stream of it was served in the last 12 hours, and not
 * after the session ends. Each challenge works once and only for what it was
 * issued for, so a replayed signature, or one made for another session or
 * purpose, is refused.
 *
 * Changing the pins takes two steps, and the gateway can only start them: a
 * new list signed by a passkey this machine already trusts is kept as the
 * one pending change, and becomes what it trusts only once the captain
 * approves it here, on this machine (the Remotes page or `wheelhouse remote
 * pins`), never through the gateway. Until then sessions are checked against
 * the passkeys trusted now. A change nobody decides on expires after an hour.
 *
 * A machine paired without pins (by a gateway that spoke only version 1, or
 * before Wheelhouse spoke 2) serves every session, as version 1 did.
 * Verified sessions live in memory: they outlast a reconnect, not a restart.
 */

/** A challenge is good this long: the passkey prompt's 5 minutes, and one more. */
export const CHALLENGE_TTL_MS = 6 * 60_000;
/** A verified session is served this long after it was signed at most, whatever the gateway says. */
export const VERIFIED_SESSION_MS = 30 * 24 * 60 * 60_000;
/** A verified session none of whose streams was served this long is no longer served. */
export const VERIFIED_IDLE_MS = 12 * 60 * 60_000;
/** A pending change of pins nobody approves or rejects lapses after this long. */
export const PENDING_PINS_MS = 60 * 60_000;
/** At most this many challenges wait for a signature, and this many verified sessions are kept. */
const MAX_CHALLENGES = 16;
const MAX_VERIFIED = 64;

type Obj = Record<string, unknown>;

/** A new list of passkeys a trusted one signed: the pending change, until the captain decides here. */
export interface PinsProposal {
	/** The gateway's reference for the update. */
	ref: string;
	passkeys: PinnedPasskey[];
	/** The name of the trusted passkey that signed it. */
	signedBy: string;
}

export interface SessionGuardOptions {
	/** The gateway's origin: passkeys sign for it, and for its host name as the RP ID. */
	origin: string;
	/** The passkeys this machine trusts; null when it was paired without (it then checks nothing). */
	pins: PinnedPasskey[] | null;
	/** Keep a signed change as the pending one, for the captain to approve or reject here. */
	propose: (proposal: PinsProposal) => Promise<void>;
	log?: (line: string) => void;
	now?: () => number;
	/**
	 * This machine shows on TVs (wheelhouse-cloud docs/screens.md): the screen grants a
	 * pinned passkey signed, as kept across restarts, and where to keep them when they
	 * change. Without it no TV's session is served.
	 */
	screens?: { granted: ScreenGrant[]; keep: (granted: ScreenGrant[]) => void };
}

/** Why a TV's session is refused on a machine that doesn't show on TVs. */
export const NO_TVS = 'this machine does not show on TVs';

const idOf = (v: unknown) =>
	typeof v === 'string' && v.length > 0 && v.length <= 64 ? v : undefined;

export class SessionGuard {
	private pinned: PinnedPasskey[] | null;
	/** Challenges issued and not yet seen signed, by purpose and session id or ref. */
	private challenges = new Map<string, { challenge: string; expires: number }>();
	/** Sessions a trusted passkey signed: when, and when a stream of it was last served. */
	private verified = new Map<string, { signedAt: number; usedAt: number; screen?: string }>();
	/** The screen grants a pinned passkey signed, by screen id. */
	private grants = new Map<string, ScreenGrant>();
	/** Sessions whose streams were refused, so each is logged once. */
	private refused = new Set<string>();
	private readonly now: () => number;

	constructor(private opts: SessionGuardOptions) {
		this.pinned = opts.pins;
		this.now = opts.now ?? Date.now;
		const now = this.now();
		for (const g of opts.screens?.granted ?? []) if (g.expiresAt > now) this.grants.set(g.id, g);
	}

	/** It serves TVs' sessions (within the screen grant). */
	get showsOnTvs(): boolean {
		return !!this.opts.screens;
	}

	/** The TVs that may show this machine, for the Remotes page. */
	get screens(): ScreenGrant[] {
		return [...this.grants.values()];
	}

	/** This machine checks every session's passkey signature itself. */
	get checks(): boolean {
		return this.pinned !== null;
	}

	/** The passkeys it trusts now: none when it was paired without. */
	get passkeys(): PinnedPasskey[] {
		return this.pinned ?? [];
	}

	/** The credential ids of the passkeys it trusts, as `auth.pins` names them. */
	get credentials(): string[] {
		return (this.pinned ?? []).map((p) => p.id);
	}

	/**
	 * Why a stream of this relay session is refused (§6.4), or null when it may
	 * be served, which counts as using it. The first refusal of each session is
	 * logged: a stream of a session nobody signed is what a gateway acting on
	 * its own would send.
	 */
	refusal(sessionId: string, screen: string | null = null): string | null {
		if (!this.checks) return null;
		const v = this.verified.get(sessionId);
		// A TV's session is served only as that TV, while its grant lasts; a TV's grant opens nothing
		// for a session the gateway sends without it, nor a person's session for a stream with one.
		const why = !v
			? 'No trusted passkey signed this session.'
			: (this.lapsed(v) ??
				((v.screen ?? null) !== screen
					? 'This session is a TV’s and the stream isn’t, or the other way round.'
					: v.screen && !this.granted(v.screen)
						? 'This TV’s grant ran out or was removed; sign the TV in again.'
						: null));
		if (!why && v) v.usedAt = this.now();
		if (why && !this.refused.has(sessionId)) {
			this.refused.add(sessionId);
			while (this.refused.size > MAX_VERIFIED) {
				this.refused.delete(this.refused.values().next().value!);
			}
			this.log(`refused the streams of session ${sessionId.slice(0, 8)}: ${why}`);
		}
		return why;
	}

	/** Forget the verified sessions past either limit, returning them so their streams can end. */
	sweep(): string[] {
		const now = this.now();
		let dropped = false;
		for (const [id, g] of this.grants)
			if (g.expiresAt <= now) {
				this.grants.delete(id);
				dropped = true;
			}
		if (dropped) this.keepGrants();
		const old = [...this.verified].filter(
			([, v]) => this.lapsed(v) || (v.screen && !this.granted(v.screen))
		);
		for (const [id] of old) this.verified.delete(id);
		return old.map(([id]) => id);
	}

	private granted(screen: string): boolean {
		const g = this.grants.get(screen);
		return !!g && g.expiresAt > this.now();
	}

	private keepGrants() {
		try {
			this.opts.screens?.keep(this.screens);
		} catch (e) {
			this.log(`could not keep its TVs: ${(e as Error).message}`);
		}
	}

	/**
	 * A TV was removed (on the gateway, or here): its grant goes, and every session of it,
	 * which are returned so their streams can end.
	 */
	forgetScreen(screen: string): string[] {
		const had = this.grants.delete(screen);
		const ended = [...this.verified].filter(([, v]) => v.screen === screen).map(([id]) => id);
		for (const id of ended) this.verified.delete(id);
		if (had) {
			this.keepGrants();
			this.log('no longer shows on a TV that was removed.');
		}
		return ended;
	}

	/** Why a verified session is no longer served, or null while it is. */
	private lapsed(v: { signedAt: number; usedAt: number }): string | null {
		const now = this.now();
		if (now - v.signedAt > VERIFIED_SESSION_MS) {
			return 'This session was signed more than 30 days ago; open the machine again.';
		}
		if (now - v.usedAt > VERIFIED_IDLE_MS) {
			return 'This session went unused for more than 12 hours; open the machine again.';
		}
		return null;
	}

	/**
	 * A `session.*`, `pins.*` or `screen.*` control message from the gateway, and the
	 * answer to send back (none for `session.end`, or one that is not for it).
	 */
	async handle(msg: Obj): Promise<Obj | null> {
		const sessionId = idOf(msg.sessionId);
		const ref = idOf(msg.ref);
		const screen = screenId(msg.screenId);
		switch (msg.t) {
			case 'session.challenge':
				return sessionId
					? { t: 'session.challenge', sessionId, ...this.issue('session', sessionId) }
					: null;
			// A TV's grant, signed once with a pinned passkey on the captain's phone (docs/screens.md).
			case 'screen.challenge':
				if (!screen) return null;
				if (!this.opts.screens)
					return { t: 'screen.challenge', screenId: screen, challenge: null, error: NO_TVS };
				return { t: 'screen.challenge', screenId: screen, ...this.issue('screen', screen) };
			case 'screen.verify': {
				if (!screen) return null;
				const problem = this.opts.screens ? this.spend('screen', screen, msg.assertion) : NO_TVS;
				if (problem) {
					this.log(`refused a TV: ${problem}`);
					return { t: 'screen.verified', screenId: screen, ok: false, reason: problem };
				}
				const now = this.now();
				const asked =
					typeof msg.expiresAt === 'number' && Number.isFinite(msg.expiresAt) ? msg.expiresAt : 0;
				const name = screenName(msg.name);
				this.grants.delete(screen);
				this.grants.set(screen, {
					id: screen,
					name,
					grantedAt: now,
					expiresAt: Math.min(asked, now + MAX_GRANT_MS)
				});
				while (this.grants.size > MAX_GRANTS) this.grants.delete(this.grants.keys().next().value!);
				this.keepGrants();
				this.log(`may show on ${name}, signed with a trusted passkey.`);
				return { t: 'screen.verified', screenId: screen, ok: true };
			}
			// One of a TV's sessions: served on its grant, without a signature of its own.
			case 'screen.session': {
				if (!sessionId || !screen) return null;
				const problem = !this.opts.screens
					? NO_TVS
					: this.checks && !this.granted(screen)
						? 'no screen grant for this TV'
						: null;
				if (problem) return { t: 'session.verified', sessionId, ok: false, reason: problem };
				const now = this.now();
				this.verified.delete(sessionId);
				this.verified.set(sessionId, { signedAt: now, usedAt: now, screen });
				while (this.verified.size > MAX_VERIFIED) {
					this.verified.delete(this.verified.keys().next().value!);
				}
				return { t: 'session.verified', sessionId, ok: true };
			}
			case 'screen.revoke':
				if (screen) this.forgetScreen(screen);
				return null;
			case 'pins.challenge':
				return ref ? { t: 'pins.challenge', ref, ...this.issue('pins', ref) } : null;
			case 'session.verify': {
				if (!sessionId) return null;
				const problem = this.spend('session', sessionId, msg.assertion);
				if (problem) {
					this.log(`refused to open session ${sessionId.slice(0, 8)}: ${problem}`);
					return { t: 'session.verified', sessionId, ok: false, reason: problem };
				}
				this.verified.delete(sessionId);
				const now = this.now();
				this.verified.set(sessionId, { signedAt: now, usedAt: now });
				while (this.verified.size > MAX_VERIFIED) {
					this.verified.delete(this.verified.keys().next().value!);
				}
				this.log(`session ${sessionId.slice(0, 8)} was signed with a trusted passkey.`);
				return { t: 'session.verified', sessionId, ok: true };
			}
			case 'session.end':
				if (sessionId) this.verified.delete(sessionId);
				return null;
			case 'pins.update':
				return ref ? this.proposed(ref, msg) : null;
			default:
				return null;
		}
	}

	/**
	 * The answer to a `session.*`, `pins.*` or `screen.*` request on a connection that may
	 * not have sessions signed (a gateway that negotiated protocol 1): nothing
	 * is issued, checked or kept, and `why` says so.
	 */
	refuse(msg: Obj, why: string): Obj | null {
		const sessionId = idOf(msg.sessionId);
		const ref = idOf(msg.ref);
		switch (msg.t) {
			case 'session.challenge':
				return sessionId
					? { t: 'session.challenge', sessionId, challenge: null, error: why }
					: null;
			case 'session.verify':
				return sessionId ? { t: 'session.verified', sessionId, ok: false, reason: why } : null;
			case 'pins.challenge':
				return ref ? { t: 'pins.challenge', ref, challenge: null, error: why } : null;
			case 'pins.update':
				return ref ? { t: 'pins.updated', ref, ok: false, reason: why } : null;
			case 'screen.challenge':
				return screenId(msg.screenId)
					? { t: 'screen.challenge', screenId: msg.screenId, challenge: null, error: why }
					: null;
			case 'screen.verify':
				return screenId(msg.screenId)
					? { t: 'screen.verified', screenId: msg.screenId, ok: false, reason: why }
					: null;
			case 'screen.session':
				return sessionId ? { t: 'session.verified', sessionId, ok: false, reason: why } : null;
			default:
				return null;
		}
	}

	/** The captain approved the pending change here: trust its passkeys from now on. */
	repin(pins: PinnedPasskey[]): void {
		this.pinned = pins;
		this.log(`now trusts ${pins.map((p) => p.name || p.id.slice(0, 8)).join(', ')}.`);
	}

	/**
	 * `pins.update`: a new list, signed by a passkey trusted now (never one on
	 * the new list alone), is kept as the pending change for the captain to
	 * approve here; it changes nothing until they do.
	 */
	private async proposed(ref: string, msg: Obj): Promise<Obj> {
		const signedBy = this.pinned?.find((p) => p.id === (msg.assertion as Obj | null)?.id);
		const problem = this.spend('pins', ref, msg.assertion);
		const passkeys = parsePasskeys(msg.passkeys);
		const refused = problem ?? (passkeys ? null : 'the new list of passkeys is malformed');
		if (refused || !passkeys) {
			this.log(`kept its trusted passkeys: ${refused}`);
			return { t: 'pins.updated', ref, ok: false, reason: refused };
		}
		try {
			await this.opts.propose({ ref, passkeys, signedBy: signedBy?.name ?? '' });
		} catch (e) {
			const reason = `the new passkeys could not be kept: ${(e as Error).message}`.slice(0, 200);
			this.log(`kept its trusted passkeys: ${reason}`);
			return { t: 'pins.updated', ref, ok: false, reason };
		}
		this.log(
			`was asked to trust ${passkeys.map((p) => p.name || p.id.slice(0, 8)).join(', ')} instead; approve or reject that in Fleet → Remotes.`
		);
		return { t: 'pins.updated', ref, ok: true, pending: true };
	}

	private log(line: string): void {
		this.opts.log?.(line);
	}

	/** A fresh challenge for one session or pins update, and the passkeys that may sign it. */
	private issue(purpose: ChallengePurpose, id: string): Obj {
		if (!this.pinned?.length) {
			return { challenge: null, error: 'this machine has no pinned passkeys' };
		}
		const now = this.now();
		for (const [k, c] of this.challenges) if (c.expires < now) this.challenges.delete(k);
		const key = `${purpose}:${id}`;
		const challenge = newChallenge(purpose);
		this.challenges.delete(key);
		this.challenges.set(key, { challenge, expires: now + CHALLENGE_TTL_MS });
		while (this.challenges.size > MAX_CHALLENGES) {
			this.challenges.delete(this.challenges.keys().next().value!);
		}
		return { challenge, credentials: this.credentials };
	}

	/**
	 * Use up the challenge issued for this purpose and id, pass or fail, and
	 * check the assertion against it.
	 */
	private spend(purpose: ChallengePurpose, id: string, assertion: unknown): string | null {
		const key = `${purpose}:${id}`;
		const issued = this.challenges.get(key);
		this.challenges.delete(key);
		if (!this.pinned?.length) return 'this machine has no pinned passkeys';
		if (!issued || issued.expires < this.now()) {
			return 'no live challenge for it: never issued, already used, or expired';
		}
		return assertionProblem(assertion, {
			purpose,
			challenge: issued.challenge,
			origin: this.opts.origin,
			passkeys: this.pinned
		});
	}
}
