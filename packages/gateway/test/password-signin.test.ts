// Several ways of signing in at once (docs/deploy.md, "Sign-in methods"): GitHub, Google, the
// gateway's own OpenID Connect provider, and an email address with a password, confirmed by a mailed
// link (design.md, "Email and password"). Each only says who you are: making the account still
// follows WHC_SIGNUP, invites and passkeys.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { BRAND } from '../src/brand.js';
import { loadConfig, startupWarnings } from '../src/config.js';
import type { Mail, Mailer } from '../src/mail.js';
import { googleOidc } from '../src/oidc.js';
import { checkPassword, hashPassword, normalEmail, passwordProblem } from '../src/password.js';
import { createGateway, type Gateway } from '../src/server.js';
import { Authenticator, Browser, fakeOidc, freePort, github, loopbackLookup, type FakeGithub, type FakeOidc } from './helpers.js';

const env = { WHC_PUBLIC_URL: 'http://whc.test:8787' };
const smtp = { WHC_SMTP_HOST: 'smtp.example.net', WHC_MAIL_FROM: 'Gateway <gateway@example.net>' };

describe('sign-in settings', () => {
	it('turns on email and password only with a way to send mail', () => {
		expect(loadConfig(env).passwordSignin).toBe(false);
		expect(() => loadConfig({ ...env, WHC_PASSWORD_SIGNIN: '1' })).toThrow('WHC_PASSWORD_SIGNIN needs a way to send mail');
		expect(() => loadConfig({ ...env, ...smtp, WHC_PASSWORD_SIGNIN: 'yes' })).toThrow('WHC_PASSWORD_SIGNIN must be 1 or 0');
		const on = loadConfig({ ...env, ...smtp, WHC_PASSWORD_SIGNIN: '1' });
		expect(on.passwordSignin).toBe(true);
		expect(on.mail).toEqual({ kind: 'smtp', host: 'smtp.example.net', port: 587, secure: false, from: 'Gateway <gateway@example.net>' });
		expect(loadConfig({ ...env, ...smtp, WHC_SMTP_PORT: '465', WHC_SMTP_USER: 'u', WHC_SMTP_PASSWORD: 'p' }).mail).toMatchObject({ port: 465, secure: true, user: 'u', password: 'p' });
		expect(loadConfig({ ...env, ...smtp, WHC_SMTP_TLS: '1' }).mail).toMatchObject({ port: 587, secure: true });
		expect(() => loadConfig({ ...env, ...smtp, WHC_SMTP_USER: 'u' })).toThrow('WHC_SMTP_USER and WHC_SMTP_PASSWORD must be set together');
		expect(() => loadConfig({ ...env, WHC_SMTP_HOST: 'smtp.example.net' })).toThrow('needs WHC_MAIL_FROM');
		expect(() => loadConfig({ ...env, WHC_SMTP_PORT: '25' })).toThrow('WHC_SMTP_PORT needs WHC_SMTP_HOST');
		expect(() => loadConfig({ ...env, ...smtp, WHC_MAIL_FROM: 'Gateway <gateway@example.net>\r\nBcc: x@evil.test' })).toThrow('WHC_MAIL_FROM must be an address');
	});

	it('logs mail instead of sending it only on a local preview', () => {
		expect(() => loadConfig({ ...env, WHC_MAIL: 'log' })).toThrow('WHC_MAIL=log is for a local preview only');
		expect(loadConfig({ WHC_PUBLIC_URL: 'http://cloud.localhost:8787', WHC_MAIL: 'log', WHC_PASSWORD_SIGNIN: '1' })).toMatchObject({ passwordSignin: true, mail: { kind: 'log' } });
	});

	it('signs in with Google at its own issuer, on managed too', () => {
		const google = loadConfig({ ...env, WHC_DEPLOYMENT_MODE: 'managed', WHC_GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', WHC_GOOGLE_CLIENT_SECRET: 'shh' }).google;
		expect(google).toEqual(googleOidc('id.apps.googleusercontent.com', 'shh'));
		expect(google).toMatchObject({ issuer: 'https://accounts.google.com', name: 'Google', issuerAliases: ['accounts.google.com'] });
		expect(() => loadConfig({ ...env, WHC_GOOGLE_CLIENT_ID: 'id' })).toThrow('needs both WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET');
		expect(() =>
			loadConfig({ ...env, WHC_GOOGLE_CLIENT_ID: 'id', WHC_GOOGLE_CLIENT_SECRET: 'shh', WHC_OIDC_ISSUER: 'https://accounts.google.com', WHC_OIDC_CLIENT_ID: 'id' })
		).toThrow('WHC_OIDC_ISSUER is Google');
		expect(loadConfig({ ...env, ...smtp, WHC_DEPLOYMENT_MODE: 'managed', WHC_PASSWORD_SIGNIN: '1' }).passwordSignin).toBe(true);
	});

	it('warns that nobody can sign in only when no way is set up', () => {
		expect(startupWarnings(loadConfig(env)).some((w) => w.startsWith('no way to sign in'))).toBe(true);
		for (const extra of [{ WHC_GOOGLE_CLIENT_ID: 'id', WHC_GOOGLE_CLIENT_SECRET: 's' }, { ...smtp, WHC_PASSWORD_SIGNIN: '1' }]) {
			expect(startupWarnings(loadConfig({ ...env, ...extra })).some((w) => w.startsWith('no way to sign in'))).toBe(false);
		}
	});
});

describe('passwords', () => {
	it('keeps only a salted scrypt hash, and checks it', async () => {
		const kept = await hashPassword('correct horse battery staple');
		expect(kept).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
		expect(kept).not.toBe(await hashPassword('correct horse battery staple'));
		expect(await checkPassword('correct horse battery staple', kept)).toBe(true);
		expect(await checkPassword('correct horse battery stapler', kept)).toBe(false);
		expect(await checkPassword('anything', undefined)).toBe(false);
		expect(await checkPassword('anything', 'plain')).toBe(false);
	});

	it('wants a long one that is not the email address', () => {
		expect(passwordProblem('short', 'ada@example.net')).toContain('at least 12');
		expect(passwordProblem('a'.repeat(257), 'ada@example.net')).toContain('at most 256');
		expect(passwordProblem('aaaaaaaaaaaaaa', 'ada@example.net')).toContain('more than one character');
		expect(passwordProblem('Ada@Example.net', 'ada@example.net')).toContain("Don't use your email");
		expect(passwordProblem('a long passphrase', 'ada@example.net')).toBeUndefined();
		expect(normalEmail(' Ada@Example.NET ')).toBe('ada@example.net');
		for (const bad of ['ada', 'ada@localhost', 'a b@example.net', 'ada@exa_mple.net', '<ada@example.net>']) expect(normalEmail(bad), bad).toBeUndefined();
	});
});

/** Keeps what the gateway would have mailed. */
class Outbox implements Mailer {
	sent: Mail[] = [];
	/** Set to make every send() fail, as if the mail server were down. */
	broken = false;
	async send(mail: Mail) {
		if (this.broken) throw new Error('smtp: connection refused');
		this.sent.push(mail);
	}
	/** The newest message to `to`, and the link in it. */
	last(to: string) {
		const mail = this.sent.filter((m) => m.to === to).at(-1);
		return { mail, link: mail && /https?:\/\/\S+\/auth\/password\/(?:confirm|reset)\?token=\S+/.exec(mail.text)?.[0] };
	}
	count(to: string) {
		return this.sent.filter((m) => m.to === to).length;
	}
}

interface Person {
	browser: Browser;
	authenticator: Authenticator;
}

async function gateway(extra: Record<string, string>, more: { github?: FakeGithub; googleIssuer?: string } = {}) {
	const port = await freePort();
	const origin = `http://whc.test:${port}`;
	const outbox = new Outbox();
	const gw = await createGateway(loadConfig({ ...smtp, ...more.github?.env, WHC_PASSWORD_SIGNIN: '1', ...extra, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		localLookup: loopbackLookup,
		mailer: outbox,
		googleIssuer: more.googleIssuer
	});
	await gw.listen(port, '127.0.0.1');
	const person = (): Person => ({ browser: new Browser(loopbackLookup), authenticator: new Authenticator(origin) });
	/** Registers `email` and opens the link mailed to it with its password; returns where that landed. */
	const register = async (p: Person, email: string, password: string, next?: string) => {
		const r = await p.browser.request(`${origin}/auth/password/new`, { form: { email, password, ...(next ? { next } : {}) } });
		expect(r.status, r.text).toBe(200);
		expect(r.text).toContain('data-mail-sent');
		return confirm(p, email, password);
	};
	const confirm = async (p: Person, given: string, password: string) => {
		const email = given.toLowerCase();
		const { link } = outbox.last(email);
		expect(link, `a link to ${email}`).toBeTruthy();
		const page = await p.browser.request(link!);
		expect(page.status).toBe(200);
		expect(page.text).toContain(`<strong>${email}</strong>`);
		const done = await p.browser.request(`${origin}/auth/password/confirm`, { form: { token: new URL(link!).searchParams.get('token')!, password } });
		return done.status === 303 ? p.browser.follow(new URL(done.location!, origin).href) : { ...done, url: `${origin}/auth/password/confirm` };
	};
	const signIn = async (p: Person, email: string, password: string, next?: string) => {
		const r = await p.browser.request(`${origin}/auth/password`, { form: { email, password, ...(next ? { next } : {}) } });
		return r.status === 303 ? p.browser.follow(new URL(r.location!, origin).href) : { ...r, url: `${origin}/auth/password` };
	};
	const makeAccount = async (p: Person, name: string, path = '/signup') => {
		const { ceremonyId, options } = await p.browser.postJson(`${origin}${path}/options`, { name });
		return p.browser.postJson(`${origin}${path}/verify`, { name, ceremonyId, response: p.authenticator.create(options), passkeyName: 'key' });
	};
	return { gw, origin, outbox, person, register, confirm, signIn, makeAccount };
}

describe('email and password sign-in, open sign-up', () => {
	let t: Awaited<ReturnType<typeof gateway>>;
	let gh: FakeGithub;

	beforeAll(async () => {
		gh = await github();
		t = await gateway({ WHC_SIGNUP: 'open' }, { github: gh });
	}, 30_000);

	afterAll(async () => {
		await t?.gw.close();
	});

	it('is offered on the sign-in page under GitHub', async () => {
		const page = await t.person().browser.request(`${t.origin}/?next=%2Fteams`);
		expect(page.text).toContain('Sign in with GitHub or your email');
		expect(page.text).toContain('href="/auth/github?next=%2Fteams"');
		expect(page.text).toContain('Or with your email');
		expect(page.text).toContain('action="/auth/password"');
		expect(page.text).toContain('name="next" value="/teams"');
		expect(page.text).toContain('href="/auth/password/new?next=%2Fteams"');
	});

	it('makes an account: register, confirm the mailed link with the password, then a passkey', async () => {
		const ada = t.person();
		const page = await t.register(ada, 'Ada@Example.net', 'analytical engine');
		const mail = t.outbox.last('ada@example.net').mail!;
		expect(mail.subject).toBe(`Confirm your email for ${BRAND.name}`);
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('signed in with your email as <strong>ada@example.net</strong>');
		expect(page.text).toContain('data-invite="/signup"');
		expect(page.text).toContain('value="ada"');
		expect(page.text).not.toContain("there's no password");
		expect(await t.makeAccount(ada, 'Ada Lovelace')).toMatchObject({ ok: true, next: '/' });
		const identity = (await t.gw.store.getPasswordIdentity('ada@example.net'))!;
		expect(identity.verified_at).toBeTruthy();
		expect(identity.hash).not.toContain('analytical');
		const user = (await t.gw.store.getUser(identity.user_id!))!;
		expect(user).toMatchObject({ name: 'Ada Lovelace', password_email: 'ada@example.net', emails: 'ada@example.net', github_id: null });
		const audit = await t.gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.created' and user_id = $1", [user.id]);
		expect(JSON.parse(audit[0]!.detail)).toEqual({ email: 'ada@example.net', by: 'open' });
		const account = await ada.browser.request(`${t.origin}/account`);
		expect(account.text).toContain('data-password-account');
		expect(account.text).toContain('You sign in with <strong>ada@example.net</strong> and a password');
	});

	it('signs in again with the password alone, and a passkey still confirms machine actions', async () => {
		const page = await t.signIn(t.person(), 'ada@example.net', 'analytical engine', '/account');
		expect(new URL(page.url).pathname).toBe('/account');
		const [session] = await t.gw.store.db.query<{ stepup_at: number }>(
			"select stepup_at from sessions where user_id = (select user_id from password_identities where email = 'ada@example.net') order by created_at desc limit 1",
			[]
		);
		expect(session!.stepup_at).toBe(0);
	});

	it("says only that the email and password don't match, and slows down guessing one email", async () => {
		const gus = t.person();
		await t.register(gus, 'gus@example.net', 'gus guards this');
		expect(await t.makeAccount(gus, 'Gus')).toMatchObject({ ok: true });
		const p = t.person();
		const wrong = await t.signIn(p, 'gus@example.net', 'difference engine');
		expect(wrong.status).toBe(401);
		expect(wrong.text).toContain('That email and password don&#39;t match.');
		const nobody = await t.signIn(p, 'nobody@example.net', 'difference engine');
		expect(nobody.status).toBe(401);
		expect(nobody.text).toContain('That email and password don&#39;t match.');
		for (let i = 0; i < 9; i++) await t.signIn(t.person(), 'gus@example.net', 'difference engine');
		// Now even the right password waits: whoever is guessing, that email is slowed down.
		const limited = await t.signIn(t.person(), 'gus@example.net', 'gus guards this');
		expect(limited.status).toBe(429);
		expect(limited.text).toContain('Too many tries');
		expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
	});

	it("doesn't say an address already has an account: its owner is told instead", async () => {
		const before = t.outbox.count('ada@example.net');
		const r = await t.person().browser.request(`${t.origin}/auth/password/new`, { form: { email: 'ada@example.net', password: 'someone else entirely' } });
		expect(r.status).toBe(200);
		expect(r.text).toContain('data-mail-sent');
		expect(t.outbox.count('ada@example.net')).toBe(before + 1);
		expect(t.outbox.last('ada@example.net').mail!.subject).toBe(`Your ${BRAND.name} account`);
		expect(t.outbox.last('ada@example.net').link).toBeUndefined();
		// Ada's password is still hers.
		expect(new URL((await t.signIn(t.person(), 'ada@example.net', 'analytical engine')).url).pathname).toMatch(/^\/(machines|start)$/);
	});

	it('confirms an address only with the password it was registered with, so nobody can plant one', async () => {
		// Mallory registers Bob's address; Bob, who never asked, can't confirm it without Mallory's password.
		const mallory = t.person();
		await mallory.browser.request(`${t.origin}/auth/password/new`, { form: { email: 'bob@example.net', password: 'mallory knows this' } });
		const bob = t.person();
		const refused = await t.confirm(bob, 'bob@example.net', 'bob guesses this');
		expect(refused.status).toBe(401);
		expect(await t.gw.store.getPasswordIdentity('bob@example.net')).toMatchObject({ verified_at: null });
		// Bob registers it himself: his password replaces the one never confirmed, and Mallory's link is dead.
		const malloryLink = t.outbox.last('bob@example.net').link!;
		const page = await t.register(bob, 'bob@example.net', 'bob chose this one');
		expect(new URL(page.url).pathname).toBe('/signup');
		expect((await mallory.browser.request(malloryLink)).status).toBe(410);
		expect((await t.signIn(t.person(), 'bob@example.net', 'mallory knows this')).status).toBe(401);
	});

	it('sends the confirm link again when the right password signs in before the address is confirmed', async () => {
		const p = t.person();
		await p.browser.request(`${t.origin}/auth/password/new`, { form: { email: 'cy@example.net', password: 'cy has a password' } });
		const first = t.outbox.last('cy@example.net').link!;
		const r = await t.signIn(p, 'cy@example.net', 'cy has a password');
		expect(r.status).toBe(200);
		expect(r.text).toContain('Confirm your email address first');
		const second = t.outbox.last('cy@example.net').link!;
		expect(second).not.toBe(first);
		expect((await p.browser.request(first)).status).toBe(410);
		expect((await p.browser.request(second)).status).toBe(200);
	});

	it('gives the same generic page for a confirmed address even when the mailer fails', async () => {
		// Bob (confirmed above) rather than Ada: keeps this out of Ada's mailTo quota, which the
		// later "sets a new password" test relies on having room left in.
		const errors: unknown[][] = [];
		const spy = vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
		t.outbox.broken = true;
		try {
			const before = t.outbox.count('bob@example.net');
			const r = await t.person().browser.request(`${t.origin}/auth/password/forgot`, { form: { email: 'bob@example.net' } });
			expect(r.status).toBe(200);
			expect(r.text).toContain("If there&#39;s an account with this email address");
			// The mail goes after the page, as soon as the store answers (a real Postgres takes a moment).
			await vi.waitFor(() => expect(errors.some((a) => String(a[0]).includes('mail: reset link'))).toBe(true));
			expect(t.outbox.count('bob@example.net')).toBe(before);
		} finally {
			t.outbox.broken = false;
			spy.mockRestore();
		}
	});

	it('sets a new password from a mailed link, signing out everywhere', async () => {
		const ada = t.person();
		await t.signIn(ada, 'ada@example.net', 'analytical engine');
		expect((await ada.browser.request(`${t.origin}/account`)).status).toBe(200);

		const nobody = await t.person().browser.request(`${t.origin}/auth/password/forgot`, { form: { email: 'nobody@example.net' } });
		expect(nobody.text).toContain("If there&#39;s an account with this email address");
		expect(t.outbox.count('nobody@example.net')).toBe(0);

		const sent = await t.person().browser.request(`${t.origin}/auth/password/forgot`, { form: { email: 'ada@example.net' } });
		expect(sent.text).toContain("If there&#39;s an account with this email address");
		await vi.waitFor(() => expect(t.outbox.last('ada@example.net').mail?.subject).toBe(`Choose a new ${BRAND.name} password`));
		const { link } = t.outbox.last('ada@example.net');
		const token = new URL(link!).searchParams.get('token')!;
		const p = t.person();
		expect((await p.browser.request(link!)).text).toContain('Choose a new <em>password</em>');
		expect((await p.browser.request(`${t.origin}/auth/password/reset`, { form: { token, password: 'short' } })).status).toBe(400);
		const done = await p.browser.request(`${t.origin}/auth/password/reset`, { form: { token, password: 'a brand new passphrase' } });
		expect(done.status).toBe(303);
		expect(done.location).toBe(`${t.origin}/auth/password?reset=1&email=ada%40example.net`);
		// Good once.
		expect((await p.browser.request(`${t.origin}/auth/password/reset`, { form: { token, password: 'another new passphrase' } })).status).toBe(410);
		// Everywhere Ada was signed in is signed out; only the new password works.
		expect((await ada.browser.request(`${t.origin}/account`)).status).toBe(303);
		expect((await t.signIn(t.person(), 'ada@example.net', 'analytical engine')).status).toBe(401);
		expect(new URL((await t.signIn(t.person(), 'ada@example.net', 'a brand new passphrase')).url).pathname).toMatch(/^\/(machines|start)$/);
	});

	it('links an email to an account from before with its passkey', async () => {
		gh.emails.set('grace-gh', ['grace@personal.test']);
		const grace = t.person();
		gh.signInAs(grace.browser, 'grace-gh');
		await grace.browser.follow(`${t.origin}/auth/github`);
		expect(await t.makeAccount(grace, 'Grace')).toMatchObject({ ok: true });

		const email: Person = { browser: new Browser(loopbackLookup), authenticator: grace.authenticator };
		const page = await t.register(email, 'grace@example.net', 'grace hopper cobol');
		expect(page.text).toContain('Already have an account here?');
		const { ceremonyId, options } = await email.browser.postJson(`${t.origin}/auth/options`, { purpose: 'signin' });
		expect(await email.browser.postJson(`${t.origin}/auth/verify`, { purpose: 'signin', ceremonyId, response: grace.authenticator.get(options) })).toMatchObject({ ok: true });
		const user = (await t.gw.store.getUserByGithubId(gh.users.get('grace-gh')!.id))!;
		expect(user).toMatchObject({ name: 'Grace', password_email: 'grace@example.net' });
		expect(user.emails.split(',')).toContain('grace@example.net');
		expect(new URL((await t.signIn(t.person(), 'grace@example.net', 'grace hopper cobol')).url).pathname).toMatch(/^\/(machines|start)$/);
	});

	it('limits how many links one address can have mailed', async () => {
		const p = t.person();
		const statuses: number[] = [];
		for (let i = 0; i < 12; i++) statuses.push((await p.browser.request(`${t.origin}/auth/password/new`, { form: { email: `flood${i}@example.net`, password: 'flooding the outbox' } })).status);
		expect(statuses.at(-1)).toBe(429);
		expect(t.outbox.count('flood11@example.net')).toBe(0);
	});
});

describe('email and password sign-in, sign-up domains and invites', () => {
	let t: Awaited<ReturnType<typeof gateway>>;

	beforeAll(async () => {
		t = await gateway({ WHC_SIGNUP_DOMAINS: 'example.org' });
	}, 30_000);

	afterAll(async () => {
		await t?.gw.close();
	});

	it('offers only email when that is the only way, and confirms an address without making an account', async () => {
		const home = await t.person().browser.request(`${t.origin}/`);
		expect(home.text).toContain('Sign in with your email');
		expect(home.text).not.toContain('data-signin-ways');
		const p = t.person();
		const page = await t.register(p, 'dan@other.test', 'dan has no invite');
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('invite-only');
		expect(page.text).toContain('with this email address');
		expect((await p.browser.request(`${t.origin}/signup/options`, { json: { name: 'Dan' } })).status).toBe(403);
	});

	it('makes an account at a sign-up domain, and from an invite whatever the address', async () => {
		const eve = t.person();
		await t.register(eve, 'eve@example.org', 'eve at a sign-up domain');
		expect(await t.makeAccount(eve, 'Eve')).toMatchObject({ ok: true });

		const { token } = await t.gw.store.createInvite({ kind: 'signup', note: 'email' });
		const fay = t.person();
		const page = await t.register(fay, 'fay@other.test', 'fay was invited here', `/invite/${token}`);
		expect(new URL(page.url).pathname).toBe(`/invite/${token}`);
		expect(page.text).toContain('You sign in with your email as <strong>fay@other.test</strong>');
		expect(await t.makeAccount(fay, 'Fay', `/invite/${token}`)).toMatchObject({ ok: true });
		expect((await t.gw.store.getPasswordIdentity('fay@other.test'))!.user_id).toBeTruthy();
	});

	it('names the email on Admin > Users', async () => {
		const users = await t.gw.store.listUsers();
		expect(users.find((u) => u.name === 'Fay')).toMatchObject({ password_email: 'fay@other.test' });
	});
});

describe('Google beside the gateway’s own provider', () => {
	let google: FakeOidc;
	let idp: FakeOidc;
	let t: Awaited<ReturnType<typeof gateway>>;

	beforeAll(async () => {
		google = await fakeOidc();
		idp = await fakeOidc();
		t = await gateway(
			{ WHC_SIGNUP: 'open', WHC_GOOGLE_CLIENT_ID: google.clientId, WHC_GOOGLE_CLIENT_SECRET: google.clientSecret, ...idp.env },
			{ googleIssuer: google.issuer }
		);
	}, 30_000);

	afterAll(async () => {
		await t?.gw.close();
		await google?.close();
		await idp?.close();
	});

	it('offers each, in order, with email under them', async () => {
		const page = await t.person().browser.request(`${t.origin}/`);
		expect(page.text).toContain('Sign in with Google, Example SSO or your email');
		expect(page.text.indexOf('href="/auth/google"')).toBeLessThan(page.text.indexOf('href="/auth/oidc"'));
		expect(page.text).toContain('Or with your email');
	});

	it('signs in with Google at its own callback, and makes an account', async () => {
		const p = t.person();
		const start = await p.browser.request(`${t.origin}/auth/google`);
		expect(new URL(start.location!).searchParams.get('redirect_uri')).toBe(`${t.origin}/auth/google/callback`);
		google.signInAs(p.browser, 'hal', { name: 'Hal' });
		const page = await p.browser.follow(start.location!);
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('signed in with Google as <strong>hal@example.net</strong>');
		expect(page.text).toContain('Use another Google account');
		expect(await t.makeAccount(p, 'Hal')).toMatchObject({ ok: true });
		const user = (await t.gw.store.getUserByOidc(google.issuer, 'sub-hal'))!;
		expect(user).toMatchObject({ name: 'Hal', emails: 'hal@example.net' });
		const account = await p.browser.request(`${t.origin}/account`);
		expect(account.text).toContain('<h2>Google</h2>');
		const audit = await t.gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.signin' and user_id = $1", [user.id]);
		expect(audit.map((a) => JSON.parse(a.detail).with)).toEqual(['oidc+passkey']);

		const again = t.person();
		google.signInAs(again.browser, 'hal');
		expect(new URL((await again.browser.follow(`${t.origin}/auth/google`)).url).pathname).toMatch(/^\/(machines|start)$/);
	});

	it("won't finish one provider's sign-in at the other's callback", async () => {
		const p = t.person();
		google.signInAs(p.browser, 'ivy');
		const start = await p.browser.request(`${t.origin}/auth/google`);
		const back = new URL((await p.browser.request(start.location!)).location!);
		const crossed = await p.browser.request(`${t.origin}/auth/oidc/callback${back.search}`);
		expect(crossed.status).toBe(400);
		expect(crossed.text).toContain('Sign-in expired');
	});

	it('keeps one single sign-on identity an account: the other provider is a clash', async () => {
		const hal = (await t.gw.store.getUserByOidc(google.issuer, 'sub-hal'))!;
		expect(await t.gw.store.linkOidc(hal.id, { issuer: idp.issuer, subject: 'sub-hal' })).toBe(false);
	});
});
