// A sign-up invite bound to a GitHub login (src/cli.ts "--github-login", for a secure first-admin
// link that can't be redeemed by whoever gets hold of the URL): only the account it names can use it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { newFlow, type Flow } from './flow.js';
import { Authenticator, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

describe('a sign-up invite bound to a GitHub login', () => {
	it('refuses whoever else signs in with it, and accepts the named account regardless of case', async () => {
		const { invite, token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, githubLogin: 'Alice-GH' });
		expect(invite.github_login).toBe('alice-gh');
		const path = `/invite/${token}`;

		const bob: Flow = newFlow(origin, loopbackLookup, 'bob-other');
		(await github()).signInAs(bob.browser, bob.login);
		const refused = await bob.browser.follow(`${origin}/auth/github?next=${encodeURIComponent(path)}`);
		expect(refused.status).toBe(410);
		expect(refused.text).toContain('This invite is for another GitHub account');
		expect(await gw.store.listUsers()).toEqual([]);

		const alice: Flow = newFlow(origin, loopbackLookup, 'ALICE-gh');
		(await github()).signInAs(alice.browser, alice.login);
		const accepted = await alice.browser.follow(`${origin}/auth/github?next=${encodeURIComponent(path)}`);
		expect(accepted.status).toBe(200);
		expect(accepted.text).toContain('data-invite');

		const { ceremonyId, options } = await alice.browser.postJson(`${origin}${path}/options`, { name: 'Alice' });
		const authenticator = new Authenticator(origin);
		const response = authenticator.create(options);
		const done = await alice.browser.postJson(`${origin}${path}/verify`, { name: 'Alice', ceremonyId, response, passkeyName: 'test key' });
		expect(done.ok).toBe(true);
		expect((await gw.store.listUsers()).map((u) => u.github_login)).toEqual(['ALICE-gh']);
	});
});
