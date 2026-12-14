// The beta plan's quotas (docs/design.md, "Entitlements"), enforced live at the edge where the
// hard-coded MAX_* constants and the admin-only AWS check used to be: a person still hits exactly
// the same ceiling the resolver now works out, boundary and all. Pairing and the hosted-machine
// gate are already driven end to end elsewhere (test/hosted.test.ts, test/hosted-provision.test.ts);
// this covers the machine ceiling, one of the sibling call sites that build plan step F3 rewired.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import { PLANS } from '../src/entitlements/plans.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, approvalField, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let f: Flow;
let userId: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Robin');
	userId = (await gw.store.listUsers())[0]!.id;
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

const MAX_DEVICES = PLANS.beta.features.remotes.limits.devices;

/** Starts a real connector's pairing dance and returns the approval URL, without approving it. */
async function startPairing() {
	const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:9', privateKey: newKeyPair().privateKey, name: 'Boundary machine', allowedPorts: () => [], lookup: loopbackLookup });
	const start = await connector.startPairing();
	const lookup = await f.browser.request(`${origin}/pair`, { form: { code: start.userCode.toLowerCase() } });
	expect(lookup.status).toBe(303);
	const url = lookup.location!;
	const page = await f.browser.request(url);
	return { url, fingerprint: start.fingerprint, connector, page: page.text };
}

describe('the beta plan’s quotas, still enforced at the same ceilings', () => {
	it('refuses pairing approval when the org switches remotes off', async () => {
		const org = await gw.store.personalOrg(userId);
		const { url, fingerprint, connector, page } = await startPairing();
		const policy = (enabled: boolean) => ({ enabled, limits: {}, why: 'fixture', by: userId });
		try {
			await gw.entitlements.setOrgFeature(org.id, 'remotes', policy(false));
			const approve = await f.browser.request(`${url}/approve`, { form: { name: 'Blocked', fingerprint, ...(await approvalField(f, url, page)) } });
			expect(approve.status).toBe(403);
			expect(await gw.store.countDevices(userId)).toBe(0);
		} finally {
			connector.stop();
			await gw.entitlements.setOrgFeature(org.id, 'remotes', policy(true));
		}
	});

	it('turns away an 11th paired machine, with the same message the old MAX_DEVICES check gave', async () => {
		for (let i = 0; i < MAX_DEVICES; i++) {
			await gw.store.db.query('insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, $3, $4, $5)', [
				crypto.randomUUID(),
				userId,
				`quota-key-${i}`,
				`quota-${i}`,
				Date.now()
			]);
		}
		expect(await gw.store.countDevices(userId)).toBe(MAX_DEVICES);
		const { url, fingerprint, connector, page } = await startPairing();
		try {
			const approve = await f.browser.request(`${url}/approve`, { form: { name: 'Boundary machine', fingerprint, ...(await approvalField(f, url, page)) } });
			expect(approve.status).toBe(429);
			expect(approve.text).toContain(`You can pair up to ${MAX_DEVICES} machines. Remove one first.`);
			expect(await gw.store.countDevices(userId)).toBe(MAX_DEVICES);
		} finally {
			connector.stop();
			// Clear the room: the next scenario pairs a real device of its own.
			await gw.store.db.query("delete from devices where user_id = $1 and fingerprint like 'quota-%'", [userId]);
		}
	});
});
