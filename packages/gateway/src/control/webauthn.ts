// Passkey ceremonies. Challenges live in memory a minute longer than the browser's prompt, keyed by
// a random ceremony id the browser sends back; the gateway runs as one replica (design.md, "Relay").
import crypto from 'node:crypto';
import {
	generateAuthenticationOptions,
	generateRegistrationOptions,
	verifyAuthenticationResponse,
	verifyRegistrationResponse,
	type AuthenticationResponseJSON,
	type AuthenticatorTransport,
	type RegistrationResponseJSON
} from '@simplewebauthn/server';
import { decodeCredentialPublicKey } from '@simplewebauthn/server/helpers';
import { controlOrigin, type Config } from '../config.js';
import { PASSKEY_ALGS, b64u, fromB64u, type PinnedPasskey } from '../protocol.js';
import type { Passkey, Store, User } from '../store.js';

/** How long the browser's passkey prompt stays open. A first save to a password manager can mean
 * signing in to it and setting a PIN first, which outruns the 60 s default. */
export const PROMPT_TIMEOUT = 5 * 60_000;
const CEREMONY_TTL = PROMPT_TIMEOUT + 60_000;
export const MAX_CEREMONIES = 10_000;

interface Ceremony {
	kind: 'register' | 'authenticate';
	challenge: string;
	expires: number;
	/** For registration: whose passkey this becomes. */
	webauthnUserId?: string;
	/** Free-form binding checked by the caller (an invite id, a session id). */
	bind: string;
}

export class Passkeys {
	private ceremonies = new Map<string, Ceremony>();

	constructor(
		private config: Config,
		private store: Store
	) {}

	private put(c: Ceremony): string {
		// Every ceremony has the same lifetime, so insertion order is expiry order: drop from the
		// front while expired, or while full (oldest first).
		const now = Date.now();
		for (const [k, v] of this.ceremonies) {
			if (v.expires >= now && this.ceremonies.size < MAX_CEREMONIES) break;
			this.ceremonies.delete(k);
		}
		const id = crypto.randomBytes(18).toString('base64url');
		this.ceremonies.set(id, c);
		return id;
	}

	private take(id: unknown, kind: Ceremony['kind'], bind: string): Ceremony | undefined {
		if (typeof id !== 'string') return undefined;
		const c = this.ceremonies.get(id);
		this.ceremonies.delete(id);
		if (!c || c.kind !== kind || c.bind !== bind || c.expires < Date.now()) return undefined;
		return c;
	}

	async registrationOptions(user: { webauthn_user_id: string; name: string }, existing: Passkey[], bind: string) {
		const options = await generateRegistrationOptions({
			rpName: this.config.rpName,
			rpID: this.config.rpId,
			userName: user.name,
			userDisplayName: user.name,
			timeout: PROMPT_TIMEOUT,
			userID: Buffer.from(user.webauthn_user_id, 'base64url'),
			attestationType: 'none',
			authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
			// Only keys a machine can pin (pinnable, PASSKEY_ALGS): on a runtime with post-quantum
			// WebCrypto (Node 24) the library's default puts ML-DSA-44 first, and browsers that offer it
			// would make a passkey no machine can check.
			supportedAlgorithmIDs: [-8, -7, -257] satisfies (typeof PASSKEY_ALGS)[number][],
			excludeCredentials: existing.map((p) => ({
				id: p.id,
				transports: splitTransports(p.transports)
			}))
		});
		const ceremonyId = this.put({
			kind: 'register',
			challenge: options.challenge,
			expires: Date.now() + CEREMONY_TTL,
			webauthnUserId: user.webauthn_user_id,
			bind
		});
		return { ceremonyId, options };
	}

	/** Verifies a registration; returns the new credential, not yet stored. */
	async verifyRegistration(ceremonyId: unknown, response: unknown, bind: string) {
		const c = this.take(ceremonyId, 'register', bind);
		if (!c || !response || typeof response !== 'object') return undefined;
		try {
			const r = await verifyRegistrationResponse({
				response: response as RegistrationResponseJSON,
				expectedChallenge: c.challenge,
				expectedOrigin: controlOrigin(this.config),
				expectedRPID: this.config.rpId,
				requireUserVerification: true
			});
			if (!r.verified || !r.registrationInfo) return undefined;
			const cred = r.registrationInfo.credential;
			return {
				webauthnUserId: c.webauthnUserId!,
				id: cred.id,
				publicKey: Buffer.from(cred.publicKey).toString('base64url'),
				counter: cred.counter,
				transports: (cred.transports ?? []).join(',')
			};
		} catch {
			return undefined;
		}
	}

	/** Options for a passkey sign-in; `challenge` (b64u) when a connector chose it (protocol.md §6.6). */
	async authenticationOptions(bind: string, allow?: Passkey[], challenge?: string) {
		const options = await generateAuthenticationOptions({
			rpID: this.config.rpId,
			timeout: PROMPT_TIMEOUT,
			userVerification: 'required',
			allowCredentials: allow?.map((p) => ({ id: p.id, transports: splitTransports(p.transports) })),
			...(challenge ? { challenge: new Uint8Array(fromB64u(challenge)) } : {})
		});
		const ceremonyId = this.put({
			kind: 'authenticate',
			challenge: options.challenge,
			expires: Date.now() + CEREMONY_TTL,
			bind
		});
		return { ceremonyId, options };
	}

	/**
	 * Options for signing a connector's challenge that only the connector checks (protocol.md §6.6,
	 * pins.update): no ceremony is kept.
	 */
	optionsFor(challenge: string, allow: Passkey[]) {
		return generateAuthenticationOptions({
			rpID: this.config.rpId,
			timeout: PROMPT_TIMEOUT,
			userVerification: 'required',
			allowCredentials: allow.map((p) => ({ id: p.id, transports: splitTransports(p.transports) })),
			challenge: new Uint8Array(fromB64u(challenge))
		});
	}

	/** Verifies a passkey sign-in; returns the user it belongs to. */
	async verifyAuthentication(ceremonyId: unknown, response: unknown, bind: string): Promise<User | undefined> {
		const c = this.take(ceremonyId, 'authenticate', bind);
		if (!c || !response || typeof response !== 'object') return undefined;
		const resp = response as AuthenticationResponseJSON;
		if (typeof resp.id !== 'string') return undefined;
		const passkey = await this.store.getPasskey(resp.id);
		if (!passkey) return undefined;
		const user = await this.store.getUser(passkey.user_id);
		if (!user || user.disabled_at) return undefined;
		// A discoverable credential names its user; it must be the passkey's owner.
		if (resp.response?.userHandle && resp.response.userHandle !== user.webauthn_user_id) return undefined;
		try {
			const r = await verifyAuthenticationResponse({
				response: resp,
				expectedChallenge: c.challenge,
				expectedOrigin: controlOrigin(this.config),
				expectedRPID: this.config.rpId,
				requireUserVerification: true,
				credential: {
					id: passkey.id,
					publicKey: Buffer.from(passkey.public_key, 'base64url'),
					counter: passkey.counter,
					transports: splitTransports(passkey.transports)
				}
			});
			if (!r.verified) return undefined;
			await this.store.usePasskey(passkey.id, r.authenticationInfo.newCounter);
			return user;
		} catch {
			return undefined;
		}
	}
}

function splitTransports(s: string): AuthenticatorTransport[] | undefined {
	return s ? (s.split(',') as AuthenticatorTransport[]) : undefined;
}

/**
 * A stored passkey as the connector pins it (protocol.md §2.1): its COSE public key as SPKI DER.
 * Undefined for a key type the connector can't check.
 */
export function pinnable(p: Passkey): PinnedPasskey | undefined {
	try {
		const cose = decodeCredentialPublicKey(new Uint8Array(fromB64u(p.public_key))) as unknown as Map<number, unknown>;
		const alg = Number(cose.get(3));
		const b = (k: number) => b64u(cose.get(k) as Uint8Array);
		const kty = cose.get(1);
		const jwk =
			kty === 2 && cose.get(-1) === 1
				? { kty: 'EC', crv: 'P-256', x: b(-2), y: b(-3) }
				: kty === 1 && cose.get(-1) === 6
					? { kty: 'OKP', crv: 'Ed25519', x: b(-2) }
					: kty === 3
						? { kty: 'RSA', n: b(-1), e: b(-2) }
						: undefined;
		if (!jwk || !(PASSKEY_ALGS as readonly number[]).includes(alg)) return undefined;
		const spki = crypto.createPublicKey({ key: jwk, format: 'jwk' }).export({ format: 'der', type: 'spki' });
		return { id: p.id, publicKey: b64u(spki), alg, name: p.name };
	} catch {
		return undefined;
	}
}
