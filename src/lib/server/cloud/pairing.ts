import { hostname } from 'node:os';
import {
	assertionProblem,
	newChallenge,
	pairingKeyChallenge,
	parsePasskeys,
	type PinnedPasskey
} from './passkeys';
import type { JoinedFleet } from '../../fleet';
import { fingerprint, PROTOCOL, pollSig, redeemSig, unpairSig, type DeviceKey } from './protocol';
import { keySlotFor, type CloudSettings } from './settings';

/**
 * Pairing a machine with a gateway (§3 of the protocol), like the OAuth
 * device flow: the connector sends its public key and a fresh challenge,
 * shows the short code and the key's fingerprint, and polls, with
 * signatures, until the captain has typed the code on the gateway and
 * approved; then unpairing, signed too. The approval signs the challenge with
 * the captain's passkey, and once that checks out here the machine pins the
 * captain's passkeys (§3.2), so from then on it serves only sessions one of
 * them signed. A gateway that speaks only version 1 pins nothing.
 */

export interface PairStart {
	pairingId: string;
	userCode: string;
	verificationUri: string;
	fingerprint: string;
	expiresIn: number;
	interval: number;
	/** The challenge this pairing's approval signs (§3.1), kept until the pairing ends. */
	pinChallenge: string;
}

export interface Approved {
	deviceId: string;
	name: string;
	user: string | null;
	/** The passkeys the approval pinned, checked here; null when the gateway pinned none. */
	pins: PinnedPasskey[] | null;
}

export type PollOutcome =
	| { status: 'approved'; device: Approved }
	| { status: 'denied' | 'expired'; reason: string }
	| { status: 'failed'; reason: string };

export interface PairingDeps {
	fetch?: typeof fetch;
	sleep?: (ms: number) => Promise<void>;
	now?: () => number;
	/** Polling ends (as failed) once this aborts: the captain cancelled the pairing. */
	signal?: AbortSignal;
}

/** The suggested machine name: the host name without `.local`, at most 60 characters. */
export function machineName(): string {
	return (
		hostname()
			.replace(/\.local$/i, '')
			.slice(0, 60) || 'Wheelhouse'
	);
}

/**
 * Keep an approved device: its key here (the Keychain, else its 0600 file),
 * its record in the settings, and the cloud on; `start` also starts it, as
 * Start on the Remotes page does. Returns where the key went.
 */
export async function keepDevice(
	settings: CloudSettings,
	gateway: string,
	key: DeviceKey,
	name: string,
	device: Approved,
	opts: { start?: boolean } = {}
): Promise<string> {
	// Each saved gateway's pairing keeps its key in a place of its own.
	const slot = keySlotFor((await settings.read()).settings.activeId);
	const where = await settings.setKey(key, slot);
	await settings.update((x) => {
		x.enabled = true;
		if (opts.start) x.started = true;
		x.gateway = gateway;
		const now = new Date().toISOString();
		x.device = {
			id: device.deviceId,
			name: device.name || name,
			gateway,
			publicKey: key.publicKey,
			keySlot: slot,
			user: device.user,
			pairedAt: now,
			pins: device.pins,
			pinnedAt: device.pins ? now : null,
			pending: null,
			undelivered: []
		};
	});
	return where;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

async function body(r: Response): Promise<Obj> {
	const v: unknown = await r.json().catch(() => null);
	return isObj(v) ? v : {};
}

async function post(f: typeof fetch, url: string, payload: unknown): Promise<Response> {
	return f(url, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(payload),
		redirect: 'error',
		signal: AbortSignal.timeout(15_000)
	});
}

const unreachable = (gateway: string, e: unknown) =>
	`The gateway at ${gateway} could not be reached: ${(e as Error).message}`;

/** §3.1: start a pairing; the gateway's fingerprint must match the key's own. */
export async function startPairing(
	gateway: string,
	key: DeviceKey,
	machine: { name: string; platform: string; version: string },
	deps: PairingDeps = {}
): Promise<{ ok: true; start: PairStart } | { ok: false; error: string }> {
	const f = deps.fetch ?? fetch;
	const pinChallenge = newChallenge('pair');
	let r: Response;
	try {
		r = await post(f, `${gateway}/v1/pair/start`, {
			protocol: PROTOCOL,
			pin: { challenge: pinChallenge },
			publicKey: key.publicKey,
			name: machine.name.slice(0, 60) || 'Wheelhouse',
			platform: machine.platform.slice(0, 40),
			agent: { name: 'wheelhouse', version: machine.version.slice(0, 40) }
		});
	} catch (e) {
		return { ok: false, error: unreachable(gateway, e) };
	}
	const b = await body(r);
	if (r.status === 426) {
		return {
			ok: false,
			error:
				'The gateway no longer speaks this Wheelhouse’s protocol. Update Wheelhouse: wheelhouse upgrade.'
		};
	}
	if (r.status === 429) {
		const wait =
			typeof b.retryAfter === 'number' ? ` Try again in ${Math.ceil(b.retryAfter / 60)} min.` : '';
		return { ok: false, error: `The gateway is refusing more pairings for now.${wait}` };
	}
	if (r.status !== 201 && r.status !== 200) {
		const why = typeof b.message === 'string' ? `: ${b.message.slice(0, 200)}` : '';
		return { ok: false, error: `The gateway refused the pairing (${r.status})${why}.` };
	}
	const start: PairStart = {
		pairingId: typeof b.pairingId === 'string' ? b.pairingId : '',
		userCode: typeof b.userCode === 'string' ? b.userCode : '',
		// The page the captain types the code on: the gateway's own, never one it names.
		verificationUri: `${gateway}/pair`,
		fingerprint: typeof b.fingerprint === 'string' ? b.fingerprint : '',
		expiresIn: typeof b.expiresIn === 'number' ? b.expiresIn : 600,
		interval: typeof b.interval === 'number' && b.interval > 0 ? b.interval : 3,
		pinChallenge
	};
	if (
		!start.pairingId ||
		!/^[23456789BCDFGHJKLMNPQRSTVWXZ]{4}-?[23456789BCDFGHJKLMNPQRSTVWXZ]{4}$/i.test(start.userCode)
	) {
		return {
			ok: false,
			error: 'The gateway’s answer is not a pairing this Wheelhouse understands.'
		};
	}
	const own = fingerprint(key.publicKey);
	if (start.fingerprint !== own) {
		return {
			ok: false,
			error: `The gateway reports this machine’s key as ${start.fingerprint || 'nothing'}, not ${own}. Nothing was paired; do not use this gateway.`
		};
	}
	return { ok: true, start };
}

/**
 * A one-time pairing key, as the captain pastes it (§3.7): `whpk_` and 32 b64u characters,
 * spaces around it dropped; null when it cannot be one.
 */
export function pairingKey(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const key = raw.trim();
	return /^whpk_[A-Za-z0-9_-]{32}$/.test(key) ? key : null;
}

const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/**
 * The fleets a pairing key joined, from the redeem answer's `fleets` (`[{ id, slug, name }]`):
 * a key from a fleet invite's welcome page joins that fleet as it pairs. Each is checked (a
 * slug Fleetyard makes, a short one-line name) and anything else dropped; at most 10. Empty
 * when the gateway names none, as one from before invites did.
 */
export function joinedFleets(raw: unknown): JoinedFleet[] {
	if (!Array.isArray(raw)) return [];
	const out: JoinedFleet[] = [];
	for (const f of raw) {
		if (!isObj(f) || typeof f.slug !== 'string' || typeof f.name !== 'string') continue;
		const name = f.name.trim();
		if (!SLUG.test(f.slug) || !name || name.length > 80 || /\p{Cc}/u.test(name)) continue;
		if (out.some((o) => o.slug === f.slug)) continue;
		out.push({ slug: f.slug, name });
		if (out.length === 10) break;
	}
	return out;
}

/**
 * §3.7: pair with a one-time pairing key the gateway gave the captain after they signed in
 * there with their passkey: this machine sends the key with its public key, signed with its
 * device key, and the gateway answers with the device it made for the key's account. The
 * passkey sign-in that issued the key signed pairingKeyChallenge(key), so the passkeys it names
 * are pinned here only once that signature checks out, as an approval's are (§3.2). Unknown
 * (401), used, expired and cancelled (410) keys are refused. A key from a fleet invite's welcome page joins that fleet too: the
 * answer names it, and `joined` carries it on (empty when it names none).
 */
export async function redeemPairingKey(
	gateway: string,
	key: DeviceKey,
	pairing: string,
	machine: { name: string; platform: string; version: string },
	deps: PairingDeps = {}
): Promise<{ ok: true; device: Approved; joined: JoinedFleet[] } | { ok: false; error: string }> {
	const f = deps.fetch ?? fetch;
	let r: Response;
	try {
		r = await post(f, `${gateway}/v1/pair/redeem`, {
			protocol: PROTOCOL,
			key: pairing,
			publicKey: key.publicKey,
			sig: redeemSig(key, pairing),
			name: machine.name.slice(0, 60) || 'Wheelhouse',
			platform: machine.platform.slice(0, 40),
			agent: { name: 'wheelhouse', version: machine.version.slice(0, 40) }
		});
	} catch (e) {
		return { ok: false, error: unreachable(gateway, e) };
	}
	const b = await body(r);
	const said = typeof b.message === 'string' ? ` ${b.message.slice(0, 200)}` : '';
	if (r.status === 426) {
		return {
			ok: false,
			error:
				'The gateway no longer speaks this Wheelhouse’s protocol. Update Wheelhouse: wheelhouse upgrade.'
		};
	}
	if (r.status === 400) {
		return {
			ok: false,
			error: `The gateway could not read that pairing key. Paste the whole key it gave you.${said}`
		};
	}
	if (r.status === 410 || (r.status === 401 && b.error === 'invalid_key')) {
		return {
			ok: false,
			error: `That pairing key is not valid any more: it was used, it expired, or it was mistyped. Get a new one on the gateway.${said}`
		};
	}
	if (r.status === 429) {
		const wait =
			typeof b.retryAfter === 'number' ? ` Try again in ${Math.ceil(b.retryAfter / 60)} min.` : '';
		return { ok: false, error: `The gateway is refusing more pairings for now.${wait}` };
	}
	if ((r.status !== 201 && r.status !== 200) || typeof b.deviceId !== 'string' || !b.deviceId) {
		return {
			ok: false,
			error: `The gateway did not take the pairing key (${r.status}).${said}`
		};
	}
	const own = fingerprint(key.publicKey);
	if (typeof b.fingerprint === 'string' && b.fingerprint !== own) {
		await unpair(gateway, key, b.deviceId, deps);
		return {
			ok: false,
			error: `The gateway reports this machine’s key as ${b.fingerprint}, not ${own}. Nothing was paired; do not use this gateway.`
		};
	}
	const pinned = approvedPins(b.pins, pairingKeyChallenge(pairing), gateway, 'pairKey');
	if (!pinned.ok) {
		await unpair(gateway, key, b.deviceId, deps);
		return {
			ok: false,
			error: `The pairing key’s passkey signature did not check out on this machine (${pinned.problem}), so it was not paired. Do not use this gateway until you know why.`
		};
	}
	return {
		ok: true,
		device: {
			deviceId: b.deviceId,
			name: typeof b.name === 'string' ? b.name : '',
			user: isObj(b.user) && typeof b.user.name === 'string' ? b.user.name : null,
			pins: pinned.pins
		},
		joined: joinedFleets(b.fleets)
	};
}

/** §3.2: poll until the pairing is approved, denied or expired. */
export async function pollPairing(
	gateway: string,
	key: DeviceKey,
	start: PairStart,
	deps: PairingDeps = {}
): Promise<PollOutcome> {
	const f = deps.fetch ?? fetch;
	const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
	const now = deps.now ?? Date.now;
	const until = now() + start.expiresIn * 1000;
	let interval = start.interval;
	let failures = 0;
	const cancelled = { status: 'failed', reason: 'The pairing was cancelled.' } as const;
	while (now() < until) {
		await sleep(interval * 1000);
		if (deps.signal?.aborted) return cancelled;
		let r: Response;
		try {
			r = await post(f, `${gateway}/v1/pair/poll`, {
				pairingId: start.pairingId,
				sig: pollSig(key, start.pairingId)
			});
		} catch (e) {
			if (deps.signal?.aborted) return cancelled;
			// A lost poll is retried: an approval is returned to every poll until the pairing expires.
			if (++failures >= 5) return { status: 'failed', reason: unreachable(gateway, e) };
			continue;
		}
		failures = 0;
		const b = await body(r);
		if (deps.signal?.aborted) return cancelled;
		if (r.status === 429) {
			interval += 5;
			if (typeof b.retryAfter === 'number') await sleep(b.retryAfter * 1000);
			continue;
		}
		if (r.status === 410)
			return { status: 'expired', reason: 'The code expired before it was approved.' };
		if (r.status === 401) {
			return { status: 'failed', reason: 'The gateway no longer knows this pairing.' };
		}
		if (r.status !== 200) {
			if (++failures >= 5) return { status: 'failed', reason: `The gateway answered ${r.status}.` };
			continue;
		}
		if (b.status === 'approved' && typeof b.deviceId === 'string' && b.deviceId) {
			const user = isObj(b.user) && typeof b.user.name === 'string' ? b.user.name : null;
			const pinned = approvedPins(b.pins, start.pinChallenge, gateway, 'pair');
			if (!pinned.ok) {
				// The machine must not be kept: the gateway is told to forget it, and its key is dropped.
				await unpair(gateway, key, b.deviceId, deps);
				return {
					status: 'failed',
					reason: `The approval’s passkey signature did not check out on this machine (${pinned.problem}), so it was not paired. Do not use this gateway until you know why.`
				};
			}
			return {
				status: 'approved',
				device: {
					deviceId: b.deviceId,
					name: typeof b.name === 'string' ? b.name : '',
					user,
					pins: pinned.pins
				}
			};
		}
		if (b.status === 'denied')
			return { status: 'denied', reason: 'The pairing was denied on the gateway.' };
		if (b.status === 'expired')
			return { status: 'expired', reason: 'The code expired before it was approved.' };
	}
	return { status: 'expired', reason: 'The code expired before it was approved.' };
}

/**
 * §3.2: the passkeys an approval pins, once its signature over this pairing's
 * challenge checks out against them. No `pins` at all comes from a gateway that
 * speaks only version 1: the machine is paired without, and checks nothing.
 */
function approvedPins(
	v: unknown,
	challenge: string,
	gateway: string,
	purpose: 'pair' | 'pairKey'
): { ok: true; pins: PinnedPasskey[] | null } | { ok: false; problem: string } {
	if (v === undefined) return { ok: true, pins: null };
	const pins = isObj(v) ? parsePasskeys(v.passkeys) : null;
	if (!pins || !isObj(v)) return { ok: false, problem: 'the passkeys it names are malformed' };
	const origin = new URL(gateway).origin;
	const problem = assertionProblem(v.assertion, {
		purpose,
		challenge,
		origin,
		passkeys: pins
	});
	return problem ? { ok: false, problem } : { ok: true, pins };
}

/** §3.4: tell the gateway to forget this device. True when it answered that it did. */
export async function unpair(
	gateway: string,
	key: DeviceKey,
	deviceId: string,
	deps: PairingDeps = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
	const f = deps.fetch ?? fetch;
	const ts = (deps.now ?? Date.now)();
	try {
		const r = await post(f, `${gateway}/v1/device/unpair`, {
			deviceId,
			ts,
			sig: unpairSig(key, deviceId, ts)
		});
		if (r.status === 204 || r.status === 200) return { ok: true };
		return { ok: false, error: `The gateway answered ${r.status}.` };
	} catch (e) {
		return { ok: false, error: unreachable(gateway, e) };
	}
}

/**
 * Disconnect this machine: delete its key and record here and turn Wheelhouse
 * Cloud off, then ask its gateway to revoke it with the key still in hand,
 * whatever the gateway says, even when it cannot be reached (an unused key
 * does no harm; the machine can also be removed from the gateway's own list).
 * Turning off first means the connector the gateway then closes (4403) finds
 * the settings already off, so its own cleanup cannot write them back on.
 */
export async function disconnect(
	settings: CloudSettings,
	deps: PairingDeps = {}
): Promise<{ device: string | null; revoked: boolean; error: string | null }> {
	const { settings: s } = await settings.read();
	const found = s.device ? await settings.findKey() : null;
	await settings.forget();
	await settings.update((x) => (x.enabled = false));
	const told =
		s.device && found ? await unpair(s.device.gateway, found.key, s.device.id, deps) : null;
	return {
		device: s.device?.name ?? null,
		revoked: told?.ok ?? false,
		error: told && !told.ok ? told.error : null
	};
}
