import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeGateway, knowledgeGrant } from '../../../../tests/helpers/fake-cloud-gateway';
import type { Keychain } from '../keychain';
import {
	claudeConfigFile,
	KnowledgeStore,
	knowledgeView,
	parseAccess,
	readKnowledgeView,
	registerWithClaude,
	type BridgeCommand,
	type RegistrarDeps
} from './knowledge';
import { newDeviceKey } from './protocol';
import { CloudService } from './service';
import { CloudSettings } from './settings';

/**
 * Knowledge access (wheelhouse-cloud docs/protocol.md §6.13): what the gateway
 * gives is checked and kept (tokens in the Keychain or a file of their own,
 * never in the record), each team is registered with Claude Code and removed
 * when its access goes, and the page says where things stand.
 */

const GATEWAY = 'https://gw.example.net';
const TOKEN = 'whk_' + 'a'.repeat(43);
const access = (grants: Record<string, unknown>[]) => ({
	t: 'knowledge.access',
	ref: 'r-1',
	schema: 'fleetyard-knowledge.v1',
	grants
});
const until = async (f: () => boolean | Promise<boolean>, ms = 3000) => {
	const end = Date.now() + ms;
	while (!(await f())) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 10));
	}
};

/** A Keychain in memory. */
function memoryKeychain(): Keychain & { items: Map<string, string> } {
	const items = new Map<string, string>();
	return {
		items,
		where: 'memory',
		get: async (a) => items.get(a) ?? null,
		set: async (a, s) => void items.set(a, s),
		remove: async (a) => items.delete(a)
	};
}

/** `claude mcp` as far as registering needs it: it edits the user config file it reads. */
function fakeClaude(env: NodeJS.ProcessEnv, calls: string[][]): RegistrarDeps {
	return {
		claude: '/fake/claude',
		env,
		run: async (args) => {
			calls.push(args);
			const file = claudeConfigFile(env);
			const cfg = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
			cfg.mcpServers ??= {};
			if (args[1] === 'add-json') cfg.mcpServers[args[4]] = JSON.parse(args[5]);
			if (args[1] === 'remove') delete cfg.mcpServers[args[4]];
			await writeFile(file, JSON.stringify(cfg));
			return { ok: true, message: '' };
		}
	};
}

const bridge: BridgeCommand = (slug) => ({
	command: '/usr/bin/node',
	args: ['/opt/wheelhouse/dist/cli.js', 'knowledge', 'mcp', slug]
});

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-knowledge-'));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('reading knowledge.access', () => {
	it('takes the grants the gateway sent, with each token apart', () => {
		const r = parseAccess(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), GATEWAY);
		expect(r).toMatchObject({
			ok: true,
			grants: [
				{
					team: { slug: 'payments', name: 'payments team', role: 'member' },
					url: `${GATEWAY}/v1/knowledge/mcp/payments`,
					token: TOKEN,
					scopes: ['knowledge:read', 'knowledge:write', 'ontology:propose']
				}
			]
		});
	});

	it('refuses the whole set for one grant whose endpoint is not this gateway’s for its team', () => {
		const elsewhere = knowledgeGrant('https://evil.example', 'payments', TOKEN);
		const otherTeam = {
			...knowledgeGrant(GATEWAY, 'payments', TOKEN),
			mcp: {
				url: `${GATEWAY}/v1/knowledge/mcp/data`,
				transport: 'streamable-http',
				headers: { authorization: `Bearer ${TOKEN}` }
			}
		};
		for (const bad of [elsewhere, otherTeam]) {
			const r = parseAccess(access([knowledgeGrant(GATEWAY, 'data', TOKEN), bad]), GATEWAY);
			expect(r).toEqual({ ok: false, reason: expect.stringContaining('grant 1') });
		}
	});

	it('refuses a grant without a bearer token, a team given twice, or another transport', () => {
		const noBearer = {
			...knowledgeGrant(GATEWAY, 'payments', TOKEN),
			mcp: { url: `${GATEWAY}/v1/knowledge/mcp/payments`, transport: 'streamable-http' }
		};
		const sse = {
			...knowledgeGrant(GATEWAY, 'payments', TOKEN),
			mcp: {
				url: `${GATEWAY}/v1/knowledge/mcp/payments`,
				transport: 'sse',
				headers: { authorization: `Bearer ${TOKEN}` }
			}
		};
		const twice = [knowledgeGrant(GATEWAY, 'p', TOKEN), knowledgeGrant(GATEWAY, 'p', TOKEN)];
		for (const grants of [[noBearer], [sse], twice]) {
			expect(parseAccess(access(grants), GATEWAY).ok).toBe(false);
		}
		expect(parseAccess({ t: 'knowledge.access', grants: 'all' }, GATEWAY).ok).toBe(false);
	});

	it('takes an empty set: everything withdrawn', () => {
		expect(parseAccess(access([]), GATEWAY)).toEqual({ ok: true, grants: [] });
	});
});

describe('keeping it', () => {
	const device = { id: 'd-1', gateway: GATEWAY };

	it('keeps each token in the Keychain and the rest in knowledge.json, without a token', async () => {
		const keychain = memoryKeychain();
		const store = new KnowledgeStore(dir, keychain);
		const r = await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		expect(r.stored).toEqual({ ok: true });
		expect([...keychain.items.values()]).toEqual([TOKEN]);
		expect(await store.token('payments')).toBe(TOKEN);
		const file = await readFile(store.file, 'utf8');
		expect(file).not.toContain(TOKEN);
		expect(JSON.parse(file)).toMatchObject({
			deviceId: 'd-1',
			offered: true,
			grants: [{ team: { slug: 'payments' }, tokenId: expect.stringMatching(/^id-/) }]
		});
	});

	it('keeps a token in a file only the captain can read when there is no Keychain', async () => {
		const store = new KnowledgeStore(dir);
		await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		const file = path.join(dir, 'knowledge', 'payments.token');
		expect((await stat(file)).mode & 0o777).toBe(0o600);
		expect((await stat(path.join(dir, 'knowledge'))).mode & 0o777).toBe(0o700);
		expect(await store.token('payments')).toBe(TOKEN);
	});

	it('replaces the set: a team left out is withdrawn and its token deleted', async () => {
		const keychain = memoryKeychain();
		const store = new KnowledgeStore(dir, keychain, () => Date.parse('2026-11-30T10:00:00Z'));
		const other = 'whk_' + 'b'.repeat(43);
		await store.apply(
			access([knowledgeGrant(GATEWAY, 'payments', TOKEN), knowledgeGrant(GATEWAY, 'data', other)]),
			device
		);
		const { record } = await store.apply(access([knowledgeGrant(GATEWAY, 'data', other)]), device);
		expect(record!.grants.map((g) => g.team.slug)).toEqual(['data']);
		expect(record!.withdrawn).toEqual([
			{ slug: 'payments', name: 'payments team', at: '2026-11-30T10:00:00.000Z' }
		]);
		expect(await store.token('payments')).toBeNull();
		expect([...keychain.items.values()]).toEqual([other]);
		// Given back, it is no longer listed as withdrawn.
		const back = await store.apply(
			access([knowledgeGrant(GATEWAY, 'data', other), knowledgeGrant(GATEWAY, 'payments', TOKEN)]),
			device
		);
		expect(back.record!.withdrawn).toEqual([]);
	});

	it('answers a bad set with why, keeping what it had', async () => {
		const store = new KnowledgeStore(dir);
		await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		const r = await store.apply(
			access([knowledgeGrant('https://evil.example', 'x', TOKEN)]),
			device
		);
		expect(r.stored.ok).toBe(false);
		expect((await store.read()).grants.map((g) => g.team.slug)).toEqual(['payments']);
	});

	it('withdraws everything when the gateway stops giving knowledge access', async () => {
		const store = new KnowledgeStore(dir);
		await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		expect(await store.offered(device, true)).toBe(false);
		expect(await store.offered(device, false)).toBe(true);
		const r = await store.read();
		expect(r.grants).toEqual([]);
		expect(r.withdrawn.map((w) => w.slug)).toEqual(['payments']);
		expect(await store.token('payments')).toBeNull();
	});

	it('forgets another device’s grants, and everything when cleared', async () => {
		const store = new KnowledgeStore(dir);
		await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		await store.offered({ id: 'd-2', gateway: GATEWAY }, true);
		expect(await store.token('payments')).toBeNull();
		expect(await store.read()).toMatchObject({ deviceId: 'd-2', grants: [], withdrawn: [] });
		await store.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), device);
		await store.clear();
		expect(await store.read()).toMatchObject({ deviceId: null, grants: [] });
		expect(await store.token('payments')).toBeNull();
	});

	it('notes a bridge’s ask for fresh tokens', async () => {
		const store = new KnowledgeStore(dir);
		expect(await store.refreshAsked()).toBeNull();
		await store.askRefresh('payments');
		expect(await store.refreshAsked()).toEqual(expect.any(Number));
	});
});

describe('registering each team with Claude Code', () => {
	let env: NodeJS.ProcessEnv;
	let calls: string[][];
	const servers = async () =>
		JSON.parse(await readFile(claudeConfigFile(env), 'utf8')).mcpServers as Record<string, unknown>;
	beforeEach(() => {
		env = { HOME: dir, CLAUDE_CONFIG_DIR: dir };
		calls = [];
	});

	it('adds a stdio server per team that names a command, never a token', async () => {
		const r = await registerWithClaude(
			[{ team: { slug: 'payments' } }],
			bridge,
			[],
			fakeClaude(env, calls)
		);
		expect(r).toEqual({ servers: ['docket-payments'], error: null });
		expect(calls[0].slice(0, 5)).toEqual(['mcp', 'add-json', '--scope', 'user', 'docket-payments']);
		expect(await servers()).toEqual({
			'docket-payments': {
				type: 'stdio',
				command: '/usr/bin/node',
				args: ['/opt/wheelhouse/dist/cli.js', 'knowledge', 'mcp', 'payments']
			}
		});
	});

	it('leaves a server that already matches, and updates one whose command moved', async () => {
		const deps = fakeClaude(env, calls);
		await registerWithClaude([{ team: { slug: 'payments' } }], bridge, [], deps);
		calls.length = 0;
		await registerWithClaude([{ team: { slug: 'payments' } }], bridge, ['docket-payments'], deps);
		expect(calls).toEqual([]);
		const moved: BridgeCommand = (slug) => ({
			command: '/usr/bin/node',
			args: ['/new/cli.js', slug]
		});
		await registerWithClaude([{ team: { slug: 'payments' } }], moved, ['docket-payments'], deps);
		expect(calls.map((c) => c[1])).toEqual(['remove', 'add-json']);
		expect((await servers())['docket-payments']).toMatchObject({
			args: ['/new/cli.js', 'payments']
		});
	});

	it('removes the servers it added for teams no longer granted, and only those', async () => {
		const deps = fakeClaude(env, calls);
		await writeFile(
			claudeConfigFile(env),
			JSON.stringify({ mcpServers: { serena: { command: 'serena' } } })
		);
		await registerWithClaude([{ team: { slug: 'payments' } }], bridge, [], deps);
		const r = await registerWithClaude([], bridge, ['docket-payments'], deps);
		expect(r).toEqual({ servers: [], error: null });
		expect(Object.keys(await servers())).toEqual(['serena']);
	});

	it('leaves alone a server of that name it did not add, and says so', async () => {
		const deps = fakeClaude(env, calls);
		await writeFile(
			claudeConfigFile(env),
			JSON.stringify({ mcpServers: { 'docket-payments': { type: 'http', url: 'x' } } })
		);
		const r = await registerWithClaude([{ team: { slug: 'payments' } }], bridge, [], deps);
		expect(r.servers).toEqual([]);
		expect(r.error).toContain('did not add');
		expect(calls).toEqual([]);
	});

	it('says when Claude Code is not installed', async () => {
		const r = await registerWithClaude([{ team: { slug: 'payments' } }], bridge, [], {
			claude: null,
			env
		});
		expect(r.error).toContain('not installed');
	});
});

describe('the page’s view', () => {
	const paired = { id: 'd-1', gateway: GATEWAY };
	const now = Date.parse('2026-11-30T10:00:00Z');
	const store = () => new KnowledgeStore(dir, null, () => now);

	it('is connected with a team, and says when its token expired', async () => {
		const s = store();
		const { record } = await s.apply(
			access([knowledgeGrant(GATEWAY, 'payments', TOKEN, { now })]),
			paired
		);
		const v = knowledgeView(record!, { paired, online: true, now });
		expect(v).toMatchObject({
			state: 'connected',
			online: true,
			teams: [{ slug: 'payments', server: 'docket-payments', expired: false }]
		});
		expect(
			knowledgeView(record!, { paired, online: false, now: now + 3_600_001 }).teams[0].expired
		).toBe(true);
	});

	it('says not in a team, access removed, not offered, or not heard yet', async () => {
		const s = store();
		expect(knowledgeView(await s.read(), { paired, online: false, now }).state).toBe('waiting');
		await s.offered(paired, false);
		expect(knowledgeView(await s.read(), { paired, online: true, now }).state).toBe('not-offered');
		await s.apply(access([]), paired);
		expect(knowledgeView(await s.read(), { paired, online: true, now }).state).toBe('not-in-team');
		await s.apply(access([knowledgeGrant(GATEWAY, 'payments', TOKEN)]), paired);
		await s.apply(access([]), paired);
		expect(knowledgeView(await s.read(), { paired, online: true, now })).toMatchObject({
			state: 'removed',
			withdrawn: [{ slug: 'payments' }]
		});
		expect(knowledgeView(await s.read(), { paired: null, online: false, now }).state).toBe(
			'not-paired'
		);
	});
});

describe('through the connector', () => {
	let gw: FakeGateway;
	let settings: CloudSettings;
	let service: CloudService | null = null;
	let env: NodeJS.ProcessEnv;
	let calls: string[][];
	const logs: string[] = [];
	const store = () => new KnowledgeStore(settings.dir);

	beforeEach(async () => {
		gw = await FakeGateway.start();
		settings = new CloudSettings(path.join(dir, 'cloud'));
		env = { HOME: dir, CLAUDE_CONFIG_DIR: dir };
		calls = [];
		logs.length = 0;
		const key = newDeviceKey();
		gw.devices.set('d-1', { publicKey: key.publicKey, name: 'Mac', revoked: false });
		await settings.setKey(key);
		await settings.update((s) => {
			s.enabled = true;
			s.started = true;
			s.gateway = gw.origin;
			s.device = {
				id: 'd-1',
				name: 'Mac',
				gateway: gw.origin,
				publicKey: key.publicKey,
				user: 'Captain',
				pairedAt: new Date().toISOString(),
				pins: null,
				pinnedAt: null,
				pending: null,
				undelivered: []
			};
		});
	});
	afterEach(async () => {
		await service?.stop();
		service = null;
		await gw.stop();
	});

	const start = async (switchedOn?: () => Promise<boolean>) => {
		const next = gw.nextSocket();
		service = new CloudService({
			settings,
			version: '9.9.9',
			appPort: () => 1,
			previewPorts: async () => new Set(),
			log: (l) => logs.push(l),
			pollMs: 50,
			knowledge: { command: bridge, registrar: fakeClaude(env, calls), switchedOn }
		});
		await service.start();
		return next;
	};

	it('asks for knowledge, keeps what the gateway gives, answers knowledge.stored and registers it', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		const sock = await start();
		expect(gw.connects[0].features).toContain('knowledge');
		await until(() => sock.controls.some((m) => m.t === 'knowledge.stored'));
		expect(sock.controls.find((m) => m.t === 'knowledge.stored')).toMatchObject({ ok: true });
		expect(await store().token('payments')).toBe(TOKEN);
		await until(async () => (await store().read()).registration?.servers.length === 1);
		expect(calls.map((c) => c[4])).toEqual(['docket-payments']);
		const v = await readKnowledgeView(settings);
		expect(v).toMatchObject({ state: 'connected', teams: [{ slug: 'payments' }] });
		expect(logs.join('\n')).not.toContain(TOKEN);
	});

	it('removes a team’s server when its access is withdrawn', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		const sock = await start();
		await until(async () => (await store().read()).registration?.servers.length === 1);
		sock.grantKnowledge([]);
		await until(async () => (await store().read()).registration?.servers.length === 0);
		expect(calls.map((c) => c[1])).toEqual(['add-json', 'remove']);
		expect((await readKnowledgeView(settings)).state).toBe('removed');
	});

	it('passes a bridge’s ask for fresh tokens on as knowledge.refresh', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		const sock = await start();
		await until(() => sock.controls.some((m) => m.t === 'knowledge.stored'));
		await store().askRefresh('payments');
		await until(() => sock.controls.some((m) => m.t === 'knowledge.refresh'));
	});

	it('never asks for knowledge without being given a bridge command', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		const next = gw.nextSocket();
		service = new CloudService({
			settings,
			version: '9.9.9',
			appPort: () => 1,
			previewPorts: async () => new Set(),
			log: () => {},
			pollMs: 50
		});
		await service.start();
		await next;
		expect(gw.connects[0].features).not.toContain('knowledge');
	});

	it('removes every team’s server while Fleet is off, and brings them back when it is on', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		let fleet = true;
		await start(async () => fleet);
		await until(async () => (await store().read()).registration?.servers.length === 1);
		fleet = false;
		await until(async () => (await store().read()).registration?.servers.length === 0);
		// The access itself is kept: only the servers go.
		expect(await store().token('payments')).toBe(TOKEN);
		fleet = true;
		await until(async () => (await store().read()).registration?.servers.length === 1);
		expect(calls.map((c) => c[1])).toEqual(['add-json', 'remove', 'add-json']);
	});

	it('forgets every team and its server once this ship is unpaired', async () => {
		gw.knowledge = () => [knowledgeGrant(gw.origin, 'payments', TOKEN)];
		await start();
		await until(async () => (await store().read()).registration?.servers.length === 1);
		await settings.update((s) => (s.device = null));
		await until(async () => (await store().read()).registration?.servers.length === 0);
		expect(await store().token('payments')).toBeNull();
		expect((await store().read()).deviceId).toBeNull();
	});
});
