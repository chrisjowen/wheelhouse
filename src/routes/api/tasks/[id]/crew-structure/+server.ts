import { error, json } from '@sveltejs/kit';
import { taskCrew } from '$lib/server/crewstructure/task';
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
	const view = await taskCrew(runtime.collector, runtime.crewStructure, params.id);
	if (!view) error(404, `There is no task called ${params.id}.`);
	return json(view, { headers: { 'cache-control': 'no-store' } });
};
