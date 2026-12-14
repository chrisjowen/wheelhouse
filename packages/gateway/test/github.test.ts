// Signing in with GitHub (design.md, "Sign-in") against a fake GitHub, and the GitHub credentials a
// hosted machine gets from it (hosted.md, "GitHub on the machine"), on the local provisioner.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ghCredentials } from '../src/connector/gh.js';
import { tokenTag } from '../src/github.js';
import { LocalProvisioner, type StandIns } from '../src/hosted/local.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { HostedMachine } from '../src/store.js';
import { acceptInvite, githubSignIn, newFlow, pairMachine, signIn, stepupField, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup, type FakeGithub } from './helpers.js';

let gw: Gateway;
let origin: string;
let gh: FakeGithub;
let f: Flow;

beforeAll(async () => {
	gh = await github();
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...gh.env, WHC_GITHUB_ALLOW: 'Allowed-One, someone-else', WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 200, haltMs: 100 }),
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
	f = newFlow(origin, loopbackLookup, 'chris-gh');
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

const userOf = async (login: string) => (await gw.store.listUsers()).find((u) => u.github_login === login);
const sealedToken = async (login: string) => gw.store.githubToken((await userOf(login))!.id);
/** The plain token the fake GitHub gave a login most recently, live or revoked since. */
const latestToken = (login: string) => gh.issued.filter((t) => t.login === login).at(-1)?.token;
/** Signs in again as a launch does: asking too for the scopes a hosted machine's token needs. */
const machineSignIn = async (g: Flow) => {
	const r = await g.browser.follow(`${origin}/auth/github?for=machines`);
	expect(r.status).toBe(200);
	expect(gh.scopes.at(-1)).toBe('repo read:org workflow user:email');
};

describe('signing in', () => {
	it('lets no page through before GitHub says who you are', async () => {
		const b = newFlow(origin, loopbackLookup).browser;
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'x' });
		for (const p of ['/machines', '/start', '/account', '/admin', '/activity', '/hosted/new', '/signup', `/invite/${token}`]) {
			const r = await b.request(`${origin}${p}`);
			expect(r.status, p).toBe(303);
			expect(r.location, p).toBe(`${origin}/?next=${encodeURIComponent(p)}`);
		}
		for (const p of ['/auth/options', '/auth/verify', `/invite/${token}/options`, '/signup/options', '/hosted']) {
			const r = await b.request(`${origin}${p}`, { json: { purpose: 'signin' } });
			expect(r.status, p).toBe(401);
			// A sentence for the page to show, never a bare code.
			expect(JSON.parse(r.text).error, p).toMatch(/ .*\.$/);
		}
		const home = await b.request(`${origin}/?next=%2Fmachines`);
		expect(home.status).toBe(200);
		expect(home.text).toContain('Sign in with GitHub');
		expect(home.text).toContain('href="/auth/github?next=%2Fmachines"');
		expect(home.text).not.toContain('data-passkey="signin"');
	});

	it('asks GitHub for user:email only to sign in, with PKCE and a state bound to this browser', async () => {
		const b = newFlow(origin, loopbackLookup).browser;
		const r = await b.request(`${origin}/auth/github?next=%2Fmachines`);
		expect(r.status).toBe(303);
		const to = new URL(r.location!);
		expect(to.origin + to.pathname).toBe(`${gh.url}/login/oauth/authorize`);
		expect(to.searchParams.get('scope')).toBe('user:email');
		expect(to.searchParams.get('redirect_uri')).toBe(`${origin}/auth/github/callback`);
		expect(to.searchParams.get('code_challenge_method')).toBe('S256');
		expect(to.searchParams.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
		expect(String(r.headers['set-cookie'])).toMatch(/__Host-whc_github=.*HttpOnly.*SameSite=Lax/);
	});

	it('asks for repo, read:org and workflow too only for a hosted machine', async () => {
		const b = newFlow(origin, loopbackLookup).browser;
		const r = await b.request(`${origin}/auth/github?next=%2Fhosted%2Fx&for=machines`);
		expect(new URL(r.location!).searchParams.get('scope')).toBe('repo read:org workflow user:email');
	});

	it('refuses a callback whose state is not the one this browser was sent with, and a replayed one', async () => {
		const g = newFlow(origin, loopbackLookup, 'replayer');
		gh.signInAs(g.browser, g.login);
		const start = await g.browser.request(`${origin}/auth/github`);
		const back = (await g.browser.request(start.location!)).location!;
		const forged = new URL(back);
		forged.searchParams.set('state', 'x'.repeat(43));
		expect((await g.browser.request(forged.href)).status).toBe(400);
		// A callback in another browser (no cookie) is refused too.
		expect((await newFlow(origin, loopbackLookup).browser.request(back)).status).toBe(400);
		// The forged one spent nothing: the real one still works, once.
		const ok = await g.browser.request(back);
		expect(ok.status).toBe(303);
		expect(ok.location).toBe(`${origin}/signup`);
		// Replayed in another browser, it is refused; in this one it only goes back where it went.
		const replay = await newFlow(origin, loopbackLookup).browser.request(back);
		expect(replay.status).toBe(400);
		expect(replay.text).toContain('Sign-in expired');
		const again = await g.browser.request(back);
		expect(again.location).toBe(`${origin}/signup`);
		expect(gh.issued.filter((t) => t.login === g.login)).toHaveLength(1);
	});

	it('lets a sign-in started in one tab finish after another tab started one too', async () => {
		const g = newFlow(origin, loopbackLookup, 'two-tabs');
		gh.signInAs(g.browser, g.login);
		// Two tabs (or one tab, back and again) start a sign-in each, before either comes back.
		const first = await g.browser.request(`${origin}/auth/github?next=%2Fmachines`);
		const second = await g.browser.request(`${origin}/auth/github?next=%2Faccount`);
		expect(new URL(first.location!).searchParams.get('state')).toBe(new URL(second.location!).searchParams.get('state'));
		// The first tab comes back first: it signs in, and goes where the latest asked.
		const firstBack = (await g.browser.request(first.location!)).location!;
		const signedIn = await g.browser.request(firstBack);
		expect(signedIn.status).toBe(303);
		expect(signedIn.location).toBe(`${origin}/signup`);
		// The second tab, back from GitHub afterwards, goes there too instead of "Sign-in expired".
		const secondBack = (await g.browser.request(second.location!)).location!;
		const later = await g.browser.request(secondBack);
		expect(later.location).toBe(`${origin}/signup`);
		// Once a sign-in has come back, the next one is a new one.
		const fresh = await g.browser.request(`${origin}/auth/github`);
		expect(new URL(fresh.location!).searchParams.get('state')).not.toBe(new URL(first.location!).searchParams.get('state'));
	});

	it('says why when GitHub does not sign you in', async () => {
		const b = newFlow(origin, loopbackLookup).browser;
		// Not signed in to the fake GitHub: it answers access_denied.
		const r = await b.follow(`${origin}/auth/github`);
		expect(r.status).toBe(400);
		expect(r.text).toContain('GitHub did not sign you in (access_denied)');
	});

	it('needs an invite to make an account, unless the GitHub login is on the allow-list', async () => {
		const stranger = newFlow(origin, loopbackLookup, 'stranger');
		const page = await githubSignIn(stranger);
		expect(new URL(page.url).pathname).toBe('/signup');
		expect(page.text).toContain('signed in to GitHub as <strong>stranger</strong>');
		expect(page.text).toContain('invite-only');
		expect(page.text).not.toContain('data-invite="/signup"');
		expect((await stranger.browser.request(`${origin}/signup/options`, { json: { name: 'S' } })).status).toBe(403);
		expect((await stranger.browser.request(`${origin}/machines`)).location).toBe(`${origin}/signup`);
		// Not this account after all: it is forgotten here, and its token revoked.
		const token = latestToken('stranger')!;
		expect((await stranger.browser.request(`${origin}/signout`, { form: {} })).location).toBe(`${origin}/`);
		expect(gh.revoked).toContain(token);
		expect((await stranger.browser.request(`${origin}/signup`)).status).toBe(303);

		const allowed = newFlow(origin, loopbackLookup, 'allowed-one');
		const form = await githubSignIn(allowed);
		expect(form.text).toContain('data-invite="/signup"');
		const { ceremonyId, options } = await allowed.browser.postJson(`${origin}/signup/options`, { name: 'Allowed' });
		const done = await allowed.browser.postJson(`${origin}/signup/verify`, { name: 'Allowed', ceremonyId, response: allowed.authenticator.create(options), passkeyName: 'key' });
		expect(done).toMatchObject({ ok: true, next: '/' });
		const u = (await userOf('allowed-one'))!;
		expect(u).toMatchObject({ name: 'Allowed', is_admin: false });
		expect(await gw.store.listPasskeys(u.id)).toHaveLength(1);
		expect((await allowed.browser.request(`${origin}/start`)).status).toBe(200);
	});

	it('keeps the verified emails GitHub reports, refreshing them each sign-in (docs/teams.md, the Viewer role)', async () => {
		const f2 = newFlow(origin, loopbackLookup, 'has-emails');
		gh.emails.set(f2.login, ['Work@Acme.TEST']);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'emails' });
		await acceptInvite(f2, `${origin}/invite/${token}`, 'Has Emails');
		expect((await userOf('has-emails'))!.emails).toBe('work@acme.test');
		// A later sign-in with a different verified email replaces it, not adds to it.
		gh.emails.set(f2.login, ['new@acme.test']);
		await signIn(f2);
		expect((await userOf('has-emails'))!.emails).toBe('new@acme.test');
	});

	it('made the invited account for the GitHub account signed in, which signs in with it from then on', async () => {
		const u = (await userOf('chris-gh'))!;
		expect(u).toMatchObject({ name: 'Chris', is_admin: true, github_id: gh.users.get('chris-gh')!.id });
		const again = newFlow(origin, loopbackLookup, 'chris-gh');
		again.authenticator = f.authenticator;
		await signIn(again);
		expect((await again.browser.request(`${origin}/account`)).text).toContain('You sign in with GitHub as <strong>chris-gh</strong>');
		// GitHub alone is no step-up: a machine action still asks for the passkey.
		const asked = await again.browser.request(`${origin}/hosted`, { form: { name: 'nope', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' } });
		expect(asked.status).toBe(401);
		expect(asked.text).toContain('Confirm it is you');
		const kinds = (await gw.store.listAudit(u.id, 50)).map((r) => [r.kind, r.detail]);
		expect(kinds).toContainEqual(['account.signin', JSON.stringify({ with: 'github', login: 'chris-gh' })]);
	});

	it('keeps no token from a plain sign-in: it reads the emails, then is revoked', async () => {
		await signIn(f);
		const token = latestToken('chris-gh')!;
		expect(gh.issued.at(-1)).toMatchObject({ token, scopes: 'user:email' });
		await vi.waitFor(() => expect(gh.revoked).toContain(token));
		expect(await sealedToken('chris-gh')).toBeUndefined();
	});

	it('keeps the token of a sign-in made for a hosted machine from an invite, before the account exists', async () => {
		const n = newFlow(origin, loopbackLookup, 'machine-first');
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'machine first' });
		const path = `/invite/${token}`;
		gh.signInAs(n.browser, n.login);
		const page = await n.browser.follow(`${origin}/auth/github?next=${encodeURIComponent(path)}&for=machines`);
		expect(new URL(page.url).pathname).toBe(path);
		const { ceremonyId, options } = await n.browser.postJson(`${origin}${path}/options`, { name: 'Machine first' });
		expect((await n.browser.postJson(`${origin}${path}/verify`, { name: 'Machine first', ceremonyId, response: n.authenticator.create(options), passkeyName: 'k' })).ok).toBe(true);
		expect(await sealedToken('machine-first')).toMatch(/^v1\./);
		expect(gh.revoked).not.toContain(latestToken('machine-first'));
	});

	it('links an account from before GitHub sign-in with its passkey, and only that one', async () => {
		const old = newFlow(origin, loopbackLookup, 'old-timer');
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'old' });
		await acceptInvite(old, `${origin}/invite/${token}`, 'Old timer');
		const u = (await userOf('old-timer'))!;
		// As made before GitHub sign-in: no GitHub account. Its session from then doesn't count any more.
		await gw.store.db.query('update users set github_id = null, github_login = null, github_token = null where id = $1', [u.id]);
		await gw.store.db.query('update sessions set github = false where user_id = $1', [u.id]);
		expect((await old.browser.request(`${origin}/machines`)).location).toBe(`${origin}/?next=%2Fmachines`);

		const back = newFlow(origin, loopbackLookup, 'old-timer');
		back.authenticator = old.authenticator;
		const page = await githubSignIn(back);
		expect(page.text).toContain('Had an account before GitHub sign-in?');
		const { ceremonyId, options } = await back.browser.postJson(`${origin}/auth/options`, { purpose: 'signin' });
		const linked = await back.browser.postJson(`${origin}/auth/verify`, { purpose: 'signin', ceremonyId, response: back.authenticator.get(options) });
		expect(linked).toMatchObject({ ok: true, next: '/' });
		expect((await gw.store.getUser(u.id))!.github_login).toBe('old-timer');
		expect((await back.browser.request(`${origin}/account`)).status).toBe(200);
		expect((await gw.store.listAudit(u.id, 20)).map((r) => r.kind)).toContain('account.github_linked');
		// Linking GitHub in one browser lets in no session from before it in another.
		expect((await old.browser.request(`${origin}/machines`)).location).toBe(`${origin}/?next=%2Fmachines`);

		// Its passkey can't move it to yet another GitHub account.
		const thief = newFlow(origin, loopbackLookup, 'someone-else');
		thief.authenticator = old.authenticator;
		await githubSignIn(thief);
		const o = await thief.browser.postJson(`${origin}/auth/options`, { purpose: 'signin' });
		const refused = await thief.browser.request(`${origin}/auth/verify`, { json: { purpose: 'signin', ceremonyId: o.ceremonyId, response: thief.authenticator.get(o.options) } });
		expect(refused.status).toBe(409);
		expect(refused.text).toContain('another GitHub account (old-timer)');
	});

	it('makes no session when the GitHub account was linked to another account meanwhile', async () => {
		const old = newFlow(origin, loopbackLookup, 'late-linker');
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'late' });
		await acceptInvite(old, `${origin}/invite/${token}`, 'Late linker');
		const u = (await userOf('late-linker'))!;
		await gw.store.db.query('update users set github_id = null, github_login = null, github_token = null where id = $1', [u.id]);

		const back = newFlow(origin, loopbackLookup, 'late-linker');
		back.authenticator = old.authenticator;
		await githubSignIn(back);
		const [held] = await gw.store.db.query<{ github_id: number }>('select github_id from github_signins where github_login = $1', ['late-linker']);
		// Another browser made an account for the same GitHub account first.
		const other = await gw.store.createUser('Other', false);
		await gw.store.db.query('update users set github_id = $2, github_login = $3 where id = $1', [other.id, held!.github_id, 'late-linker']);

		const o = await back.browser.postJson(`${origin}/auth/options`, { purpose: 'signin' });
		const r = await back.browser.request(`${origin}/auth/verify`, { json: { purpose: 'signin', ceremonyId: o.ceremonyId, response: back.authenticator.get(o.options) } });
		expect(r.status).toBe(409);
		expect(JSON.parse(r.text).error).toBe('This GitHub account already has an account here. Sign in again.');
		expect(back.browser.cookieHeader('whc.test') ?? '').not.toContain('__Host-whc_session');
		expect((await gw.store.getUser(u.id))!.github_id).toBeNull();
	});

	it('leaves a recovery invite usable when its GitHub account was linked to another account meanwhile', async () => {
		const old = newFlow(origin, loopbackLookup, 'lost-key');
		const signup = await gw.store.createInvite({ kind: 'signup', note: 'lost' });
		await acceptInvite(old, `${origin}/invite/${signup.token}`, 'Lost key');
		const u = (await userOf('lost-key'))!;
		await gw.store.db.query('update users set github_id = null, github_login = null, github_token = null where id = $1', [u.id]);
		const { token } = await gw.store.createInvite({ kind: 'recovery', userId: u.id, note: 'lost' });
		const path = `/invite/${token}`;

		const back = newFlow(origin, loopbackLookup, 'lost-key');
		await githubSignIn(back, path);
		const [held] = await gw.store.db.query<{ github_id: number }>('select github_id from github_signins where github_login = $1', ['lost-key']);
		const other = await gw.store.createUser('Other lost', false);
		await gw.store.db.query('update users set github_id = $2, github_login = $3 where id = $1', [other.id, held!.github_id, 'lost-key']);

		const { ceremonyId, options } = await back.browser.postJson(`${origin}${path}/options`, {});
		const r = await back.browser.request(`${origin}${path}/verify`, { json: { ceremonyId, response: back.authenticator.create(options), passkeyName: 'new key' } });
		expect(r.status).toBe(409);
		expect(JSON.parse(r.text).error).toBe('This GitHub account already has an account here. Sign in again.');
		expect(back.browser.cookieHeader('whc.test') ?? '').not.toContain('__Host-whc_session');
		expect(await gw.store.findUsableInvite(token)).toBeTruthy();
		expect(await gw.store.listPasskeys(u.id)).toHaveLength(1);
	});

	it('turns a disabled account away, revoking the token GitHub just gave', async () => {
		const d = newFlow(origin, loopbackLookup, 'disabled-one');
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'd' });
		await acceptInvite(d, `${origin}/invite/${token}`, 'Disabled');
		// The signup's own plain sign-in is revoked in the background; wait for it so it can't
		// land during the count taken below.
		await vi.waitFor(() => expect(gh.revoked).toContain(latestToken('disabled-one')));
		await gw.store.setUserDisabled((await userOf('disabled-one'))!.id, true);
		const again = newFlow(origin, loopbackLookup, 'disabled-one');
		gh.signInAs(again.browser, again.login);
		const revoked = gh.revoked.length;
		const r = await again.browser.follow(`${origin}/auth/github`);
		expect(r.status).toBe(403);
		expect(r.text).toContain('disabled');
		expect(gh.revoked).toHaveLength(revoked + 1);
		expect(gh.tokens.has(gh.revoked.at(-1)!)).toBe(false);
		expect(again.browser.cookieHeader('whc.test') ?? '').not.toContain('__Host-whc_session');
	});
});

describe('GitHub on hosted machines', () => {
	let id: string;
	const machine = async (mid = id) => (await gw.store.getHosted(mid))!;
	const standIns = () => (gw.hosted as unknown as { standIns: StandIns }).standIns;

	async function until(mid: string, state: HostedMachine['state']) {
		await vi.waitFor(
			async () => {
				await gw.hosted.sweep();
				const m = await machine(mid);
				expect(m.state).toBe(state);
				if (state === 'running') expect(gw.hosted.isReachable(m)).toBe(true);
			},
			{ timeout: 10_000, interval: 50 }
		);
	}

	const signedInWith = async (token: string, mid = id) =>
		vi.waitFor(async () => expect((await machine(mid)).github_sent).toBe(tokenTag(token)), { timeout: 10_000, interval: 50 });

	it('signs a new machine in with its owner’s GitHub account once its connector is up, never through user data', async () => {
		const r = await f.browser.request(`${origin}/hosted`, { form: { name: 'gh-1', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(f) } });
		expect(r.status).toBe(303);
		// The first launch goes by GitHub, once, for the scopes a machine's token needs.
		const via = new URL(r.location!);
		expect(via.pathname).toBe('/auth/github');
		expect(via.searchParams.get('for')).toBe('machines');
		id = /^\/hosted\/([0-9a-f-]{36})$/.exec(via.searchParams.get('next')!)![1]!;
		const landed = await f.browser.follow(r.location!);
		expect(new URL(landed.url).pathname).toBe(`/hosted/${id}`);
		expect(gh.scopes.at(-1)).toBe('repo read:org workflow user:email');
		const token = latestToken('chris-gh')!;
		const sealed = (await sealedToken('chris-gh'))!;
		expect(sealed).toMatch(/^v1\./);
		expect(sealed).not.toContain(token);
		await until(id, 'running');
		await signedInWith(token);
		expect(standIns().githubLogin(id)).toBe('chris-gh');
		expect(gw.hub.link((await machine()).device_id!)!.features).toEqual(['github', 'pins-add']);
		const page = (await f.browser.request(`${origin}/hosted/${id}`)).text;
		expect(page).toContain('data-github="signed-in"');
		const audit = await gw.store.listAudit((await userOf('chris-gh'))!.id, 50);
		expect(audit.find((a) => a.kind === 'hosted.github_signed_in')?.detail).toBe(JSON.stringify({ machine: 'gh-1', login: 'chris-gh' }));
	});

	it('keeps the machine on its token through a plain sign-in, which asks for no more and is revoked once read', async () => {
		const held = latestToken('chris-gh')!;
		await signIn(f);
		const plain = latestToken('chris-gh')!;
		expect(gh.scopes.at(-1)).toBe('user:email');
		await vi.waitFor(() => expect(gh.revoked).toContain(plain));
		expect(gh.tokens.has(held)).toBe(true);
		expect((await machine()).github_sent).toBe(tokenTag(held));
		// Launching again needs no new consent: the token kept from before still does.
		expect(await gw.hosted.hasGithub((await userOf('chris-gh'))!.id)).toBe(true);
	});

	it('hands a running machine the new token when its owner signs in for machines again, revoking the one it replaces', async () => {
		const before = latestToken('chris-gh')!;
		await machineSignIn(f);
		const after = latestToken('chris-gh')!;
		expect(after).not.toBe(before);
		await signedInWith(after);
		await vi.waitFor(() => expect(gh.revoked).toContain(before));
		const audit = JSON.stringify(await gw.store.listAudit(null, 500));
		expect(audit).not.toContain(before);
		expect(audit).not.toContain(after);
	});

	it('hands over a token that changed while an older one was being delivered', async () => {
		const m = await machine();
		const link = gw.hub.link(m.device_id!)!;
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const request = link.request.bind(link);
		const spy = vi.spyOn(link, 'request').mockImplementationOnce(async (...args) => {
			await held;
			return request(...args);
		});
		await gw.store.updateHosted(id, { github_sent: null });
		const first = gw.hosted.deviceOnline(m.device_id!);
		await vi.waitFor(() => expect(spy).toHaveBeenCalled());
		await machineSignIn(f);
		const newer = latestToken('chris-gh')!;
		release();
		await first;
		await signedInWith(newer);
		spy.mockRestore();
	});

	it('hands over the current token when the one being delivered was replaced and failed', async () => {
		const m = await machine();
		const link = gw.hub.link(m.device_id!)!;
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const spy = vi.spyOn(link, 'request').mockImplementationOnce(async () => {
			await held;
			// As gh does with a token revoked while it was checking it.
			return { ok: false, reason: 'HTTP 401: Bad credentials' };
		});
		await gw.store.updateHosted(id, { github_sent: null });
		const first = gw.hosted.deviceOnline(m.device_id!);
		await vi.waitFor(() => expect(spy).toHaveBeenCalled());
		await machineSignIn(f);
		const newer = latestToken('chris-gh')!;
		release();
		await first;
		await signedInWith(newer);
		expect((await gw.hosted.githubOn(await machine())).state).toBe('signed-in');
		spy.mockRestore();
	});

	it('hands over a token the owner signed in with while a failure was being recorded', async () => {
		const m = await machine();
		const userId = (await userOf('chris-gh'))!.id;
		const link = gw.hub.link(m.device_id!)!;
		const request = vi.spyOn(link, 'request').mockResolvedValueOnce({ ok: false, reason: 'gh is busy' });
		const audit = gw.store.audit.bind(gw.store);
		let newer = '';
		const recording = vi.spyOn(gw.store, 'audit').mockImplementation(async (kind, opts) => {
			if (kind === 'hosted.github_failed' && !newer) {
				await machineSignIn(f);
				newer = latestToken('chris-gh')!;
				void gw.hosted.githubChanged(userId);
				await new Promise((r) => setTimeout(r, 50));
			}
			return audit(kind, opts);
		});
		await gw.store.updateHosted(id, { github_sent: null });
		await gw.hosted.deviceOnline(m.device_id!);
		await signedInWith(newer);
		expect((await gw.hosted.githubOn(await machine())).state).toBe('signed-in');
		recording.mockRestore();
		request.mockRestore();
	});

	it('retries a failed machine once at a time, however many sweeps pass while it hangs', async () => {
		const m = await machine();
		const hosted = gw.hosted as unknown as {
			githubFailed: Map<string, { at: number; reason: string }>;
			delivering: Map<string, { done: Promise<void> }>;
		};
		const link = gw.hub.link(m.device_id!)!;
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const request = vi.spyOn(link, 'request').mockImplementation(async () => {
			await held;
			return undefined;
		});
		await gw.store.updateHosted(id, { github_sent: null });
		hosted.githubFailed.set(id, { at: gw.store.now() - 3 * 60_000, reason: 'no answer' });
		await gw.hosted.sweep();
		await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
		await gw.hosted.sweep();
		await gw.hosted.sweep();
		release();
		await hosted.delivering.get(id)?.done;
		expect(request).toHaveBeenCalledTimes(1);
		expect(hosted.githubFailed.get(id)?.reason).toBe('no answer');

		request.mockRestore();
		hosted.githubFailed.delete(id);
		await gw.hosted.deliverGithub(await machine());
		await signedInWith(latestToken('chris-gh')!);
	});

	it('hands a woken machine the token that changed while it was stopped', async () => {
		await f.browser.request(`${origin}/hosted/${id}/stop`, { form: {} });
		await until(id, 'stopped');
		const held = (await machine()).github_sent;
		await machineSignIn(f);
		const fresh = latestToken('chris-gh')!;
		expect(tokenTag(fresh)).not.toBe(held);
		expect((await machine()).github_sent).toBe(held);
		await f.browser.request(`${origin}/hosted/${id}/start`, { form: {} });
		await until(id, 'running');
		await signedInWith(fresh);
	});

	it('never hands credentials to a machine of your own, which keeps its own GitHub sign-in', async () => {
		const wh = await fakeWheelhouse();
		const own = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, pollSleepMs: 50 });
		try {
			expect(gw.hub.link(own.deviceId)!.features).toEqual([]);
			await gw.hosted.deviceOnline(own.deviceId);
			expect((await gw.store.listAudit(null, 50)).filter((a) => a.device_id === own.deviceId && a.kind.startsWith('hosted.github'))).toEqual([]);
		} finally {
			own.connector.stop();
			await wh.close();
		}
	});

	it('signs the machine out as it is deleted, and revokes the token once no other machine could need it', async () => {
		const second = await f.browser.request(`${origin}/hosted`, { form: { name: 'gh-2', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(f) } });
		const id2 = /\/hosted\/([0-9a-f-]{36})$/.exec(second.location!)![1]!;
		await until(id2, 'running');
		const token = latestToken('chris-gh')!;
		await signedInWith(token, id2);

		const del = async (mid: string, name: string) =>
			expect((await f.browser.request(`${origin}/hosted/${mid}/delete`, { form: { confirm: name, stepup: await stepupField(f) } })).status).toBe(303);
		await del(id2, 'gh-2');
		expect(standIns().githubLogin(id2)).toBeUndefined();
		// gh-1 still needs the token.
		expect(gw.hub.link((await machine()).device_id!)).toBeTruthy();
		expect(gh.revoked).not.toContain(token);
		await del(id, 'gh-1');
		expect(gh.revoked).toContain(token);
		expect(await sealedToken('chris-gh')).toBeUndefined();

		// Launching a machine now goes by GitHub for a new token on the way to its page.
		const third = await f.browser.request(`${origin}/hosted`, { form: { name: 'gh-3', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(f) } });
		const via = new URL(third.location!);
		expect(via.pathname).toBe('/auth/github');
		expect(via.searchParams.get('for')).toBe('machines');
		const id3 = /^\/hosted\/([0-9a-f-]{36})$/.exec(via.searchParams.get('next')!)![1]!;
		const landed = await f.browser.follow(third.location!);
		expect(new URL(landed.url).pathname).toBe(`/hosted/${id3}`);
		await until(id3, 'running');
		await signedInWith(latestToken('chris-gh')!, id3);
		// With a token held, launching goes straight to the machine's page.
		const fourth = await f.browser.request(`${origin}/hosted`, { form: { name: 'gh-4', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(f) } });
		expect(fourth.location).toMatch(/\/hosted\/[0-9a-f-]{36}$/);
		// A machine whose owner has no token says how to give it one.
		await gw.store.forgetGithubToken((await userOf('chris-gh'))!.id, (await sealedToken('chris-gh'))!);
		const page = (await f.browser.request(`${origin}/hosted/${id3}`)).text;
		expect(page).toContain('data-github="none"');
		expect(page).toContain(`/auth/github?next=${encodeURIComponent(`/hosted/${id3}`)}&amp;for=machines`);
	});
});

describe('GitHub when machines go outside the gateway', () => {
	it('revokes the token once the last machine is found terminated at the provider', async () => {
		await machineSignIn(f);
		const token = latestToken('chris-gh')!;
		const userId = (await userOf('chris-gh'))!.id;
		const live = await gw.store.listHosted(userId);
		expect(live.length).toBeGreaterThan(0);
		// Terminated straight at the provider (say, in the AWS console), never through Delete here.
		for (const m of live) await gw.hosted.provisioner!.destroy(m.instance_id!);
		await vi.waitFor(
			async () => {
				await gw.hosted.sweep();
				expect(await gw.store.listHosted(userId)).toEqual([]);
			},
			{ timeout: 10_000, interval: 50 }
		);
		expect(gh.revoked).toContain(token);
		expect(await sealedToken('chris-gh')).toBeUndefined();
	});
});

describe('the connector on a hosted machine', () => {
	it('signs gh and git in with the token on standard input, and sets a commit author only where none is set', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-gh-'));
		const log = path.join(dir, 'calls.log');
		const fake = (name: string, script: string) => {
			const file = path.join(dir, name);
			fs.writeFileSync(file, `#!/bin/sh\nprintf '%s %s | stdin=%s\\n' "${name}" "$*" "$(cat)" >> '${log}'\n${script}\n`, { mode: 0o755 });
			return file;
		};
		const ghBin = fake('gh', 'exit 0');
		// user.name is already set; user.email is not.
		const gitBin = fake('git', 'case "$*" in *"--get user.name"*) echo "Someone"; exit 0;; *--get*) exit 1;; esac; exit 0');
		await ghCredentials(undefined, { gh: ghBin, git: gitBin }).store({ token: 'gho_abcdefghijklmnopqrstuvwxyz0123', login: 'octo', id: 42, name: 'Octo Cat' });
		const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
		expect(calls).toEqual([
			'gh auth login --hostname github.com --git-protocol https --insecure-storage --with-token | stdin=gho_abcdefghijklmnopqrstuvwxyz0123',
			'gh auth setup-git --hostname github.com | stdin=',
			'git config --global --get user.name | stdin=',
			'git config --global --get user.email | stdin=',
			'git config --global user.email 42+octo@users.noreply.github.com | stdin='
		]);
		fs.rmSync(dir, { recursive: true, force: true });
	});

	it('reports why gh refused, with anything token-shaped taken out', async () => {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-gh-'));
		const ghBin = path.join(dir, 'gh');
		fs.writeFileSync(ghBin, '#!/bin/sh\necho "error validating token gho_secretsecretsecret: missing required scope read:org" >&2\nexit 1\n', { mode: 0o755 });
		await expect(ghCredentials(undefined, { gh: ghBin, git: 'git' }).store({ token: 'gho_secretsecretsecretsecret', login: 'octo', id: 1, name: 'o' })).rejects.toThrow(
			'gh auth login: error validating token [token]: missing required scope read:org'
		);
		fs.rmSync(dir, { recursive: true, force: true });
	});
});
