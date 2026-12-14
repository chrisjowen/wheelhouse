// Signing in with GitHub (design.md, "Sign-in"): a GitHub OAuth App's web flow with PKCE. The
// token it gives is the user's GitHub credentials for their hosted machines (hosted.md, "GitHub on
// the machine"), so the gateway keeps it sealed with a key only it has.
import crypto from 'node:crypto';

/**
 * What signing in asks for, and no more: `user:email` to read verified email addresses
 * (docs/teams.md, "Companies and the Viewer role": which company's dev portals this person may
 * read). Who you are needs no scope at all.
 */
export const SIGNIN_SCOPES = ['user:email'] as const;

/**
 * What a hosted machine's token needs on top, asked for only when someone launches one
 * (hosted.md, "GitHub on the machine"): `repo` to clone, push and open pull requests on private
 * repositories, `read:org` because `gh auth login` refuses a token without it, and `workflow`
 * because GitHub refuses a push that changes .github/workflows without it.
 */
export const MACHINE_SCOPES = ['repo', 'read:org', 'workflow'] as const;

/** Whether a token GitHub granted these scopes can be a hosted machine's credentials. */
export const machineReady = (scopes: readonly string[]) => MACHINE_SCOPES.every((s) => scopes.includes(s));

export interface GithubConfig {
	clientId: string;
	clientSecret: string;
	/** Where people sign in (default https://github.com), and the REST API (default https://api.github.com). */
	web: string;
	api: string;
	/** GitHub logins (lower case) that may make an account without an invite. */
	allow: ReadonlySet<string>;
}

export interface GithubIdentity {
	id: number;
	login: string;
	name: string;
}

/** A user's GitHub credentials, as handed to their hosted machines. */
export interface GithubCredentials extends GithubIdentity {
	token: string;
}

export class GithubError extends Error {}

const TIMEOUT_MS = 10_000;

export class Github {
	private key: Buffer;

	constructor(
		readonly c: GithubConfig,
		/** The callback the OAuth App names, on this gateway. */
		readonly callback: string
	) {
		// Sealing key for stored tokens: from the client secret, so there is no second secret to
		// keep. A new client secret leaves the old tokens unreadable; each user's next sign-in for machines stores a new one.
		this.key = Buffer.from(crypto.hkdfSync('sha256', c.clientSecret, 'wheelhouse-cloud', 'github token seal v1', 32));
	}

	/**
	 * Where the browser goes to sign in. `challenge` is the PKCE S256 challenge. `machines` asks for
	 * what a hosted machine needs too; GitHub asks the user to consent to the scopes it adds.
	 */
	authorizeUrl(state: string, challenge: string, machines = false): string {
		const u = new URL('/login/oauth/authorize', this.c.web);
		u.search = new URLSearchParams({
			client_id: this.c.clientId,
			redirect_uri: this.callback,
			scope: (machines ? [...MACHINE_SCOPES, ...SIGNIN_SCOPES] : SIGNIN_SCOPES).join(' '),
			state,
			code_challenge: challenge,
			code_challenge_method: 'S256',
			allow_signup: 'true'
		}).toString();
		return u.href;
	}

	/** Trades the callback's code for a token. */
	async exchange(code: string, verifier: string): Promise<{ token: string; scopes: string[] }> {
		const r = await fetch(new URL('/login/oauth/access_token', this.c.web), {
			method: 'POST',
			headers: { accept: 'application/json', 'content-type': 'application/json' },
			body: JSON.stringify({ client_id: this.c.clientId, client_secret: this.c.clientSecret, code, redirect_uri: this.callback, code_verifier: verifier }),
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		const data = (await r.json().catch(() => ({}))) as Record<string, unknown>;
		if (!r.ok || typeof data.access_token !== 'string' || !data.access_token) {
			// GitHub answers a bad code with 200 and an `error`; never echo anything else it sent.
			throw new GithubError(`GitHub did not give a token (${typeof data.error === 'string' ? data.error.slice(0, 60) : r.status})`);
		}
		const scopes = typeof data.scope === 'string' ? data.scope.split(/[ ,]+/).filter(Boolean) : [];
		return { token: data.access_token, scopes };
	}

	/** Who the token belongs to. */
	async user(token: string): Promise<GithubIdentity> {
		const r = await fetch(new URL('/user', this.c.api), {
			headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'wheelhouse-cloud', 'x-github-api-version': '2022-11-28' },
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		const u = (await r.json().catch(() => ({}))) as Record<string, unknown>;
		if (!r.ok || typeof u.id !== 'number' || typeof u.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(u.login)) {
			throw new GithubError(`GitHub did not say who signed in (${r.status})`);
		}
		const name = typeof u.name === 'string' && u.name.trim() ? u.name.trim().slice(0, 60) : u.login;
		return { id: u.id, login: u.login, name };
	}

	/** This token's verified email addresses, lower-case (GitHub's `GET /user/emails`). */
	async emails(token: string): Promise<string[]> {
		const r = await fetch(new URL('/user/emails', this.c.api), {
			headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'wheelhouse-cloud', 'x-github-api-version': '2022-11-28' },
			signal: AbortSignal.timeout(TIMEOUT_MS)
		});
		const list = await r.json().catch(() => undefined);
		if (!r.ok || !Array.isArray(list)) throw new GithubError(`GitHub did not give its emails (${r.status})`);
		return list
			.filter((e): e is { email: string; verified: boolean } => !!e && typeof e === 'object' && e.verified === true && typeof e.email === 'string')
			.map((e) => e.email.toLowerCase());
	}

	/** Revokes one token for good (GitHub's "delete an app token"). False when GitHub didn't. */
	async revoke(token: string): Promise<boolean> {
		try {
			const r = await fetch(new URL(`/applications/${encodeURIComponent(this.c.clientId)}/token`, this.c.api), {
				method: 'DELETE',
				headers: {
					accept: 'application/vnd.github+json',
					authorization: `Basic ${Buffer.from(`${this.c.clientId}:${this.c.clientSecret}`).toString('base64')}`,
					'content-type': 'application/json',
					'user-agent': 'wheelhouse-cloud',
					'x-github-api-version': '2022-11-28'
				},
				body: JSON.stringify({ access_token: token }),
				signal: AbortSignal.timeout(TIMEOUT_MS)
			});
			// 404: already gone (revoked by the user on GitHub, or expired).
			return r.status === 204 || r.status === 404;
		} catch {
			return false;
		}
	}

	/** May this GitHub login make an account without an invite? */
	allowed(login: string): boolean {
		return this.c.allow.has(login.toLowerCase());
	}

	/** A token sealed for the database (AES-256-GCM). */
	seal(token: string): string {
		const iv = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv('aes-256-gcm', this.key, iv);
		const sealed = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
		return ['v1', iv, sealed, cipher.getAuthTag()].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
	}

	/** The token a seal holds, or undefined when it can't be opened (made with another client secret). */
	open(sealed: string | null | undefined): string | undefined {
		const [v, iv, data, tag] = (sealed ?? '').split('.');
		if (v !== 'v1' || !iv || !data || !tag) return undefined;
		try {
			const decipher = crypto.createDecipheriv('aes-256-gcm', this.key, Buffer.from(iv, 'base64url'));
			decipher.setAuthTag(Buffer.from(tag, 'base64url'));
			return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
		} catch {
			return undefined;
		}
	}
}

/** Which token a machine holds, without keeping the token: a short hash of it. */
export const tokenTag = (token: string) => crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);

/** PKCE: the S256 challenge for a verifier. */
export const pkceChallenge = (verifier: string) => crypto.createHash('sha256').update(verifier).digest('base64url');
