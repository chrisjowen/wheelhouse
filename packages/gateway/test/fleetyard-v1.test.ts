// Fleetyard v1 (WHC_CONSOLE=v1, docs/design.md, "Fleetyard v1"): Admin's feature switches decide what
// each account sees, and nobody makes or joins a fleet before a computer of theirs is on the Gateway.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { capped, parseRetention } from '../src/comms/retention.js';
import { loadConfig } from '../src/config.js';
import { FeatureSwitches, switchedOn } from '../src/control/features.js';
import { joinRefusal, wheelhouseReturn } from '../src/control/v1-routes.js';
import { customSignature } from '../src/events/sources.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, stepupField, type Flow } from './flow.js';
import { Browser, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let ann: Flow;
let bob: Flow;

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
const userOf = async (login: string) => (await gw.store.db.query<{ id: string }>('select id from users where github_login = $1', [login]))[0]!.id;

/** A computer of theirs on the Gateway, as approving a pairing leaves one. */
async function connect(login: string) {
	await gw.store.db.query(
		`insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, 'TEST-TEST-TEST-TEST', 'Test Mac', $4)`,
		[crypto.randomUUID(), await userOf(login), crypto.randomBytes(16).toString('hex'), Date.now()]
	);
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_CONSOLE: 'v1' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	ann = newFlow(origin, loopbackLookup, 'ann-v1');
	bob = newFlow(origin, loopbackLookup, 'bob-v1');
	await acceptInvite(ann, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'ann' })).token}`, 'Ann');
	await acceptInvite(bob, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'bob' })).token}`, 'Bob');
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('feature switches', () => {
	it('are on for everyone, or for the accounts named', () => {
		expect(switchedOn({ everyone: true, accounts: [] }, 'u1')).toBe(true);
		expect(switchedOn({ everyone: false, accounts: [{ user_id: 'u1', name: 'A', github_login: null }] }, 'u1')).toBe(true);
		expect(switchedOn({ everyone: false, accounts: [{ user_id: 'u1', name: 'A', github_login: null }] }, 'u2')).toBe(false);
	});

	it('start with Fleets on and Wheelhouse Cloud, Comms and Fleet knowledge off, and switch per account', async () => {
		const switches = new FeatureSwitches(gw.store.db);
		const id = await userOf('bob-v1');
		expect(await switches.for(id)).toEqual({ fleets: true, cloud: false, comms: false, knowledge: false });
		await switches.addAccount('cloud', id, id);
		expect((await switches.for(id)).cloud).toBe(true);
		expect((await switches.for(await userOf('ann-v1'))).cloud).toBe(false);
		expect(await switches.removeAccount('cloud', id)).toBe(true);
		expect((await switches.for(id)).cloud).toBe(false);
	});

	it('shows Admin to admins only', async () => {
		expect((await get(ann, '/admin')).status).toBe(200);
		expect((await get(bob, '/admin')).status).toBe(403);
		expect((await post(bob, '/admin/features/cloud/everyone', { on: '1' })).status).toBe(403);
		expect((await get(bob, '/account')).text).not.toContain('href="/admin"');
	});

	it('lets an admin switch Fleets off for everyone and back on for one account', async () => {
		expect((await post(ann, '/admin/features/fleets/everyone', { on: '0' })).status).toBe(303);
		const away = await get(bob, '/fleets');
		expect(away.status).toBe(303);
		expect(away.headers.location).toBe('/account');
		expect((await get(bob, '/account')).text).not.toContain('href="/fleets"');
		expect((await post(ann, '/admin/features/fleets/accounts', { account: '@bob-v1' })).status).toBe(303);
		expect((await get(bob, '/fleets')).status).toBe(200);
		expect((await get(ann, '/fleets')).status).toBe(303);
		expect((await post(ann, '/admin/features/fleets/everyone', { on: '1' })).status).toBe(303);
		expect((await get(ann, '/fleets')).status).toBe(200);
	});

	it('shows Wheelhouse Cloud as coming soon until it is switched on for the account', async () => {
		expect((await get(bob, '/account')).text).toContain('data-cloud-box="soon"');
		expect((await post(ann, '/admin/features/cloud/accounts', { account: '@bob-v1' })).status).toBe(303);
		expect((await get(bob, '/account')).text).toContain('data-cloud-box="on"');
		expect((await get(ann, '/account')).text).toContain('data-cloud-box="soon"');
	});

	it('refuses an account nobody has', async () => {
		const r = await post(ann, '/admin/features/comms/accounts', { account: '@nobody-here' });
		expect(r.status).toBe(400);
		expect(r.text).toContain('No account here is @nobody-here');
	});
});

describe('connect before joining', () => {
	it('says why someone not on the Gateway can’t make or join a fleet', () => {
		expect(joinRefusal(true)).toBeUndefined();
		expect(joinRefusal(false)).toContain('Connect a computer to the Gateway first');
	});

	it('refuses making a fleet until a computer is connected', async () => {
		const page = await get(ann, '/fleets?new=1');
		expect(page.text).toContain('data-connect-first');
		// No form to make one is offered; a request made anyway is refused.
		expect(page.text).not.toContain('data-create-fleet');
		const r = await post(ann, '/fleets', { name: 'Core Wheelhouse', once: 'not-offered' });
		expect(r.status).toBe(403);
		expect(await gw.store.db.query("select 1 from organizations where name = 'Core Wheelhouse'")).toHaveLength(0);
		await connect('ann-v1');
		const made = await post(ann, '/fleets', { name: 'Core Wheelhouse', once: once((await get(ann, '/fleets?new=1')).text) });
		expect(made.status).toBe(303);
		expect(made.headers.location).toBe('/fleets/core-wheelhouse');
	});

	it('refuses accepting an invite until a computer is connected', async () => {
		const page = await get(ann, '/fleets/core-wheelhouse/members');
		expect((await post(ann, '/fleets/core-wheelhouse/invites', { address: '@bob-v1', role: 'member', once: once(page.text) })).status).toBe(303);
		const fleets = await get(bob, '/fleets');
		const invite = /data-invite="([0-9a-f-]{36})"/.exec(fleets.text)![1]!;
		expect(fleets.text).toContain('data-connect-first');
		const refused = await post(bob, `/join/invites/${invite}/accept`);
		expect(refused.status).toBe(403);
		expect(refused.text).toContain('Connect a computer to the Gateway first');
		expect((await get(bob, '/fleets/core-wheelhouse')).status).toBe(404);
		await connect('bob-v1');
		const joined = await post(bob, `/join/invites/${invite}/accept`);
		expect(joined.status).toBe(303);
		expect(joined.headers.location).toBe('/fleets/core-wheelhouse');
		const fleet = await get(bob, '/fleets/core-wheelhouse/members');
		expect(fleet.status).toBe(200);
		// A member sees the people, and no way to invite or remove them.
		expect(fleet.text).toContain('data-person=');
		expect(fleet.text).not.toContain('action="/fleets/core-wheelhouse/invites"');
		expect(fleet.text).not.toContain('/remove"');
	});
});

describe('comms retention', () => {
	const day = 86_400_000;
	const fleetId = async () => (await gw.store.db.query<{ id: string }>("select id from organizations where slug = 'core-wheelhouse'"))[0]!.id;
	const kept = (html: string) => /data-retention="([a-z0-9]+)"/.exec(html)?.[1];

	it('holds a fleet’s choice to Admin’s limit, forever being the longest', () => {
		expect(capped(30, 90)).toBe(30);
		expect(capped(365, 90)).toBe(90);
		expect(capped(null, 365)).toBe(365);
		expect(capped(null, null)).toBeNull();
		expect(capped(365, null)).toBe(365);
		expect(parseRetention('forever')).toBeNull();
		expect(parseRetention('90')).toBe(90);
		expect(parseRetention('7')).toBeUndefined();
	});

	it('keeps 90 days until a fleet chooses, and refuses a choice above Admin’s limit', async () => {
		const r = gw.comms.retention;
		const org = await fleetId();
		const ann = await userOf('ann-v1');
		expect(await r.of(org)).toEqual({ chosen: 90, limit: 365, kept: 90 });
		expect(await r.choose(org, null, ann)).toBe(false);
		expect(await r.choose(org, 365, ann)).toBe(true);
		await r.limitEveryone(30, ann);
		expect(await r.of(org)).toEqual({ chosen: 365, limit: 30, kept: 30 });
		await r.limitFleet(org, null, ann);
		expect(await r.kept(org)).toBe(365);
		expect(await r.unlimitFleet(org)).toBe(true);
		await r.limitEveryone(365, ann);
		expect(await r.choose(org, 90, ann)).toBe(true);
	});

	it('sweeps each fleet by its own retention, and keeps everything when it chose forever', async () => {
		const store = gw.comms.store;
		const org = await fleetId();
		const me = await userOf('ann-v1');
		const room = await store.crewRoom(org);
		const post = async (age: number) => (await store.append(org, { topicId: room.id, kind: 'post', actor: me, body: { text: `${age} days ago` }, at: store.now() - age * day }))!.event.cursor;
		const left = async () => new Set((await store.since(org, 0, 1000)).map((e) => e.cursor));
		const sweep = () => store.sweep((orgId) => gw.comms.retention.kept(orgId));

		const [d40, d100] = [await post(40), await post(100)];
		await gw.comms.retention.limitFleet(org, null, me);
		await gw.comms.retention.choose(org, null, me);
		await sweep();
		expect((await left()).has(d100)).toBe(true);
		await gw.comms.retention.choose(org, 30, me);
		await sweep();
		expect((await left()).has(d40)).toBe(false);
		expect((await left()).has(d100)).toBe(false);
		await gw.comms.retention.unlimitFleet(org);
		await gw.comms.retention.choose(org, 90, me);
	});

	it('lets a fleet’s managers pick it in its Settings, within Admin’s limit', async () => {
		const page = await get(ann, '/fleets/core-wheelhouse/settings');
		expect(kept(page.text)).toBe('90');
		expect(page.text).toContain('at the next sweep');
		expect(page.text).not.toContain('value="forever"');
		const saved = await post(ann, '/fleets/core-wheelhouse/retention', { days: '30' });
		expect(saved.status).toBe(303);
		expect(saved.headers.location).toMatch(/^\/fleets\/core-wheelhouse\/settings\?saved=/);
		expect(kept((await get(ann, '/fleets/core-wheelhouse/settings')).text)).toBe('30');
		const above = await post(ann, '/fleets/core-wheelhouse/retention', { days: 'forever' });
		expect(above.status).toBe(400);
		expect(above.text).toContain('at most 365 days');
		// A member sees it, and can't change it.
		const member = await get(bob, '/fleets/core-wheelhouse/settings');
		expect(kept(member.text)).toBe('30');
		expect(member.text).not.toContain('action="/fleets/core-wheelhouse/retention"');
		expect((await post(bob, '/fleets/core-wheelhouse/retention', { days: '365' })).status).toBe(403);
		expect(await gw.comms.retention.kept(await fleetId())).toBe(30);
	});

	it('lets Admin set the limit for every fleet and for one fleet', async () => {
		expect((await post(bob, '/admin/retention/everyone', { max: '30' })).status).toBe(403);
		expect((await post(ann, '/admin/retention/fleets', { fleet: 'core-wheelhouse', max: 'forever' })).status).toBe(303);
		expect((await get(ann, '/admin')).text).toContain('data-retention-fleet="core-wheelhouse"');
		expect((await post(ann, '/fleets/core-wheelhouse/retention', { days: 'forever' })).status).toBe(303);
		expect(await gw.comms.retention.kept(await fleetId())).toBeNull();
		expect((await post(ann, '/admin/retention/fleets', { fleet: 'no-such-fleet', max: '30' })).text).toContain('No fleet here is at no-such-fleet');
		const org = await fleetId();
		expect((await post(ann, `/admin/retention/fleets/${org}/remove`)).status).toBe(303);
		expect((await post(ann, '/admin/retention/everyone', { max: '90' })).status).toBe(303);
		// Lowering the limit holds the fleet to it, at the next sweep.
		expect(await gw.comms.retention.of(org)).toEqual({ chosen: null, limit: 90, kept: 90 });
		expect(kept((await get(ann, '/fleets/core-wheelhouse/settings')).text)).toBe('90');
	});
});

describe('a fleet', () => {
	const fleetId = async () => (await gw.store.db.query<{ id: string }>("select id from organizations where slug = 'core-wheelhouse'"))[0]!.id;
	const task = { id: 'fy-v2-build', title: 'Build Fleetyard v2', project: 'wheelhouse-cloud' };

	it('lists your fleets as cards, with who is in each and its latest activity', async () => {
		const page = await get(ann, '/fleets');
		expect(page.text).toContain('data-fleet="core-wheelhouse"');
		expect(page.text).toContain('2 members');
		expect(page.text).toContain('data-new-fleet');
		// Bob joining is its latest activity.
		expect(page.text).toMatch(/<b>Bob<\/b> joined the fleet/);
		// The account is under your name now, not a menu of its own.
		expect(page.text).toContain('data-user-menu');
		expect(page.text).toContain('Account &amp; connection');
	});

	it('shows what its ships did in Activity and Overview, newest first, by kind and by member', async () => {
		const org = await fleetId();
		const topic = await gw.comms.store.shipsTopic(org);
		const me = await userOf('ann-v1');
		const ship = { id: crypto.randomUUID(), name: 'ann-mbp' };
		const now = gw.store.now();
		const send = (kind: string, ago: number, more: Record<string, unknown> = {}) =>
			gw.comms.store.append(org, { topicId: topic.id, kind: kind as never, actor: me, mate: true, body: { ship, task, ...more }, at: now - ago * 60_000 });
		await send('ship.task.dispatched', 30);
		await send('ship.task.step', 20, { step: 'Building' });
		await send('ship.pr.raised', 10, { pr: { url: 'https://github.com/example/wheelhouse-cloud/pull/100', repo: 'example/wheelhouse-cloud', number: 100, title: 'Fleetyard v2' } });
		await send('ship.preview.ready', 5, { item: { name: 'Fleet view', type: 'text/html', url: 'http://127.0.0.1:4391/', local: true } });

		const activity = await get(ann, '/fleets/core-wheelhouse/activity');
		expect(activity.status).toBe(200);
		const kinds = [...activity.text.matchAll(/data-event="([a-z.]+)"/g)].map((m) => m[1]);
		expect(kinds.filter((k) => k!.startsWith('ship.'))).toEqual(['ship.preview.ready', 'ship.pr.raised', 'ship.task.step', 'ship.task.dispatched']);
		expect(activity.text).toContain('href="https://github.com/example/wheelhouse-cloud/pull/100"');
		expect(activity.text).toContain('ann-mbp');
		// Bob joining is activity too.
		expect(kinds).toContain('member.joined');
		const prs = await get(ann, '/fleets/core-wheelhouse/activity?show=prs');
		expect([...prs.text.matchAll(/data-event="([a-z.]+)"/g)].map((m) => m[1])).toEqual(['ship.pr.raised']);
		const bobs = await get(ann, `/fleets/core-wheelhouse/activity?who=${await userOf('bob-v1')}`);
		expect([...bobs.text.matchAll(/data-event="([a-z.]+)"/g)].map((m) => m[1])).toEqual(['member.joined']);
		// A preview on Ann's own computer is a link for her, and words for everyone else.
		expect(activity.text).toContain('href="http://127.0.0.1:4391/"');
		const theirs = await get(bob, '/fleets/core-wheelhouse/activity');
		expect(theirs.text).not.toContain('href="http://127.0.0.1:4391/"');
		expect(theirs.text).toContain('opens on their computer');

		const overview = await get(ann, '/fleets/core-wheelhouse');
		expect(overview.text).toMatch(/data-stat="tasks">.*?<div class="n">1</s);
		expect(overview.text).toContain('Latest activity');
		expect(overview.text).toContain('data-nav="overview" aria-current="page"');
	});

	it('lets its owner change roles and rename it, and nobody else change the owner’s role', async () => {
		const bobId = await userOf('bob-v1');
		const members = await get(ann, '/fleets/core-wheelhouse/members');
		expect(members.text).toContain(`action="/fleets/core-wheelhouse/people/${bobId}/role"`);
		const made = await post(ann, `/fleets/core-wheelhouse/people/${bobId}/role`, { role: 'admin' });
		expect(made.status).toBe(303);
		expect(await gw.store.orgRole(await fleetId(), bobId)).toBe('admin');
		// A manager who isn't the owner still can't touch the owner's own role.
		expect((await post(bob, `/fleets/core-wheelhouse/people/${await userOf('ann-v1')}/role`, { role: 'member' })).status).toBe(403);
		expect((await post(ann, `/fleets/core-wheelhouse/people/${bobId}/role`, { role: 'member' })).status).toBe(303);
		expect((await post(bob, '/fleets/core-wheelhouse/name', { name: 'Not Bob’s' })).status).toBe(403);
		expect((await post(ann, '/fleets/core-wheelhouse/name', { name: 'Core Wheelhouse Crew' })).status).toBe(303);
		expect((await get(bob, '/fleets')).text).toContain('Core Wheelhouse Crew');
		expect((await post(ann, '/fleets/core-wheelhouse/name', { name: 'Core Wheelhouse' })).status).toBe(303);
	});

	it('lets any manager change a Member’s or Manager’s role, but only an owner change another owner’s', async () => {
		const carol = newFlow(origin, loopbackLookup, 'carol-v1');
		await acceptInvite(carol, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'carol' })).token}`, 'Carol');
		await connect('carol-v1');
		const bobId = await userOf('bob-v1');
		// Ann (owner) makes Bob a manager, then invites Carol as a plain member.
		expect((await post(ann, `/fleets/core-wheelhouse/people/${bobId}/role`, { role: 'admin' })).status).toBe(303);
		const invited = await get(ann, '/fleets/core-wheelhouse/members');
		expect((await post(ann, '/fleets/core-wheelhouse/invites', { address: '@carol-v1', role: 'member', once: once(invited.text) })).status).toBe(303);
		const invite = /data-invite="([0-9a-f-]{36})"/.exec((await get(carol, '/fleets')).text)![1]!;
		expect((await post(carol, `/join/invites/${invite}/accept`)).status).toBe(303);
		const carolId = await userOf('carol-v1');
		// Bob, a manager but not the owner, promotes Carol to manager: managers change a member's role.
		expect((await post(bob, `/fleets/core-wheelhouse/people/${carolId}/role`, { role: 'admin' })).status).toBe(303);
		expect(await gw.store.orgRole(await fleetId(), carolId)).toBe('admin');
		// But Bob still can't touch Ann, the fleet's owner.
		expect((await post(bob, `/fleets/core-wheelhouse/people/${await userOf('ann-v1')}/role`, { role: 'member' })).status).toBe(403);
		// Clean up: Carol leaves the fleet, Bob goes back to a plain member.
		expect((await post(ann, `/fleets/core-wheelhouse/people/${carolId}/remove`)).status).toBe(303);
		expect((await post(ann, `/fleets/core-wheelhouse/people/${bobId}/role`, { role: 'member' })).status).toBe(303);
	});

	it('keeps notification rules and a routing preview in its Settings: members see them, managers change them', async () => {
		const rule = { source: 'ships', name: 'Blocked tasks → managers', on: 'ship.task.waiting', to: 'role:admin', as: 'waiting', enabled: '1' };
		const seen = await get(bob, '/fleets/core-wheelhouse/settings/rules');
		expect(seen.status).toBe(200);
		expect(seen.text).toContain('data-rules="ships"');
		expect(seen.text).toContain('data-read-only');
		expect((await post(bob, '/fleets/core-wheelhouse/settings/rules', rule)).status).toBe(403);
		// This gateway has no capture host: Event sources says so, and the rest still works.
		expect((await get(ann, '/fleets/core-wheelhouse/settings/sources')).text).toContain('data-sources-off');
		expect((await post(ann, '/fleets/core-wheelhouse/settings/rules', { ...rule, to: 'people', to_who: '@nobody-here' })).status).toBe(400);
		expect((await post(ann, '/fleets/core-wheelhouse/settings/rules', rule)).status).toBe(303);
		expect((await get(ann, '/fleets/core-wheelhouse/settings/rules')).text).toContain('Blocked tasks → managers');
		// Bob's ship blocked reaches Ann, the fleet's manager, and the preview says so.
		const preview = await get(ann, '/fleets/core-wheelhouse/settings/preview?sample=blocked');
		expect(preview.text).toContain('data-to="ann-v1"');
		expect(preview.text).toContain('data-card="waiting"');
		// Someone not in the fleet finds nothing there.
		const dee = newFlow(origin, loopbackLookup, 'dee-v1');
		await acceptInvite(dee, `${origin}/invite/${(await gw.store.createInvite({ kind: 'signup', note: 'dee' })).token}`, 'Dee');
		expect((await get(dee, '/fleets/core-wheelhouse/settings/rules')).status).toBe(404);
	});
});

describe('deleting a fleet', () => {
	it('lets a manager delete it after typing its name, and takes its team, people and invites with it', async () => {
		const made = await post(ann, '/fleets', { name: 'Throwaway Crew', once: once((await get(ann, '/fleets?new=1')).text) });
		expect(made.status).toBe(303);
		const slug = made.headers.location!.replace('/fleets/', '');
		const org = (await gw.store.db.query<{ id: string }>('select id from organizations where slug = $1', [slug]))[0]!.id;
		// Bob joins it as a plain member.
		const invited = await get(ann, `/fleets/${slug}/members`);
		expect((await post(ann, `/fleets/${slug}/invites`, { address: '@bob-v1', role: 'member', once: once(invited.text) })).status).toBe(303);
		const invite = /data-invite="([0-9a-f-]{36})"/.exec((await get(bob, '/fleets')).text)![1]!;
		expect((await post(bob, `/join/invites/${invite}/accept`)).status).toBe(303);
		// A member sees no Delete fleet control, and a direct attempt is refused.
		expect((await get(bob, `/fleets/${slug}/settings`)).text).not.toContain('data-delete-fleet');
		expect((await post(bob, `/fleets/${slug}/delete`, { confirm: 'Throwaway Crew' })).status).toBe(403);
		// Typing the wrong name refuses it too, and nothing is touched.
		const wrong = await post(ann, `/fleets/${slug}/delete`, { confirm: 'Not It' });
		expect(wrong.status).toBe(400);
		expect(wrong.text).toContain('Type the fleet’s name exactly');
		expect(await gw.store.db.query('select 1 from organizations where id = $1', [org])).toHaveLength(1);
		// A manager sees it, and typing the name right deletes the fleet, its team and its people.
		expect((await get(ann, `/fleets/${slug}/settings`)).text).toContain('data-delete-fleet');
		const done = await post(ann, `/fleets/${slug}/delete`, { confirm: 'Throwaway Crew' });
		expect(done.status).toBe(303);
		expect(done.headers.location).toBe('/fleets');
		expect(await gw.store.db.query('select 1 from organizations where id = $1', [org])).toHaveLength(0);
		expect(await gw.store.db.query('select 1 from teams where org_id = $1', [org])).toHaveLength(0);
		expect((await get(ann, `/fleets/${slug}`)).status).toBe(404);
		expect((await get(bob, '/fleets')).text).not.toContain(`data-fleet="${slug}"`);
	});

	it('deletes a fleet cleanly even with a hosted machine launched for it, which falls back to its owner’s personal fleet', async () => {
		const made = await post(ann, '/fleets', { name: 'Billed Crew', once: once((await get(ann, '/fleets?new=1')).text) });
		expect(made.status).toBe(303);
		const slug = made.headers.location!.replace('/fleets/', '');
		const org = (await gw.store.db.query<{ id: string }>('select id from organizations where slug = $1', [slug]))[0]!.id;
		const machine = await gw.store.createHosted({ user_id: await userOf('ann-v1'), name: 'ann-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		await gw.store.updateHosted(machine.id, { launched_for: org });
		const done = await post(ann, `/fleets/${slug}/delete`, { confirm: 'Billed Crew' });
		expect(done.status).toBe(303);
		expect(await gw.store.db.query('select 1 from organizations where id = $1', [org])).toHaveLength(0);
		expect((await gw.store.getHosted(machine.id))!.launched_for).toBeNull();
	});
});

describe('hand-off links from Wheelhouse', () => {
	const back = 'http://127.0.0.1:4310/fleet?tab=members';
	const q = (o: Record<string, string>) => new URLSearchParams({ ...o, return: back }).toString();
	const field = (html: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(html)?.[1];
	const formOf = (html: string) => Object.fromEntries(['once', 'address', 'role', 'person', 'invite', 'return'].flatMap((k) => (field(html, k) === undefined ? [] : [[k, field(html, k)!]])));
	const stale = () => gw.store.db.query('update sessions set stepup_at = 0');
	const invitesFor = (address: string) => gw.store.db.query("select 1 from team_invites where address = $1 and revoked_at is null", [address]);

	it('sends someone back only to Wheelhouse on their own computer', () => {
		expect(wheelhouseReturn('http://127.0.0.1:4310/fleet')).toBe('http://127.0.0.1:4310/fleet');
		expect(wheelhouseReturn('http://localhost:4310/fleet?x=1')).toBe('http://localhost:4310/fleet?x=1');
		expect(wheelhouseReturn('http://[::1]:4310/')).toBe('http://[::1]:4310/');
		for (const bad of ['https://evil.example/fleet', 'http://127.0.0.1.evil.example/', 'http://localhost.evil.example/', '//evil.example/', '/fleets', 'javascript:alert(1)', 'http://me@127.0.0.1:4310/', 'file:///etc/passwd', ''])
			expect(wheelhouseReturn(bad), bad).toBeUndefined();
	});

	it('shows the invite it was handed, prefilled, and does nothing until it is confirmed', async () => {
		const page = await get(ann, `/fleets/core-wheelhouse/confirm/invite?${q({ address: 'Carol@Example.com', role: 'manager' })}`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Invite carol@example.com to Core Wheelhouse as Manager.');
		expect(formOf(page.text)).toMatchObject({ address: 'carol@example.com', role: 'manager', return: back });
		expect(page.text).toContain(`href="http://127.0.0.1:4310/fleet?tab=members&amp;fleetyard=cancelled&amp;action=invite"`);
		expect(await invitesFor('carol@example.com')).toHaveLength(0);
	});

	it('lets only the confirm page’s form end up back at that Wheelhouse', async () => {
		const formAction = (r: { headers: Record<string, unknown> }) => /form-action ([^;]*)/.exec(String(r.headers['content-security-policy']))?.[1].split(' ');
		const page = await get(ann, `/fleets/core-wheelhouse/confirm/invite?${q({ address: 'carol@example.com' })}`);
		expect(formAction(page)).toContain("'self'");
		expect(formAction(page)).toContain('http://127.0.0.1:4310');
		const ipv6 = await get(ann, `/fleets/core-wheelhouse/confirm/invite?address=carol@example.com&return=${encodeURIComponent('http://[::1]:4310/fleet')}`);
		expect(formAction(ipv6)).toContain('http://[::1]:4310');
		// The passkey's own page, when it asks again, re-posts the same form and so goes back too.
		await stale();
		const asked = await post(ann, '/fleets/core-wheelhouse/confirm/invite', formOf(page.text));
		expect(asked.status).toBe(401);
		expect(formAction(asked)).toContain('http://127.0.0.1:4310');
		// Without a return address, or anywhere else, form-action stays as it is.
		const plain = await get(ann, '/fleets/core-wheelhouse/confirm/invite?address=carol@example.com');
		expect(formAction(plain)!.join(' ')).not.toContain('4310');
		expect(formAction(await get(ann, '/fleets/core-wheelhouse'))!.join(' ')).not.toContain('4310');
		const evil = await get(ann, `/fleets/core-wheelhouse/confirm/invite?address=carol@example.com&return=${encodeURIComponent('https://evil.example/')}`);
		expect(String(evil.headers['content-security-policy'])).not.toContain('evil.example');
	});

	it('refuses a return address that isn’t Wheelhouse, and does nothing', async () => {
		const page = await get(ann, `/fleets/core-wheelhouse/confirm/invite?address=dave@example.com&return=${encodeURIComponent('https://evil.example/')}`);
		expect(page.status).toBe(400);
		const good = await get(ann, `/fleets/core-wheelhouse/confirm/invite?${q({ address: 'dave@example.com' })}`);
		const r = await post(ann, '/fleets/core-wheelhouse/confirm/invite', { ...formOf(good.text), return: 'https://evil.example/', stepup: await stepupField(ann) });
		expect(r.status).toBe(400);
		expect(await invitesFor('dave@example.com')).toHaveLength(0);
	});

	it('needs the passkey, then does it and goes back to Wheelhouse', async () => {
		await stale();
		const form = formOf((await get(ann, `/fleets/core-wheelhouse/confirm/invite?${q({ address: 'carol@example.com', role: 'manager' })}`)).text);
		const asked = await post(ann, '/fleets/core-wheelhouse/confirm/invite', form);
		expect(asked.status).toBe(401);
		expect(asked.text).toContain('Confirm it is you');
		expect(await invitesFor('carol@example.com')).toHaveLength(0);
		const done = await post(ann, '/fleets/core-wheelhouse/confirm/invite', { ...form, stepup: await stepupField(ann) });
		expect(done.status).toBe(303);
		expect(done.headers.location).toBe('http://127.0.0.1:4310/fleet?tab=members&fleetyard=done&action=invite');
		expect(await invitesFor('carol@example.com')).toHaveLength(1);
		// The same form again does nothing more.
		expect((await post(ann, '/fleets/core-wheelhouse/confirm/invite', form)).status).toBe(303);
		expect(await invitesFor('carol@example.com')).toHaveLength(1);
	});

	it('cancels an invite, changes a role and removes someone, each confirmed', async () => {
		const [invite] = await gw.store.db.query<{ id: string }>("select id from team_invites where address = 'carol@example.com' and revoked_at is null");
		const bobId = await userOf('bob-v1');
		const confirm = async (action: string, params: Record<string, string>) => {
			await stale();
			const page = await get(ann, `/fleets/core-wheelhouse/confirm/${action}?${q(params)}`);
			expect(page.status).toBe(200);
			const r = await post(ann, `/fleets/core-wheelhouse/confirm/${action}`, { ...formOf(page.text), stepup: await stepupField(ann) });
			expect(r.status).toBe(303);
			expect(r.headers.location).toContain(`fleetyard=done&action=${action}`);
			return page.text;
		};
		expect(await confirm('cancel', { invite: invite!.id })).toContain('Cancel the invite to Core Wheelhouse for carol@example.com.');
		expect(await invitesFor('carol@example.com')).toHaveLength(0);
		expect(await confirm('role', { person: bobId, role: 'manager' })).toContain('Make Bob (@bob-v1) a Manager of Core Wheelhouse.');
		expect(await gw.store.orgRole((await gw.store.db.query<{ id: string }>("select id from organizations where slug = 'core-wheelhouse'"))[0]!.id, bobId)).toBe('admin');
		// A manager who isn't the owner may invite members, but not change roles.
		expect((await get(bob, `/fleets/core-wheelhouse/confirm/invite?${q({ address: 'erin@example.com' })}`)).status).toBe(200);
		expect((await get(bob, `/fleets/core-wheelhouse/confirm/role?${q({ person: await userOf('ann-v1'), role: 'member' })}`)).status).toBe(403);
		expect(await confirm('remove', { person: bobId })).toContain('Remove Bob (@bob-v1) from Core Wheelhouse.');
		expect((await get(bob, '/fleets/core-wheelhouse')).status).toBe(404);
	});
});

describe('old pages', () => {
	const sidebar = (text: string) => /class="sidebar"|class="settings-nav"|data-switcher/.test(text);

	it('sends the classic console’s pages to Account, and a fleet’s old pages to the fleet', async () => {
		for (const path of ['/start', '/moved', '/local', '/machines', '/billing', '/activity', '/events', '/teams', '/teams/new', '/account/machines', '/signup']) {
			const r = await get(bob, path);
			expect([path, r.status, r.headers.location]).toEqual([path, 303, '/account']);
		}
		for (const rest of ['people', 'permissions', 'firstmates', 'start']) {
			const r = await get(ann, `/fleets/core-wheelhouse/${rest}`);
			expect([rest, r.status, r.headers.location]).toEqual([rest, 303, '/fleets/core-wheelhouse']);
		}
		for (const path of ['/admin/users', '/admin/invites', '/admin/hosted', '/admin/connected']) {
			const r = await get(ann, path);
			expect([path, r.status, r.headers.location]).toEqual([path, 303, '/admin']);
		}
	});

	it('shows v1’s menu, never the classic one, on every page a signed-in person sees', async () => {
		// An invite link opened while signed in is answered before the console's own pages.
		const invite = await get(bob, '/invite/abcdefghijklmnopqrstuvwxyz');
		expect(invite.status).toBe(410);
		expect(invite.text).toContain('data-user-menu');
		expect(sidebar(invite.text)).toBe(false);
		for (const path of ['/account', '/fleets', '/fleets/core-wheelhouse', '/fleets/core-wheelhouse/activity', '/fleets/core-wheelhouse/members', '/fleets/core-wheelhouse/settings', '/admin', '/pair']) {
			const r = await get(ann, path);
			expect([path, r.status]).toEqual([path, 200]);
			expect(r.text).toContain('data-user-menu');
			expect(sidebar(r.text)).toBe(false);
		}
	});

	it('leaves the classic getting-started page off the fleet’s comms', async () => {
		expect((await post(ann, '/admin/features/comms/everyone', { on: '1' })).status).toBe(303);
		const comms = await get(ann, '/fleets/core-wheelhouse?comms=1');
		expect(comms.status).toBe(200);
		expect(comms.text).toContain('data-fleet-comms');
		expect(comms.text).toContain('data-user-menu');
		expect(comms.text).not.toContain('data-getting-started-link');
	});
});

describe('Activity, with a capture host: a delivery no rule matched', () => {
	const SEAL_KEY = 'test-seal-key-0123456789abcdef0123456789';
	let gw2: Gateway;
	let origin2: string;
	let owner: Flow;
	const sender = new Browser(loopbackLookup);
	const get2 = (path: string) => owner.browser.request(`${origin2}${path}`);
	const post2 = (path: string, form: Record<string, string> = {}) => owner.browser.request(`${origin2}${path}`, { form });
	const once2 = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
	const deliver = (url: string, secret: string, body: string) =>
		sender.request(url, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-fleetyard-signature': customSignature(secret, Math.floor(Date.now() / 1000), body) } });

	beforeAll(async () => {
		const port = await freePort();
		origin2 = `http://whc.test:${port}`;
		gw2 = await createGateway(
			loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin2, PORT: String(port), WHC_CONSOLE: 'v1', WHC_HOOKS_HOST: 'hooks.whc.test', WHC_HOOKS_SEAL_KEY: SEAL_KEY }),
			{ localLookup: loopbackLookup }
		);
		await gw2.listen(port, '127.0.0.1');
		owner = newFlow(origin2, loopbackLookup, 'owner-v1');
		await acceptInvite(owner, `${origin2}/invite/${(await gw2.store.createInvite({ kind: 'signup', note: 'owner' })).token}`, 'Owner');
		const userId = (await gw2.store.db.query<{ id: string }>("select id from users where github_login = 'owner-v1'"))[0]!.id;
		await gw2.store.db.query(
			`insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, 'TEST-TEST-TEST-TEST', 'Test Mac', $4)`,
			[crypto.randomUUID(), userId, crypto.randomBytes(16).toString('hex'), Date.now()]
		);
		const made = await post2('/fleets', { name: 'Notify crew', once: once2((await get2('/fleets?new=1')).text) });
		expect(made.status).toBe(303);
	}, 60_000);

	afterAll(async () => {
		await gw2?.close();
	});

	it('shows it on the fleet’s Activity, marked so, with a link to it — and not once a rule routes the kind', async () => {
		const slug = 'notify-crew';
		const newForm = await get2(`/fleets/${slug}/settings/sources/new/custom`);
		expect(newForm.status).toBe(200);
		const made = await post2(`/fleets/${slug}/settings/sources`, { once: once2(newForm.text), preset: 'custom', name: 'Deploy bot', kinds: 'deploy.*' });
		expect(made.status).toBe(303);
		const setupUrl = new URL(made.location!, origin2);
		const setup = await get2(setupUrl.pathname + setupUrl.search);
		const secret = /value="(whsec_[^"]+)" aria-label="Secret"/.exec(setup.text)![1]!;
		const url = /value="([^"]+)" aria-label="Payload URL"/.exec(setup.text)![1]!;
		const sourceId = /\/sources\/([0-9a-f-]{36})/.exec(setupUrl.pathname)![1]!;

		const body = '{"kind":"deploy.finished","title":"Deployed checkout"}';
		const first = await deliver(url, secret, body);
		expect(first.status).toBe(202);
		expect(JSON.parse(first.text).outcome).toBe('accepted');

		const activity = await get2(`/fleets/${slug}/activity`);
		expect(activity.status).toBe(200);
		expect(activity.text).toContain('Deploy bot');
		expect(activity.text).toContain('custom.deploy.finished');
		expect(activity.text).toContain('no rule matched');
		const link = new RegExp(`href="/fleets/${slug}/settings/sources/${sourceId}/deliveries/(\\d+)"`).exec(activity.text);
		expect(link).not.toBeNull();
		expect((await get2(`/fleets/${slug}/settings/sources/${sourceId}/deliveries/${link![1]}`)).status).toBe(200);

		// A rule that routes this kind to the fleet's owner: the next delivery is routed, and never shows as unmatched.
		const ruleSaved = await post2(`/fleets/${slug}/settings/rules`, { source: sourceId, name: 'Deploy finished → owner', on: 'custom.deploy.finished', to: 'role:owner', as: 'fyi', enabled: '1' });
		expect(ruleSaved.status).toBe(303);
		const second = await deliver(url, secret, body);
		expect(second.status).toBe(202);
		expect(JSON.parse(second.text).outcome).toBe('accepted');

		const again = await get2(`/fleets/${slug}/activity`);
		// Still the one from before the rule was made; the routed one never joins it.
		expect([...again.text.matchAll(/no rule matched/g)]).toHaveLength(1);
	});
});
