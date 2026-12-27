import path from 'node:path';
import { reviewWait, reviewWaitText } from './approval';
import type { BacklogRecord, FleetSnapshot, SnapshotTask } from './contracts';
import { CI_READY_NOTE, DECISIVE, taskRuns, workerWindow, type PrFeedback } from './changes';
import type { CiChecks } from './evidence';
import type { LedgerTask } from './ledger';
import { stagesFor as defaultStagesFor, type StageFacts, type StageModel } from './stages';
import { shortTitle } from '../../card';
import { runStep } from '../../changes';
import { checksLine } from '../../checks';
import { plainStatus } from '../../plain';
import type {
	Activity,
	Attention,
	BridgeMessage,
	TaskRuns,
	Pipeline,
	Project,
	TaskStatus,
	TaskSummary,
	Thumb,
	Track
} from '../../types';

/**
 * Every decision about where a piece of Wheelhouse task data comes from lives
 * in this module (with passage stages behind the StageModel interface in
 * stages.ts): how a task's plain status, "needs you" ask, worker identity and
 * history are derived from Firstmate's fleet snapshot and fleet ledger, and
 * which things Firstmate does not record yet (GAPS). The follow-up data review
 * can change a source here without touching the UI or the collector.
 *
 * Rules that matter:
 * - Current state comes from the snapshot's `current_state` (Firstmate's
 *   crew-state read). Only when that read answers unknown (an idle worker with
 *   no run says nothing) does the task's latest open status line stand in for
 *   it (recalledState): a held call, an open question, done, paused, blocked.
 *   Otherwise status-log and ledger lines are history: a progress line, never
 *   the current state.
 * - A captain hold that names a task as its origin (`Captain hold origin:`)
 *   puts that task at Your call: its call waits in the hold, so the task waits
 *   on the captain without asking twice.
 * - "Needs you" means waiting on the captain: a live captain hold, or a ship
 *   task whose open, non-draft PR is CI-ready and awaits the captain's merge
 *   (yolo off). CI-ready is crew state done, or a worker still attached to the
 *   PR (working or paused, e.g. the no-mistakes CI monitor that runs until
 *   merge) whose CI monitor log reads green or whose latest decisive status
 *   line is `done: PR <url> checks green`. Such a PR whose review GitHub says
 *   other people owe (requested of someone else, or a required approval the
 *   captain, as its author, cannot give) is "Waiting on reviewers" instead
 *   (approval.ts). A worker's open decision goes to Firstmate first, so it is
 *   "Waiting on Firstmate".
 * - Preview URLs come only from the task's own status lines: a `preview <url>`
 *   line, or an address on this machine that a line announces as its preview
 *   or board, outside code (lib/previewnote.ts).
 * - Status lines and crew-state details reach the UI only in plain words
 *   (plain.ts); the raw line is kept in `summaryRaw` for the task page.
 */

/** Things Firstmate does not expose yet, shown as honest "not available" states. */
export const GAPS = {
	deployment:
		'Deployments: Firstmate does not record deployments, and this project’s passage declares no Deployed step (a `.wheelhouse.yaml` can add one).',
	preview:
		'Preview URLs: only shown when a worker names one in a status line (`preview <url>`, or an address on this machine that a line announces as its preview or board).',
	decisionOptions:
		'Decision options: decisions are free text, so they show as text and are answered through Firstmate.',
	landedHistory:
		'History after cleanup: Firstmate removes a task’s worker records when it is cleaned up; only the backlog row, its data folder, the PR and the fleet ledger remain.',
	modelDefault:
		'Model: Firstmate records the requested model; “default” means the harness default, and the actual model is not recorded.'
} as const;

export const STATUS_LABEL: Record<TaskStatus, string> = {
	'needs-review': 'Needs your review',
	'needs-decision': 'Needs your decision',
	'with-firstmate': 'Waiting on Firstmate',
	'with-reviewers': 'Waiting on reviewers',
	working: 'Working',
	waiting: 'Waiting',
	blocked: 'Blocked',
	failed: 'Failed',
	lost: 'Lost contact',
	unknown: 'State unknown',
	done: 'Finished',
	queued: 'Queued',
	landed: 'Landed',
	closed: 'Closed'
};

const PR_NUMBER = /\/pull\/(\d+)(?:[/?#]|$)/;

export function prNumber(url: string): number | null {
	const m = PR_NUMBER.exec(url);
	return m ? Number(m[1]) : null;
}

export function trackOf(kind: string | null): Track {
	return kind === 'scout' ? 'scout' : 'ship';
}

const isYoloOn = (yolo: string | null) => (yolo ?? '').toLowerCase() === 'on';
const isoSeconds = (ts: number) => new Date(ts * 1000).toISOString();

export interface ProjectRegistryEntry {
	name: string;
	description: string | null;
	/** The bracketed delivery posture as written, e.g. `no-mistakes-prod-only +yolo`. */
	posture: string | null;
}

/** Parse Firstmate's data/projects.md lines: `- name [posture] - description (added …)`. */
export function parseProjectsRegistry(text: string): ProjectRegistryEntry[] {
	const out: ProjectRegistryEntry[] = [];
	for (const line of text.split('\n')) {
		const m = /^-\s+([A-Za-z0-9._-]+)(?:\s+\[([^\]]*)\])?(?:\s+-\s+(.*))?$/.exec(line.trim());
		if (!m) continue;
		const description = (m[3] ?? '').replace(/\s*\(added [^)]*\)\s*$/, '').trim();
		out.push({ name: m[1], description: description || null, posture: m[2]?.trim() || null });
	}
	return out;
}

export const UNASSIGNED = 'unassigned';

function projectIdForTask(task: SnapshotTask, fmRoot: string | null): string {
	if (task.backlog?.repo) return task.backlog.repo;
	if (task.project) {
		if (fmRoot && path.resolve(task.project) === path.resolve(fmRoot)) return 'firstmate';
		return path.basename(task.project);
	}
	return UNASSIGNED;
}

/** Review evidence for one task, gathered by the collector from the evidence reader. */
export interface ReviewSignals {
	/** How many screenshots the task has. */
	screenshots: number;
	/** The newest few of them, for the card's thumbnails. */
	shots?: { name: string; url: string }[];
	/** What the task's no-mistakes CI monitor last logged about the PR's checks. */
	ciChecks: CiChecks;
	/** The PR is a draft (null when unknown). */
	prDraft: boolean | null;
	/** The PR's forge state, e.g. open, closed or merged (null when unknown). */
	prState: string | null;
	/** Review feedback and the head of the task's pull request, read from GitHub (absent: not read). */
	feedback?: PrFeedback | null;
}

/** Live progress for one task, gathered by the collector. */
export interface LiveSignals {
	/** The active validation run's current step (from its step logs). */
	pipeline: Pipeline | null;
	/** Files changed in the task worktree. */
	filesChanged: number | null;
	/** Docs and decision records the task's session referenced (read or changed), and how many it changed. */
	docs?: { referenced: number; changed: number } | null;
}

export interface DeriveContext {
	registry: ProjectRegistryEntry[];
	/** Card thumbnails by task id, gathered by the evidence reader. */
	thumbs: Map<string, Thumb>;
	/** Review evidence by task id (absent: nothing gathered). */
	review?: Map<string, ReviewSignals>;
	/** Live progress by task id (absent: nothing gathered). */
	live?: Map<string, LiveSignals>;
	/** Fleet ledger history by task id (empty when the ledger is off). */
	ledger: Map<string, LedgerTask>;
	/** The change requests Wheelhouse sent to Firstmate (Messenger.changeRequests). */
	sent?: readonly BridgeMessage[];
	/** The stage model for a project (defaults to stages.ts's choice). */
	stagesFor?: (projectId: string) => StageModel;
	/** Live captain holds by the task each names as its origin (deriveTasks fills it). */
	heldFor?: Map<string, HeldCall>;
	/** The ids of tasks that are done, so a hold among them was answered (deriveTasks fills it). */
	doneIds?: ReadonlySet<string>;
	/** For each relaunched task, when a snapshot last saw its previous worker generation (epoch seconds). */
	relaunchedAt?: Map<string, number>;
	/** Seconds since the epoch, for ages. */
	nowSeconds: number;
	/**
	 * When the snapshot was read (epoch seconds), which the ages it reports count
	 * from; defaults to nowSeconds. Anchoring them there keeps a task's last
	 * report at the same time on every rebuild until the next snapshot.
	 */
	snapshotSeconds?: number;
}

export function ageText(seconds: number): string {
	if (seconds < 90) return 'just now';
	const m = Math.round(seconds / 60);
	if (m < 90) return `${m} min ago`;
	const h = Math.round(m / 60);
	if (h < 36) return `${h} h ago`;
	return `${Math.round(h / 24)} days ago`;
}

/** The worker's latest status line (ledger first, else the snapshot's last event). */
function latestStatus(
	task: SnapshotTask | null,
	ledger: LedgerTask | null,
	ctx: Pick<DeriveContext, 'nowSeconds' | 'snapshotSeconds'>
): { state: string | null; text: string; ageSeconds: number | null } | null {
	const { nowSeconds } = ctx;
	const last = ledger?.statuses.at(-1);
	if (last?.text) {
		return { state: last.state, text: last.text, ageSeconds: Math.max(0, nowSeconds - last.ts) };
	}
	const e = task?.lastEvent;
	if (!e?.note) return null;
	const since = Math.max(0, nowSeconds - (ctx.snapshotSeconds ?? nowSeconds));
	return {
		state: e.state || null,
		text: e.note,
		ageSeconds: e.ageSeconds === null ? null : e.ageSeconds + since
	};
}

/** The worker was relaunched and its latest status line predates the new session. */
function previousSession(
	task: SnapshotTask | null,
	ledger: LedgerTask | null,
	ctx: Pick<DeriveContext, 'relaunchedAt' | 'nowSeconds' | 'snapshotSeconds'>
): boolean {
	const since = task ? ctx.relaunchedAt?.get(task.id) : undefined;
	if (since === undefined || task?.current?.state !== 'working' || task.endpoint.exists === false)
		return false;
	const last = latestStatus(task, ledger, ctx);
	return last?.ageSeconds != null && ctx.nowSeconds - last.ageSeconds < since;
}

/** Latest progress line from history in plain words, labelled with its age. */
function historySummary(
	task: SnapshotTask | null,
	ledger: LedgerTask | null,
	ctx: Pick<DeriveContext, 'relaunchedAt' | 'nowSeconds' | 'snapshotSeconds'>
): { text: string; raw: string } | null {
	const last = latestStatus(task, ledger, ctx);
	if (!last) return null;
	const text = plainStatus(last.state, last.text);
	return {
		text:
			(previousSession(task, ledger, ctx)
				? 'The worker was relaunched and has not reported since. Last report from the previous session: '
				: '') + (last.ageSeconds === null ? text : `${text} (${ageText(last.ageSeconds)})`),
		raw: last.text.trim()
	};
}

function worker(task: SnapshotTask | null, ledger: LedgerTask | null): TaskSummary['worker'] {
	const harness = task?.harness ?? ledger?.dispatched?.harness ?? null;
	if (!harness && !task) return null;
	return {
		harness,
		name: workerWindow(task?.endpoint.target ?? null),
		model: ledger?.dispatched?.model ?? null,
		modelKnown: ledger?.dispatched !== null && ledger?.dispatched !== undefined,
		mode: task?.mode ?? null,
		yolo: task?.yolo ?? null
	};
}

/** The latest decisive status line is a CI-ready report (`done: PR <url> checks green`). */
export function historyReportsCiReady(task: SnapshotTask, ledger: LedgerTask | null): boolean {
	const statuses = ledger?.statuses ?? [];
	for (let i = statuses.length - 1; i >= 0; i--) {
		const s = statuses[i];
		if (s.state && DECISIVE.has(s.state)) {
			return s.state === 'done' && CI_READY_NOTE.test(s.text);
		}
	}
	const e = task.lastEvent;
	return e?.state === 'done' && CI_READY_NOTE.test(e.note ?? '');
}

/** A captain hold that stands for a task's call. */
export interface HeldCall {
	/** The hold's own task, when Firstmate registered one; null when only a status line names it. */
	id: string | null;
	title: string | null;
}

/** Where a worker can stand by its own status lines. */
export type RecalledStanding =
	'working' | 'paused' | 'blocked' | 'failed' | 'done' | 'needs-decision' | 'captain-held';

export interface RecalledState {
	state: RecalledStanding;
	key: string | null;
	text: string;
	/** It stands because a question or hold after it was answered: the call was made since. */
	answered: boolean;
}

const STANDING: ReadonlySet<string> = new Set<RecalledStanding>([
	'working',
	'paused',
	'blocked',
	'failed',
	'done',
	'needs-decision',
	'captain-held'
]);
/** Lines that open something a later `resolved` line closes: a question, a hold, a block, a wait. */
const OPENS = new Set(['needs-decision', 'captain-held', 'blocked', 'paused']);

/**
 * Where the worker stands by its own status lines, for when Firstmate's
 * crew-state read answers unknown (an idle worker with no run says nothing):
 * its latest line that still stands. Notes, routing and the like say nothing
 * about it. A `resolved [key=k]` line closes the question, hold or block keyed
 * k, and an unkeyed one the unkeyed line it follows, so the line before that
 * stands again; so does a question or captain hold whose hold Firstmate has
 * since closed (`answered`: the ids of tasks that are done), which a
 * `captain-held` line names by its key or as `tracked by <hold>`. Read from
 * the fleet ledger, else the status log's last line.
 */
export function recalledState(
	task: SnapshotTask,
	ledger: LedgerTask | null,
	answered: ReadonlySet<string> = new Set()
): RecalledState | null {
	const statuses = ledger?.statuses ?? [];
	const closed = new Set<string>(answered);
	let closesUnkeyed = 0;
	let skipped = false;
	for (let i = statuses.length - 1; i >= 0; i--) {
		const s = statuses[i];
		if (s.state === 'resolved') {
			if (s.key) closed.add(s.key);
			else closesUnkeyed++;
			continue;
		}
		if (!s.state || !STANDING.has(s.state)) continue;
		if (OPENS.has(s.state)) {
			const tracked = s.state === 'captain-held' ? TRACKED_BY.exec(s.text)?.[1] : undefined;
			const unkeyed = !s.key && closesUnkeyed > 0;
			if ((s.key && closed.has(s.key)) || (tracked && closed.has(tracked)) || unkeyed) {
				if (unkeyed) closesUnkeyed--;
				skipped ||= s.state === 'needs-decision' || s.state === 'captain-held';
				continue;
			}
		}
		const state = s.state as RecalledStanding;
		return { state, key: s.key, text: s.text.trim(), answered: skipped };
	}
	if (statuses.length) return null;
	const e = task.lastEvent;
	if (!e?.state || !STANDING.has(e.state)) return null;
	const text = (e.note ?? '').trim();
	const tracked = e.state === 'captain-held' ? TRACKED_BY.exec(text)?.[1] : undefined;
	// Its hold was answered, and the line before it is not at hand: the worker waits to go on.
	if (tracked && closed.has(tracked)) return { state: 'paused', key: null, text, answered: true };
	return { state: e.state as RecalledStanding, key: null, text, answered: false };
}

/** The hold a `captain-held` line says carries its call: `tracked by <hold>`. */
const TRACKED_BY = /\btracked by ([A-Za-z0-9._-]+)/;

/** The crew state a recalled standing reads as. */
const RECALLED_CREW: Record<RecalledStanding, string> = {
	working: 'working',
	paused: 'paused',
	blocked: 'blocked',
	failed: 'failed',
	done: 'done',
	'needs-decision': 'paused',
	'captain-held': 'paused'
};

/**
 * The task's PR is CI-ready and waits only on a merge decision. no-mistakes
 * keeps its CI monitor running until the PR merges, so crew state can read
 * working (run-step at the ci step) or paused while the PR is already green.
 */
export function prAwaitsMerge(
	task: SnapshotTask,
	ledger: LedgerTask | null,
	signals: Pick<ReviewSignals, 'ciChecks' | 'prDraft' | 'prState'> | null
): boolean {
	const cs = task.current;
	if (!cs || signals?.prDraft === true) return false;
	if (signals?.prState && signals.prState.toLowerCase() !== 'open') return false;
	if (cs.state === 'done') return true;
	if (task.openDecisions.some((d) => d.summary)) return false;
	if (cs.state === 'unknown' && task.endpoint.exists === false) {
		return (
			signals?.prState?.toLowerCase() === 'open' &&
			signals.prDraft === false &&
			signals.ciChecks === 'green'
		);
	}
	if (cs.state !== 'working' && cs.state !== 'paused') return false;
	const phase = runPhase(task.current);
	// A fix round is not a CI monitor waiting on merge.
	if (phase === 'fixing') return false;
	const ci = signals?.ciChecks ?? 'unknown';
	if (ci === 'not-ready') return false;
	if (ci === 'green') return true;
	// A run that crew state does not place at its ci step needs its own CI log to say green.
	return phase !== 'running' && historyReportsCiReady(task, ledger);
}

/**
 * Where a run-step crew state places its no-mistakes run: `ci` (the ci step),
 * `fixing` (a fix round), `running` (any other active step; Firstmate reads
 * the CI monitor phase as `validating (running)` too), or null when crew
 * state does not come from a run.
 */
export function runPhase(cs: SnapshotTask['current']): 'ci' | 'fixing' | 'running' | null {
	if (!cs || cs.source !== 'run-step' || cs.state === 'done') return null;
	const detail = cs.detail ?? '';
	if (/^ci running\b/.test(detail)) return 'ci';
	if (/\bfixing\b/.test(detail)) return 'fixing';
	return 'running';
}

const STEP_FIX: Record<string, string> = {
	review: 'fixing review findings',
	test: 'fixing test failures',
	lint: 'fixing lint findings',
	document: 'fixing documentation findings'
};

/** The validation run's step in plain words, e.g. "Validating: fixing review findings (round 2)". */
export function pipelineText(p: Pipeline): string {
	if (p.step === 'ci') return 'Validating: waiting for CI checks';
	if (p.round !== null) {
		return `Validating: ${STEP_FIX[p.step] ?? `fixing ${p.label.toLowerCase()} findings`} (round ${p.round})`;
	}
	return `Validating: ${p.label.toLowerCase()} step`;
}

/**
 * What a live task is doing now: the validation run in plain words when
 * no-mistakes reported its steps, else the run's step while one runs, else
 * what crew state reads from a run (parked at a gate, CI), else the
 * worker's latest status line, else crew state. Always plain words.
 */
export function activityFor(
	task: SnapshotTask,
	status: TaskStatus,
	summary: string | null,
	ledger: LedgerTask | null,
	pipeline: Pipeline | null,
	ctx: Pick<DeriveContext, 'relaunchedAt' | 'nowSeconds' | 'snapshotSeconds'>
): Activity | null {
	const { nowSeconds } = ctx;
	const cs = task.current;
	const observedAt = cs?.observedAt ?? null;
	if (status === 'unknown' || (status === 'lost' && !latestStatus(task, ledger, ctx))) {
		return summary ? { text: summary, at: observedAt, source: 'state' } : null;
	}
	// A run whose steps no-mistakes reported reads the same on every surface (checks.ts).
	if (status !== 'lost' && pipeline?.steps.length && cs?.source === 'run-step') {
		return { text: checksLine(pipeline, null), at: pipeline.startedAt, source: 'pipeline' };
	}
	if (status !== 'lost' && pipeline && cs?.state === 'working' && runPhase(cs) !== null) {
		return { text: pipelineText(pipeline), at: pipeline.startedAt, source: 'pipeline' };
	}
	if (status !== 'lost' && cs?.source === 'run-step' && cs.detail) {
		return { text: plainStatus(cs.state, cs.detail), at: observedAt, source: 'state' };
	}
	const last = latestStatus(task, ledger, ctx);
	if (last) {
		return {
			text: plainStatus(last.state, last.text),
			at: last.ageSeconds === null ? null : isoSeconds(nowSeconds - last.ageSeconds),
			source: 'status',
			...(status === 'lost'
				? { history: 'last-report' as const }
				: previousSession(task, ledger, ctx)
					? { history: 'previous-session' as const }
					: {})
		};
	}
	return cs?.detail
		? { text: plainStatus(cs.state, cs.detail), at: observedAt, source: 'state' }
		: null;
}

/** When a task landed (epoch ms): the ledger's merge time, else the end of its backlog completion day. */
function landedAt(merge: LedgerTask['merged'], completedOn: string | null): number | null {
	if (merge) return merge.ts * 1000;
	if (!completedOn) return null;
	const d = Date.parse(`${completedOn}T23:59:59`);
	return Number.isNaN(d) ? null : d;
}

function previewFact(ledger: LedgerTask | null): StageFacts['preview'] {
	return ledger?.preview ? { url: ledger.preview.url, at: isoSeconds(ledger.preview.ts) } : null;
}

function preview(ledger: LedgerTask | null): TaskSummary['preview'] {
	return ledger?.preview
		? { url: ledger.preview.url, reportedAt: isoSeconds(ledger.preview.ts) }
		: null;
}

function board(ledger: LedgerTask | null): TaskSummary['board'] {
	return ledger?.board ? { url: ledger.board.url, reportedAt: isoSeconds(ledger.board.ts) } : null;
}

/** The steps a rework run has reached the pull request at: the run pushed, or its CI runs. */
const PR_STEPS = new Set(['push', 'pr', 'ci']);

/** Status lines that say a worker is at work on its task (rather than finished with it). */
const AT_WORK = new Set(['working', 'paused', 'needs-decision', 'blocked']);

/** The ledger recorded the task's PR merged: the PR it names, when it names one, is the task's. */
function ledgerMergedPr(ledger: LedgerTask | null, prUrl: string | null): boolean {
	const pr = ledger?.merged?.pr;
	return ledger?.merged != null && (pr == null || prUrl == null || pr === prUrl);
}

/**
 * The worker reported being at work after the ledger recorded its PR merged,
 * and neither the backlog nor the worker says the task is done: a follow-up
 * on a new branch in the same task, whose recorded PR is still the merged one.
 */
function backAtWorkAfterMerge(
	ledger: LedgerTask | null,
	prUrl: string | null,
	backlogState: string | null,
	state: string
): boolean {
	if (!ledgerMergedPr(ledger, prUrl) || backlogState === 'done' || state === 'done') return false;
	const at = ledger!.merged!.ts;
	return ledger!.statuses.some((s) => s.ts > at && s.state !== null && AT_WORK.has(s.state));
}

/** Derive one live task (a snapshot row with worker metadata). */
export function deriveLiveTask(
	task: SnapshotTask,
	ctx: DeriveContext,
	fmRoot: string | null
): TaskSummary {
	const ledger = ctx.ledger.get(task.id) ?? null;
	const backlog = task.backlog;
	const track = trackOf(task.kind ?? backlog?.kind ?? null);
	const cs = task.current;
	// Crew state says nothing of an idle worker with no run: its own status lines stand in
	// (a worker whose terminal is gone is lost, whatever it last said).
	const recalled =
		(!cs || cs.state === 'unknown') && task.endpoint.exists !== false
			? recalledState(task, ledger, ctx.doneIds)
			: null;
	// A scout whose report is in and whose call was answered since has finished its work.
	const reported = recalled?.answered === true && track === 'scout' && task.report.present;
	const state = reported
		? 'done'
		: recalled
			? RECALLED_CREW[recalled.state]
			: (cs?.state ?? 'unknown');
	const prUrl = task.prUrl ?? ledger?.prReady?.pr ?? backlog?.prUrl ?? null;
	const decisions = task.openDecisions.filter((d) => d.summary);
	if (!decisions.length && recalled?.state === 'needs-decision' && recalled.text) {
		decisions.push({ key: recalled.key, verb: 'needs-decision', summary: recalled.text });
	}
	const captainHold = backlog?.captainActionable === true;
	// The task's call waits in a captain hold of its own (deriveTasks), or a status line says so,
	// unless crew state reads the worker at work again.
	const held: HeldCall | null =
		captainHold || cs?.state === 'working'
			? null
			: (ctx.heldFor?.get(task.id) ??
				(recalled?.state === 'captain-held' ? { id: null, title: null } : null));
	const endpointGone = task.endpoint.exists === false;
	const signals = ctx.review?.get(task.id) ?? null;
	// What GitHub last said of the PR: merged lands the task even before Firstmate records it,
	// unless a hold or a question on it still waits for an answer.
	const prState = (signals?.prState ?? signals?.feedback?.state ?? null)?.toLowerCase() ?? null;
	const waiting =
		captainHold ||
		held !== null ||
		decisions.length > 0 ||
		task.openDecisions.some((d) => d.summary || d.key);
	// A worker still in flight that reported work after its PR merged is on a follow-up in the
	// same task: it is at work again, not landed, so it stays on deck and in its project's counts.
	const followUp = backAtWorkAfterMerge(ledger, prUrl, backlog?.state ?? null, state);
	const ledgerMerge = !followUp && ledgerMergedPr(ledger, prUrl) ? ledger!.merged : null;
	const merged = !followUp && (ledgerMerge != null || (prState === 'merged' && !waiting));
	// Closed without merging, with its worker no longer at work on it and nothing waiting on it.
	const closed =
		!merged && !waiting && prState === 'closed' && state !== 'working' && backlog?.state !== 'done';
	// On a follow-up the recorded PR is the merged one: it is not open, ready or reworked any more.
	const livePr = followUp ? null : prUrl;
	const awaits = track === 'ship' && !!livePr && prAwaitsMerge(task, ledger, signals);
	const runs: TaskRuns | null =
		track === 'ship' && livePr
			? taskRuns({
					prUrl: livePr,
					ledger,
					feedback: signals?.feedback ?? null,
					sent: ctx.sent ?? [],
					taskId: task.id,
					merged: merged || backlog?.state === 'done'
				})
			: null;
	const run = runs?.runs[runs.runs.length - 1] ?? null;
	// Changes requested after the PR was ready start a new run: the worker's turn, not the captain's.
	const addressing = runs?.reworking === true;
	const prReady = awaits && !addressing;

	let status: TaskStatus;
	let attention: Attention | null = null;
	let summary: string | null = null;
	let summaryRaw: string | null = null;
	const fromState = (verb: string, raw: string | null | undefined) => {
		summaryRaw = raw ?? null;
		return raw ? plainStatus(verb, raw) : null;
	};

	if (track === 'ship' && (merged || backlog?.state === 'done')) {
		status = 'landed';
	} else if (track === 'ship' && closed) {
		status = 'closed';
		summary = 'Its pull request was closed without merging.';
	} else if (captainHold) {
		status = 'needs-decision';
		attention = {
			kind: 'decision',
			owner: 'captain',
			text: backlog?.holdReason ?? decisions[0]?.summary ?? 'Firstmate is holding this for you.',
			url: null
		};
	} else if (prReady && prUrl && !isYoloOn(task.yolo) && state !== 'unknown') {
		// Ready is the captain's move unless GitHub says it waits on other people's review.
		const wait = reviewWait(signals?.feedback?.review);
		const others = wait.on === 'reviewers';
		status = others ? 'with-reviewers' : 'needs-review';
		attention = {
			kind: 'review',
			owner: others ? 'reviewers' : 'captain',
			...(wait.on === 'captain' && wait.approved ? { approved: true } : {}),
			text: reviewWaitText(prNumber(prUrl), wait),
			url: prUrl
		};
	} else if (endpointGone && state !== 'done') {
		status = 'lost';
		const h = historySummary(task, ledger, ctx);
		summaryRaw = h?.raw ?? null;
		summary = [
			'The worker’s terminal is gone, so Wheelhouse cannot see it any more.',
			prReady && prUrl
				? `Needs your review: ${prUrl}.`
				: livePr
					? `Pull request: ${livePr}.`
					: null,
			h ? `Last report: ${h.text}` : null,
			'The work is still in the task’s copy; Firstmate’s relaunch will bring the worker back once that recovery is available.'
		]
			.filter(Boolean)
			.join(' ');
	} else if (state === 'blocked') {
		status = 'blocked';
		summary = fromState('blocked', decisions[0]?.summary ?? cs?.detail);
	} else if (state === 'failed') {
		status = 'failed';
		summary = fromState('failed', cs?.detail);
	} else if (decisions.length) {
		status = 'with-firstmate';
		summaryRaw = decisions[0].summary!;
		attention = {
			kind: 'decision',
			owner: 'firstmate',
			text: plainStatus(decisions[0].verb ?? 'needs-decision', decisions[0].summary),
			url: null
		};
	} else if (held) {
		// The call itself is the hold's, in Decisions: the task waits on it without asking twice.
		status = 'waiting';
		summary = `Your call is waiting in Decisions${held.title ? `: ${held.title}` : ''}.`;
	} else if (addressing && state !== 'parked' && state !== 'paused') {
		status = 'working';
		summary = run!.basis;
	} else if (state === 'working') {
		status = 'working';
	} else if (state === 'parked' || state === 'paused') {
		status = 'waiting';
		summary = fromState(state, cs?.detail);
	} else if (state === 'done') {
		status = 'done';
		if (reported) summary = 'Its report is in, and the call on it was answered.';
	} else {
		status = 'unknown';
		summary =
			fromState('unknown', cs?.detail) ?? 'Firstmate could not read this task’s current state.';
	}
	if (!summary && attention) summary = attention.text;
	let summaryIsHistory = false;
	if (!summary) {
		const h = historySummary(task, ledger, ctx);
		summary = h?.text ?? null;
		summaryRaw = h?.raw ?? null;
		summaryIsHistory = h !== null;
	}
	const live = ctx.live?.get(task.id) ?? null;
	const pipeline = live?.pipeline ?? null;

	const facts: StageFacts = {
		track,
		backlogState: backlog?.state ?? null,
		live: true,
		crewState: recalled ? state : (cs?.state ?? null),
		crewSource: recalled ? 'status-log' : (cs?.source ?? null),
		mode: task.mode,
		yolo: task.yolo,
		// A new run builds again: its Pull request step comes when it pushes or its CI runs.
		prUrl:
			addressing && !(runPhase(cs) === 'ci' || PR_STEPS.has(pipeline?.step ?? '')) ? null : livePr,
		prReady,
		merged,
		reportPresent: task.report.present,
		captainHold: captainHold || held !== null,
		taskId: task.id,
		landedAt: landedAt(ledgerMerge, backlog?.state === 'done' ? backlog.completion.date : null),
		preview: previewFact(ledger)
	};
	const projectId = projectIdForTask(task, fmRoot);
	// A held or answered call says where the task stands better than the line that held it.
	const activity =
		(held && status === 'waiting') || reported
			? { text: summary!, at: cs?.observedAt ?? null, source: 'state' as const }
			: activityFor(task, status, summary, ledger, pipeline, ctx);
	const passage = (ctx.stagesFor ?? defaultStagesFor)(projectId).passage(facts);
	const reworkLabel = addressing ? runStep({ runs, passage }) : null;
	const outputAvailable = task.endpoint.exists === true;

	const title = backlog?.title ?? task.id;
	return {
		id: task.id,
		title,
		shortTitle: shortTitle(title, projectId),
		projectId,
		kind: task.kind ?? backlog?.kind ?? null,
		track,
		status,
		addressingReview: addressing,
		runs,
		statusLabel:
			reworkLabel && (status === 'working' || status === 'waiting')
				? reworkLabel
				: held && status === 'waiting'
					? 'Waiting on your call'
					: status === 'done'
						? track === 'scout'
							? 'Report ready'
							: 'Finished; with Firstmate'
						: STATUS_LABEL[status],
		summary,
		summaryIsHistory,
		summaryRaw,
		activity:
			// Until the worker says more, its last word is the ready report the captain answered.
			addressing && activity?.source === 'status' && historyReportsCiReady(task, ledger)
				? {
						text: run!.basis!,
						at: run!.startedAt,
						source: 'status',
						...(activity.history ? { history: activity.history } : {})
					}
				: activity,
		busy: status === 'working' && cs?.state === 'working' && cs.freshness === 'fresh',
		pipeline,
		filesChanged: live?.filesChanged ?? null,
		worker: worker(task, ledger),
		branch: task.branch,
		passage,
		attention,
		current: cs
			? {
					state: cs.state,
					source: cs.source,
					detail: cs.detail,
					observedAt: cs.observedAt,
					fresh: cs.freshness === 'fresh'
				}
			: null,
		pr: prUrl ? { url: prUrl, number: prNumber(prUrl) } : null,
		since: backlog?.since ?? null,
		completedOn: backlog?.state === 'done' ? backlog.completion.date : null,
		mergedAt: ledgerMerge ? isoSeconds(ledgerMerge.ts) : null,
		preview: preview(ledger),
		board: board(ledger),
		blockedBy: backlog?.unresolvedBlockerIds ?? [],
		origin: taskOrigin(task.id, backlog?.body),
		hasReport: task.report.present,
		outputAvailable,
		outputNote: outputAvailable
			? null
			: endpointGone
				? 'The worker’s terminal no longer exists.'
				: task.backend && task.backend !== 'tmux'
					? `The live view is not available for this worker’s ${task.backend} terminal; its state here comes from Firstmate’s records.`
					: 'Firstmate did not report a terminal for this worker.',
		thumb: ctx.thumbs.get(task.id) ?? { kind: 'none' },
		screenshots: signals?.screenshots ?? 0,
		shots: signals?.shots ?? []
	};
}

/** Derive a backlog-only record (queued, landed, or in flight with no worker record). */
export function deriveBacklogTask(
	record: BacklogRecord,
	ctx: DeriveContext,
	orphan: boolean
): TaskSummary {
	const ledger = ctx.ledger.get(record.id) ?? null;
	const track = trackOf(record.kind ?? ledger?.dispatched?.kind ?? null);
	const prUrl = record.prUrl ?? ledger?.merged?.pr ?? ledger?.prReady?.pr ?? null;
	let status: TaskStatus;
	let summary: string | null = null;
	let attention: Attention | null = null;

	if (record.state === 'done' || (track === 'ship' && ledger?.merged)) {
		status = 'landed';
		const verb = record.completion.verb || (record.state === 'done' ? 'done' : 'merged');
		const when = ledger?.merged
			? ageText(Math.max(0, ctx.nowSeconds - ledger.merged.ts))
			: record.completion.date
				? `on ${record.completion.date}`
				: null;
		summary = when ? `${verb[0].toUpperCase()}${verb.slice(1)} ${when}.` : null;
	} else if (record.captainActionable) {
		status = 'needs-decision';
		attention = {
			kind: 'decision',
			owner: 'captain',
			text: record.holdReason ?? 'Firstmate is holding this for you.',
			url: null
		};
		summary = attention.text;
	} else if (orphan) {
		status = 'unknown';
		summary = 'Firstmate lists this as in flight, but has no worker record for it.';
	} else {
		status = 'queued';
		summary = record.unresolvedBlockerIds.length
			? `Waiting on ${record.unresolvedBlockerIds.join(', ')}.`
			: 'Not started yet.';
	}

	const projectId = record.repo ?? ledger?.dispatched?.project ?? UNASSIGNED;
	const passage = (ctx.stagesFor ?? defaultStagesFor)(projectId).passage({
		track,
		backlogState: record.state,
		live: false,
		crewState: null,
		crewSource: null,
		mode: null,
		yolo: null,
		prUrl,
		prReady: false,
		merged: record.state === 'done' || (ledger?.merged !== null && ledger?.merged !== undefined),
		reportPresent: false,
		captainHold: record.captainActionable,
		taskId: record.id,
		landedAt: landedAt(
			ledger?.merged ?? null,
			record.state === 'done' ? record.completion.date : null
		),
		preview: previewFact(ledger)
	});

	const title = record.title ?? record.id;
	return {
		id: record.id,
		title,
		shortTitle: shortTitle(title, projectId),
		projectId,
		kind: record.kind,
		track,
		status,
		statusLabel: STATUS_LABEL[status],
		// Earlier runs stay visible after the worker is gone.
		runs:
			track === 'ship' && prUrl
				? taskRuns({
						prUrl,
						ledger,
						feedback: ctx.review?.get(record.id)?.feedback ?? null,
						sent: ctx.sent ?? [],
						taskId: record.id,
						merged: record.state === 'done' || !!ledger?.merged
					})
				: null,
		summary,
		summaryIsHistory: false,
		summaryRaw: null,
		activity: null,
		busy: false,
		pipeline: null,
		filesChanged: null,
		worker: worker(null, ledger),
		branch: null,
		passage,
		attention,
		current: null,
		pr: prUrl ? { url: prUrl, number: prNumber(prUrl) } : null,
		since: record.since,
		completedOn: record.state === 'done' ? record.completion.date : null,
		mergedAt: ledger?.merged ? isoSeconds(ledger.merged.ts) : null,
		preview: preview(ledger),
		board: board(ledger),
		blockedBy: record.unresolvedBlockerIds,
		origin: taskOrigin(record.id, record.body),
		hasReport: ctx.thumbs.get(record.id)?.kind === 'report',
		outputAvailable: false,
		outputNote:
			record.state === 'done'
				? 'This task has landed; its worker is gone.'
				: 'No worker is running for this task.',
		thumb: ctx.thumbs.get(record.id) ?? { kind: 'none' },
		screenshots: ctx.review?.get(record.id)?.screenshots ?? 0,
		shots: ctx.review?.get(record.id)?.shots ?? []
	};
}

/** Backlog records shown without a live worker: queued, done, and orphaned in-flight rows. */
export function backlogOnly(snapshot: FleetSnapshot): { record: BacklogRecord; orphan: boolean }[] {
	const live = new Set(snapshot.tasks.map((t) => t.id));
	const orphans = new Set(snapshot.orphanInFlight);
	return snapshot.backlog.records
		.filter((r) => !live.has(r.id) && r.kind !== 'secondmate')
		.filter((r) => r.state === 'queued' || r.state === 'done' || orphans.has(r.id))
		.map((record) => ({ record, orphan: orphans.has(record.id) }));
}

/** A second mate's own row: shown as a second mate (secondmates.ts), never as a task card. */
export const isSecondMateRow = (t: Pick<SnapshotTask, 'kind'>) => t.kind === 'secondmate';

/**
 * The origin stamp at the start of a line, after the hold's set stamp when
 * the body comes as one line (an excerpt joins its lines with spaces).
 */
const HOLD_ORIGIN =
	/^[ \t]*(?:Captain hold set:[ \t]*\S+[ \t]+)?Captain hold origin:[ \t]*([^\s()]+)/im;

/**
 * The task a captain hold's call is about (`Captain hold origin: <task>` in the
 * held task's body, as Firstmate stamps it), when it names one.
 */
export function holdOrigin(body: string | null | undefined): string | null {
	return HOLD_ORIGIN.exec(body ?? '')?.[1] ?? null;
}

/** `Origin: <task>` at the start of a line, as Firstmate writes it on a follow-up (and a decision it creates). */
const ORIGIN_LINE = /^[ \t]*Origin:[ \t]*([^\s()]+)/m;

/**
 * The task a task's work continues, from its body: the hold's `Captain hold
 * origin:` stamp, else an `Origin:` line; never the task itself.
 */
export function taskOrigin(id: string, body: string | null | undefined): string | null {
	const named = holdOrigin(body) ?? ORIGIN_LINE.exec(body ?? '')?.[1] ?? null;
	const origin = named?.replace(/[.,;:]+$/, '') || null;
	return origin && origin !== id ? origin : null;
}

/** The live captain holds, by the task each names as its origin. */
export function heldCalls(snapshot: FleetSnapshot): Map<string, HeldCall> {
	const out = new Map<string, HeldCall>();
	const records = [
		...snapshot.backlog.records,
		...snapshot.tasks.flatMap((t) => (t.backlog ? [t.backlog] : []))
	];
	for (const r of records) {
		const origin = r.captainActionable ? holdOrigin(r.body) : null;
		if (origin && origin !== r.id && !out.has(origin))
			out.set(origin, { id: r.id, title: r.title });
	}
	return out;
}

/**
 * A captain hold about another task's work (a decision such as "try the
 * preview and say go") has no preview of its own: it shows its origin task's
 * live preview and review board, so the call can be made from the hold's own
 * page, its slide-out and the relay alike.
 */
function borrowOriginPreviews(snapshot: FleetSnapshot, tasks: TaskSummary[]): void {
	const byId = new Map(tasks.map((t) => [t.id, t]));
	const bodies = new Map<string, string | null>();
	for (const r of snapshot.backlog.records) bodies.set(r.id, r.body);
	for (const t of snapshot.tasks) if (t.backlog) bodies.set(t.id, t.backlog.body);
	for (const [id, body] of bodies) {
		const origin = holdOrigin(body);
		const held = byId.get(id);
		const from = origin && origin !== id ? byId.get(origin) : undefined;
		if (!held || !from) continue;
		held.preview ??= from.preview;
		held.board ??= from.board;
	}
}

/** Derive every task and project from one fleet snapshot (second mates are derived apart). */
export function deriveTasks(
	snapshot: FleetSnapshot,
	ctx: DeriveContext
): { tasks: TaskSummary[]; projects: Project[] } {
	const fmRoot = snapshot.roots.fmRoot;
	const rows = snapshot.tasks.filter((t) => !isSecondMateRow(t));
	const live = {
		...ctx,
		heldFor: ctx.heldFor ?? heldCalls(snapshot),
		doneIds:
			ctx.doneIds ??
			new Set(snapshot.backlog.records.filter((r) => r.state === 'done').map((r) => r.id))
	};
	const tasks: TaskSummary[] = rows.map((t) => deriveLiveTask(t, live, fmRoot));
	for (const { record, orphan } of backlogOnly(snapshot)) {
		tasks.push(deriveBacklogTask(record, ctx, orphan));
	}
	borrowOriginPreviews(snapshot, tasks);

	const paths = new Map<string, string>();
	for (const t of rows) {
		const id = projectIdForTask(t, fmRoot);
		if (t.project && !paths.has(id)) paths.set(id, t.project);
	}
	const registry = new Map(ctx.registry.map((r) => [r.name, r]));
	// Every registered project is listed, with or without tasks; a registered project's
	// clone lives under the Firstmate home's projects/ when no task names its path.
	const ids = [...new Set([...tasks.map((t) => t.projectId), ...registry.keys()])];
	const projects: Project[] = ids
		.map((id) => ({
			id,
			name: id === UNASSIGNED ? 'No project' : id === 'firstmate' ? 'Firstmate' : id,
			description:
				registry.get(id)?.description ?? (id === 'firstmate' ? 'Firstmate itself' : null),
			posture: registry.get(id)?.posture ?? null,
			registered: registry.has(id),
			path:
				paths.get(id) ?? (registry.has(id) && fmRoot ? path.join(fmRoot, 'projects', id) : null),
			passage: null
		}))
		.sort((a, b) =>
			a.id === UNASSIGNED ? 1 : b.id === UNASSIGNED ? -1 : a.name.localeCompare(b.name)
		);
	return { tasks, projects };
}
