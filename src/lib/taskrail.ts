import type { InboxCard } from '$lib/inbox';
import { lineState, type Deck, type DeckLine, type LineState } from '$lib/ondeck';
import type { TaskSummary } from '$lib/types';
import {
	isDecision,
	partKind,
	partName,
	workGroups,
	workLinks,
	workTitle,
	type PartKind,
	type WorkGroup
} from '$lib/workgroups';

/**
 * The home page's task rail: every task in play as a card with its passage
 * and one flag, most pressing first, and the filter the Firstmate chat reads
 * through (selecting a card focuses the conversation on that task). Built
 * from On deck's lines (lib/ondeck.ts deckOf), so a task and its call are
 * sorted the same way everywhere. A piece of work (a task and the decisions
 * and follow-ups linked to it, lib/workgroups.ts) is one card, drawn where its
 * most pressing part would stand, with its parts under it. Pure, so it is
 * unit-tested; TaskRail.svelte only draws it.
 */

/**
 * A card's one flag, never colour alone: what is wrong or waiting first
 * (stuck, a call, a merge, a review), else how the work is moving.
 *   danger  stuck, failed, or a failed step
 *   call    the captain's to answer: a call, a merge, a review
 *   warning not answering, or Firstmate deciding
 *   busy    working now
 *   muted   idle, with reviewers, or checks waiting
 *   success landed
 *   quiet   queued
 */
export type FlagTone = 'danger' | 'call' | 'warning' | 'busy' | 'muted' | 'success' | 'quiet';

export interface RailFlag {
	label: string;
	tone: FlagTone;
}

/** One task within a piece of work's card: what it is, its name, and where it stands. */
export interface RailPart {
	id: string;
	kind: PartKind;
	name: string;
	flag: RailFlag;
	task: TaskSummary;
	/** Its own card as it would stand alone, when it is on the rail. */
	entry: RailTask | null;
}

/** A piece of work drawn as one card: its parts, lead first. */
export interface RailWork {
	/** The lead task's id (lib/workgroups.ts rootOf). */
	key: string;
	title: string;
	parts: RailPart[];
	/** The projects its parts are in, in order. */
	projects: string[];
	/** Calls open across its parts. */
	calls: number;
	/** Whose passage the card draws: the newest work under way, else the newest work. */
	current: TaskSummary;
}

/**
 * A task's card. `call` is the open call about it, answered in the chat. For a
 * piece of work, `task` is its most pressing part and `work` the whole of it.
 */
export interface RailTask {
	kind: 'task';
	key: string;
	task: TaskSummary;
	call: InboxCard | null;
	flag: RailFlag;
	/** Its state as On deck's nautical icon draws it (a ship sailing while it works, a flag for a call…). */
	state: LineState;
	/** Its passage step now, e.g. "Building". */
	step: string;
	/** One line of what it is doing, or what it asks. */
	line: string | null;
	/** When its age counts from. */
	at: string | null;
	/** The piece of work it stands for, when it has more than one part. */
	work?: RailWork | null;
}

/** A call about no task in the fleet (a second mate's own question): its own card. */
export interface RailCall {
	kind: 'call';
	key: string;
	card: InboxCard;
	at: string | null;
}

export type RailEntry = RailTask | RailCall;

export interface TaskRail {
	/** Stuck work first, then the captain's calls, then reviews and reports waiting on them. */
	needs: RailEntry[];
	/** Work under way, Firstmate's own questions first. */
	under: RailTask[];
	/** Landed in the last day. */
	landed: RailTask[];
	queued: RailTask[];
	/** The rail's heading: calls and reviews waiting on the captain, stuck work, under way, landed. */
	counts: { waiting: number; stuck: number; under: number; landed: number };
}

/** The task a call is about, as the fleet names it (a second mate's is `<task>@<mate>`). */
export const callTask = (c: InboxCard) =>
	c.secondMate?.taskId ? `${c.secondMate.taskId}@${c.secondMate.id}` : c.taskId;

/** A call's flag: a merge asks Merge?, anything else is the captain's call. */
export const callFlag = (c: Pick<InboxCard, 'kind'>): RailFlag =>
	c.kind === 'merge'
		? { label: 'Merge?', tone: 'call' }
		: c.kind === 'blocked'
			? { label: 'Stuck', tone: 'danger' }
			: { label: 'Your call', tone: 'call' };

/** A task's flag, from its state as On deck reads it. */
export function taskFlag(t: TaskSummary): RailFlag {
	const s = lineState(t);
	return { label: s.label, tone: s.tone === 'sea' ? 'call' : s.tone };
}

/** Its passage step now, in a word. */
export const stepOf = (t: TaskSummary) =>
	t.passage.steps[t.passage.current]?.label ?? t.statusLabel;

/** What the card's second line says: the call's question, the captain's ask, else what it is doing. */
export function lineOf(t: TaskSummary, call: InboxCard | null): string | null {
	// A call titled with its task's own name says nothing the card's title does not: its question does.
	if (call)
		return call.title && call.title !== t.title && call.title !== t.shortTitle
			? call.title
			: call.question;
	if (t.attention?.owner === 'captain' && t.attention.text) return t.attention.text;
	return t.activity?.text || t.summary || null;
}

/** A card's icon: its call's flag (or a stuck worker aground) while one waits, else its state. */
export function stateOf(t: TaskSummary, call: InboxCard | null): LineState {
	if (!call) return lineState(t);
	const f = callFlag(call);
	return f.tone === 'danger'
		? { label: f.label, icon: 'aground', tone: 'danger' }
		: { label: f.label, icon: 'flag', tone: 'sea' };
}

const taskEntry = (t: TaskSummary, call: InboxCard | null, at: string | null): RailTask => ({
	kind: 'task',
	key: `task:${t.id}`,
	task: t,
	call,
	flag: call ? callFlag(call) : taskFlag(t),
	state: stateOf(t, call),
	step: stepOf(t),
	line: lineOf(t, call),
	at: call?.askedAt ?? at
});

const atOf = (l: DeckLine) => l.at;

/** Needs you's order: stuck work, then calls, then the rest, each as deckOf had them. */
const rank = (e: RailEntry) =>
	e.kind === 'call' ? 1 : e.flag.tone === 'danger' ? 0 : e.call ? 1 : 2;

const DONE = new Set(['landed', 'done', 'closed']);

/** A part's state on its card: its call, an answered decision, merged or reported work, else its flag. */
export function partFlag(t: TaskSummary, entry: RailTask | null): RailFlag {
	if (entry?.call) return callFlag(entry.call);
	if (isDecision(t) && DONE.has(t.status)) return { label: 'You decided', tone: 'success' };
	if (t.status === 'landed')
		return { label: t.pr?.number ? `Merged #${t.pr.number}` : 'Landed', tone: 'success' };
	if (t.status === 'done' && t.track === 'scout') return { label: 'Reported', tone: 'success' };
	return entry?.flag ?? taskFlag(t);
}

/** The work part a card's passage follows: the newest under way, else the newest. */
function currentPart(g: WorkGroup): TaskSummary {
	const work = g.members.filter((t) => !isDecision(t));
	return (
		work.findLast((t) => !DONE.has(t.status) && t.status !== 'queued') ??
		work[work.length - 1] ??
		g.members[g.members.length - 1]
	);
}

function workOf(g: WorkGroup, entries: Map<string, RailTask>): RailWork {
	const parts = g.members.map((t): RailPart => {
		const entry = entries.get(t.id) ?? null;
		return {
			id: t.id,
			kind: partKind(t, g.members),
			name: partName(t),
			flag: partFlag(t, entry),
			task: t,
			entry
		};
	});
	return {
		key: g.key,
		title: workTitle(g),
		parts,
		projects: [...new Set(g.members.map((t) => t.projectId).filter((p) => p !== 'unassigned'))],
		calls: parts.filter((p) => p.entry?.call && p.flag.tone === 'call').length,
		current: currentPart(g)
	};
}

/**
 * The rail with each piece of work as one card: the part most pressing (in
 * Needs you, else Under way, else Queued, else Landed today, in its order
 * there) stands for it, and the other parts leave their own sections.
 */
function groupWork(
	lists: { needs: RailEntry[]; under: RailTask[]; queued: RailTask[]; landed: RailTask[] },
	tasks: TaskSummary[],
	deck: Deck
) {
	// A hold's card names its origin too (a second mate's, whose task carries no body).
	const cards = deck.needs.flatMap((l) =>
		l.kind === 'decision' && l.card.kind === 'hold'
			? [[callTask(l.card), l.card.origin] as const]
			: []
	);
	const groups = workGroups(tasks, workLinks(tasks, cards)).filter((g) => g.members.length > 1);
	if (!groups.length) return lists;
	const groupOf = new Map(groups.flatMap((g) => g.members.map((t) => [t.id, g] as const)));
	const order = [lists.needs, lists.under, lists.queued, lists.landed];
	const entries = new Map<string, RailTask>();
	const lead = new Map<string, RailTask>();
	for (const list of order)
		for (const e of list) {
			if (e.kind !== 'task') continue;
			entries.set(e.task.id, e);
			const g = groupOf.get(e.task.id);
			if (g && !lead.has(g.key)) lead.set(g.key, e);
		}
	const fold = <E extends RailEntry>(list: E[]): E[] =>
		list.flatMap((e) => {
			const g = e.kind === 'task' ? groupOf.get(e.task.id) : undefined;
			if (!g || e.kind !== 'task') return [e];
			if (lead.get(g.key) !== e) return [];
			const work = workOf(g, entries);
			const flag =
				work.calls > 1 ? { label: `${work.calls} calls`, tone: 'call' as const } : e.flag;
			return [{ ...e, key: `work:${g.key}`, flag, work } as E];
		});
	return {
		needs: fold(lists.needs),
		under: fold(lists.under),
		queued: fold(lists.queued),
		landed: fold(lists.landed)
	};
}

/**
 * `grouped` (Settings → Experimental → Pieces of work) draws each piece of work
 * as one card; without it, every task is a card of its own.
 */
export function taskRail(deck: Deck, tasks: TaskSummary[], grouped = false): TaskRail {
	const byId = new Map(tasks.map((t) => [t.id, t]));
	const needs: RailEntry[] = [];
	const placed = new Map<string, RailTask>();
	const add = (e: RailEntry) => {
		if (e.kind === 'task') placed.set(e.task.id, e);
		needs.push(e);
	};
	for (const l of deck.needs) {
		if (l.kind === 'decision') {
			const t = byId.get(callTask(l.card));
			const held = t && placed.get(t.id);
			if (held) {
				// A second call on a task already on the rail: the first stays its flag.
				held.call ??= l.card;
				continue;
			}
			add(
				t
					? taskEntry(t, l.card, l.at)
					: { kind: 'call', key: `call:${l.card.id}`, card: l.card, at: l.card.askedAt }
			);
			continue;
		}
		const held = placed.get(l.task.id);
		if (held) continue;
		add(taskEntry(l.task, null, atOf(l)));
	}
	const under: RailTask[] = [];
	for (const l of [...deck.withFirstmate, ...deck.under]) {
		if (l.kind !== 'task' || placed.has(l.task.id)) continue;
		const e = taskEntry(l.task, null, atOf(l));
		// Stuck work is the captain's to see first.
		if (e.flag.tone === 'danger') add(e);
		else under.push(e);
	}
	const plain = (lines: DeckLine[]) =>
		lines.flatMap((l) =>
			l.kind === 'task' && !placed.has(l.task.id) ? [taskEntry(l.task, null, atOf(l))] : []
		);
	const sorted = needs
		.map((e, i) => ({ e, i }))
		.sort((a, b) => rank(a.e) - rank(b.e) || a.i - b.i)
		.map(({ e }) => e);
	const lists = { needs: sorted, under, queued: plain(deck.next), landed: plain(deck.landed) };
	const rail = grouped ? groupWork(lists, tasks, deck) : lists;
	return {
		...rail,
		counts: {
			// Every call and stuck task counts, a piece of work with two calls as two.
			waiting: sorted.filter((e) => e.kind === 'call' || e.flag.tone === 'call').length,
			stuck: sorted.filter((e) => e.kind === 'task' && e.flag.tone === 'danger').length,
			under: rail.under.length,
			landed: rail.landed.length
		}
	};
}

/**
 * A task's own card on the rail, whether it stands alone or as a part of a
 * piece of work (its flag and call as they would read alone); null when off it.
 */
export function railCardOf(r: TaskRail, id: string): RailTask | null {
	for (const e of [...r.needs, ...r.under, ...r.landed, ...r.queued]) {
		if (e.kind !== 'task') continue;
		if (e.work) {
			const p = e.work.parts.find((x) => x.id === id);
			if (p) return p.entry;
		} else if (e.task.id === id) return e;
	}
	return null;
}

/** Every task card in rail order, for ⌥1–9 and the arrow keys. */
export const railOrder = (r: TaskRail): RailEntry[] => [...r.needs, ...r.under];

/**
 * A passage as the card's segmented bar draws it: each step done, now (in the
 * flag's tone) or still to come; a skipped step is left out.
 */
export function segments(
	t: TaskSummary
): { key: string; label: string; short: string; state: 'done' | 'now' | 'next' }[] {
	return t.passage.steps
		.map((s, i) => ({ s, i }))
		.filter(({ s }) => s.state !== 'skipped')
		.map(({ s, i }) => ({
			key: s.key,
			label: s.label,
			short: s.short || s.label,
			state:
				t.status === 'landed' && i <= t.passage.current
					? 'done'
					: i < t.passage.current
						? 'done'
						: i === t.passage.current
							? 'now'
							: 'next'
		}));
}

/**
 * Where in its segments a task stands: the step under way, else (landed work,
 * every step up to where it stands done) the last one done, so landed work
 * whose passage goes on to a release says Landed, not the release still to
 * come. -1 when there are no steps.
 */
export function stepOn(segs: { state: 'done' | 'now' | 'next' }[]): number {
	const at = segs.findIndex((s) => s.state === 'now');
	return at >= 0 ? at : segs.findLastIndex((s) => s.state === 'done');
}
