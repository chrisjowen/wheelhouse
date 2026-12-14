import crypto from 'node:crypto';
import { pkceChallenge } from '../github.js';
import { Oidc, OidcError, signupDomainAllowed, type OidcIdentity } from '../oidc.js';
import type { Store } from '../store.js';
import { SessionCookies, requestCookie } from './session-cookie.js';
import type { AuthChallenge, AuthProvider, AuthorizationDecision, AuthorizationPolicy, GatewayAction, GatewayResource, Principal } from './spi.js';

const COOKIE = 'whc_oidc_session';
/** Binds a sign-in under way to the browser that started it, until the provider sends it back. */
const CHALLENGE_COOKIE = 'whc_oidc_signin';
const SESSION_TTL = 12 * 60 * 60_000;
const CHALLENGE_TTL = 10 * 60_000;
const MAX_CHALLENGES = 10_000;

export interface OidcAuthOptions {
	/** The issuer, exactly as its ID tokens' `iss` says it. */
	issuer: string;
	clientId: string;
	/** A confidential client's secret, from the environment; without one PKCE alone protects the code. */
	clientSecret?: string;
	/** What the sign-in pages call the provider. */
	name?: string;
	/** Other spellings of the issuer its ID tokens may carry (Google's `accounts.google.com`). */
	issuerAliases?: string[];
	/** Verified-email domains whose people get an account on their first sign-in. */
	signupDomains?: string[];
	/** Everyone the provider signs in gets an account: the provider itself limits who may use this client. */
	allowAnyAccount?: boolean;
}

/** Who the provider said signed in, as a Gateway user id (made on a first sign-in where allowed), or undefined to turn them away. */
export type OidcAccounts = (identity: OidcIdentity) => Promise<string | undefined>;

/** The provider signed someone in whom this Gateway turns away: no account, and none may be made for them. */
export class OidcSignInRefused extends Error {}

interface PendingSignIn {
	state: string;
	verifier: string;
	nonce: string;
	expires: number;
}

/**
 * Single sign-on with an OpenID Connect provider for the headless Gateway (`auth.provider: "oidc"`):
 * the authorization code flow with PKCE and a nonce (src/oidc.ts), then a signed session cookie.
 * It establishes identity only; whether that identity gets an account is `accounts`, and what it
 * may do is the AuthorizationPolicy's.
 */
export class OidcAuthProvider implements AuthProvider {
	readonly spiVersion = 1 as const;
	readonly name: string;
	private readonly oidc: Oidc;
	private readonly sessions = new SessionCookies(COOKIE, SESSION_TTL, 'Lax');
	private challenges = new Map<string, PendingSignIn>();

	constructor(
		options: OidcAuthOptions,
		/** The redirect URI registered with the provider: this Gateway's /auth/oidc/callback. */
		callback: string,
		private readonly accounts: OidcAccounts
	) {
		this.name = options.name || 'SSO';
		this.oidc = new Oidc({ issuer: options.issuer, clientId: options.clientId, clientSecret: options.clientSecret, name: this.name, issuerAliases: options.issuerAliases }, callback);
	}

	async authenticate(request: Request): Promise<Principal | undefined> {
		const session = this.sessions.read(request);
		return session ? { subject: session.sub, claims: { sessionId: session.sid } } : undefined;
	}

	/** Starts a sign-in: the challenge's `data.url` is where the browser goes, and its `id` the browser keeps (challengeCookie). */
	async begin(_request: Request): Promise<AuthChallenge> {
		this.trim();
		if (this.challenges.size >= MAX_CHALLENGES) throw new Error('too many pending sign-ins');
		const id = crypto.randomBytes(24).toString('base64url');
		const pending: PendingSignIn = {
			state: crypto.randomBytes(24).toString('base64url'),
			verifier: crypto.randomBytes(32).toString('base64url'),
			nonce: crypto.randomBytes(24).toString('base64url'),
			expires: Date.now() + CHALLENGE_TTL
		};
		const url = await this.oidc.authorizeUrl(pending.state, pkceChallenge(pending.verifier), pending.nonce);
		this.challenges.set(id, pending);
		return { id, kind: 'oidc', data: { url } };
	}

	/** Finishes a sign-in from the provider's redirect back (`request` is that callback), once. */
	async complete(request: Request, challenge: AuthChallenge): Promise<Principal> {
		const pending = this.challenges.get(challenge.id);
		this.challenges.delete(challenge.id);
		const query = new URL(request.url).searchParams;
		const state = Buffer.from(query.get('state') ?? '');
		const expected = Buffer.from(pending?.state ?? '');
		if (!pending || pending.expires <= Date.now() || challenge.kind !== 'oidc' || state.length !== expected.length || !crypto.timingSafeEqual(state, expected)) {
			throw new OidcError('That sign-in took too long, was already used, or started in another browser');
		}
		const code = query.get('code');
		if (!code) throw new OidcError(`${this.name} did not sign you in (${(query.get('error') ?? 'no code').replace(/[^a-z_]/g, '').slice(0, 40)})`);
		const identity = await this.oidc.signIn(code, pending.verifier, pending.nonce);
		const subject = await this.accounts(identity);
		if (!subject) throw new OidcSignInRefused(`This ${this.name} account may not use this Gateway`);
		return { subject, claims: { sessionId: crypto.randomBytes(18).toString('base64url') } };
	}

	async revoke(principal: Principal): Promise<void> {
		const sessionId = principal.claims?.sessionId;
		if (typeof sessionId === 'string') this.sessions.revoke(sessionId);
	}

	cookie(principal: Principal, secure: boolean): string {
		const sessionId = principal.claims?.sessionId;
		if (typeof sessionId !== 'string') throw new Error('invalid single sign-on principal');
		return this.sessions.issue(principal.subject, sessionId, secure);
	}

	clearCookie(secure: boolean): string {
		return this.sessions.clear(secure);
	}

	/** Lax, so it comes back on the provider's redirect to the callback, a top-level GET. */
	challengeCookie(id: string, secure: boolean): string {
		return `${CHALLENGE_COOKIE}=${id}; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(CHALLENGE_TTL / 1000)}${secure ? '; Secure' : ''}`;
	}

	clearChallengeCookie(secure: boolean): string {
		return `${CHALLENGE_COOKIE}=; Path=/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=0${secure ? '; Secure' : ''}`;
	}

	/** The sign-in under way that this browser started, by its cookie. */
	challengeOf(request: Request): AuthChallenge {
		return { id: requestCookie(request, CHALLENGE_COOKIE) ?? '', kind: 'oidc' };
	}

	private trim() {
		const now = Date.now();
		for (const [id, value] of this.challenges) if (value.expires <= now) this.challenges.delete(id);
		this.sessions.trim();
	}
}

/**
 * Gateway accounts for single sign-on: a linked identity signs in as its user (unless disabled);
 * a new one gets an account only with a verified email at one of `signupDomains`, or with
 * `allowAnyAccount`. Each sign-in refreshes the user's verified emails.
 */
export function oidcAccounts(store: Store, options: Pick<OidcAuthOptions, 'signupDomains' | 'allowAnyAccount'>): OidcAccounts {
	return async (identity) => {
		const known = await store.getUserByOidc(identity.issuer, identity.subject);
		if (known) {
			if (known.disabled_at) return undefined;
			await store.setEmails(known.id, identity.emails, 'oidc');
			return known.id;
		}
		const domains = options.signupDomains ?? [];
		const by = options.allowAnyAccount ? 'oidc' : domains.length && signupDomainAllowed(identity.emails, domains) ? 'domain' : undefined;
		if (!by) return undefined;
		const user = await store.createUser(identity.name, false);
		if (!(await store.linkOidc(user.id, identity))) {
			// Another sign-in of the same person made the account first: use theirs.
			await store.db.query('delete from users where id = $1', [user.id]);
			const winner = await store.getUserByOidc(identity.issuer, identity.subject);
			return winner && !winner.disabled_at ? winner.id : undefined;
		}
		await store.setEmails(user.id, identity.emails, 'oidc');
		await store.audit('account.created', { userId: user.id, detail: { oidc: identity.subject, by } });
		return user.id;
	};
}

/** Any signed-in account may decide pairings, each into its own account; the pages check the account is enabled. */
export class AccountPairingPolicy implements AuthorizationPolicy {
	readonly spiVersion = 1 as const;

	async authorize(_principal: Principal, action: GatewayAction, resource: GatewayResource): Promise<AuthorizationDecision> {
		const validAction = action === 'pairing.view' || action === 'pairing.approve' || action === 'pairing.deny';
		return validAction && resource.type === 'pairing' ? { allowed: true } : { allowed: false, reason: 'a signed-in account may only decide Gateway pairings' };
	}
}
