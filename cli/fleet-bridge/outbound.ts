import type { Axi } from './axi';
import { prIn, shipEventOf, type BridgeShipEvent, type TaskEventRow, type TaskPr } from './mapping';
import type { State } from './store';

/**
 * Infinitary → the fleet: each tick reads the task events after the cursor from Infinitary's
 * published views and sends the ship events they make, 25 to a request.
 *
 * - **The views' version.** It reads only `_v1` views, so it checks `v_version_v1` first
 *   and sends nothing unless its major is 1 (a breaking change ships `_v2` beside them).
 * - **The cursor.** It reads `at >= cursor`, so a row written in the same millisecond as the
 *   last one read is not missed; the ids sent at the cursor's own millisecond are kept, so
 *   that overlap is not sent twice. Each event's id is the row's (mapping.ts), so a row sent
 *   again anyway, after a crash between the send and the save, is the gateway's `replay`.
 * - **How far.** The cursor moves past a row only once every event before it was answered
 *   accepted, a replay or refused (a refusal sending again cannot change). A `limited` answer,
 *   or a gateway that cannot be reached, leaves it where it was, to be tried next tick.
 * - **The start.** The first tick only marks where now is: what Infinitary's first mate did
 *   before the bridge was set up is not news.
 */

/** Rows read in one tick, at most. */
const ROWS = 500;
/** Events in one request: what Fleetyard takes. */
export const BATCH = 25;
/** Requests in one tick, at most, so a backlog never spends the ship's 120 requests in 10 minutes. */
const BATCHES = 4;

const KINDS = ['dispatched', 'pr_opened', 'ci', 'review', 'landed', 'merged', 'status'];

export interface SentOutcome {
	id: string;
	outcome: 'accepted' | 'replay' | 'refused' | 'limited' | string;
	error?: string;
	message?: string;
}

/** One `POST …/comms/ships`: each event's outcome, or why the request itself failed. */
export type Send = (
	events: BridgeShipEvent[]
) => Promise<{ ok: true; events: SentOutcome[] } | { ok: false; message: string }>;

export interface OutboundResult {
	read: number;
	sent: number;
	refused: string[];
	error: string | null;
	views: { major: number; minor: number } | null;
}

const str = (v: unknown) => (typeof v === 'string' ? v : null);

function rowOf(o: Record<string, unknown>): TaskEventRow | null {
	const at = Number(o.at);
	if (typeof o.task_id !== 'string' || !Number.isFinite(at) || typeof o.kind !== 'string')
		return null;
	return {
		task_id: o.task_id,
		key: str(o.key),
		at,
		kind: o.kind,
		text: str(o.text),
		title: str(o.title),
		task_kind: str(o.task_kind),
		project_key: str(o.project_key)
	};
}

/** One tick of Infinitary → the fleet. Changes `state` in place; the caller saves it. */
export async function sendTaskEvents(
	axi: Axi,
	state: State,
	send: Send,
	now: number
): Promise<OutboundResult> {
	const result: OutboundResult = { read: 0, sent: 0, refused: [], error: null, views: null };
	const version = await axi.viewsVersion();
	if (!version.ok) return { ...result, error: version.message };
	result.views = version.value;
	if (version.value.major !== 1)
		return {
			...result,
			error: `Infinitary publishes its views as version ${version.value.major}; this bridge reads version 1 only, so it sends nothing. Update Wheelhouse.`
		};
	if (state.eventsAt === null) {
		state.eventsAt = now;
		state.sentAtCursor = [];
		return result;
	}
	const marks = KINDS.map(() => '?').join(', ');
	const got = await axi.sql(
		`SELECT e.task_id, e.key, e.at, e.kind, e.text, t.title, t.kind AS task_kind, t.project_key
		   FROM v_task_events_v1 e JOIN v_tasks_v1 t ON t.task_id = e.task_id
		  WHERE e.at >= ? AND e.kind IN (${marks})
		  ORDER BY e.at, e.task_id, e.kind, e.text LIMIT ${ROWS}`,
		[state.eventsAt, ...KINDS],
		['v_task_events_v1', 'v_tasks_v1']
	);
	if (!got.ok) return { ...result, error: got.message };
	const rows = got.value.map(rowOf).filter((r): r is TaskEventRow => r !== null);
	result.read = rows.length;
	if (!rows.length) return result;

	// A merge or close names the PR its task's `pr_opened` named, perhaps before the bridge started.
	for (const r of rows) if (r.kind === 'pr_opened') remember(state, r.task_id, prIn(r.text));
	const unknown = [
		...new Set(
			rows
				.filter((r) => (r.kind === 'merged' || r.kind === 'status') && !state.prs[r.task_id])
				.map((r) => r.task_id)
		)
	].slice(0, 32);
	if (unknown.length) {
		const opened = await axi.sql(
			`SELECT task_id, text FROM v_task_events_v1
			  WHERE kind = 'pr_opened' AND task_id IN (${unknown.map(() => '?').join(', ')}) ORDER BY at`,
			unknown,
			['v_task_events_v1']
		);
		if (opened.ok)
			for (const o of opened.value)
				if (typeof o.task_id === 'string') remember(state, o.task_id, prIn(str(o.text)));
	}

	const sentHere = new Set(state.sentAtCursor);
	const plan = rows.map((r) => {
		const event = shipEventOf(r, (id) => state.prs[id] ?? null);
		return {
			row: r,
			event: event && !(r.at === state.eventsAt && sentHere.has(event.id)) ? event : null
		};
	});
	const events = plan.flatMap((p) => (p.event ? [p.event] : []));
	const done = new Set<string>();
	let stopped = false;
	for (let i = 0; i < events.length && i < BATCH * BATCHES; i += BATCH) {
		const batch = events.slice(i, i + BATCH);
		const answer = await send(batch);
		if (!answer.ok) {
			result.error = answer.message;
			stopped = true;
			break;
		}
		const outcomes = new Map(answer.events.map((e) => [e.id, e]));
		for (const e of batch) {
			const o = outcomes.get(e.id);
			if (!o || o.outcome === 'limited') {
				stopped = true;
				break;
			}
			done.add(e.id);
			if (o.outcome === 'accepted') result.sent++;
			if (o.outcome === 'refused')
				result.refused.push(`${e.kind}: ${o.message ?? o.error ?? 'refused'}`);
		}
		if (stopped) break;
	}

	// The cursor moves to the last row with nothing before it left to send. A row that makes no
	// event, or one already sent at the cursor, holds nothing back.
	let cursor = state.eventsAt;
	let atCursor = new Set(state.sentAtCursor);
	for (const p of plan) {
		if (p.event && !done.has(p.event.id)) break;
		if (p.row.at !== cursor) {
			cursor = p.row.at;
			atCursor = new Set();
		}
		if (p.event) atCursor.add(p.event.id);
	}
	state.eventsAt = cursor;
	state.sentAtCursor = [...atCursor].slice(-200);
	return result;
}

function remember(state: State, taskId: string, pr: TaskPr | null) {
	if (!pr) return;
	delete state.prs[taskId];
	state.prs[taskId] = pr;
	const ids = Object.keys(state.prs);
	for (const id of ids.slice(0, Math.max(0, ids.length - 500))) delete state.prs[id];
}
