import type { TaskSummary } from '$lib/types';

/**
 * A piece of work: a lead task and every task whose origin chain leads to it
 * (a decision about it, a follow-up, a rework of the follow-up…). Firstmate
 * gives each decision and follow-up an id of its own, and links it to the work
 * it came from with a body line (`Captain hold origin:` on a decision,
 * `Origin:` on a follow-up; model.ts taskOrigin). The captain sees the piece of
 * work as one rail card and reads it as one conversation; every task in it
 * keeps its own id, passage, status, decision and close. Never grouped by
 * name: only by the links Firstmate wrote. Pure, so it is unit-tested.
 */

/** How far up an origin chain is followed before it stops, cycles aside. */
const MAX_DEPTH = 16;

/** Each task's origin, by task id: its own, else one a call about it names. */
export type WorkLinks = Map<string, string>;

/** The links among `tasks`, plus any `extra` (a hold card's origin) where a task names none itself. */
export function workLinks(
	tasks: Pick<TaskSummary, 'id' | 'origin'>[],
	extra: Iterable<readonly [string, string | null | undefined]> = []
): WorkLinks {
	const out: WorkLinks = new Map();
	for (const t of tasks) if (t.origin && t.origin !== t.id) out.set(t.id, t.origin);
	for (const [id, origin] of extra)
		if (origin && origin !== id && !out.has(id)) out.set(id, origin);
	return out;
}

/**
 * The root of a task's origin chain: the lead its piece of work is keyed by.
 * A lead no longer in the fleet keeps its id as the key, so two follow-ups of
 * a pruned lead still group; a cycle or a very deep chain stops where it is.
 */
export function rootOf(id: string, links: WorkLinks): string {
	const seen = new Set<string>([id]);
	let cur = id;
	for (let i = 0; i < MAX_DEPTH; i++) {
		const up = links.get(cur);
		if (!up || seen.has(up)) return cur;
		seen.add(up);
		cur = up;
	}
	return cur;
}

export interface WorkGroup {
	/** The root task's id: the piece of work's key (the root may no longer be in the fleet). */
	key: string;
	/** Its tasks in the fleet, the lead first, then in the order they started. */
	members: TaskSummary[];
}

/** When a task started, for its place among its work's parts; one with no date comes last. */
const since = (t: TaskSummary) => t.since ?? '~';

/** Every piece of work among `tasks`, in the order its first task comes. */
export function workGroups(tasks: TaskSummary[], links: WorkLinks = workLinks(tasks)): WorkGroup[] {
	const groups = new Map<string, TaskSummary[]>();
	for (const t of tasks) {
		const key = rootOf(t.id, links);
		const list = groups.get(key);
		if (list) list.push(t);
		else groups.set(key, [t]);
	}
	return [...groups].map(([key, list]) => ({
		key,
		members: list
			.map((t, i) => ({ t, i }))
			.sort(
				(a, b) =>
					Number(b.t.id === key) - Number(a.t.id === key) ||
					since(a.t).localeCompare(since(b.t)) ||
					a.i - b.i
			)
			.map(({ t }) => t)
	}));
}

/**
 * Every task id in the piece of work `id` is in, itself and its root
 * included: what focusing on any of them reads.
 */
export function workMembers(
	id: string,
	tasks: Pick<TaskSummary, 'id'>[],
	links: WorkLinks
): Set<string> {
	const key = rootOf(id, links);
	const out = new Set([id, key]);
	for (const t of tasks) if (rootOf(t.id, links) === key) out.add(t.id);
	return out;
}

/** A captain's decision held as a task of its own, rather than work. */
export const isDecision = (t: Pick<TaskSummary, 'kind'>) => t.kind === 'captain';

export type PartKind = 'build' | 'scout' | 'decision' | 'follow-up';

export const PART_LABEL: Record<PartKind, string> = {
	build: 'Build',
	scout: 'Scout',
	decision: 'Decision',
	'follow-up': 'Follow-up'
};

/** What a task is within its piece of work: a decision, the first work (Build or Scout), else a follow-up. */
export function partKind(t: TaskSummary, members: TaskSummary[]): PartKind {
	if (isDecision(t)) return 'decision';
	if (members.find((m) => !isDecision(m)) !== t) return 'follow-up';
	return t.track === 'scout' ? 'scout' : 'build';
}

const cap = (s: string) => (s ? s[0].toUpperCase() + s.slice(1) : s);

/** A title without a short name before a colon (`Little Log: …`, `Wheelhouse launch kit: …`). */
const unnamed = (title: string) => cap(title.replace(/^[^:]{2,24}:\s+/, ''));

/** A part's name within its work: its title without the work's own name before a colon. */
export function partName(t: Pick<TaskSummary, 'shortTitle'>): string {
	const s = unnamed(t.shortTitle);
	const at = s.indexOf(': ');
	return at > 0 && at < 40 ? cap(s.slice(at + 2)) : s;
}

/**
 * A piece of work's title: its lead's, else (the lead a decision, as when the
 * call came before the work, or pruned) its first work task's, cut at its
 * first " - ", ": " or " (" so it names the work rather than the step.
 */
export function workTitle(g: WorkGroup): string {
	const lead = g.members.find((t) => t.id === g.key);
	const work = lead && !isDecision(lead) ? lead : (g.members.find((t) => !isDecision(t)) ?? lead);
	let s = unnamed((work ?? g.members[0]).shortTitle);
	const cut = s.search(/ - |: | \(/);
	if (cut >= 12) s = s.slice(0, cut);
	return cap(s.replace(/\?$/, ''));
}
