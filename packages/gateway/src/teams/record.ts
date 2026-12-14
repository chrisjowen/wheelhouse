// A team's record: its Docket documents read into resources, links and the evidence behind each
// (docs/teams.md, "Evidence"). Every fact the portal shows comes from here with where it was seen and
// which crew (and for whom) filed it.
import { parse } from 'yaml';
import type { DocketDocument } from './docket.js';
import { readRelayStamp } from './facts.js';

/** One observation, as Docket stamps it: where it was seen, by which writer, for which person. */
export interface Evidence {
	source: string;
	sourceRef?: string;
	repository?: string;
	path?: string;
	lines?: string;
	symbol?: string;
	endpoint?: string;
	urls?: string[];
	commit?: string;
	note?: string;
	observedAt?: string;
	/** The writer: the crew's agent or client that filed it. */
	observedBy?: string;
	/** The person that writer acts for. */
	principal?: string;
	/** Someone else the writer said told them. */
	reportedBy?: string;
	/** Filed through Fleetyard's push path, which stamped the crew and person from the ship's own key. */
	relayed?: boolean;
}

/**
 * "Confirmed against the code": seen in a repository, at a path, pinned to a commit. Anything less
 * (a person saying so, a document, code read with no commit) is shown with its evidence, unconfirmed.
 */
export const confirmedInCode = (e: Evidence) => e.source === 'codebase' && !!e.repository && !!e.path && !!e.commit;

export interface Link {
	rel: string;
	target: string;
	evidence: Evidence[];
}

export interface Resource {
	id: string;
	type: string;
	title: string;
	attributes: Record<string, unknown>;
	links: Link[];
	evidence: Evidence[];
	body: string;
	path: string;
	updatedAt: number;
}

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 2000) : undefined);
const lines = (v: unknown) => (typeof v === 'number' ? String(v) : Array.isArray(v) ? v.join('-') : str(v));

function evidenceOf(v: unknown): Evidence[] {
	if (!Array.isArray(v)) return [];
	const out: Evidence[] = [];
	for (const e of v) {
		if (!e || typeof e !== 'object') continue;
		const o = e as Record<string, unknown>;
		const locator = o.locator && typeof o.locator === 'object' ? (o.locator as Record<string, unknown>) : {};
		const pick = (k: string) => str(o[k]) ?? str(locator[k]);
		const relay = readRelayStamp(str(o.observedBy), str(o.reportedBy));
		out.push({
			source: str(o.source) ?? 'person',
			sourceRef: pick('sourceRef'),
			repository: pick('repository'),
			path: pick('path'),
			lines: lines(o.lines ?? locator.lines),
			symbol: pick('symbol'),
			endpoint: pick('endpoint'),
			urls: Array.isArray(o.urls) ? o.urls.filter((u): u is string => typeof u === 'string').slice(0, 5) : undefined,
			commit: pick('commit'),
			note: str(o.note),
			observedAt: o.observedAt instanceof Date ? o.observedAt.toISOString() : str(o.observedAt),
			// A write Fleetyard relayed: Docket stamped Fleetyard's key; the crew and person are in its stamp.
			observedBy: relay ? relay.writer : str(o.observedBy),
			principal: relay ? relay.person : str(o.principal),
			reportedBy: relay ? undefined : str(o.reportedBy),
			...(relay ? { relayed: true } : {})
		});
	}
	return out;
}

/** A document's resource, or undefined when it doesn't declare one. */
export function readDocument(doc: DocketDocument): Resource | undefined {
	const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(doc.raw);
	if (!m) return undefined;
	let fm: Record<string, unknown>;
	try {
		const v = parse(m[1]!, { maxAliasCount: 10 });
		if (!v || typeof v !== 'object') return undefined;
		fm = v as Record<string, unknown>;
	} catch {
		return undefined;
	}
	const id = str(fm.id);
	const type = str(fm.type);
	if (!id || !type) return undefined;
	const attributes = fm.attributes && typeof fm.attributes === 'object' && !Array.isArray(fm.attributes) ? (fm.attributes as Record<string, unknown>) : {};
	const links: Link[] = [];
	for (const l of Array.isArray(fm.links) ? fm.links : []) {
		const rel = str((l as Record<string, unknown>)?.rel);
		const target = str((l as Record<string, unknown>)?.target);
		if (rel && target) links.push({ rel, target, evidence: evidenceOf((l as Record<string, unknown>).evidence) });
	}
	return {
		id,
		type,
		title: str(fm.title) ?? id,
		attributes,
		links,
		evidence: evidenceOf(fm.evidence),
		body: m[2]!.trim(),
		path: doc.path,
		updatedAt: doc.updatedAt
	};
}

/** Two documents can declare one resource: their attributes, links and evidence add up. */
function merge(a: Resource, b: Resource): Resource {
	const links = [...a.links];
	for (const l of b.links) {
		const same = links.find((x) => x.rel === l.rel && x.target === l.target);
		if (same) same.evidence.push(...l.evidence);
		else links.push(l);
	}
	return {
		...a,
		title: a.title === a.id ? b.title : a.title,
		attributes: { ...a.attributes, ...b.attributes },
		links,
		evidence: [...a.evidence, ...b.evidence],
		body: [a.body, b.body].filter(Boolean).join('\n\n'),
		updatedAt: Math.max(a.updatedAt, b.updatedAt)
	};
}

export interface Edge {
	from: Resource;
	link: Link;
}

export class TeamRecord {
	readonly resources = new Map<string, Resource>();
	private incoming = new Map<string, Edge[]>();

	constructor(
		docs: DocketDocument[],
		readonly readAt: number = Date.now()
	) {
		for (const d of docs) {
			const r = readDocument(d);
			if (!r) continue;
			const known = this.resources.get(r.id);
			this.resources.set(r.id, known ? merge(known, r) : r);
		}
		for (const r of this.resources.values()) {
			for (const link of r.links) {
				const list = this.incoming.get(link.target) ?? [];
				list.push({ from: r, link });
				this.incoming.set(link.target, list);
			}
		}
	}

	get(id: string) {
		return this.resources.get(id);
	}

	ofType(type: string): Resource[] {
		return [...this.resources.values()].filter((r) => r.type === type).sort((a, b) => a.title.localeCompare(b.title));
	}

	/** Links into a resource, from others. */
	into(id: string, rel?: string): Edge[] {
		return (this.incoming.get(id) ?? []).filter((e) => !rel || e.link.rel === rel);
	}

	/** Links out of a resource, with what they point at when the record has it. */
	out(r: Resource, rel?: string): { link: Link; to?: Resource }[] {
		return r.links.filter((l) => !rel || l.rel === rel).map((link) => ({ link, to: this.resources.get(link.target) }));
	}

	/** The title of an id the record has, or the id itself. */
	title(id: string) {
		return this.resources.get(id)?.title ?? id;
	}

	/** Everyone and every crew that filed something, and how much. */
	writers(): { writer: string; principal?: string; count: number; last?: string }[] {
		const seen = new Map<string, { writer: string; principal?: string; count: number; last?: string }>();
		for (const e of this.allEvidence()) {
			if (!e.observedBy) continue;
			const k = `${e.observedBy}\u0000${e.principal ?? ''}`;
			const w = seen.get(k) ?? { writer: e.observedBy, principal: e.principal, count: 0 };
			w.count++;
			if (e.observedAt && (!w.last || e.observedAt > w.last)) w.last = e.observedAt;
			seen.set(k, w);
		}
		return [...seen.values()].sort((a, b) => b.count - a.count);
	}

	*allEvidence(): Generator<Evidence> {
		for (const r of this.resources.values()) {
			yield* r.evidence;
			for (const l of r.links) yield* l.evidence;
		}
	}

	/** Facts filed lately, newest first: each resource or link observation with when and by whom. */
	latest(n: number): { resource: Resource; link?: Link; evidence: Evidence }[] {
		const all: { resource: Resource; link?: Link; evidence: Evidence }[] = [];
		for (const r of this.resources.values()) {
			for (const e of r.evidence) all.push({ resource: r, evidence: e });
			for (const l of r.links) for (const e of l.evidence) all.push({ resource: r, link: l, evidence: e });
		}
		return all
			.filter((x) => x.evidence.observedAt)
			.sort((a, b) => b.evidence.observedAt!.localeCompare(a.evidence.observedAt!))
			.slice(0, n);
	}
}
