import type { CrewReport } from '../../crewstructure';
import type { Available } from '../../types';
import type { Collector } from '../collector/collector';
import { TASK_ID } from '../firstmate/adapter';
import type { CrewStructureReader } from './reader';

/**
 * One task's crew structure, as the task page and plugins read it: the
 * reader (reader.ts) given the task's worktree, branch and window from the
 * fleet and its ledger. Null when the fleet has no such task. A second mate's
 * task is not read yet.
 */
export async function taskCrew(
	collector: Pick<Collector, 'getFleet' | 'row' | 'ledgerTask'>,
	reader: Pick<CrewStructureReader, 'read'>,
	taskId: string
): Promise<Available<CrewReport> | null> {
	const task = collector.getFleet().tasks.find((t) => t.id === taskId);
	if (!task) return null;
	if (task.secondMate || !TASK_ID.test(task.id))
		return {
			available: false,
			reason: 'Wheelhouse cannot read a second mate’s worker’s helpers yet.'
		};
	const row = collector.row(task.id);
	const ledger = collector.ledgerTask(task.id);
	const ms = (ts: number | null | undefined) => (ts ? ts * 1000 : null);
	const until = ms(ledger?.cleanedUpAt) ?? ms(ledger?.merged?.ts);
	return reader.read({
		taskId: task.id,
		worktree: row?.worktree.path ?? null,
		branch: task.branch ?? `fm/${task.id}`,
		since: ms(ledger?.dispatched?.ts),
		until,
		live: until === null && task.status !== 'landed' && task.status !== 'lost'
	});
}
