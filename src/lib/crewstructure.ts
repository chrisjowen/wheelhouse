/**
 * Crew structure: how a task's crew worked inside the task. Who joined (the
 * worker, `main`, and the helpers it brought in), what each took on, the
 * steps each started and finished, what they handed to each other and sent
 * back, and the skills they used, as one small versioned event stream,
 * `wheelhouse-crew-structure.v1` (docs/crew-structure.md). Any crew model
 * (solo, swarm, lead and peers) is told with the same seven kinds, and the
 * Timeline draws them the same way: it never branches on the model.
 *
 * Wheelhouse only reads these events. Today they come from the Claude Code
 * transcript adapter (lib/server/crewstructure/claude.ts). `foldCrew` turns
 * them into what the Timeline's crew lanes draw. Pure, so it is unit-tested,
 * and shared by the server (which folds) and the page (which words them).
 */

export const CREW_SCHEMA = 'wheelhouse-crew-structure.v1';

/** Who wrote an event: a crew plugin, or an adapter reading what a harness already writes. */
export interface CrewSource {
	type: 'plugin' | 'adapter';
	name: string;
	version: string;
}

export type CrewIntent = 'ask' | 'tell' | 'handoff' | 'result';
export type StepOutcome = 'ok' | 'failed' | 'skipped';
export type LeftOutcome = 'done' | 'failed' | 'stopped' | 'unknown';

interface Envelope {
	v: 1;
	/** The writer's own id: the same happening keeps the same id, so a replay dedupes. */
	id: string;
	/** When it happened, epoch ms. */
	at: number;
	task: string;
	/** The agent it is about, unique within the task; the worker's own session is `main`. */
	agent: string;
	source: CrewSource;
	/** The crew model the writer declares (`solo`, `swarm`, `lead-peer`, …), on main's join; a caption only. */
	crew?: string;
}

export type CrewEvent = Envelope &
	(
		| {
				kind: 'agent.joined';
				parent?: string;
				name?: string;
				type?: string;
				harness?: string;
				model?: string;
		  }
		| {
				kind: 'agent.role';
				role: string;
				responsibility?: string;
				owns?: string[];
				/** The skills it was given, when the writer knows (advisory, never enforced). */
				skills?: string[];
		  }
		| { kind: 'step.started'; step: string; title?: string }
		| { kind: 'step.finished'; step: string; outcome: StepOutcome; summary?: string }
		| {
				kind: 'message';
				to: string;
				intent: CrewIntent;
				summary?: string;
				step?: string;
				artifacts?: string[];
		  }
		| { kind: 'skill.used'; skill: string; step?: string; via?: 'invoked' | 'read' }
		| { kind: 'agent.left'; outcome: LeftOutcome; summary?: string }
	);

export type CrewKind = CrewEvent['kind'];

const KINDS = new Set<string>([
	'agent.joined',
	'agent.role',
	'step.started',
	'step.finished',
	'message',
	'skill.used',
	'agent.left'
]);
const EVENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const AGENT_ID = /^[\w.:@*-]{1,64}$/;
/** Summaries and responsibilities are short plain text; the reader cuts them here. */
export const SUMMARY_MAX = 200;
const NAME_MAX = 120;
const LIST_MAX = 20;

const text = (v: unknown, max: number): string | undefined =>
	typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : undefined;
const list = (v: unknown): string[] | undefined =>
	Array.isArray(v)
		? v
				.map((x) => text(x, NAME_MAX * 2))
				.filter((x): x is string => !!x)
				.slice(0, LIST_MAX)
		: undefined;
const oneOf = <T extends string>(v: unknown, values: readonly T[]): T | undefined =>
	values.includes(v as T) ? (v as T) : undefined;

/**
 * One line of the stream, checked: null for a line this reader does not know
 * (another version, an unknown kind) or that is malformed, so v1 readers
 * survive v1.x additions. Strings are cut to their caps here.
 */
export function parseCrewEvent(raw: unknown): CrewEvent | null {
	if (!raw || typeof raw !== 'object') return null;
	const r = raw as Record<string, unknown>;
	if (r.v !== 1 || typeof r.kind !== 'string' || !KINDS.has(r.kind)) return null;
	if (typeof r.id !== 'string' || !EVENT_ID.test(r.id)) return null;
	if (typeof r.at !== 'number' || !Number.isFinite(r.at) || r.at <= 0) return null;
	if (typeof r.task !== 'string' || typeof r.agent !== 'string' || !AGENT_ID.test(r.agent))
		return null;
	const s = r.source as Record<string, unknown> | undefined;
	const type = oneOf(s?.type, ['plugin', 'adapter'] as const);
	const name = text(s?.name, 64);
	if (!type || !name) return null;
	const env = {
		v: 1 as const,
		id: r.id,
		at: r.at,
		task: r.task.slice(0, 128),
		agent: r.agent,
		source: { type, name, version: text(s?.version, 32) ?? '' },
		...(text(r.crew, 32) ? { crew: text(r.crew, 32) } : {})
	};
	const agentRef = (v: unknown) => (typeof v === 'string' && AGENT_ID.test(v) ? v : undefined);
	switch (r.kind) {
		case 'agent.joined':
			return {
				...env,
				kind: r.kind,
				parent: agentRef(r.parent),
				name: text(r.name, NAME_MAX),
				type: text(r.type, 64),
				harness: text(r.harness, 32),
				model: text(r.model, 64)
			};
		case 'agent.role': {
			const role = text(r.role, 64);
			if (!role) return null;
			return {
				...env,
				kind: r.kind,
				role,
				responsibility: text(r.responsibility, SUMMARY_MAX),
				owns: list(r.owns),
				skills: list(r.skills)
			};
		}
		case 'step.started': {
			const step = text(r.step, 64);
			if (!step) return null;
			return { ...env, kind: r.kind, step, title: text(r.title, NAME_MAX) };
		}
		case 'step.finished': {
			const step = text(r.step, 64);
			const outcome = oneOf(r.outcome, ['ok', 'failed', 'skipped'] as const);
			if (!step || !outcome) return null;
			return { ...env, kind: r.kind, step, outcome, summary: text(r.summary, SUMMARY_MAX) };
		}
		case 'message': {
			const to = agentRef(r.to);
			const intent = oneOf(r.intent, ['ask', 'tell', 'handoff', 'result'] as const);
			if (!to || !intent) return null;
			return {
				...env,
				kind: r.kind,
				to,
				intent,
				summary: text(r.summary, SUMMARY_MAX),
				step: text(r.step, 64),
				artifacts: list(r.artifacts)
			};
		}
		case 'skill.used': {
			const skill = text(r.skill, NAME_MAX);
			if (!skill) return null;
			return {
				...env,
				kind: r.kind,
				skill,
				step: text(r.step, 64),
				via: oneOf(r.via, ['invoked', 'read'] as const)
			};
		}
		case 'agent.left': {
			const outcome = oneOf(r.outcome, ['done', 'failed', 'stopped', 'unknown'] as const);
			if (!outcome) return null;
			return { ...env, kind: r.kind, outcome, summary: text(r.summary, SUMMARY_MAX) };
		}
	}
	return null;
}

// ---------------------------------------------------------------- the fold

export interface CrewSkillUse {
	skill: string;
	via: 'invoked' | 'read';
	at: number;
}

export interface CrewStep {
	id: string;
	title: string;
	start: number;
	/** Null while it runs (or when the agent left without finishing it). */
	end: number | null;
	outcome: StepOutcome | null;
	summary: string | null;
	skills: CrewSkillUse[];
}

export interface CrewAgent {
	id: string;
	name: string;
	/** Null for main, and for an agent the stream never placed. */
	parent: string | null;
	/** 0 for main, 1 for its helpers, and so on (at most MAX_DEPTH). */
	depth: number;
	joined: number;
	left: number | null;
	outcome: LeftOutcome | null;
	leftSummary: string | null;
	role: string | null;
	responsibility: string | null;
	owns: string[];
	/** The skills it was given, when a writer said (advisory). */
	given: string[] | null;
	type: string | null;
	model: string | null;
	harness: string | null;
	source: CrewSource | null;
	steps: CrewStep[];
	/** Skills it used outside any step. */
	skills: CrewSkillUse[];
	/** Helpers deeper than MAX_DEPTH under it, folded into this lane. */
	folded: number;
}

export interface CrewEdge {
	from: string;
	to: string;
	at: number;
	intent: CrewIntent;
	summary: string | null;
	step: string | null;
	artifacts: string[];
}

export interface CrewStats {
	agents: number;
	working: number;
	handoffs: number;
	results: number;
	asks: number;
	failed: number;
}

export interface CrewFold {
	schema: typeof CREW_SCHEMA;
	/** The crew model main declared, when one did. */
	crew: string | null;
	/** Main first, then each agent under its parent, by when it joined. */
	agents: CrewAgent[];
	edges: CrewEdge[];
	/** The events folded, oldest first, for the lane's own list in plain words. */
	log: CrewEvent[];
	sources: CrewSource[];
	stats: CrewStats;
	/** The first and last times the stream shows. */
	start: number;
	end: number;
	/** Events beyond the reader's bound, not shown. */
	dropped: number;
}

/** An agent tree deeper than this folds the rest into its deepest shown lane. */
export const MAX_DEPTH = 4;
/** The most events one task's fold keeps (the newest). */
export const MAX_EVENTS = 5000;

const nameFor = (id: string) => (id === 'main' ? 'The worker' : id);

/** Still at work: not left, with a step not finished. */
export const running = (a: CrewAgent) => a.left === null && a.steps.some((s) => s.end === null);

/**
 * Fold the events into the crew: order by `at` (never trust arrival order),
 * dedupe on `id`, tolerate missing pairs (a finish with no start, an agent
 * that never joined gets an implicit join), keep the newest MAX_EVENTS.
 */
export function foldCrew(events: CrewEvent[]): CrewFold {
	const seen = new Set<string>();
	const unique = events.filter((e) => !seen.has(e.id) && (seen.add(e.id), true));
	const sorted = unique.map((e, n) => ({ e, n })).sort((a, b) => a.e.at - b.e.at || a.n - b.n);
	const dropped = Math.max(0, sorted.length - MAX_EVENTS);
	const log = sorted.slice(dropped).map((x) => x.e);

	const agents = new Map<string, CrewAgent>();
	const edges: CrewEdge[] = [];
	const sources = new Map<string, CrewSource>();
	let crew: string | null = null;
	const get = (id: string, at: number): CrewAgent => {
		let a = agents.get(id);
		if (!a) {
			a = {
				id,
				name: nameFor(id),
				parent: null,
				depth: 0,
				joined: at,
				left: null,
				outcome: null,
				leftSummary: null,
				role: null,
				responsibility: null,
				owns: [],
				given: null,
				type: null,
				model: null,
				harness: null,
				source: null,
				steps: [],
				skills: [],
				folded: 0
			};
			agents.set(id, a);
		}
		return a;
	};

	for (const ev of log) {
		sources.set(`${ev.source.type} ${ev.source.name} ${ev.source.version}`, ev.source);
		const a = get(ev.agent, ev.at);
		a.source ??= ev.source;
		switch (ev.kind) {
			case 'agent.joined':
				a.joined = Math.min(a.joined, ev.at);
				if (ev.parent && ev.parent !== a.id) a.parent = ev.parent;
				if (ev.name) a.name = ev.name;
				a.type = ev.type ?? a.type;
				a.harness = ev.harness ?? a.harness;
				a.model = ev.model ?? a.model;
				a.source = ev.source;
				if (a.id === 'main' && ev.crew) crew = ev.crew;
				break;
			case 'agent.role':
				a.role = ev.role;
				a.responsibility = ev.responsibility ?? a.responsibility;
				a.owns = ev.owns ?? a.owns;
				a.given = ev.skills ?? a.given;
				break;
			case 'step.started':
				a.steps.push({
					id: ev.step,
					title: ev.title ?? ev.step,
					start: ev.at,
					end: null,
					outcome: null,
					summary: null,
					skills: []
				});
				break;
			case 'step.finished': {
				let s = a.steps.findLast((x) => x.id === ev.step && x.end === null);
				if (!s) {
					s = {
						id: ev.step,
						title: ev.step,
						start: ev.at,
						end: null,
						outcome: null,
						summary: null,
						skills: []
					};
					a.steps.push(s);
				}
				s.end = ev.at;
				s.outcome = ev.outcome;
				s.summary = ev.summary ?? null;
				break;
			}
			case 'message':
				get(ev.to === '*' ? 'main' : ev.to, ev.at);
				edges.push({
					from: ev.agent,
					to: ev.to,
					at: ev.at,
					intent: ev.intent,
					summary: ev.summary ?? null,
					step: ev.step ?? null,
					artifacts: ev.artifacts ?? []
				});
				break;
			case 'skill.used': {
				const use: CrewSkillUse = { skill: ev.skill, via: ev.via ?? 'invoked', at: ev.at };
				const s = ev.step
					? a.steps.findLast((x) => x.id === ev.step)
					: a.steps.findLast((x) => x.start <= ev.at && (x.end === null || x.end >= ev.at));
				(s ? s.skills : a.skills).push(use);
				break;
			}
			case 'agent.left':
				a.left = ev.at;
				a.outcome = ev.outcome;
				a.leftSummary = ev.summary ?? null;
				break;
		}
	}

	// An agent the stream never placed hangs under main (a loop in parents does too).
	if (agents.size && !agents.has('main')) get('main', Math.min(...log.map((e) => e.at)));
	for (const a of agents.values()) {
		if (a.id === 'main') a.parent = null;
		else if (!a.parent || !agents.has(a.parent)) a.parent = 'main';
	}
	const kids = new Map<string, CrewAgent[]>();
	for (const a of agents.values())
		if (a.parent) kids.set(a.parent, [...(kids.get(a.parent) ?? []), a]);
	for (const k of kids.values()) k.sort((x, y) => x.joined - y.joined || x.id.localeCompare(y.id));
	const order: CrewAgent[] = [];
	const placed = new Set<string>();
	// The helpers under a lane at the depth bound: counted into it, never drawn.
	const fold = (id: string): number =>
		(kids.get(id) ?? []).reduce(
			(n, k) => (placed.has(k.id) ? n : (placed.add(k.id), n + 1 + fold(k.id))),
			0
		);
	const walk = (a: CrewAgent, depth: number) => {
		if (placed.has(a.id)) return;
		placed.add(a.id);
		a.depth = depth;
		order.push(a);
		if (depth >= MAX_DEPTH) {
			a.folded = fold(a.id);
			return;
		}
		for (const k of kids.get(a.id) ?? []) walk(k, depth + 1);
	};
	const main = agents.get('main');
	if (main) walk(main, 0);
	// A parent loop leaves agents unreached: show them under main rather than lose them.
	for (const a of agents.values()) if (!placed.has(a.id)) walk(a, 1);
	const shown = new Set(order.map((a) => a.id));
	const at = log.map((e) => e.at);

	return {
		schema: CREW_SCHEMA,
		crew,
		agents: order,
		edges: edges.filter((e) => shown.has(e.from) && (e.to === '*' || shown.has(e.to))),
		log,
		sources: [...sources.values()],
		stats: {
			agents: order.length,
			working: order.filter(running).length,
			handoffs: edges.filter((e) => e.intent === 'handoff').length,
			results: edges.filter((e) => e.intent === 'result').length,
			asks: edges.filter((e) => e.intent === 'ask').length,
			failed: order.reduce((n, a) => n + a.steps.filter((s) => s.outcome === 'failed').length, 0)
		},
		start: at.length ? Math.min(...at) : 0,
		end: at.length ? Math.max(...at) : 0,
		dropped
	};
}

/** A crew worth drawing: main brought in at least one helper. */
export const hasCrew = (f: CrewFold | null | undefined): f is CrewFold =>
	!!f && f.agents.some((a) => a.id !== 'main');

/**
 * What the Timeline says when it has no lanes to draw, so a worker that worked
 * alone is not taken for a fault: that it brought in no helpers (it was read,
 * and only the worker is there), or why its crew cannot be read. Null when
 * there are lanes, or nothing is known yet.
 */
export function crewNote(report: CrewReport | null, reason: string | null): string | null {
	if (report) {
		if (!report.fold.agents.length || hasCrew(report.fold)) return null;
		return report.live
			? 'No helpers so far: the worker is working alone.'
			: 'No helpers: the worker worked alone.';
	}
	return reason ? `No crew shown: ${reason}` : null;
}

/** When the first helper joined: where the crew sits in the Timeline. */
export function crewAt(f: CrewFold): number | null {
	const helpers = f.agents.filter((a) => a.id !== 'main');
	return helpers.length ? Math.min(...helpers.map((a) => a.joined)) : null;
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** The crew model as words: `lead-peer` → "lead/peer". */
export const crewModel = (crew: string | null) => (crew ? crew.replace(/-/g, '/') : null);

/** The crew's gist on one line: "swarm · 11 agents · 2 working · 10 handoffs · 9 back · 1 failed". */
export function crewGist(f: CrewFold): string {
	const s = f.stats;
	const p = [plural(s.agents, 'agent')];
	if (crewModel(f.crew)) p.unshift(crewModel(f.crew)!);
	if (s.working) p.push(`${s.working} working`);
	if (s.handoffs) p.push(plural(s.handoffs, 'handoff'));
	if (s.results) p.push(`${s.results} back`);
	if (s.asks) p.push(plural(s.asks, 'question'));
	if (s.failed) p.push(`${s.failed} failed`);
	return p.join(' · ');
}

/** Who wrote the stream, in words: "the worker’s transcript", "the lead-peer plugin 0.1.0". */
export function sourceWords(s: CrewSource | null): string {
	if (!s || s.type === 'adapter') return 'the worker’s transcript';
	return `the ${s.name} plugin${s.version ? ` ${s.version}` : ''}`;
}

/** A skill's name without its pack's prefix, for a chip. */
export const shortSkill = (skill: string) => skill.replace(/^[\w-]+:/, '');

export type WordsTone = 'join' | 'ok' | 'failed' | 'handoff' | 'result' | 'ask' | 'tell' | 'skill';

/** One event in plain words, for the crew's lists. */
export function crewWords(
	f: CrewFold,
	ev: CrewEvent
): { mark: string; tone: WordsTone; text: string } {
	const named = (id: string) =>
		id === '*' ? 'everyone' : (f.agents.find((a) => a.id === id)?.name ?? nameFor(id));
	const n = named(ev.agent);
	const tail = (s?: string) => (s ? `: ${s}` : '');
	switch (ev.kind) {
		case 'agent.joined':
			return ev.parent
				? {
						mark: '+',
						tone: 'join',
						text: `${named(ev.parent)} brought in ${ev.name ?? n}${ev.type ? ` (${ev.type})` : ''}`
					}
				: { mark: '+', tone: 'join', text: `${n} started` };
		case 'agent.role':
			return {
				mark: '·',
				tone: 'join',
				text: `${n} took the role ${ev.role}${tail(ev.responsibility)}`
			};
		case 'step.started':
			// A helper named for its one task just started it.
			return {
				mark: '▸',
				tone: 'tell',
				text: (ev.title ?? ev.step) === n ? `${n} started` : `${n} started ${ev.title ?? ev.step}`
			};
		case 'step.finished':
			return ev.outcome === 'failed'
				? { mark: '✗', tone: 'failed', text: `${n}’s step failed${tail(ev.summary)}` }
				: ev.outcome === 'skipped'
					? { mark: '–', tone: 'tell', text: `${n} skipped a step${tail(ev.summary)}` }
					: { mark: '✓', tone: 'ok', text: `${n} finished a step${tail(ev.summary)}` };
		case 'message': {
			const to = named(ev.to);
			const s = tail(ev.summary);
			switch (ev.intent) {
				case 'handoff':
					return { mark: '→', tone: 'handoff', text: `${n} handed work to ${to}${s}` };
				case 'result':
					return { mark: '↩', tone: 'result', text: `${n} reported back to ${to}${s}` };
				case 'ask':
					return { mark: '?', tone: 'ask', text: `${n} asked ${to}${s}` };
				default:
					return { mark: '›', tone: 'tell', text: `${n} told ${to}${s}` };
			}
		}
		case 'skill.used':
			return {
				mark: '⌁',
				tone: 'skill',
				text: `${n} ${ev.via === 'read' ? 'read the skill' : 'used the skill'} ${ev.skill}`
			};
		case 'agent.left':
			return ev.outcome === 'failed'
				? { mark: '✗', tone: 'failed', text: `${n} stopped, failed${tail(ev.summary)}` }
				: ev.outcome === 'stopped'
					? { mark: '■', tone: 'tell', text: `${n} was stopped${tail(ev.summary)}` }
					: { mark: '✓', tone: 'ok', text: `${n} finished${tail(ev.summary)}` };
	}
}

// ---------------------------------------------------------------- what the page reads

/** What one agent did, counted from its own transcript (derived on read; not in the event stream). */
export interface AgentActivity {
	tools: number;
	commands: number;
	commandsFailed: number;
	edits: number;
	files: number;
	mcp: { server: string; calls: number; failed: number }[];
	tokensIn: number;
	tokensOut: number;
}

/** GET /api/tasks/:id/crew-structure: the folded crew, and each agent's activity. */
export interface CrewReport {
	schema: typeof CREW_SCHEMA;
	fold: CrewFold;
	activity: Record<string, AgentActivity>;
	/** The worker is still at it: running steps reach now and pulse. */
	live: boolean;
	/** The right edge of the lanes, epoch ms: now while live, else the stream's last event. */
	until: number;
}
