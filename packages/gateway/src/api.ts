// Connector HTTP calls: /v1/pair/start, /v1/pair/poll, /v1/pair/redeem, /v1/pair/provision,
// /v1/device/unpair (protocol.md §3).
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AwsInstanceIdentityProof } from './hosted/aws-identity.js';
import type { HostedMachine, Device, Pairing } from './store.js';
import { controlOrigin, type Config } from './config.js';
import {
	MIN_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	fingerprint,
	fromB64u,
	isChallengeFor,
	PAIRING_KEY,
	pairingKeyHash,
	pairPollMessage,
	pairRedeemMessage,
	provisionMessage,
	unpairMessage,
	verify
} from './protocol.js';
import { PAIRING_TTL, formatUserCode, type Store } from './store.js';

const START_LIMIT = 10;
const START_WINDOW_MS = 60 * 60_000;
const MAX_PENDING_PER_KEY = 3;
const POLL_INTERVAL_S = 3;
const UNPAIR_SKEW_MS = 5 * 60_000;

export interface ApiHooks {
	/** A device was revoked from the machine itself. */
	onRevoked(deviceId: string, userId: string): Promise<void>;
	/** Why this user may not pair another computer now, or undefined when they may (remotes off, too many). */
	pairingRefused?(userId: string): Promise<{ status: number; error: string; message: string } | undefined>;
	/** A computer was paired with one of the user's pairing keys: tell them, so one they didn't expect can be removed. */
	pairedWithKey?(device: Device, ip: string): Promise<void>;
	/** A provider-backed hosted connector is not paired until its provider proof and key pin are accepted. */
	provision?(token: string, device: { publicKey: string; platform: string; agentVersion: string }, proof?: AwsInstanceIdentityProof): Promise<{ machine: HostedMachine; device: Device } | { pendingTrust: string; trustMode: 'provider' | 'fingerprint-fallback'; instanceId: string } | undefined>;
}

export function json(res: ServerResponse, status: number, body?: unknown) {
	res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
	res.end(body === undefined ? undefined : JSON.stringify(body));
}

export async function readJson(req: IncomingMessage, limit = 64 * 1024): Promise<unknown> {
	const chunks: Buffer[] = [];
	let n = 0;
	for await (const chunk of req) {
		n += (chunk as Buffer).length;
		if (n > limit) throw new Error('too large');
		chunks.push(chunk as Buffer);
	}
	return JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null');
}

const isStr = (v: unknown, max: number, min = 0): v is string =>
	typeof v === 'string' && v.length >= min && v.length <= max;

export class PairingApi {
	private starts = new Map<string, number[]>();
	private lastPoll = new Map<string, number>();
	/** The highest version this gateway speaks; tests lower it to act as an older gateway. */
	protocol = PROTOCOL_VERSION;

	constructor(
		private config: Config,
		private store: Store,
		private hooks: ApiHooks
	) {}

	async handle(req: IncomingMessage, res: ServerResponse, path: string, ip: string): Promise<boolean> {
		if (req.method !== 'POST' || !['/v1/pair/start', '/v1/pair/poll', '/v1/pair/redeem', '/v1/pair/provision', '/v1/device/unpair'].includes(path)) return false;
		let body: Record<string, unknown>;
		try {
			const parsed = await readJson(req);
			if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
			body = parsed as Record<string, unknown>;
		} catch {
			json(res, 400, { error: 'invalid_request', message: 'expected a JSON object' });
			return true;
		}
		if (path === '/v1/pair/start') await this.start(body, res, ip);
		else if (path === '/v1/pair/poll') await this.poll(body, res);
		else if (path === '/v1/pair/redeem') await this.redeem(body, res, ip);
		else if (path === '/v1/pair/provision') await this.provision(body, res, ip);
		else if (path === '/v1/device/unpair') await this.unpair(body, res, ip);
		else return false;
		return true;
	}

	private async start(b: Record<string, unknown>, res: ServerResponse, ip: string) {
		if (typeof b.protocol !== 'number' || b.protocol < MIN_PROTOCOL_VERSION) {
			return json(res, 426, { error: 'unsupported_protocol', protocol: PROTOCOL_VERSION });
		}
		const agent = (b.agent ?? {}) as Record<string, unknown>;
		// Protocol 2: the challenge the approval signs, so the machine can pin the user's passkeys (§3.1).
		const pin = Math.min(b.protocol, this.protocol) >= 2 && b.pin && typeof b.pin === 'object' ? (b.pin as Record<string, unknown>) : undefined;
		if (pin && !isChallengeFor(pin.challenge, 'pair')) {
			return json(res, 400, { error: 'invalid_request', message: 'pin.challenge must be "whc-pair-v2\\n" and 32 random bytes, base64url' });
		}
		if (
			!isStr(b.publicKey, 64) ||
			fromB64u(b.publicKey).length !== 32 ||
			!isStr(b.name, 60, 1) ||
			!isStr(b.platform ?? '', 40) ||
			!isStr(agent.name ?? '', 40) ||
			!isStr(agent.version ?? '', 40)
		) {
			return json(res, 400, { error: 'invalid_request', message: 'publicKey, name, platform or agent is invalid' });
		}
		const now = Date.now();
		const wait = this.limited(ip, now);
		if (wait) return json(res, 429, { error: 'slow_down', retryAfter: wait });
		if ((await this.store.countPendingPairings(b.publicKey)) >= MAX_PENDING_PER_KEY) {
			return json(res, 429, { error: 'slow_down', retryAfter: 60 });
		}
		this.starts.get(ip)!.push(now);
		const fp = fingerprint(b.publicKey);
		const pairing = await this.store.createPairing({
			publicKey: b.publicKey,
			fingerprint: fp,
			name: b.name.trim() || 'My machine',
			platform: String(b.platform ?? ''),
			agentName: String(agent.name ?? ''),
			agentVersion: String(agent.version ?? ''),
			ip,
			pinChallenge: pin ? (pin.challenge as string) : null
		});
		await this.store.audit('pairing.started', { ip, detail: { pairing: pairing.id, fingerprint: fp } });
		// No prefilled approval link: the code has to be typed from the machine's own screen
		// (design.md, "Machines").
		json(res, 201, {
			pairingId: pairing.id,
			userCode: formatUserCode(pairing.user_code),
			verificationUri: `${controlOrigin(this.config)}/pair`,
			fingerprint: fp,
			expiresIn: Math.round((pairing.expires_at - now) / 1000),
			interval: POLL_INTERVAL_S
		});
	}

	/** Seconds to wait when this IP has started too many pairings or provisionings this hour, else 0. */
	private limited(ip: string, now: number): number {
		const recent = (this.starts.get(ip) ?? []).filter((t) => now - t < START_WINDOW_MS);
		this.starts.set(ip, recent);
		return recent.length >= START_LIMIT ? Math.ceil((recent[0]! + START_WINDOW_MS - now) / 1000) : 0;
	}

	/**
	 * §3.6: a hosted machine pairs itself with the one-time token its user data carries. The machine
	 * was created by an admin for its owner, so there is no code to type and nothing to approve.
	 */
	private async provision(b: Record<string, unknown>, res: ServerResponse, ip: string) {
		if (typeof b.protocol !== 'number' || b.protocol < MIN_PROTOCOL_VERSION) {
			return json(res, 426, { error: 'unsupported_protocol', protocol: PROTOCOL_VERSION });
		}
		const agent = (b.agent ?? {}) as Record<string, unknown>;
		if (
			!isStr(b.token, 64, 40) ||
			!isStr(b.publicKey, 64) ||
			fromB64u(b.publicKey).length !== 32 ||
			!isStr(b.sig, 128) ||
			!isStr(b.platform ?? '', 40) ||
			!isStr(agent.version ?? '', 40)
		) {
			return json(res, 400, { error: 'invalid_request', message: 'token, publicKey, sig, platform or agent is invalid' });
		}
		const now = Date.now();
		const wait = this.limited(ip, now);
		if (wait) return json(res, 429, { error: 'slow_down', retryAfter: wait });
		this.starts.get(ip)!.push(now);
		if (!verify(b.publicKey, provisionMessage(b.token), b.sig)) return json(res, 401, { error: 'unauthorized' });
		const providerIdentity = b.providerIdentity && typeof b.providerIdentity === 'object' && !Array.isArray(b.providerIdentity)
			? b.providerIdentity as AwsInstanceIdentityProof
			: undefined;
		const deviceInput = { publicKey: b.publicKey, platform: String(b.platform ?? ''), agentVersion: String(agent.version ?? '') };
		const done = await this.hooks.provision?.(b.token, deviceInput, providerIdentity);
		if (!done) {
			await this.store.audit('hosted.provision_refused', { ip });
			return json(res, 401, { error: 'unauthorized' });
		}
		if ('pendingTrust' in done) {
			const starts = this.starts.get(ip) ?? [];
			if (starts.includes(now)) starts.splice(starts.lastIndexOf(now), 1);
			return json(res, 202, { status: 'pending-trust', fingerprint: done.pendingTrust, trustMode: done.trustMode, instanceId: done.instanceId, message: 'Compare the device fingerprint with the machine console, then confirm it in the admin machine list.' });
		}
		const { machine, device } = done;
		await this.store.audit('hosted.provisioned', {
			userId: machine.user_id,
			deviceId: device.id,
			ip,
			detail: { machine: machine.id, fingerprint: device.fingerprint }
		});
		const user = await this.store.getUser(machine.user_id);
		json(res, 201, { status: 'approved', deviceId: device.id, name: device.name, user: { name: user?.name ?? '' } });
	}

	/**
	 * §3.7: a computer pairs with the one-time key its owner made on Fleetyard with their passkey and
	 * pasted into it. The key works once, for minutes, and only ever for the account that made it.
	 */
	private async redeem(b: Record<string, unknown>, res: ServerResponse, ip: string) {
		if (typeof b.protocol !== 'number' || b.protocol < MIN_PROTOCOL_VERSION) {
			return json(res, 426, { error: 'unsupported_protocol', protocol: PROTOCOL_VERSION });
		}
		const agent = (b.agent ?? {}) as Record<string, unknown>;
		const key = typeof b.key === 'string' ? b.key.trim() : '';
		if (
			!PAIRING_KEY.test(key) ||
			!isStr(b.publicKey, 64) ||
			fromB64u(b.publicKey).length !== 32 ||
			!isStr(b.sig, 128) ||
			!isStr(b.name, 60, 1) ||
			!isStr(b.platform ?? '', 40) ||
			!isStr(agent.name ?? '', 40) ||
			!isStr(agent.version ?? '', 40)
		) {
			return json(res, 400, { error: 'invalid_request', message: 'key, publicKey, sig, name, platform or agent is invalid' });
		}
		const now = Date.now();
		const wait = this.limited(ip, now);
		if (wait) return json(res, 429, { error: 'slow_down', retryAfter: wait });
		this.starts.get(ip)!.push(now);
		if (!verify(b.publicKey, pairRedeemMessage(key), b.sig)) return json(res, 401, { error: 'unauthorized' });
		const hash = pairingKeyHash(key);
		const found = await this.store.pairingKeyByHash(hash);
		if (!found) return json(res, 401, { error: 'invalid_key' });
		// The same computer asking again, its answer lost: the same result, as a repeated poll gets (§3.2).
		if (found.used_at && found.pairing_id) {
			const pairing = await this.store.getPairing(found.pairing_id);
			if (pairing && pairing.public_key === b.publicKey && pairing.expires_at > now) return this.approved(res, 200, pairing, b.protocol);
			return json(res, 410, { error: 'key_used' });
		}
		if (found.cancelled_at) return json(res, 410, { error: 'key_cancelled' });
		if (found.expires_at <= now) return json(res, 410, { error: 'key_expired' });
		const refused = await this.hooks.pairingRefused?.(found.user_id);
		if (refused) return json(res, refused.status, { error: refused.error, message: refused.message });
		const done = await this.store.redeemPairingKey(hash, {
			publicKey: b.publicKey,
			name: b.name.trim() || 'My machine',
			platform: String(b.platform ?? ''),
			agentName: String(agent.name ?? ''),
			agentVersion: String(agent.version ?? ''),
			ip
		});
		// Used, cancelled or run out since it was looked at.
		if (!done) return json(res, 410, { error: 'key_used' });
		const { device, pairing } = done;
		const joined = await this.store.grants.fleetsOf(device.id);
		await this.store.audit('pairing.approved', {
			userId: device.user_id,
			deviceId: device.id,
			ip,
			detail: { pairing: pairing.id, via: 'pairing_key', key: done.key.id, startIp: ip, fingerprint: device.fingerprint, fleets: joined.map((f) => f.id), ...(pairing.pin_result ? { pinned: JSON.parse(pairing.pin_result).passkeys.length } : {}) }
		});
		await this.hooks.pairedWithKey?.(device, ip).catch((err) => console.error('pairing key: notice:', (err as Error).message));
		return this.approved(res, 201, pairing, b.protocol);
	}

	/** An approved pairing's answer (§3.2): pins only to a computer that speaks version 2. */
	private async approved(res: ServerResponse, status: number, pairing: Pairing, protocol = PROTOCOL_VERSION) {
		const user = pairing.user_id ? await this.store.getUser(pairing.user_id) : undefined;
		// The organisation fleets approval connected it to (docs/protocol.md §3.2): for saying so, not for trusting.
		const fleets = pairing.device_id ? (await this.store.grants.fleetsOf(pairing.device_id)).map(({ slug, name }) => ({ slug, name })) : [];
		return json(res, status, {
			status: 'approved',
			deviceId: pairing.device_id,
			name: pairing.name,
			user: { name: user?.name ?? '' },
			fleets,
			...(pairing.pin_result && Math.min(protocol, this.protocol) >= 2 ? { pins: JSON.parse(pairing.pin_result) } : {})
		});
	}

	private async poll(b: Record<string, unknown>, res: ServerResponse) {
		if (!isStr(b.pairingId, 36, 36) || !isStr(b.sig, 128)) return json(res, 401, { error: 'unauthorized' });
		const pairing = /^[0-9a-f-]{36}$/.test(b.pairingId) ? await this.store.getPairing(b.pairingId) : undefined;
		if (!pairing || !verify(pairing.public_key, pairPollMessage(pairing.id), b.sig)) {
			return json(res, 401, { error: 'unauthorized' });
		}
		const now = Date.now();
		const last = this.lastPoll.get(pairing.id) ?? 0;
		this.lastPoll.set(pairing.id, now);
		if (pairing.status === 'approved' && pairing.device_id) return this.approved(res, 200, pairing);
		if (pairing.status === 'denied') return json(res, 200, { status: 'denied' });
		if (pairing.expires_at <= now) {
			await this.expire(pairing.id);
			return json(res, 410, { status: 'expired' });
		}
		// Allow a little clock jitter below the interval before saying slow down.
		if (now - last < POLL_INTERVAL_S * 1000 - 500) return json(res, 429, { error: 'slow_down', retryAfter: POLL_INTERVAL_S });
		json(res, 200, { status: 'pending' });
	}

	/** Expires pairings and forgets rate-limit bookkeeping no pairing can still need; run periodically. */
	async sweep(): Promise<void> {
		const now = Date.now();
		for (const [k, ts] of this.starts) if (now - ts.at(-1)! >= START_WINDOW_MS) this.starts.delete(k);
		for (const [k, t] of this.lastPoll) if (now - t >= PAIRING_TTL) this.lastPoll.delete(k);
		await this.expire();
	}

	/** Audits pending pairings that ran out, once each; run by the sweep and on a late poll. */
	async expire(id?: string): Promise<void> {
		for (const p of await this.store.expirePairings(id)) {
			await this.store.audit('pairing.expired', { detail: { pairing: p.id, fingerprint: p.fingerprint, startIp: p.ip } });
		}
	}

	private async unpair(b: Record<string, unknown>, res: ServerResponse, ip: string) {
		if (!isStr(b.deviceId, 36, 36) || typeof b.ts !== 'number' || !isStr(b.sig, 128)) {
			return json(res, 401, { error: 'unauthorized' });
		}
		const device = /^[0-9a-f-]{36}$/.test(b.deviceId) ? await this.store.getDevice(b.deviceId) : undefined;
		if (!device || Math.abs(Date.now() - b.ts) > UNPAIR_SKEW_MS || !verify(device.public_key, unpairMessage(device.id, b.ts), b.sig)) {
			return json(res, 401, { error: 'unauthorized' });
		}
		if (await this.store.revokeDevice(device.id)) {
			await this.store.audit('device.revoked', { userId: device.user_id, deviceId: device.id, ip, detail: { by: 'machine' } });
			await this.hooks.onRevoked(device.id, device.user_id);
		}
		res.writeHead(204);
		res.end();
	}
}
