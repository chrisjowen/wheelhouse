// The OpenID Connect relying party (src/oidc.ts) against a fake provider: discovery, the code flow
// with PKCE, and every check an ID token must pass before it says who signed in.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { pkceChallenge } from '../src/github.js';
import { Oidc, OidcError, oidcIssuer, signupDomainAllowed } from '../src/oidc.js';
import { Browser, fakeOidc, loopbackLookup, type FakeOidc } from './helpers.js';

let idp: FakeOidc;
const callback = 'http://whc.test/auth/oidc/callback';

beforeAll(async () => {
	idp = await fakeOidc();
});

afterAll(async () => {
	await idp?.close();
});

const client = (now?: () => number) => new Oidc({ issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'Example SSO' }, callback, now);

/** Runs the browser half of a sign-in as `login`; returns the code and what the client needs to finish. */
async function authorize(oidc: Oidc, login: string, user = {}) {
	const browser = new Browser(loopbackLookup);
	idp.signInAs(browser, login, user);
	const verifier = crypto.randomBytes(32).toString('base64url');
	const nonce = crypto.randomBytes(16).toString('base64url');
	const state = crypto.randomBytes(16).toString('base64url');
	const r = await browser.request(await oidc.authorizeUrl(state, pkceChallenge(verifier), nonce));
	const back = new URL(r.location!);
	expect(back.searchParams.get('state')).toBe(state);
	return { code: back.searchParams.get('code')!, verifier, nonce };
}

describe('the OpenID Connect relying party', () => {
	it('asks for openid, email and profile with PKCE, a state and a nonce', async () => {
		const oidc = client();
		const to = new URL(await oidc.authorizeUrl('st', 'ch', 'no'));
		expect(to.origin + to.pathname).toBe(`${idp.issuer}/authorize`);
		expect(Object.fromEntries(to.searchParams)).toEqual({
			response_type: 'code',
			client_id: idp.clientId,
			redirect_uri: callback,
			scope: 'openid email profile',
			state: 'st',
			nonce: 'no',
			code_challenge: 'ch',
			code_challenge_method: 'S256'
		});
	});

	it("accepts another spelling of the issuer only when it is configured, as Google's accounts.google.com", async () => {
		const strict = client();
		const bare = await authorize(strict, 'gail');
		idp.tamper = (claims) => void (claims.iss = 'accounts.google.com');
		await expect(strict.signIn(bare.code, bare.verifier, bare.nonce)).rejects.toThrow('ID token with the wrong issuer');
		const aliased = new Oidc({ issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'Google', issuerAliases: ['accounts.google.com'] }, callback);
		const ok = await authorize(aliased, 'gail');
		idp.tamper = (claims) => void (claims.iss = 'accounts.google.com');
		expect(await aliased.signIn(ok.code, ok.verifier, ok.nonce)).toMatchObject({ issuer: idp.issuer, subject: 'sub-gail' });
		const other = await authorize(aliased, 'gail');
		idp.tamper = (claims) => void (claims.iss = 'https://evil.example.net');
		await expect(aliased.signIn(other.code, other.verifier, other.nonce)).rejects.toThrow('ID token with the wrong issuer');
	});

	it('says who signed in, with the email only when the provider verified it', async () => {
		const oidc = client();
		const { code, verifier, nonce } = await authorize(oidc, 'ada', { name: 'Ada Lovelace', email: 'Ada@Example.NET' });
		expect(await oidc.signIn(code, verifier, nonce)).toEqual({ issuer: idp.issuer, subject: 'sub-ada', name: 'Ada Lovelace', emails: ['ada@example.net'] });
		expect(idp.clientAuth.at(-1)).toBe('basic');
		const unverified = await authorize(oidc, 'bob', { email_verified: false });
		expect((await oidc.signIn(unverified.code, unverified.verifier, unverified.nonce)).emails).toEqual([]);
		// Some providers send the flag as a string.
		const stringy = await authorize(oidc, 'cy', { email_verified: 'true' });
		expect((await oidc.signIn(stringy.code, stringy.verifier, stringy.nonce)).emails).toEqual(['cy@example.net']);
	});

	it('reads the email from userinfo when the ID token leaves it out', async () => {
		const oidc = client();
		idp.emailOnlyFromUserinfo = true;
		try {
			const { code, verifier, nonce } = await authorize(oidc, 'dee');
			expect((await oidc.signIn(code, verifier, nonce)).emails).toEqual(['dee@example.net']);
		} finally {
			idp.emailOnlyFromUserinfo = false;
		}
	});

	it('refuses a code without the PKCE verifier it was issued for', async () => {
		const oidc = client();
		const { code, nonce } = await authorize(oidc, 'eve');
		await expect(oidc.signIn(code, 'not-the-verifier', nonce)).rejects.toThrow('did not give an ID token (invalid_grant)');
	});

	const refusals: [string, (claims: Record<string, unknown>, header: Record<string, unknown>) => string | void, string][] = [
		['another nonce', (c) => void (c.nonce = 'replayed'), 'wrong nonce'],
		['another audience', (c) => void (c.aud = 'someone-else'), 'wrong audience'],
		['another authorized party', (c) => void Object.assign(c, { aud: [idp.clientId, 'other'], azp: 'other' }), 'wrong audience'],
		['another issuer', (c) => void (c.iss = 'https://evil.example.net'), 'wrong issuer'],
		['an expired token', (c) => void (c.exp = Math.floor(Date.now() / 1000) - 600), 'wrong expiry'],
		['a token issued in the future', (c) => void (c.iat = Math.floor(Date.now() / 1000) + 600), 'wrong issue time'],
		['no subject', (c) => void delete c.sub, 'wrong subject'],
		['alg none', (c) => `${Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url')}.${Buffer.from(JSON.stringify(c)).toString('base64url')}.`, 'does not accept'],
		[
			'an HMAC signed with the public key',
			(c) => {
				const data = `${Buffer.from(JSON.stringify({ alg: 'HS256', kid: 'k1' })).toString('base64url')}.${Buffer.from(JSON.stringify(c)).toString('base64url')}`;
				return `${data}.${crypto.createHmac('sha256', 'anything').update(data).digest('base64url')}`;
			},
			'does not accept'
		],
		['a key the provider does not publish', (c) => idp.sign(c, {}, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey), 'signature does not check out'],
		['an unknown key id', (c) => idp.sign(c, { kid: 'nope' }), 'key it does not publish'],
		['a changed claim', (c) => { const t = idp.sign(c).split('.'); return [t[0], Buffer.from(JSON.stringify({ ...c, sub: 'someone-else' })).toString('base64url'), t[2]].join('.'); }, 'signature does not check out']
	];
	for (const [what, tamper, error] of refusals) {
		it(`refuses an ID token with ${what}`, async () => {
			const oidc = client();
			const { code, verifier, nonce } = await authorize(oidc, `t-${what.replace(/\W/g, '')}`);
			idp.tamper = tamper;
			const signIn = oidc.signIn(code, verifier, nonce);
			await expect(signIn).rejects.toBeInstanceOf(OidcError);
			await expect(signIn).rejects.toThrow(error);
		});
	}

	it('fetches the keys again when the provider rotates its signing key', async () => {
		let now = Date.now();
		const oidc = client(() => now);
		const first = await authorize(oidc, 'rot');
		await oidc.signIn(first.code, first.verifier, first.nonce);
		idp.rotateKey();
		now += 60_000;
		const second = await authorize(oidc, 'rot');
		expect((await oidc.signIn(second.code, second.verifier, second.nonce)).subject).toBe('sub-rot');
	});

	it('refuses a discovery document that names another issuer', async () => {
		const oidc = new Oidc({ issuer: `${idp.issuer}/`, clientId: idp.clientId, name: 'Example SSO' }, callback);
		await expect(oidc.authorizeUrl('s', 'c', 'n')).rejects.toThrow('names another issuer');
	});
});

describe('single sign-on settings', () => {
	const base = { WHC_PUBLIC_URL: 'https://gateway.example.net' };

	it('takes an https issuer, or http only on loopback', () => {
		expect(oidcIssuer('https://login.example.net/realms/a/', 'X')).toBe('https://login.example.net/realms/a/');
		expect(oidcIssuer('http://127.0.0.1:9000', 'X')).toBe('http://127.0.0.1:9000');
		expect(() => oidcIssuer('http://login.example.net', 'X')).toThrow('X must be an https URL (http only on loopback)');
		expect(() => oidcIssuer('https://login.example.net/?tenant=a', 'X')).toThrow('without credentials, query or fragment');
	});

	it('is for self-hosted gateways: managed signs in with GitHub, Google or email only', () => {
		expect(loadConfig({ ...base, WHC_OIDC_ISSUER: 'https://login.example.net', WHC_OIDC_CLIENT_ID: 'gw' }).oidc).toEqual({ issuer: 'https://login.example.net', clientId: 'gw', name: 'SSO' });
		expect(() => loadConfig({ ...base, WHC_DEPLOYMENT_MODE: 'managed', WHC_OIDC_ISSUER: 'https://login.example.net', WHC_OIDC_CLIENT_ID: 'gw' })).toThrow('managed deployment signs in with GitHub, Google or email and password only');
		expect(() => loadConfig({ ...base, WHC_OIDC_ISSUER: 'https://login.example.net' })).toThrow('needs both WHC_OIDC_ISSUER and WHC_OIDC_CLIENT_ID');
	});

	it('reads sign-up domains, and matches a verified email at exactly one of them', () => {
		expect(loadConfig({ ...base, WHC_SIGNUP_DOMAINS: 'Example.NET, corp.example.net example.net' }).signupDomains).toEqual(['example.net', 'corp.example.net']);
		expect(loadConfig(base).signupDomains).toBeUndefined();
		expect(() => loadConfig({ ...base, WHC_SIGNUP_DOMAINS: '@example.net' })).toThrow('WHC_SIGNUP_DOMAINS: @example.net is not a domain name');
		expect(signupDomainAllowed(['a@example.net'], ['example.net'])).toBe(true);
		expect(signupDomainAllowed(['a@dev.example.net', 'a@example.net.evil.test'], ['example.net'])).toBe(false);
	});
});
