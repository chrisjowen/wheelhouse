// Fleets from Wheelhouse (protocol.md §6.14), end to end through the gateway with the stand-in Docket:
// a paired computer makes a fleet and joins it, another joins with an invite link, both read the fleet's
// people and machines, and each takes only their own machine out and back in. Requests are signed with
// the ship's key over the method, path and body; a cloud machine may read but never change its owner's
// fleets.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { fleetCloud, fleetCloudMachine, fleetEventRoute, fleetEvents, fleetMachine, fleetMachines, fleetPeople, fleetsCreate, fleetsInvite, fleetsJoin, fleetsList } from '../src/connector/fleets.js';
import { PortalError, signedCall } from '../src/connector/portal.js';
import { portalMessage } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Ann makes Harbor & Vale from her computer; Bea joins it with a link. */
let ann: Flow, bea: Flow;
type Ship = Awaited<ReturnType<typeof ship>>;
let annMac: Ship, annLink: Ship, beaMac: Ship;

const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
const slugs = async (deviceId: string) => (await gw.store.grants.fleetsOf(deviceId)).map((f) => f.slug);

/** A computer of this person's, paired. */
async function ship(f: Flow, name: string) {
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(await userId(f), name, publicKeyB64u(key), 'darwin-arm64', '0.53.0');
	return { device, gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup };
}

const refusal = (p: Promise<unknown>) =>
	p.then(
		() => {
			throw new Error('expected a refusal');
		},
		(err: PortalError) => ({ status: err.status, code: err.code, message: err.message })
	);

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const people: Flow[] = [];
	for (const name of ['Ann', 'Bea']) {
		const f = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(f, `${origin}/invite/${token}`, name);
		people.push(f);
	}
	[ann, bea] = people as [Flow, Flow];
	annMac = await ship(ann, 'ann-mbp');
	annLink = await ship(ann, 'ann-mbp (Firstmate)');
	beaMac = await ship(bea, 'bea-thinkpad');
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('signing', () => {
	it('answers only a request its ship signed for this API', async () => {
		// A dev portal signature, over the same request, is refused here.
		expect(await refusal(signedCall(annMac, portalMessage, 'GET', '/v1/fleets'))).toMatchObject({ status: 401, code: 'unknown_device' });
		// Another key, claiming this ship.
		expect(await refusal(fleetsList({ ...annMac, privateKey: newKeyPair().privateKey }))).toMatchObject({ status: 401 });
	});
});

describe('making and joining a fleet', () => {
	let invite: string;

	it('starts with no fleets, able to make one', async () => {
		const list = await fleetsList(annMac);
		expect(list.fleets).toEqual([]);
		expect(list.waiting).toEqual([]);
		expect(list.canCreate).toEqual({ team: true, personal: true });
		expect(list.ship).toEqual({ id: annMac.deviceId, name: 'ann-mbp', kind: 'computer' });
	});

	it('makes a team fleet its maker owns, with this computer and its Firstmate link in it', async () => {
		const made = await fleetsCreate(annMac, { kind: 'team', name: 'Harbor & Vale', invites: ['sam@example.net'] });
		expect(made.fleet).toMatchObject({ slug: 'harbor-vale', name: 'Harbor & Vale', kind: 'company', role: 'owner' });
		expect(made.invited).toEqual([{ address: 'sam@example.net', mailed: false }]);
		expect(made.manage).toBe(`${origin}/fleets/harbor-vale`);
		expect(await slugs(annMac.deviceId)).toEqual(['harbor-vale']);
		expect(await slugs(annLink.deviceId)).toEqual(['harbor-vale']);
		const list = await fleetsList(annMac);
		expect(list.fleets).toEqual([expect.objectContaining({ slug: 'harbor-vale', role: 'owner', thisShip: true })]);
		expect(await refusal(fleetsCreate(annMac, { kind: 'team', name: 'Harbor & Vale' }))).toMatchObject({ status: 409, code: 'taken' });
		expect(await refusal(fleetsCreate(annMac, { kind: 'team', name: '' }))).toMatchObject({ status: 400 });
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		invite = `${origin}/join/${(await gw.teams.store.createInvite(home.id, { role: 'member', kind: 'link', address: '', createdBy: await userId(ann) })).token}`;
	});

	it('says what an invite is for without using it, then joins with it', async () => {
		const seen = await fleetsInvite(beaMac, { invite });
		expect(seen.invite).toMatchObject({ fleet: { slug: 'harbor-vale', name: 'Harbor & Vale' }, role: 'member', inviter: 'Ann', already: false });
		expect(await slugs(beaMac.deviceId)).toEqual([]);
		const joined = await fleetsJoin(beaMac, { invite });
		expect(joined).toMatchObject({ fleet: { slug: 'harbor-vale', role: 'member' }, already: false, thisShip: true });
		expect(await slugs(beaMac.deviceId)).toEqual(['harbor-vale']);
		expect(await refusal(fleetsJoin(beaMac, { invite: 'not a link' }))).toMatchObject({ status: 400 });
	});

	it('never lets a cloud machine make or join a fleet for its owner', async () => {
		const cloud = await ship(bea, 'bea-cloud');
		const machine = await gw.store.createHosted({ user_id: await userId(bea), name: 'bea-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(machine.id, cloud.deviceId);
		expect(await refusal(fleetsCreate(cloud, { kind: 'team', name: 'Cloud Fleet' }))).toMatchObject({ status: 403, code: 'not_allowed' });
		expect(await refusal(fleetsJoin(cloud, { invite }))).toMatchObject({ status: 403, code: 'not_allowed' });
		expect(await refusal(fleetsInvite(cloud, { invite }))).toMatchObject({ status: 403, code: 'not_allowed' });
		expect((await fleetsList(cloud)).ship).toMatchObject({ kind: 'hosted' });
	});
});

describe('a fleet’s people and machines', () => {
	it('lists its people, and invites waiting only to its owners and admins', async () => {
		const asAnn = await fleetPeople(annMac, 'harbor-vale');
		expect((asAnn.people as { name: string; role: string; machines: number; online: boolean }[]).map(({ name, role, machines, online }) => ({ name, role, machines, online }))).toEqual([
			{ name: 'Ann', role: 'owner', machines: 1, online: false },
			// Her computer, and the cloud machine that joined her fleets as it paired.
			{ name: 'Bea', role: 'member', machines: 2, online: false }
		]);
		expect(asAnn.waiting).toEqual(expect.arrayContaining([expect.objectContaining({ address: 'sam@example.net', role: 'member' })]));
		expect(asAnn.manage).toBe(`${origin}/fleets/harbor-vale/people`);
		const asBea = await fleetPeople(beaMac, 'harbor-vale');
		expect(asBea.waiting).toBeUndefined();
		expect(JSON.stringify(asAnn)).not.toContain('/join/');
	});

	it('lists its machines with their status, a computer and its Firstmate link as one', async () => {
		const r = await fleetMachines(beaMac, 'harbor-vale');
		const machines = r.machines as { name: string; ids: string[]; yours: boolean; thisShip: boolean; firstmateLink: boolean; status: { word: string } }[];
		expect(machines.map((m) => [m.name, m.ids.length, m.yours, m.thisShip, m.firstmateLink, m.status.word])).toEqual([
			['ann-mbp', 2, false, false, true, 'Offline'],
			['bea-cloud', 1, true, false, false, 'Offline'],
			['bea-thinkpad', 1, true, true, false, 'Offline']
		]);
		expect(r.yoursOutside).toEqual([]);
	});

	it('answers a fleet they are not in as not there', async () => {
		await fleetsCreate(annMac, { kind: 'team', name: 'Docket Labs' });
		expect(await refusal(fleetPeople(beaMac, 'docket-labs'))).toMatchObject({ status: 404 });
		expect(await refusal(fleetMachines(beaMac, 'no-such-fleet'))).toMatchObject({ status: 404 });
	});
});

describe('removing my machine from a fleet', () => {
	it('takes out only their own machine; the pairing and membership stay; it can go back in', async () => {
		const annId = annMac.deviceId;
		const notYours = await refusal(fleetMachine(beaMac, 'harbor-vale', annId, 'remove'));
		expect(notYours).toMatchObject({ status: 403, code: 'not_yours' });
		expect(await slugs(annId)).toContain('harbor-vale');

		const removed = await fleetMachine(beaMac, 'harbor-vale', beaMac.deviceId, 'remove');
		expect(removed).toMatchObject({ machine: { name: 'bea-thinkpad', inFleet: false }, changed: [beaMac.deviceId] });
		expect(await slugs(beaMac.deviceId)).toEqual([]);
		expect((await gw.store.getDevice(beaMac.deviceId))!.revoked_at).toBeNull();
		expect(await gw.store.orgRole((await gw.store.orgBySlug('harbor-vale'))!.id, await userId(bea))).toBe('member');
		const after = await fleetMachines(beaMac, 'harbor-vale');
		expect((after.yoursOutside as { name: string }[]).map((m) => m.name)).toEqual(['bea-thinkpad']);
		expect((await fleetsList(beaMac)).fleets).toEqual([expect.objectContaining({ slug: 'harbor-vale', thisShip: false })]);

		const back = await fleetMachine(beaMac, 'harbor-vale', beaMac.deviceId, 'connect');
		expect(back).toMatchObject({ machine: { inFleet: true }, changed: [beaMac.deviceId] });
		expect(await slugs(beaMac.deviceId)).toEqual(['harbor-vale']);
	});

	it('takes a computer and its Firstmate link out together', async () => {
		await fleetMachine(annMac, 'docket-labs', annLink.deviceId, 'remove');
		expect(await slugs(annMac.deviceId)).toEqual(['harbor-vale']);
		expect(await slugs(annLink.deviceId)).toEqual(['harbor-vale']);
	});
});

describe('cloud machines and events, from Wheelhouse', () => {
	let cloudId = '';

	it('says an organisation fleet’s cloud machines are off until an owner or admin turns them on', async () => {
		const r = await fleetCloud(beaMac, 'harbor-vale');
		expect(r.policy).toEqual({ on: false, who: 'admins', capCents: null, spentCents: 0, ephemeralDefault: true });
		expect(r.canLaunch).toBe(false);
		expect(r.machines).toEqual([]);
		expect(r.manage).toBe(`${origin}/fleets/harbor-vale/permissions`);
	});

	it('lets only an owner or admin set the cloud policy, on the fleet’s Permissions page', async () => {
		const asBea = await bea.browser.request(`${origin}/fleets/harbor-vale/permissions`);
		expect(asBea.status).toBe(200);
		expect(asBea.text).toContain('data-cloud-policy');
		expect(asBea.text).toContain('name="enabled" value="1" disabled');
		const refused = await bea.browser.request(`${origin}/fleets/harbor-vale/permissions/cloud`, { form: { enabled: '1', who: 'everyone', cap: '50', ephemeral: '1' } });
		expect(refused.status).toBe(403);
		const bad = await ann.browser.request(`${origin}/fleets/harbor-vale/permissions/cloud`, { form: { enabled: '1', who: 'everyone', cap: 'lots' } });
		expect(bad.status).toBe(400);
		const saved = await ann.browser.request(`${origin}/fleets/harbor-vale/permissions/cloud`, { form: { enabled: '1', who: 'everyone', cap: '50', ephemeral: '1' } });
		expect(saved.status).toBe(303);
		const r = await fleetCloud(beaMac, 'harbor-vale');
		expect(r.policy).toMatchObject({ on: true, who: 'everyone', capCents: 5000, ephemeralDefault: true });
		// Getting started has the map of what moved to Wheelhouse, and the cloud step done.
		const team = await ann.browser.request(`${origin}/fleets/harbor-vale/start`);
		expect(team.text).toContain('data-moved-row="cloud"');
		expect(team.text).toContain('Its cloud policy is set.');
		expect(team.text).toContain('href="/fleets/harbor-vale/permissions"');
	});

	it('lists their own cloud machines launched for the fleet, and switches one ephemeral', async () => {
		const org = (await gw.store.orgBySlug('harbor-vale'))!;
		const m = await gw.store.createHosted({ user_id: await userId(bea), name: 'bea-room', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'room', provisioner: 'local' });
		await gw.store.updateHosted(m.id, { launched_for: org.id });
		cloudId = m.id;
		const r = await fleetCloud(beaMac, 'harbor-vale');
		expect(r.machines).toEqual([expect.objectContaining({ id: m.id, name: 'bea-room', crew: 'second-mate', ephemeral: false, launchedFor: 'harbor-vale' })]);
		// Ann sees none of Bea’s, and can’t change one.
		expect((await fleetCloud(annMac, 'harbor-vale')).machines).toEqual([]);
		expect(await refusal(fleetCloudMachine(annMac, 'harbor-vale', m.id, 'ephemeral', { on: true }))).toMatchObject({ status: 404 });
		const on = await fleetCloudMachine(beaMac, 'harbor-vale', m.id, 'ephemeral', { on: true });
		expect(on.machine).toMatchObject({ id: m.id, ephemeral: true });
		expect((await gw.store.getHosted(m.id))!.ephemeral).toBe(true);
		expect(await refusal(fleetCloudMachine(beaMac, 'harbor-vale', m.id, 'ephemeral', { on: 'yes' } as never))).toMatchObject({ status: 400 });
	});

	it('deletes one only with its name typed, and never for a cloud machine itself', async () => {
		const cloud = await ship(bea, 'bea-cloud-2');
		const host = await gw.store.createHosted({ user_id: await userId(bea), name: 'bea-cloud-2', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.hosted.linkDevice(host.id, cloud.deviceId);
		expect(await refusal(fleetCloudMachine(cloud, 'harbor-vale', cloudId, 'delete', { confirm: 'bea-room' }))).toMatchObject({ status: 403, code: 'not_allowed' });
		expect(await refusal(fleetCloudMachine(beaMac, 'harbor-vale', cloudId, 'delete', { confirm: 'bea' }))).toMatchObject({ status: 400 });
		const gone = await fleetCloudMachine(beaMac, 'harbor-vale', cloudId, 'delete', { confirm: 'bea-room' });
		expect((gone.machine as { state: string }).state).toMatch(/^(deleting|deleted)$/);
		expect((await gw.store.listAudit(await userId(bea))).map((a) => a.kind)).toContain('hosted.deleted');
	});

	it('says events are off on a gateway with no capture host', async () => {
		expect(await fleetEvents(beaMac, 'harbor-vale')).toMatchObject({ on: false, sources: [], feed: [] });
		expect(await refusal(fleetEventRoute(beaMac, 'harbor-vale', crypto.randomUUID(), 'off'))).toMatchObject({ status: 404 });
	});
});
