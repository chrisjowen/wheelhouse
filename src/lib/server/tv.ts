import { homeLabel } from '../bridge';
import type { CrewReport } from '../crewstructure';
import { answered, escalated, type InboxCard, type InboxView } from '../inbox';
import { deckOf } from '../ondeck';
import { senderOf, wordsOf, type NotificationsView } from '../notifications';
import type { SoundingsChat } from '../soundings';
import { taskRail, type FlagTone, type RailEntry, type RailTask } from '../taskrail';
import {
	hueFor,
	needsPasskey,
	type TvDecision,
	type TvFleetEvent,
	type TvHealthLine,
	type TvLane,
	type TvRow,
	type TvState,
	type TvTask,
	type TvTaskDetail,
	type TvTone
} from '../tv';
import type { FleetView, Health, TaskDetail, TaskSummary } from '../types';

/**
 * What `/tv` shows, built from the views the rest of Wheelhouse already
 * reads (the fleet, the decision inbox, Soundings, the fleet's notifications):
 * only what a TV draws, never a terminal, a path or a secret. Pure, so it is
 * unit-tested; the routes under /api/tv/ read the runtime and hand it here.
 */

/** One colour per state, as the prototype drew it: gold needs you, blue Firstmate at work, teal going well. */
export const toneOf = (t: FlagTone): TvTone =>
	t === 'call'
		? 'gold'
		: t === 'danger'
			? 'danger'
			: t === 'busy' || t === 'warning'
				? 'work'
				: t === 'success'
					? 'teal'
					: 'muted';

const cut = (s: string | null | undefined, max: number) => {
	const t = (s ?? '').replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
};

function tvTask(e: RailTask, row: TvRow): TvTask {
	const t = e.task;
	return {
		id: t.id,
		title: t.shortTitle || t.title,
		project: t.projectId,
		row,
		status: e.flag.label,
		tone: toneOf(e.flag.tone),
		busy: t.busy,
		steps: t.passage.steps.map((s) => ({
			label: s.short || s.label,
			state: s.state,
			failed: s.failed
		})),
		at: row === 'landed' ? (t.mergedAt ?? e.at) : e.at,
		line: e.line ? cut(e.line, 160) : null,
		call: e.call?.id ?? null,
		preview: t.preview?.url ?? null,
		pr: t.pr ? { number: t.pr.number, url: t.pr.url } : null,
		filesChanged: t.filesChanged
	};
}

/** The Approve button's words for a card. */
const approveWords = (c: InboxCard) =>
	c.kind === 'merge'
		? 'Approve merge'
		: c.kind === 'preview'
			? 'Sign off'
			: c.kind === 'review'
				? 'Keep as it is'
				: 'Go ahead';

export function tvDecision(c: InboxCard): TvDecision {
	// A question that is one call with a few options: the TV offers them as buttons.
	const calls = c.choices?.calls ?? [];
	const one = calls.length === 1 && calls[0].options.length >= 2 && calls[0].options.length <= 4;
	return {
		id: c.id,
		taskId: c.taskId,
		taskTitle: c.secondMate?.taskTitle ?? c.taskTitle,
		project: c.projectId,
		kind: c.kind,
		title: cut(c.title, 140),
		context: cut(c.choices && one ? c.choices.intro || c.question : c.question, 320),
		phone: needsPasskey(c),
		picks: one
			? {
					call: calls[0].id,
					options: calls[0].options.map((o) => ({
						id: o.id,
						label: cut(o.detail ? `${o.label}: ${o.detail}` : o.label, 60),
						recommended: o.recommended
					}))
				}
			: null,
		approve: approveWords(c),
		recommendation: c.recommendation ? cut(c.recommendation.text, 200) : null,
		askedAt: c.askedAt,
		sent: answered(c) ? (c.sent?.at ?? null) : null
	};
}

/** Soundings' findings, newest first, and a line for how Firstmate reads. */
export function tvHealth(
	health: Health | null,
	soundings: SoundingsChat | null
): TvState['health'] {
	const lines: TvHealthLine[] = [];
	const tidy: Pick<SoundingsChat, 'clearedAt' | 'dismissed'> = soundings ?? {
		clearedAt: null,
		dismissed: []
	};
	const cleared = tidy.clearedAt ? Date.parse(tidy.clearedAt) : -Infinity;
	for (const c of [...(soundings?.on ? soundings.cards : [])].reverse()) {
		const handled = tidy.dismissed.includes(c.id) || Date.parse(c.at) <= cleared;
		lines.push({
			at: c.at,
			label: handled ? 'Handled' : 'Watch',
			tone: handled ? 'teal' : 'gold',
			text: cut(c.title ? `${c.headline}: ${c.title}` : c.headline, 200),
			more: cut(c.fix ?? c.cause, 200) || null
		});
	}
	const problems = health
		? [
				...health.firstmate.problems,
				...(health.collector.lastError ? [health.collector.lastError] : []),
				...(health.messaging.reason && !health.messaging.available ? [health.messaging.reason] : [])
			]
		: ['Wheelhouse has no Firstmate yet.'];
	for (const p of problems.slice(0, 3))
		lines.push({ at: null, label: 'Problem', tone: 'danger', text: cut(p, 200), more: null });
	if (health && !problems.length)
		lines.push({
			at: health.collector.lastSuccessAt,
			label: 'All clear',
			tone: 'teal',
			text: 'Firstmate answers, its fleet is read and messages reach it.',
			more: null
		});
	const open = lines.filter((l) => l.label === 'Watch').length;
	return {
		summary: problems.length
			? 'Something needs a look'
			: open
				? `${open} finding${open === 1 ? '' : 's'} to watch`
				: 'All handled',
		tone: problems.length ? 'danger' : open ? 'gold' : 'teal',
		lines
	};
}

/** The fleet's events, newest first: who did what. Chat with the fleet stays on laptop and phone. */
export function tvFleet(view: NotificationsView | null): TvState['fleet'] {
	if (!view?.on)
		return {
			on: false,
			name: null,
			events: [],
			note: view?.problem ?? 'Fleet is off on this Wheelhouse.'
		};
	const events: TvFleetEvent[] = [...view.notifications]
		.sort((a, b) => b.at - a.at)
		.slice(0, 30)
		.map((n) => {
			const who = senderOf(n);
			return {
				id: n.id,
				at: n.at,
				who: who.name,
				hue: hueFor(who.key),
				text: cut(`${who.name} ${wordsOf(n).chip}: ${n.title}`, 160),
				more:
					cut(
						[n.about.task?.project, who.sub, n.about.pr?.number ? `PR #${n.about.pr.number}` : null]
							.filter(Boolean)
							.join(' · '),
						120
					) || null
			};
		});
	return {
		on: true,
		name: view.fleets.length === 1 ? view.fleets[0].name : null,
		events,
		note: view.problem
	};
}

export interface TvInputs {
	fleet: FleetView;
	inbox: InboxView;
	health: Health | null;
	soundings: SoundingsChat | null;
	notifications: NotificationsView | null;
	now: number;
	/** Pieces of work as one row each (Settings → Experimental → Pieces of work). */
	grouped?: boolean;
}

export function tvState(i: TvInputs): TvState {
	const cards = i.inbox.available ? i.inbox.cards : [];
	const shown = cards.filter(escalated);
	const rail = taskRail(
		deckOf(i.fleet.tasks, i.now, { shown, all: cards }),
		i.fleet.tasks,
		i.grouped
	);
	const isTask = (e: RailEntry): e is RailTask => e.kind === 'task';
	const tasks = [
		...rail.needs.filter(isTask).map((e) => tvTask(e, 'needs')),
		...rail.under.map((e) => tvTask(e, 'under')),
		...rail.landed.map((e) => tvTask(e, 'landed')),
		...rail.queued.map((e) => tvTask(e, 'queued'))
	];
	const health = i.health;
	return {
		schema: 'wheelhouse-tv.v1',
		home: homeLabel(health?.firstmate.home),
		onWatch: !!health?.configured && !i.fleet.stale && health.collector.consecutiveFailures === 0,
		tasks,
		decisions: shown.map(tvDecision),
		canAnswer: i.inbox.canAnswer,
		health: tvHealth(health, i.soundings),
		fleet: tvFleet(i.notifications)
	};
}

/* ----------------------------------------------------------------- a task */

const ms = (iso: string | null | undefined) => {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(t) ? null : t;
};

/**
 * A task's timeline as lanes: Firstmate (dispatch, ready, merged), the worker
 * and each helper it brought in (its status lines; the helpers' steps), the
 * automated review (each validation run) and the captain (what was asked of
 * them, and the call open now).
 */
export function tvLanes(
	detail: Pick<TaskDetail, 'timeline' | 'validations' | 'decided'>,
	crew: CrewReport | null,
	call: InboxCard | null,
	now: number
): { lanes: TvLane[]; from: number; to: number } {
	const entries = detail.timeline.available ? detail.timeline.value : [];
	const firstmate: TvLane = { name: 'Firstmate', tone: 'captain', spans: [], marks: [] };
	const worker: TvLane = { name: 'Builder · crewmate', tone: 'build', spans: [], marks: [] };
	const review: TvLane = { name: 'Review · no-mistakes', tone: 'review', spans: [], marks: [] };
	const you: TvLane = { name: 'You', tone: 'deciding', spans: [], marks: [] };
	for (const e of entries) {
		const at = ms(e.at);
		if (at === null) continue;
		if (e.kind === 'dispatched')
			firstmate.marks.push({ at, text: 'Briefed a crewmate and started the work.' });
		else if (e.kind === 'pr-ready')
			firstmate.marks.push({ at, text: `Pull request ready: ${cut(e.text, 120)}` });
		else if (e.kind === 'merged') firstmate.marks.push({ at, text: cut(e.text, 120) || 'Merged.' });
		else if (e.kind === 'cleaned-up')
			firstmate.marks.push({ at, text: 'Cleaned up the worktree.' });
		else if (e.state === 'needs-decision')
			you.marks.push({ at, text: `Asked you: ${cut(e.text, 160)}` });
		else worker.marks.push({ at, text: cut(e.text, 180) });
	}
	for (const v of detail.validations) {
		const at = ms(v.startedAt);
		if (at !== null) review.marks.push({ at, text: cut(v.text, 180) });
	}
	for (const d of detail.decided) {
		const at = ms(d.decidedAt);
		if (at !== null)
			firstmate.marks.push({
				at,
				text: `Decided for you: ${cut(d.calls[0]?.question ?? d.step, 140)}`
			});
	}
	const asked = ms(call?.askedAt);
	if (call && asked !== null)
		you.marks.push({ at: asked, text: `Waiting on you: ${cut(call.title, 140)}` });
	// The worker's span: from the first thing it did to its last (or now, while it works).
	const work = worker.marks.map((m) => m.at);
	if (work.length) worker.spans.push({ from: Math.min(...work), to: Math.max(...work) });
	if (asked !== null) you.spans.push({ from: asked, to: now });
	const helpers: TvLane[] = (crew?.fold.agents ?? [])
		.filter((a) => a.depth > 0)
		.slice(0, 3)
		.map((a) => ({
			name: cut(a.role ? `${a.name} · ${a.role}` : a.name, 40),
			tone: 'build',
			spans: a.steps.map((s) => ({ from: s.start, to: s.end ?? crew!.until })),
			marks: [
				{ at: a.joined, text: cut(a.responsibility ?? `${a.name} joined the crew.`, 180) },
				...a.steps
					.filter((s) => s.summary)
					.map((s) => ({ at: s.end ?? s.start, text: cut(`${s.title}: ${s.summary}`, 180) }))
			]
		}));
	const lanes = [firstmate, worker, ...helpers, review, you].filter(
		(l) => l.marks.length || l.spans.length
	);
	for (const l of lanes) l.marks.sort((a, b) => a.at - b.at);
	const times = lanes.flatMap((l) => [
		...l.marks.map((m) => m.at),
		...l.spans.flatMap((s) => [s.from, s.to])
	]);
	const from = times.length ? Math.min(...times) : now - 3600_000;
	const to = Math.max(now, ...times);
	return { lanes, from, to };
}

/** The Task screen's callout and facts. */
export function tvTaskDetail(
	task: TvTask,
	summary: TaskSummary,
	detail: Pick<TaskDetail, 'timeline' | 'validations' | 'decided'>,
	crew: CrewReport | null,
	call: InboxCard | null,
	now: number
): TvTaskDetail {
	const lanes = tvLanes(detail, crew, call, now);
	const since = ms(summary.since);
	const mins = since === null ? null : Math.max(0, Math.round((now - since) / 60_000));
	const facts = [
		{
			value: summary.filesChanged === null ? '—' : String(summary.filesChanged),
			label: 'files changed'
		},
		{
			value: mins === null ? '—' : mins < 90 ? `${mins}m` : `${Math.round(mins / 60)}h`,
			label: 'on the task'
		},
		{
			value: String(detail.validations.length),
			label: detail.validations.length === 1 ? 'review round' : 'review rounds'
		}
	];
	const headline = call
		? call.kind === 'merge'
			? 'Ready for your merge'
			: call.kind === 'preview'
				? 'Ready for your sign-off'
				: 'Your call'
		: task.status;
	const body = call
		? cut(call.question, 260)
		: cut(summary.activity?.text || summary.summary, 260) ||
			'Firstmate is on it. Nothing needs you yet; this view is for following along.';
	return { task, ...lanes, facts, headline, body };
}
