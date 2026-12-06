import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { knowledgeGrant } from '../../../../tests/helpers/fake-cloud-gateway';
import { forgetGraphs, mergeSearches, parseSearch, readTeamGraph } from './knowledge-graph';
import { KnowledgeStore } from './knowledge';

/**
 * Knowledge's catalogue and map read the team's whole graph through its knowledge MCP, with this
 * ship's grant: one search per kind, merged, checked, and kept a little while.
 */

const GATEWAY = 'https://gw.example.net';
const TOKEN = 'whk_' + 't'.repeat(43);
let dir: string;
let calls: { method: string; query?: string }[];

const json = (v: unknown) =>
	new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });

const search = (kind: string) => ({
	schema: 'docket-search.v1',
	nodes: [
		{ id: `${kind}.one`, title: `${kind} one: the first` },
		{ id: 'service.shared', title: 'shared' },
		{ id: 'ghost.thing', title: 'not filed', ghost: true },
		{ id: 'not an id', title: 'bad' }
	],
	links: [
		{ source: `${kind}.one`, rel: 'calls', target: 'service.shared' },
		{ source: `${kind}.one`, rel: 'calls', target: 'service.elsewhere' },
		{ source: `${kind}.one`, rel: 'Bad Rel', target: 'service.shared' }
	]
});

const fakeFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
	const body = JSON.parse(String(init?.body)) as {
		id?: number;
		method: string;
		params?: { arguments?: { query?: string } };
	};
	calls.push({ method: body.method, query: body.params?.arguments?.query });
	if (body.id === undefined) return new Response(null, { status: 202 });
	if (body.method === 'initialize')
		return json({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18' } });
	const s = search(body.params?.arguments?.query ?? '');
	return json({
		jsonrpc: '2.0',
		id: body.id,
		result: { content: [{ type: 'text', text: JSON.stringify(s) }], structuredContent: s }
	});
}) as typeof fetch;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-graph-'));
	calls = [];
	forgetGraphs();
	await new KnowledgeStore(dir).apply(
		{ t: 'knowledge.access', ref: 'r', grants: [knowledgeGrant(GATEWAY, 'payments', TOKEN)] },
		{ id: 'd-1', gateway: GATEWAY }
	);
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('a team’s graph', () => {
	it('searches each kind once, and keeps each record once with the links between them', async () => {
		const g = await readTeamGraph({ dir, keychain: null }, 'payments', ['service', 'api'], {
			fetch: fakeFetch
		});
		// Searches run side by side, so in either order.
		expect(
			calls
				.filter((c) => c.method === 'tools/call')
				.map((c) => c.query)
				.sort()
		).toEqual(['api', 'service']);
		expect(g?.nodes.map((n) => n.id).sort()).toEqual(['api.one', 'service.one', 'service.shared']);
		// A link to a record it does not have, or with a rel that is not one, is left out.
		expect(g?.links.map((l) => `${l.source} ${l.rel} ${l.target}`).sort()).toEqual([
			'api.one calls service.shared',
			'service.one calls service.shared'
		]);
		// Asked again soon, it is the same graph, without asking the gateway.
		const before = calls.length;
		await readTeamGraph({ dir, keychain: null }, 'payments', ['service'], { fetch: fakeFetch });
		expect(calls.length).toBe(before);
	});

	it('is not there for a team this ship has no grant for', async () => {
		expect(
			await readTeamGraph({ dir, keychain: null }, 'other', ['service'], { fetch: fakeFetch })
		).toBeNull();
		expect(calls).toEqual([]);
	});

	it('reads nothing into an answer that is not a search', () => {
		expect(parseSearch({ nodes: 'no' })).toBeNull();
		expect(mergeSearches([]).nodes).toEqual([]);
	});
});
