/**
 * Knowledge's pages as pictures rather than text: the team's records as a graph (read through
 * its knowledge MCP, server/cloud/knowledge-graph.ts), and what the home, the catalogue and the
 * map draw from it. Everything here is worked out from the graph alone, so it runs on the server
 * or in the page alike.
 */

/** One record of the team's knowledge, as its search names it. */
export interface KnowledgeGraphNode {
	id: string;
	/** Its kind: the part of its id before the dot (`service`, `api`, …). */
	type: string;
	title: string;
}

/** One link between two records: `source` `rel` `target`, such as a service that calls another. */
export interface KnowledgeGraphLink {
	source: string;
	rel: string;
	target: string;
}

export interface KnowledgeGraph {
	nodes: KnowledgeGraphNode[];
	links: KnowledgeGraphLink[];
	readAt: string;
}

/** A kind of record as the pages show it: its words and its colour (a CSS colour token). */
export interface KindStyle {
	one: string;
	many: string;
	tone: string;
}

const KINDS: Record<string, KindStyle> = {
	service: { one: 'Service', many: 'Services', tone: 'var(--gold)' },
	api: { one: 'API', many: 'APIs', tone: 'var(--working)' },
	datastore: { one: 'Datastore', many: 'Datastores', tone: 'var(--teal)' },
	pipeline: { one: 'Pipeline', many: 'Pipelines', tone: 'var(--helm-amber)' },
	deployment: { one: 'Deployment', many: 'Deployments', tone: 'var(--helm-cool)' },
	environment: { one: 'Environment', many: 'Environments', tone: 'var(--success)' },
	repository: { one: 'Repository', many: 'Repositories', tone: 'var(--seg-build)' },
	library: { one: 'Library', many: 'Libraries', tone: 'var(--danger)' },
	flow: { one: 'Flow', many: 'Flows', tone: 'var(--seg-captain)' },
	doc: { one: 'Doc', many: 'Docs', tone: 'var(--muted-foreground)' },
	person: { one: 'Person', many: 'People', tone: 'var(--foreground)' },
	team: { one: 'Team', many: 'Teams', tone: 'var(--foreground)' }
};

/** The order kinds are shown in: the systems first, then how they ship, then the rest. */
export const KIND_ORDER = Object.keys(KINDS);

export function kindStyle(type: string): KindStyle {
	if (KINDS[type]) return KINDS[type];
	const word = type.charAt(0).toUpperCase() + type.slice(1).replace(/[_-]/g, ' ');
	return { one: word, many: `${word}s`, tone: 'var(--muted-foreground)' };
}

/** Kinds by how they are shown: known ones in their order, any other after them by name. */
export function byKind<T extends { type: string }>(xs: T[]): T[] {
	const at = (t: string) => {
		const i = KIND_ORDER.indexOf(t);
		return i < 0 ? KIND_ORDER.length : i;
	};
	return [...xs].sort((a, b) => at(a.type) - at(b.type) || a.type.localeCompare(b.type));
}

/**
 * A title as crews write it, "name: what it is", split into a short name and the words after.
 * Without a colon early on, all of it is the name.
 */
export function splitTitle(title: string): { name: string; about: string } {
	const i = title.indexOf(': ');
	if (i > 0 && i <= 60) return { name: title.slice(0, i), about: title.slice(i + 2) };
	return { name: title, about: '' };
}

/**
 * An API's name as a method and what follows it, when its name has one: "Fleetyard POST /v1/crew"
 * is POST and "/v1/crew". Without a method, all of it is the label.
 */
export function apiLabel(name: string): { method: string | null; label: string } {
	const m = /(?:^|\s)(GET|POST|PUT|PATCH|DELETE|WSS|SSE)\s+(\S.*)$/i.exec(name.trim());
	return m ? { method: m[1].toUpperCase(), label: m[2] } : { method: null, label: name };
}

/** A record in the catalogue: what it is, who owns it, where its code lives, how linked it is. */
export interface CatalogEntry extends KnowledgeGraphNode {
	name: string;
	about: string;
	owner: KnowledgeGraphNode | null;
	repo: KnowledgeGraphNode | null;
	/** The service it belongs to: what exposes an API, builds a pipeline's output, … */
	partOf: KnowledgeGraphNode | null;
	links: number;
}

export function catalog(g: KnowledgeGraph): CatalogEntry[] {
	const byId = new Map(g.nodes.map((n) => [n.id, n]));
	const out = new Map<string, KnowledgeGraphLink[]>();
	const into = new Map<string, KnowledgeGraphLink[]>();
	for (const l of g.links) {
		out.set(l.source, [...(out.get(l.source) ?? []), l]);
		into.set(l.target, [...(into.get(l.target) ?? []), l]);
	}
	const first = (ls: KnowledgeGraphLink[] | undefined, rel: string, side: 'source' | 'target') => {
		const l = ls?.find((x) => x.rel === rel);
		return l ? (byId.get(l[side]) ?? null) : null;
	};
	return byKind(g.nodes).map((n) => {
		const outs = out.get(n.id);
		const ins = into.get(n.id);
		// A team owner says less than a person's name when both are filed: the person first.
		const owners = (outs ?? []).filter((l) => l.rel === 'owned_by').map((l) => byId.get(l.target));
		const owner = owners.find((o) => o?.type === 'person') ?? owners[0] ?? null;
		return {
			...n,
			...splitTitle(n.title),
			owner,
			repo: first(outs, 'lives_in', 'target'),
			partOf:
				n.type === 'api'
					? first(ins, 'exposes', 'source')
					: n.type === 'deployment'
						? first(outs, 'deploys', 'target')
						: n.type === 'pipeline'
							? first(outs, 'builds', 'target')
							: null,
			links: (outs?.length ?? 0) + (ins?.length ?? 0)
		};
	});
}

/** Who owns how much: each owner and how many records name them, most first. */
export function owners(g: KnowledgeGraph): { owner: KnowledgeGraphNode; n: number }[] {
	const byId = new Map(g.nodes.map((n) => [n.id, n]));
	const counts = new Map<string, number>();
	for (const l of g.links)
		if (l.rel === 'owned_by' && byId.has(l.target))
			counts.set(l.target, (counts.get(l.target) ?? 0) + 1);
	return [...counts]
		.map(([id, n]) => ({ owner: byId.get(id)!, n }))
		.sort((a, b) => b.n - a.n || a.owner.title.localeCompare(b.owner.title));
}

/** How many records of the graph no owner is filed for. */
export function unowned(g: KnowledgeGraph): number {
	const owned = new Set(g.links.filter((l) => l.rel === 'owned_by').map((l) => l.source));
	return g.nodes.filter((n) => n.type !== 'person' && n.type !== 'team' && !owned.has(n.id)).length;
}

// ---- the map ----

/** The kinds the map draws as systems, and the links it draws between them. */
const MAP_KINDS = new Set(['service', 'datastore']);
export type MapRel = 'calls' | 'depends_on';

export interface MapNode extends KnowledgeGraphNode {
	name: string;
	lane: number;
	x: number;
	y: number;
}

export interface MapEdge {
	source: string;
	target: string;
	rel: MapRel;
}

export interface MapLane {
	/** The repository its systems live in, or null for the lane of everything else. */
	repo: KnowledgeGraphNode | null;
	label: string;
	x: number;
}

export interface KnowledgeMap {
	lanes: MapLane[];
	nodes: MapNode[];
	edges: MapEdge[];
	width: number;
	height: number;
}

export const MAP = { laneWidth: 220, nodeHeight: 46, gap: 18, top: 64, pad: 24 } as const;

/**
 * The team's systems as a map: one lane per repository their code lives in (a datastore in the
 * lane of the service that uses it most), everything else in a last lane, and the calls and
 * depends-on links between them. A call to an API is drawn to the service that exposes it.
 */
export function knowledgeMap(g: KnowledgeGraph): KnowledgeMap {
	const byId = new Map(g.nodes.map((n) => [n.id, n]));
	const exposedBy = new Map<string, string>();
	for (const l of g.links) if (l.rel === 'exposes') exposedBy.set(l.target, l.source);
	const systems = g.nodes.filter((n) => MAP_KINDS.has(n.type));
	const isSystem = new Set(systems.map((n) => n.id));

	const edges = new Map<string, MapEdge>();
	for (const l of g.links) {
		if (l.rel !== 'calls' && l.rel !== 'depends_on') continue;
		const target = isSystem.has(l.target) ? l.target : exposedBy.get(l.target);
		if (!isSystem.has(l.source) || !target || !isSystem.has(target) || target === l.source)
			continue;
		const rel = l.rel as MapRel;
		edges.set(`${l.source} ${rel} ${target}`, { source: l.source, target, rel });
	}

	// Each service's repository; a datastore's is the one most of its users live in.
	const repoOf = new Map<string, string>();
	for (const l of g.links)
		if (l.rel === 'lives_in' && isSystem.has(l.source) && byId.has(l.target))
			repoOf.set(l.source, l.target);
	for (const n of systems) {
		if (repoOf.has(n.id)) continue;
		const votes = new Map<string, number>();
		for (const e of edges.values()) {
			const other = e.target === n.id ? e.source : e.source === n.id ? e.target : null;
			const r = other ? repoOf.get(other) : undefined;
			if (r && n.type === 'datastore') votes.set(r, (votes.get(r) ?? 0) + 1);
		}
		const best = [...votes].sort((a, b) => b[1] - a[1])[0];
		if (best) repoOf.set(n.id, best[0]);
	}

	const counts = new Map<string, number>();
	for (const r of repoOf.values()) counts.set(r, (counts.get(r) ?? 0) + 1);
	const repos = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
	const lanes: MapLane[] = repos.map(([id], i) => ({
		repo: byId.get(id)!,
		label: splitTitle(byId.get(id)!.title).name,
		x: MAP.pad + i * MAP.laneWidth
	}));
	const loose = systems.filter((n) => !repoOf.has(n.id));
	if (loose.length)
		lanes.push({ repo: null, label: 'Elsewhere', x: MAP.pad + lanes.length * MAP.laneWidth });
	const laneOf = (n: KnowledgeGraphNode) => {
		const r = repoOf.get(n.id);
		return r ? repos.findIndex(([id]) => id === r) : lanes.length - 1;
	};

	// Services first in each lane, then datastores, each by name.
	const placed = new Map<number, number>();
	const nodes: MapNode[] = [...systems]
		.sort(
			(a, b) =>
				Number(a.type !== 'service') - Number(b.type !== 'service') ||
				splitTitle(a.title).name.localeCompare(splitTitle(b.title).name)
		)
		.map((n) => {
			const lane = laneOf(n);
			const row = placed.get(lane) ?? 0;
			placed.set(lane, row + 1);
			return {
				...n,
				name: shortName(n.title),
				lane,
				x: MAP.pad + lane * MAP.laneWidth + 10,
				y: MAP.top + row * (MAP.nodeHeight + MAP.gap)
			};
		});
	const rows = Math.max(1, ...placed.values());
	return {
		lanes,
		nodes,
		edges: [...edges.values()],
		width: MAP.pad * 2 + Math.max(1, lanes.length) * MAP.laneWidth,
		height: MAP.top + rows * (MAP.nodeHeight + MAP.gap) + MAP.pad
	};
}

/** What a system reaches and what reaches it on the map. */
export function neighbours(
	m: KnowledgeMap,
	id: string
): { reaches: MapNode[]; reachedBy: MapNode[] } {
	const byId = new Map(m.nodes.map((n) => [n.id, n]));
	const pick = (ids: string[]) => ids.flatMap((x) => (byId.has(x) ? [byId.get(x)!] : []));
	return {
		reaches: pick(m.edges.filter((e) => e.source === id).map((e) => e.target)),
		reachedBy: pick(m.edges.filter((e) => e.target === id).map((e) => e.source))
	};
}

/**
 * The graph cut down for a small map: the `lanes` busiest repositories' lanes, and in each its
 * `perLane` busiest systems (by calls and dependencies between systems).
 */
export function busiest(g: KnowledgeGraph, lanes = 3, perLane = 3): KnowledgeGraph {
	const full = knowledgeMap(g);
	const degree = new Map<string, number>();
	for (const e of full.edges)
		for (const id of [e.source, e.target]) degree.set(id, (degree.get(id) ?? 0) + 1);
	const deg = (id: string) => degree.get(id) ?? 0;
	const top = full.lanes
		.map((lane, i) => ({
			lane,
			nodes: full.nodes
				.filter((n) => n.lane === i && deg(n.id) > 0)
				.sort((a, b) => deg(b.id) - deg(a.id) || a.name.localeCompare(b.name))
				.slice(0, perLane)
		}))
		.filter((x) => x.lane.repo && x.nodes.length)
		.sort(
			(a, b) =>
				b.nodes.reduce((n, x) => n + deg(x.id), 0) - a.nodes.reduce((n, x) => n + deg(x.id), 0)
		)
		.slice(0, lanes);
	const keep = new Set(top.flatMap((x) => [x.lane.repo!.id, ...x.nodes.map((n) => n.id)]));
	return {
		...g,
		nodes: g.nodes.filter((x) => keep.has(x.id) || x.type === 'api'),
		links: g.links.filter((l) => l.rel === 'exposes' || (keep.has(l.source) && keep.has(l.target)))
	};
}

/** A record's name without the words in brackets after it: "Docket Cloud worker (docketcloud.io)" is "Docket Cloud worker". */
export const shortName = (title: string) =>
	splitTitle(title).name.replace(/\s*\([^)]*\)\s*$/, '') || splitTitle(title).name;

/** A few questions worth asking of this graph, in the team's own names. */
export function suggestedQuestions(g: KnowledgeGraph | null): string[] {
	if (!g) return ['What do we run?', 'Who owns what?', 'Where does it deploy?'];
	const m = knowledgeMap(g);
	const top = [...m.nodes]
		.filter((n) => n.type === 'service')
		.sort(
			(a, b) =>
				m.edges.filter((e) => e.source === b.id || e.target === b.id).length -
					m.edges.filter((e) => e.source === a.id || e.target === a.id).length ||
				a.name.localeCompare(b.name)
		)
		.slice(0, 2)
		.map((n) => shortName(n.title));
	const store = g.nodes.find((n) => n.type === 'datastore');
	return [
		...(top[0] ? [`What does ${top[0]} call?`] : []),
		...(top[1] ? [`Who owns ${top[1]}?`] : []),
		...(store ? [`What uses ${shortName(store.title)}?`] : []),
		'How do we deploy?'
	].slice(0, 4);
}

/** A crew as people say it: "firstmate crew kn-survey-docket (claude-code)" is "kn-survey-docket". */
export function crewName(filedBy: string | null): string {
	if (!filedBy) return 'someone';
	return (
		filedBy
			.replace(/^(firstmate crew|crewmate|firstmate)\s+/i, '')
			.replace(/\s*\([^)]*\)\s*$/, '')
			.trim() || filedBy
	);
}

/** What crews filed lately, one row a record (newest first), with how many of its facts were filed. */
export function filedLately<T extends { id: string }>(latest: T[]): (T & { more: number })[] {
	const rows: (T & { more: number })[] = [];
	for (const f of latest) {
		const row = rows.find((r) => r.id === f.id);
		if (row) row.more++;
		else rows.push({ ...f, more: 0 });
	}
	return rows;
}
