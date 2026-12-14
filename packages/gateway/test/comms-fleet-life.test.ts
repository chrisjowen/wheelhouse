// Fleet life in comms (docs/design.md, "Fleet comms"): joining an organisation fleet and leaving it land
// `member.joined` and `member.left` in its crew room, from the person, `removed` when someone else took
// them out; making a fleet lands nothing. A fleet owner or admin hides any post, and nobody else does: it
// keeps its place without its text, read that way from then on, `post.hidden` lands in its topic, hiding it
// again answers the first, it is audited, and a hidden reply can't be saved as knowledge. Fleetyard's page
// offers Hide to owners and admins only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { fleetCommsHide, fleetCommsKnowledge, fleetCommsPost, fleetCommsQuestion, fleetCommsSnapshot, fleetComms, fleetsCreate, fleetsJoin } from '../src/connector/fleets.js';
import type { PortalError } from '../src/connector/portal.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Ann makes Harbor & Vale; Bea and Dee join it; Cal has a fleet of their own. */
let ann: Flow, bea: Flow, cal: Flow, dee: Flow;
type Ship = Awaited<ReturnType<typeof ship>>;
let annMac: Ship, beaMac: Ship, calMac: Ship, deeMac: Ship;
let fleetId: string;

type Event = { cursor: number; topic: string; kind: string; actor: { id: string } | null; body: Record<string, unknown>; hidden?: boolean };
type Snapshot = { cursor: number; people: { id: string }[]; topics: { id: string; kind: string }[]; events: Event[] };
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
const snapshot = async (s: Ship, fleet = 'harbor-vale') => (await fleetCommsSnapshot(s, fleet)) as unknown as Snapshot;
const crewRoomEvents = async (s: Ship) => {
	const snap = await snapshot(s);
	const room = snap.topics.find((t) => t.kind === 'crew_room')!;
	return snap.events.filter((e) => e.topic === room.id);
};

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
		(err: PortalError) => ({ status: err.status, code: err.code })
	);

async function invite(): Promise<string> {
	const home = (await gw.teams.store.bySlug('harbor-vale'))!;
	const { token } = await gw.teams.store.createInvite(home.id, { role: 'member', kind: 'link', address: '', createdBy: await userId(ann) });
	return `${origin}/join/${token}`;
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
	annMac = await ship(ann, 'ann-mbp');
	beaMac = await ship(bea, 'bea-thinkpad');
	calMac = await ship(cal, 'cal-air');
	deeMac = await ship(dee, 'dee-mini');
	await fleetsCreate(annMac, { kind: 'team', name: 'Harbor & Vale' });
	fleetId = (await gw.store.orgBySlug('harbor-vale'))!.id;
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('joining and leaving', () => {
	it('lands nothing when a fleet is made, and member.joined, from them, when someone joins', async () => {
		expect((await crewRoomEvents(annMac)).filter((e) => e.kind.startsWith('member.'))).toEqual([]);
		await fleetsJoin(beaMac, { invite: await invite() });
		await fleetsJoin(deeMac, { invite: await invite() });
		const joined = (await crewRoomEvents(annMac)).filter((e) => e.kind === 'member.joined');
		expect(joined.map((e) => e.actor?.id)).toEqual([await userId(bea), await userId(dee)]);
		expect(joined.every((e) => Object.keys(e.body).length === 0)).toBe(true);
	});

	it('lands member.left when someone leaves, and says removed when an owner took them out', async () => {
		const before = (await snapshot(annMac)).cursor;
		const deeId = await userId(dee);
		const out = await ann.browser.request(`${origin}/fleets/harbor-vale/people/${deeId}/remove`, { form: {} });
		expect(out.status).toBe(303);
		const after = (await fleetComms(annMac, 'harbor-vale', before)) as unknown as { events: Event[] };
		expect(after.events.map((e) => [e.kind, e.actor?.id, e.body])).toEqual([['member.left', deeId, { removed: true }]]);
		// Dee is out: the fleet isn't there to them any more.
		expect(await refusal(fleetCommsSnapshot(deeMac, 'harbor-vale'))).toEqual({ status: 404, code: 'not_found' });

		// Back in, then they leave themselves.
		await fleetsJoin(deeMac, { invite: await invite() });
		const back = (await snapshot(annMac)).cursor;
		expect((await dee.browser.request(`${origin}/fleets/harbor-vale/leave`, { form: {} })).status).toBe(303);
		const left = (await fleetComms(annMac, 'harbor-vale', back)) as unknown as { events: Event[] };
		expect(left.events.map((e) => [e.kind, e.actor?.id, e.body])).toEqual([['member.left', deeId, {}]]);
	});

	it('lands member.left when someone is taken off the fleet’s last team they were on', async () => {
		await fleetsJoin(deeMac, { invite: await invite() });
		const before = (await snapshot(annMac)).cursor;
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		expect(await gw.teams.store.removeMember(home.id, await userId(dee), await userId(ann))).toBe('removed');
		const left = (await fleetComms(annMac, 'harbor-vale', before)) as unknown as { events: Event[] };
		expect(left.events.map((e) => [e.kind, e.body])).toEqual([['member.left', { removed: true }]]);
	});
});

describe('hiding a post', () => {
	it('is for owners and admins only, and keeps the post in its place without its text', async () => {
		const posted = (await fleetCommsPost(beaMac, 'harbor-vale', { text: 'the staging password is in my notes' })) as unknown as { event: Event };
		const cursor = posted.event.cursor;
		expect(await refusal(fleetCommsHide(beaMac, 'harbor-vale', cursor))).toEqual({ status: 403, code: 'not_yours' });

		const hid = (await fleetCommsHide(annMac, 'harbor-vale', cursor)) as unknown as { event: Event; post: Event; replay: boolean };
		expect(hid.replay).toBe(false);
		expect(hid.event).toMatchObject({ kind: 'post.hidden', topic: posted.event.topic, actor: { id: await userId(ann) }, body: { cursor } });
		expect(hid.post).toMatchObject({ cursor, kind: 'post', hidden: true, body: {} });

		// Everyone reads it that way from now on: the snapshot and a catch-up alike.
		const seen = (await snapshot(beaMac)).events.find((e) => e.cursor === cursor)!;
		expect(seen).toMatchObject({ hidden: true, body: {} });
		const caught = (await fleetComms(beaMac, 'harbor-vale', cursor - 1)) as unknown as { events: Event[] };
		expect(caught.events.find((e) => e.cursor === cursor)).toMatchObject({ hidden: true, body: {} });
		expect(JSON.stringify(caught)).not.toContain('staging password');

		// Again: the first, nothing new.
		const again = (await fleetCommsHide(annMac, 'harbor-vale', cursor)) as unknown as { event: Event; replay: boolean };
		expect(again).toMatchObject({ replay: true, event: { cursor: hid.event.cursor } });
		const audit = await gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'fleet.comms.post_hidden'");
		expect(audit.map((a) => JSON.parse(a.detail))).toEqual([{ fleet: fleetId, topic: posted.event.topic, post: cursor, author: await userId(bea), via: 'wheelhouse' }]);
	});

	it('takes an admin too, and refuses what isn’t one of the fleet’s posts', async () => {
		await gw.fleets.setRole(fleetId, await userId(bea), 'admin');
		try {
			const mine = (await fleetCommsPost(annMac, 'harbor-vale', { text: 'off topic' })) as unknown as { event: Event };
			expect(await fleetCommsHide(beaMac, 'harbor-vale', mine.event.cursor)).toMatchObject({ replay: false, post: { hidden: true } });
			// Not a post: a topic opening.
			const q = (await fleetCommsQuestion(annMac, 'harbor-vale', { title: 'Who has the release keys?' })) as unknown as { event: Event };
			expect(await refusal(fleetCommsHide(beaMac, 'harbor-vale', q.event.cursor))).toEqual({ status: 404, code: 'not_found' });
			// Another fleet's post.
			await fleetsCreate(calMac, { kind: 'team', name: 'Cal Yard' });
			const theirs = (await fleetCommsPost(calMac, 'cal-yard', { text: 'mine' })) as unknown as { event: Event };
			expect(await refusal(fleetCommsHide(beaMac, 'harbor-vale', theirs.event.cursor))).toEqual({ status: 404, code: 'not_found' });
			expect(await refusal(fleetCommsHide(calMac, 'harbor-vale', theirs.event.cursor))).toEqual({ status: 404, code: 'not_found' });
		} finally {
			await gw.fleets.setRole(fleetId, await userId(bea), 'member');
		}
	});

	it('leaves a hidden reply out of the fleet’s knowledge', async () => {
		const q = (await fleetCommsQuestion(beaMac, 'harbor-vale', { title: 'Where do the deploy keys live?' })) as unknown as { topic: { id: string } };
		const reply = (await fleetCommsPost(annMac, 'harbor-vale', { topic: q.topic.id, text: 'In the vault.', answer: true })) as unknown as { event: Event };
		await fleetCommsHide(annMac, 'harbor-vale', reply.event.cursor);
		expect(await refusal(fleetCommsKnowledge(beaMac, 'harbor-vale', q.topic.id, reply.event.cursor))).toEqual({ status: 409, code: 'hidden' });
	});

	it('is offered on Fleetyard’s page to owners and admins, and hides from it', async () => {
		const posted = (await fleetCommsPost(beaMac, 'harbor-vale', { text: 'hide me from the page' })) as unknown as { event: Event };
		expect((await bea.browser.request(`${origin}/fleets/harbor-vale`)).text).not.toContain('data-hide-post');
		const page = await ann.browser.request(`${origin}/fleets/harbor-vale`);
		expect(page.text).toContain(`<input type="hidden" name="cursor" value="${posted.event.cursor}">`);
		const hid = await ann.browser.request(`${origin}/fleets/harbor-vale/comms/hide`, { json: { cursor: posted.event.cursor } });
		expect(hid.status).toBe(200);
		expect(JSON.parse(hid.text)).toMatchObject({ event: { kind: 'post.hidden', body: { cursor: posted.event.cursor } } });
		expect((await bea.browser.request(`${origin}/fleets/harbor-vale/comms/hide`, { json: { cursor: posted.event.cursor } })).status).toBe(403);
		const after = await bea.browser.request(`${origin}/fleets/harbor-vale`);
		expect(after.text).not.toContain('hide me from the page');
		expect(after.text).toContain('A message was hidden by a fleet owner or admin');
	});
});
