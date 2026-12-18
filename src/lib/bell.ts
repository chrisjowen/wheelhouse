import { cardHref, holdCardId } from './inbox';
import type {
	AlertAction,
	AlertKind,
	FirstmateSessionView,
	FleetView,
	Picker,
	ShipAlert,
	SignIn,
	TaskSummary
} from './types';

/**
 * The ship's bell: which moments in a task's records ring it, shared by the
 * server (which raises each alert once) and the browser (which drops a
 * captain's alert from Needs you once the moment has passed).
 *
 * Each alert's id is made from the record that raised it (the PR, the
 * question's text, the status and its summary, the last word), so the
 * same moment always has the same id and rings once, however often the fleet
 * is read, and a new moment on the same task (another question) rings again.
 * A moment that passes and comes back (the PR goes green again after rework)
 * is raised again with the same id; its raise key (id and time) tells the two
 * raises apart.
 */

export const ALERT_KINDS: { kind: AlertKind; label: string; hint: string }[] = [
	{
		kind: 'pr-green',
		label: 'PR green',
		hint: 'A pull request passed its checks and waits on you'
	},
	{ kind: 'question', label: 'Question waiting', hint: 'Firstmate needs your decision' },
	{ kind: 'stuck', label: 'Worker stuck', hint: 'Blocked, failed, lost contact or gone quiet' },
	{ kind: 'landed', label: 'Merge landed', hint: 'A pull request was merged' },
	{ kind: 'issue', label: 'New issue', hint: 'A GitHub issue you watch, with the bell on' },
	{
		kind: 'events-paused',
		label: 'Events source paused',
		hint: 'A source exceeded its event rate limit'
	},
	{
		kind: 'health',
		label: 'Health',
		hint: 'Soundings found something on this computer or in Wheelhouse'
	},
	{
		kind: 'fleet',
		label: 'From the fleet',
		hint: 'Someone in your fleet asks for your review, asks a question or is blocked on you, or a source says something failed'
	}
];

/** A working task with no word for this long, and nothing running, has gone quiet. */
export const QUIET_AFTER_MS = 20 * 60_000;
/** Longest alert text; longer questions are cut (the task page has the whole of it). */
const MAX_TEXT = 220;

export type AlertDraft = Omit<ShipAlert, 'at'>;

/** The moments a task's current records show, as alerts (most tasks show none). */
export function alertsFor(task: TaskSummary, nowMs: number): AlertDraft[] {
	const out: AlertDraft[] = [];
	const base = { taskId: task.id, projectId: task.projectId, title: task.shortTitle };
	const page = taskHref(task.id);
	const open = (label: string, href: string = page): AlertAction => ({
		kind: 'open',
		label,
		href,
		external: false
	});
	const prLink = (label: string): AlertAction[] =>
		task.pr ? [{ kind: 'open', label, href: task.pr.url, external: true }] : [];
	const prName = task.pr?.number ? `Pull request #${task.pr.number}` : 'The pull request';

	if (task.status === 'needs-review' && task.attention?.kind === 'review' && task.pr) {
		const id = `pr-green:${task.id}:${task.pr.url}`;
		out.push({
			...base,
			id,
			kind: 'pr-green',
			captain: true,
			text: `${prName} is green and ready to merge.`,
			actions: [
				{
					kind: 'note',
					label: 'Merge',
					text: `Please merge ${task.pr.url} (${task.id}: ${task.shortTitle}). Sent from Wheelhouse's ship's bell.`,
					requestId: `wh-bell-merge-${digest(id)}`,
					sent: 'Asked Firstmate to merge'
				},
				...prLink('Open PR'),
				open('Open task')
			]
		});
	} else if (task.status === 'needs-decision' && task.attention?.owner === 'captain') {
		out.push({
			...base,
			id: `question:${task.id}:${digest(task.attention.text)}`,
			kind: 'question',
			captain: true,
			text: cut(task.attention.text),
			// The decision itself, in its card on the Decisions page (the hold card, cards.ts); a second
			// mate's hold card has another id (mateCards), so its task page instead.
			actions: [
				open('Open decision', task.secondMate ? page : cardHref(holdCardId(task.id))),
				open('Answer in chat', chatHref(task.id))
			]
		});
	} else if (task.status === 'blocked' || task.status === 'failed' || task.status === 'lost') {
		out.push({
			...base,
			id: `stuck:${task.id}:${task.status}:${digest(task.summaryRaw ?? task.summary ?? task.statusLabel)}`,
			kind: 'stuck',
			captain: false,
			text: cut(task.summary ? `${task.statusLabel}: ${task.summary}` : task.statusLabel),
			actions: [open('Open task'), open('Ask Firstmate', chatHref(task.id))]
		});
	} else if (quiet(task, nowMs)) {
		const mins = Math.round((nowMs - Date.parse(task.activity!.at!)) / 60_000);
		out.push({
			...base,
			id: `stuck:${task.id}:quiet:${digest(task.activity!.text)}`,
			kind: 'stuck',
			captain: false,
			text: `Gone quiet: no word for ${mins} minutes while working.`,
			actions: [open('Open task'), open('Ask Firstmate', chatHref(task.id))]
		});
	} else if (task.status === 'landed') {
		out.push({
			...base,
			id: `landed:${task.id}`,
			kind: 'landed',
			captain: false,
			text: task.pr ? `${prName} was merged.` : 'The work was merged.',
			actions: [open('Open task'), ...prLink('View PR')]
		});
	}
	return out;
}

/**
 * A menu Firstmate's session is waiting on (its question picker, or a
 * permission prompt): a question for the captain, answered in the chat. The
 * menu's signature tells one question from the next.
 */
export function sessionAlert(picker: Picker): AlertDraft {
	return {
		id: `question:firstmate:${digest(picker.signature)}`,
		kind: 'question',
		taskId: null,
		projectId: null,
		title: 'Firstmate',
		captain: true,
		text: cut(picker.title || 'Firstmate is asking you.'),
		actions: [{ kind: 'open', label: 'Answer in chat', href: '/', external: false }]
	};
}

/**
 * What Firstmate's session waits on the captain for in its terminal, which the
 * chat cannot answer: a screen it cannot read (the excerpt shows its last
 * lines), or another harness's dialog it can only name. Null when the chat can
 * show it (a question, a sign-in, a menu it can close) or nothing waits.
 */
export function terminalWait(
	view: FirstmateSessionView | null | undefined
): { detail: string | null } | null {
	if (!view || view.state !== 'ours' || view.picker || view.signIn) return null;
	return view.terminal ? { detail: view.terminal.excerpt || null } : null;
}

/** Firstmate's session waits on the captain to sign its harness in: one alert per sign-in. */
export function signInAlert(signIn: SignIn): AlertDraft {
	return {
		id: `question:firstmate:${digest(signIn.signature)}`,
		kind: 'question',
		taskId: null,
		projectId: null,
		title: 'Firstmate',
		captain: true,
		text: 'Firstmate needs you to sign in before it can carry on.',
		actions: [{ kind: 'open', label: 'Sign in from chat', href: '/', external: false }]
	};
}

/** Firstmate's session waits on the captain in its terminal: one alert while it waits. */
export function terminalAlert(): AlertDraft {
	return {
		id: 'question:firstmate:terminal',
		kind: 'question',
		taskId: null,
		projectId: null,
		title: 'Firstmate',
		captain: true,
		text: 'Firstmate is waiting for you in its terminal.',
		actions: [{ kind: 'open', label: 'Open chat', href: '/', external: false }]
	};
}

/** What Firstmate's session waits on the captain for, as an alert, or null. */
export function sessionWaitAlert(view: FirstmateSessionView): AlertDraft | null {
	if (view.picker) return sessionAlert(view.picker);
	if (view.signIn) return signInAlert(view.signIn);
	return terminalWait(view) ? terminalAlert() : null;
}

/**
 * An alert raised at a time. A note's request id is the raise's own, so a
 * moment raised again (the PR green again) asks Firstmate again, while one
 * raise asks at most once.
 */
export function raise(draft: AlertDraft, at: string): ShipAlert {
	return {
		...draft,
		at,
		actions: draft.actions.map((a) =>
			a.kind === 'note' ? { ...a, requestId: `${a.requestId}-${digest(at)}` } : a
		)
	};
}

/** One raise of an alert: what the browser rings, and dismisses, once. */
export function raiseKey(alert: ShipAlert): string {
	return `${alert.id}@${alert.at}`;
}

/** Working, not busy, nothing running, and no word for a while. */
function quiet(task: TaskSummary, nowMs: number): boolean {
	if (task.status !== 'working' || task.busy) return false;
	if (task.pipeline && task.pipeline.outcome === 'running') return false;
	const at = task.activity?.at ? Date.parse(task.activity.at) : NaN;
	return Number.isFinite(at) && nowMs - at >= QUIET_AFTER_MS;
}

/**
 * Whether a task's captain alert still waits on the captain in this fleet
 * view: the PR is still ready for review, the question still open. Other
 * alerts are news, so they always hold. With no fleet read yet, nothing is
 * dropped.
 */
export function stillHolds(alert: ShipAlert, fleet: FleetView | null): boolean {
	// A session question is settled by the server's word, not the fleet.
	if (!alert.captain || alert.taskId === null || !fleet || !fleet.collectedAt) return true;
	const task = fleet.tasks.find((t) => t.id === alert.taskId);
	if (!task) return false;
	return alertsFor(task, Date.now()).some((a) => a.id === alert.id);
}

export function taskHref(id: string): string {
	return `/tasks/${encodeURIComponent(id)}`;
}

function chatHref(id: string): string {
	return `/?chat=${encodeURIComponent(id)}`;
}

function cut(text: string): string {
	const t = text.replace(/\s+/g, ' ').trim();
	return t.length > MAX_TEXT ? `${t.slice(0, MAX_TEXT - 1).trimEnd()}…` : t;
}

/** A short, stable digest (two FNV-1a passes), the same in Node and the browser. */
export function digest(text: string): string {
	let a = 0x811c9dc5;
	let b = 0x01000193 ^ 0x5bd1e995;
	for (let i = 0; i < text.length; i++) {
		const c = text.charCodeAt(i);
		a = Math.imul(a ^ c, 0x01000193);
		b = Math.imul(b ^ c, 0x5bd1e995);
	}
	return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}

/**
 * Where a reply to an alert goes, or why it has none: an alert about a task is answered
 * in that task's conversation, one from the fleet on its card in the Fleet thread (whose
 * id the alert's carries), and Firstmate's own question in the chat. A watched issue is
 * answered on GitHub, and what Wheelhouse raised itself has no one to answer.
 */
export type AlertReply =
	| { to: 'task'; taskId: string; draft: string }
	| { to: 'firstmate'; draft: string }
	| { to: 'fleet'; fleet: string; id: string }
	| { to: 'none'; why: string };

export function alertReply(alert: Pick<ShipAlert, 'id' | 'kind' | 'taskId' | 'text'>): AlertReply {
	const draft = `About “${cut(alert.text).slice(0, 100)}”: `;
	if (alert.kind === 'fleet') {
		const m = /^fleet:([^:]+):(.+)$/.exec(alert.id);
		return m
			? { to: 'fleet', fleet: m[1], id: m[2] }
			: { to: 'none', why: 'The fleet notification it came from is gone.' };
	}
	if (alert.taskId) return { to: 'task', taskId: alert.taskId, draft };
	if (alert.kind === 'issue') return { to: 'none', why: 'From GitHub: reply on the issue.' };
	if (alert.kind === 'health' || alert.kind === 'events-paused')
		return { to: 'none', why: 'Wheelhouse raised this itself: no one to reply to.' };
	return { to: 'firstmate', draft };
}

/** The home page address a reply starts from: the task's conversation, or the whole chat. */
export function replyHref(r: Extract<AlertReply, { to: 'task' | 'firstmate' }>): string {
	const draft = `draft=${encodeURIComponent(r.draft)}`;
	return r.to === 'task' ? `/?task=${encodeURIComponent(r.taskId)}&${draft}` : `/?${draft}`;
}
