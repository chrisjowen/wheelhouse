// A ship's way into its teams' dev portals (protocol.md §6.12), end to end through the gateway and the
// stand-in Docket: reads answer only for the ship's person and only teams they may read; a crew files
// facts with evidence, which land in the team's Docket stamped with who filed them and show on the
// portal; nothing is written that the ontology, the evidence rule or names-only would refuse; and a
// signature covers the method, path and body it was made for.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import type { Computer } from '../src/connector/mate.js';
import { PortalError, portalAsk, portalCall, portalFile, portalOverview, portalRecord, portalTeams } from '../src/connector/portal.js';
import { portalMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { DocketError } from '../src/teams/docket.js';
import { paymentsRecord } from '../src/teams/demo.js';
import { ONTOLOGY_VERSION, SEED_ONTOLOGY } from '../src/teams/ontology.js';
import type { Team } from '../src/teams/teams.js';
import type { User } from '../src/store.js';
import { Browser, connectShips, freePort, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let payments: Team;
const people = new Map<string, User>();
const ships = new Map<string, Computer>();

const code = (path: string, commit = '4be7a19') => ({ source: 'codebase', repository: 'checkout-service', path, lines: '1-40', commit, observedAt: new Date(Date.now() - 3_600_000).toISOString() });
const ciFact = (extra: Record<string, unknown> = {}) => ({
	id: 'pipeline.checkout-service-ci',
	type: 'pipeline',
	title: 'checkout-service CI',
	attributes: { provider: 'GitHub Actions', file: '.github/workflows/ci.yml', status: 'failing' },
	links: [{ rel: 'builds', target: 'service.checkout-service', evidence: [code('.github/workflows/ci.yml')] }],
	evidence: [code('.github/workflows/ci.yml')],
	...extra
});

async function person(login: string, emails: string[] = [`${login}@larkspur.test`]) {
	const user = await gw.store.createUser(login, false);
	await gw.store.linkGithub(user.id, { id: 880_000_000 + people.size, login }, '');
	await gw.store.setEmails(user.id, emails);
	people.set(login, (await gw.store.getUser(user.id))!);
	const key = newKeyPair().privateKey;
	const device = await gw.store.addHostedDevice(user.id, `${login}-ship`, publicKeyB64u(key), 'darwin-arm64', '0.42.0');
	ships.set(login, { gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup });
	return people.get(login)!;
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

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	// Managed, as Fleetyard is: fleets are on beta, where crews file unless their team switches it off.
	gw = await createGateway(loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local', WHC_DEPLOYMENT_MODE: 'managed' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const dev = await person('dev-kapoor');
	const priya = await person('priya-nair');
	await person('marcus-bell');
	await person('george-mwangi');
	await person('zed-outsider', ['zed@elsewhere.test']);
	payments = (await gw.teams.create('Payments squad', 'payments', dev, null)) as Team;
	await gw.teams.store.addMember(payments.id, priya.id, 'member', dev.id);
	await gw.teams.store.addMember(payments.id, people.get('marcus-bell')!.id, 'member', dev.id);
	await gw.teams.companies.setDomains(payments.org_id, 'Larkspur Market', ['larkspur.test']);
	gw.localDocket!.seed(payments.docket_db!, [
		...paymentsRecord(),
		// Filed straight into Docket by someone, with values where names belong: the portal still shows names only.
		{
			path: '.docket/resources/deployment/leaky-production.md',
			raw: '---\nid: deployment.leaky-production\ntype: deployment\ntitle: leaky in production\nattributes:\n  envVars: [LOG_LEVEL, "DB_PASSWORD=hunter2-not-a-name"]\n  secrets: [leaky-db, "ghp_0123456789abcdefghijABCDEFGHIJ0123"]\nlinks:\n  - rel: deploys\n    target: service.checkout-service\nevidence:\n  - source: manifest\n    path: deploy/values.yaml\n---\n'
		}
	]);
	gw.teams.forget(payments.id);
	// Another company's team, which nobody here may read.
	const zed = people.get('zed-outsider')!;
	await gw.teams.create('Elsewhere', 'elsewhere', zed, null);
	await connectShips(gw.store, [...ships.values()].map((s) => s.deviceId));
	await gw.entitlements.setOverride(payments.org_id, 'knowledge.write', { state: 'on', limits: {}, reason: 'test', by: null });
}, 60_000);

afterAll(async () => {
	await gw?.close();
});

describe('reading', () => {
	it("lists the person's teams: a member's, and a company Viewer's, and no others", async () => {
		const mine = (await portalTeams(ships.get('priya-nair')!)) as { schema: string; teams: { slug: string; access: string; mayFile: boolean; portal: string }[] };
		expect(mine.schema).toBe('fleetyard-portal.v1');
		expect(mine.teams).toEqual([{ slug: 'payments', name: 'Payments squad', access: 'member', docket: 'ready', mayFile: true, reviews: false, portal: `${origin}/teams/payments/portal` }]);
		const george = (await portalTeams(ships.get('george-mwangi')!)) as { teams: { slug: string; access: string; mayFile: boolean }[] };
		expect(george.teams.map((t) => [t.slug, t.access, t.mayFile])).toEqual([['payments', 'viewer', false]]);
		const zed = (await portalTeams(ships.get('zed-outsider')!)) as { teams: { slug: string }[] };
		expect(zed.teams.map((t) => t.slug)).toEqual(['elsewhere']);
	});

	it('gives a record its basics and how it touches the person asking, with the full page on Fleetyard', async () => {
		const { record } = (await portalRecord(ships.get('priya-nair')!, 'payments', 'service.payments-api')) as { record: any };
		expect(record.title).toBe('payments-api');
		expect(record.fullPage).toBe(`${origin}/teams/payments/portal/services/service.payments-api`);
		expect(record.owners.map((o: { id: string }) => o.id)).toContain('person.marcus-bell');
		// Priya owns checkout-service, which calls payments-api and one of the APIs it exposes.
		expect(record.touchesYou.known).toBe(true);
		expect(record.touchesYou.youOwn).toBe(false);
		expect(record.touchesYou.yoursCallIt.map((t: { id: string; via?: string }) => [t.id, t.via ?? null])).toEqual(
			expect.arrayContaining([
				['service.checkout-service', null],
				['service.checkout-service', 'api.payments-create']
			])
		);
		expect(record.environments.map((e: { title: string }) => e.title).sort()).toEqual(['Production', 'Staging']);
		const prod = record.environments.find((e: { title: string }) => e.title === 'Production');
		expect(prod.attributes.secrets).toEqual(['payments-db-credentials', 'ledger-client-cert', 'processor-api-key']);
		expect(record.notKnown).toEqual(expect.arrayContaining(['how it is built and shipped']));
		expect(record.links.find((l: { rel: string; id: string }) => l.rel === 'calls' && l.id === 'service.ledger-service').evidence[0]).toMatchObject({ source: 'codebase', filedBy: 'firstmate (claude-code)', for: 'marcus-bell' });
	});

	it('shows names only, even for values filed straight into Docket', async () => {
		const ship = ships.get('priya-nair')!;
		const { record } = (await portalRecord(ship, 'payments', 'service.checkout-service')) as { record: any };
		const leaky = record.environments.find((e: { deployment: string }) => e.deployment === 'deployment.leaky-production');
		expect(leaky.attributes.envVars).toEqual(['LOG_LEVEL']);
		expect(leaky.attributes.secrets).toEqual(['leaky-db']);
		expect(leaky.hidden).toBe(2);
		expect(JSON.stringify(record)).not.toMatch(/hunter2|ghp_/);
	});

	it("gives the team's basics: what you own, learned lately, and what is not known yet", async () => {
		const o = (await portalOverview(ships.get('priya-nair')!, 'payments')) as any;
		expect(o.team).toMatchObject({ slug: 'payments', access: 'member' });
		expect(o.you.person).toBe('person.priya-nair');
		expect(o.you.owns.map((x: { id: string }) => x.id)).toEqual(expect.arrayContaining(['service.checkout-service']));
		expect(o.latest.length).toBeGreaterThan(0);
		expect(o.notKnown.length).toBeGreaterThan(0);
	});

	it("asks the team's Docket, and says when it holds nothing", async () => {
		const a = (await portalAsk(ships.get('george-mwangi')!, 'payments', 'Who owns payments-api?')) as any;
		expect(a.notRecorded).toBe(false);
		expect(a.matches[0].id).toBe('service.payments-api');
		const none = (await portalAsk(ships.get('george-mwangi')!, 'payments', 'zebra quantum frobnicator')) as any;
		expect(none).toMatchObject({ notRecorded: true, matches: [] });
	});

	it('is not there for anyone who may not read the team', async () => {
		const ship = ships.get('zed-outsider')!;
		expect((await refused(portalOverview(ship, 'payments'))).status).toBe(404);
		expect((await refused(portalRecord(ship, 'payments', 'service.payments-api'))).status).toBe(404);
		expect((await refused(portalOverview(ships.get('priya-nair')!, 'elsewhere'))).status).toBe(404);
		expect((await refused(portalOverview(ships.get('priya-nair')!, 'nobody-has-this'))).status).toBe(404);
		expect((await refused(portalRecord(ships.get('priya-nair')!, 'payments', 'service.nope'))).code).toBe('not_recorded');
	});
});

describe('filing', () => {
	it("files a crew's facts into the team's Docket, stamped with the ship's person and the crew", async () => {
		const r = (await portalFile(ships.get('priya-nair')!, 'payments', 'firstmate (codex)', [ciFact()])) as any;
		expect(r).toEqual({ schema: 'fleetyard-facts.v1', filed: [{ id: 'pipeline.checkout-service-ci', warnings: [] }] });
		// In Docket: Fleetyard's write key as the observer, the crew and person in its stamp.
		const db = gw.localDocket!.databaseFor(`fleetyard:team:${payments.id}`)!;
		const raw = [...(db as unknown as { docs: Map<string, { raw: string }> }).docs.values()].find((d) => d.raw.includes('id: pipeline.checkout-service-ci'))!.raw;
		expect(raw).toMatch(/observedBy: org-admin\/[0-9a-f-]+\/write \(token [0-9a-f]{8}…\)/);
		expect(raw).toContain('reportedBy: fy:@priya-nair:firstmate (codex)');
		// On the portal: who filed it, for whom, and that it is pinned to the code.
		const { record } = (await portalRecord(ships.get('marcus-bell')!, 'payments', 'pipeline.checkout-service-ci')) as { record: any };
		expect(record.evidence[0]).toMatchObject({ filedBy: 'firstmate (codex)', for: 'priya-nair', relayed: true, confirmed: true });
		const audit = await gw.store.db.query<{ kind: string; detail: string; device_id: string }>("select kind, detail, device_id from audit where kind = 'team.facts.filed'");
		expect(audit.at(-1)!.device_id).toBe(ships.get('priya-nair')!.deviceId);
		expect(JSON.parse(audit.at(-1)!.detail)).toMatchObject({ team: payments.id, writer: 'firstmate (codex)', filed: ['pipeline.checkout-service-ci'] });
	});

	it('is in the record the portal pages read at once: the service it builds lists it', async () => {
		const record = await gw.teams.record(payments);
		expect(record.into('service.checkout-service', 'builds').map((e) => e.from.id)).toEqual(['pipeline.checkout-service-ci']);
	});

	it('writes nothing when any fact is refused, and says why', async () => {
		const before = (await gw.teams.record(payments, true)).resources.size;
		const ship = ships.get('priya-nair')!;
		const err = await refused(
			portalFile(ship, 'payments', 'firstmate (codex)', [
				ciFact({ id: 'pipeline.ok-one', title: 'ok' }),
				{ ...ciFact({ id: 'deployment.checkout-service-production', type: 'deployment', title: 'checkout in prod', links: undefined }), attributes: { envVars: ['PAYMENTS_URL=https://payments.larkspur.test'] } },
				ciFact({ id: 'pipeline.claims', evidence: [{ ...code('x'), observedBy: 'marcus-bell' }] })
			])
		);
		expect(err.status).toBe(422);
		expect(err.code).toBe('invalid_facts');
		expect(err.problems!.map((p) => [p.fact, p.field])).toEqual([
			[1, 'attributes.envVars'],
			[2, 'evidence[0].observedBy']
		]);
		expect(JSON.stringify(err.problems)).not.toContain('payments.larkspur.test');
		expect((await gw.teams.record(payments, true)).resources.size).toBe(before);
	});

	it('lets members file, never a company Viewer, and only where the team may', async () => {
		expect((await refused(portalFile(ships.get('george-mwangi')!, 'payments', 'firstmate', [ciFact()]))).code).toBe('members_only');
		expect((await refused(portalFile(ships.get('zed-outsider')!, 'payments', 'firstmate', [ciFact()]))).status).toBe(404);
		// Zed's own team, on beta: crews file there until an owner or admin switches filing off for it.
		const elsewhere = (await gw.teams.store.bySlug('elsewhere'))!;
		const zedTeams = (await portalTeams(ships.get('zed-outsider')!)) as { teams: { slug: string; mayFile: boolean }[] };
		expect(zedTeams.teams.map((t) => [t.slug, t.mayFile])).toEqual([['elsewhere', true]]);
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.write', { enabled: false, limits: {}, why: 'test', by: null });
		expect((await refused(portalFile(ships.get('zed-outsider')!, 'elsewhere', 'firstmate', [ciFact()]))).code).toBe('not_entitled');
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.write', { enabled: true, limits: {}, why: 'test', by: null });
		expect((await refused(portalFile(ships.get('priya-nair')!, 'payments', '', [ciFact()]))).code).toBe('bad_request');
	});

	it('gives a team made with an older seed the current ontology before its crews file', async () => {
		const db = gw.localDocket!.databaseFor(`fleetyard:team:${payments.id}`)! as unknown as { ontology: string; ontologyVersion: number };
		db.ontology = SEED_ONTOLOGY.replace(/\n {2}pipeline:[\s\S]*?(?=\n {2}flow:)/, '');
		await gw.teams.store.setDocket(payments.id, { docket_ontology: 'older' });
		const version = db.ontologyVersion;
		await portalFile(ships.get('marcus-bell')!, 'payments', 'firstmate (claude-code)', [ciFact({ id: 'pipeline.again', title: 'again' })]);
		expect(db.ontology).toBe(SEED_ONTOLOGY);
		expect(db.ontologyVersion).toBe(version + 1);
		expect((await gw.teams.store.get(payments.id))!.docket_ontology).toBe(ONTOLOGY_VERSION);
	});

	it("reports Docket's own refusal, with what was filed before it", async () => {
		const db = gw.localDocket!.databaseFor(`fleetyard:team:${payments.id}`)! as unknown as { ontology: string };
		// Docket's ontology lost flows behind Fleetyard's back: Fleetyard's check passes, Docket's refuses.
		db.ontology = SEED_ONTOLOGY.replace(/\n {2}flow:[\s\S]*?(?=\n {2}library:)/, '');
		const flow = { id: 'flow.checkout', type: 'flow', title: 'Checkout', evidence: [code('src/Checkout.kt')] };
		const r = (await portalFile(ships.get('priya-nair')!, 'payments', 'firstmate (codex)', [ciFact({ id: 'pipeline.before', title: 'before' }), flow, ciFact({ id: 'pipeline.after', title: 'after' })])) as any;
		expect(r.filed.map((f: { id: string }) => f.id)).toEqual(['pipeline.before']);
		expect(r.refused).toEqual({ id: 'flow.checkout', message: 'The ontology has no resource type flow.' });
		db.ontology = SEED_ONTOLOGY;
	});

	it('keeps what filed, and reports it, when something other than Docket\'s own refusal stops a push partway through', async () => {
		const before = (await gw.teams.record(payments, true)).resources.size;
		const docket = gw.teams.docket!;
		const real = docket.remember.bind(docket);
		let calls = 0;
		docket.remember = (async (...a: Parameters<typeof real>) => {
			calls++;
			if (calls === 2) throw new DocketError(502, 'mcp_error', 'Docket had a bad day.');
			return real(...a);
		}) as typeof docket.remember;
		try {
			const err = await refused(
				portalFile(ships.get('priya-nair')!, 'payments', 'firstmate (codex)', [
					ciFact({ id: 'pipeline.first-ok', title: 'first ok' }),
					ciFact({ id: 'pipeline.second-fails', title: 'second fails' })
				])
			);
			expect(err.status).toBe(502);
			expect(err.code).toBe('docket_error');
			expect(err.detail).toEqual({ filed: ['pipeline.first-ok'], failed: { id: 'pipeline.second-fails', message: 'Docket had a bad day.' } });
		} finally {
			docket.remember = real;
		}
		// The first fact landed in Docket and is audited, even though the push as a whole failed.
		expect((await gw.teams.record(payments, true)).resources.size).toBe(before + 1);
		const audit = await gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'team.facts.filed'");
		expect(JSON.parse(audit.at(-1)!.detail)).toMatchObject({ filed: ['pipeline.first-ok'], failed: 'pipeline.second-fails' });
	});

	it('keeps the write key apart from the read key: write-only, sealed', async () => {
		const t = (await gw.teams.store.get(payments.id))!;
		expect(t.docket_write_key).toMatch(/^v1\./);
		expect(t.docket_write_key_id).toBeTruthy();
		expect(t.docket_write_key_id).not.toBe(t.docket_key_id);
		const keys = [...(gw.localDocket as unknown as { keys: Map<string, { id: string; scopes: string[] }> }).keys.values()];
		expect(keys.find((k) => k.id === t.docket_write_key_id)!.scopes).toEqual(['docket:write']);
		expect(keys.find((k) => k.id === t.docket_key_id)!.scopes).toEqual(['docket:read']);
	});
});

describe('signing', () => {
	const headers = (ship: Computer, method: string, path: string, body: Buffer, o: { nonce?: string; ts?: number } = {}) => {
		const ts = o.ts ?? Date.now();
		const nonce = o.nonce ?? crypto.randomBytes(16).toString('base64url');
		const sha = crypto.createHash('sha256').update(body).digest('base64url');
		return { 'x-whc-device': ship.deviceId, 'x-whc-ts': String(ts), 'x-whc-nonce': nonce, 'x-whc-sig': sign(ship.privateKey, portalMessage(ship.deviceId, ts, nonce, method, path, sha)), 'content-type': 'application/json' };
	};
	const send = (method: string, path: string, h: Record<string, string>, body?: Buffer) => new Browser(loopbackLookup).request(`${origin}${path}`, { method, headers: h, body });

	it('covers the body: a signature made for one push does not file another', async () => {
		const ship = ships.get('priya-nair')!;
		const path = '/v1/portal/teams/payments/facts';
		const signed = Buffer.from(JSON.stringify({ writer: 'firstmate', facts: [ciFact()] }));
		const swapped = Buffer.from(JSON.stringify({ writer: 'firstmate', facts: [ciFact({ id: 'pipeline.swapped', title: 'swapped' })] }));
		const r = await send('POST', path, headers(ship, 'POST', path, signed), swapped);
		expect(r.status).toBe(401);
	});

	it('covers the path and the method, and each request goes once', async () => {
		const ship = ships.get('priya-nair')!;
		const empty = Buffer.alloc(0);
		expect((await send('GET', '/v1/portal/teams/payments', headers(ship, 'GET', '/v1/portal', empty))).status).toBe(401);
		expect((await send('GET', '/v1/portal/teams/payments/records/service.payments-api', headers(ship, 'GET', '/v1/portal/teams/payments/records/service.ledger-service', empty))).status).toBe(401);
		const h = headers(ship, 'GET', '/v1/portal', empty);
		expect((await send('GET', '/v1/portal', h)).status).toBe(200);
		expect((await send('GET', '/v1/portal', h)).status).toBe(400);
		expect((await send('GET', '/v1/portal', headers(ship, 'GET', '/v1/portal', empty, { ts: Date.now() - 10 * 60_000 }))).status).toBe(400);
		expect((await send('GET', '/v1/portal', {})).status).toBe(400);
	});

	it('is a removed ship refused', async () => {
		const ship = ships.get('marcus-bell')!;
		await gw.store.db.query('update devices set revoked_at = $2 where id = $1', [ship.deviceId, Date.now()]);
		expect((await refused(portalCall(ship, 'GET', '/v1/portal'))).status).toBe(403);
	});
});
