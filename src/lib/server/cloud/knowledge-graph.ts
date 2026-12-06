import { PassThrough } from 'node:stream';
import type {
	KnowledgeGraph,
	KnowledgeGraphLink,
	KnowledgeGraphNode
} from '../../knowledge-portal';
import { KnowledgeBridge } from './knowledge-bridge';
import { KnowledgeStore } from './knowledge';
import type { CloudSettings } from './settings';

/**
 * A team's knowledge as a graph, for Knowledge's catalogue and map: its records (id, kind and
 * title) and the links between them, read through the team's knowledge MCP endpoint on the
 * gateway (wheelhouse-cloud docs/protocol.md §6.13) with this ship's grant, the same way a crew
 * reads it. The dev portal API (§6.12) answers one record or a question at a time; this is the
 * whole picture, gathered by searching the team's Docket for each kind it holds.
 *
 * Only for a team this ship holds a grant for (a member's team, never a company Viewer's); null
 * otherwise. These reads are the captain's, so they are not counted as crew usage. Kept for two
 * minutes per team, so moving between Knowledge's pages asks once.
 */

const KEEP_MS = 2 * 60_000;
/** Docket's search answers at most 50 matches, with their neighbours. */
const PER_SEARCH = 50;
const MAX_KINDS = 16;
const SIDE_BY_SIDE = 3;
const MAX_NODES = 2000;
const MAX_LINKS = 6000;

const ID = /^[a-z][a-z0-9_-]{0,39}\.[A-Za-z0-9._:-]{1,160}$/;
const REL = /^[a-z][a-z_]{0,39}$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Text as it may be shown: one line, no control characters, at most `max` long. */
function line(v: unknown, max = 200): string | null {
	if (typeof v !== 'string') return null;
	// eslint-disable-next-line no-control-regex
	const s = v.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ');
	return s.trim() ? s.trim().slice(0, max) : null;
}

/** One `docket_search` answer's records and links, checked; null when it is not one. */
export function parseSearch(
	v: unknown
): { nodes: KnowledgeGraphNode[]; links: KnowledgeGraphLink[] } | null {
	if (!isObj(v) || !Array.isArray(v.nodes)) return null;
	const nodes: KnowledgeGraphNode[] = [];
	for (const n of v.nodes.slice(0, 500)) {
		if (!isObj(n) || n.ghost === true) continue;
		const id = typeof n.id === 'string' && ID.test(n.id) ? n.id : null;
		if (!id) continue;
		const type = id.slice(0, id.indexOf('.'));
		nodes.push({ id, type, title: line(n.title) ?? id });
	}
	const links: KnowledgeGraphLink[] = [];
	for (const l of Array.isArray(v.links) ? v.links.slice(0, 2000) : []) {
		if (!isObj(l)) continue;
		const { source, rel, target } = l;
		if (typeof source !== 'string' || !ID.test(source)) continue;
		if (typeof target !== 'string' || !ID.test(target)) continue;
		if (typeof rel !== 'string' || !REL.test(rel)) continue;
		links.push({ source, rel, target });
	}
	return { nodes, links };
}

/** The records and links of several searches, each once; links only between records it has. */
export function mergeSearches(
	answers: { nodes: KnowledgeGraphNode[]; links: KnowledgeGraphLink[] }[]
): { nodes: KnowledgeGraphNode[]; links: KnowledgeGraphLink[] } {
	const nodes = new Map<string, KnowledgeGraphNode>();
	const links = new Map<string, KnowledgeGraphLink>();
	for (const a of answers) {
		for (const n of a.nodes) if (!nodes.has(n.id) && nodes.size < MAX_NODES) nodes.set(n.id, n);
		for (const l of a.links) {
			const key = `${l.source} ${l.rel} ${l.target}`;
			if (!links.has(key) && links.size < MAX_LINKS) links.set(key, l);
		}
	}
	return {
		nodes: [...nodes.values()],
		links: [...links.values()].filter((l) => nodes.has(l.source) && nodes.has(l.target))
	};
}

/** A tool's answer: its structured content, else its text read as JSON. */
function toolResult(answer: Obj | undefined): unknown {
	const r = answer && isObj(answer.result) ? answer.result : null;
	if (!r || r.isError === true) return null;
	if (isObj(r.structuredContent)) return r.structuredContent;
	const text = Array.isArray(r.content) && isObj(r.content[0]) ? r.content[0].text : null;
	try {
		return typeof text === 'string' ? JSON.parse(text) : null;
	} catch {
		return null;
	}
}

export interface GraphDeps {
	fetch?: typeof fetch;
	now?: () => number;
}

const kept = new Map<string, { at: number; graph: KnowledgeGraph }>();

/**
 * The team's graph, searching its Docket for each of `kinds` (the kinds its dev portal counts);
 * null when this ship has no grant for the team, or the gateway would not answer.
 */
export async function readTeamGraph(
	settings: Pick<CloudSettings, 'dir' | 'keychain'>,
	team: string,
	kinds: string[],
	deps: GraphDeps = {}
): Promise<KnowledgeGraph | null> {
	const now = deps.now ?? Date.now;
	const key = `${settings.dir}\n${team}`;
	const hit = kept.get(key);
	if (hit && now() - hit.at < KEEP_MS) return hit.graph;
	const store = new KnowledgeStore(settings.dir, settings.keychain);
	if (!(await store.read()).grants.some((g) => g.team.slug === team)) return null;
	const bridge = new KnowledgeBridge({
		store,
		team,
		stdin: new PassThrough(),
		stdout: new PassThrough(),
		fetch: deps.fetch,
		// A page waits a little for a fresh token, never as long as a crew would.
		refreshWaitMs: 3_000,
		callTimeoutMs: 15_000
	});
	let id = 0;
	const call = async (method: string, params: Obj) => {
		const n = ++id;
		return (await bridge.handle({ jsonrpc: '2.0', id: n, method, params })).find((a) => a.id === n);
	};
	const hello = await call('initialize', {
		protocolVersion: '2025-06-18',
		capabilities: {},
		clientInfo: { name: 'wheelhouse-knowledge', version: '1' }
	});
	if (!hello || !isObj(hello.result)) return null;
	await bridge.handle({ jsonrpc: '2.0', method: 'notifications/initialized' });
	const wanted = [...new Set(kinds.filter((k) => /^[a-z][a-z0-9_-]{0,39}$/.test(k)))].slice(
		0,
		MAX_KINDS
	);
	const answers: NonNullable<ReturnType<typeof parseSearch>>[] = [];
	// A few at a time: the gateway counts this ship's calls, and a crew may be using it too.
	for (let i = 0; i < wanted.length; i += SIDE_BY_SIDE) {
		const got = await Promise.all(
			wanted.slice(i, i + SIDE_BY_SIDE).map(async (kind) =>
				parseSearch(
					toolResult(
						await call('tools/call', {
							name: 'docket_search',
							arguments: { query: kind, limit: PER_SEARCH }
						})
					)
				)
			)
		);
		for (const g of got) if (g) answers.push(g);
	}
	if (!answers.length) return null;
	const graph: KnowledgeGraph = {
		...mergeSearches(answers),
		readAt: new Date(now()).toISOString()
	};
	kept.set(key, { at: now(), graph });
	return graph;
}

/** Forget what was kept (tests). */
export function forgetGraphs() {
	kept.clear();
}
