// Fleets first (docs/design.md, "Fleets"), end to end through the gateway with the stand-in Docket: a
// new account is in no fleet and starts by making or joining one; a team fleet comes with its team and
// knowledge and takes no email domain; its people are invited by email, join from /join or a link, and
// their roles and membership change only as an owner or admin may; nobody else can see it.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { FLEETS_DOWN, migrate, openPglite } from '../src/db.js';
import type { Mail, Mailer } from '../src/mail.js';
import { createGateway, type Gateway } from '../src/server.js';
import { inviteToken } from '../src/control/fleet-routes.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

class Outbox implements Mailer {
	readonly sent: Mail[] = [];
	async send(mail: Mail) {
		this.sent.push(mail);
	}
}

let gw: Gateway;
let origin: string;
const outbox = new Outbox();
/** Ann makes Harbor & Vale; Bea is invited by email, Cal by link; Dee is in no fleet throughout. */
let ann: Flow, bea: Flow, cal: Flow, dee: Flow;

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const once = (html: string) => /name="once" value="([^"]+)"/.exec(html)![1]!;
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
const orgRole = async (f: Flow, slug: string) => gw.store.orgRole((await gw.store.orgBySlug(slug))!.id, await userId(f));

async function makeFleet(f: Flow, form: Record<string, string>) {
	const page = await get(f, '/fleets/new');
	expect(page.status).toBe(200);
	return post(f, '/fleets', { ...form, once: once(page.text) });
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup, mailer: outbox });
	await gw.listen(port, '127.0.0.1');
	const people: Flow[] = [];
	for (const name of ['Ann', 'Bea', 'Cal', 'Dee']) {
		const f = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
		await acceptInvite(f, `${origin}/invite/${token}`, name);
		people.push(f);
	}
	[ann, bea, cal, dee] = people as [Flow, Flow, Flow, Flow];
	// Verified emails, as a sign-in would report them: Ann's at her company's own domain.
	await gw.store.setEmails(await userId(ann), ['ann@harborvale.test']);
	await gw.store.setEmails(await userId(bea), ['bea@example.net']);
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('no fleet yet', () => {
	it('starts a new account with no fleets: /start offers making one or joining one', async () => {
		const start = await get(dee, '/start');
		expect(start.status).toBe(200);
		expect(start.text).toContain('You have no <em>fleets</em> yet');
		expect(start.text).toContain('href="/fleets/new"');
		expect(start.text).toContain('href="/join"');
		expect(start.text).toContain('No fleet yet');
		expect(start.text).not.toContain('data-choice="cloud"');
		expect((await get(dee, '/fleets')).location).toBe(`${origin}/start`);
		expect((await get(dee, '/')).location).toBe(`${origin}/start`);
		expect(await gw.fleets.visible(await userId(dee))).toEqual([]);
	});

	it('keeps a personal fleet from before fleets first showing, and a new one hidden until chosen', async () => {
		const db = await openPglite();
		await migrate(db);
		await db.exec(FLEETS_DOWN);
		await db.query("insert into users (id, name, is_admin, webauthn_user_id, created_at) values ('00000000-0000-4000-8000-000000000001', 'Old', false, 'a', 1)");
		await db.query("insert into organizations (id, slug, name, kind, personal_of, created_at) values ('00000000-0000-4000-8000-000000000002', 'old', 'Old', 'personal', '00000000-0000-4000-8000-000000000001', 1)");
		await migrate(db);
		await db.query("insert into users (id, name, is_admin, webauthn_user_id, created_at) values ('00000000-0000-4000-8000-000000000003', 'New', false, 'b', 2)");
		await db.query("insert into organizations (id, slug, name, kind, personal_of, created_at) values ('00000000-0000-4000-8000-000000000004', 'new', 'New', 'personal', '00000000-0000-4000-8000-000000000003', 2)");
		await migrate(db);
		const rows = await db.query<{ slug: string; set_up_at: number | null }>('select slug, set_up_at from organizations order by slug');
		expect(rows).toEqual([
			{ slug: 'new', set_up_at: null },
			{ slug: 'old', set_up_at: 0 }
		]);
		await db.close();
	});
});

describe('making a fleet', () => {
	it('makes a team fleet with its team and knowledge, owned by its maker, taking no email domain', async () => {
		const r = await makeFleet(ann, { kind: 'team', name: 'Harbor & Vale', slug: '', emails: 'bea@example.net' });
		expect(r.status).toBe(303);
		expect(r.location).toBe(`${origin}/fleets/harbor-vale`);
		const fleet = (await gw.store.orgBySlug('harbor-vale'))!;
		expect(fleet).toMatchObject({ kind: 'company', name: 'Harbor & Vale' });
		expect(fleet.set_up_at).toBeGreaterThan(0);
		expect(await orgRole(ann, 'harbor-vale')).toBe('owner');
		const team = (await gw.teams.store.bySlug('harbor-vale'))!;
		expect(team).toMatchObject({ org_id: fleet.id, name: 'Harbor & Vale', docket_state: 'ready' });
		expect(await gw.teams.store.roleOf(team.id, await userId(ann))).toBe('owner');
		expect(await gw.teams.companies.domainsOf(fleet.id)).toEqual([]);
		// Its invites went out by email.
		expect(outbox.sent.map((m) => m.to)).toEqual(['bea@example.net']);
		expect(outbox.sent[0]!.text).toContain(`${origin}/join/`);

		// Its home is its comms (docs/design.md, "Fleet comms"), with getting started a page of its own.
		const comms = await get(ann, '/fleets/harbor-vale');
		expect(comms.text).toContain('data-fleet-comms');
		expect(comms.text).toContain('href="/fleets/harbor-vale/start"');
		const home = await get(ann, '/fleets/harbor-vale/start');
		expect(home.text).toContain('data-getting-started');
		expect(home.text).toContain('A shared fleet for your team. You are Owner.');
		expect(home.text).toContain('data-switch-to="harbor-vale"');
	});

	it('refuses an address a fleet or a team has, and one of /fleets’ own pages', async () => {
		expect((await makeFleet(cal, { kind: 'team', name: 'Again', slug: 'harbor-vale' })).status).toBe(409);
		expect((await makeFleet(cal, { kind: 'team', name: 'New', slug: 'new' })).status).toBe(409);
		expect((await makeFleet(cal, { kind: 'team', name: 'Bad', slug: 'Bad Slug' })).status).toBe(400);
		expect((await makeFleet(cal, { kind: 'team', name: 'Mail', slug: 'mail', emails: 'not-an-email' })).status).toBe(400);
		expect(await gw.store.orgBySlug('mail')).toBeUndefined();
	});

	it('makes "Just me" a personal fleet once, with no people page', async () => {
		const r = await makeFleet(cal, { kind: 'personal' });
		expect(r.status).toBe(303);
		const fleets = await gw.fleets.visible(await userId(cal));
		expect(fleets).toHaveLength(1);
		expect(fleets[0]).toMatchObject({ kind: 'personal', role: 'owner' });
		expect(r.location).toBe(`${origin}/fleets/${fleets[0]!.slug}`);
		expect((await get(cal, `/fleets/${fleets[0]!.slug}`)).text).toContain('Personal fleet');
		expect((await get(cal, `/fleets/${fleets[0]!.slug}/people`)).status).toBe(404);
		expect((await makeFleet(cal, { kind: 'personal' })).status).toBe(409);
		// /start is the machines page once someone is in a fleet.
		expect((await get(cal, '/start')).text).toContain('data-start');
	});
});

describe('people', () => {
	it('lists an invite waiting by email on /join, and accepting it joins the fleet and its team', async () => {
		const join = await get(bea, '/join');
		expect(join.text).toContain('Harbor &amp; Vale');
		const id = /data-waiting-invite="([0-9a-f-]{36})"/.exec(join.text)![1]!;
		expect((await get(bea, '/start')).text).toContain('1 invite waiting');
		const r = await post(bea, `/join/invites/${id}/accept`);
		expect(r.location).toBe(`${origin}/fleets/harbor-vale`);
		expect(await orgRole(bea, 'harbor-vale')).toBe('member');
		expect(await gw.teams.store.roleOf((await gw.teams.store.bySlug('harbor-vale'))!.id, await userId(bea))).toBe('member');
		expect((await get(bea, '/join')).text).not.toContain('data-waiting-invite');
	});

	it('invites by link as admin, shows the link once, and joining with it gives that role', async () => {
		const page = await get(ann, '/fleets/harbor-vale/people');
		const r = await post(ann, '/fleets/harbor-vale/invites', { address: '', role: 'admin', once: once(page.text) });
		expect(r.status).toBe(303);
		const shown = (await ann.browser.request(r.location!)).text;
		const link = /readonly value="([^"]+\/join\/[^"]+)"/.exec(shown)![1]!;
		expect((await ann.browser.request(r.location!)).text).not.toContain('/join/');
		expect(inviteToken(link)).toBeTruthy();
		// Pasted on /join, it opens the invite.
		const pasted = await post(cal, '/join', { link });
		expect(pasted.location).toBe(`${origin}/join/${inviteToken(link)}`);
		expect((await get(cal, new URL(link).pathname)).text).toContain('Accept and join');
		expect((await post(cal, new URL(link).pathname)).location).toBe(`${origin}/fleets/harbor-vale`);
		expect(await orgRole(cal, 'harbor-vale')).toBe('admin');
	});

	it('lets only an owner change roles, never leaving the fleet without one', async () => {
		const bId = await userId(bea);
		expect((await post(cal, `/fleets/harbor-vale/people/${bId}/role`, { role: 'admin' })).status).toBe(403);
		expect((await post(ann, `/fleets/harbor-vale/people/${bId}/role`, { role: 'admin' })).status).toBe(303);
		expect(await orgRole(bea, 'harbor-vale')).toBe('admin');
		expect(await gw.teams.store.roleOf((await gw.teams.store.bySlug('harbor-vale'))!.id, bId)).toBe('admin');
		expect((await post(ann, `/fleets/harbor-vale/people/${await userId(ann)}/role`, { role: 'member' })).status).toBe(400);
		const org = (await gw.store.orgBySlug('harbor-vale'))!;
		expect(await gw.fleets.setRole(org.id, await userId(ann), 'member')).toBe('last-owner');
		expect((await post(ann, `/fleets/harbor-vale/people/${bId}/role`, { role: 'member' })).status).toBe(303);
	});

	it('lets an admin remove a member but not an owner, and takes them off the team too', async () => {
		expect((await post(cal, `/fleets/harbor-vale/people/${await userId(ann)}/remove`)).status).toBe(403);
		const bId = await userId(bea);
		expect((await post(cal, `/fleets/harbor-vale/people/${bId}/remove`)).status).toBe(303);
		expect(await orgRole(bea, 'harbor-vale')).toBeUndefined();
		expect(await gw.teams.store.roleOf((await gw.teams.store.bySlug('harbor-vale'))!.id, bId)).toBeUndefined();
		expect((await get(bea, '/fleets/harbor-vale')).status).toBe(404);
	});

	it('hides a fleet from anyone not in it, and refuses its last owner leaving', async () => {
		expect((await get(dee, '/fleets/harbor-vale')).status).toBe(404);
		expect((await get(dee, '/fleets/harbor-vale/people')).status).toBe(404);
		expect((await post(dee, '/fleets/harbor-vale/invites', { address: '', role: 'member', once: 'x' })).status).toBe(404);
		expect((await post(ann, '/fleets/harbor-vale/leave')).status).toBe(409);
		expect((await post(cal, '/fleets/harbor-vale/leave')).location).toBe(`${origin}/fleets`);
		expect(await orgRole(cal, 'harbor-vale')).toBeUndefined();
	});

	it('lets someone decline an invite waiting for them', async () => {
		const page = await get(ann, '/fleets/harbor-vale/people');
		await post(ann, '/fleets/harbor-vale/invites', { address: 'bea@example.net', role: 'member', once: once(page.text) });
		const id = /data-waiting-invite="([0-9a-f-]{36})"/.exec((await get(bea, '/join')).text)![1]!;
		expect((await post(bea, `/join/invites/${id}/decline`)).location).toBe(`${origin}/join`);
		expect((await get(bea, '/join')).text).not.toContain('data-waiting-invite');
		expect(await orgRole(bea, 'harbor-vale')).toBeUndefined();
	});
});

describe('invite links', () => {
	it('reads the token from a pasted link or the token alone', () => {
		const token = 'A'.repeat(43);
		expect(inviteToken(`https://fleetyard.example.net/join/${token}`)).toBe(token);
		expect(inviteToken(`https://fleetyard.example.net/teams/join/${token}?x=1`)).toBe(token);
		expect(inviteToken(token)).toBe(token);
		expect(inviteToken('https://fleetyard.example.net/fleets/new')).toBeUndefined();
	});
});

describe('role changes and a fleet’s other teams', () => {
	it('refuses to demote someone who is the only owner of one of the fleet’s other teams', async () => {
		const r = await makeFleet(dee, { kind: 'team', name: 'Northstar', slug: 'northstar', emails: '' });
		expect(r.status).toBe(303);
		const org = (await gw.store.orgBySlug('northstar'))!;
		const home = (await gw.teams.store.bySlug('northstar'))!;
		const calId = await userId(cal);
		// Cal joins the home team as admin (which, like any team join, makes Cal an org member too).
		expect(await gw.teams.store.addMember(home.id, calId, 'admin', null)).toBe(true);
		expect(await orgRole(cal, 'northstar')).toBe('member');
		// Cal makes a second team in the same fleet, becoming its sole owner, with Bea on it too.
		const ops = await gw.teams.store.create('Northstar Ops', 'northstar-ops', calId, org.id, null);
		if (typeof ops === 'string') throw new Error(ops);
		expect(await gw.teams.store.roleOf(ops.id, calId)).toBe('owner');
		expect(await gw.teams.store.addMember(ops.id, await userId(bea), 'member', null)).toBe(true);

		// Dee promotes Cal to fleet Owner (two owners now), then tries to demote back to admin.
		expect((await post(dee, `/fleets/northstar/people/${calId}/role`, { role: 'owner' })).status).toBe(303);
		expect(await orgRole(cal, 'northstar')).toBe('owner');
		const demoted = await post(dee, `/fleets/northstar/people/${calId}/role`, { role: 'admin' });
		expect(demoted.status).toBe(409);
		expect(demoted.text).toContain('They are the only owner of Northstar Ops: make someone else its owner first.');
		// Nothing changed: Cal is still fleet owner, and still owner of both teams.
		expect(await orgRole(cal, 'northstar')).toBe('owner');
		expect(await gw.teams.store.roleOf(ops.id, calId)).toBe('owner');
		expect(await gw.teams.store.roleOf(home.id, calId)).toBe('owner');
	});
});

describe('opening Fleetyard', () => {
	it('lands on the fleet last opened, else the first with comms, with only the picker, Comms and Settings in the header', async () => {
		// Dee owns Northstar and never opened it; Cal opened their personal fleet last, and is in Northstar too.
		expect((await get(dee, '/')).location).toBe(`${origin}/fleets/northstar`);
		const personal = (await gw.fleets.visible(await userId(cal))).find((f) => f.kind === 'personal')!;
		expect((await get(cal, '/')).location).toBe(`${origin}/fleets/${personal.slug}`);
		const comms = await get(cal, '/fleets/northstar');
		expect(comms.text).toContain('data-fleet-comms');
		expect((await get(cal, '/')).location).toBe(`${origin}/fleets/northstar`);
		expect(comms.text).toContain('data-fleet-switch');
		expect(comms.text).toContain('data-nav="fleet" aria-current="page"');
		expect(comms.text).toContain('data-nav="settings"');
		expect(comms.text).not.toContain('href="/teams"');
		// Settings is a short menu of its own: the fleet's people and permissions, then theirs.
		const people = (await get(cal, '/fleets/northstar/people')).text;
		expect(people).toContain('data-nav="settings" aria-current="page"');
		for (const href of ['/fleets/northstar/permissions', '/account', '/machines', '/billing']) expect(people).toContain(`href="${href}"`);
	});
});

describe('the settings the team pages had', () => {
	it('lets owners and admins change the company, must-have steps and ships’ knowledge access on Permissions, and nobody else', async () => {
		const base = '/fleets/northstar';
		const page = (await get(dee, `${base}/permissions`)).text;
		for (const mark of ['data-company', 'data-steps="/fleets/northstar/steps"', 'data-steps="/fleets/northstar/teams/northstar/steps"', 'data-knowledge="northstar"']) expect(page).toContain(mark);
		// The company's name and domains.
		const saved = await post(dee, `${base}/company`, { name: 'Northstar', domains: 'northstar.test' });
		expect(saved.location).toBe(`${origin}${base}/permissions?saved=company#company`);
		expect(await gw.teams.companies.domainsOf((await gw.store.orgBySlug('northstar'))!.id)).toEqual(['northstar.test']);
		expect((await post(dee, `${base}/company`, { name: 'Northstar', domains: 'gmail.com' })).status).toBe(400);
		// Must-have steps: every team's, and the home team's own.
		const org = (await gw.store.orgBySlug('northstar'))!.id;
		const home = (await gw.teams.store.bySlug('northstar'))!;
		expect((await post(dee, `${base}/steps`, { label: 'Security scan', check: 'snyk-scan', blocks: '1' })).status).toBe(303);
		expect((await post(dee, `${base}/teams/northstar/steps`, { label: 'Contract check', check: 'pact' })).status).toBe(303);
		expect((await post(dee, `${base}/teams/northstar/steps`, { label: 'Again', check: 'pact' })).status).toBe(409);
		const [step] = await gw.reviews.store.teamSteps(home.id);
		expect(step).toMatchObject({ label: 'Contract check', check_name: 'pact', blocks_merge: false });
		expect((await post(dee, `${base}/teams/northstar/steps/${step!.id}/block`)).status).toBe(303);
		expect((await gw.reviews.store.teamSteps(home.id))[0]!.blocks_merge).toBe(true);
		expect((await post(dee, `${base}/teams/northstar/steps/${step!.id}/remove`)).status).toBe(303);
		expect(await gw.reviews.store.teamSteps(home.id)).toEqual([]);
		expect((await gw.reviews.store.companySteps(org)).map((s) => s.check_name)).toEqual(['snyk-scan']);
		// A ship that isn't a member's can't be taken away.
		expect((await post(dee, `${base}/teams/northstar/knowledge/${crypto.randomUUID()}/block`)).status).toBe(404);
		// Bea is a member of the fleet, on none of its teams as owner or admin: none of it is hers to change.
		expect((await get(bea, `${base}/permissions`)).text).not.toContain('data-company');
		expect((await post(bea, `${base}/company`, { name: 'Mine', domains: '' })).status).toBe(403);
		expect((await post(bea, `${base}/steps`, { label: 'Mine', check: 'mine' })).status).toBe(403);
		expect((await post(bea, `${base}/teams/northstar/steps`, { label: 'Mine', check: 'mine' })).status).toBe(403);
		expect((await post(bea, `${base}/teams/northstar/docket/retry`)).status).toBe(403);
		expect((await gw.store.orgBySlug('northstar'))!.name).toBe('Northstar');
	});
});
