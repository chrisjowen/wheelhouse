import { error, json } from '@sveltejs/kit';
import { TASK_ID } from '$lib/server/firstmate/adapter';
import { getRuntime } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

/**
 * How a task's crew worked inside it (`wheelhouse-crew-structure.v1`, folded):
 * the worker and the helpers it brought in, their steps, handoffs and results,
 * and each one's activity, from the worker's Claude Code transcripts
 * (lib/server/crewstructure). Read-only. The task page reads it again while
 * the worker is at it. A second mate's task is not read yet.
 */
export const GET: RequestHandler = async ({ params }) => {
	const runtime = await getRuntime();
	if (!runtime.configured) error(503, runtime.error);
	const task = runtime.collector.getFleet().tasks.find((t) => t.id === params.id);
	if (!task) error(404, `There is no task called ${params.id}.`);
	const headers = { 'cache-control': 'no-store' };
	if (task.secondMate || !TASK_ID.test(task.id))
		return json(
			{ available: false, reason: 'Wheelhouse cannot read a second mate’s worker’s helpers yet.' },
			{ headers }
		);
	const row = runtime.collector.row(task.id);
	const ledger = runtime.collector.ledgerTask(task.id);
	const ms = (ts: number | null | undefined) => (ts ? ts * 1000 : null);
	const until = ms(ledger?.cleanedUpAt) ?? ms(ledger?.merged?.ts);
	const view = await runtime.crewStructure.read({
		taskId: task.id,
		worktree: row?.worktree.path ?? null,
		branch: task.branch ?? `fm/${task.id}`,
		since: ms(ledger?.dispatched?.ts),
		until,
		live: until === null && task.status !== 'landed' && task.status !== 'lost'
	});
	return json(view, { headers });
};
