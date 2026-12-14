// Machines as grants (docs/design.md, "Machines as grants"), end to end through the gateway with the
// stand-in Docket: a machine is paired once, to its owner, and joins the fleets ticked on approval; a
// fleet's Firstmates shows every machine connected to it, merging a computer and its Firstmate link,
// with status and never remote access; removing one from a fleet keeps it paired and its owner a
// member, and cuts its knowledge tokens and the fleet's events off at once; Your machines switches each
// fleet on or off. Every machine from before grants keeping the fleets it served is in
// db-migration.test.ts, with the other migrations.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { portalOverview, portalTeams } from '../src/connector/portal.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { Device } from '../src/store.js';
import { acceptInvite, approvalField, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Ann owns Harbor & Vale and Docket Labs; Bea is a member of Harbor & Vale; Cal is in no fleet. */
let ann: Flow, bea: Flow, cal: Flow;
let harbor: { id: string; slug: string }, labs: { id: string; slug: string };

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
const slugs = async (deviceId: string) => (await gw.store.grants.fleetsOf(deviceId)).map((f) => f.slug);

/** A ship of this person's, made by the gateway (as a hosted machine's is): it joins every fleet they are in. */
async function ship(f: Flow, name: string) {
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(await userId(f), name, publicKeyB64u(key), 'linux-x64', '0.53.0');
	return { device, key, computer: { gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup } };
}

async function makeFleet(f: Flow, name: string, slug: string) {
	const page = await get(f, '/fleets/new');
	const r = await post(f, '/fleets', { kind: 'team', name, slug, emails: '', once: once(page.text) });
	expect(r.status).toBe(303);
	return (await gw.store.orgBySlug(slug))!;
}

/** A token for this ship on this team, as `knowledge.access` would hand it over. */
async function token(device: Device, slug: string) {
	const e = (await gw.knowledge.access.eligible(device)).find((x) => x.team.slug === slug);
	expect(e).toBeDefined();
	return gw.knowledge.access.issue(device, e!);
}

const mcpPing = async (bearer: string, slug: string) =>
	(
		await ann.browser.request(`${origin}/v1/knowledge/mcp/${slug}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${bearer}` },
			body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
		})
	).status;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const people: Flow[] = [];
	for (const name of ['Ann', 'Bea', 'Cal']) {
		const f = newFlow(origin, loopbackLookup);
		const { token: t } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(f, `${origin}/invite/${t}`, name);
		people.push(f);
	}
	[ann, bea, cal] = people as [Flow, Flow, Flow];
	harbor = await makeFleet(ann, 'Harbor & Vale', 'harbor-vale');
	labs = await makeFleet(ann, 'Docket Labs', 'docket-labs');
	const home = (await gw.teams.store.bySlug('harbor-vale'))!;
	await gw.teams.store.addMember(home.id, await userId(bea), 'member', await userId(ann));
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('pairing', () => {
	it('asks which fleets a machine joins, ticks the one it is connected for, and grants only those ticked', async () => {
		const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:1', privateKey: newKeyPair().privateKey, name: 'ann-mbp', allowedPorts: () => [], lookup: loopbackLookup, protocol: 2 });
		const start = await connector.startPairing();
		const pairPage = await get(ann, '/pair?fleet=harbor-vale');
		expect(pairPage.text).toContain('name="fleet" value="harbor-vale"');
		const lookup = await post(ann, '/pair', { code: start.userCode, fleet: 'harbor-vale' });
		expect(lookup.location).toMatch(/\/pair\/[0-9a-f-]{36}\?fleet=harbor-vale$/);
		const url = lookup.location!;
		const page = await ann.browser.request(url);
		expect(page.text).toContain('Connect it to');
		expect(page.text).toContain(`name="fleet_${harbor.id}" value="1" checked`);
		expect(page.text).toContain(`name="fleet_${labs.id}" value="1">`);
		expect(page.text).toContain('Remote access to this machine stays yours alone');
		const approveUrl = url.replace(/\?.*$/, '');
		const approved = await ann.browser.request(`${approveUrl}/approve`, {
			form: { name: 'ann-mbp', fingerprint: start.fingerprint, [`fleet_${harbor.id}`]: '1', ...(await approvalField(ann, approveUrl, page.text)) }
		});
		expect(approved.status).toBe(200);
		expect(approved.text).toContain('data-paired-fleets');
		const deviceId = await connector.waitForApproval(start, () => new Promise((r) => setTimeout(r, 2600)));
		expect(await slugs(deviceId)).toEqual(['harbor-vale']);
		const doc = await gw.fleet.document((await gw.store.getDevice(deviceId))!);
		expect(doc.fleets).toEqual([{ id: harbor.id, slug: 'harbor-vale', name: 'Harbor & Vale', role: 'owner' }]);
	}, 30_000);

	it('pairs a machine into no fleet when none is ticked, and it stays its owner’s alone', async () => {
		const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:1', privateKey: newKeyPair().privateKey, name: 'ann-spare', allowedPorts: () => [], lookup: loopbackLookup, protocol: 2 });
		const start = await connector.startPairing();
		const url = (await post(ann, '/pair', { code: start.userCode })).location!;
		const page = await ann.browser.request(url);
		// Two fleets and none named: none ticked.
		expect(page.text).not.toMatch(/name="fleet_[0-9a-f-]+" value="1" checked/);
		const approved = await ann.browser.request(`${url}/approve`, { form: { name: 'ann-spare', fingerprint: start.fingerprint, ...(await approvalField(ann, url, page.text)) } });
		expect(approved.text).toContain('It is in none of your fleets.');
		const deviceId = await connector.waitForApproval(start, () => new Promise((r) => setTimeout(r, 2600)));
		expect(await slugs(deviceId)).toEqual([]);
		// Its personal fleet still has it: only organisation fleets take grants.
		const personal = (await gw.store.personalOrg(await userId(ann)))!;
		expect(await gw.store.grants.reach(personal)).toContain(deviceId);
	}, 30_000);
});

describe('a fleet’s Firstmates', () => {
	it('lists every machine connected to the fleet, by person, a computer and its Firstmate link as one, with status only', async () => {
		const beaShip = await ship(bea, 'sam-thinkpad');
		await ship(ann, 'chris-studio');
		await ship(ann, 'chris-studio (Firstmate)');
		const asBea = await get(bea, '/fleets/harbor-vale/firstmates');
		expect(asBea.status).toBe(200);
		expect(asBea.text).toContain(`data-machine="${beaShip.device.id}"`);
		expect(asBea.text).toContain('sam-thinkpad');
		// Ann's computer and its link are one machine.
		expect(asBea.text.match(/chris-studio/g)?.length).toBeGreaterThan(0);
		expect(asBea.text).not.toContain('chris-studio (Firstmate)');
		expect(asBea.text).toContain('with its Firstmate link');
		expect(asBea.text).toContain('Offline');
		// Members see status, never a way in to someone else's machine; they may take out only their own.
		const annRows = asBea.text.split('data-person-machines=')[1]!;
		expect(annRows).not.toContain('Open on Machines');
		expect(annRows).not.toContain('Remove from fleet');
		expect(asBea.text).toContain(`/fleets/harbor-vale/firstmates/${beaShip.device.id}/remove`);
		// Owners take out anyone's.
		const asAnn = await get(ann, '/fleets/harbor-vale/firstmates');
		expect(asAnn.text).toContain(`/fleets/harbor-vale/firstmates/${beaShip.device.id}/remove`);
		// Nobody else sees the fleet at all.
		expect((await get(cal, '/fleets/harbor-vale/firstmates')).status).toBe(404);
		expect((await get(ann, '/fleets/harbor-vale/start')).text).toContain('/fleets/harbor-vale/firstmates');
	});

	it('lets a member remove only their own machine', async () => {
		const annStudio = (await gw.store.grants.ships(harbor.id)).find((s) => s.name === 'chris-studio')!;
		const r = await post(bea, `/fleets/harbor-vale/firstmates/${annStudio.device_id}/remove`);
		expect(r.status).toBe(403);
		expect(await slugs(annStudio.device_id)).toContain('harbor-vale');
	});
});

describe('removing a machine from a fleet', () => {
	it('keeps it paired and its owner a member, and cuts its knowledge, portal and fleet document off at once', async () => {
		const s = await ship(bea, 'bea-laptop');
		const t = await token(s.device, 'harbor-vale');
		expect(await mcpPing(t.token, 'harbor-vale')).toBe(200);
		expect((await portalTeams(s.computer)).teams.map((x) => x.slug)).toEqual(['harbor-vale']);
		expect((await gw.fleet.document(s.device)).fleets.map((f) => f.slug)).toEqual(['harbor-vale']);

		const r = await post(ann, `/fleets/harbor-vale/firstmates/${s.device.id}/remove`);
		expect(r.status).toBe(303);
		expect(r.location).toBe(`${origin}/fleets/harbor-vale/firstmates`);
		// Still paired, still a member.
		expect((await gw.store.getDevice(s.device.id))!.revoked_at).toBeNull();
		expect(await gw.store.orgRole(harbor.id, await userId(bea))).toBe('member');
		// Its token is refused at once, then revoked.
		expect([401, 403]).toContain(await mcpPing(t.token, 'harbor-vale'));
		const row = (await gw.store.db.query<{ revoked_why: string | null }>('select revoked_why from knowledge_tokens where id = $1', [t.id]))[0]!;
		expect(row.revoked_why).toMatch(/removed_from_fleet|withdrawn/);
		expect(await gw.knowledge.access.eligible(s.device)).toEqual([]);
		// The fleet's portal is not there for it, nor the fleet in its document; the fleet's events no longer reach it.
		expect((await portalTeams(s.computer)).teams).toEqual([]);
		await expect(portalOverview(s.computer, 'harbor-vale')).rejects.toMatchObject({ status: 404 });
		expect((await gw.fleet.document(s.device)).fleets).toEqual([]);
		expect(await gw.store.grants.reach((await gw.store.getOrg(harbor.id))!)).not.toContain(s.device.id);
		expect((await get(bea, '/fleets/harbor-vale/firstmates')).text).not.toContain(`data-machine="${s.device.id}"`);
		// It is one of Bea's, not in the fleet, to connect again.
		expect((await get(bea, '/fleets/harbor-vale/firstmates')).text).toContain(`data-yours="${s.device.id}"`);
		const audit = await gw.store.db.query<{ kind: string }>("select kind from audit where kind = 'fleet.machine.removed' and device_id = $1", [s.device.id]);
		expect(audit).toHaveLength(1);

		// Connecting it again gives it back.
		expect((await post(bea, `/fleets/harbor-vale/firstmates/${s.device.id}/connect`)).status).toBe(303);
		expect(await slugs(s.device.id)).toEqual(['harbor-vale']);
		expect((await gw.knowledge.access.eligible(s.device)).map((e) => e.team.slug)).toEqual(['harbor-vale']);
	});

	it('takes a removed person’s machines out with them', async () => {
		const dan = newFlow(origin, loopbackLookup);
		const { token: t } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(dan, `${origin}/invite/${t}`, 'Dan');
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		await gw.teams.store.addMember(home.id, await userId(dan), 'member', await userId(ann));
		const s = await ship(dan, 'dan-box');
		expect(await slugs(s.device.id)).toEqual(['harbor-vale']);
		expect((await post(ann, `/fleets/harbor-vale/people/${await userId(dan)}/remove`)).status).toBe(303);
		const g = await gw.store.db.query<{ removed_at: number | null }>('select removed_at from fleet_devices where org_id = $1 and device_id = $2', [harbor.id, s.device.id]);
		expect(g[0]!.removed_at).not.toBeNull();
		// Joining again doesn't bring the machine back by itself: its owner connects it.
		await gw.teams.store.addMember(home.id, await userId(dan), 'member', await userId(ann));
		expect(await slugs(s.device.id)).toEqual([]);
	});
});

describe('Your machines', () => {
	it('switches each fleet on or off for each machine of yours, and nothing else', async () => {
		const page = await get(ann, '/account/machines');
		expect(page.status).toBe(200);
		expect(page.text).toContain('data-your-machines');
		expect(page.text).toContain('Harbor &amp; Vale');
		expect(page.text).toContain('Docket Labs');
		const studio = (await gw.store.grants.machinesOf(await userId(ann))).find((m) => m.name === 'chris-studio')!;
		const link = (await gw.store.grants.machinesOf(await userId(ann))).find((m) => m.name === 'chris-studio (Firstmate)')!;
		expect(await slugs(studio.device_id)).toEqual(['docket-labs', 'harbor-vale']);
		const off = await post(ann, `/account/machines/${studio.device_id}/fleets/docket-labs`, { on: '0' });
		expect(off.status).toBe(303);
		// The computer and its Firstmate link move together.
		expect(await slugs(studio.device_id)).toEqual(['harbor-vale']);
		expect(await slugs(link.device_id)).toEqual(['harbor-vale']);
		expect((await get(ann, off.location!.replace(origin, ''))).text).toContain('chris-studio is out of Docket Labs.');
		expect((await post(ann, `/account/machines/${studio.device_id}/fleets/docket-labs`, { on: '1' })).status).toBe(303);
		expect(await slugs(studio.device_id)).toEqual(['docket-labs', 'harbor-vale']);
		// Not someone else's machine, and not a fleet you aren't in.
		const beaMachine = (await gw.store.grants.machinesOf(await userId(bea)))[0]!;
		expect((await post(ann, `/account/machines/${beaMachine.device_id}/fleets/harbor-vale`, { on: '0' })).status).toBe(404);
		expect((await post(bea, `/account/machines/${beaMachine.device_id}/fleets/docket-labs`, { on: '1' })).status).toBe(404);
		expect(await slugs(beaMachine.device_id)).not.toContain('docket-labs');
	});

	it('says so to someone in no organisation fleet', async () => {
		await ship(cal, 'cal-mbp');
		const page = await get(cal, '/account/machines');
		expect(page.text).toContain('data-no-org-fleets');
	});
});
