// Single sign-on for the headless Gateway (`auth.provider: "oidc"`, docs/gateway-contracts.md):
// an OpenID Connect provider signs people in, a sign-up domain decides who gets an account, and
// each account pairs its own machines with a passkey.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import { buildRuntimeConfig } from '../src/gateway/cli.js';
import { AccountPairingPolicy, OidcAuthProvider } from '../src/gateway/oidc-auth.js';
import { createGatewayRuntime } from '../src/gateway/runtime.js';
import { Authenticator, Browser, fakeOidc, freePort, loopbackLookup, type FakeOidc } from './helpers.js';

let idp: FakeOidc;
const runtimes: Awaited<ReturnType<typeof createGatewayRuntime>>[] = [];

beforeAll(async () => {
	idp = await fakeOidc();
});

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

afterAll(async () => {
	await idp?.close();
});

async function gateway() {
	const port = await freePort();
	const origin = `http://cloud.localhost:${port}`;
	const runtime = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: origin }), {
		oidcAuth: { issuer: idp.issuer, clientId: idp.clientId, clientSecret: idp.clientSecret, name: 'Example SSO', signupDomains: ['example.net'] },
		enabledModules: ['remote-access']
	});
	runtimes.push(runtime);
	await runtime.listen(port, '127.0.0.1');
	return { origin, runtime };
}

describe('headless Gateway single sign-on', () => {
	it('signs in through the provider, makes an account at a sign-up domain, and pairs a machine into it', async () => {
		const { origin, runtime } = await gateway();
		expect(runtime.authProvider).toBeInstanceOf(OidcAuthProvider);
		const browser = new Browser(loopbackLookup);
		expect((await browser.request(`${origin}/pair`)).location).toBe(`${origin}/auth/oidc`);

		idp.signInAs(browser, 'grace', { name: 'Grace Hopper' });
		const start = await browser.request(`${origin}/auth/oidc`);
		expect(start.status).toBe(303);
		expect(new URL(start.location!).origin).toBe(idp.issuer);
		expect(String(start.headers['set-cookie'])).toMatch(/whc_oidc_signin=.*Path=\/auth\/oidc; HttpOnly; SameSite=Lax/);
		const back = (await browser.request(start.location!)).location!;
		const done = await browser.request(back);
		expect(done.status).toBe(303);
		expect(done.location).toBe(`${origin}/pair`);
		expect(String(done.headers['set-cookie'])).toMatch(/whc_oidc_session=.*HttpOnly; SameSite=Lax/);
		// The provider's redirect is good once.
		expect((await new Browser(loopbackLookup).request(back)).status).toBe(400);

		const user = (await runtime.store.getUserByOidc(idp.issuer, 'sub-grace'))!;
		expect(user).toMatchObject({ name: 'Grace Hopper', is_admin: false, emails: 'grace@example.net' });
		const home = await browser.request(`${origin}/pair`);
		expect(home.status).toBe(200);
		expect(home.text).toContain('Set up a passkey');
		expect(home.text).toContain('action="/auth/oidc/logout"');

		const authenticator = new Authenticator(origin);
		const registration = JSON.parse((await browser.request(`${origin}/auth/local/passkey/options`, { json: {} })).text);
		const enrolled = await browser.request(`${origin}/auth/local/passkey/verify`, { json: { ceremonyId: registration.ceremonyId, response: authenticator.create(registration.options), name: 'key' } });
		expect(enrolled.status).toBe(201);

		const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:9876', privateKey: newKeyPair().privateKey, lookup: loopbackLookup, name: 'Grace laptop' });
		const pairing = await connector.startPairing();
		const approvalUrl = (await browser.request(`${origin}/pair`, { form: { code: pairing.userCode } })).location!;
		const ceremony = JSON.parse((await browser.request(`${approvalUrl}/options`, { json: { purpose: 'approve' } })).text);
		const approved = await browser.request(`${approvalUrl}/approve`, {
			form: { name: 'Grace laptop', fingerprint: pairing.fingerprint, pin: JSON.stringify({ ceremonyId: ceremony.ceremonyId, response: authenticator.get(ceremony.options) }) }
		});
		expect(approved.status).toBe(200);
		const deviceId = await connector.waitForApproval(pairing, async () => undefined);
		expect((await runtime.store.getDevice(deviceId))?.user_id).toBe(user.id);

		// Signing out doesn't go straight back to the provider, which would sign the browser in again.
		const out = await browser.request(`${origin}/auth/oidc/logout`, { form: {} });
		expect(out.status).toBe(200);
		expect(out.text).toContain('You are signed out');
		expect((await browser.request(`${origin}/pair`)).location).toBe(`${origin}/auth/oidc`);
	}, 30_000);

	it('turns away someone without a verified email at a sign-up domain', async () => {
		const { origin, runtime } = await gateway();
		const browser = new Browser(loopbackLookup);
		idp.signInAs(browser, 'outsider', { email: 'outsider@evil.test' });
		const refused = await browser.follow(`${origin}/auth/oidc`);
		expect(refused.status).toBe(403);
		expect(refused.text).toContain('This Example SSO account may not use this Gateway');
		expect(await runtime.store.getUserByOidc(idp.issuer, 'sub-outsider')).toBeUndefined();
	}, 30_000);

	it('lets a signed-in account decide pairings and nothing else', async () => {
		const policy = new AccountPairingPolicy();
		expect(await policy.authorize({ subject: 'u' }, 'pairing.approve', { type: 'pairing' })).toEqual({ allowed: true });
		expect((await policy.authorize({ subject: 'u' }, 'gateway.admin', { type: 'gateway' })).allowed).toBe(false);
	});
});

describe('Gateway CLI single sign-on configuration', () => {
	const config = (auth: Record<string, unknown>) => ({ version: 1 as const, publicUrl: 'https://gateway.example.net', auth: { provider: 'oidc', issuer: 'https://login.example.net', clientId: 'gw', ...auth } }) as never;

	it('reads the issuer, client and who gets an account, with the client secret from the environment', () => {
		const runtime = buildRuntimeConfig(config({ clientSecretEnv: 'SSO_SECRET', name: 'Example SSO', signupDomains: ['Example.NET'] }), '/tmp', undefined, { SSO_SECRET: 'shh' });
		expect(runtime.oidcAuth).toEqual({ issuer: 'https://login.example.net', clientId: 'gw', clientSecret: 'shh', name: 'Example SSO', signupDomains: ['example.net'] });
		expect(runtime.localAuth).toBeUndefined();
		expect(runtime.host).toBe('0.0.0.0');
		expect(buildRuntimeConfig(config({ allowAnyAccount: true }), '/tmp', undefined, {}).oidcAuth).toEqual({ issuer: 'https://login.example.net', clientId: 'gw', allowAnyAccount: true });
	});

	it('refuses single sign-on that does not say who gets an account, or lacks its secret', () => {
		expect(() => buildRuntimeConfig(config({}), '/tmp', undefined, {})).toThrow('single sign-on needs auth.signupDomains, or auth.allowAnyAccount: true');
		expect(() => buildRuntimeConfig(config({ allowAnyAccount: true, clientSecretEnv: 'SSO_SECRET' }), '/tmp', undefined, {})).toThrow('environment variable SSO_SECRET is required for single sign-on');
		expect(() => buildRuntimeConfig(config({ allowAnyAccount: true, issuer: 'http://login.example.net' }), '/tmp', undefined, {})).toThrow('auth.issuer must be an https URL');
		expect(() => buildRuntimeConfig(config({ signupDomains: ['not a domain'] }), '/tmp', undefined, {})).toThrow('auth.signupDomains: not a domain is not a domain name');
		expect(() => buildRuntimeConfig(config({ provider: 'saml' }), '/tmp', undefined, {})).toThrow('auth.provider must be "local", "oidc" or "google"');
	});

	it('signs in with Google at its own issuer, its client secret from WHC_GOOGLE_CLIENT_SECRET', () => {
		const google = (auth: Record<string, unknown>) => ({ version: 1 as const, publicUrl: 'https://gateway.example.net', auth: { provider: 'google', clientId: 'gw.apps.googleusercontent.com', ...auth } }) as never;
		expect(buildRuntimeConfig(google({ signupDomains: ['example.net'] }), '/tmp', undefined, { WHC_GOOGLE_CLIENT_SECRET: 'shh' }).oidcAuth).toEqual({
			issuer: 'https://accounts.google.com',
			clientId: 'gw.apps.googleusercontent.com',
			clientSecret: 'shh',
			name: 'Google',
			issuerAliases: ['accounts.google.com'],
			signupDomains: ['example.net']
		});
		expect(() => buildRuntimeConfig(google({ signupDomains: ['example.net'] }), '/tmp', undefined, {})).toThrow('environment variable WHC_GOOGLE_CLIENT_SECRET is required for Google sign-in');
		expect(() => buildRuntimeConfig(google({ allowAnyAccount: true, issuer: 'https://login.example.net' }), '/tmp', undefined, { WHC_GOOGLE_CLIENT_SECRET: 'shh' })).toThrow('leave it out');
		expect(() => buildRuntimeConfig(google({}), '/tmp', undefined, { WHC_GOOGLE_CLIENT_SECRET: 'shh' })).toThrow('single sign-on needs auth.signupDomains');
	});
});
