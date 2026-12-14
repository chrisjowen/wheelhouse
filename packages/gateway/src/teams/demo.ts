// The demo (WHC_DEMO=1, a loopback preview only): made-up people at a made-up company, Larkspur
// Market, two teams, and the Payments squad's Docket filled in as its crews would have filed it.
// Every name, service and host here is invented; hosts are under the reserved .test domain.
import crypto from 'node:crypto';
import { stringify } from 'yaml';
import { CloudPolicies } from '../cloud-policy.js';
import type { Entitlements } from '../entitlements/service.js';
import type { Store, User } from '../store.js';
import type { LocalDocket } from './docket-local.js';
import { checkFacts, type EvidenceIn } from './facts.js';
import type { Reviews } from './review-board.js';
import type { CheckState, PrState } from './reviews.js';
import type { Teams } from './service.js';
import type { Team } from './teams.js';

export interface DemoPerson {
	login: string;
	name: string;
	/** What they are on, for the demo sign-in page. */
	about: string;
	/** Their verified email, when it isn't at Larkspur Market. */
	email?: string;
}

export const DEMO_PEOPLE: DemoPerson[] = [
	{ login: 'dev-kapoor', name: 'Dev Kapoor', about: 'Engineering lead. Owns the Payments squad team.' },
	{ login: 'tom-okafor', name: 'Tom Okafor', about: 'Platform. Admin on Payments, owner of Data platform.' },
	{ login: 'priya-nair', name: 'Priya Nair', about: 'Owns checkout-service. Member of Payments only.' },
	{ login: 'marcus-bell', name: 'Marcus Bell', about: 'Owns payments-api and refunds-worker. Member of Payments.' },
	{ login: 'sofia-reyes', name: 'Sofia Reyes', about: 'Web storefront. Member of Payments.' },
	{ login: 'hannah-lee', name: 'Hannah Lee', about: 'Joined Monday, on no team yet: try the invite link.' },
	{ login: 'george-mwangi', name: 'George Mwangi', about: 'At Larkspur Market, on no team: a Viewer of every team’s dev portal.' },
	{ login: 'sam-rivera', name: 'Sam Rivera', about: 'New here, in no fleet yet, with an invite to Larkspur Market waiting.', email: 'sam@rivera.test' }
];

export interface Demo {
	/** The demo people's user ids, by login: the only accounts the demo sign-in reaches. */
	users: Map<string, User>;
	/** A link invite to the Payments squad, for trying joining. */
	inviteLink: string;
	/** Larkspur Market's fleet. */
	fleetId: string;
}

const day = 86_400_000;

/**
 * Fleetyard v1's demo (WHC_CONSOLE=v1, docs/design.md, "Fleetyard v1"): Dev Kapoor is an admin, to try
 * Admin's feature switches. The comms demo already gave the demo people their computers.
 */
export async function seedV1Demo(store: Store, demo: Demo): Promise<void> {
	await store.db.query('update users set is_admin = true where id = $1', [demo.users.get('dev-kapoor')!.id]);
}

/**
 * Makes (or finds) the demo people and teams and fills the Payments squad's Docket: most of it as
 * crews filed it before, and the rest filed now through Fleetyard's own push path, as crews do.
 */
export async function seedDemo(store: Store, teams: Teams, reviews: Reviews, docket: LocalDocket, entitlements: Entitlements, origin: string): Promise<Demo> {
	const users = new Map<string, User>();
	for (const [i, p] of DEMO_PEOPLE.entries()) {
		const githubId = 970_000_000 + i;
		let user = await store.getUserByGithubId(githubId);
		if (!user) {
			user = await store.createUser(p.name, false);
			await store.linkGithub(user.id, { id: githubId, login: p.login }, '');
		}
		// A verified email at Larkspur Market's domain, as GitHub would report at sign-in: what makes
		// everyone here, including George who is on no team, a Viewer of each other's dev portals.
		await store.setEmails(user.id, [p.email ?? `${p.login}@larkspur.test`]);
		users.set(p.login, (await store.getUser(user.id))!);
	}
	const id = (login: string) => users.get(login)!.id;

	const payments = await demoTeam(teams, 'payments', 'Payments squad', users.get('dev-kapoor')!, [
		['tom-okafor', 'admin'],
		['priya-nair', 'member'],
		['marcus-bell', 'member'],
		['sofia-reyes', 'member']
	].map(([l, r]) => [id(l!), r as 'admin' | 'member']));
	const data = await demoTeam(teams, 'data-platform', 'Data platform', users.get('tom-okafor')!, [[id('dev-kapoor'), 'member']]);
	// Both teams share one company (same domain): name it properly rather than leaving it as the
	// domain CompanyStore.resolve names a brand-new company after.
	await teams.companies.setDomains(payments.org_id, 'Larkspur Market', ['larkspur.test']);

	// Docket Cloud keeps its documents; the stand-in starts empty each run, so the demo files them again.
	if (payments.docket_db) docket.seed(payments.docket_db, paymentsRecord());
	if (data.docket_db) docket.seed(data.docket_db, dataRecord());
	teams.forget(payments.id);
	teams.forget(data.id);
	// Larkspur's crews may file (the operator's say on a beta fleet), and some just did.
	await entitlements.setOverride(payments.org_id, 'knowledge.write', { state: 'on', limits: {}, reason: 'The demo company files through its crews.', by: null });
	if (payments.docket_db) for (const push of paymentsPushes()) await filePush(teams, payments, push);
	// And its ships ask each other for reviews (the operator's say again), held to its must-have steps.
	await entitlements.setOverride(payments.org_id, 'reviews', { state: 'on', limits: {}, reason: 'The demo company reviews between its ships.', by: null });
	await seedReviews(reviews, payments, id);

	await seedMachines(store, id, payments.org_id);
	await seedCloud(store, entitlements, id, payments.org_id);

	// Sam, new and in no fleet, has an invite to Larkspur Market waiting by email (fleets first: /join).
	const sam = DEMO_PEOPLE.find((p) => p.login === 'sam-rivera')!;
	if (!(await teams.store.liveInvites(payments.id)).some((i) => i.address === sam.email)) {
		await teams.store.createInvite(payments.id, { role: 'member', kind: 'person', address: sam.email, createdBy: id('dev-kapoor') });
	}
	const { token } = await teams.store.createInvite(payments.id, { role: 'member', kind: 'link', createdBy: id('dev-kapoor') });
	return { users, inviteLink: `${origin}/teams/join/${token}`, fleetId: payments.org_id };
}

/**
 * Machines the demo people paired (docs/design.md, "Machines as grants"), once: Larkspur Market's
 * Firstmates lists them, Dev's computer with its Firstmate link as one; Tom's desktop is out of the
 * fleet, for connecting from Firstmates or Your machines. None is connected, so each shows offline.
 */
async function seedMachines(store: Store, id: (login: string) => string, fleetId: string): Promise<void> {
	const machines: [string, string, string][] = [
		['dev-kapoor', 'dev-mbp', 'darwin-arm64'],
		['dev-kapoor', 'dev-mbp (Firstmate)', 'darwin-arm64'],
		['tom-okafor', 'tom-laptop', 'linux-x64'],
		['tom-okafor', 'tom-desktop', 'linux-x64'],
		['priya-nair', 'priya-thinkpad', 'linux-x64'],
		['marcus-bell', 'marcus-studio', 'darwin-arm64'],
		['sofia-reyes', 'sofia-air', 'darwin-arm64']
	];
	for (const [login, name, platform] of machines) {
		if ((await store.listDevices(id(login))).some((d) => d.name === name)) continue;
		const key = crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
		const device = await store.addHostedDevice(id(login), name, key, platform, '0.53.0');
		if (name === 'tom-desktop') await store.grants.remove(fleetId, [device.id], id(login));
	}
}

/**
 * Larkspur's cloud machines, once (docs/hosted.md, "Ephemeral machines"): its cloud policy is on for
 * everyone with a $200 cap, Dev may launch second mates (the operator's say on beta), and Dev has two
 * launched for the fleet from Wheelhouse, one ephemeral and running, one kept and stopped. Neither has
 * an instance, so nothing is ever provisioned for them.
 */
async function seedCloud(store: Store, entitlements: Entitlements, id: (login: string) => string, fleetId: string): Promise<void> {
	const dev = id('dev-kapoor');
	const policies = new CloudPolicies(store.db, () => store.now());
	if (!(await policies.of({ id: fleetId, kind: 'company' })).saved) await policies.set(fleetId, { enabled: true, who: 'everyone', capCents: 20_000, ephemeralDefault: true }, dev);
	await entitlements.setOverride((await store.personalOrg(dev)).id, 'cloud_second_mates', { state: 'on', limits: {}, reason: 'The demo company tries cloud second mates.', by: null });
	const have = new Set((await store.listHosted(dev)).map((m) => m.name));
	const now = store.now();
	const machines: [string, string, boolean, 'running' | 'stopped'][] = [
		['night-shift', 'small', true, 'running'],
		['docs-mate', 'medium', false, 'stopped']
	];
	for (const [name, size, ephemeral, state] of machines) {
		if (have.has(name)) continue;
		const m = await store.createHosted({ user_id: dev, name, size, region: 'us-east-1', plan: 'auto', crew: 'room', provisioner: 'demo' });
		await store.updateHosted(m.id, { state, state_at: now, ephemeral, launched_for: fleetId, running_since: state === 'running' ? now - 3 * 3_600_000 : null, active_at: now, stop_reason: state === 'stopped' ? 'idle' : null });
	}
}

async function demoTeam(teams: Teams, slug: string, name: string, owner: User, members: [string, 'admin' | 'member'][]): Promise<Team> {
	let team = await teams.store.bySlug(slug);
	if (!team) {
		// Made once, so far under anyone's quota that it needs none.
		const made = await teams.create(name, slug, owner, null);
		if (typeof made === 'string') throw new Error(`demo team ${slug}: ${made}`);
		team = made;
	} else {
		// The stand-in forgot its databases when it last stopped: make this team's again.
		await teams.provision(team);
		team = (await teams.store.get(team.id))!;
	}
	for (const [userId, role] of members) await teams.store.addMember(team.id, userId, role, owner.id);
	return team;
}

// ---- the Payments squad's record ----

interface Obs {
	source: string;
	by: string;
	for?: string;
	at: number;
	repository?: string;
	path?: string;
	lines?: string;
	commit?: string;
	sourceRef?: string;
	urls?: string[];
	note?: string;
}

const now = Date.now();
const ago = (days: number, hours = 0) => now - days * day - hours * 3_600_000;
const session = () => `sess_${crypto.randomBytes(6).toString('hex')}`;

/** Evidence as Docket stamps it on a crew's write: who wrote it (observedBy), for whom (principal), when. */
function ev(o: Obs) {
	const e: Record<string, unknown> = { source: o.source };
	if (o.sourceRef) e.sourceRef = o.sourceRef;
	for (const k of ['repository', 'path', 'lines', 'commit'] as const) if (o[k]) e[k] = o[k];
	if (o.urls) e.urls = o.urls;
	if (o.note) e.note = o.note;
	e.observedAt = new Date(o.at).toISOString();
	e.observedBy = o.by;
	if (o.for) e.principal = o.for;
	e.session = session();
	return e;
}

/** Crews, as their MCP clients name themselves to Docket, and the people they act for. */
const MARCUS = { by: 'firstmate (claude-code)', for: 'marcus-bell' };
const PRIYA = { by: 'firstmate (codex)', for: 'priya-nair' };
const SOFIA = { by: 'crewmate (claude-code)', for: 'sofia-reyes' };
const TOM = { by: 'firstmate (claude-code)', for: 'tom-okafor' };
const DEV = { by: 'dev-kapoor', for: 'dev-kapoor' };

interface Doc {
	id: string;
	type: string;
	title: string;
	attributes?: Record<string, unknown>;
	links?: { rel: string; target: string; evidence?: Record<string, unknown>[] }[];
	evidence?: Record<string, unknown>[];
	body?: string;
	at?: number;
}

function file(d: Doc): { path: string; raw: string; at?: number } {
	const fm: Record<string, unknown> = { id: d.id, type: d.type, title: d.title };
	if (d.attributes) fm.attributes = d.attributes;
	if (d.links?.length) fm.links = d.links.map((l) => (l.evidence?.length ? l : { rel: l.rel, target: l.target }));
	if (d.evidence?.length) fm.evidence = d.evidence;
	const [type, name] = d.id.split('.', 2);
	return { path: `.docket/resources/${type}/${name}.md`, raw: `---\n${stringify(fm, { lineWidth: 0 })}---\n\n${d.body ?? ''}\n`, at: d.at };
}

const REPO = 'https://git.larkspur.test/payments';

/** The Payments squad's documents, as crews filed them (also used by the tests). */
export function paymentsRecord() {
	const docs: Doc[] = [
		// People and the team
		{ id: 'team.payments', type: 'team', title: 'Payments squad', attributes: { channel: '#payments-squad' }, evidence: [ev({ source: 'person', ...DEV, at: ago(30) })], body: 'Takes the money: checkout, payments, refunds and the ledger.' },
		...(
			[
				['priya-nair', 'Priya Nair', 'Engineer, checkout'],
				['marcus-bell', 'Marcus Bell', 'Engineer, payments core'],
				['sofia-reyes', 'Sofia Reyes', 'Engineer, web storefront'],
				['tom-okafor', 'Tom Okafor', 'Platform engineer'],
				['dev-kapoor', 'Dev Kapoor', 'Engineering lead'],
				['hannah-lee', 'Hannah Lee', 'Engineer (new)']
			] as const
		).map(([login, name, role]) => ({
			id: `person.${login}`,
			type: 'person',
			title: name,
			attributes: { github: login, role },
			links: [{ rel: 'member_of', target: 'team.payments', evidence: [ev({ source: 'person', ...DEV, at: ago(29) })] }],
			evidence: [ev({ source: 'person', ...DEV, at: ago(29) })]
		})),

		// Services
		{
			id: 'service.payments-api',
			type: 'service',
			title: 'payments-api',
			attributes: { language: 'TypeScript', lifecycle: 'active', tier: 'critical', auth: 'OAuth 2 client credentials from the platform identity service; callers need payments:write to take or refund money, payments:read to look' },
			links: [
				{ rel: 'owned_by', target: 'person.marcus-bell', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: '.github/CODEOWNERS', lines: '1-3', commit: '9f3c2ab', at: ago(1, 3) })] },
				{ rel: 'owned_by', target: 'team.payments', evidence: [ev({ source: 'person', ...DEV, at: ago(28) })] },
				{ rel: 'lives_in', target: 'repository.payments-api', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'package.json', lines: '2', commit: '9f3c2ab', at: ago(1, 3) })] },
				{ rel: 'exposes', target: 'api.payments-create', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'src/routes/payments.ts', lines: '18-64', commit: '9f3c2ab', at: ago(1, 3) })] },
				{ rel: 'exposes', target: 'api.payments-get', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'src/routes/payments.ts', lines: '66-90', at: ago(12) })] },
				{ rel: 'exposes', target: 'api.refunds-create', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'src/routes/refunds.ts', lines: '12-58', commit: '9f3c2ab', at: ago(1, 3) })] },
				{ rel: 'calls', target: 'service.ledger-service', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'src/ledger/client.ts', lines: '1-40', commit: '9f3c2ab', at: ago(1, 3) }), ev({ source: 'runtime', ...TOM, sourceRef: 'larkspur-prod', note: 'Seen in the service mesh: about 40 requests a second at peak.', at: ago(6) })] },
				{ rel: 'depends_on', target: 'datastore.payments-db', evidence: [ev({ source: 'manifest', ...MARCUS, path: 'deploy/helm/values.yaml', lines: '30-41', at: ago(12) })] },
				{ rel: 'depends_on', target: 'library.money', evidence: [ev({ source: 'manifest', ...MARCUS, path: 'package.json', lines: '21', at: ago(12) })] }
			],
			evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'README.md', lines: '1-30', at: ago(12) }), ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'src/auth/scopes.ts', lines: '4-22', commit: 'c81d40e', at: ago(4) }), ev({ source: 'person', ...DEV, at: ago(28) })],
			body: 'Takes payments and refunds for every Larkspur order. Card details never reach it: the storefront tokenises them with the card processor, and payments-api only ever sees the token.\n\nRefunds are queued for refunds-worker, which settles them with the processor and writes them to the ledger.'
		},
		{
			id: 'service.refunds-worker',
			type: 'service',
			title: 'refunds-worker',
			attributes: { language: 'Go', lifecycle: 'active', tier: 'standard', auth: 'No inbound API; reads the refunds queue with its own service account' },
			links: [
				{ rel: 'owned_by', target: 'person.marcus-bell', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'refunds-worker', path: '.github/CODEOWNERS', lines: '1', at: ago(10) })] },
				{ rel: 'lives_in', target: 'repository.refunds-worker', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'refunds-worker', path: 'go.mod', lines: '1', at: ago(10) })] },
				{ rel: 'depends_on', target: 'datastore.refunds-queue', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'refunds-worker', path: 'internal/queue/consumer.go', lines: '15-48', at: ago(10) })] },
				{ rel: 'calls', target: 'service.ledger-service', evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'refunds-worker', path: 'internal/ledger/post.go', lines: '9-37', at: ago(10) })] }
			],
			evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'refunds-worker', path: 'README.md', lines: '1-18', at: ago(10) })],
			body: 'Settles refunds with the card processor, one at a time, retrying with backoff, and posts each to the ledger.'
		},
		{
			id: 'service.checkout-service',
			type: 'service',
			title: 'checkout-service',
			attributes: { language: 'Kotlin', lifecycle: 'active', tier: 'critical', auth: 'The storefront session token at the edge; mutual TLS inside the cluster' },
			links: [
				{ rel: 'owned_by', target: 'person.priya-nair', evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: '.github/CODEOWNERS', lines: '1-2', at: ago(9) })] },
				{ rel: 'owned_by', target: 'team.payments', evidence: [ev({ source: 'person', ...DEV, at: ago(28) })] },
				{ rel: 'lives_in', target: 'repository.checkout-service', evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: 'settings.gradle.kts', lines: '1', at: ago(9) })] },
				{ rel: 'calls', target: 'api.payments-create', evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: 'src/main/kotlin/checkout/PaymentsClient.kt', lines: '22-61', commit: '4be7a19', at: ago(2) })] },
				{ rel: 'calls', target: 'api.refunds-create', evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: 'src/main/kotlin/checkout/RefundsClient.kt', lines: '14-52', commit: '4be7a19', note: 'Sends amount and payment_id; no reason_code yet.', at: ago(2) })] },
				{ rel: 'calls', target: 'service.payments-api', evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: 'src/main/kotlin/checkout/PaymentsClient.kt', lines: '1-20', at: ago(9) })] },
				{ rel: 'depends_on', target: 'library.money', evidence: [ev({ source: 'manifest', ...PRIYA, path: 'build.gradle.kts', lines: '40', at: ago(9) })] }
			],
			evidence: [ev({ source: 'codebase', ...PRIYA, repository: 'checkout-service', path: 'README.md', lines: '1-25', commit: '4be7a19', at: ago(2) })],
			body: 'Turns a basket into an order: prices it, applies coupons and asks payments-api to take the money.'
		},
		{
			id: 'service.ledger-service',
			type: 'service',
			title: 'ledger-service',
			attributes: { language: 'Go', lifecycle: 'active', tier: 'critical', auth: 'Mutual TLS; only payments-api and refunds-worker are allowed' },
			links: [
				{ rel: 'owned_by', target: 'team.payments', evidence: [ev({ source: 'person', ...DEV, at: ago(28) })] },
				{ rel: 'lives_in', target: 'repository.ledger', evidence: [ev({ source: 'codebase', ...TOM, repository: 'ledger', path: 'go.mod', lines: '1', at: ago(15) })] },
				{ rel: 'depends_on', target: 'datastore.ledger-db', evidence: [ev({ source: 'manifest', ...TOM, path: 'deploy/helm/values.yaml', lines: '12-20', at: ago(15) })] }
			],
			evidence: [ev({ source: 'codebase', ...TOM, repository: 'ledger', path: 'README.md', lines: '1-12', at: ago(15) })],
			body: 'Double-entry record of every movement of money. Append only.'
		},
		{
			id: 'service.web-storefront',
			type: 'service',
			title: 'web-storefront',
			attributes: { language: 'TypeScript', lifecycle: 'active', tier: 'critical' },
			links: [
				{ rel: 'owned_by', target: 'person.sofia-reyes', evidence: [ev({ source: 'codebase', ...SOFIA, repository: 'web-storefront', path: '.github/CODEOWNERS', lines: '4', at: ago(3) })] },
				{ rel: 'lives_in', target: 'repository.web-storefront', evidence: [ev({ source: 'codebase', ...SOFIA, repository: 'web-storefront', path: 'package.json', lines: '2', at: ago(3) })] },
				{ rel: 'calls', target: 'service.checkout-service', evidence: [ev({ source: 'codebase', ...SOFIA, repository: 'web-storefront', path: 'src/lib/checkout.ts', lines: '8-44', at: ago(3) })] }
			],
			evidence: [ev({ source: 'codebase', ...SOFIA, repository: 'web-storefront', path: 'README.md', lines: '1-20', at: ago(3) })],
			body: 'The shop customers use. Its checkout pages call checkout-service.'
		},

		// APIs
		{
			id: 'api.payments-create',
			type: 'api',
			title: 'POST /v2/payments',
			attributes: { kind: 'rest', method: 'POST', path: '/v2/payments', auth: 'payments:write' },
			links: [{ rel: 'owned_by', target: 'person.marcus-bell' }],
			evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'openapi/payments.yaml', lines: '40-118', at: ago(12) })],
			body: 'Takes a payment for an order from a card token. Idempotent on the Idempotency-Key header.'
		},
		{
			id: 'api.payments-get',
			type: 'api',
			title: 'GET /v2/payments/{id}',
			attributes: { kind: 'rest', method: 'GET', path: '/v2/payments/{id}', auth: 'payments:read' },
			evidence: [ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'openapi/payments.yaml', lines: '120-160', at: ago(12) })],
			body: 'A payment and its refunds.'
		},
		{
			id: 'api.refunds-create',
			type: 'api',
			title: 'POST /v2/refunds',
			attributes: { kind: 'rest', method: 'POST', path: '/v2/refunds', auth: 'payments:write' },
			links: [{ rel: 'owned_by', target: 'person.marcus-bell' }],
			evidence: [
				ev({ source: 'codebase', ...MARCUS, repository: 'payments-api', path: 'openapi/payments.yaml', lines: '212-240', commit: '9f3c2ab', note: 'reason_code is now required (payments-api#412).', at: ago(1, 3) })
			],
			body: 'Refunds all or part of a payment. From payments-api#412 the body must carry a `reason_code`; checkout-service does not send one yet.'
		},

		// Repositories
		...(
			[
				['payments-api', 'TypeScript', MARCUS, 12],
				['refunds-worker', 'Go', MARCUS, 10],
				['checkout-service', 'Kotlin', PRIYA, 9],
				['ledger', 'Go', TOM, 15],
				['web-storefront', 'TypeScript', SOFIA, 3]
			] as const
		).map(([name, language, who, days]) => ({
			id: `repository.${name}`,
			type: 'repository',
			title: name,
			attributes: { url: `${REPO}/${name}`, defaultBranch: 'main', language, visibility: 'internal' },
			links: [{ rel: 'owned_by', target: 'team.payments', evidence: [ev({ source: 'codebase', ...who, repository: name, path: '.github/CODEOWNERS', lines: '1', at: ago(days) })] }],
			evidence: [ev({ source: 'codebase', ...who, repository: name, path: 'README.md', at: ago(days) })]
		})),

		// Library and datastores
		{
			id: 'library.money',
			type: 'library',
			title: '@larkspur/money',
			attributes: { language: 'TypeScript', package: '@larkspur/money' },
			links: [{ rel: 'owned_by', target: 'team.payments' }],
			evidence: [ev({ source: 'manifest', ...MARCUS, path: 'packages/money/package.json', lines: '1-12', at: ago(20) })],
			body: 'Amounts in minor units, currencies and rounding, shared by every service that handles money.'
		},
		{ id: 'datastore.payments-db', type: 'datastore', title: 'payments-db', attributes: { engine: 'PostgreSQL 16' }, links: [{ rel: 'owned_by', target: 'team.payments' }], evidence: [ev({ source: 'manifest', ...MARCUS, path: 'deploy/terraform/rds.tf', lines: '1-38', at: ago(12) })] },
		{ id: 'datastore.ledger-db', type: 'datastore', title: 'ledger-db', attributes: { engine: 'PostgreSQL 16' }, links: [{ rel: 'owned_by', target: 'team.payments' }], evidence: [ev({ source: 'manifest', ...TOM, path: 'deploy/terraform/rds.tf', lines: '40-70', at: ago(15) })] },
		{ id: 'datastore.refunds-queue', type: 'datastore', title: 'refunds-queue', attributes: { engine: 'SQS (FIFO)' }, evidence: [ev({ source: 'manifest', ...MARCUS, path: 'deploy/terraform/sqs.tf', lines: '1-20', at: ago(10) })] },

		// Environments
		{ id: 'environment.staging', type: 'environment', title: 'Staging', attributes: { environmentType: 'staging', region: 'eu-west-2', cluster: 'larkspur-staging' }, evidence: [ev({ source: 'runtime', ...TOM, sourceRef: 'larkspur-staging', at: ago(20) })] },
		{ id: 'environment.production', type: 'environment', title: 'Production', attributes: { environmentType: 'production', region: 'eu-west-2', cluster: 'larkspur-prod' }, evidence: [ev({ source: 'runtime', ...TOM, sourceRef: 'larkspur-prod', at: ago(20) })] },

		// Deployments
		...deployment('payments-api', 'staging', MARCUS, { replicas: 2, envVars: ['DATABASE_URL', 'LEDGER_URL', 'IDENTITY_ISSUER', 'LOG_LEVEL'], secrets: ['payments-db-credentials', 'ledger-client-cert'] }),
		...deployment('payments-api', 'production', MARCUS, { replicas: 6, envVars: ['DATABASE_URL', 'LEDGER_URL', 'IDENTITY_ISSUER', 'LOG_LEVEL'], secrets: ['payments-db-credentials', 'ledger-client-cert', 'processor-api-key'] }),
		...deployment('checkout-service', 'staging', PRIYA, { replicas: 2, envVars: ['PAYMENTS_URL', 'COUPONS_URL'], secrets: ['payments-client-secret'] }),
		...deployment('checkout-service', 'production', PRIYA, { replicas: 8, envVars: ['PAYMENTS_URL', 'COUPONS_URL'], secrets: ['payments-client-secret'] }),
		...deployment('refunds-worker', 'production', MARCUS, { replicas: 2, envVars: ['QUEUE_URL', 'LEDGER_URL'], secrets: ['processor-api-key', 'ledger-client-cert'], noApi: true }),
		...deployment('ledger-service', 'production', TOM, { replicas: 3, envVars: ['DATABASE_URL'], secrets: ['ledger-db-credentials', 'ledger-server-cert'] }),

		// Docs and reference links
		{ id: 'doc.payments-runbook', type: 'doc', title: 'payments-api runbook', attributes: { url: 'https://wiki.larkspur.test/payments/runbook', kind: 'runbook' }, links: [{ rel: 'documents', target: 'service.payments-api' }, { rel: 'owned_by', target: 'person.marcus-bell' }], evidence: [ev({ source: 'docs', ...MARCUS, urls: ['https://wiki.larkspur.test/payments/runbook'], at: ago(7) })] },
		{ id: 'doc.refunds-design', type: 'doc', title: 'Refund reason codes (design)', attributes: { url: 'https://wiki.larkspur.test/payments/refund-reason-codes', kind: 'design' }, links: [{ rel: 'documents', target: 'api.refunds-create' }], evidence: [ev({ source: 'docs', ...MARCUS, urls: ['https://wiki.larkspur.test/payments/refund-reason-codes'], at: ago(2) })] },
		{ id: 'doc.checkout-onboarding', type: 'doc', title: 'Working on checkout', attributes: { url: 'https://wiki.larkspur.test/payments/checkout-onboarding', kind: 'onboarding' }, links: [{ rel: 'documents', target: 'service.checkout-service' }, { rel: 'owned_by', target: 'person.priya-nair' }], evidence: [ev({ source: 'docs', ...PRIYA, urls: ['https://wiki.larkspur.test/payments/checkout-onboarding'], at: ago(9) })] },
		{ id: 'doc.staging-links', type: 'doc', title: 'Staging developer links', attributes: { url: 'https://wiki.larkspur.test/platform/staging', kind: 'reference' }, links: [{ rel: 'for_environment', target: 'environment.staging' }], evidence: [ev({ source: 'docs', ...TOM, urls: ['https://wiki.larkspur.test/platform/staging'], at: ago(20) })] },
		{ id: 'doc.production-status', type: 'doc', title: 'Production status board', attributes: { url: 'https://status.larkspur.test', kind: 'dashboard' }, links: [{ rel: 'for_environment', target: 'environment.production' }], evidence: [ev({ source: 'runtime', ...TOM, sourceRef: 'larkspur-prod', at: ago(20) })] },
		{ id: 'doc.feature-flags', type: 'doc', title: 'Feature flags console', attributes: { url: 'https://flags.larkspur.test', kind: 'reference' }, links: [{ rel: 'for_environment', target: 'environment.staging' }, { rel: 'for_environment', target: 'environment.production' }], evidence: [ev({ source: 'person', ...TOM, at: ago(18) })] },
		{ id: 'doc.payments-onboarding', type: 'doc', title: 'Payments squad onboarding', attributes: { url: 'https://wiki.larkspur.test/payments/onboarding', kind: 'onboarding' }, links: [{ rel: 'documents', target: 'team.payments' }], evidence: [ev({ source: 'person', ...DEV, at: ago(25) })] }
	];
	return docs.map(file);
}

function deployment(service: string, env: 'staging' | 'production', who: { by: string; for: string }, o: { replicas: number; envVars: string[]; secrets: string[]; noApi?: boolean }): Doc[] {
	const host = `${service}.${env === 'staging' ? 'staging.' : ''}larkspur.test`;
	const cluster = env === 'staging' ? 'larkspur-staging' : 'larkspur-prod';
	return [
		{
			id: `deployment.${service}-${env}`,
			type: 'deployment',
			title: `${service} in ${env}`,
			attributes: {
				host,
				namespace: 'payments',
				replicas: o.replicas,
				...(o.noApi ? {} : { apiDocs: `https://${host}/docs` }),
				dashboard: `https://grafana.larkspur.test/d/${service}?env=${env}`,
				logs: `https://logs.larkspur.test/app/${service}?env=${env}`,
				envVars: o.envVars,
				secrets: o.secrets
			},
			links: [
				{ rel: 'deploys', target: `service.${service}`, evidence: [ev({ source: 'manifest', ...who, path: `deploy/helm/values-${env}.yaml`, lines: '1-60', at: ago(env === 'staging' ? 5 : 6) })] },
				{ rel: 'runs_in', target: `environment.${env}`, evidence: [ev({ source: 'runtime', ...TOM, sourceRef: cluster, at: ago(env === 'staging' ? 5 : 4) })] }
			],
			evidence: [
				ev({ source: 'manifest', ...who, path: `deploy/helm/values-${env}.yaml`, lines: '1-60', at: ago(env === 'staging' ? 5 : 6) }),
				ev({ source: 'runtime', ...TOM, sourceRef: cluster, note: 'Read from the cluster: the ingress host and the replicas running.', at: ago(env === 'staging' ? 5 : 4) })
			]
		}
	];
}

// ---- what crews filed through Fleetyard's push path (src/teams/facts.ts) ----

interface Push {
	person: string;
	writer: string;
	facts: unknown[];
}

async function filePush(teams: Teams, team: Team, push: Push) {
	const checked = checkFacts(push.facts);
	if ('problems' in checked) throw new Error(`demo facts refused: ${JSON.stringify(checked.problems)}`);
	const filed = await teams.file(team, push.person, push.writer, checked.facts);
	if (filed.refused) throw new Error(`demo fact ${filed.refused.id} refused: ${filed.refused.message}`);
}

/** Evidence as a crew gives it: where, and when; Fleetyard stamps who. */
const seen = (o: Omit<EvidenceIn, 'observedAt'> & { at: number }): EvidenceIn => {
	const { at, ...rest } = o;
	return { ...rest, observedAt: new Date(at).toISOString() };
};

export function paymentsPushes(): Push[] {
	const marcusCode = (path: string, lines: string, commit = '9f3c2ab', repository = 'payments-api') => seen({ source: 'codebase', repository, path, lines, commit, at: ago(1, 2) });
	const priyaCode = (path: string, lines: string, commit = '4be7a19') => seen({ source: 'codebase', repository: 'checkout-service', path, lines, commit, at: ago(2) });
	return [
		{
			person: 'marcus-bell',
			writer: 'firstmate (claude-code)',
			facts: [
				{
					id: 'pipeline.payments-api-ci',
					type: 'pipeline',
					title: 'payments-api CI',
					attributes: { provider: 'GitHub Actions', file: '.github/workflows/ci.yml', trigger: 'every pull request', url: `${REPO}/payments-api/actions/workflows/ci.yml`, status: 'passing' },
					links: [
						{ rel: 'builds', target: 'service.payments-api', evidence: [marcusCode('.github/workflows/ci.yml', '1-48')] },
						{ rel: 'lives_in', target: 'repository.payments-api', evidence: [marcusCode('.github/workflows/ci.yml', '1')] }
					],
					evidence: [marcusCode('.github/workflows/ci.yml', '1-48'), seen({ source: 'runtime', sourceRef: 'git.larkspur.test', note: 'The last run, on #412, passed.', at: ago(1, 1) })],
					body: 'Lints, type-checks and runs the unit and contract tests on every pull request. The contract tests replay the recorded consumers, so a breaking change to an API fails here first.'
				},
				{
					id: 'pipeline.payments-api-deploy',
					type: 'pipeline',
					title: 'payments-api deploy',
					attributes: { provider: 'GitHub Actions', file: '.github/workflows/deploy.yml', trigger: 'a merge to main', url: `${REPO}/payments-api/actions/workflows/deploy.yml`, status: 'passing' },
					links: [{ rel: 'builds', target: 'service.payments-api', evidence: [marcusCode('.github/workflows/deploy.yml', '1-72')] }],
					evidence: [marcusCode('.github/workflows/deploy.yml', '1-72')],
					body: 'Builds the image, deploys it to staging, waits for the smoke tests, then rolls production one zone at a time.'
				},
				{
					id: 'flow.partial-refund',
					type: 'flow',
					title: 'A partial refund',
					attributes: {
						trigger: 'a customer asks for part of an order back',
						steps: [
							'web-storefront → checkout-service: POST /orders/{id}/refunds',
							'checkout-service → payments-api: POST /v2/refunds',
							'payments-api → refunds-queue: the refund, queued',
							'refunds-worker → the card processor: settles it, retrying with backoff',
							'refunds-worker → ledger-service: posts the refund'
						]
					},
					links: [
						{ rel: 'involves', target: 'service.web-storefront', evidence: [marcusCode('src/lib/checkout.ts', '30-44', 'b1e0c77', 'web-storefront')] },
						{ rel: 'involves', target: 'service.checkout-service', evidence: [marcusCode('src/main/kotlin/checkout/RefundsClient.kt', '14-52', '4be7a19', 'checkout-service')] },
						{ rel: 'involves', target: 'service.payments-api', evidence: [marcusCode('src/routes/refunds.ts', '12-58')] },
						{ rel: 'involves', target: 'api.refunds-create', evidence: [marcusCode('openapi/payments.yaml', '212-240')] },
						{ rel: 'involves', target: 'datastore.refunds-queue', evidence: [marcusCode('src/refunds/queue.ts', '8-31')] },
						{ rel: 'involves', target: 'service.refunds-worker', evidence: [marcusCode('internal/queue/consumer.go', '15-48', '2d9f6a1', 'refunds-worker')] },
						{ rel: 'involves', target: 'service.ledger-service', evidence: [marcusCode('internal/ledger/post.go', '9-37', '2d9f6a1', 'refunds-worker')] }
					],
					evidence: [marcusCode('src/routes/refunds.ts', '12-58')],
					body: 'Traced while making reason_code required (payments-api#412). Every step is in the code at the commits cited; the card processor side is outside Larkspur.'
				},
				{
					id: 'doc.payments-architecture',
					type: 'doc',
					title: 'payments-api architecture',
					attributes: { url: 'https://wiki.larkspur.test/payments/architecture', kind: 'architecture' },
					links: [{ rel: 'documents', target: 'service.payments-api', evidence: [seen({ source: 'docs', urls: ['https://wiki.larkspur.test/payments/architecture'], at: ago(1, 2) })] }],
					evidence: [seen({ source: 'docs', urls: ['https://wiki.larkspur.test/payments/architecture'], at: ago(1, 2) })]
				},
				...(['staging', 'production'] as const).map((env) => ({
					id: `deployment.payments-api-${env}`,
					type: 'deployment',
					title: `payments-api in ${env}`,
					attributes: {
						traces: `https://apm.larkspur.test/services/payments-api?env=${env}`,
						alerts: `https://alerts.larkspur.test/payments-api?env=${env}`
					},
					evidence: [seen({ source: 'manifest', path: `deploy/helm/values-${env}.yaml`, lines: '62-80', at: ago(1, 2) })]
				}))
			]
		},
		{
			person: 'priya-nair',
			writer: 'firstmate (codex)',
			facts: [
				{
					id: 'pipeline.checkout-service-ci',
					type: 'pipeline',
					title: 'checkout-service CI',
					attributes: { provider: 'GitHub Actions', file: '.github/workflows/ci.yml', trigger: 'every pull request', url: `${REPO}/checkout-service/actions/workflows/ci.yml`, status: 'failing' },
					links: [{ rel: 'builds', target: 'service.checkout-service', evidence: [priyaCode('.github/workflows/ci.yml', '1-40')] }],
					evidence: [priyaCode('.github/workflows/ci.yml', '1-40'), seen({ source: 'runtime', sourceRef: 'git.larkspur.test', note: 'The contract test against payments-api fails: refunds are sent without reason_code.', at: ago(1) })]
				},
				{
					id: 'flow.take-payment',
					type: 'flow',
					title: 'Taking a payment',
					attributes: {
						trigger: 'a customer places an order',
						steps: ['web-storefront → checkout-service: POST /orders', 'checkout-service → payments-api: POST /v2/payments with the card token', 'payments-api → payments-db: the payment, pending', 'payments-api → ledger-service: posts it once the processor confirms']
					},
					links: [
						{ rel: 'involves', target: 'service.checkout-service', evidence: [priyaCode('src/main/kotlin/checkout/OrderService.kt', '40-96')] },
						{ rel: 'involves', target: 'api.payments-create', evidence: [priyaCode('src/main/kotlin/checkout/PaymentsClient.kt', '22-61')] },
						{ rel: 'involves', target: 'service.payments-api', evidence: [priyaCode('src/main/kotlin/checkout/PaymentsClient.kt', '1-20')] },
						{ rel: 'involves', target: 'datastore.payments-db', evidence: [seen({ source: 'manifest', path: 'deploy/helm/values.yaml', lines: '30-41', at: ago(2) })] }
					],
					evidence: [priyaCode('src/main/kotlin/checkout/OrderService.kt', '40-96')]
				},
				{
					id: 'deployment.checkout-service-production',
					type: 'deployment',
					title: 'checkout-service in production',
					attributes: { traces: 'https://apm.larkspur.test/services/checkout-service?env=production', alerts: 'https://alerts.larkspur.test/checkout-service?env=production' },
					evidence: [seen({ source: 'manifest', path: 'deploy/helm/values-production.yaml', lines: '60-75', at: ago(2) })]
				}
			]
		}
	];
}

// ---- reviews between the Payments squad's ships ----

/**
 * Larkspur Market's one company must-have step (every one of its teams gets it, and can't remove
 * it), and the Payments squad's own additions, and the PRs its ships asked the team to review.
 */
async function seedReviews(reviews: Reviews, team: Team, id: (login: string) => string) {
	const store = reviews.store;
	// Dev-kapoor made Larkspur Market's company fleet, so he owns it.
	await store.addCompanyStep(team.org_id, { label: 'Security scan', check: 'snyk-scan', about: 'No high or critical findings in the dependencies or the code.', blocksMerge: true }, id('dev-kapoor'));
	for (const step of [
		{ label: 'Consumer contract check', check: 'pact-can-i-deploy', about: 'Every consumer the dev portal lists for a changed API can deploy against the change.', blocksMerge: true },
		{ label: 'Change ticket', check: 'change-ticket', about: 'The PR names a PAY- or CHK- ticket.', blocksMerge: false }
	])
		await store.addStep(team.id, step, id('tom-okafor'));
	const checks = (pairs: [string, CheckState, string?][]) =>
		pairs.map(([name, state, detail]) => ({ name, state, url: `${REPO}/checks/${name}`, ...(detail ? { detail } : {}) }));
	const pr = async (login: string, writer: string, repo: string, number: number, title: string, o: { at: number; touches: string[]; checks: [string, CheckState, string?][]; summary?: string; state?: PrState }) => {
		const made = await store.upsert(
			team.id,
			id(login),
			null,
			{ writer, repo: `larkspur/${repo}`, number, url: `${REPO}/${repo}/pull/${number}`, title, summary: o.summary ?? '', touches: o.touches, checks: checks(o.checks), state: o.state ?? 'open' },
			o.at
		);
		if (made === 'not_yours') throw new Error(`demo review ${repo}#${number}: not_yours`);
		return made.review;
	};
	const hours = (h: number) => now - h * 3_600_000;
	await pr('marcus-bell', 'firstmate (claude-code)', 'payments-api', 412, 'Require reason_code on POST /v2/refunds', {
		at: hours(3),
		summary: 'Refunds must say why: customer_request, fraud, damaged or other. Behind the flag refunds.require_reason until every consumer sends one.',
		touches: ['api.refunds-create'],
		checks: [
			['tests', 'passed'],
			['snyk-scan', 'passed', '0 high, 0 critical'],
			['pact-can-i-deploy', 'failed', 'checkout-service@main does not send reason_code'],
			['change-ticket', 'pending', 'PAY-1177 linked; waiting for the contract check']
		]
	});
	const storefront = await pr('sofia-reyes', 'crewmate (claude-code)', 'web-storefront', 988, 'Apple Pay button on checkout', {
		at: hours(26),
		touches: ['service.web-storefront'],
		checks: [
			['tests', 'passed'],
			['snyk-scan', 'passed'],
			['pact-can-i-deploy', 'passed', 'No API changed: nothing for consumers to verify'],
			['change-ticket', 'passed', 'CHK-471']
		]
	});
	await store.suggest(storefront.id, id('priya-nair'), id('tom-okafor'), 'It changes the checkout page, which calls checkout-service: worth your eye.');
	const backoff = await pr('marcus-bell', 'firstmate (claude-code)', 'refunds-worker', 77, 'Exponential backoff for refund retries', {
		at: hours(5),
		touches: ['service.refunds-worker'],
		checks: [
			['tests', 'passed'],
			['snyk-scan', 'passed'],
			['pact-can-i-deploy', 'passed', 'No API changed: nothing for consumers to verify'],
			['change-ticket', 'passed', 'PAY-1180']
		]
	});
	await store.take(backoff.id, id('dev-kapoor'), 'crew');
	await store.setState(backoff.id, id('dev-kapoor'), 'first_pass');
	await pr('priya-nair', 'firstmate (codex)', 'checkout-service', 318, 'Send reason_code on refunds', {
		at: hours(1),
		summary: 'Maps the storefront refund modal’s reason to reason_code, defaulting to customer_request.',
		touches: ['service.checkout-service', 'api.refunds-create'],
		checks: [
			['tests', 'passed'],
			['snyk-scan', 'passed'],
			['pact-can-i-deploy', 'pending'],
			['change-ticket', 'passed', 'CHK-482']
		]
	});
	await pr('marcus-bell', 'firstmate (claude-code)', 'payments-api', 405, 'Idempotency keys on refunds', {
		at: ago(3),
		touches: ['api.refunds-create'],
		checks: [
			['tests', 'passed'],
			['snyk-scan', 'passed'],
			['pact-can-i-deploy', 'passed'],
			['change-ticket', 'passed', 'PAY-1169']
		],
		state: 'merged'
	});
}

// ---- the Data platform's record: a different team, so a Payments member never sees it ----

export function dataRecord() {
	const docs: Doc[] = [
		{ id: 'team.data-platform', type: 'team', title: 'Data platform', evidence: [ev({ source: 'person', ...TOM, at: ago(40) })] },
		{
			id: 'service.events-pipeline',
			type: 'service',
			title: 'events-pipeline',
			attributes: { language: 'Python', lifecycle: 'active', tier: 'standard' },
			links: [{ rel: 'owned_by', target: 'team.data-platform', evidence: [ev({ source: 'person', ...TOM, at: ago(40) })] }],
			evidence: [ev({ source: 'codebase', ...TOM, repository: 'events-pipeline', path: 'README.md', at: ago(40) })],
			body: 'Moves order events into the warehouse every five minutes.'
		}
	];
	return docs.map(file);
}
