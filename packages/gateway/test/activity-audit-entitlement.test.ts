// The audit log's entitlement gate and retention window (docs/design.md, "Entitlements"): an
// operator who turns `audit` off loses the "Everyone" view even as an admin, and a plan's
// retention_days trims what "Everyone" shows without touching how far back a person's own rows go.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let admin: Flow;
let orgId: string;
let adminId: string;
let otherId: string;
const MARKER = 'test.other_account_event';

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	admin = newFlow(origin, loopbackLookup);
	const { token: adminToken } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'admin' });
	await acceptInvite(admin, `${origin}/invite/${adminToken}`, 'Admin');
	const other = newFlow(origin, loopbackLookup);
	const { token: otherToken } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'other' });
	await acceptInvite(other, `${origin}/invite/${otherToken}`, 'Other');
	adminId = (await gw.store.listUsers()).find((u) => u.name === 'Admin')!.id;
	otherId = (await gw.store.listUsers()).find((u) => u.name === 'Other')!.id;
	orgId = (await gw.store.personalOrg(adminId)).id;
	// A marker event on someone else's account: never the admin's own, visible only through "Everyone".
	await gw.store.audit(MARKER, { userId: otherId, detail: {} });
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

describe('the org audit entitlement', () => {
	it('drops the admin to their own rows, with no Everyone link, when audit is turned off', async () => {
		const withAudit = await admin.browser.request(`${origin}/activity?all=1`);
		expect(withAudit.text).toContain(MARKER);
		expect(withAudit.text).toContain('>Only mine<');

		await gw.entitlements.setOrgFeature(orgId, 'audit', { enabled: false, limits: {}, why: 'fixture', by: adminId });
		try {
			const page = await admin.browser.request(`${origin}/activity?all=1`);
			expect(page.status).toBe(200);
			expect(page.text).not.toContain('Only mine');
			expect(page.text).not.toContain('>Everyone<');
			expect(page.text).not.toContain(MARKER);
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'audit', { enabled: true, limits: {}, why: 'fixture', by: adminId });
		}
		const restored = await admin.browser.request(`${origin}/activity?all=1`);
		expect(restored.text).toContain(MARKER);
	});

	it('hides rows older than the plan’s retention_days from Everyone, but keeps recent ones', async () => {
		const twoDaysAgo = gw.store.now() - 2 * 24 * 60 * 60 * 1000;
		await gw.store.db.query('update audit set at = $1 where kind = $2', [twoDaysAgo, MARKER]);
		await gw.store.audit('account.signin', { userId: adminId, detail: {} });
		await gw.entitlements.setOrgFeature(orgId, 'audit', { enabled: true, limits: { retention_days: 1 }, why: 'fixture', by: adminId });
		try {
			const page = await admin.browser.request(`${origin}/activity?all=1`);
			expect(page.status).toBe(200);
			expect(page.text).toContain('account.signin');
			expect(page.text).not.toContain(MARKER);
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'audit', { enabled: true, limits: {}, why: 'fixture', by: adminId });
		}
		const unlimited = await admin.browser.request(`${origin}/activity?all=1`);
		expect(unlimited.text).toContain(MARKER);
	});
});
