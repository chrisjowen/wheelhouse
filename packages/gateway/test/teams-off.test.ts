// Teams on a Fleetyard that is not connected to Docket (docs/teams.md, "Docket Cloud"): the gateway
// says so at startup, a team fleet's home team is made with its Docket off, its fleet's getting
// started says plainly that no Docket is connected, and provisioning again can only leave it off.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, startupErrors, startupWarnings } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let ann: Flow;

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	ann = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
	await acceptInvite(ann, `${origin}/invite/${token}`, 'Ann');
	const page = await get(ann, '/fleets/new');
	expect((await post(ann, '/fleets', { kind: 'team', name: 'Alpha squad', slug: 'alpha', once: once(page.text) })).status).toBe(303);
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('startup', () => {
	const env = { WHC_PUBLIC_URL: 'https://fleetyard.test', WHC_GITHUB_CLIENT_ID: 'id', WHC_GITHUB_CLIENT_SECRET: 'secret', WHC_SOURCE_URL: 'https://source.test/gateway' };

	it('logs that Docket is not connected, naming the three settings', () => {
		const warnings = startupWarnings(loadConfig(env));
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain('Docket is not connected');
		for (const name of ['WHC_DOCKET_URL', 'WHC_DOCKET_ORG', 'WHC_DOCKET_MASTER_KEY']) expect(warnings[0]).toContain(name);
	});

	it('says nothing about Docket once it is connected', () => {
		const docket = { WHC_DOCKET_URL: 'https://docket.test', WHC_DOCKET_ORG: 'fleetyard', WHC_DOCKET_MASTER_KEY: 'dmk_test' };
		expect(startupWarnings(loadConfig({ ...env, ...docket }))).toEqual([]);
		expect(startupErrors(loadConfig({ ...env, ...docket }))).toEqual([]);
	});

	it('logs an error, and no "unset" warning, when the Docket settings are wrong, never echoing the master key', () => {
		const config = loadConfig({ ...env, WHC_DOCKET_URL: 'http://docket.docket.svc', WHC_DOCKET_ORG: 'fleetyard', WHC_DOCKET_MASTER_KEY: 'dmk_secret' });
		const errors = startupErrors(config);
		expect(errors).toHaveLength(1);
		expect(errors[0]).toContain('Docket is off');
		expect(errors[0]).toContain('WHC_DOCKET_URL must be https');
		expect(errors[0]).not.toContain('dmk_secret');
		expect(startupWarnings(config)).toEqual([]);
	});
});

describe('a team with Docket not connected', () => {
	it('is made with its Docket off', async () => {
		const alpha = (await gw.teams.store.bySlug('alpha'))!;
		expect(alpha.docket_state).toBe('off');
		expect(alpha.docket_db).toBeNull();
	});

	it('says plainly on its fleet’s getting started that no Docket is connected', async () => {
		const r = await get(ann, '/fleets/alpha/start');
		expect(r.status).toBe(200);
		expect(r.text).toContain('No Docket connected yet.');
	});

	it('stays off when provisioning runs again, and reads nothing', async () => {
		const alpha = (await gw.teams.store.bySlug('alpha'))!;
		await gw.teams.provision(alpha);
		expect((await gw.teams.store.bySlug('alpha'))!.docket_state).toBe('off');
		await expect(gw.teams.record(alpha)).rejects.toThrow('Docket isn’t connected to this gateway');
	});
});
