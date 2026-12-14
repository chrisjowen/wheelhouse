import crypto from 'node:crypto';
import type { Config } from '../config.js';
import type { Store, User } from '../store.js';
import { SessionCookies } from './session-cookie.js';
import type { AuthChallenge, AuthProvider, AuthorizationDecision, AuthorizationPolicy, GatewayAction, GatewayResource, Principal } from './spi.js';

const COOKIE = 'whc_local_session';
const SESSION_TTL = 12 * 60 * 60_000;
const CHALLENGE_TTL = 10 * 60_000;
const LOGIN_WINDOW = 15 * 60_000;
const LOGIN_LIMIT = 8;
const MAX_CHALLENGES = 10_000;

export interface LocalAuthOptions {
	username: string;
	password: string;
}

interface LoginChallenge {
	csrf: string;
	ip: string;
	expires: number;
}

function uuidFrom(value: string): string {
	const bytes = crypto.createHash('sha256').update(value).digest().subarray(0, 16);
	bytes[6] = (bytes[6]! & 0x0f) | 0x40;
	bytes[8] = (bytes[8]! & 0x3f) | 0x80;
	const hex = bytes.toString('hex');
	return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function same(a: Buffer, b: Buffer): boolean {
	return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function safeHash(value: string): Buffer {
	return crypto.createHash('sha256').update(value).digest();
}

/** Local, single-owner password sign-in. Identity is established here; policy is a separate adapter. */
export class LocalAuthProvider implements AuthProvider {
	readonly spiVersion = 1 as const;
	readonly ownerId: string;
	readonly ownerName: string;
	private readonly usernameHash: Buffer;
	private readonly passwordSalt = crypto.randomBytes(16);
	private readonly passwordHash: Buffer;
	private readonly sessions = new SessionCookies(COOKIE, SESSION_TTL);
	private challenges = new Map<string, LoginChallenge>();
	private attempts = new Map<string, { count: number; since: number }>();

	constructor(options: LocalAuthOptions) {
		const username = options.username.trim();
		if (!username || username.length > 80) throw new Error('local auth username must be 1–80 characters');
		if (options.password.length < 12 || options.password.length > 1024) throw new Error('local auth password must be 12–1024 characters');
		this.ownerName = username;
		this.ownerId = uuidFrom(`wheelhouse-gateway-local-owner\0${username.toLowerCase()}`);
		this.usernameHash = safeHash(username);
		this.passwordHash = crypto.scryptSync(options.password, this.passwordSalt, 32);
	}

	/** Ensure the owner identity exists in Gateway storage before pairing requests can use it. */
	async ensureOwner(store: Store): Promise<User> {
		let user = await store.getUser(this.ownerId);
		if (!user) {
			await store.db.query(
				'insert into users (id, name, is_admin, webauthn_user_id, created_at) values ($1,$2,true,$3,$4) on conflict (id) do nothing',
				[this.ownerId, this.ownerName, crypto.randomBytes(16).toString('base64url'), Date.now()]
			);
			user = await store.getUser(this.ownerId);
		}
		if (!user || user.disabled_at) throw new Error('the configured local Gateway owner is disabled or unavailable');
		return user;
	}

	async authenticate(request: Request): Promise<Principal | undefined> {
		const session = this.sessions.read(request);
		if (!session || session.sub !== this.ownerId) return undefined;
		return { subject: session.sub, claims: { sessionId: session.sid } };
	}

	async begin(request: Request): Promise<AuthChallenge> {
		const ip = request.headers.get('x-gateway-client-ip') || 'unknown';
		this.trimChallenges();
		if (this.challenges.size >= MAX_CHALLENGES) throw new Error('too many pending local sign-in challenges');
		const attempts = this.attempts.get(ip);
		if (attempts && attempts.since + LOGIN_WINDOW > Date.now() && attempts.count >= LOGIN_LIMIT) {
			throw new Error('too many local sign-in attempts; try again later');
		}
		const id = crypto.randomBytes(18).toString('base64url');
		const csrf = crypto.randomBytes(24).toString('base64url');
		this.challenges.set(id, { csrf, ip, expires: Date.now() + CHALLENGE_TTL });
		return { id, kind: 'local-password', data: { csrf } };
	}

	async complete(request: Request, challenge: AuthChallenge): Promise<Principal> {
		const pending = this.challenges.get(challenge.id);
		this.challenges.delete(challenge.id);
		let input: Record<string, unknown> = {};
		try {
			const value: unknown = await request.json();
			if (value && typeof value === 'object' && !Array.isArray(value)) input = value as Record<string, unknown>;
		} catch {
			// Report one generic credential error below.
		}
		const attempts = this.attempts.get(pending?.ip ?? 'unknown');
		if (!attempts || attempts.since + LOGIN_WINDOW <= Date.now()) this.attempts.set(pending?.ip ?? 'unknown', { count: 1, since: Date.now() });
		else attempts.count++;
		const suppliedUsername = typeof input.username === 'string' ? input.username : '';
		const suppliedPassword = typeof input.password === 'string' && input.password.length <= 1024 ? input.password : '';
		const usernameMatches = same(safeHash(suppliedUsername.trim()), this.usernameHash);
		const passwordMatches = same(crypto.scryptSync(suppliedPassword, this.passwordSalt, 32), this.passwordHash);
		const expectedCsrf = typeof challenge.data?.csrf === 'string' ? challenge.data.csrf : '';
		const suppliedCsrf = typeof input.csrf === 'string' ? input.csrf : '';
		const challengeMatches = !!pending && pending.expires > Date.now() && challenge.kind === 'local-password' &&
			same(Buffer.from(expectedCsrf), Buffer.from(pending.csrf)) && same(Buffer.from(suppliedCsrf), Buffer.from(pending.csrf));
		if (!challengeMatches || !usernameMatches || !passwordMatches) throw new Error('invalid local sign-in');
		return { subject: this.ownerId, claims: { sessionId: crypto.randomBytes(18).toString('base64url') } };
	}

	async revoke(principal: Principal): Promise<void> {
		const sessionId = principal.claims?.sessionId;
		if (typeof sessionId === 'string') this.sessions.revoke(sessionId);
	}

	cookie(principal: Principal, secure: boolean): string {
		const sessionId = principal.claims?.sessionId;
		if (principal.subject !== this.ownerId || typeof sessionId !== 'string') throw new Error('invalid local principal');
		return this.sessions.issue(principal.subject, sessionId, secure);
	}

	clearCookie(secure: boolean): string {
		return this.sessions.clear(secure);
	}

	private trimChallenges() {
		const now = Date.now();
		for (const [id, value] of this.challenges) if (value.expires <= now) this.challenges.delete(id);
		for (const [ip, value] of this.attempts) if (value.since + LOGIN_WINDOW <= now) this.attempts.delete(ip);
		this.sessions.trim();
	}
}

/** Pairing permission is deliberately independent of the provider that authenticated the owner. */
export class LocalOwnerAuthorizationPolicy implements AuthorizationPolicy {
	readonly spiVersion = 1 as const;

	constructor(private readonly ownerId: string) {}

	async authorize(principal: Principal, action: GatewayAction, resource: GatewayResource): Promise<AuthorizationDecision> {
		const validAction = action === 'pairing.view' || action === 'pairing.approve' || action === 'pairing.deny';
		return principal.subject === this.ownerId && validAction && resource.type === 'pairing'
			? { allowed: true }
			: { allowed: false, reason: 'the local owner may only decide Gateway pairings' };
	}
}

export function localSessionId(principal: Principal): string | undefined {
	const value = principal.claims?.sessionId;
	return typeof value === 'string' ? value : undefined;
}

export function isLoopbackHost(hostname: string): boolean {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127(?:\.\d{1,3}){3}$/.test(host);
}

export function localOwnerIsLoopback(config: Config): boolean {
	return isLoopbackHost(config.controlHost);
}
