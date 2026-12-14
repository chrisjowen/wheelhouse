// What the dev portal says about one record, as plain data (docs/teams.md, "Wheelhouse's API"): its
// owners, its facts and links with their evidence, how it touches the person asking, and what is not
// known yet. Fleetyard's own pages and the API a member's Wheelhouse reads both use these, so the two
// never disagree about what is known.
import { NAME_LISTS, isName, looksSecret } from './facts.js';
import { typeName } from './ontology.js';
import { confirmedInCode, type Evidence, type Link, type Resource, type TeamRecord } from './record.js';

// ---- what the portal never shows ----

/**
 * A record's attributes as the portal shows them: secret and environment variable lists keep names
 * only, and any text that looks like a credential is left out. Crews' facts pass the same check on
 * the way in (facts.ts); this keeps anything filed straight into Docket to the same rule.
 */
export function shownAttributes(attributes: Record<string, unknown>): { attributes: Record<string, unknown>; hidden: number } {
	const out: Record<string, unknown> = {};
	let hidden = 0;
	for (const [k, v] of Object.entries(attributes)) {
		if (NAME_LISTS.has(k)) {
			const list = Array.isArray(v) ? v : [v];
			const names = list.filter((x): x is string => typeof x === 'string' && isName(x));
			hidden += list.length - names.length;
			out[k] = names;
		} else if (typeof v === 'string' && looksSecret(v)) hidden++;
		else if (Array.isArray(v) && v.some((x) => typeof x === 'string' && looksSecret(x))) hidden++;
		else out[k] = v;
	}
	return { attributes: out, hidden };
}

// ---- owners, gaps and how a record touches you ----

const rels = (record: TeamRecord, r: Resource, names: string[]) => names.flatMap((rel) => record.out(r, rel));

/** Who owns a record: its own owned_by links, or for an API with none, the owners of the service exposing it. */
export function ownersOf(record: TeamRecord, r: Resource): { id: string; to?: Resource; link: Link; via?: Resource }[] {
	const own = record.out(r, 'owned_by').map(({ link, to }) => ({ id: link.target, to, link }));
	if (own.length || r.type !== 'api') return own;
	return record.into(r.id, 'exposes').flatMap(({ from }) => record.out(from, 'owned_by').map(({ link, to }) => ({ id: link.target, to, link, via: from })));
}

/** The deployments of a service, each with its environment. */
export function deploymentsOf(record: TeamRecord, s: Resource): { d: Resource; env?: Resource; envId?: string }[] {
	return record.into(s.id, 'deploys').map(({ from }) => {
		const run = record.out(from, 'runs_in')[0];
		return { d: from, env: run?.to, envId: run?.link.target };
	});
}

/** What the portal looks for about a record and nobody has filed yet, in words. */
export function notKnownOf(record: TeamRecord, r: Resource): string[] {
	const has = (rel: string) => record.out(r, rel).length > 0;
	const hasIn = (rel: string) => record.into(r.id, rel).length > 0;
	if (r.type === 'service') {
		const deployments = deploymentsOf(record, r);
		return [
			!has('owned_by') && 'who owns it',
			!has('lives_in') && 'where its code is',
			!deployments.length && 'where it runs',
			!r.attributes.auth && 'how callers authenticate',
			!hasIn('builds') && 'how it is built and shipped',
			deployments.length > 0 && !deployments.some(({ d }) => d.attributes.dashboard || d.attributes.logs || d.attributes.traces) && 'where its dashboards and logs are',
			!hasIn('involves') && 'any flow traced through it'
		].filter((x): x is string => !!x);
	}
	if (r.type === 'api') {
		return [
			!ownersOf(record, r).length && 'who owns it',
			!hasIn('exposes') && 'which service exposes it',
			!r.attributes.auth && 'how callers authenticate',
			!hasIn('calls') && 'what calls it'
		].filter((x): x is string => !!x);
	}
	if (r.type === 'repository' || r.type === 'library' || r.type === 'datastore') return has('owned_by') ? [] : ['who owns it'];
	return [];
}

/** The person record for someone, by their GitHub login. */
export function personFor(record: TeamRecord, login: string | null | undefined): Resource | undefined {
	if (!login) return undefined;
	const l = login.toLowerCase();
	return record.ofType('person').find((p) => typeof p.attributes.github === 'string' && p.attributes.github.toLowerCase() === l);
}

/** What a person owns, by owned_by links to them. */
export function ownedBy(record: TeamRecord, person: Resource | undefined): Resource[] {
	return person ? record.into(person.id, 'owned_by').map(({ from }) => from) : [];
}

export interface Touch {
	id: string;
	title: string;
	type: string;
	/** The API of this record that it calls, when it calls one rather than the service itself. */
	via?: string;
	evidence: Evidence[];
}

/**
 * How a record touches the person asking: whether they own it, which of their things call it (or one
 * of the APIs it exposes), and which of theirs it calls.
 */
export function touches(record: TeamRecord, r: Resource, person: Resource | undefined): { youOwn: boolean; yoursCallIt: Touch[]; itCallsYours: Touch[] } {
	const mine = new Set(ownedBy(record, person).map((x) => x.id));
	const callRels = ['calls', 'depends_on'];
	const targets = [r.id, ...(r.type === 'service' ? record.out(r, 'exposes').map((x) => x.link.target) : [])];
	const yoursCallIt: Touch[] = [];
	for (const t of targets)
		for (const rel of callRels)
			for (const { from, link } of record.into(t, rel))
				if (mine.has(from.id) && from.id !== r.id) yoursCallIt.push({ id: from.id, title: from.title, type: from.type, ...(t !== r.id ? { via: t } : {}), evidence: link.evidence });
	const itCallsYours: Touch[] = [];
	for (const { link, to } of rels(record, r, callRels)) {
		const owner = to && to.type === 'api' ? record.into(to.id, 'exposes')[0]?.from : undefined;
		if (mine.has(link.target) || (owner && mine.has(owner.id))) itCallsYours.push({ id: link.target, title: to?.title ?? link.target, type: to?.type ?? link.target.split('.')[0]!, evidence: link.evidence });
	}
	return { youOwn: mine.has(r.id), yoursCallIt, itCallsYours };
}

// ---- as JSON ----

/** One observation, as the API gives it. */
export function evidenceView(e: Evidence) {
	const v: Record<string, unknown> = { source: e.source };
	for (const k of ['sourceRef', 'repository', 'path', 'lines', 'symbol', 'endpoint', 'urls', 'commit', 'note', 'observedAt'] as const) if (e[k] !== undefined) v[k] = e[k];
	v.filedBy = e.observedBy ?? null;
	v.for = e.principal ?? null;
	if (e.reportedBy) v.toldBy = e.reportedBy;
	v.relayed = !!e.relayed;
	v.confirmed = confirmedInCode(e);
	return v;
}

const evidenceList = (evidence: Evidence[]) => evidence.map(evidenceView);

/** The first paragraph of a record's notes: what it is, in a sentence or two. */
export const summaryOf = (r: Resource) => r.body.split(/\n{2,}/)[0]?.slice(0, 600) ?? '';

/** A record's basics: what a member's Wheelhouse shows, with the link to its full page on Fleetyard. */
export function recordBasics(record: TeamRecord, r: Resource, o: { person?: Resource; fullPage: (r: { id: string; type?: string }) => string }) {
	const { attributes, hidden } = shownAttributes(r.attributes);
	const link = (dir: 'out' | 'in', l: Link, other: { id: string; to?: Resource }) => ({
		rel: l.rel,
		direction: dir,
		id: other.id,
		title: other.to?.title ?? record.title(other.id),
		type: other.to?.type ?? other.id.split('.')[0],
		fullPage: o.fullPage(other.to ?? { id: other.id }),
		evidence: evidenceList(l.evidence)
	});
	const links = [...record.out(r).map(({ link: l, to }) => link('out', l, { id: l.target, to })), ...record.into(r.id).map(({ from, link: l }) => link('in', l, { id: from.id, to: from }))];
	const factEvidence = [r.evidence, ...[...record.out(r), ...record.into(r.id).map((e) => ({ link: e.link }))].map((x) => x.link.evidence)];
	const t = touches(record, r, o.person);
	return {
		id: r.id,
		type: r.type,
		typeName: typeName(r.type),
		title: r.title,
		summary: summaryOf(r),
		attributes,
		...(hidden ? { hidden } : {}),
		evidence: evidenceList(r.evidence),
		owners: ownersOf(record, r).map(({ id, to, link: l, via }) => ({ id, title: to?.title ?? record.title(id), type: to?.type ?? id.split('.')[0], ...(via ? { via: via.id } : {}), evidence: evidenceList(l.evidence) })),
		...(r.type === 'service'
			? { environments: deploymentsOf(record, r).map(({ d, env, envId }) => ({ id: envId ?? null, title: env?.title ?? envId ?? null, deployment: d.id, ...shownAttributes(d.attributes) })) }
			: {}),
		links,
		touchesYou: {
			known: !!o.person,
			youOwn: t.youOwn,
			yoursCallIt: t.yoursCallIt.map((x) => ({ ...x, evidence: evidenceList(x.evidence) })),
			itCallsYours: t.itCallsYours.map((x) => ({ ...x, evidence: evidenceList(x.evidence) }))
		},
		confirmed: { facts: factEvidence.filter((ev) => ev.some(confirmedInCode)).length, of: factEvidence.length },
		notKnown: notKnownOf(record, r),
		fullPage: o.fullPage(r),
		updatedAt: new Date(r.updatedAt).toISOString()
	};
}
