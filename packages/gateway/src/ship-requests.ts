// Requests a paired ship signs with its device key (protocol.md §6.11 and §6.12): which ship sent
// it, sent once (by nonce), within the clock skew and the ship's rate limit. What exactly is signed is
// the caller's: `GET /v1/fleet` signs who and when; the dev portal API also signs the method, the path
// and the body.
import type { IncomingMessage } from 'node:http';
import { verify } from './protocol.js';
import type { Device, Store } from './store.js';

/** A request's `ts` may be this far from the gateway's clock; its nonce is kept that long. */
export const REQUEST_SKEW_MS = 5 * 60_000;

export class Refused extends Error {
	constructor(
		readonly status: number,
		readonly code: string,
		message: string,
		/** More for the caller to read, such as which facts were refused and why. */
		readonly detail?: Record<string, unknown>
	) {
		super(message);
	}
}

export class ShipRequests {
	private nonces = new Map<string, number>();
	private calls = new Map<string, number[]>();

	constructor(
		private store: Store,
		private limit: { calls: number; windowMs: number }
	) {}

	/**
	 * The ship whose key signed this request: X-WHC-Device, X-WHC-Ts, X-WHC-Nonce and X-WHC-Sig, the
	 * signature over `message(deviceId, ts, nonce)`. Throws Refused otherwise.
	 */
	async caller(req: IncomingMessage, message: (deviceId: string, ts: number, nonce: string) => string): Promise<Device> {
		const header = (name: string) => {
			const v = req.headers[name];
			return typeof v === 'string' ? v : '';
		};
		const deviceId = header('x-whc-device');
		const ts = Number(header('x-whc-ts'));
		const nonce = header('x-whc-nonce');
		const sig = header('x-whc-sig');
		if (!/^[0-9a-f-]{36}$/.test(deviceId) || !Number.isSafeInteger(ts) || !/^[A-Za-z0-9_-]{16,64}$/.test(nonce) || !sig || sig.length > 128) {
			throw new Refused(400, 'bad_request', 'Expected X-WHC-Device, X-WHC-Ts, X-WHC-Nonce and X-WHC-Sig.');
		}
		const device = await this.store.getDevice(deviceId);
		if (!device || !verify(device.public_key, message(device.id, ts, nonce), sig)) throw new Refused(401, 'unknown_device', 'This ship is not paired.');
		if (device.revoked_at) throw new Refused(403, 'not_allowed', 'This ship was removed from its fleet. Join again.');
		const user = await this.store.getUser(device.user_id);
		if (!user || user.disabled_at) throw new Refused(403, 'not_allowed', 'This account is disabled.');
		const now = Date.now();
		if (Math.abs(now - ts) > REQUEST_SKEW_MS) throw new Refused(400, 'bad_request', "The request's time is too far from the gateway's; check this computer's clock.");
		if (this.nonces.has(nonce)) throw new Refused(400, 'bad_request', 'A request may be sent only once.');
		this.nonces.set(nonce, ts + REQUEST_SKEW_MS);
		const recent = (this.calls.get(device.id) ?? []).filter((t) => now - t < this.limit.windowMs);
		recent.push(now);
		this.calls.set(device.id, recent);
		if (recent.length > this.limit.calls) throw new Refused(429, 'rate_limited', 'Too many requests from this ship; wait a few minutes.');
		return device;
	}

	/** Forgets nonces and rate-limit bookkeeping no request can still need. */
	sweep(): void {
		const now = Date.now();
		for (const [n, until] of this.nonces) if (until < now) this.nonces.delete(n);
		for (const [k, ts] of this.calls) if (now - ts.at(-1)! >= this.limit.windowMs) this.calls.delete(k);
	}
}
