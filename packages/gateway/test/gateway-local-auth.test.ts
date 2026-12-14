import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import { createGatewayRuntime } from '../src/gateway/runtime.js';
import { LocalAuthProvider, LocalOwnerAuthorizationPolicy } from '../src/gateway/local-auth.js';
import { Authenticator, Browser, loopbackLookup } from './helpers.js';

const runtimes: Awaited<ReturnType<typeof createGatewayRuntime>>[] = [];

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

function jsonRequest(body: unknown): Request {
	return new Request('http://gateway.local/auth', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
}

async function availablePort(): Promise<number> {
	const server = net.createServer();
	await new Promise<void>((resolve, reject) => server.listen(0, '127.0.0.1', () => resolve()).once('error', reject));
	const port = (server.address() as net.AddressInfo).port;
	await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
	return port;
}

function hidden(html: string, name: string): string {
	const match = new RegExp(`<input type="hidden" name="${name}" value="([^"]*)">`).exec(html);
	if (!match) throw new Error(`missing hidden field ${name}`);
	return match[1]!;
}

async function signIn(browser: Browser, origin: string, username: string, password: string) {
	const login = await browser.request(`${origin}/auth/local`);
	expect(login.status).toBe(200);
	const result = await browser.request(`${origin}/auth/local/complete`, {
		form: { challenge: hidden(login.text, 'challenge'), csrf: hidden(login.text, 'csrf'), username, password },
		origin
	});
	expect(result.status).toBe(303);
	expect(result.headers['set-cookie']).toBeDefined();
}

describe('Gateway local authentication provider', () => {
	it('authenticates the configured owner, issues a revocable session, and leaves authorization separate', async () => {
		const provider = new LocalAuthProvider({ username: 'owner', password: 'local-password-long-enough' });
		const challenge = await provider.begin(new Request('http://gateway.local/auth', { headers: { 'x-gateway-client-ip': '127.0.0.1' } }));
		const principal = await provider.complete(jsonRequest({
			username: 'owner',
			password: 'local-password-long-enough',
			csrf: challenge.data?.csrf
		}), challenge);
		const cookie = provider.cookie(principal, false).split(';', 1)[0]!;
		const authenticated = await provider.authenticate(new Request('http://gateway.local/', { headers: { cookie } }));
		expect(authenticated?.subject).toBe(provider.ownerId);
		const policy = new LocalOwnerAuthorizationPolicy(provider.ownerId);
		expect(await policy.authorize(authenticated!, 'pairing.approve', { type: 'pairing' })).toEqual({ allowed: true });
		expect((await policy.authorize(authenticated!, 'gateway.admin', { type: 'gateway' })).allowed).toBe(false);
		await provider.revoke(authenticated!);
		expect(await provider.authenticate(new Request('http://gateway.local/', { headers: { cookie } }))).toBeUndefined();
	});

	it('rejects a bad local password', async () => {
		const provider = new LocalAuthProvider({ username: 'owner', password: 'local-password-long-enough' });
		const challenge = await provider.begin(new Request('http://gateway.local/auth', { headers: { 'x-gateway-client-ip': '127.0.0.1' } }));
		await expect(provider.complete(jsonRequest({ username: 'owner', password: 'wrong-password', csrf: challenge.data?.csrf }), challenge)).rejects.toThrow('invalid local sign-in');
	});
});

describe('headless Gateway local pairing', () => {
	it('signs in without GitHub, enrolls a passkey, and pairs a v2 Wheelhouse with passkey confirmation', async () => {
		const port = await availablePort();
		const origin = `http://cloud.localhost:${port}`;
		const gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: origin }), {
			localAuth: { username: 'owner', password: 'local-password-long-enough' },
			enabledModules: ['remote-access']
		});
		runtimes.push(gateway);
		await gateway.listen(port, '127.0.0.1');

		const browser = new Browser(loopbackLookup);
		const authenticator = new Authenticator(origin);
		await signIn(browser, origin, 'owner', 'local-password-long-enough');
		const home = await browser.request(`${origin}/pair`);
		expect(home.status).toBe(200);
		expect(home.text).toContain('Set up a passkey');
		const browserScript = /<script>([\s\S]*?)<\/script>/.exec(home.text)?.[1];
		expect(browserScript).toBeDefined();
		expect(() => new Function(browserScript!)).not.toThrow();

		const registration = await browser.request(`${origin}/auth/local/passkey/options`, { json: {}, origin });
		expect(registration.status).toBe(200);
		const registrationBody = JSON.parse(registration.text);
		const enrolled = await browser.request(`${origin}/auth/local/passkey/verify`, {
			json: { ceremonyId: registrationBody.ceremonyId, response: authenticator.create(registrationBody.options), name: 'test authenticator' },
			origin
		});
		expect(enrolled.status).toBe(201);

		const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:9876', privateKey: newKeyPair().privateKey, lookup: loopbackLookup, name: 'Local Wheelhouse' });
		const start = await connector.startPairing();
		const lookup = await browser.request(`${origin}/pair`, { form: { code: start.userCode }, origin });
		expect(lookup.status).toBe(303);
		const approvalUrl = lookup.location!;
		const approval = await browser.request(approvalUrl);
		expect(approval.status).toBe(200);
		expect(approval.text).toContain('Approve this machine?');
		expect(approval.text).toContain('data-local-sign');

		const options = await browser.request(`${approvalUrl}/options`, { json: { purpose: 'approve' }, origin });
		expect(options.status).toBe(200);
		const ceremony = JSON.parse(options.text);
		const signed = authenticator.get(ceremony.options);
		const fingerprint = start.fingerprint;
		const result = await browser.request(`${approvalUrl}/approve`, {
			form: {
				name: 'Local Wheelhouse',
				fingerprint,
				pin: JSON.stringify({ ceremonyId: ceremony.ceremonyId, response: signed })
			},
			origin
		});
		expect(result.status).toBe(200);
		expect(result.text).toContain('is paired');

		const deviceId = await connector.waitForApproval(start, async () => undefined);
		expect(deviceId).toMatch(/^[0-9a-f-]{36}$/);
		const device = await gateway.store.getDevice(deviceId);
		expect(device?.name).toBe('Local Wheelhouse');
		const owner = await gateway.store.getUser(device!.user_id);
		expect(owner).toMatchObject({ name: 'owner', is_admin: true, github_id: null });
		expect(gateway.authProvider).toBeInstanceOf(LocalAuthProvider);
	}, 30_000);
});
