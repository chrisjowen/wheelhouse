// Passkeys optional (WHC_PASSKEYS=optional, docs/deploy.md "Passkeys"): signing in within the last 15
// minutes, with an email and a password or a mailed link, confirms what a passkey would, and an
// account can be made without one. Required, the default, is unchanged.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startupWarnings } from '../src/config.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import type { Mail, Mailer } from '../src/mail.js';
import { createGateway } from '../src/server.js';
import { STEPUP_FRESH } from '../src/store.js';
import { fingerprintChoices } from './flow.js';
import { Authenticator, Browser, fakeWheelhouse, freePort, loopbackLookup } from './helpers.js';

const smtp = { WHC_SMTP_HOST: 'smtp.example.net', WHC_MAIL_FROM: 'Gateway <gateway@example.net>' };

describe('WHC_PASSKEYS', () => {
	const env = { WHC_PUBLIC_URL: 'http://whc.test:8787' };

	it('is required unless set to optional, and says what optional weakens at startup', () => {
		expect(loadConfig(env).passkeys).toBe('required');
		expect(loadConfig({ ...env, WHC_PASSKEYS: 'required' }).passkeys).toBe('required');
		expect(loadConfig({ ...env, WHC_PASSKEYS: ' Optional ' }).passkeys).toBe('optional');
		expect(() => loadConfig({ ...env, WHC_PASSKEYS: 'off' })).toThrow("WHC_PASSKEYS must be 'required', 'optional' or unset");
		expect(startupWarnings(loadConfig(env)).some((w) => w.startsWith('passkeys are optional'))).toBe(false);
		const warning = startupWarnings(loadConfig({ ...env, WHC_PASSKEYS: 'optional' })).find((w) => w.startsWith('passkeys are optional'));
		expect(warning).toContain('a stolen sign-in session can do all of that too');
	});
});

class Outbox implements Mailer {
	sent: Mail[] = [];
	async send(mail: Mail) {
		this.sent.push(mail);
	}
	link(to: string) {
		const mail = this.sent.filter((m) => m.to === to).at(-1);
		return mail && /https?:\/\/\S+\/auth\/(?:password\/confirm|email-link\/signin)\?token=\S+/.exec(mail.text)?.[0];
	}
}

async function gateway(extra: Record<string, string>) {
	const port = await freePort();
	const origin = `http://whc.test:${port}`;
	const outbox = new Outbox();
	const gw = await createGateway(loadConfig({ ...smtp, WHC_SIGNIN: 'password magic-link', ...extra, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		localLookup: loopbackLookup,
		mailer: outbox
	});
	await gw.listen(port, '127.0.0.1');
	const person = () => new Browser(loopbackLookup);
	/** Registers an email and password and confirms the mailed link; returns where that landed. */
	const register = async (b: Browser, email: string, password: string, next: string) => {
		expect((await b.request(`${origin}/auth/password/new`, { form: { email, password, next } })).status).toBe(200);
		const link = outbox.link(email)!;
		const done = await b.request(`${origin}/auth/password/confirm`, { form: { token: new URL(link).searchParams.get('token')!, password } });
		expect(done.status).toBe(303);
		return b.follow(done.location!);
	};
	const signIn = async (b: Browser, email: string, password: string, next: string) => {
		const r = await b.request(`${origin}/auth/password`, { form: { email, password, next } });
		expect(r.status).toBe(303);
		return b.follow(r.location!);
	};
	/** Asks for a sign-in link and presses its button; returns where that landed. */
	const emailLink = async (b: Browser, email: string, next: string) => {
		await b.request(`${origin}/auth/email-link`, { form: { email, next } });
		const done = await b.request(`${origin}/auth/email-link/signin`, { form: { token: new URL(outbox.link(email)!).searchParams.get('token')! } });
		expect(done.status).toBe(303);
		return b.follow(done.location!);
	};
	/** Starts pairing a computer and types its code; returns the connector, the approval page and its URL. */
	const startPairing = async (b: Browser, app: string) => {
		const connector = new Connector({ gateway: origin, app, privateKey: newKeyPair().privateKey, name: 'Laptop', allowedPorts: () => [], lookup: loopbackLookup, protocol: 2 });
		const start = await connector.startPairing();
		const lookup = await b.request(`${origin}/pair`, { form: { code: start.userCode } });
		expect(lookup.status).toBe(303);
		const page = await b.request(lookup.location!);
		expect(page.status).toBe(200);
		return { connector, start, url: lookup.location!, page };
	};
	return { gw, origin, outbox, person, register, signIn, emailLink, startPairing };
}

describe('passkeys optional', () => {
	let t: Awaited<ReturnType<typeof gateway>>;
	let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
	let ada: Browser;
	const connectors: Connector[] = [];
	const sleep = () => new Promise<void>((r) => setTimeout(r, 2600));
	/** Makes this browser's sign-in older than a step-up lasts. */
	const stale = (userId: string) => t.gw.store.db.query('update sessions set created_at = created_at - $2, stepup_at = 0 where user_id = $1', [userId, STEPUP_FRESH + 1000]);
	const adaId = async () => (await t.gw.store.getPasswordIdentity('ada@example.net'))!.user_id!;

	beforeAll(async () => {
		t = await gateway({ WHC_PASSKEYS: 'optional' });
		wh = await fakeWheelhouse();
		ada = t.person();
	}, 30_000);

	afterAll(async () => {
		for (const c of connectors) c.stop();
		await t?.gw.close();
		await wh?.close();
	});

	it('makes the first admin from an invite without a passkey, and says on Account and Admin what that weakens', async () => {
		const { token } = await t.gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'first' });
		const invite = await t.register(ada, 'ada@example.net', 'analytical engine', `/invite/${token}`);
		expect(new URL(invite.url).pathname).toBe(`/invite/${token}`);
		expect(invite.text).toContain(`formaction="/invite/${token}/without-passkey"`);
		const made = await ada.request(`${t.origin}/invite/${token}/without-passkey`, { form: { name: 'Ada', passkeyName: '' } });
		expect(made.status).toBe(303);
		const user = (await t.gw.store.getUser(await adaId()))!;
		expect(user).toMatchObject({ name: 'Ada', is_admin: true });
		expect(await t.gw.store.listPasskeys(user.id)).toEqual([]);
		const audit = await t.gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'account.created' and user_id = $1", [user.id]);
		expect(JSON.parse(audit[0]!.detail)).toMatchObject({ by: 'invite', passkey: false });
		for (const page of ['/account', '/admin']) {
			const r = await ada.request(`${t.origin}${page}`);
			expect(r.text, page).toContain('data-passkeys-optional');
			expect(r.text, page).toContain('a stolen sign-in session can approve computers and remote access too');
		}
		// The invite is spent.
		expect((await t.person().request(`${t.origin}/invite/${token}/without-passkey`, { form: { name: 'Eve' } })).status).not.toBe(303);
	});

	it('pairs a computer with a recent password sign-in, leaving it unpinned, and opens it', async () => {
		const { connector, start, url, page } = await t.startPairing(ada, wh.url);
		connectors.push(connector);
		expect(page.text).toContain('data-unpinned');
		expect(page.text).not.toContain('data-sign-pairing');
		expect(page.text).not.toContain('Approve with passkey');
		expect(fingerprintChoices(page.text)).toContain(start.fingerprint);
		const approved = await ada.request(`${url}/approve`, { form: { name: 'Laptop', fingerprint: start.fingerprint, stepup: '' } });
		expect(approved.status, approved.text).toBe(200);
		expect(approved.text).toContain('is paired');
		const deviceId = await connector.waitForApproval(start, sleep);
		expect(connector.pins).toEqual([]);
		const ready = new Promise<void>((r) => (connector.onReady = r));
		void connector.run();
		await ready;
		const open = await ada.request(`${t.origin}/machines/${deviceId}/open`, { form: { stepup: '', view: '' } });
		expect(open.status, open.text).toBe(303);
		expect(new URL(open.location!).pathname).toBe('/__whc/enter');
		const entered = await ada.request(open.location!);
		expect(entered.status).toBe(302);
		expect(String(entered.headers['set-cookie'])).toContain('__Host-whc_relay=');
	}, 30_000);

	it('asks a sign-in older than 15 minutes to sign in again, then lets the new one approve', async () => {
		await stale(await adaId());
		const { connector, start, url } = await t.startPairing(ada, wh.url);
		connectors.push(connector);
		const refused = await ada.request(`${url}/approve`, { form: { name: 'Laptop 2', fingerprint: start.fingerprint, stepup: '' }, headers: { referer: url } });
		expect(refused.status).toBe(401);
		expect(refused.text).toContain('data-signin-again');
		expect(refused.text).toContain(`name="next" value="${new URL(url).pathname}"`);
		expect(refused.text).not.toContain('Confirm with passkey');
		expect((await t.gw.store.getPairing(new URL(url).pathname.split('/')[2]!))!.status).toBe('pending');
		// So is opening a machine, and making a pairing key.
		const [device] = await t.gw.store.listDevices(await adaId());
		expect((await ada.request(`${t.origin}/machines/${device!.id}/open`, { form: { stepup: '', view: '' } })).status).toBe(401);
		expect((await ada.request(`${t.origin}/pair/key/options`, { json: {} })).status).toBe(401);
		// Sign in again: signed out here, then back to the approval.
		const out = await ada.request(`${t.origin}/signout`, { form: { next: new URL(url).pathname } });
		expect(out.location).toBe(`${t.origin}/?next=${encodeURIComponent(new URL(url).pathname)}`);
		const back = await t.signIn(ada, 'ada@example.net', 'analytical engine', new URL(url).pathname);
		expect(back.url).toBe(url);
		const approved = await ada.request(`${url}/approve`, { form: { name: 'Laptop 2', fingerprint: start.fingerprint, stepup: '' } });
		expect(approved.status).toBe(200);
		expect(approved.text).toContain('is paired');
	}, 30_000);

	it('makes a pairing key with a recent sign-in, for a computer to pin nothing', async () => {
		const made = await ada.postJson(`${t.origin}/pair/key/options`, {});
		expect(made).toMatchObject({ key: expect.any(String), id: expect.any(String) });
		expect(made).not.toHaveProperty('options');
		const [key] = await t.gw.store.db.query<{ pins: string | null }>('select pins from pairing_keys where id = $1', [made.id]);
		expect(key!.pins).toBeNull();
	});

	it('signs up with a mailed link and no passkey, then approves a computer', async () => {
		const { token } = await t.gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'grace' });
		const grace = t.person();
		const invite = await t.emailLink(grace, 'grace@example.net', `/invite/${token}`);
		expect(new URL(invite.url).pathname).toBe(`/invite/${token}`);
		expect((await grace.request(`${t.origin}/invite/${token}/without-passkey`, { form: { name: 'Grace' } })).status).toBe(303);
		const { connector, start, url } = await t.startPairing(grace, wh.url);
		connectors.push(connector);
		const approved = await grace.request(`${url}/approve`, { form: { name: 'Grace laptop', fingerprint: start.fingerprint, stepup: '' } });
		expect(approved.status).toBe(200);
		expect(approved.text).toContain('is paired');
	}, 30_000);

	it('still pins the passkeys of someone who has one', async () => {
		const { token } = await t.gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'kit' });
		const kit = t.person();
		const authenticator = new Authenticator(t.origin);
		await t.emailLink(kit, 'kit@example.net', `/invite/${token}`);
		const { ceremonyId, options } = await kit.postJson(`${t.origin}/invite/${token}/options`, { name: 'Kit' });
		await kit.postJson(`${t.origin}/invite/${token}/verify`, { name: 'Kit', ceremonyId, response: authenticator.create(options), passkeyName: 'key' });
		const { connector, page } = await t.startPairing(kit, wh.url);
		connectors.push(connector);
		expect(page.text).toContain('data-sign-pairing');
		expect(page.text).not.toContain('data-unpinned');
	});
});

describe('passkeys required, the default', () => {
	let t: Awaited<ReturnType<typeof gateway>>;
	let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
	const connectors: Connector[] = [];

	beforeAll(async () => {
		t = await gateway({});
		wh = await fakeWheelhouse();
	}, 30_000);

	afterAll(async () => {
		for (const c of connectors) c.stop();
		await t?.gw.close();
		await wh?.close();
	});

	it('offers no account without a passkey, and a fresh password sign-in still needs one', async () => {
		const { token } = await t.gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'first' });
		const ada = t.person();
		const invite = await t.register(ada, 'ada@example.net', 'analytical engine', `/invite/${token}`);
		expect(invite.text).not.toContain('data-no-passkey');
		expect((await ada.request(`${t.origin}/invite/${token}/without-passkey`, { form: { name: 'Ada' } })).status).not.toBe(303);
		const authenticator = new Authenticator(t.origin);
		const { ceremonyId, options } = await ada.postJson(`${t.origin}/invite/${token}/options`, { name: 'Ada' });
		await ada.postJson(`${t.origin}/invite/${token}/verify`, { name: 'Ada', ceremonyId, response: authenticator.create(options), passkeyName: 'key' });
		const fresh = t.person();
		await t.signIn(fresh, 'ada@example.net', 'analytical engine', '/account');
		expect((await fresh.request(`${t.origin}/account`)).text).not.toContain('data-passkeys-optional');
		const { connector, start, url, page } = await t.startPairing(fresh, wh.url);
		connectors.push(connector);
		expect(page.text).toContain('data-sign-pairing');
		expect(page.text).toContain('Approve with passkey');
		const refused = await fresh.request(`${url}/approve`, { form: { name: 'Laptop', fingerprint: start.fingerprint, pin: '' } });
		expect(refused.status).toBe(401);
		expect(refused.text).toContain('Approving this machine needs your passkey');
		const key = await fresh.request(`${t.origin}/pair/key/options`, { json: {} });
		expect(JSON.parse(key.text)).toHaveProperty('options');
		const denied = await fresh.request(`${url}/deny`, { form: { stepup: '' } });
		expect(denied.status).toBe(401);
		expect(denied.text).toContain('Confirm with passkey');
		expect(denied.text).not.toContain('data-signin-again');
	});
});
