// Single sign-on on a self-hosted control plane (design.md, "Single sign-on"): signing in with an
// OpenID Connect provider beside GitHub, making an account by invite or a sign-up domain
// (WHC_SIGNUP_DOMAINS), and linking it to an account from before with its passkey.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { LocalProvisioner } from '../src/hosted/local.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { Authenticator, Browser, fakeOidc, freePort, github, loopbackLookup, type FakeGithub, type FakeOidc } from './helpers.js';

let gw: Gateway;
let origin: string;
let idp: FakeOidc;
let gh: FakeGithub;

beforeAll(async () => {
	idp = await fakeOidc();
	gh = await github();
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...gh.env, ...idp.env, WHC_SIGNUP_DOMAINS: 'example.net', WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 200, haltMs: 100 }),
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
	ada = person();
}, 30_000);

afterAll(async () => {
	await gw?.close();
	await idp?.close();
});

interface Person {
	browser: Browser;
	authenticator: Authenticator;
}

const person = (): Person => ({ browser: new Browser(loopbackLookup), authenticator: new Authenticator(origin) });

/** Signs in with the fake provider as `login` and follows the gateway's redirects; returns where it landed. */
async function ssoSignIn(p: Person, login: string, user = {}, next?: string) {
	idp.signInAs(p.browser, login, user);
	return p.browser.follow(`${origin}/auth/oidc${next ? `?next=${encodeURIComponent(next)}` : ''}`);
}

/** Makes the account the signup page offers, with a new passkey. */
async function makeAccount(p: Person, name: string, path = '/signup') {
	const { ceremonyId, options } = await p.browser.postJson(`${origin}${path}/options`, { name });
	return p.browser.postJson(`${origin}${path}/verify`, { name, ceremonyId, response: p.authenticator.create(options), passkeyName: 'key' });
}

let ada: Person;

describe('single sign-on', () => {
	it('is offered beside GitHub on the sign-in page', async () => {
		const page = await person().browser.request(`${origin}/?next=%2Fmachines`);
		expect(page.text).toContain('href="/auth/oidc?next=%2Fmachines"');
		expect(page.text).toContain('Sign in with Example SSO');
		expect(page.text).toContain('Sign in with GitHub');
	});

	it('sends the browser to the provider with PKCE, a nonce and a state bound to this browser', async () => {
		const b = person().browser;
		const r = await b.request(`${origin}/auth/oidc?next=%2Fmachines`);
		expect(r.status).toBe(303);
		const to = new URL(r.location!);
		expect(to.origin + to.pathname).toBe(`${idp.issuer}/authorize`);
		expect(to.searchParams.get('redirect_uri')).toBe(`${origin}/auth/oidc/callback`);
		expect(to.searchParams.get('scope')).toBe('openid email profile');
		expect(to.searchParams.get('code_challenge_method')).toBe('S256');
		expect(to.searchParams.get('nonce')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(to.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(String(r.headers['set-cookie'])).toMatch(/__Host-whc_oidc=.*HttpOnly.*SameSite=Lax/);
	});

	it('makes an account for a verified email at a sign-up domain, then signs in with it', async () => {
		const page = await ssoSignIn(ada, 'ada', { name: 'Ada Lovelace' });
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('signed in with Example SSO as <strong>ada@example.net</strong>');
		expect(page.text).toContain('data-invite="/signup"');
		expect(page.text).toContain('value="Ada Lovelace"');
		expect(await makeAccount(ada, 'Ada')).toMatchObject({ ok: true, next: '/' });
		const user = (await gw.store.getUserByOidc(idp.issuer, 'sub-ada'))!;
		expect(user).toMatchObject({ name: 'Ada', is_admin: false, github_id: null, emails: 'ada@example.net' });
		const audit = await gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.created' and user_id = $1", [user.id]);
		expect(JSON.parse(audit[0]!.detail)).toEqual({ oidc: 'sub-ada', by: 'domain' });
		const account = await ada.browser.request(`${origin}/account`);
		expect(account.status).toBe(200);
		expect(account.text).toContain('data-oidc-account');

		// Next time single sign-on alone signs in.
		const again = await ssoSignIn(person(), 'ada');
		expect(new URL(again.url).pathname).toMatch(/^\/(machines|start)$/);
	});

	it('keeps a sign-in invite-only without a verified email at a sign-up domain', async () => {
		for (const [login, user] of [['mallory', { email: 'mallory@evil.test' }], ['eve', { email: 'eve@example.net', email_verified: false }], ['sub', { email: 'sub@dev.example.net' }]] as const) {
			const p = person();
			const page = await ssoSignIn(p, login, user);
			expect(new URL(page.url).pathname, login).toBe('/signup');
			expect(page.text, login).toContain('invite-only');
			expect(page.text, login).not.toContain('data-invite="/signup"');
			expect((await p.browser.request(`${origin}/signup/options`, { json: { name: 'X' } })).status, login).toBe(403);
		}
	});

	it('makes an account from an invite, but not from one bound to a GitHub login', async () => {
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'sso' });
		const zed = person();
		const page = await ssoSignIn(zed, 'zed', { email: 'zed@other.test' }, `/invite/${token}`);
		expect(new URL(page.url).pathname).toBe(`/invite/${token}`);
		expect(page.text).toContain('You sign in with Example SSO as <strong>zed@other.test</strong>');
		expect(await makeAccount(zed, 'Zed', `/invite/${token}`)).toMatchObject({ ok: true });
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-zed')).toMatchObject({ name: 'Zed' });

		const bound = await gw.store.createInvite({ kind: 'signup', note: 'gh', githubLogin: 'someone' });
		const page2 = await ssoSignIn(person(), 'yan', { email: 'yan@other.test' }, `/invite/${bound.token}`);
		expect(page2.status).toBe(410);
		expect(page2.text).toContain('This invite is for another GitHub account');
	});

	it('refuses a callback whose state is not the one this browser was sent with, and a replayed one', async () => {
		const p = person();
		idp.signInAs(p.browser, 'replayer', { email: 'replayer@other.test' });
		const start = await p.browser.request(`${origin}/auth/oidc`);
		const back = (await p.browser.request(start.location!)).location!;
		const forged = new URL(back);
		forged.searchParams.set('state', 'x'.repeat(43));
		expect((await p.browser.request(forged.href)).status).toBe(400);
		expect((await person().browser.request(back)).status).toBe(400);
		const ok = await p.browser.request(back);
		expect(ok.status).toBe(303);
		expect(ok.location).toBe(`${origin}/signup`);
		const replay = await p.browser.request(back);
		expect(replay.status).toBe(400);
		expect(replay.text).toContain('Sign-in expired');
	});

	it('says why when the provider gives a bad ID token', async () => {
		const p = person();
		idp.signInAs(p.browser, 'tampered');
		idp.tamper = (claims) => void (claims.nonce = 'another');
		const r = await p.browser.follow(`${origin}/auth/oidc`);
		expect(r.status).toBe(502);
		expect(r.text).toContain('Example SSO gave an ID token with the wrong nonce');
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-tampered')).toBeUndefined();
	});

	it('links GitHub to a single sign-on account only with a passkey from the last 15 minutes', async () => {
		// Ada made her account with a passkey just now; a launch asks for one before GitHub too.
		// Her GitHub account reports no verified email: that must not lose the provider's.
		gh.signInAs(ada.browser, 'ada-gh');
		const linked = await ada.browser.follow(`${origin}/auth/github?next=%2Faccount&for=machines`);
		expect(new URL(linked.url).pathname).toBe('/account');
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-ada')).toMatchObject({ github_login: 'ada-gh', oidc_emails: 'ada@example.net', emails: 'ada@example.net' });
		expect(linked.text).toContain('You sign in with Example SSO as <strong>ada@example.net</strong>');

		// Each sign-in refreshes only its own identity's verified emails; the account has both.
		gh.emails.set('ada-gh', ['ada@personal.test']);
		gh.signInAs(ada.browser, 'ada-gh');
		await ada.browser.follow(`${origin}/auth/github?next=%2Faccount`);
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-ada')).toMatchObject({ oidc_emails: 'ada@example.net', emails: 'ada@personal.test,ada@example.net' });
		await ssoSignIn(person(), 'ada');
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-ada')).toMatchObject({ oidc_emails: 'ada@example.net', emails: 'ada@personal.test,ada@example.net' });

		// Signed in with single sign-on alone, nothing is linked.
		const zed = person();
		await ssoSignIn(zed, 'zed');
		gh.signInAs(zed.browser, 'zed-gh');
		const refused = await zed.browser.follow(`${origin}/auth/github?next=%2Faccount`);
		expect(refused.status).toBe(409);
		expect(refused.text).toContain('needs your passkey first');
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-zed')).toMatchObject({ github_id: null });
	});

	it('keeps both identities refreshed emails when GitHub and the provider sign in at the same instant', async () => {
		// Store.setEmails recomputes `emails` from the row's own github_emails/oidc_emails in a single
		// UPDATE; two concurrent sign-ins for different identities must not let one drop the other's
		// just-refreshed address by writing from a copy read before the other's write landed.
		const concurrent = await gw.store.createUser('Concurrent', false);
		await Promise.all([
			gw.store.setEmails(concurrent.id, ['race-gh@example.net'], 'github'),
			gw.store.setEmails(concurrent.id, ['race-oidc@example.net'], 'oidc')
		]);
		const [after] = await gw.store.db.query<{ github_emails: string; oidc_emails: string; emails: string }>(
			'select github_emails, oidc_emails, emails from users where id = $1',
			[concurrent.id]
		);
		expect(after?.github_emails).toBe('race-gh@example.net');
		expect(after?.oidc_emails).toBe('race-oidc@example.net');
		expect(after?.emails.split(',').sort()).toEqual(['race-gh@example.net', 'race-oidc@example.net']);
	});

	it('links single sign-on to an account from before with its passkey', async () => {
		const f: Flow = newFlow(origin, loopbackLookup, 'old-gh');
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'before' });
		await acceptInvite(f, `${origin}/invite/${token}`, 'Old Timer');
		const sso: Person = { browser: new Browser(loopbackLookup), authenticator: f.authenticator };
		const page = await ssoSignIn(sso, 'old', { email: 'old@other.test' });
		expect(page.text).toContain('Already have an account here?');
		const { ceremonyId, options } = await sso.browser.postJson(`${origin}/auth/options`, { purpose: 'signin' });
		const done = await sso.browser.postJson(`${origin}/auth/verify`, { purpose: 'signin', ceremonyId, response: f.authenticator.get(options) });
		expect(done).toMatchObject({ ok: true });
		expect(await gw.store.getUserByOidc(idp.issuer, 'sub-old')).toMatchObject({ name: 'Old Timer', github_login: 'old-gh', emails: 'old@other.test' });
		const again = await ssoSignIn(person(), 'old');
		expect(new URL(again.url).pathname).toMatch(/^\/(machines|start)$/);

		// That identity is taken now: another account can't link it, nor can this one link a second.
		const zed = (await gw.store.getUserByOidc(idp.issuer, 'sub-zed'))!;
		expect(await gw.store.linkOidc(zed.id, { issuer: idp.issuer, subject: 'sub-old' })).toBe(false);
		const old = (await gw.store.getUserByOidc(idp.issuer, 'sub-old'))!;
		expect(await gw.store.linkOidc(old.id, { issuer: idp.issuer, subject: 'sub-new' })).toBe(false);
	});

	it('names each account by its verified sign-in identity on Admin > Users', async () => {
		const admin = newFlow(origin, loopbackLookup, 'admin-gh');
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'admin' });
		await acceptInvite(admin, `${origin}/invite/${token}`, 'Admin');
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('<th>Identity</th>');
		expect(page.text).toContain('GitHub: <span class="mono">admin-gh</span>');
		// Ada signs in both ways: each identity with what it verified.
		expect(page.text).toContain('GitHub: <span class="mono">ada-gh</span><br>Example SSO: <span class="mono">ada@example.net</span>');
		expect(page.text).toContain('Example SSO: <span class="mono">zed@other.test</span>');
	});
});
