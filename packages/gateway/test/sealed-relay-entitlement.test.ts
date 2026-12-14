// Self-hosted entitlement parity (docs/design.md, "Entitlements"): an operator who turns off
// `remotes.sealed` for a fleet should see the sealed-relay surface refuse those users everywhere
// it is reachable, not just in the plan resolver's output.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createE2ESessionKey } from '../src/e2e.js';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, openMachine, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let flow: Flow;
let machine: Awaited<ReturnType<typeof pairMachine>>;
let orgId: string;
let userId: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc-sealed.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'sealed' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'Sealed test');
	machine = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3 });
	userId = (await gw.store.listUsers())[0]!.id;
	orgId = (await gw.store.personalOrg(userId)).id;
}, 60_000);

afterAll(async () => {
	machine?.connector.stop();
	await gw?.close();
	await app?.close();
});

describe('remotes.sealed turned off for a fleet', () => {
	it('refuses the device key endpoint and the open route for a protocol-v3 device', async () => {
		const policy = (enabled: boolean) => ({ enabled, limits: {}, why: 'fixture', by: userId });
		await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(false));
		try {
			const key = await flow.browser.request(`${origin}/v1/e2e/devices/${machine.deviceId}/key`);
			expect(key.status).toBe(403);
			expect(key.text).toContain('Sealed remotes are disabled for this fleet.');

			const openOptions = await flow.browser.request(`${origin}/machines/${machine.deviceId}/open/options`, { json: {} });
			expect(openOptions.status).toBe(403);
			expect(openOptions.text).toContain('Remotes are disabled for this fleet.');
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(true));
		}

		// Restored: the same routes work again.
		const restoredKey = await flow.browser.request(`${origin}/v1/e2e/devices/${machine.deviceId}/key`);
		expect(restoredKey.status).toBe(200);
	});

	it('refuses the relay endpoint too, through the real allowSealedRelay wiring, even for an already-open relay session', async () => {
		// Open the relay session while sealed is still on: this is the cookie a browser would already hold.
		const relay = await openMachine(flow, machine.deviceId, createE2ESessionKey().publicKey);
		await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', { enabled: false, limits: {}, why: 'fixture', by: userId });
		try {
			const response = await flow.browser.request(`${relay}/__whc/e2e/http`, {
				method: 'POST',
				headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' },
				body: '{}'
			});
			expect(response.status).toBe(403);
			expect(response.text).toContain('Sealed remotes unavailable');
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', { enabled: true, limits: {}, why: 'fixture', by: userId });
		}
	});
});
