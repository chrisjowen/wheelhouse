// Fleetyard v1's Fleet knowledge switch (docs/design.md, "Fleetyard v1"): a fleet gets a knowledge store
// (a Docket) only while Admin's Fleet knowledge is on for its maker; switching it on makes one for each
// fleet it now covers that has none.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let ann: Flow;
let bob: Flow;

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
const userOf = async (login: string) => (await gw.store.db.query<{ id: string }>('select id from users where github_login = $1', [login]))[0]!.id;
const docket = async (slug: string) => (await gw.store.db.query<{ docket_state: string }>('select docket_state from teams where slug = $1', [slug]))[0]?.docket_state;

async function connect(login: string) {
	await gw.store.db.query(
		`insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, 'TEST-TEST-TEST-TEST', 'Test Mac', $4)`,
		[crypto.randomUUID(), await userOf(login), crypto.randomBytes(16).toString('hex'), Date.now()]
	);
}

async function make(f: Flow, name: string) {
	const r = await post(f, '/fleets', { name, once: once((await get(f, '/fleets?new=1')).text) });
	expect(r.status).toBe(303);
	return r.headers.location as string;
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_CONSOLE: 'v1', WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	ann = newFlow(origin, loopbackLookup, 'ann-kn');
	bob = newFlow(origin, loopbackLookup, 'bob-kn');
	await acceptInvite(ann, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'ann' })).token}`, 'Ann');
	await acceptInvite(bob, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'bob' })).token}`, 'Bob');
	await connect('ann-kn');
	await connect('bob-kn');
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('Fleet knowledge', () => {
	it('makes no knowledge store for a new fleet while it is off', async () => {
		expect(await make(ann, 'Plain Sailing')).toBe('/fleets/plain-sailing');
		expect(await docket('plain-sailing')).toBe('off');
		expect(await make(bob, 'Bob Boats')).toBe('/fleets/bob-boats');
		expect(await docket('bob-boats')).toBe('off');
	});

	it('makes one for the fleets of the account it is switched on for, and for their new fleets', async () => {
		const on = await post(ann, '/admin/features/knowledge/accounts', { account: '@ann-kn' });
		expect(on.status).toBe(303);
		expect((await get(ann, on.headers.location as string)).text).toContain('Made a knowledge store for 1 fleet.');
		expect(await docket('plain-sailing')).toBe('ready');
		// Bob's fleet isn't covered yet.
		expect(await docket('bob-boats')).toBe('off');
		await make(ann, 'Known Waters');
		expect(await docket('known-waters')).toBe('ready');
		await make(bob, 'Bob Barges');
		expect(await docket('bob-barges')).toBe('off');
	});

	it('makes one for every fleet without one once it is on for everyone, and keeps them when it goes off', async () => {
		expect((await post(ann, '/admin/features/knowledge/everyone', { on: '1' })).status).toBe(303);
		expect(await docket('bob-boats')).toBe('ready');
		expect(await docket('bob-barges')).toBe('ready');
		expect((await post(ann, '/admin/features/knowledge/everyone', { on: '0' })).status).toBe(303);
		expect(await docket('bob-boats')).toBe('ready');
		expect((await post(bob, '/admin/features/knowledge/everyone', { on: '1' })).status).toBe(403);
	});
});
