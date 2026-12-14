// Companies and the Viewer role (docs/teams.md, "Companies and the Viewer role"): anyone with a
// verified email at a company's domain reads every one of its teams' dev portals read-only, from
// their ship, and nothing else; changing the domains changes who that is, at once. Fleetyard's old
// team pages are gone: their addresses take a Viewer home and anyone else finds no team.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import type { Computer } from '../src/connector/mate.js';
import { PortalError, portalAsk, portalFile, portalOverview, portalRecord, portalTeams } from '../src/connector/portal.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { Team } from '../src/teams/teams.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
/** Ann owns Widgets; Bea (same domain) owns Gadgets, in the same company. Val is a Viewer only. */
let ann: Flow, bea: Flow, val: Flow, stranger: Flow;
let widgets: Team, gadgets: Team;
/** Each person's ship, signing their calls to the dev portal's API. */
const ships = new Map<string, Computer>();

const get = (f: Flow, path: string) => f.browser.request(`${origin}${path}`);
const post = (f: Flow, path: string, form: Record<string, string> = {}) => f.browser.request(`${origin}${path}`, { form });
const ship = (f: Flow) => ships.get(f.login)!;
const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;

const refused = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (err) {
		if (err instanceof PortalError) return err;
		throw err;
	}
	throw new Error('expected the gateway to refuse');
};

async function person(login: string, name: string, emails: string[]) {
	const f = newFlow(origin, loopbackLookup, login);
	(await github()).emails.set(login, emails);
	const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, name);
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(await userId(f), `${login}-ship`, publicKeyB64u(key), 'darwin-arm64', '0.42.0');
	ships.set(login, { gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup });
	return f;
}

/** A team made by this person, as making a fleet makes its home team. */
async function makeTeam(f: Flow, name: string, slug: string) {
	const made = await gw.teams.create(name, slug, (await gw.store.getUser(await userId(f)))!, null);
	if (typeof made === 'string') throw new Error(`team not made: ${made}`);
	return made;
}

/** Whether the dev portal's API answers this person's ship for the team, as a Viewer. */
const reads = async (f: Flow, slug: string) => {
	try {
		const o = (await portalOverview(ship(f), slug)) as { team: { access: string } };
		return o.team.access;
	} catch (err) {
		if (err instanceof PortalError && err.status === 404) return 'not there';
		throw err;
	}
};

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');

	ann = await person('acme-ann', 'Ann', ['Ann@Acme.TEST']);
	bea = await person('acme-bea', 'Bea', ['bea@acme.test']);
	val = await person('acme-val', 'Val', ['val@acme.test']);
	stranger = await person('other-cal', 'Cal', ['cal@other.test']);

	widgets = await makeTeam(ann, 'Widgets', 'widgets');
	gadgets = await makeTeam(bea, 'Gadgets', 'gadgets');
	gw.localDocket!.seed(widgets.docket_db!, [{ path: '.docket/resources/service/widgets-api.md', raw: '---\nid: service.widgets-api\ntype: service\ntitle: widgets-api\n---\n\nMakes widgets.\n' }]);
	gw.localDocket!.seed(gadgets.docket_db!, [{ path: '.docket/resources/service/gadgets-api.md', raw: '---\nid: service.gadgets-api\ntype: service\ntitle: gadgets-api\n---\n\nMakes gadgets.\n' }]);
	gw.teams.forget(widgets.id);
	gw.teams.forget(gadgets.id);
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

describe('companies', () => {
	it('puts a later team at the same verified domain in the first team’s company', async () => {
		expect(widgets.org_id).toBe(gadgets.org_id);
		const company = (await gw.teams.companies.get(widgets.org_id))!;
		expect(company.created_by).toBe(await userId(ann));
		expect(await gw.teams.companies.domainsOf(company.id)).toEqual(['acme.test']);
	});

	it('gives nobody a company domain, and so no Viewer, when the maker has no verified email', async () => {
		const nobody = await person('no-email-dee', 'Dee', []);
		const solo = await makeTeam(nobody, 'Solo', 'solo');
		expect(solo.org_id).not.toBe(widgets.org_id);
		expect(await gw.teams.companies.domainsOf(solo.org_id)).toEqual([]);
		expect(await reads(val, 'solo')).toBe('not there');
		expect((await get(val, '/teams/solo/portal')).status).toBe(404);
	});
});

describe('the Viewer role', () => {
	it('lets a Viewer read every team’s dev portal at the company, read-only', async () => {
		const list = (await portalTeams(ship(val))) as { teams: { slug: string; access: string; mayFile: boolean; reviews: boolean }[] };
		expect(list.teams.map((t) => [t.slug, t.access, t.mayFile, t.reviews])).toEqual([
			['gadgets', 'viewer', false, false],
			['widgets', 'viewer', false, false]
		]);
		for (const [slug, id] of [
			['widgets', 'service.widgets-api'],
			['gadgets', 'service.gadgets-api']
		] as const) {
			const o = (await portalOverview(ship(val), slug)) as { team: { access: string }; counts: Record<string, number> };
			expect([o.team.access, o.counts.service], slug).toEqual(['viewer', 1]);
			const { record } = (await portalRecord(ship(val), slug, id)) as { record: { title: string } };
			expect(record.title).toBe(id.slice('service.'.length));
			const a = (await portalAsk(ship(val), slug, 'what is this')) as { q: string };
			expect(a.q).toBe('what is this');
		}
		expect(await gw.teams.store.roleOf(widgets.id, await userId(val))).toBeUndefined();
	});

	it('denies a Viewer filing, and every team action, and takes them home from the old team pages', async () => {
		const filed = await refused(portalFile(ship(val), 'widgets', 'firstmate (claude-code)', []));
		expect([filed.status, filed.code]).toEqual([403, 'members_only']);
		// Not in Widgets' fleet, a Viewer is taken home; a member, to the fleet's comms.
		const fleet = (await gw.store.getOrg(widgets.org_id))!;
		for (const path of ['/teams/widgets/portal', '/teams/widgets/members', '/teams/widgets/company']) {
			const r = await get(val, path);
			expect([r.status, r.location], path).toEqual([303, `${origin}/`]);
		}
		const own = await get(ann, '/teams/widgets/portal');
		expect([own.status, own.location]).toEqual([303, `${origin}/fleets/${fleet.slug}`]);
		// Saving what crews may do is for members; every other team action is gone.
		expect((await post(val, '/teams/widgets/settings/crews', {})).status).toBe(403);
		const actions: [string, Record<string, string>][] = [
			['/teams/widgets/invites', { address: '', role: 'member', once: 'x' }],
			[`/teams/widgets/members/${await userId(ann)}/role`, { role: 'member' }],
			[`/teams/widgets/members/${await userId(ann)}/remove`, {}],
			['/teams/widgets/leave', {}],
			['/teams/widgets/docket/retry', {}],
			['/teams/widgets/company', { name: 'x', domains: 'evil.test' }]
		];
		for (const [path, form] of actions) expect((await post(val, path, form)).status, path).toBe(404);
		// Nothing changed: the domain is untouched and Val is still on no team.
		expect(await gw.teams.companies.domainsOf(widgets.org_id)).toEqual(['acme.test']);
		expect(await gw.teams.store.roleOf(widgets.id, await userId(val))).toBeUndefined();
	});

	it('denies a Viewer from another company entirely, as if the team were not there', async () => {
		const err = await refused(portalOverview(ship(stranger), 'widgets'));
		expect([err.status, err.code]).toEqual([404, 'not_found']);
		expect((await refused(portalRecord(ship(stranger), 'widgets', 'service.widgets-api'))).status).toBe(404);
		const r = await get(stranger, '/teams/widgets/portal');
		expect(r.status).toBe(404);
		expect(r.text).not.toContain('widgets-api');
		expect(await gw.teams.viewerAccess(widgets, { emails: 'cal@other.test' })).toBe(false);
	});

	it('revokes a Viewer’s access the moment the company’s domains change, and grants it at a new one', async () => {
		expect(await gw.teams.companies.setDomains(widgets.org_id, 'Acme', ['newacme.test'])).toBe('ok');
		expect(await reads(val, 'widgets')).toBe('not there');
		expect(await reads(val, 'gadgets')).toBe('not there');
		expect((await get(val, '/teams/widgets/portal')).status).toBe(404);

		const newcomer = await person('newacme-nat', 'Nat', ['nat@newacme.test']);
		expect(await reads(newcomer, 'widgets')).toBe('viewer');
		expect(await reads(newcomer, 'gadgets')).toBe('viewer');
		expect((await get(newcomer, '/teams/widgets/portal')).status).toBe(303);

		// Put it back so later assertions in this file see the domain they expect.
		await gw.teams.companies.setDomains(widgets.org_id, 'Acme', ['acme.test']);
		expect(await reads(val, 'widgets')).toBe('viewer');
	});

	it('refuses a domain already claimed by another company', async () => {
		const other = await makeTeam(stranger, 'Other co', 'other-co');
		expect(await gw.teams.companies.setDomains(other.org_id, 'Other', ['acme.test'])).toBe('taken');
		expect(await gw.teams.companies.domainsOf(other.org_id)).toEqual(['other.test']);
		expect(await gw.teams.companies.domainsOf(widgets.org_id)).toEqual(['acme.test']);
	});
});

describe('public email providers', () => {
	it('knows a public email provider, under any of its country domains, from a company’s own', async () => {
		const { isPublicMailDomain, emailDomains } = await import('../src/teams/company.js');
		for (const d of ['hotmail.co.uk', 'hotmail.com', 'outlook.com', 'live.co.uk', 'gmail.com', 'googlemail.com', 'yahoo.fr', 'yahoo.com.au', 'icloud.com', 'me.com', 'proton.me', 'protonmail.com', 'pm.me', 'aol.com', 'users.noreply.github.com']) {
			expect(isPublicMailDomain(d), d).toBe(true);
		}
		for (const d of ['acme.test', 'larkspur.co.uk', 'livenation.com', 'gmailify.io', 'outlook-partners.com', 'mesh.com']) expect(isPublicMailDomain(d), d).toBe(false);
		expect(emailDomains('Chris@Hotmail.co.uk, chris@acme.test, 12345+chris@users.noreply.github.com')).toEqual(['acme.test']);
	});

	it('never makes or joins a company from a personal address, nor lets one read a portal as a Viewer', async () => {
		const pat = await person('mail-pat', 'Pat', ['pat@hotmail.co.uk']);
		const sam = await person('mail-sam', 'Sam', ['sam@hotmail.co.uk']);
		const pats = await makeTeam(pat, 'Pat’s team', 'pats-team');
		const sams = await makeTeam(sam, 'Sam’s team', 'sams-team');
		expect(await gw.teams.companies.domainsOf(pats.org_id)).toEqual([]);
		expect(sams.org_id).not.toBe(pats.org_id);
		expect((await gw.teams.companies.get(pats.org_id))!.name).toBe('Pat’s team');
		expect(await reads(sam, 'pats-team')).toBe('not there');
		expect((await get(sam, '/teams/pats-team/portal')).status).toBe(404);
	});

	it('takes a public provider’s domain off a company made from one before, at start-up, and reads it as nobody’s', async () => {
		const lee = await person('mail-lee', 'Lee', ['lee@gmail.com']);
		const leeTeam = await makeTeam(lee, 'Lee’s team', 'lees-team');
		// As a gateway from before the refusal left it: the company named after, and slugged by, the domain.
		await gw.store.db.query('insert into org_domains (domain, org_id) values ($1,$2)', ['gmail.com', leeTeam.org_id]);
		await gw.store.db.query('insert into company_domains (domain, company_id) values ($1,$2)', ['gmail.com', leeTeam.org_id]);
		await gw.store.db.query("update organizations set name = 'gmail.com', slug = 'gmail.com' where id = $1", [leeTeam.org_id]);
		await gw.store.db.query("update companies set name = 'gmail.com' where id = $1", [leeTeam.org_id]);
		const other = await person('mail-gus', 'Gus', ['gus@gmail.com']);
		// Even before it is taken off, a personal address reads nothing through it.
		expect(await reads(other, 'lees-team')).toBe('not there');
		expect((await get(other, '/teams/lees-team/portal')).status).toBe(404);
		expect(await gw.teams.backfillCompanies()).toEqual([{ companyId: leeTeam.org_id, domain: 'gmail.com' }]);
		expect(await gw.teams.companies.domainsOf(leeTeam.org_id)).toEqual([]);
		expect((await gw.teams.companies.get(leeTeam.org_id))!.name).toBe('Lee’s team');
		expect((await gw.store.getOrg(leeTeam.org_id))!.slug).toMatch(/^org_[0-9a-f]{32}$/);
		// Nothing left to take off: a second start-up changes nothing.
		expect(await gw.teams.backfillCompanies()).toEqual([]);
	});
});
