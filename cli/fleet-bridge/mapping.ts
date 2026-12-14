import { createHash } from 'node:crypto';
import type { OutgoingShipEvent, ShipEventKind } from '../../src/lib/shipevents';

/**
 * What Infinitary's first mate did, as the fleet hears it: one row of
 * Infinitary's published `v_task_events_v1`, joined to its task in
 * `v_tasks_v1`, becomes at most one ship event (wheelhouse-cloud
 * docs/events.md, "Ships sending events"). Pure, so the poller's tests pin it.
 *
 * | Infinitary `task_events.kind`         | Ship event                                  |
 * | ------------------------------------- | ------------------------------------------- |
 * | `dispatched`                          | `ship.task.dispatched`                      |
 * | `pr_opened` with `PR <label> <url>`   | `ship.pr.raised`                            |
 * | `ci` saying it failed                 | `ship.task.waiting`, why "Checks failing: …" |
 * | `ci` otherwise                        | `ship.task.step` Validating                 |
 * | `review`, `landed`                    | `ship.task.step` Review, Landed             |
 * | `merged`                              | `ship.pr.merged`, with the task's PR        |
 * | `status` saying the PR was closed     | `ship.pr.closed`, with the task's PR        |
 *
 * `operation` tasks are the app's own Settings changes, not work, and are never
 * sent. `pr_opened`'s words are not a contract (the views publish `text`, not
 * the event's data), so a row whose words no longer match sends nothing rather
 * than a wrong PR.
 */

/** One row of the bridge's query over `v_task_events_v1` and `v_tasks_v1`. */
export interface TaskEventRow {
	task_id: string;
	key: string | null;
	at: number;
	kind: string;
	text: string | null;
	title: string | null;
	task_kind: string | null;
	project_key: string | null;
}

/**
 * One ship event as the bridge sends it: Wheelhouse's own, plus `ship.task.waiting`, which
 * Wheelhouse does not send and which carries what the task waits on.
 */
export type BridgeShipEvent = Omit<OutgoingShipEvent, 'kind'> & {
	kind: ShipEventKind | 'ship.task.waiting';
	waiting?: { why: string; on?: string };
};

export interface TaskPr {
	url: string;
	repo: string;
	number: number;
	title?: string;
}

/** A GitHub pull request's address, anywhere in an event's words. */
const PR_URL = /https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)/;

/** The PR an event's words name, as Fleetyard takes it; null when they name none. */
export function prIn(text: string | null | undefined): TaskPr | null {
	const m = PR_URL.exec(text ?? '');
	if (!m) return null;
	return { url: m[0], repo: `${m[1]}/${m[2]}`.toLowerCase(), number: Number(m[3]) };
}

/**
 * The ship's own id for a row: the same row always gets the same id, so a row
 * read twice lands once (the gateway answers `replay`). 8 to 64 of
 * `A–Z a–z 0–9 - _`, whatever the task's id is made of.
 */
export const eventIdOf = (r: Pick<TaskEventRow, 'task_id' | 'at' | 'kind' | 'text'>) =>
	'inf_' +
	createHash('sha256')
		.update([r.task_id, String(r.at), r.kind, r.text ?? ''].join('\n'))
		.digest('base64url')
		.slice(0, 40);

const STEP: Record<string, string> = { ci: 'Validating', review: 'Review', landed: 'Landed' };
const FAILED = /\bfail/i;
const CLOSED = /\b(?:closed without merging|dropped)\b/i;

/**
 * The ship event a row becomes, or null. `prOf` answers the task's PR for a
 * merge or close, which its `pr_opened` row named, perhaps long before.
 */
export function shipEventOf(
	r: TaskEventRow,
	prOf: (taskId: string) => TaskPr | null
): BridgeShipEvent | null {
	if (r.task_kind === 'operation') return null;
	const title = (r.title || r.key || r.task_id).slice(0, 200);
	const task = {
		id: r.task_id.slice(0, 128),
		title,
		...(r.project_key ? { project: r.project_key.slice(0, 100) } : {})
	};
	const base = { id: eventIdOf(r), at: r.at, task };
	switch (r.kind) {
		case 'dispatched':
			return { ...base, kind: 'ship.task.dispatched' };
		case 'pr_opened': {
			const pr = prIn(r.text);
			return pr ? { ...base, kind: 'ship.pr.raised', pr: { ...pr, title } } : null;
		}
		case 'merged': {
			const pr = prOf(r.task_id);
			return pr ? { ...base, kind: 'ship.pr.merged', pr } : null;
		}
		case 'status': {
			const pr = CLOSED.test(r.text ?? '') ? prOf(r.task_id) : null;
			return pr ? { ...base, kind: 'ship.pr.closed', pr } : null;
		}
		case 'ci':
			return FAILED.test(r.text ?? '')
				? {
						...base,
						kind: 'ship.task.waiting',
						waiting: { why: `Checks failing: ${r.text ?? ''}`.slice(0, 300) }
					}
				: { ...base, kind: 'ship.task.step', step: STEP.ci };
		case 'review':
		case 'landed':
			return { ...base, kind: 'ship.task.step', step: STEP[r.kind] };
		default:
			return null;
	}
}
