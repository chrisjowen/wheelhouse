// Choosing the ways of signing in (WHC_SIGNIN; docs/deploy.md, "Sign-in methods"), and signing in
// with a one-time link mailed to an email address (src/control/email-link-routes.ts). The link only
// says who you are: making the account still follows WHC_SIGNUP, invites and passkeys.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BRAND } from '../src/brand.js';
import { loadConfig, signinMethods, startupWarnings } from '../src/config.js';
import type { Mail, Mailer } from '../src/mail.js';
import { createGateway } from '../src/server.js';
import { stepupField } from './flow.js';
import { Authenticator, Browser, freePort, github, loopbackLookup, type FakeGithub } from './helpers.js';

const env = { WHC_PUBLIC_URL: 'http://whc.test:8787' };
const smtp = { WHC_SMTP_HOST: 'smtp.example.net', WHC_MAIL_FROM: 'Gateway <gateway@example.net>' };
const githubCreds = { WHC_GITHUB_CLIENT_ID: 'id', WHC_GITHUB_CLIENT_SECRET: 'shh' };
const googleCreds = { WHC_GOOGLE_CLIENT_ID: 'id.apps.googleusercontent.com', WHC_GOOGLE_CLIENT_SECRET: 'shh' };

describe('WHC_SIGNIN', () => {
	it('lists ways of signing in, separated by commas or spaces', () => {
		expect(signinMethods({})).toBeUndefined();
		expect(signinMethods({ WHC_SIGNIN: ' ' })).toBeUndefined();
		expect([...signinMethods({ WHC_SIGNIN: 'GitHub, magic-link password' })!]).toEqual(['github', 'magic-link', 'password']);
		expect(() => signinMethods({ WHC_SIGNIN: 'github,saml' })).toThrow("WHC_SIGNIN may list github, google, oidc, password, magic-link, not 'saml'");
	});

	it('unset, turns on each way whose settings are set, as before, and never the link', () => {
		const c = loadConfig({ ...env, ...smtp, ...githubCreds, ...googleCreds, WHC_PASSWORD_SIGNIN: '1' });
		expect(c).toMatchObject({ github: { clientId: 'id' }, google: { name: 'Google' }, passwordSignin: true, magicLinkSignin: false });
		expect(() => loadConfig({ ...env, WHC_PASSWORD_SIGNIN: '1' })).toThrow('WHC_PASSWORD_SIGNIN needs a way to send mail');
	});

	it('set, turns on only what it lists, leaving out the rest even with their settings', () => {
		const c = loadConfig({ ...env, ...smtp, ...githubCreds, ...googleCreds, WHC_SIGNIN: 'github' });
		expect(c.github).toMatchObject({ clientId: 'id' });
		expect(c).toMatchObject({ google: undefined, oidc: undefined, passwordSignin: false, magicLinkSignin: false, signinOff: [] });
		// A provider it leaves out isn't read, so its settings can't stop the gateway either.
		expect(loadConfig({ ...env, ...githubCreds, WHC_SIGNIN: 'github', WHC_GOOGLE_CLIENT_ID: 'half' }).google).toBeUndefined();
		const mailed = loadConfig({ ...env, ...smtp, ...githubCreds, WHC_SIGNIN: 'github,password,magic-link' });
		expect(mailed).toMatchObject({ passwordSignin: true, magicLinkSignin: true, signinOff: [] });
	});

	it('starts without a way it lists whose settings are missing, and says so', () => {
		const c = loadConfig({ ...env, ...githubCreds, WHC_SIGNIN: 'github,password,magic-link' });
		expect(c).toMatchObject({ github: { clientId: 'id' }, passwordSignin: false, magicLinkSignin: false });
		const warnings = startupWarnings(c);
		expect(warnings).toContain(
			'Email and password sign-in is off: WHC_SIGNIN lists password, but it needs a way to send mail: WHC_SMTP_HOST and WHC_MAIL_FROM (or WHC_MAIL=log on a local preview)'
		);
		expect(warnings).toContain(
			'Email link sign-in is off: WHC_SIGNIN lists magic-link, but it needs a way to send mail: WHC_SMTP_HOST and WHC_MAIL_FROM (or WHC_MAIL=log on a local preview)'
		);
		expect(warnings.some((w) => w.startsWith('no way to sign in'))).toBe(false);
		expect(startupWarnings(loadConfig({ ...env, WHC_SIGNIN: 'google' }))).toEqual(
			expect.arrayContaining(['Google sign-in is off: WHC_SIGNIN lists google, but it needs WHC_GOOGLE_CLIENT_ID and WHC_GOOGLE_CLIENT_SECRET', expect.stringMatching(/^no way to sign in/)])
		);
		expect(startupWarnings(loadConfig({ ...env, ...smtp, ...githubCreds, WHC_SIGNIN: 'github', WHC_PASSWORD_SIGNIN: '1' }))).toContain(
			'WHC_PASSWORD_SIGNIN=1 is ignored: WHC_SIGNIN is set and does not list password'
		);
	});
});

/** Keeps what the gateway would have mailed. */
class Outbox implements Mailer {
	sent: Mail[] = [];
	async send(mail: Mail) {
		this.sent.push(mail);
	}
	/** The newest sign-in link mailed to `to`. */
	link(to: string) {
		const mail = this.sent.filter((m) => m.to === to).at(-1);
		return mail && /https?:\/\/\S+\/auth\/email-link\/signin\?token=\S+/.exec(mail.text)?.[0];
	}
	count(to: string) {
		return this.sent.filter((m) => m.to === to).length;
	}
}

async function gateway(extra: Record<string, string>, gh?: FakeGithub) {
	const port = await freePort();
	const origin = `http://whc.test:${port}`;
	const outbox = new Outbox();
	const gw = await createGateway(loadConfig({ ...smtp, ...gh?.env, WHC_SIGNUP: 'open', ...extra, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		localLookup: loopbackLookup,
		mailer: outbox
	});
	await gw.listen(port, '127.0.0.1');
	const person = () => ({ browser: new Browser(loopbackLookup), authenticator: new Authenticator(origin) });
	type Person = ReturnType<typeof person>;
	/** Asks for a link to `email`; returns the page and the link. */
	const ask = async (p: Person, email: string, next?: string) => {
		const page = await p.browser.request(`${origin}/auth/email-link`, { form: { email, ...(next ? { next } : {}) } });
		return { page, link: outbox.link(email.toLowerCase()) };
	};
	/** Opens `link` and presses its button; returns where that landed. */
	const use = async (p: Person, link: string) => {
		const shown = await p.browser.request(link);
		if (shown.status !== 200) return { ...shown, url: link };
		const done = await p.browser.request(`${origin}/auth/email-link/signin`, { form: { token: new URL(link).searchParams.get('token')! } });
		return done.status === 303 ? p.browser.follow(new URL(done.location!, origin).href) : { ...done, url: `${origin}/auth/email-link/signin` };
	};
	const makeAccount = async (p: Person, name: string) => {
		const { ceremonyId, options } = await p.browser.postJson(`${origin}/signup/options`, { name });
		return p.browser.postJson(`${origin}/signup/verify`, { name, ceremonyId, response: p.authenticator.create(options), passkeyName: 'key' });
	};
	return { gw, origin, outbox, person, ask, use, makeAccount };
}

describe('email link sign-in alone', () => {
	let t: Awaited<ReturnType<typeof gateway>>;

	beforeAll(async () => {
		t = await gateway({ WHC_SIGNIN: 'magic-link', ...googleCreds });
	}, 30_000);

	afterAll(async () => {
		await t?.gw.close();
	});

	it('shows only the link form on the sign-in page', async () => {
		const page = await t.person().browser.request(`${t.origin}/?next=%2Fteams`);
		expect(page.text).toContain('Sign in with your email');
		expect(page.text).toContain('data-email-link-signin');
		expect(page.text).toContain('name="next" value="/teams"');
		expect(page.text).not.toContain('data-password-signin');
		expect(page.text).not.toContain('data-signin-ways');
		expect(page.text).not.toContain('/auth/google');
		expect((await t.person().browser.request(`${t.origin}/auth/password`)).status).toBe(404);
		expect((await t.person().browser.request(`${t.origin}/auth/google`)).status).toBe(404);
	});

	it('mails a link that makes an account, once', async () => {
		const ada = t.person();
		const { page, link } = await t.ask(ada, 'Ada@Example.net', '/account');
		expect(page.status).toBe(200);
		expect(page.text).toContain('data-mail-sent');
		expect(t.outbox.sent.at(-1)!.subject).toBe(`Sign in to ${BRAND.name}`);
		expect(link).toBeTruthy();
		// Opening it (as a mail scanner would) doesn't spend it: only the button does.
		expect((await t.person().browser.request(link!)).text).toContain('Sign in as <em>ada@example.net</em>');
		const signup = await t.use(ada, link!);
		expect(new URL(signup.url).pathname).toBe('/signup');
		expect(signup.text).toContain('signed in with your email as <strong>ada@example.net</strong>');
		expect(await t.makeAccount(ada, 'Ada')).toMatchObject({ ok: true });
		expect((await t.use(t.person(), link!)).status).toBe(410);
		const identity = (await t.gw.store.getPasswordIdentity('ada@example.net'))!;
		expect(identity.verified_at).toBeTruthy();
		expect((await t.gw.store.getUser(identity.user_id!))!).toMatchObject({ name: 'Ada', password_email: 'ada@example.net' });
	});

	it('signs an account in with a new link, without a passkey', async () => {
		const p = t.person();
		const { link } = await t.ask(p, 'ada@example.net', '/account');
		const page = await t.use(p, link!);
		expect(new URL(page.url).pathname).toBe('/account');
		expect(page.text).toContain('You sign in with <strong>ada@example.net</strong>: we email you a link.');
		const audit = await t.gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.signin' order by id desc limit 1", []);
		expect(JSON.parse(audit[0]!.detail)).toEqual({ with: 'email-link' });
	});

	it('stops a link working once it expires, or once a newer one is sent', async () => {
		const p = t.person();
		const { link: first } = await t.ask(p, 'bo@example.net');
		const { link: second } = await t.ask(p, 'bo@example.net');
		expect((await t.use(p, first!)).status).toBe(410);
		await t.gw.store.db.query("update password_tokens set expires_at = $1 where kind = 'signin'", [Date.now() - 1]);
		expect((await t.use(p, second!)).status).toBe(410);
	});

	it('limits how many links one address can have mailed', async () => {
		const statuses: number[] = [];
		for (let i = 0; i < 4; i++) statuses.push((await t.ask(t.person(), 'cy@example.net')).page.status);
		expect(statuses).toEqual([200, 200, 200, 429]);
		expect(t.outbox.count('cy@example.net')).toBe(3);
	});
});

describe('GitHub, email and password, and email link together', () => {
	let gh: FakeGithub;
	let t: Awaited<ReturnType<typeof gateway>>;

	beforeAll(async () => {
		gh = await github();
		t = await gateway({ WHC_SIGNIN: 'github,password,magic-link', ...googleCreds }, gh);
	}, 30_000);

	afterAll(async () => {
		await t?.gw.close();
	});

	it('offers each it lists, and not Google', async () => {
		const page = await t.person().browser.request(`${t.origin}/?next=%2Fteams`);
		expect(page.text).toContain('Sign in with GitHub or your email');
		expect(page.text).toContain('data-github-signin');
		expect(page.text).toContain('data-password-signin');
		expect(page.text).toContain('href="/auth/email-link?next=%2Fteams" data-email-link');
		expect(page.text).not.toContain('/auth/google');
	});

	it("drops a password someone else set before the address's owner signed in with a link", async () => {
		const mallory = t.person();
		await mallory.browser.request(`${t.origin}/auth/password/new`, { form: { email: 'dee@example.net', password: 'mallory knows this' } });
		const dee = t.person();
		const { link } = await t.ask(dee, 'dee@example.net');
		expect(new URL((await t.use(dee, link!)).url).pathname).toBe('/signup');
		const signIn = await t.person().browser.request(`${t.origin}/auth/password`, { form: { email: 'dee@example.net', password: 'mallory knows this' } });
		expect(signIn.status).toBe(401);
	});

	/** Someone signed in with GitHub, with an account made, and their passkey not used for a while. */
	const githubAccount = async (login: string) => {
		const p = t.person();
		gh.emails.set(login, [`${login}@github.test`]);
		gh.signInAs(p.browser, login);
		await p.browser.follow(`${t.origin}/auth/github`);
		expect(await t.makeAccount(p, login)).toMatchObject({ ok: true });
		await t.gw.store.db.query('update sessions set stepup_at = 0', []);
		return { ...p, gateway: t.origin, login };
	};
	const choose = (p: ReturnType<typeof t.person>, link: string, choice?: string, more: Record<string, string> = {}) =>
		p.browser.request(`${t.origin}/auth/email-link/signin`, { form: { token: new URL(link).searchParams.get('token')!, ...(choice ? { choice } : {}), ...more } });
	const choices = async (userId: string) =>
		(await t.gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.email_choice' and user_id = $1 order by id", [userId])).map((a) => JSON.parse(a.detail));

	it('asks someone signed in as another account to switch or add the email, spending the link only once they choose', async () => {
		const fay = await githubAccount('fay-gh');
		const user = (await t.gw.store.getUserByGithubId(gh.users.get('fay-gh')!.id))!;
		const { link } = await t.ask(fay, 'fay@gmail.test', '/account');
		const asked = await fay.browser.request(link!);
		expect(asked.text).toContain("You're signed in as <em>@fay-gh</em>");
		expect(asked.text).toContain('Switch to <strong>fay@gmail.test</strong>, or add this email to @fay-gh?');
		expect(asked.text).toContain('data-email-add');
		// The plain button, with no choice, asks the same; adding asks for the passkey first. Neither spends the link.
		expect((await choose(fay, link!)).text).toContain('data-email-choice');
		const stepup = await choose(fay, link!, 'add');
		expect(stepup.status).toBe(401);
		expect(stepup.text).toContain('confirm with your passkey');
		const added = await choose(fay, link!, 'add', { stepup: await stepupField(fay) });
		expect(added.status).toBe(303);
		expect(added.location).toBe(`${t.origin}/account`);
		expect(await t.gw.store.getUser(user.id)).toMatchObject({ github_login: 'fay-gh', password_email: 'fay@gmail.test' });
		expect(await choices(user.id)).toEqual([{ email: 'fay@gmail.test', choice: 'add', via: 'email-link' }]);
		expect((await choose(fay, link!, 'add')).status).toBe(410);

		// Now it's Fay's own email: a link to it just goes on, in the same session.
		const { link: again } = await t.ask(fay, 'fay@gmail.test', '/account');
		expect((await fay.browser.request(again!)).text).toContain('Sign in as <em>fay@gmail.test</em>');
		const same = await choose(fay, again!);
		expect(same.location).toBe(`${t.origin}/account`);
		expect((await fay.browser.request(`${t.origin}/account`)).status).toBe(200);
		expect(await choices(user.id)).toHaveLength(1);
	});

	it('switches to an email with no account: signs out, then makes the account as any sign-in would', async () => {
		const gus = await githubAccount('gus-gh');
		const user = (await t.gw.store.getUserByGithubId(gh.users.get('gus-gh')!.id))!;
		const { link } = await t.ask(gus, 'gus@gmail.test');
		const page = await choose(gus, link!, 'switch');
		expect(page.location).toBe(`${t.origin}/signup`);
		expect((await gus.browser.follow(`${t.origin}/signup`)).text).toContain('signed in with your email as <strong>gus@gmail.test</strong>');
		const live = await t.gw.store.db.query<{ n: number }>('select count(*)::int as n from sessions where user_id = $1 and ended_at is null', [user.id]);
		expect(live[0]!.n).toBe(0);
		expect(await choices(user.id)).toEqual([{ email: 'gus@gmail.test', choice: 'switch', via: 'email-link' }]);
	});

	it("switches to an email's own account, and offers no adding an email another account has", async () => {
		const jo = t.person();
		const { link: first } = await t.ask(jo, 'jo@gmail.test');
		await t.use(jo, first!);
		expect(await t.makeAccount(jo, 'Jo')).toMatchObject({ ok: true });
		const hal = await githubAccount('hal-gh');
		const { link } = await t.ask(hal, 'jo@gmail.test', '/account');
		const asked = await hal.browser.request(link!);
		expect(asked.text).toContain('jo@gmail.test signs in to another account.');
		expect(asked.text).not.toContain('data-email-add');
		// Adding it anyway only asks again.
		expect((await choose(hal, link!, 'add')).text).toContain('data-email-choice');
		const switched = await choose(hal, link!, 'switch');
		expect(switched.location).toBe(`${t.origin}/account`);
		expect((await hal.browser.follow(`${t.origin}/account`)).text).toContain('You sign in with <strong>jo@gmail.test</strong>');
	});

	it('asks the same of an email and password sign-in, with a fresh token to carry the choice', async () => {
		const kim = await githubAccount('kim-gh');
		const p = { ...t.person(), browser: kim.browser };
		await p.browser.request(`${t.origin}/auth/password/new`, { form: { email: 'kim@gmail.test', password: 'kim chose this one' } });
		const confirmLink = /https?:\/\/\S+\/auth\/password\/confirm\?token=(\S+)/.exec(t.outbox.sent.filter((m) => m.to === 'kim@gmail.test').at(-1)!.text)!;
		const asked = await p.browser.request(`${t.origin}/auth/password/confirm`, { form: { token: confirmLink[1]!, password: 'kim chose this one' } });
		expect(asked.text).toContain("You're signed in as <em>@kim-gh</em>");
		expect(asked.text).toContain('action="/auth/password/choose"');
		const token = /name="token" value="([^"]+)"/.exec(asked.text)![1]!;
		const added = await p.browser.request(`${t.origin}/auth/password/choose`, { form: { token, choice: 'add', stepup: await stepupField(kim) } });
		expect(added.status).toBe(303);
		expect((await t.gw.store.getUserByGithubId(gh.users.get('kim-gh')!.id))!.password_email).toBe('kim@gmail.test');
		expect((await p.browser.request(`${t.origin}/auth/password/choose`, { form: { token, choice: 'add' } })).status).toBe(410);
	});

	it('shares its mail limits with email and password', async () => {
		const p = t.person();
		for (let i = 0; i < 3; i++) await p.browser.request(`${t.origin}/auth/password/new`, { form: { email: 'eli@example.net', password: 'eli chose this one' } });
		expect((await t.ask(t.person(), 'eli@example.net')).page.status).toBe(429);
	});
});
