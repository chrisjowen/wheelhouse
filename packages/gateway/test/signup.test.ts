// Who may make an account without an invite (WHC_SIGNUP; design.md, "Accounts and sign-in"): open
// sign-up on managed, needing a verified GitHub email and capped per address and per day; invite-only
// self-hosted, the allow-list when WHC_GITHUB_ALLOW is set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startupWarnings } from '../src/config.js';
import { AccessLimiter } from '../src/control/access.js';
import { createGateway, type Gateway } from '../src/server.js';
import { HOUR } from '../src/store.js';
import { githubSignIn, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup, type FakeGithub } from './helpers.js';

const env = { WHC_PUBLIC_URL: 'http://whc.test:8787' };

describe('WHC_SIGNUP', () => {
	it('is open on managed and invite-only self-hosted, unless an allow-list is set', () => {
		expect(loadConfig({ ...env, WHC_DEPLOYMENT_MODE: 'managed' }).signup).toBe('open');
		expect(loadConfig({ ...env, WHC_DEPLOYMENT_MODE: 'self-hosted' }).signup).toBe('invite');
		expect(loadConfig({ ...env, WHC_GITHUB_ALLOW: 'someone' }).signup).toBe('allowlist');
		expect(loadConfig({ ...env, WHC_DEPLOYMENT_MODE: 'managed', WHC_SIGNUP: 'invite' }).signup).toBe('invite');
		expect(loadConfig({ ...env, WHC_SIGNUP: 'open' }).signup).toBe('open');
		expect(() => loadConfig({ ...env, WHC_SIGNUP: 'anyone' })).toThrow(/WHC_SIGNUP must be/);
	});

	it('warns that an allow-list does nothing when only invites make accounts', () => {
		const config = loadConfig({ ...env, WHC_GITHUB_CLIENT_ID: 'id', WHC_GITHUB_CLIENT_SECRET: 'secret', WHC_GITHUB_ALLOW: 'someone', WHC_SIGNUP: 'invite' });
		expect(startupWarnings(config)).toContain('WHC_GITHUB_ALLOW and WHC_SIGNUP_DOMAINS are ignored with WHC_SIGNUP=invite: only invites make accounts');
	});
});

/** A gateway with GitHub sign-in in the given sign-up mode. */
async function gateway(gh: FakeGithub, extra: Record<string, string>) {
	const port = await freePort();
	const origin = `http://whc.test:${port}`;
	const gw = await createGateway(loadConfig({ ...gh.env, ...extra, WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	return { gw, origin };
}

/** Makes the account from the sign-up page, as its form does. */
async function makeAccount(gateway: string, f: Flow, name: string) {
	const { ceremonyId, options } = await f.browser.postJson(`${gateway}/signup/options`, { name });
	return f.browser.postJson(`${gateway}/signup/verify`, { name, ceremonyId, response: f.authenticator.create(options), passkeyName: 'key' });
}

describe('open sign-up', () => {
	let gh: FakeGithub;
	let gw: Gateway;
	let origin: string;

	beforeAll(async () => {
		gh = await github();
		({ gw, origin } = await gateway(gh, { WHC_DEPLOYMENT_MODE: 'managed' }));
	}, 30_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('says signing in with GitHub makes your account', async () => {
		const home = await newFlow(origin, loopbackLookup).browser.request(`${origin}/`);
		expect(home.text).toContain('New here? Signing in makes your account.');
		expect(home.text).not.toContain('invite link');
	});

	it('makes an account for anyone signed in to GitHub with a verified email, never an admin', async () => {
		const f = newFlow(origin, loopbackLookup, 'new-customer');
		gh.emails.set(f.login, ['new@example.net']);
		const page = await githubSignIn(f);
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('Make your account');
		expect(page.text).toContain('data-invite="/signup"');
		expect(await makeAccount(origin, f, 'New Customer')).toMatchObject({ ok: true, next: '/' });
		const user = (await gw.store.listUsers()).find((u) => u.github_login === 'new-customer')!;
		expect(user).toMatchObject({ name: 'New Customer', is_admin: false, emails: 'new@example.net' });
		const audit = (await gw.store.listAudit(user.id, 10)).map((r) => [r.kind, r.detail]);
		expect(audit).toContainEqual(['account.created', JSON.stringify({ login: 'new-customer', by: 'open' })]);
		expect((await f.browser.request(`${origin}/start`)).status).toBe(200);
	});

	it('needs a verified email on the GitHub account, and lets it in once there is one', async () => {
		const f = newFlow(origin, loopbackLookup, 'no-email');
		const page = await githubSignIn(f);
		expect(page.text).toContain('data-signup-refused');
		expect(page.text).toContain('no verified email address');
		expect(page.text).toContain(`href="${gh.url}/settings/emails"`);
		expect(page.text).not.toContain('data-invite="/signup"');
		const options = await f.browser.request(`${origin}/signup/options`, { json: { name: 'No email' } });
		expect(options.status).toBe(403);
		expect(JSON.parse(options.text).error).toContain('no verified email address');
		const verify = await f.browser.request(`${origin}/signup/verify`, { json: { name: 'No email' } });
		expect(verify.status).toBe(403);
		expect((await gw.store.listUsers()).some((u) => u.github_login === 'no-email')).toBe(false);

		gh.emails.set(f.login, ['verified@example.net']);
		expect((await f.browser.request(`${origin}/signup`)).text).toContain('data-invite="/signup"');
		expect(await makeAccount(origin, f, 'Now verified')).toMatchObject({ ok: true });
	});

	it('caps the accounts one address makes, and says when to try again', async () => {
		const real = gw.control.signups;
		Object.assign(gw.control, { signups: new AccessLimiter({ perIp: 1, windowMs: 24 * HOUR, ceiling: 100, ceilingMs: 24 * HOUR }) });
		try {
			const first = newFlow(origin, loopbackLookup, 'first-here');
			gh.emails.set(first.login, ['first@example.net']);
			await githubSignIn(first);
			expect(await makeAccount(origin, first, 'First')).toMatchObject({ ok: true });

			const second = newFlow(origin, loopbackLookup, 'second-here');
			gh.emails.set(second.login, ['second@example.net']);
			const page = await githubSignIn(second);
			expect(page.text).toContain('Too many new accounts for now. Try again in 24 hours.');
			expect(page.text).not.toContain('data-invite="/signup"');
			const r = await second.browser.request(`${origin}/signup/options`, { json: { name: 'Second' } });
			expect(r.status).toBe(429);
			expect(Number(r.headers['retry-after'])).toBeGreaterThan(23 * 3600);
		} finally {
			Object.assign(gw.control, { signups: real });
		}
	});

	it('still takes invites, which are the only way to make an admin', async () => {
		const f = newFlow(origin, loopbackLookup, 'invited-admin');
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'admin' });
		const path = `/invite/${token}`;
		const page = await githubSignIn(f, path);
		expect(new URL(page.url).pathname).toBe(path);
		const { ceremonyId, options } = await f.browser.postJson(`${origin}${path}/options`, { name: 'Admin' });
		expect((await f.browser.postJson(`${origin}${path}/verify`, { name: 'Admin', ceremonyId, response: f.authenticator.create(options), passkeyName: 'k' })).ok).toBe(true);
		expect((await gw.store.listUsers()).find((u) => u.github_login === 'invited-admin')).toMatchObject({ is_admin: true });
	});
});

describe('invite-only sign-up', () => {
	let gh: FakeGithub;
	let gw: Gateway;
	let origin: string;

	beforeAll(async () => {
		gh = await github();
		({ gw, origin } = await gateway(gh, { WHC_SIGNUP: 'invite', WHC_GITHUB_ALLOW: 'listed-one' }));
	}, 30_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('turns away even an allow-listed login with a verified email', async () => {
		const f = newFlow(origin, loopbackLookup, 'listed-one');
		gh.emails.set(f.login, ['listed@example.net']);
		const page = await githubSignIn(f);
		expect(page.text).toContain('invite-only');
		expect(page.text).not.toContain('data-invite="/signup"');
		expect((await f.browser.request(`${origin}/signup/options`, { json: { name: 'Listed' } })).status).toBe(403);
		expect((await newFlow(origin, loopbackLookup).browser.request(`${origin}/`)).text).toContain('Open the invite link your administrator sent you.');
	});
});

describe('sign-up in a local demo', () => {
	let gh: FakeGithub;
	let gw: Gateway;
	let origin: string;

	beforeAll(async () => {
		gh = await github();
		const port = await freePort();
		origin = `http://127.0.0.1:${port}`;
		gw = await createGateway(loadConfig({ ...gh.env, WHC_DEPLOYMENT_MODE: 'managed', WHC_DEMO: '1', WHC_DOCKET: 'local', WHC_PUBLIC_URL: origin, PORT: String(port) }));
		await gw.listen(port, '127.0.0.1');
	}, 30_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('makes the account without a passkey, which a loopback address cannot have, after the same checks', async () => {
		const f = newFlow(origin, undefined, 'demo-newcomer');
		const page = await githubSignIn(f);
		expect(page.text).toContain('no verified email address');
		expect(page.text).not.toContain('data-signup-demo');
		// Refused, it shows the sign-up page again, which says why.
		const refused = await f.browser.request(`${origin}/signup/demo`, { form: { name: 'Newcomer' } });
		expect(refused.location).toBe(`${origin}/signup`);
		expect((await gw.store.listUsers()).some((u) => u.github_login === 'demo-newcomer')).toBe(false);

		gh.emails.set(f.login, ['newcomer@example.net']);
		expect((await f.browser.request(`${origin}/signup`)).text).toContain('data-signup-demo');
		const made = await f.browser.request(`${origin}/signup/demo`, { form: { name: 'Newcomer' } });
		expect(made.location).toBe(`${origin}/`);
		const user = (await gw.store.listUsers()).find((u) => u.github_login === 'demo-newcomer')!;
		expect(user).toMatchObject({ name: 'Newcomer', is_admin: false });
		expect(await gw.store.listPasskeys(user.id)).toHaveLength(0);
		const audit = (await gw.store.listAudit(user.id, 10)).map((r) => [r.kind, r.detail]);
		expect(audit).toContainEqual(['account.created', JSON.stringify({ login: 'demo-newcomer', by: 'open', demo: true })]);
		expect((await f.browser.request(`${origin}/start`)).status).toBe(200);
	});
});

describe('sign-up outside a demo', () => {
	it('has no way to make an account without a passkey', async () => {
		const gh = await github();
		const { gw, origin } = await gateway(gh, { WHC_DEPLOYMENT_MODE: 'managed' });
		try {
			const f = newFlow(origin, loopbackLookup, 'no-demo-here');
			gh.emails.set(f.login, ['here@example.net']);
			const page = await githubSignIn(f);
			expect(page.text).toContain('data-invite="/signup"');
			expect(page.text).not.toContain('data-signup-demo');
			expect((await f.browser.request(`${origin}/signup/demo`, { form: { name: 'X' } })).status).toBeGreaterThanOrEqual(400);
			expect((await gw.store.listUsers()).some((u) => u.github_login === 'no-demo-here')).toBe(false);
		} finally {
			await gw.close();
		}
	});
});
