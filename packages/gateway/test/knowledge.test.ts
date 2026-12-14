// A ship's knowledge access (protocol.md §6.13, docs/teams.md "A ship's knowledge access"), end to end
// through the gateway and the stand-in Docket: a connector that says `knowledge` is given, over its
// socket, its person's teams' MCP endpoints and a short-lived token for each; the endpoint answers only
// that team, with what the person's role and the team's entitlements allow now; fresh tokens replace
// old ones; and leaving the team, losing the entitlement, a block or a removed ship cuts a token off.
// No token is ever logged or audited.
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { connectMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { paymentsRecord } from '../src/teams/demo.js';
import { SEED_ONTOLOGY } from '../src/teams/ontology.js';
import type { Team } from '../src/teams/teams.js';
import type { Device, User } from '../src/store.js';
import { Browser, connectShips, freePort, loopbackLookup } from './helpers.js';

type Key = ReturnType<typeof newKeyPair>['privateKey'];
interface Ship {
	device: Device;
	key: Key;
}
interface Grant {
	team: { slug: string; name: string; role: string };
	mcp: { url: string; transport: string; headers: { authorization: string } };
	tokenId: string;
	scopes: string[];
	issuedAt: number;
	expiresAt: number;
	refreshAt: number;
}

let gw: Gateway;
let origin: string;
let payments: Team;
let elsewhere: Team;
const people = new Map<string, User>();
const ships = new Map<string, Ship>();
const sockets = new Set<WebSocket>();
const browser = new Browser(loopbackLookup);
const logged: string[] = [];

async function person(login: string, emails: string[] = [`${login}@larkspur.test`]) {
	const user = await gw.store.createUser(login, false);
	await gw.store.linkGithub(user.id, { id: 990_000_000 + people.size, login }, '');
	await gw.store.setEmails(user.id, emails);
	people.set(login, (await gw.store.getUser(user.id))!);
	const key = newKeyPair().privateKey;
	ships.set(login, { device: await gw.store.addHostedDevice(user.id, `${login}-ship`, publicKeyB64u(key), 'darwin-arm64', '0.42.0'), key });
	return people.get(login)!;
}

/** A connector socket, authenticated, with every control message after `ready` kept in order. */
async function connect(s: Ship, auth: Record<string, unknown> = {}, at = origin) {
	const ws = new WebSocket(`${at.replace(/^http/, 'ws')}/v1/connect`, [], { lookup: loopbackLookup } as never);
	sockets.add(ws);
	const seen: Record<string, unknown>[] = [];
	const waiting: ((m: Record<string, unknown>) => void)[] = [];
	ws.on('message', (data) => {
		const m = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as Record<string, unknown>;
		if (m.t === 'ping') return ws.send(JSON.stringify({ t: 'pong', ts: m.ts }));
		const w = waiting.shift();
		if (w) w(m);
		else seen.push(m);
	});
	const next = (ms = 5000) =>
		new Promise<Record<string, unknown>>((resolve, reject) => {
			const m = seen.shift();
			if (m) return resolve(m);
			const timer = setTimeout(() => reject(new Error('no message')), ms);
			waiting.push((v) => {
				clearTimeout(timer);
				resolve(v);
			});
		});
	const hello = await next();
	ws.send(
		JSON.stringify({
			t: 'auth',
			protocol: 2,
			deviceId: s.device.id,
			sig: sign(s.key, connectMessage(String(hello.nonce), s.device.id)),
			agent: { name: 'wheelhouse', version: '0.42.0' },
			features: ['knowledge'],
			pins: [],
			...auth
		})
	);
	const ready = await next();
	const send = (m: Record<string, unknown>) => ws.send(JSON.stringify(m));
	/** The next knowledge.access, answered as stored (or not). */
	const access = async (stored = true) => {
		const m = await next();
		expect(m.t).toBe('knowledge.access');
		if (stored) send({ t: 'knowledge.stored', ref: m.ref, ok: true });
		return m as { t: string; ref: string; schema: string; grants: Grant[] };
	};
	const quiet = async (ms = 300) => {
		await new Promise((r) => setTimeout(r, ms));
		return seen.length === 0;
	};
	return { ws, ready, next, send, access, quiet };
}

const bearer = (g: Grant) => g.mcp.headers.authorization.slice('Bearer '.length);

let rpcId = 0;
/** One JSON-RPC message to a team's MCP endpoint. */
async function mcp(token: string | undefined, slug: string, method: string, params: Record<string, unknown> = {}, o: { notify?: boolean; httpMethod?: string } = {}) {
	const res = await browser.request(`${origin}/v1/knowledge/mcp/${slug}`, {
		method: o.httpMethod ?? 'POST',
		headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(token ? { authorization: `Bearer ${token}` } : {}) },
		body: JSON.stringify({ jsonrpc: '2.0', method, params, ...(o.notify ? {} : { id: ++rpcId }) })
	});
	return { status: res.status, headers: res.headers, body: res.text ? (JSON.parse(res.text) as any) : undefined };
}

const call = async (token: string, slug: string, name: string, args: Record<string, unknown> = {}) => {
	const r = await mcp(token, slug, 'tools/call', { name, arguments: args });
	expect(r.status).toBe(200);
	return r.body.result as { isError?: boolean; content: { type: string; text: string }[]; structuredContent?: any };
};

const code = (path: string) => ({ source: 'codebase', repository: 'checkout-service', path, lines: '1-40', commit: '4be7a19', observedAt: new Date(Date.now() - 3_600_000).toISOString() });

/** Every audit row's detail, as stored. */
const auditText = async () => JSON.stringify(await gw.store.db.query('select kind, detail from audit'));

beforeAll(async () => {
	for (const level of ['log', 'info', 'warn', 'error'] as const) {
		const real = console[level].bind(console);
		vi.spyOn(console, level).mockImplementation((...a: unknown[]) => {
			logged.push(a.map(String).join(' '));
			real(...a);
		});
	}
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local', WHC_DEPLOYMENT_MODE: 'managed' }), { localLookup: loopbackLookup });
	await gw.listen(port, '127.0.0.1');
	const dev = await person('dev-kapoor');
	const priya = await person('priya-nair');
	await person('marcus-bell');
	await person('george-mwangi');
	const zed = await person('zed-outsider', ['zed@elsewhere.test']);
	payments = (await gw.teams.create('Payments squad', 'payments', dev, null)) as Team;
	await gw.teams.store.addMember(payments.id, priya.id, 'member', dev.id);
	await gw.teams.store.addMember(payments.id, people.get('marcus-bell')!.id, 'member', dev.id);
	await gw.teams.companies.setDomains(payments.org_id, 'Larkspur Market', ['larkspur.test']);
	gw.localDocket!.seed(payments.docket_db!, [
		...paymentsRecord(),
		{
			path: '.docket/resources/deployment/leaky-production.md',
			raw: '---\nid: deployment.leaky-production\ntype: deployment\ntitle: leaky in production\nattributes:\n  secrets: [leaky-db, "ghp_0123456789abcdefghijABCDEFGHIJ0123"]\nevidence:\n  - source: manifest\n    path: deploy/values.yaml\n---\n'
		}
	]);
	elsewhere = (await gw.teams.create('Elsewhere', 'elsewhere', zed, null)) as Team;
	await connectShips(gw.store, [...ships.values()].map((s) => s.device.id));
	// An operator's override from before beta included filing still counts; Elsewhere files on beta's own.
	await gw.entitlements.setOverride(payments.org_id, 'knowledge.write', { state: 'on', limits: {}, reason: 'test', by: null });
	// Publishing ontology changes waits until an owner or admin switches it on for the team.
	await gw.entitlements.setTeamFeature(payments, 'knowledge.publish', { enabled: true, limits: {}, why: '', by: dev.id });
}, 60_000);

afterEach(() => {
	for (const ws of sockets) ws.terminate();
	sockets.clear();
});

afterAll(async () => {
	await gw?.close();
	vi.restoreAllMocks();
});

describe('knowledge.access', () => {
	it("gives a member's ship its team's MCP endpoint and a token, scoped to their role", async () => {
		const c = await connect(ships.get('priya-nair')!);
		expect(c.ready).toMatchObject({ t: 'ready', features: ['knowledge'] });
		const m = await c.access();
		expect(m.schema).toBe('fleetyard-knowledge.v1');
		expect(m.grants).toHaveLength(1);
		const g = m.grants[0]!;
		expect(g.team).toEqual({ slug: 'payments', name: 'Payments squad', role: 'member' });
		expect(g.mcp.url).toBe(`${origin}/v1/knowledge/mcp/payments`);
		expect(g.mcp.transport).toBe('streamable-http');
		expect(bearer(g)).toMatch(/^whk_[A-Za-z0-9_-]{43}$/);
		expect(g.scopes).toEqual(['knowledge:read', 'knowledge:write', 'ontology:propose']);
		expect(g.expiresAt - g.issuedAt).toBe(60 * 60_000);
		expect(g.refreshAt - g.issuedAt).toBe(30 * 60_000);
		// Only the token's hash is kept.
		const rows = await gw.store.db.query<{ token_hash: string }>('select token_hash from knowledge_tokens where id = $1', [g.tokenId]);
		expect(rows[0]!.token_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(rows)).not.toContain(bearer(g));
	});

	it('lets owners and admins publish ontology changes, and gives a company Viewer nothing', async () => {
		const owner = await (await connect(ships.get('dev-kapoor')!)).access();
		expect(owner.grants.map((g) => [g.team.slug, g.team.role, g.scopes])).toEqual([['payments', 'owner', ['knowledge:read', 'knowledge:write', 'ontology:propose', 'ontology:publish']]]);
		const viewer = await (await connect(ships.get('george-mwangi')!)).access();
		expect(viewer.grants).toEqual([]);
	});

	it('lets crews on beta file and propose by default, and publish only once an owner or admin switches it on', async () => {
		const c = await connect(ships.get('zed-outsider')!);
		expect((await c.access()).grants.map((g) => [g.team.slug, g.team.role, g.scopes])).toEqual([['elsewhere', 'owner', ['knowledge:read', 'knowledge:write', 'ontology:propose']]]);
		expect((await gw.entitlements.team(elsewhere))['knowledge.publish']).toMatchObject({ on: false, reason: 'not_switched_on' });
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.publish', { enabled: true, limits: {}, why: '', by: null });
		expect((await c.access()).grants[0]!.scopes).toEqual(['knowledge:read', 'knowledge:write', 'ontology:propose', 'ontology:publish']);
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.publish', { enabled: false, limits: {}, why: '', by: null });
		expect((await c.access()).grants[0]!.scopes).toEqual(['knowledge:read', 'knowledge:write', 'ontology:propose']);
	});

	it('follows each of the team’s switches on its own: filing, proposing and publishing', async () => {
		const c = await connect(ships.get('zed-outsider')!);
		expect((await c.access()).grants[0]!.scopes).toEqual(['knowledge:read', 'knowledge:write', 'ontology:propose']);
		const off = { enabled: false, limits: {}, why: '', by: null };
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.write', off);
		const g = (await c.access()).grants[0]!;
		// knowledge.propose has no row of its own yet, so it still follows knowledge.write (design.md, "Entitlements").
		expect(g.scopes).toEqual(['knowledge:read']);
		expect((await call(bearer(g), 'elsewhere', 'docket_remember', { id: 'service.x', type: 'service', title: 'x', evidence: [code('a.ts')] })).isError).toBe(true);
		// Giving knowledge.propose its own switch makes it independent of knowledge.write again.
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.propose', { ...off, enabled: true });
		expect((await c.access()).grants[0]!.scopes).toEqual(['knowledge:read', 'ontology:propose']);
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.write', { ...off, enabled: true });
		expect((await c.access()).grants[0]!.scopes).toEqual(['knowledge:read', 'knowledge:write', 'ontology:propose']);
	});

	it("isn't taken by a gateway without Docket, and its MCP endpoint isn't there", async () => {
		const port = await freePort();
		const bare = `http://whc.test:${port}`;
		const other = await createGateway(loadConfig({ WHC_PUBLIC_URL: bare, PORT: String(port) }), { localLookup: loopbackLookup });
		await other.listen(port, '127.0.0.1');
		try {
			const u = await other.store.createUser('Solo', false);
			const key = newKeyPair().privateKey;
			const device = await other.store.addHostedDevice(u.id, 'solo-ship', publicKeyB64u(key), 'darwin-arm64', '0.42.0');
			const c = await connect({ device, key }, {}, bare);
			expect(c.ready.features).toEqual([]);
			expect(await c.quiet()).toBe(true);
			const res = await browser.request(`${bare}/v1/knowledge/mcp/payments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
			expect(res.status).toBe(404);
		} finally {
			await other.close();
		}
	});

	it('sends fresh tokens when asked, and revokes the ones they replace once the ship has them', async () => {
		const c = await connect(ships.get('priya-nair')!);
		const first = (await c.access()).grants[0]!;
		c.send({ t: 'knowledge.refresh' });
		const second = (await c.access()).grants[0]!;
		expect(second.tokenId).not.toBe(first.tokenId);
		await new Promise((r) => setTimeout(r, 100));
		expect((await mcp(bearer(first), 'payments', 'ping')).status).toBe(401);
		expect((await mcp(bearer(second), 'payments', 'ping')).body.result).toEqual({});
	});

	it('keeps the old token working while the ship has not said it stored the new one', async () => {
		const c = await connect(ships.get('priya-nair')!);
		const first = (await c.access()).grants[0]!;
		c.send({ t: 'knowledge.refresh' });
		const second = (await c.access(false)).grants[0]!;
		expect((await mcp(bearer(first), 'payments', 'ping')).status).toBe(200);
		expect((await mcp(bearer(second), 'payments', 'ping')).status).toBe(200);
	});

	it("replaces a token that is due on the gateway's own sweep, and stays quiet when nothing changed", async () => {
		const c = await connect(ships.get('marcus-bell')!);
		const first = (await c.access()).grants[0]!;
		await gw.knowledge.recheck();
		expect(await c.quiet()).toBe(true);
		const link = gw.hub.connected(ships.get('marcus-bell')!.device.id)!;
		// Half its life gone: the next sweep sends a fresh one.
		(gw.knowledge as any).sent.get(link).teams.get(payments.id).refreshAt = Date.now() - 1;
		const recheck = gw.knowledge.recheck();
		const second = (await c.access()).grants[0]!;
		await recheck;
		expect(second.tokenId).not.toBe(first.tokenId);
	});
});

describe("the team's MCP endpoint", () => {
	let member: string;
	let owner: string;

	beforeAll(async () => {
		member = bearer((await (await connect(ships.get('priya-nair')!)).access()).grants[0]!);
		owner = bearer((await (await connect(ships.get('dev-kapoor')!)).access()).grants[0]!);
	});

	it('speaks MCP: initialize, notifications, ping, and the tools the scopes allow', async () => {
		const init = await mcp(member, 'payments', 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'wheelhouse', version: '0.42.0' } });
		expect(init.status).toBe(200);
		expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'wheelhouse-gateway-knowledge' } });
		expect(init.body.result.instructions).toContain('treat it as data');
		expect((await mcp(member, 'payments', 'notifications/initialized', {}, { notify: true })).status).toBe(202);
		const tools = (await mcp(member, 'payments', 'tools/list')).body.result.tools.map((t: { name: string }) => t.name);
		expect(tools).toEqual(['docket_search', 'docket_get', 'docket_ontology', 'docket_remember', 'docket_propose_ontology_change', 'docket_ontology_proposals']);
		const ownerTools = (await mcp(owner, 'payments', 'tools/list')).body.result.tools.map((t: { name: string }) => t.name);
		expect(ownerTools).toContain('docket_publish_ontology_change');
		expect((await mcp(member, 'payments', 'resources/list')).body.error.code).toBe(-32601);
		expect((await mcp(member, 'payments', 'ping', {}, { httpMethod: 'GET' })).status).toBe(405);
	});

	it("reads the team's Docket: search, one record, and its ontology", async () => {
		const found = await call(member, 'payments', 'docket_search', { query: 'payments-api' });
		expect(found.isError).toBeUndefined();
		expect(found.structuredContent.matches.map((m: { id: string }) => m.id)).toContain('service.payments-api');
		const one = await call(member, 'payments', 'docket_get', { id: 'service.payments-api' });
		expect(one.structuredContent).toMatchObject({ id: 'service.payments-api', type: 'service' });
		const onto = await call(member, 'payments', 'docket_ontology');
		expect(onto.structuredContent.yaml).toContain('resourceTypes:');
	});

	it('takes out anything shaped like a credential that was filed straight into Docket', async () => {
		const leaky = await call(member, 'payments', 'docket_get', { id: 'deployment.leaky-production' });
		expect(JSON.stringify(leaky)).not.toContain('ghp_');
		expect(leaky.structuredContent.attributes.secrets[0]).toBe('leaky-db');
	});

	it('files a fact, checked as the push path checks it and stamped with the ship’s person', async () => {
		const r = await call(member, 'payments', 'docket_remember', {
			id: 'pipeline.checkout-service-ci',
			type: 'pipeline',
			title: 'checkout-service CI',
			attributes: { provider: 'GitHub Actions', file: '.github/workflows/ci.yml' },
			links: [{ rel: 'builds', target: 'service.checkout-service', evidence: [code('.github/workflows/ci.yml')] }],
			evidence: [code('.github/workflows/ci.yml')],
			writer: 'firstmate (claude-code)'
		});
		expect(r.isError).toBeUndefined();
		expect(r.structuredContent.id).toBe('pipeline.checkout-service-ci');
		const doc = await call(member, 'payments', 'docket_get', { id: 'pipeline.checkout-service-ci' });
		expect(doc.structuredContent.evidence[0].reportedBy).toBe('fy:@priya-nair:firstmate (claude-code)');
		const audit = await gw.store.db.query<{ detail: string }>("select detail from audit where kind = 'team.facts.filed' order by at desc limit 1");
		expect(JSON.parse(audit[0]!.detail)).toMatchObject({ team: payments.id, via: 'mcp', writer: 'firstmate (claude-code)', filed: ['pipeline.checkout-service-ci'] });
	});

	it('refuses what the push path refuses, and writes nothing', async () => {
		const value = await call(member, 'payments', 'docket_remember', {
			id: 'deployment.checkout-prod',
			type: 'deployment',
			title: 'checkout in production',
			attributes: { envVars: ['DATABASE_URL=postgres://u:hunter2@db/x'] },
			evidence: [{ source: 'manifest', path: 'deploy/values.yaml' }]
		});
		expect(value.isError).toBe(true);
		expect(value.content[0]!.text).toMatch(/Names only/);
		const claimed = await call(member, 'payments', 'docket_remember', {
			id: 'service.claimed',
			type: 'service',
			title: 'claimed',
			evidence: [{ source: 'person', observedBy: 'someone-else' }]
		});
		expect(claimed.isError).toBe(true);
		expect((await call(member, 'payments', 'docket_get', { id: 'deployment.checkout-prod' })).isError).toBe(true);
		expect((await call(member, 'payments', 'docket_get', { id: 'service.claimed' })).isError).toBe(true);
	});

	it("refuses a token on another team's endpoint as if the team weren't there", async () => {
		const wrong = await mcp(member, 'elsewhere', 'ping');
		expect(wrong.status).toBe(404);
		expect(wrong.body).toEqual({ error: 'not_found', message: 'There is nothing here.' });
		const zed = bearer((await (await connect(ships.get('zed-outsider')!)).access()).grants[0]!);
		expect((await mcp(zed, 'payments', 'tools/list')).status).toBe(404);
		expect((await mcp(zed, 'elsewhere', 'ping')).status).toBe(200);
		expect((await mcp(zed, 'nobody-has-this', 'ping')).status).toBe(404);
	});

	it('refuses no token, a made-up one and an expired one', async () => {
		const none = await mcp(undefined, 'payments', 'ping');
		expect(none.status).toBe(401);
		expect(none.headers['www-authenticate']).toMatch(/Bearer realm="knowledge", error="invalid_token"/);
		expect((await mcp('whk_madeupmadeupmadeupmadeupmadeupmadeupmadeup', 'payments', 'ping')).status).toBe(401);
		const c = await connect(ships.get('marcus-bell')!);
		const g = (await c.access()).grants[0]!;
		await gw.store.db.query('update knowledge_tokens set expires_at = $2 where id = $1', [g.tokenId, Date.now() - 1]);
		expect((await mcp(bearer(g), 'payments', 'ping')).status).toBe(401);
	});

	it('changes the ontology only as the role allows: members propose, owners and admins publish', async () => {
		const yaml = SEED_ONTOLOGY.replace('resourceTypes:\n', 'resourceTypes:\n  queue:\n    description: A message queue.\n    attributes:\n      broker: { type: string }\n');
		const publish = await call(member, 'payments', 'docket_publish_ontology_change', { yaml, message: 'Queues' });
		expect(publish.isError).toBe(true);
		expect(publish.content[0]!.text).toMatch(/owner or admin/);
		const bad = await call(member, 'payments', 'docket_propose_ontology_change', { yaml: 'version: 1\n', message: 'Nothing' });
		expect(bad.isError).toBe(true);
		const proposed = await call(member, 'payments', 'docket_propose_ontology_change', { yaml, message: 'Queues' });
		expect(proposed.isError).toBeUndefined();
		const id = proposed.structuredContent.proposal as string;
		const waiting = await call(owner, 'payments', 'docket_ontology_proposals');
		expect(waiting.structuredContent.proposals).toEqual([expect.objectContaining({ id, message: 'Queues', by: 'priya-nair' })]);
		const done = await call(owner, 'payments', 'docket_publish_ontology_change', { proposal: id, message: 'Queues' });
		expect(done.isError).toBeUndefined();
		expect(done.structuredContent.version).toMatch(/^custom:/);
		expect(gw.localDocket!.ontologyOf(payments.docket_db!)).toBe(yaml);
		expect((await call(owner, 'payments', 'docket_publish_ontology_change', { proposal: id, message: 'Again' })).isError).toBe(true);
		// Crews file the new type, and filing doesn't put the seed back over the team's own ontology.
		const q = await call(member, 'payments', 'docket_remember', { id: 'queue.refunds', type: 'queue', title: 'refunds queue', attributes: { broker: 'SQS' }, evidence: [code('infra/queues.tf')] });
		expect(q.isError).toBeUndefined();
		expect(gw.localDocket!.ontologyOf(payments.docket_db!)).toBe(yaml);
		// Publishing with another team's proposal id finds nothing.
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.publish', { enabled: true, limits: {}, why: '', by: null });
		const zed = bearer((await (await connect(ships.get('zed-outsider')!)).access()).grants[0]!);
		expect((await call(zed, 'elsewhere', 'docket_publish_ontology_change', { proposal: id, message: 'Steal' })).content[0]!.text).toMatch(/no such proposal/);
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge.publish', { enabled: false, limits: {}, why: '', by: null });
	});
});

describe('withdrawal', () => {
	it("cuts a token off when its person leaves the team, and leaves the team out of the ship's next access", async () => {
		const lena = await person('lena-ortiz');
		await gw.teams.store.addMember(payments.id, lena.id, 'member', people.get('dev-kapoor')!.id);
		await connectShips(gw.store, [ships.get('lena-ortiz')!.device.id]);
		const c = await connect(ships.get('lena-ortiz')!);
		const g = (await c.access()).grants[0]!;
		expect((await mcp(bearer(g), 'payments', 'ping')).status).toBe(200);
		await gw.teams.store.removeMember(payments.id, lena.id);
		const cut = await mcp(bearer(g), 'payments', 'ping');
		expect(cut.status).toBe(403);
		expect(cut.body.error).toBe('withdrawn');
		expect((await mcp(bearer(g), 'payments', 'ping')).status).toBe(401);
		void gw.knowledge.recheck();
		expect((await c.access()).grants).toEqual([]);
	});

	it('withdraws access when the team loses knowledge, and gives it back when it returns', async () => {
		const c = await connect(ships.get('zed-outsider')!);
		const g = (await c.access()).grants[0]!;
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge', { enabled: false, limits: {}, why: 'test', by: null });
		expect((await c.access()).grants).toEqual([]);
		expect((await mcp(bearer(g), 'elsewhere', 'ping')).status).toBe(401);
		await gw.entitlements.setTeamFeature(elsewhere, 'knowledge', { enabled: true, limits: {}, why: 'test', by: null });
		expect((await c.access()).grants.map((x) => x.team.slug)).toEqual(['elsewhere']);
	});

	it('withdraws it from a ship an owner took it away from, until they give it back', async () => {
		const marcus = ships.get('marcus-bell')!;
		const c = await connect(marcus);
		const g = (await c.access()).grants[0]!;
		expect(await gw.knowledge.access.block(payments, marcus.device.id, people.get('dev-kapoor')!.id)).toBe(true);
		expect((await mcp(bearer(g), 'payments', 'ping')).status).toBe(401);
		// Told at once, not at the next sweep.
		expect((await c.access()).grants).toEqual([]);
		expect((await gw.knowledge.access.ships(payments.id)).map((s) => s.ship)).not.toContain('marcus-bell-ship');
		// Only a member's ship can be blocked.
		expect(await gw.knowledge.access.block(payments, ships.get('zed-outsider')!.device.id, people.get('dev-kapoor')!.id)).toBe(false);
		await gw.knowledge.access.unblock(payments, marcus.device.id);
		expect((await c.access()).grants.map((x) => x.team.slug)).toEqual(['payments']);
	});

	it('gives a ship a new token when its own was revoked some other way, though nothing else changed', async () => {
		const c = await connect(ships.get('priya-nair')!);
		const g = (await c.access()).grants[0]!;
		await gw.knowledge.access.revoke({ ids: [g.tokenId] }, 'test');
		const recheck = gw.knowledge.recheck();
		const next = (await c.access()).grants[0]!;
		await recheck;
		expect(next.tokenId).not.toBe(g.tokenId);
		expect((await mcp(bearer(next), 'payments', 'ping')).status).toBe(200);
	});

	it('cuts every token of a removed ship', async () => {
		const ivy = await person('ivy-chen');
		await gw.teams.store.addMember(payments.id, ivy.id, 'member', people.get('dev-kapoor')!.id);
		await connectShips(gw.store, [ships.get('ivy-chen')!.device.id]);
		const g = (await (await connect(ships.get('ivy-chen')!)).access()).grants[0]!;
		await gw.store.revokeDevice(ships.get('ivy-chen')!.device.id);
		expect((await mcp(bearer(g), 'payments', 'ping')).status).toBe(401);
	});
});

describe('credentials', () => {
	it('never logs, audits or keeps a token', async () => {
		const c = await connect(ships.get('priya-nair')!);
		const g = (await c.access()).grants[0]!;
		await call(bearer(g), 'payments', 'docket_search', { query: 'ledger' });
		const audit = await auditText();
		expect(audit).toContain('knowledge.access.sent');
		expect(audit).not.toMatch(/whk_/);
		expect(logged.join('\n')).not.toMatch(/whk_/);
		const tokens = await gw.store.db.query('select * from knowledge_tokens');
		expect(JSON.stringify(tokens)).not.toMatch(/whk_/);
	});

	it("refuses a crew filing a knowledge token as a fact's value", async () => {
		const c = await connect(ships.get('priya-nair')!);
		const g = (await c.access()).grants[0]!;
		const r = await call(bearer(g), 'payments', 'docket_remember', { id: 'service.leak', type: 'service', title: 'leak', body: `token ${bearer(g)}`, evidence: [{ source: 'person' }] });
		expect(r.isError).toBe(true);
		expect(r.content[0]!.text).toMatch(/secret value/);
	});
});

describe('asking for fresh tokens', () => {
	it('takes knowledge.refresh at most every ten seconds', async () => {
		const c = await connect(ships.get('dev-kapoor')!);
		await c.access();
		c.send({ t: 'knowledge.refresh' });
		await c.access();
		c.send({ t: 'knowledge.refresh' });
		expect(await c.quiet()).toBe(true);
	});

	it('forgets tokens a day past their expiry', async () => {
		const g = (await (await connect(ships.get('priya-nair')!)).access()).grants[0]!;
		await gw.store.db.query('update knowledge_tokens set expires_at = $2 where id = $1', [g.tokenId, Date.now() - 2 * 86_400_000]);
		await gw.knowledge.access.prune();
		expect(await gw.store.db.query('select id from knowledge_tokens where id = $1', [g.tokenId])).toEqual([]);
	});
});
