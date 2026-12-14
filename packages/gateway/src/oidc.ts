// Signing in with an OpenID Connect provider (docs/design.md, "Single sign-on"): the authorization
// code flow with PKCE, for Google (googleOidc) and for a self-hosted gateway's own identity provider
// (Okta, Entra ID, Keycloak, Authentik and the like). Both the control plane and the headless
// gateway use it (src/gateway/oidc-auth.ts).
import crypto from 'node:crypto';

export interface OidcConfig {
	/** The issuer, exactly as its ID tokens' `iss` says it: an https URL (http only on loopback, for development). */
	issuer: string;
	clientId: string;
	/** A confidential client's secret; without one the gateway is a public client and PKCE alone protects the code. */
	clientSecret?: string;
	/** What the sign-in button calls this provider: "Sign in with <name>". */
	name: string;
	/** Other spellings of the issuer its ID tokens may carry in `iss` (Google's `accounts.google.com`). */
	issuerAliases?: string[];
}

/** Google's issuer (developers.google.com/identity/openid-connect/openid-connect). */
export const GOOGLE_ISSUER = 'https://accounts.google.com';

/** Signing in with Google: its issuer, under both the names its ID tokens use, for this OAuth client. */
export function googleOidc(clientId: string, clientSecret: string): OidcConfig {
	return { issuer: GOOGLE_ISSUER, clientId, clientSecret, name: 'Google', issuerAliases: ['accounts.google.com'] };
}

/** Who the provider says signed in. */
export interface OidcIdentity {
	issuer: string;
	/** The provider's stable id for the person (`sub`): what an account is linked to, never the email. */
	subject: string;
	name: string;
	/** Verified email addresses, lower-case: the provider's `email` when it says `email_verified`. */
	emails: string[];
}

export class OidcError extends Error {}

/** OpenID Connect asks for these and no more: who you are, your name and your email. */
export const OIDC_SCOPES = ['openid', 'email', 'profile'] as const;

interface Discovery {
	issuer: string;
	authorization_endpoint: string;
	token_endpoint: string;
	jwks_uri: string;
	userinfo_endpoint?: string;
	token_endpoint_auth_methods_supported?: string[];
}

interface Jwk {
	kty?: string;
	kid?: string;
	use?: string;
	alg?: string;
	[k: string]: unknown;
}

const TIMEOUT_MS = 10_000;
/** How long discovery and signing keys are kept before they are fetched again. */
const CACHE_MS = 60 * 60_000;
/** An ID token signed with a key not yet seen fetches the keys again, at most this often. */
const REFETCH_MS = 30_000;
/** Clock difference allowed between the provider and the gateway. */
const SKEW_S = 120;

/** The signature algorithms accepted on an ID token: asymmetric only, so never `none` or a shared-secret HMAC. */
const ALGORITHMS: Record<string, { kty: string; hash: string | null; pss?: boolean; ec?: boolean }> = {
	RS256: { kty: 'RSA', hash: 'sha256' },
	RS384: { kty: 'RSA', hash: 'sha384' },
	RS512: { kty: 'RSA', hash: 'sha512' },
	PS256: { kty: 'RSA', hash: 'sha256', pss: true },
	PS384: { kty: 'RSA', hash: 'sha384', pss: true },
	PS512: { kty: 'RSA', hash: 'sha512', pss: true },
	ES256: { kty: 'EC', hash: 'sha256', ec: true },
	ES384: { kty: 'EC', hash: 'sha384', ec: true },
	ES512: { kty: 'EC', hash: 'sha512', ec: true },
	EdDSA: { kty: 'OKP', hash: null }
};

const isLoopback = (host: string) => {
	const h = host.toLowerCase().replace(/^\[|\]$/g, '');
	return h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^127(?:\.\d{1,3}){3}$/.test(h);
};

/**
 * An issuer URL a gateway may trust: https with no credentials, query or fragment, or plain http
 * only on a loopback host (a local identity provider while developing). Returns it unchanged, since
 * an ID token's `iss` must match it exactly (some end in a slash); throws a sentence naming `what` otherwise.
 */
export function oidcIssuer(value: string, what: string): string {
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error(`${what} must be an https URL`);
	}
	if (url.username || url.password || url.search || url.hash) throw new Error(`${what} must be an https URL without credentials, query or fragment`);
	if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopback(url.hostname))) throw new Error(`${what} must be an https URL (http only on loopback)`);
	return value;
}

/** Whether a URL the provider named is one the gateway may call: https, or http for a loopback issuer. */
function endpointOk(value: unknown, issuer: URL): value is string {
	if (typeof value !== 'string') return false;
	try {
		const u = new URL(value);
		return !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && issuer.protocol === 'http:' && isLoopback(u.hostname)));
	} catch {
		return false;
	}
}

const b64json = (part: string): Record<string, unknown> => {
	const v: unknown = JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
	if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
	return v as Record<string, unknown>;
};

/** The relying party for one configured provider. */
export class Oidc {
	private discovery?: { at: number; value: Promise<Discovery> };
	private keys?: { at: number; value: Promise<Jwk[]> };

	constructor(
		readonly c: OidcConfig,
		/** The redirect URI registered with the provider, on this gateway. */
		readonly callback: string,
		/** The current time in milliseconds; tests move it. */
		private now: () => number = Date.now
	) {}

	/** Where the browser goes to sign in. `challenge` is the PKCE S256 challenge; `nonce` binds the ID token to this sign-in. */
	async authorizeUrl(state: string, challenge: string, nonce: string): Promise<string> {
		const d = await this.discover();
		const u = new URL(d.authorization_endpoint);
		for (const [k, v] of Object.entries({
			response_type: 'code',
			client_id: this.c.clientId,
			redirect_uri: this.callback,
			scope: OIDC_SCOPES.join(' '),
			state,
			nonce,
			code_challenge: challenge,
			code_challenge_method: 'S256'
		}))
			u.searchParams.set(k, v);
		return u.href;
	}

	/** Trades the callback's code for an ID token, checks it, and says who signed in. */
	async signIn(code: string, verifier: string, nonce: string): Promise<OidcIdentity> {
		const d = await this.discover();
		const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: this.callback, code_verifier: verifier });
		const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };
		const methods = d.token_endpoint_auth_methods_supported;
		if (!this.c.clientSecret) form.set('client_id', this.c.clientId);
		else if (!methods || methods.includes('client_secret_basic')) {
			// RFC 6749 §2.3.1: each part form-encoded before Basic encoding.
			const enc = (s: string) => encodeURIComponent(s).replace(/%20/g, '+');
			headers.authorization = `Basic ${Buffer.from(`${enc(this.c.clientId)}:${enc(this.c.clientSecret)}`).toString('base64')}`;
		} else if (methods.includes('client_secret_post')) {
			form.set('client_id', this.c.clientId);
			form.set('client_secret', this.c.clientSecret);
		} else throw new OidcError(`${this.c.name} accepts neither client_secret_basic nor client_secret_post`);
		const r = await fetch(d.token_endpoint, { method: 'POST', headers, body: form, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) }).catch(() => {
			throw new OidcError(`${this.c.name} could not be reached for a token`);
		});
		const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
		if (!r.ok || typeof data.id_token !== 'string') {
			// Never echo anything else the provider sent.
			throw new OidcError(`${this.c.name} did not give an ID token (${typeof data.error === 'string' ? data.error.replace(/[^a-z_]/g, '').slice(0, 60) : r.status})`);
		}
		const claims = await this.verify(data.id_token, d, nonce);
		const subject = claims.sub as string;
		let profile: Record<string, unknown> = claims;
		// Some providers leave the email out of the ID token and give it only from userinfo.
		if (typeof claims.email !== 'string' && d.userinfo_endpoint && typeof data.access_token === 'string') {
			const info = await this.userinfo(d.userinfo_endpoint, data.access_token);
			if (info.sub === subject) profile = { ...claims, ...info, sub: subject };
		}
		return { issuer: d.issuer, subject, name: displayName(profile, subject), emails: verifiedEmails(profile) };
	}

	/** The ID token's claims, once its signature, issuer, audience, times and nonce check out. */
	private async verify(token: string, d: Discovery, nonce: string): Promise<Record<string, unknown>> {
		const parts = token.split('.');
		if (parts.length !== 3) throw new OidcError(`${this.c.name} gave a malformed ID token`);
		let header: Record<string, unknown>;
		let claims: Record<string, unknown>;
		try {
			header = b64json(parts[0]!);
			claims = b64json(parts[1]!);
		} catch {
			throw new OidcError(`${this.c.name} gave a malformed ID token`);
		}
		const alg = typeof header.alg === 'string' ? ALGORITHMS[header.alg] : undefined;
		if (!alg || header.crit !== undefined) throw new OidcError(`${this.c.name} signed its ID token in a way this gateway does not accept`);
		const kid = typeof header.kid === 'string' ? header.kid : undefined;
		const key = await this.key(kid, header.alg as string, alg.kty);
		const data = Buffer.from(`${parts[0]}.${parts[1]}`);
		const signature = Buffer.from(parts[2]!, 'base64url');
		let ok = false;
		try {
			const opts = alg.pss
				? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }
				: alg.ec
					? { key, dsaEncoding: 'ieee-p1363' as const }
					: key;
			ok = crypto.verify(alg.hash, data, opts, signature);
		} catch {
			ok = false;
		}
		if (!ok) throw new OidcError(`${this.c.name} gave an ID token whose signature does not check out`);
		const now = Math.floor(this.now() / 1000);
		const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
		const bad =
			claims.iss !== d.issuer && !(typeof claims.iss === 'string' && this.c.issuerAliases?.includes(claims.iss))
				? 'issuer'
				: !aud.includes(this.c.clientId) || (claims.azp !== undefined && claims.azp !== this.c.clientId)
					? 'audience'
					: typeof claims.exp !== 'number' || claims.exp + SKEW_S < now
						? 'expiry'
						: typeof claims.iat !== 'number' || claims.iat - SKEW_S > now
							? 'issue time'
							: claims.nonce !== nonce
								? 'nonce'
								: typeof claims.sub !== 'string' || !claims.sub || claims.sub.length > 255
									? 'subject'
									: undefined;
		if (bad) throw new OidcError(`${this.c.name} gave an ID token with the wrong ${bad}`);
		return claims;
	}

	/** The provider's signing key for `kid`, fetching the key set again once when it is not there. */
	private async key(kid: string | undefined, alg: string, kty: string): Promise<crypto.KeyObject> {
		const pick = (keys: Jwk[]) => {
			const usable = keys.filter((k) => k.kty === kty && (k.use === undefined || k.use === 'sig') && (k.alg === undefined || k.alg === alg));
			return kid === undefined ? (usable.length === 1 ? usable[0] : undefined) : usable.find((k) => k.kid === kid);
		};
		let jwk = pick(await this.jwks(false));
		if (!jwk && this.keys && this.now() - this.keys.at > REFETCH_MS) jwk = pick(await this.jwks(true));
		if (!jwk) throw new OidcError(`${this.c.name} signed its ID token with a key it does not publish`);
		try {
			return crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' });
		} catch {
			throw new OidcError(`${this.c.name} publishes a signing key this gateway cannot read`);
		}
	}

	private async jwks(refresh: boolean): Promise<Jwk[]> {
		if (refresh || !this.keys || this.now() - this.keys.at > CACHE_MS) {
			const at = this.now();
			const value = this.discover().then(async (d) => {
				const body = await this.getJson(d.jwks_uri, 'its signing keys');
				if (!Array.isArray(body.keys)) throw new OidcError(`${this.c.name} published no signing keys`);
				return body.keys.filter((k): k is Jwk => !!k && typeof k === 'object');
			});
			this.keys = { at, value };
			value.catch(() => {
				if (this.keys?.value === value) this.keys = undefined;
			});
		}
		return this.keys.value;
	}

	/** The provider's discovery document (OpenID Connect Discovery 1.0), checked and kept a while. */
	discover(): Promise<Discovery> {
		if (!this.discovery || this.now() - this.discovery.at > CACHE_MS) {
			const value = this.getJson(`${this.c.issuer.replace(/\/+$/, '')}/.well-known/openid-configuration`, 'its configuration').then((d) => {
				const issuer = new URL(this.c.issuer);
				if (d.issuer !== this.c.issuer) throw new OidcError(`${this.c.name} names another issuer than the one configured`);
				for (const k of ['authorization_endpoint', 'token_endpoint', 'jwks_uri'] as const) {
					if (!endpointOk(d[k], issuer)) throw new OidcError(`${this.c.name} gave no usable ${k}`);
				}
				if (d.userinfo_endpoint !== undefined && !endpointOk(d.userinfo_endpoint, issuer)) delete d.userinfo_endpoint;
				const methods = d.token_endpoint_auth_methods_supported;
				if (methods !== undefined && (!Array.isArray(methods) || methods.some((m) => typeof m !== 'string'))) delete d.token_endpoint_auth_methods_supported;
				return d as unknown as Discovery;
			});
			this.discovery = { at: this.now(), value };
			value.catch(() => {
				if (this.discovery?.value === value) this.discovery = undefined;
			});
		}
		return this.discovery.value;
	}

	private async userinfo(url: string, token: string): Promise<Record<string, unknown>> {
		try {
			return await this.getJson(url, 'who signed in', { authorization: `Bearer ${token}` });
		} catch {
			return {};
		}
	}

	private async getJson(url: string, what: string, headers: Record<string, string> = {}): Promise<Record<string, unknown>> {
		let r: Response;
		try {
			r = await fetch(url, { headers: { accept: 'application/json', ...headers }, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT_MS) });
		} catch {
			throw new OidcError(`${this.c.name} could not be reached for ${what}`);
		}
		const body: unknown = await r.json().catch(() => undefined);
		if (!r.ok || !body || typeof body !== 'object' || Array.isArray(body)) throw new OidcError(`${this.c.name} did not give ${what} (${r.status})`);
		return body as Record<string, unknown>;
	}
}

function displayName(claims: Record<string, unknown>, subject: string): string {
	for (const k of ['name', 'preferred_username', 'email']) {
		const v = claims[k];
		if (typeof v === 'string' && v.trim()) return v.trim().slice(0, 60);
	}
	return subject.slice(0, 60);
}

/** The profile's email, when the provider says it is verified (some send `"true"`, a string). */
function verifiedEmails(claims: Record<string, unknown>): string[] {
	const email = claims.email;
	const verified = claims.email_verified === true || claims.email_verified === 'true';
	return verified && typeof email === 'string' && /^[^\s@,]+@[^\s@,]+$/.test(email) && email.length <= 254 ? [email.toLowerCase()] : [];
}

/** May an account be made without an invite for these verified emails (WHC_SIGNUP_DOMAINS)? Exact domains only, never their subdomains. */
export function signupDomainAllowed(emails: readonly string[], domains: readonly string[]): boolean {
	return emails.some((e) => domains.includes(e.slice(e.lastIndexOf('@') + 1).toLowerCase()));
}
