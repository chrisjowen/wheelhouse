// Reviews between ships (docs/teams.md, "Reviews between ships"; protocol.md §6.12), end to end through
// the gateway and the stand-in Docket: a crew asks its team to review a PR; the dev portal decides who
// it is for (you own what it touches, or something of yours calls what it changes); members take,
// release and suggest reviews from their ship; the team's and the company's must-have steps are shown
// and checked against each PR's checks; and none of it reaches a company Viewer or anyone else.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import type { Computer } from '../src/connector/mate.js';
import { PortalError, portalPassage, portalRequestReview, portalReview, portalReviewAction, portalReviews, portalTeams } from '../src/connector/portal.js';
import { createGateway, type Gateway } from '../src/server.js';
import { paymentsRecord } from '../src/teams/demo.js';
import { TeamRecord } from '../src/teams/record.js';
import { checkPr, checkStep, mustHaves, whyFor, type PassageStep } from '../src/teams/reviews.js';
import type { Team } from '../src/teams/teams.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { connectShips, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let payments: Team;
const flows = new Map<string, Flow>();
const ships = new Map<string, Computer>();
const ids = new Map<string, string>();

const get = (login: string, path: string) => flows.get(login)!.browser.request(`${origin}${path}`);

async function person(login: string, emails = [`${login}@larkspur.test`]) {
	const f = newFlow(origin, loopbackLookup, login);
	(await github()).emails.set(login, emails);
	const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, login);
	flows.set(login, f);
	const user = (await gw.store.getUserByGithubId((await github()).users.get(login)!.id))!;
	ids.set(login, user.id);
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(user.id, `${login}-ship`, publicKeyB64u(key), 'darwin-arm64', '0.42.0');
	ships.set(login, { gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup });
}

const refused = async (p: Promise<unknown>) => {
	try {
		await p;
	} catch (err) {
		if (err instanceof PortalError) return err;
		throw err;
	}
	throw new Error('expected the gateway to refuse');
};

const pr412 = (checks: { name: string; state: string; detail?: string }[] = []) => ({
	writer: 'firstmate (claude-code)',
	pr: { repo: 'larkspur/payments-api', number: 412, url: 'https://git.example.net/larkspur/payments-api/pull/412', title: 'Require reason_code on POST /v2/refunds', summary: 'Refunds must say why.' },
	touches: ['api.refunds-create'],
	checks
});

type Board = { open: any[]; yours: any[]; done: any[]; counts: Record<string, number>; steps: any[] };
const board = async (login: string) => (await portalReviews(ships.get(login)!, 'payments')) as unknown as Board;
let review412: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	// Managed, as Fleetyard is: fleets are on beta, where the operator switches reviews on.
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local', WHC_DEPLOYMENT_MODE: 'managed' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	for (const login of ['dev-kapoor', 'priya-nair', 'marcus-bell', 'sofia-reyes', 'george-mwangi']) await person(login);
	await person('zed-outsider', ['zed@elsewhere.test']);
	const dev = (await gw.store.getUser(ids.get('dev-kapoor')!))!;
	payments = (await gw.teams.create('Payments squad', 'payments', dev, null)) as Team;
	for (const login of ['priya-nair', 'marcus-bell', 'sofia-reyes']) await gw.teams.store.addMember(payments.id, ids.get(login)!, 'member', dev.id);
	await connectShips(gw.store, [...ships.values()].map((s) => s.deviceId));
	await gw.teams.companies.setDomains(payments.org_id, 'Larkspur Market', ['larkspur.test']);
	gw.localDocket!.seed(payments.docket_db!, paymentsRecord());
	gw.teams.forget(payments.id);
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('a review request, checked', () => {
	it('takes a PR, what it touches and its checks, and refuses the whole request for any problem', () => {
		const ok = checkPr({ ...pr412([{ name: 'snyk-scan', state: 'passed' }, { name: 'SNYK-SCAN', state: 'failed' }]), touches: ['api.refunds-create', 'api.refunds-create'] });
		expect('pr' in ok && ok.pr).toMatchObject({ repo: 'larkspur/payments-api', number: 412, state: 'open', touches: ['api.refunds-create'], checks: [{ name: 'SNYK-SCAN', state: 'failed' }] });
		const bad = checkPr({ writer: '', pr: { repo: 'not a repo', number: 0, url: 'javascript:alert(1)', title: '' }, touches: ['nope'], checks: [{ name: 'ci', state: 'green' }] });
		expect('problems' in bad && bad.problems.map((p) => p.field)).toEqual(['writer', 'pr.repo', 'pr.number', 'pr.url', 'pr.title', 'touches[0]', 'checks[0].state']);
		const secret = checkPr({ ...pr412(), pr: { ...pr412().pr, summary: 'token ghp_0123456789abcdefghijABCDEFGHIJ0123' } });
		expect('problems' in secret && secret.problems.map((p) => p.field)).toEqual(['pr.summary']);
		expect(checkStep({ label: 'Security scan', check: '' })).toEqual({ error: expect.stringContaining('check') });
	});

	it('checks each must-have step against the check of its name, and holds merges only on blocking steps that have not passed', () => {
		const step = (label: string, check: string, blocks: boolean) => ({ id: label, label, check_name: check, blocks_merge: blocks, about: '' }) as PassageStep;
		const results = mustHaves([step('Security scan', 'snyk-scan', true), step('Contract', 'pact', true), step('Ticket', 'ticket', false)], [
			{ name: 'Snyk-Scan', state: 'passed' },
			{ name: 'ticket', state: 'failed' }
		]);
		expect(results.map((r) => [r.label, r.state])).toEqual([
			['Security scan', 'passed'],
			['Contract', 'not_reported'],
			['Ticket', 'failed']
		]);
	});
});

describe('who a PR is for', () => {
	const record = new TeamRecord(paymentsRecord().map((d) => ({ ...d, updatedAt: Date.now() })) as never);
	const who = (login: string) => record.get(`person.${login}`);

	it('reaches the owner of a consumer of the API it changes, with the evidence for the call', () => {
		const why = whyFor(record, { repo: 'larkspur/payments-api', touches: ['api.refunds-create'] }, who('priya-nair'));
		expect(why.map((w) => [w.kind, w.record.id, w.yours.id])).toEqual([['consumer', 'api.refunds-create', 'service.checkout-service']]);
		expect(why[0]!.evidence[0]).toMatchObject({ repository: 'checkout-service', path: 'src/main/kotlin/checkout/RefundsClient.kt' });
	});

	it('reaches whoever owns what it touches, its repository or a service living there', () => {
		expect(whyFor(record, { repo: 'larkspur/payments-api', touches: [] }, who('marcus-bell')).map((w) => [w.kind, w.record.id])).toEqual([['owner', 'service.payments-api']]);
		expect(whyFor(record, { repo: 'checkout-service', touches: ['api.refunds-create'] }, who('marcus-bell')).map((w) => [w.kind, w.record.id])).toEqual([['owner', 'api.refunds-create']]);
	});

	it('reaches no consumer through the repository alone, and nobody the dev portal doesn’t know', () => {
		expect(whyFor(record, { repo: 'larkspur/payments-api', touches: [] }, who('priya-nair'))).toEqual([]);
		expect(whyFor(record, { repo: 'larkspur/payments-api', touches: ['api.refunds-create'] }, undefined)).toEqual([]);
	});
});

describe('asking for a review', () => {
	it('is off until the team has reviews between ships', async () => {
		const err = await refused(portalRequestReview(ships.get('marcus-bell')!, 'payments', pr412()));
		expect([err.status, err.code]).toEqual([403, 'not_entitled']);
		await gw.entitlements.setOverride(payments.org_id, 'reviews', { state: 'on', limits: {}, reason: 'test', by: null });
		const list = (await portalTeams(ships.get('priya-nair')!)) as { teams: { slug: string; reviews: boolean }[] };
		expect(list.teams).toEqual([expect.objectContaining({ slug: 'payments', reviews: true })]);
	});

	it('opens one request per PR, kept by the ship that asked, and brings it up to date', async () => {
		const first = (await portalRequestReview(ships.get('marcus-bell')!, 'payments', pr412([{ name: 'tests', state: 'passed' }]))) as { opened: boolean; review: any };
		expect(first.opened).toBe(true);
		expect(first.review).toMatchObject({ pr: { repo: 'larkspur/payments-api', number: 412, state: 'open' }, author: { login: 'marcus-bell' }, askedBy: 'firstmate (claude-code)', forYou: false, you: { author: true } });
		review412 = first.review.id;
		const again = (await portalRequestReview(ships.get('marcus-bell')!, 'payments', pr412([{ name: 'tests', state: 'passed' }, { name: 'pact-can-i-deploy', state: 'failed', detail: 'checkout-service does not send reason_code' }]))) as { opened: boolean; review: any };
		expect([again.opened, again.review.id, again.review.checks.length]).toEqual([false, review412, 2]);
		const err = await refused(portalRequestReview(ships.get('sofia-reyes')!, 'payments', pr412()));
		expect([err.status, err.code]).toEqual([409, 'not_yours']);
		const audit = await gw.store.db.query<{ kind: string; detail: string }>("select kind, detail from audit where kind like 'team.review.%' order by id");
		expect(audit.map((a) => [a.kind, JSON.parse(a.detail).pr])).toEqual([['team.review.requested', 'larkspur/payments-api#412']]);
	});

	it('refuses a request with problems, writing nothing', async () => {
		const err = await refused(portalRequestReview(ships.get('marcus-bell')!, 'payments', { writer: 'firstmate (claude-code)', pr: { repo: 'payments-api', number: 9 }, touches: [], checks: [] }));
		expect([err.status, err.code]).toEqual([422, 'invalid_review']);
		expect(err.problems!.map((p) => p.field)).toEqual(['pr.url', 'pr.title']);
		expect(await gw.reviews.store.byPr(payments.id, 'payments-api', 9)).toBeUndefined();
	});
});

describe('the board', () => {
	it('puts a PR for you first, says why from the dev portal, and leaves it off its author’s waiting list', async () => {
		await portalRequestReview(ships.get('sofia-reyes')!, 'payments', {
			writer: 'crewmate (claude-code)',
			pr: { repo: 'larkspur/web-storefront', number: 988, url: 'https://git.example.net/larkspur/web-storefront/pull/988', title: 'Apple Pay button on checkout' },
			touches: ['service.web-storefront'],
			checks: []
		});
		const priya = await board('priya-nair');
		expect(priya.open.map((r) => [r.pr.number, r.forYou])).toEqual([
			[412, true],
			[988, false]
		]);
		const why = priya.open[0].why[0];
		expect(why).toMatchObject({ kind: 'consumer', record: { id: 'api.refunds-create', title: 'POST /v2/refunds' }, yours: { id: 'service.checkout-service' } });
		expect(why.record.fullPage).toBe(`${origin}/teams/payments/portal/apis/api.refunds-create`);
		expect(why.evidence[0]).toMatchObject({ source: 'codebase', confirmed: true });
		expect(priya.counts).toMatchObject({ waiting: 2, forYou: 1, reviewing: 0 });
		const marcus = await board('marcus-bell');
		expect(marcus.open.map((r) => r.pr.number)).toEqual([988]);
		expect(marcus.yours.map((r) => r.pr.number)).toEqual([412]);
	});

	it('shows the team’s must-have steps on each PR, checked by name, and which hold the merge', async () => {
		// The team's own steps, one per check: a second step reading the same check, in any case, is refused.
		for (const [label, check, blocksMerge] of [
			['Security scan', 'snyk-scan', true],
			['Consumer contract check', 'pact-can-i-deploy', true],
			['Change ticket', 'change-ticket', false]
		] as const) {
			const made = await gw.reviews.store.addStep(payments.id, { label, check, about: '', blocksMerge }, ids.get('dev-kapoor')!);
			expect(typeof made, label).toBe('object');
		}
		expect(await gw.reviews.store.addStep(payments.id, { label: 'Again', check: 'Snyk-Scan', about: '', blocksMerge: false }, ids.get('dev-kapoor')!)).toBe('taken');
		const { review } = (await portalReview(ships.get('priya-nair')!, 'payments', review412)) as { review: any };
		expect(review.mustHave.map((s: { label: string; state: string; blocksMerge: boolean }) => [s.label, s.state, s.blocksMerge])).toEqual([
			['Security scan', 'not_reported', true],
			['Consumer contract check', 'failed', true],
			['Change ticket', 'not_reported', false]
		]);
		expect([review.held, review.heldBy]).toEqual([true, ['Security scan', 'Consumer contract check']]);
		const steps = (await portalPassage(ships.get('priya-nair')!, 'payments')) as { steps: { label: string; check: string; blocksMerge: boolean }[] };
		expect(steps.steps.map((s) => [s.label, s.check, s.blocksMerge])).toEqual([
			['Security scan', 'snyk-scan', true],
			['Consumer contract check', 'pact-can-i-deploy', true],
			['Change ticket', 'change-ticket', false]
		]);
		// And the merge is no longer held once the ship reports the blocking checks passing.
		await portalRequestReview(ships.get('marcus-bell')!, 'payments', pr412([{ name: 'snyk-scan', state: 'passed' }, { name: 'pact-can-i-deploy', state: 'passed' }]));
		const after = (await portalReview(ships.get('priya-nair')!, 'payments', review412)) as { review: any };
		expect([after.review.held, after.review.heldBy]).toEqual([false, []]);
		await portalRequestReview(ships.get('marcus-bell')!, 'payments', pr412([{ name: 'snyk-scan', state: 'passed' }, { name: 'pact-can-i-deploy', state: 'failed' }]));
	});
});

describe('company must-have steps', () => {
	let dataPlatform: Team;

	it('a company step shows on every one of the company’s teams, ahead of the team’s own', async () => {
		const priya = (await gw.store.getUser(ids.get('priya-nair')!))!;
		dataPlatform = (await gw.teams.create('Data platform', 'data-platform', priya, null)) as Team;
		expect(dataPlatform.org_id).toBe(payments.org_id);

		const added = await gw.reviews.store.addCompanyStep(payments.org_id, { label: 'Org security review', check: 'org-security-review', about: 'Every repository the company owns.', blocksMerge: true }, ids.get('dev-kapoor')!);
		if (typeof added === 'string') throw new Error(`unexpected: ${added}`);
		const companySteps = await gw.reviews.store.companySteps(payments.org_id);
		expect(companySteps.map((s) => [s.label, s.check_name, s.blocks_merge, s.team_id])).toEqual([['Org security review', 'org-security-review', true, null]]);

		// It shows on both teams' passages and PRs, tagged as a company step.
		for (const slug of ['payments', 'data-platform']) {
			const steps = (await portalPassage(ships.get('priya-nair')!, slug)) as { steps: { label: string; scope: string }[] };
			expect(steps.steps).toContainEqual(expect.objectContaining({ label: 'Org security review', scope: 'company' }));
		}
		const payPassage = (await portalPassage(ships.get('priya-nair')!, 'payments')) as { steps: { label: string }[] };
		expect(payPassage.steps.map((s) => s.label)).toEqual(['Org security review', 'Security scan', 'Consumer contract check', 'Change ticket']);
		const review = (await portalReview(ships.get('priya-nair')!, 'payments', review412)) as { review: any };
		expect(review.review.mustHave).toContainEqual(expect.objectContaining({ label: 'Org security review', scope: 'company' }));

		// Taken off again, it leaves the passage, and the team's own steps are untouched.
		await gw.reviews.store.removeCompanyStep(payments.org_id, added.id);
		const after = (await portalPassage(ships.get('priya-nair')!, 'data-platform')) as { steps: unknown[] };
		expect(after.steps).toEqual([]);
		expect((await gw.reviews.store.teamSteps(payments.id)).map((s) => s.check_name)).toEqual(['snyk-scan', 'pact-can-i-deploy', 'change-ticket']);
	});
});

describe('taking a review', () => {
	it('lets a teammate take it, with their crew doing a first pass, and say where they are; never its author', async () => {
		const own = await refused(portalReviewAction(ships.get('marcus-bell')!, 'payments', review412, 'take', { mode: 'crew' }));
		expect([own.status, own.code]).toEqual([403, 'own_pr']);
		const taken = (await portalReviewAction(ships.get('priya-nair')!, 'payments', review412, 'take', { mode: 'crew' })) as { review: any };
		expect(taken.review.you.reviewing).toEqual({ mode: 'crew', state: 'reviewing' });
		expect(taken.review.reviewers).toEqual([expect.objectContaining({ login: 'priya-nair', mode: 'crew', state: 'reviewing', you: true })]);
		await portalReviewAction(ships.get('priya-nair')!, 'payments', review412, 'state', { state: 'first_pass' });
		const marcus = await board('marcus-bell');
		expect(marcus.yours[0].reviewers).toEqual([expect.objectContaining({ login: 'priya-nair', state: 'first_pass', you: false })]);
		const bad = await refused(portalReviewAction(ships.get('sofia-reyes')!, 'payments', review412, 'state', { state: 'approved' }));
		expect([bad.status, bad.code]).toEqual([409, 'not_reviewing']);
		// Approved on GitHub by Priya: it leaves their waiting list for Done.
		await portalReviewAction(ships.get('priya-nair')!, 'payments', review412, 'state', { state: 'approved' });
		const priya = await board('priya-nair');
		expect(priya.open.map((r) => r.pr.number)).toEqual([988]);
		expect(priya.done.map((r) => r.pr.number)).toEqual([412]);
		await portalReviewAction(ships.get('priya-nair')!, 'payments', review412, 'release');
		expect((await board('priya-nair')).open.map((r) => r.pr.number)).toEqual([412, 988]);
		const kinds = (await gw.store.db.query<{ kind: string }>("select kind from audit where kind like 'team.review.%' order by id")).map((a) => a.kind);
		expect(kinds).toEqual(expect.arrayContaining(['team.review.taken', 'team.review.state', 'team.review.released']));
	});

	it('lets anyone on the team suggest someone else, who then sees it as for them', async () => {
		await portalReviewAction(ships.get('marcus-bell')!, 'payments', review412, 'suggest', { login: '@Sofia-Reyes', note: 'You know the refund modal.' });
		const sofia = await board('sofia-reyes');
		const item = sofia.open.find((r) => r.pr.number === 412);
		expect(item).toMatchObject({ forYou: true, you: { suggestedBy: { login: 'marcus-bell', note: 'You know the refund modal.' } } });
		for (const [login, status, code] of [
			['marcus-bell', 409, 'own_pr'],
			['george-mwangi', 404, 'not_a_member'],
			['priya-nair', 400, 'bad_request']
		] as const) {
			const err = await refused(portalReviewAction(ships.get('priya-nair')!, 'payments', review412, 'suggest', { login }));
			expect([err.status, err.code], login).toEqual([status, code]);
		}
		// Taking it answers the suggestion.
		await portalReviewAction(ships.get('sofia-reyes')!, 'payments', review412, 'take', { mode: 'myself' });
		const r = (await portalReview(ships.get('sofia-reyes')!, 'payments', review412)) as { review: any };
		expect([r.review.suggested, r.review.you.reviewing]).toEqual([[], { mode: 'myself', state: 'reviewing' }]);
	});

	it('moves a merged PR to Done and refuses taking it', async () => {
		await portalRequestReview(ships.get('sofia-reyes')!, 'payments', {
			writer: 'crewmate (claude-code)',
			pr: { repo: 'larkspur/web-storefront', number: 988, url: 'https://git.example.net/larkspur/web-storefront/pull/988', title: 'Apple Pay button on checkout', state: 'merged' },
			touches: ['service.web-storefront'],
			checks: []
		});
		const priya = await board('priya-nair');
		expect(priya.open.map((r) => r.pr.number)).toEqual([412]);
		expect(priya.done.map((r) => [r.pr.number, r.pr.state])).toEqual([[988, 'merged']]);
		const id = priya.done[0].id;
		const err = await refused(portalReviewAction(ships.get('priya-nair')!, 'payments', id, 'take', { mode: 'crew' }));
		expect([err.status, err.code]).toEqual([409, 'closed']);
	});
});

describe('who can see reviews', () => {
	it('answers members only: a company Viewer is refused, and anyone else finds no team', async () => {
		const viewer = await refused(portalReviews(ships.get('george-mwangi')!, 'payments'));
		expect([viewer.status, viewer.code]).toEqual([403, 'members_only']);
		const outsider = await refused(portalReviews(ships.get('zed-outsider')!, 'payments'));
		expect([outsider.status, outsider.code]).toEqual([404, 'not_found']);
		// Fleetyard has no Reviews pages now: their address takes whoever could open the team to its
		// fleet's comms (a Viewer outside the fleet, home), and to anyone else the team isn't there.
		const fleet = (await gw.store.getOrg(payments.org_id))!;
		const member = await get('priya-nair', '/teams/payments/reviews');
		expect([member.status, member.location]).toEqual([303, `${origin}/fleets/${fleet.slug}`]);
		const viewerPage = await get('george-mwangi', '/teams/payments/reviews');
		expect([viewerPage.status, viewerPage.location]).toEqual([303, `${origin}/`]);
		expect((await get('zed-outsider', '/teams/payments/reviews')).status).toBe(404);
	});

	it('refuses a review id from another team', async () => {
		const zed = (await gw.store.getUser(ids.get('zed-outsider')!))!;
		const other = (await gw.teams.create('Elsewhere', 'elsewhere', zed, null)) as Team;
		const r = await gw.reviews.store.upsert(other.id, zed.id, null, checkPr(pr412()).pr as never);
		if (r === 'not_yours') throw new Error('unexpected');
		const err = await refused(portalReview(ships.get('priya-nair')!, 'payments', r.review.id));
		expect([err.status, err.code]).toEqual([404, 'not_found']);
	});
});
