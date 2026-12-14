// What a crew files into its team's dev portal (docs/teams.md, "Crews filing facts"): a fact is one
// resource of the seed ontology (src/teams/ontology.ts), with its attributes, links and the evidence
// for each. Fleetyard checks every fact here before it reaches Docket: the types, relationships and
// sources the team's ontology accepts, evidence on every resource and link, and secret and
// environment variable *names* only, never values. Who filed it is not the crew's to say: Fleetyard
// stamps that from the ship's own key (relayStamp).
import { ONTOLOGY, type Ontology } from './ontology.js';

export const FACTS_SCHEMA = 'fleetyard-facts.v1';
/** Facts one push may carry. */
export const MAX_FACTS = 50;
const MAX_LINKS = 50;
const MAX_EVIDENCE = 10;

/** Where a crew saw something: Docket's evidence fields, less the ones Docket and Fleetyard stamp. */
export interface EvidenceIn {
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
}

export interface FactLink {
	rel: string;
	target: string;
	evidence: EvidenceIn[];
}

export interface Fact {
	id: string;
	type: string;
	title: string;
	attributes?: Record<string, unknown>;
	body?: string;
	links?: FactLink[];
	evidence: EvidenceIn[];
}

export interface FactProblem {
	/** Which fact, by its place in the push (0 first); absent for the push as a whole. */
	fact?: number;
	id?: string;
	field: string;
	message: string;
}

/** Attribute names (of any type) that hold secret or environment variable names, never values. */
export const NAME_LISTS = new Set(['envVars', 'secrets']);

const ID = /^[a-z][a-z0-9_]*\.[A-Za-z0-9][A-Za-z0-9._/-]{0,190}$/;
const WRITER = /^[A-Za-z0-9][\w .()@/+-]{0,55}$/;
const COMMIT = /^[0-9a-f]{7,40}$/;
const WEB = /^https?:\/\/[^\s"'<>]+$/i;
/** A secret or environment variable name: letters, digits and _ . - /, starting with a letter or _. */
const NAME = /^[A-Za-z_][A-Za-z0-9_.\-/]{0,127}$/;

/** Text that holds a credential rather than talks about one. */
const SECRET_VALUES = [
	/-----BEGIN [A-Z ]*PRIVATE KEY-----/,
	/\bAKIA[0-9A-Z]{16}\b/,
	/\bgh[pousr]_[A-Za-z0-9]{30,}/,
	/\bgithub_pat_[A-Za-z0-9_]{30,}/,
	/\bxox[abprs]-[A-Za-z0-9-]{10,}/,
	/\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/,
	/\bd[km]k_[A-Za-z0-9_-]{20,}/,
	// A gateway knowledge token (src/teams/knowledge.ts).
	/\bwhk_[A-Za-z0-9_-]{20,}/,
	/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/,
	// A password in an address: scheme://user:password@host.
	/[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i
];

export const looksSecret = (s: string) => SECRET_VALUES.some((re) => re.test(s));

const SECRET_ANYWHERE = SECRET_VALUES.map((re) => new RegExp(re.source, `${re.flags}g`));

/** Text with every run shaped like a credential replaced, the rest left as it was. */
export const hideSecrets = (s: string) => SECRET_ANYWHERE.reduce((out, re) => out.replace(re, '[hidden: looked like a secret value]'), s);

/**
 * Whether a string is a secret or variable name rather than a value: the name pattern, no credential
 * shape, and not a long run of letters and digits with no separator (how a token looks, and no name).
 */
export function isName(s: string): boolean {
	if (!NAME.test(s) || looksSecret(s)) return false;
	return !(s.length >= 24 && !/[_.\-/]/.test(s) && /\d/.test(s) && /[A-Za-z]/.test(s));
}

const EVIDENCE_FIELDS: Record<keyof EvidenceIn, number> = {
	source: 60,
	sourceRef: 200,
	repository: 2000,
	path: 500,
	lines: 40,
	symbol: 500,
	endpoint: 2000,
	urls: 2000,
	commit: 40,
	note: 1000,
	observedAt: 40
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * Checks a push's facts against the ontology: every problem, or the facts as they will be written.
 * Nothing is written unless every fact passes.
 */
export function checkFacts(raw: unknown, ontology: Ontology = ONTOLOGY): { facts: Fact[] } | { problems: FactProblem[] } {
	const problems: FactProblem[] = [];
	if (!Array.isArray(raw) || !raw.length) return { problems: [{ field: 'facts', message: 'Give at least one fact.' }] };
	if (raw.length > MAX_FACTS) return { problems: [{ field: 'facts', message: `A push carries at most ${MAX_FACTS} facts.` }] };
	const facts: Fact[] = [];
	raw.forEach((f, i) => {
		const bad = (field: string, message: string) => problems.push({ fact: i, id: isObj(f) && typeof f.id === 'string' ? f.id.slice(0, 200) : undefined, field, message });
		const fact = checkFact(f, ontology, bad);
		if (fact) facts.push(fact);
	});
	return problems.length ? { problems } : { facts };
}

function checkFact(f: unknown, ontology: Ontology, bad: (field: string, message: string) => void): Fact | undefined {
	if (!isObj(f)) return void bad('fact', 'A fact is an object.');
	let ok = true;
	const no = (field: string, message: string) => {
		ok = false;
		bad(field, message);
	};
	for (const k of Object.keys(f)) if (!['id', 'type', 'title', 'attributes', 'body', 'links', 'evidence'].includes(k)) no(k, `A fact has no field ${k.slice(0, 40)}.`);
	const type = typeof f.type === 'string' ? f.type : '';
	const spec = Object.hasOwn(ontology.resourceTypes, type) ? ontology.resourceTypes[type]! : undefined;
	if (!spec) no('type', `The team's ontology has no type ${type.slice(0, 40) || '(none)'}.`);
	const id = typeof f.id === 'string' ? f.id : '';
	if (!ID.test(id)) no('id', 'An id is <type>.<name>, such as service.payments-api.');
	else if (spec && !id.startsWith(`${type}.`)) no('id', `A ${type}'s id starts ${type}.`);
	if (typeof f.title !== 'string' || !f.title.trim() || f.title.length > 200) no('title', 'A title, 1 to 200 characters, such as payments-api.');
	if (f.body !== undefined && (typeof f.body !== 'string' || f.body.length > 20_000)) no('body', 'A body is text of at most 20,000 characters.');
	if (typeof f.title === 'string' && looksSecret(f.title)) no('title', 'This looks like a secret value: file names only, never values.');
	if (typeof f.body === 'string' && looksSecret(f.body)) no('body', 'This looks like a secret value: file names only, never values.');

	let attributes: Record<string, unknown> | undefined;
	if (f.attributes !== undefined) {
		if (!isObj(f.attributes)) no('attributes', 'Attributes are an object.');
		else if (spec) {
			attributes = {};
			for (const [k, v] of Object.entries(f.attributes)) {
				const a = spec.attributes?.[k];
				if (!a) {
					no(`attributes.${k.slice(0, 40)}`, `A ${type} has no attribute ${k.slice(0, 40)}.`);
					continue;
				}
				const why = checkValue(k, v, a);
				if (why) no(`attributes.${k}`, why);
				else attributes[k] = v;
			}
		}
	}

	const evidence = checkEvidence(f.evidence, ontology, 'evidence', no);
	if (evidence && !evidence.length) no('evidence', 'Every fact needs at least one piece of evidence: where it was seen.');

	const links: FactLink[] = [];
	if (f.links !== undefined) {
		if (!Array.isArray(f.links) || f.links.length > MAX_LINKS) no('links', `Links are a list of at most ${MAX_LINKS}.`);
		else
			f.links.forEach((l, j) => {
				const at = `links[${j}]`;
				if (!isObj(l)) return no(at, 'A link is an object.');
				for (const k of Object.keys(l)) if (!['rel', 'target', 'evidence'].includes(k)) no(`${at}.${k.slice(0, 40)}`, `A link has no field ${k.slice(0, 40)}.`);
				const rel = typeof l.rel === 'string' && Object.hasOwn(ontology.relationships, l.rel) ? ontology.relationships[l.rel]! : undefined;
				const target = typeof l.target === 'string' ? l.target : '';
				if (!rel) return no(`${at}.rel`, `The team's ontology has no relationship ${String(l.rel).slice(0, 40)}.`);
				if (spec && !rel.from.includes(type)) no(`${at}.rel`, `A ${type} can't be ${String(l.rel)} anything.`);
				if (!ID.test(target)) no(`${at}.target`, 'A target is an id, <type>.<name>.');
				else if (!rel.to.includes(target.split('.')[0]!)) no(`${at}.target`, `${String(l.rel)} points at ${rel.to.join(', ')}, not ${target.split('.')[0]}.`);
				const ev = checkEvidence(l.evidence, ontology, `${at}.evidence`, no);
				if (ev && !ev.length) no(`${at}.evidence`, 'Every link needs at least one piece of evidence.');
				if (ev) links.push({ rel: l.rel as string, target, evidence: ev });
			});
	}
	if (!ok || !evidence) return undefined;
	return {
		id,
		type,
		title: (f.title as string).trim(),
		...(attributes && Object.keys(attributes).length ? { attributes } : {}),
		...(typeof f.body === 'string' ? { body: f.body } : {}),
		...(links.length ? { links } : {}),
		evidence
	};
}

function checkValue(key: string, v: unknown, a: { type: string; enum?: string[] }): string | undefined {
	if (NAME_LISTS.has(key)) {
		if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string')) return 'A list of names.';
		const values = v.filter((x) => !isName(x));
		if (values.length) return `Names only, never values: ${values.length} ${values.length === 1 ? 'entry is' : 'entries are'} not a name (such as DATABASE_URL or payments-db-credentials).`;
		return undefined;
	}
	if (a.type === 'number') return typeof v === 'number' && Number.isFinite(v) ? undefined : 'A number.';
	if (a.type === 'string[]') {
		if (!Array.isArray(v) || v.length > 100 || !v.every((x) => typeof x === 'string' && x.length <= 500)) return 'A list of at most 100 strings.';
		if (v.some((x) => looksSecret(x as string))) return 'This looks like a secret value: file names only, never values.';
		if (a.enum && v.some((x) => !a.enum!.includes(x as string))) return `Each one of ${a.enum.join(', ')}.`;
		return undefined;
	}
	if (typeof v !== 'string' || !v.length || v.length > 2000) return 'Text of 1 to 2,000 characters.';
	if (looksSecret(v)) return 'This looks like a secret value: file names only, never values.';
	if (a.enum && !a.enum.includes(v)) return `One of ${a.enum.join(', ')}.`;
	return undefined;
}

function checkEvidence(raw: unknown, ontology: Ontology, at: string, no: (field: string, message: string) => void): EvidenceIn[] | undefined {
	if (raw === undefined) return [];
	if (!Array.isArray(raw) || raw.length > MAX_EVIDENCE) return void no(at, `Evidence is a list of at most ${MAX_EVIDENCE}.`);
	const out: EvidenceIn[] = [];
	let ok = true;
	raw.forEach((e, i) => {
		const here = `${at}[${i}]`;
		const fail = (field: string, message: string) => {
			ok = false;
			no(`${here}${field ? `.${field}` : ''}`, message);
		};
		if (!isObj(e)) return fail('', 'Evidence is an object.');
		for (const [k, v] of Object.entries(e)) {
			if (!Object.hasOwn(EVIDENCE_FIELDS, k)) {
				// observedBy, principal and reportedBy among them: who filed it is stamped, never claimed.
				fail(k.slice(0, 40), `Evidence has no field ${k.slice(0, 40)}${['observedBy', 'principal', 'reportedBy'].includes(k) ? ': Fleetyard records who filed it' : ''}.`);
				continue;
			}
			const max = EVIDENCE_FIELDS[k as keyof EvidenceIn];
			if (k === 'urls') {
				if (!Array.isArray(v) || v.length > 10 || !v.every((u) => typeof u === 'string' && u.length <= max && WEB.test(u))) fail(k, 'At most 10 http(s) addresses.');
				else if (v.some((u) => looksSecret(u as string))) fail(k, 'This looks like a secret value: file names only, never values.');
				continue;
			}
			if (k === 'lines' && typeof v === 'number') continue;
			if (typeof v !== 'string' || !v.length || v.length > max) fail(k, `Text of 1 to ${max} characters.`);
			else if (looksSecret(v)) fail(k, 'This looks like a secret value: file names only, never values.');
		}
		const source = typeof e.source === 'string' ? e.source : '';
		const spec = Object.hasOwn(ontology.sources, source) ? ontology.sources[source]! : undefined;
		if (!spec) fail('source', `One of ${Object.keys(ontology.sources).join(', ')}.`);
		for (const [field, rule] of Object.entries(spec?.locator ?? {})) if (rule?.required && !(typeof e[field] === 'string' && e[field])) fail(field, `${source} evidence says its ${field}.`);
		if (typeof e.commit === 'string' && !COMMIT.test(e.commit)) fail('commit', 'A commit is 7 to 40 hex characters.');
		if (typeof e.observedAt === 'string') {
			const t = Date.parse(e.observedAt);
			if (!/^\d{4}-\d{2}-\d{2}/.test(e.observedAt) || !Number.isFinite(t)) fail('observedAt', 'A date, YYYY-MM-DD, or an ISO timestamp.');
			else if (t > Date.now() + 5 * 60_000) fail('observedAt', 'Not in the future.');
		}
		if (ok) {
			const copy = { ...e } as unknown as EvidenceIn;
			if (typeof e.lines === 'number') copy.lines = String(e.lines);
			out.push(copy);
		}
	});
	return ok ? out : undefined;
}

/** A writer, as the crew names itself: its agent or client, such as "firstmate (claude-code)". */
export function checkWriter(v: unknown): string | undefined {
	return typeof v === 'string' && WRITER.test(v.trim()) ? v.trim() : undefined;
}

// ---- who filed it ----

/**
 * Fleetyard's stamp on everything it files for a crew: the person the ship belongs to, by their
 * GitHub login (or account id), and the writer the crew named. Docket records Fleetyard's own key as
 * the observer and keeps this as the observation's `reportedBy` (readRelayStamp). checkWriter's WRITER
 * caps the writer at 56 chars so `4 + 39 + 1 + writer` always fits Docket's 100-char observedBy limit,
 * with no truncation needed here.
 */
export function relayStamp(person: string, writer: string): string {
	return `fy:@${person.slice(0, 39)}:${writer}`;
}

/**
 * Docket's label for a write with a key the org admin API issued: only Fleetyard holds the org's
 * master key, so only Fleetyard can have written with one (docs/teams.md, "Crews filing facts").
 */
const RELAY_WRITER = /^org-admin\/[^\s/]+\/write \(token /;
const STAMP = /^fy:@([^:\s]{1,39}):(.{1,56})$/;

/** The crew and person behind a write Fleetyard relayed, or undefined for any other observation. */
export function readRelayStamp(observedBy?: string, reportedBy?: string): { writer: string; person: string } | undefined {
	if (!observedBy || !reportedBy || !RELAY_WRITER.test(observedBy)) return undefined;
	const m = STAMP.exec(reportedBy);
	return m ? { person: m[1]!, writer: m[2]! } : undefined;
}

/** A fact as `docket_remember` takes it, every observation stamped with who filed it. */
export function rememberArgs(fact: Fact, stamp: string): Record<string, unknown> {
	const stamped = (evidence: EvidenceIn[]) => evidence.map((e) => ({ ...e, observedBy: stamp }));
	return {
		id: fact.id,
		type: fact.type,
		title: fact.title,
		...(fact.attributes ? { attributes: fact.attributes } : {}),
		...(fact.body !== undefined ? { body: fact.body } : {}),
		...(fact.links ? { links: fact.links.map((l) => ({ rel: l.rel, target: l.target, evidence: stamped(l.evidence) })) } : {}),
		evidence: stamped(fact.evidence)
	};
}
