/**
 * A focused task's own events in the Firstmate chat: what happened to it, as
 * cards among the messages at the time it happened, so the next thing to do
 * is plain without opening its other switches. Read from its history (the
 * timeline its page has: the fleet ledger's dispatch, status lines, pull
 * request and merge), and from what the fleet knows now (its preview, pull
 * request and merge) when its history does not say. Decisions are not here:
 * they are cards of their own in the chat. Pure, so it is unit-tested.
 */
import { previewNoteOf } from '../previewnote';
import type { TaskSummary, TimelineEntry } from '../types';

/**
 * started  its work began
 * step     a step of its work, as its status line says
 * preview  a preview is ready to look at
 * pr       a pull request is open (or ready for review)
 * checks   its checks went green
 * merged   it landed
 * blocked  it is stuck, or failed
 * asked    it asked a question (answered in its decision card)
 */
export type TaskEventKind =
	'started' | 'step' | 'preview' | 'pr' | 'checks' | 'merged' | 'blocked' | 'asked';

export interface TaskEvent {
	id: string;
	at: string;
	kind: TaskEventKind;
	/** What happened, in a few words. */
	title: string;
	/** The status line's own words, when they say more. */
	text: string | null;
	/** The preview or pull request it names. */
	url: string | null;
}

const READY = 'Pull request ready for review';
const PR = /https?:\/\/\S+?\/pull\/\d+/i;
const GREEN = /\b(?:checks?|ci)\b[^.;\n]{0,20}\b(?:green|pass(?:ed|ing)?)\b/i;
/** States a status line shows as a step of the work; `note` lines show only when they name a preview. */
const STEP_STATES = new Set(['working', 'paused', 'done', 'resolved']);

/** A pull request's short name, e.g. "PR #142". */
export const prName = (url: string) => {
	const n = /\/pull\/(\d+)/.exec(url)?.[1];
	return n ? `PR #${n}` : 'Pull request';
};

/** The task's events, oldest first. `timeline` is its history, null while it is not read. */
export function taskEvents(task: TaskSummary, timeline: TimelineEntry[] | null): TaskEvent[] {
	const out: TaskEvent[] = [];
	const add = (e: Omit<TaskEvent, 'id'>) =>
		out.push({ ...e, id: `${task.id}:${e.kind}:${e.at}:${out.length}` });
	for (const t of timeline ?? []) {
		if (t.kind === 'dispatched') {
			add({ at: t.at, kind: 'started', title: 'Work started', text: null, url: null });
			continue;
		}
		if (t.kind === 'pr-ready') {
			const url = PR.exec(t.text)?.[0] ?? task.pr?.url ?? null;
			add({ at: t.at, kind: 'pr', title: READY, text: null, url });
			continue;
		}
		if (t.kind === 'merged') {
			const url = PR.exec(t.text)?.[0] ?? task.pr?.url ?? null;
			add({ at: t.at, kind: 'merged', title: 'Merged', text: url ? null : t.text, url });
			continue;
		}
		if (t.kind !== 'status') continue;
		const state = (t.state ?? '').toLowerCase();
		const text = t.text.trim() || null;
		const preview = previewNoteOf(t.text).preview;
		if (preview) {
			add({ at: t.at, kind: 'preview', title: 'Preview ready', text: null, url: preview });
			continue;
		}
		if (state === 'blocked' || state === 'failed') {
			add({
				at: t.at,
				kind: 'blocked',
				title: state === 'failed' ? 'Failed' : 'Stuck',
				text,
				url: null
			});
			continue;
		}
		if (state === 'needs-decision') {
			// Its decision card says what it asks; a line of machine keys (`findings=…`) says nothing more.
			add({
				at: t.at,
				kind: 'asked',
				title: 'Asked you to decide',
				text: text && /\b\w+=\S/.test(text) ? null : text,
				url: null
			});
			continue;
		}
		const pr = PR.exec(t.text)?.[0] ?? null;
		if (pr && state === 'done') {
			const green = GREEN.test(t.text);
			add({
				at: t.at,
				kind: green ? 'checks' : 'pr',
				title: green ? 'Pull request opened, checks green' : 'Pull request opened',
				text: null,
				url: pr
			});
			continue;
		}
		if (GREEN.test(t.text)) {
			add({ at: t.at, kind: 'checks', title: 'Checks green', text: null, url: pr });
			continue;
		}
		if (STEP_STATES.has(state) && text)
			add({ at: t.at, kind: 'step', title: stepTitle(state), text, url: pr });
	}
	// What the fleet knows now and the history did not say.
	const has = (kind: TaskEventKind, url?: string | null) =>
		out.some(
			(e) =>
				(e.kind === kind || (kind === 'pr' && e.kind === 'checks')) &&
				(url === undefined || e.url === url)
		);
	if (task.preview && !has('preview', task.preview.url))
		add({
			at: task.preview.reportedAt,
			kind: 'preview',
			title: 'Preview ready',
			text: null,
			url: task.preview.url
		});
	if (task.pr && !has('pr') && task.since)
		add({ at: task.since, kind: 'pr', title: 'Pull request opened', text: null, url: task.pr.url });
	if (task.mergedAt && !has('merged'))
		add({
			at: task.mergedAt,
			kind: 'merged',
			title: 'Merged',
			text: null,
			url: task.pr?.url ?? null
		});
	// A pull request its status line already announced is not ready a second time.
	const told = (e: TaskEvent) =>
		e.title === READY &&
		out.some((o) => o !== e && (o.kind === 'pr' || o.kind === 'checks') && o.url === e.url);
	return out
		.filter((e) => !Number.isNaN(Date.parse(e.at)) && !told(e))
		.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

function stepTitle(state: string): string {
	return state === 'paused'
		? 'Waiting'
		: state === 'done'
			? 'Done'
			: state === 'resolved'
				? 'Cleared'
				: 'Progress';
}

/**
 * Where each event goes among the chat's items drawn from `from` on: before
 * the first drawn item after it (`before`, by item index), after them all
 * (`end`), or, older than every drawn item, at the top (`head`), so the
 * task's story shows even when the chat about it starts later or was cleared.
 */
export function placeEvents<T extends { at: string }>(
	items: { at: string }[],
	from: number,
	events: T[]
): { head: T[]; before: Map<number, T[]>; end: T[] } {
	const head: T[] = [];
	const before = new Map<number, T[]>();
	const end: T[] = [];
	const times = items.map((it) => Date.parse(it.at));
	const first = times.slice(from).find((t) => !Number.isNaN(t));
	for (const e of events) {
		const at = Date.parse(e.at);
		if (first === undefined) {
			end.push(e);
			continue;
		}
		if (at < first) {
			head.push(e);
			continue;
		}
		const i = times.findIndex((t, k) => k >= from && !Number.isNaN(t) && t > at);
		if (i < 0) end.push(e);
		else before.set(i, [...(before.get(i) ?? []), e]);
	}
	return { head, before, end };
}
