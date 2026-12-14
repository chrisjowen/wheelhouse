// Teams (docs/teams.md), end to end through the gateway with the stand-in Docket: making a team fleet
// makes its home team's Docket, each team reads its own Docket with its own read-only key and nobody
// else's, and the old team addresses take a member to their fleet's comms and answer anyone else 404.
// What crews may do is still saved here, from a fleet's Permissions page.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { paymentsRecord } from '../src/teams/demo.js';
import { SEED_ONTOLOGY } from '../src/teams/ontology.js';
import type { Team } from '../src/teams/teams.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Owner of Alpha; Bea joins it; Cal owns Beta and is on no other team. */
let ann: Flow, bea: Flow, cal: Flow, dee: Flow;
let alpha: Team, beta: Team;

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
const team = async (slug: string) => (await gw.teams.store.bySlug(slug))!;
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;

/** Makes a team fleet from /fleets/new, and answers its home team, at the same address. */
async function makeTeam(f: Flow, name: string, slug: string) {
	const page = await get(f, '/fleets/new');
	const r = await post(f, '/fleets', { kind: 'team', name, slug, once: once(page.text) });
	expect(r.status).toBe(303);
	expect(r.location).toBe(`${origin}/fleets/${slug}`);
	return team(slug);
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const people: Flow[] = [];
	for (const name of ['Ann', 'Bea', 'Cal', 'Dee']) {
		const f = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(f, `${origin}/invite/${token}`, name);
		people.push(f);
	}
	[ann, bea, cal, dee] = people as [Flow, Flow, Flow, Flow];
	alpha = await makeTeam(ann, 'Alpha squad', 'alpha');
	beta = await makeTeam(cal, 'Beta squad', 'beta');
	await gw.teams.store.addMember(alpha.id, await userId(bea), 'member', await userId(ann));
	gw.localDocket!.seed(alpha.docket_db!, paymentsRecord());
	gw.localDocket!.seed(beta.docket_db!, [
		{ path: '.docket/resources/service/beta-secret-service.md', raw: '---\nid: service.beta-secret-service\ntype: service\ntitle: beta-secret-service\n---\n\nOnly Beta may read this.\n' }
	]);
	gw.teams.forget(alpha.id);
	gw.teams.forget(beta.id);
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('making a team', () => {
	it('makes its maker the owner and its Docket database, with the seed ontology and a read-only key', async () => {
		expect(alpha.docket_state).toBe('ready');
		expect(alpha.docket_db).toMatch(/^alpha-squad-[0-9a-f]{6}$/);
		expect(await gw.teams.store.roleOf(alpha.id, await userId(ann))).toBe('owner');
		const db = gw.localDocket!.databaseFor(`fleetyard:team:${alpha.id}`)!;
		expect(db.slug).toBe(alpha.docket_db);
		expect(db.ontology).toBe(SEED_ONTOLOGY);
		// The key is kept sealed: the database row never holds it in the clear.
		expect(alpha.docket_key).toMatch(/^v1\./);
		expect(alpha.docket_key).not.toContain('dkt_');
		expect(alpha.docket_key_expires_at).toBeGreaterThan(Date.now() + 80 * 86_400_000);
	});

	it('makes the Docket of a team made before Docket was connected, when provisioning runs again', async () => {
		const gamma = await makeTeam(ann, 'Gamma squad', 'gamma');
		await gw.teams.store.setDocket(gamma.id, { docket_state: 'off', docket_db: null, docket_key: null, docket_key_id: null, docket_key_expires_at: null });
		await gw.teams.provision(await team('gamma'));
		expect((await team('gamma')).docket_state).toBe('ready');
		expect((await team('gamma')).docket_db).toMatch(/^gamma-squad-[0-9a-f]{6}$/);
	});

	it('never shows a Docket key or the master key on a page', async () => {
		const master = gw.localDocket!.masterKey;
		for (const path of ['/fleets/alpha', '/fleets/alpha/start', '/fleets/alpha/permissions', '/fleets/alpha/people']) {
			const r = await get(ann, path);
			expect(r.status, path).toBe(200);
			expect(r.text).not.toContain(master);
			expect(r.text).not.toMatch(/dkt_[A-Za-z0-9_-]{20,}/);
		}
	});
});

describe('the old team addresses', () => {
	it('take a member to their fleet’s comms, and /teams to the start', async () => {
		for (const path of ['/teams/alpha', '/teams/alpha/portal', '/teams/alpha/portal/services', '/teams/alpha/portal/chat?q=ledger', '/teams/alpha/reviews', '/teams/alpha/members', '/teams/alpha/settings']) {
			const r = await get(bea, path);
			expect(r.status, path).toBe(303);
			expect(r.location, path).toBe(`${origin}/fleets/alpha`);
		}
		for (const path of ['/teams', '/teams/', '/teams/new']) expect((await get(ann, path)).location, path).toBe(`${origin}/`);
		// An invite link from before is the same invite, where fleets take them.
		const token = 'a'.repeat(32);
		expect((await get(ann, `/teams/join/${token}`)).location).toBe(`${origin}/join/${token}`);
	});

	it('are gone for every action but saving crew switches', async () => {
		for (const path of ['/teams/alpha/invites', '/teams/alpha/leave', '/teams/alpha/docket/retry', '/teams/alpha/portal/chat']) expect((await post(ann, path, { once: 'x' })).status, path).toBe(404);
		expect(await gw.teams.store.roleOf(alpha.id, await userId(ann))).toBe('owner');
	});
});

describe('no reads across teams', () => {
	it('answers a non-member 404 on every page and action of a team, as if it were not there', async () => {
		const ghost = await get(ann, '/teams/no-such-team/portal');
		expect(ghost.status).toBe(404);
		for (const path of ['/teams/beta', '/teams/beta/portal', '/teams/beta/portal/services/service.beta-secret-service', '/teams/beta/portal/chat?q=secret', '/teams/beta/members', '/teams/beta/settings']) {
			const r = await get(ann, path);
			expect(r.status, path).toBe(404);
			expect(r.text).toBe(ghost.text);
			expect(r.text).not.toContain('Beta squad');
			expect(r.text).not.toContain('beta-secret-service');
		}
		const actions: [string, Record<string, string>][] = [
			['/teams/beta/invites', { address: '', role: 'member', once: 'x' }],
			[`/teams/beta/members/${await userId(cal)}/remove`, {}],
			['/teams/beta/leave', {}],
			['/teams/beta/settings/crews', { file: '1', next: '/fleets/beta/permissions' }]
		];
		for (const [path, form] of actions) expect((await post(ann, path, form)).status, path).toBe(404);
		expect(await gw.teams.store.roleOf(beta.id, await userId(cal))).toBe('owner');
		expect((await gw.entitlements.team(beta))['knowledge.write'].on).toBe(true);
	});

	it('cuts a removed member off at once', async () => {
		await gw.teams.store.addMember(alpha.id, await userId(dee), 'member', await userId(ann));
		expect((await get(dee, '/teams/alpha/portal')).location).toBe(`${origin}/fleets/alpha`);
		expect(await gw.teams.store.removeMember(alpha.id, await userId(dee))).toBe('removed');
		expect((await get(dee, '/teams/alpha/portal')).status).toBe(404);
		expect((await get(dee, '/fleets/alpha')).status).toBe(404);
	});

	it('never leaves a team without an owner', async () => {
		expect(await gw.teams.store.setRole(alpha.id, await userId(ann), 'member')).toBe('last-owner');
		expect(await gw.teams.store.removeMember(alpha.id, await userId(ann))).toBe('last-owner');
		expect(await gw.teams.store.roleOf(alpha.id, await userId(ann))).toBe('owner');
	});

	it('reads each team’s Docket with that team’s own key, on its own database only', async () => {
		const calls = gw.localDocket!.calls;
		calls.length = 0;
		gw.teams.forget(alpha.id);
		gw.teams.forget(beta.id);
		expect((await gw.teams.record(await team('alpha'))).get('service.payments-api')).toBeTruthy();
		const betaRecord = await gw.teams.record(await team('beta'));
		expect(betaRecord.get('service.beta-secret-service')).toBeTruthy();
		expect(betaRecord.get('service.payments-api')).toBeUndefined();
		const a = (await team('alpha')).docket_key_id;
		const b = (await team('beta')).docket_key_id;
		const reads = calls.filter((c) => c.keyId !== undefined || c.status === 401);
		expect(reads.length).toBeGreaterThanOrEqual(2);
		for (const c of reads) {
			expect(c.status).toBe(200);
			expect(c.keyId).toBe(c.db === alpha.docket_db ? a : b);
			expect([alpha.docket_db, beta.docket_db]).toContain(c.db);
		}
		expect(reads.some((c) => c.db === beta.docket_db && c.keyId === a)).toBe(false);
	});

	it('issues keys that can only read, and Docket refuses one team’s key on another team’s database', async () => {
		const docket = gw.teams.docket!;
		const key = await docket.issueKey(alpha.docket_db!, 'test', 'docket:read');
		await expect(docket.documents(beta.docket_db!, key.key)).rejects.toMatchObject({ status: 401 });
		expect((await docket.documents(alpha.docket_db!, key.key)).length).toBeGreaterThan(10);
		await docket.revokeKey(alpha.docket_db!, key.id);
		await expect(docket.documents(alpha.docket_db!, key.key)).rejects.toMatchObject({ status: 401 });
		const issue = gw.localDocket!.calls.filter((c) => c.method === 'POST' && c.path.endsWith('/keys'));
		expect(issue.length).toBeGreaterThan(0);
	});

	it('gets a new key when Docket refuses the old one, and revokes the old one', async () => {
		const before = await team('alpha');
		gw.localDocket!.revokeAll(before.docket_db!);
		gw.teams.forget(before.id);
		const record = await gw.teams.record(await team('alpha'));
		expect(record.get('service.payments-api')).toBeTruthy();
		const after = await team('alpha');
		expect(after.docket_key_id).not.toBe(before.docket_key_id);
		expect(after.docket_key).not.toBe(before.docket_key);
	});
});

describe('invites', () => {
	it('refuses an expired invite, at the old link and the new', async () => {
		const { token } = await gw.teams.store.createInvite(alpha.id, { role: 'member', kind: 'link', createdBy: await userId(ann), ttl: 1 });
		await new Promise((r) => setTimeout(r, 10));
		expect((await get(dee, `/teams/join/${token}`)).location).toBe(`${origin}/join/${token}`);
		expect((await get(dee, `/join/${token}`)).status).toBe(410);
		expect((await post(dee, `/join/${token}`)).status).toBe(410);
		expect(await gw.teams.store.roleOf(alpha.id, await userId(dee))).toBeUndefined();
	});
});

describe('the demo', () => {
	it('runs on 127.0.0.1, signs in as a demo person, opens on their fleet, and lets the preview origins frame its pages', async () => {
		const port = await freePort();
		const demoOrigin = `http://127.0.0.1:${port}`;
		const demo = await createGateway(
			loadConfig({ WHC_PUBLIC_URL: demoOrigin, PORT: String(port), WHC_DOCKET: 'local', WHC_DEMO: '1', WHC_DEV_FRAME_ANCESTORS: 'http://127.0.0.1:4310 http://localhost:4310' })
		);
		try {
			await demo.listen(port, '127.0.0.1');
			const f = newFlow(demoOrigin);
			const page = await f.browser.request(`${demoOrigin}/demo`);
			expect(page.status).toBe(200);
			expect(page.text).toContain('Sign in as a <em>demo</em> person');
			const signin = await f.browser.request(`${demoOrigin}/demo/signin`, { form: { login: 'priya-nair' } });
			expect(signin.status).toBe(303);
			expect(signin.location).toBe(`${demoOrigin}/`);
			// Fleetyard opens on the demo company's fleet comms.
			const payments = (await demo.teams.store.bySlug('payments'))!;
			const fleet = (await demo.store.getOrg(payments.org_id))!;
			const home = await f.browser.request(`${demoOrigin}/`);
			expect(home.status).toBe(303);
			expect(home.location).toBe(`${demoOrigin}/fleets/${fleet.slug}`);
			// An old team address goes there too.
			expect((await f.browser.request(`${demoOrigin}/teams/payments/portal`)).location).toBe(`${demoOrigin}/fleets/${fleet.slug}`);
			const comms = await f.browser.request(`${demoOrigin}/fleets/${fleet.slug}`);
			expect(comms.status).toBe(200);
			// The demo's company is named properly, not left as the domain CompanyStore makes one up from.
			expect(fleet.name).toBe('Larkspur Market');
			expect(comms.text).toContain('Larkspur Market');
			expect(String(comms.headers['content-security-policy'])).toContain('frame-ancestors http://127.0.0.1:4310 http://localhost:4310');
			expect(comms.headers['x-frame-options']).toBeUndefined();
			// Only the demo's own people.
			expect((await f.browser.request(`${demoOrigin}/demo/signin`, { form: { login: 'someone-else' } })).status).toBe(404);
		} finally {
			await demo.close();
		}
	});

	it('keeps signed-in pages unframeable outside the demo', async () => {
		const r = await get(ann, '/fleets/alpha');
		expect(r.status).toBe(200);
		expect(String(r.headers['content-security-policy'])).toContain("frame-ancestors 'none'");
		expect(r.headers['x-frame-options']).toBe('DENY');
	});
});

describe('what crews may do', () => {
	it('lets an owner or admin switch each on its own, from the fleet’s Permissions page, for this team only, and nobody else', async () => {
		const next = '/fleets/alpha/permissions';
		expect((await post(bea, '/teams/alpha/settings/crews', { read: '1', next })).status).toBe(403);
		expect((await gw.entitlements.team(alpha))['knowledge.write'].on).toBe(true);

		const r = await post(ann, '/teams/alpha/settings/crews', { read: '1', propose: '1', next });
		expect(r.status).toBe(303);
		expect(r.location).toBe(`${origin}${next}?saved=crews#knowledge`);
		const now = await gw.entitlements.team(alpha);
		expect([now.knowledge.on, now['knowledge.write'].on, now['knowledge.propose'].on, now['knowledge.publish'].on]).toEqual([true, false, true, false]);
		expect(now['knowledge.write']).toMatchObject({ reason: 'off_by_team', by: await userId(ann) });
		// Another team keeps its own.
		expect((await gw.entitlements.team(beta))['knowledge.write'].on).toBe(true);
		expect((await gw.store.listAudit(null, 500)).find((a) => a.kind === 'team.crews.changed')?.detail).toContain('"knowledge.write":false');

		// Anywhere but a fleet's Permissions page, it goes back to the team's own fleet's.
		const back = await post(ann, '/teams/alpha/settings/crews', { read: '1', file: '1', propose: '1', publish: '1', next: 'https://elsewhere.test/' });
		expect(back.location).toBe(`${origin}/fleets/alpha/permissions?saved=crews#knowledge`);
		expect((await gw.entitlements.team(alpha))['knowledge.write'].on).toBe(true);
	});
});
