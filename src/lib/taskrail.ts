import type { InboxCard } from '$lib/inbox';
import { lineState, type Deck, type DeckLine, type LineState } from '$lib/ondeck';
import type { TaskSummary } from '$lib/types';

/**
 * The home page's task rail: every task in play as a card with its passage
 * and one flag, most pressing first, and the filter the Firstmate chat reads
 * through (selecting a card focuses the conversation on that task). Built
 * from On deck's lines (lib/ondeck.ts deckOf), so a task and its call are
 * sorted the same way everywhere. Pure, so it is unit-tested; TaskRail.svelte
 * only draws it.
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

/** A task's card. `call` is the open call about it, answered in the chat. */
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

export function taskRail(deck: Deck, tasks: TaskSummary[]): TaskRail {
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
	const landed = plain(deck.landed);
	return {
		needs: sorted,
		under,
		landed,
		queued: plain(deck.next),
		counts: {
			waiting: sorted.filter((e) => e.kind === 'call' || e.flag.tone === 'call').length,
			stuck: sorted.filter((e) => e.kind === 'task' && e.flag.tone === 'danger').length,
			under: under.length,
			landed: landed.length
		}
	};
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
