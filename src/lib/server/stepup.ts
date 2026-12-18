import { createHash } from 'node:crypto';
import { json } from '@sveltejs/kit';
import { NEEDS_PASSKEY, PASSKEY_HEADER, type PasskeyAsk } from '$lib/stepup';
import { CHALLENGE_TTL_MS } from './cloud/guard';
import { cloudSettings } from './cloud/local';
import { assertionProblem, newChallenge, type PinnedPasskey } from './cloud/passkeys';
import { framingOrigin, viaRelay } from './cloud/remote';
import { NO_STORE } from './http';

/**
 * A sensitive change approved with the captain's passkey (lib/stepup.ts). A
 * request through Wheelhouse Cloud to a machine with pinned passkeys must carry
 * a fresh signature by one of them over a challenge this machine issued for
 * that very change: the purpose's own tag (`whc-approve-v1`), single use, good
 * for six minutes, and bound to a digest of the change, so a signature for one
 * change, one route or one origin never approves another. The page signs at
 * its own origin with the gateway's host as the RP ID, as a machine's own
 * origin signs in (§12.5 of the protocol); this machine checks it alone, and
 * the gateway never sees the challenge.
 *
 * A request served here directly (this computer) or through a machine paired
 * without pins is not asked: there is no passkey to ask for, and the page
 * falls back to a deliberate hold.
 */

/** At most this many challenges wait for a signature; the oldest goes first. */
const MAX_WAITING = 16;
/** A header longer than this is not a signature. */
const MAX_PROOF = 16 * 1024;

/** The passkeys a change must be signed with, the RP ID and the origin they sign at. */
export interface StepupKeys {
	pins: PinnedPasskey[];
	rpId: string;
	origin: string;
}

/** What one change is, as its challenge is bound to: the route and its fields, hashed. */
export const changeDigest = (route: string, change: unknown) =>
	createHash('sha256')
		.update(`${route}\n${JSON.stringify(change)}`)
		.digest('base64url');

/** Whether `host` may use `rpId` as its RP ID: the same host, or one under it. */
const under = (host: string, rpId: string) => host === rpId || host.endsWith(`.${rpId}`);

/**
 * The keys a change from this request must be signed with, or null when none
 * is asked: served here directly, or through a machine with no pinned passkey,
 * or at an origin that can't sign for the gateway's RP ID.
 */
export async function stepupKeys(request: Request): Promise<StepupKeys | null> {
	if (!viaRelay(request)) return null;
	const device = await cloudSettings()
		.read()
		.then((r) => r.settings.device)
		.catch(() => null);
	if (!device?.pins?.length) return null;
	const rpId = URL.parse(device.gateway)?.hostname;
	const origin = framingOrigin(request);
	const host = URL.parse(origin)?.hostname;
	if (!rpId || !host || !under(host, rpId)) return null;
	return { pins: device.pins, rpId, origin };
}

/** The challenges issued and not yet spent, each for one change. */
export class StepUps {
	private waiting = new Map<string, { digest: string; expires: number }>();

	constructor(private now: () => number = Date.now) {}

	/** A fresh challenge for one change, and the passkeys that may sign it. */
	issue(digest: string, keys: StepupKeys, message: string): PasskeyAsk {
		const now = this.now();
		for (const [k, w] of this.waiting) if (w.expires < now) this.waiting.delete(k);
		const challenge = newChallenge('approve');
		this.waiting.set(challenge, { digest, expires: now + CHALLENGE_TTL_MS });
		while (this.waiting.size > MAX_WAITING) {
			this.waiting.delete(this.waiting.keys().next().value!);
		}
		return {
			error: NEEDS_PASSKEY,
			message,
			challenge,
			credentials: keys.pins.map((p) => p.id),
			rpId: keys.rpId
		};
	}

	/**
	 * Use up the challenge a proof names, pass or fail, and check it signs this
	 * change at this origin with a pinned passkey, the captain verified. Null when
	 * it does; else why not.
	 */
	spend(raw: string, digest: string, keys: StepupKeys): string | null {
		if (raw.length > MAX_PROOF) return 'the passkey signature is too long';
		let proof: { challenge?: unknown; assertion?: unknown };
		try {
			proof = JSON.parse(raw) as typeof proof;
		} catch {
			return 'a malformed passkey signature';
		}
		if (!proof || typeof proof !== 'object' || typeof proof.challenge !== 'string')
			return 'a malformed passkey signature';
		const issued = this.waiting.get(proof.challenge);
		this.waiting.delete(proof.challenge);
		if (!issued || issued.expires < this.now())
			return 'no live challenge for it: never issued, already used, or expired';
		if (issued.digest !== digest) return 'it was signed for another change';
		return assertionProblem(proof.assertion, {
			purpose: 'approve',
			challenge: proof.challenge,
			origin: keys.origin,
			rpId: keys.rpId,
			passkeys: keys.pins
		});
	}
}

const KEY = Symbol.for('wheelhouse.stepups');
const g = globalThis as unknown as Record<symbol, StepUps | undefined>;
const stepups = () => (g[KEY] ??= new StepUps());

/**
 * Null when the change may go ahead; else the answer to refuse it with: 403
 * needs_passkey and a fresh challenge for exactly this change, whether none was
 * signed yet or the one sent was not good. `what` names the change ("Changing
 * the vault").
 */
export async function requirePasskey(
	request: Request,
	route: string,
	change: unknown,
	what: string
): Promise<Response | null> {
	const keys = await stepupKeys(request);
	if (!keys) return null;
	const digest = changeDigest(route, change);
	const proof = request.headers.get(PASSKEY_HEADER);
	let message = `${what} needs your passkey.`;
	if (proof) {
		const problem = stepups().spend(proof, digest, keys);
		if (!problem) return null;
		message = `Your passkey wasn’t accepted (${problem}). Try again.`;
	}
	return json(stepups().issue(digest, keys, message), { status: 403, headers: NO_STORE });
}
