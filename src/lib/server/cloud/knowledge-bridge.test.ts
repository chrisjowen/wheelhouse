import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { knowledgeGrant } from '../../../../tests/helpers/fake-cloud-gateway';
import { KnowledgeBridge } from './knowledge-bridge';
import { KnowledgeStore } from './knowledge';

/**
 * `wheelhouse knowledge mcp <team>`: MCP over stdio to Claude Code, each
 * message passed to the team's endpoint on the gateway with the token kept
 * now, which goes nowhere else; a refused token is replaced, and access that
 * went answers with why.
 */

const GATEWAY = 'https://gw.example.net';
const URL_ = `${GATEWAY}/v1/knowledge/mcp/payments`;
const OLD = 'whk_' + 'o'.repeat(43);
const NEW = 'whk_' + 'n'.repeat(43);
const device = { id: 'd-1', gateway: GATEWAY };
const access = (token: string) => ({
	t: 'knowledge.access',
	ref: 'r',
	grants: [knowledgeGrant(GATEWAY, 'payments', token)]
});

let dir: string;
let store: KnowledgeStore;
let sent: { url: string; auth: string | null; body: unknown; protocol: string | null }[];
/** How the endpoint answers each call: by the token it carries. */
let answer: (token: string, body: Record<string, unknown>) => Response;

const fakeFetch = (async (url: string | URL | Request, init?: RequestInit) => {
	const headers = new Headers(init?.headers);
	const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
	const auth = headers.get('authorization');
	sent.push({ url: String(url), auth, body, protocol: headers.get('mcp-protocol-version') });
	return answer(auth?.replace(/^Bearer /, '') ?? '', body);
}) as typeof fetch;

const json = (v: unknown, status = 200) =>
	new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json' } });

function bridge(over: Partial<ConstructorParameters<typeof KnowledgeBridge>[0]> = {}) {
	const logs: string[] = [];
	const b = new KnowledgeBridge({
		store,
		team: 'payments',
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		fetch: fakeFetch,
		log: (l) => logs.push(l),
		refreshWaitMs: 300,
		refreshPollMs: 20,
		...over
	});
	return { b, logs };
}

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-bridge-'));
	store = new KnowledgeStore(dir);
	sent = [];
	answer = (_t, body) => json({ jsonrpc: '2.0', id: body.id, result: { ok: true } });
	await store.apply(access(OLD), device);
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('the knowledge bridge', () => {
	it('passes each call to the team’s endpoint with its token, and the answer back', async () => {
		answer = (_t, body) =>
			body.method === 'initialize'
				? json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18' } })
				: json({ jsonrpc: '2.0', id: body.id, result: { tools: [] } });
		const { b } = bridge();
		expect(await b.handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })).toEqual([
			{ jsonrpc: '2.0', id: 1, result: { protocolVersion: '2025-06-18' } }
		]);
		expect(await b.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).toEqual([
			{ jsonrpc: '2.0', id: 2, result: { tools: [] } }
		]);
		expect(sent.map((s) => [s.url, s.auth, s.protocol])).toEqual([
			[URL_, `Bearer ${OLD}`, null],
			[URL_, `Bearer ${OLD}`, '2025-06-18']
		]);
	});

	it('answers nothing for a notification the endpoint took (202)', async () => {
		answer = () => new Response(null, { status: 202 });
		const { b } = bridge();
		expect(await b.handle({ jsonrpc: '2.0', method: 'notifications/initialized' })).toEqual([]);
	});

	it('uses a token the gateway replaced since, after a 401', async () => {
		answer = (t, body) =>
			t === NEW
				? json({ jsonrpc: '2.0', id: body.id, result: 'fresh' })
				: new Response(null, { status: 401 });
		const { b } = bridge();
		await b.handle({ jsonrpc: '2.0', id: 1, method: 'ping' });
		await store.apply(access(NEW), device);
		const out = await b.handle({ jsonrpc: '2.0', id: 2, method: 'ping' });
		expect(out).toEqual([{ jsonrpc: '2.0', id: 2, result: 'fresh' }]);
	});

	it('asks for a fresh token after a 401, and waits for it', async () => {
		answer = (t, body) =>
			t === NEW
				? json({ jsonrpc: '2.0', id: body.id, result: 'fresh' })
				: new Response(null, { status: 401 });
		const { b } = bridge({ refreshWaitMs: 2000 });
		const call = b.handle({ jsonrpc: '2.0', id: 1, method: 'ping' });
		const until = Date.now() + 2000;
		while ((await store.refreshAsked()) === null && Date.now() < until) {
			await new Promise((r) => setTimeout(r, 10));
		}
		expect(await store.refreshAsked()).not.toBeNull();
		await store.apply(access(NEW), device);
		expect(await call).toEqual([{ jsonrpc: '2.0', id: 1, result: 'fresh' }]);
	});

	it('says so when no fresh token comes', async () => {
		answer = () => new Response(null, { status: 401 });
		const { b, logs } = bridge();
		const [out] = await b.handle({ jsonrpc: '2.0', id: 1, method: 'ping' });
		expect(out).toMatchObject({ id: 1, error: { code: -32000 } });
		expect((out.error as { message: string }).message).toContain('no fresh one came');
		expect(logs.join(' ')).not.toContain(OLD);
	});

	it('says access was taken away (403), and when the team has none here', async () => {
		answer = () => json({ error: 'withdrawn' }, 403);
		const { b } = bridge();
		const [withdrawn] = await b.handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
		expect((withdrawn.error as { message: string }).message).toContain('taken away');
		await store.apply({ t: 'knowledge.access', ref: 'r', grants: [] }, device);
		const [none] = await b.handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
		expect((none.error as { message: string }).message).toContain('no access to team payments');
	});

	it('serves Claude Code over stdio, a line a message, never writing the token', async () => {
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		const chunks: string[] = [];
		stdout.on('data', (c: Buffer) => chunks.push(c.toString()));
		const { b } = bridge({ stdin, stdout });
		const served = b.serve();
		stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'ping' }) + '\n');
		stdin.write('not json\n');
		stdin.end();
		await served;
		const lines = chunks
			.join('')
			.trim()
			.split('\n')
			.map((l) => JSON.parse(l));
		expect(lines).toContainEqual({ jsonrpc: '2.0', id: 7, result: { ok: true } });
		expect(lines).toContainEqual(
			expect.objectContaining({ error: { code: -32700, message: 'Parse error' } })
		);
		expect(chunks.join('')).not.toContain(OLD);
	});

	it('counts each tool call it passes on by kind and outcome, never by what was asked', async () => {
		answer = (_t, body) => {
			const params = body.params as { name: string };
			const found =
				params.name === 'docket_search'
					? { content: [{ type: 'text', text: JSON.stringify({ matches: [] }) }] }
					: { content: [{ type: 'text', text: 'ok' }] };
			return json({ jsonrpc: '2.0', id: body.id, result: found });
		};
		const counted: unknown[] = [];
		const stdin = new PassThrough();
		const stdout = new PassThrough();
		stdout.resume();
		const { b } = bridge({ stdin, stdout, usage: (e) => void counted.push(e), now: () => 0 });
		const served = b.serve();
		const call = (id: number, name: string) =>
			stdin.write(
				JSON.stringify({
					jsonrpc: '2.0',
					id,
					method: 'tools/call',
					params: { name, arguments: { query: 'secret question' } }
				}) + '\n'
			);
		call(1, 'docket_search');
		call(2, 'docket_remember');
		stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' }) + '\n');
		stdin.end();
		await served;
		expect(counted).toEqual(
			expect.arrayContaining([
				{ at: new Date(0).toISOString(), team: 'payments', kind: 'search', outcome: 'miss' },
				{ at: new Date(0).toISOString(), team: 'payments', kind: 'file', outcome: 'filed' }
			])
		);
		expect(counted).toHaveLength(2);
		expect(JSON.stringify(counted)).not.toContain('secret question');
	});
});
