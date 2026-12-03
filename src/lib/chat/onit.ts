/**
 * What Firstmate is on, for one light line in the chat: the work under way
 * now (a worker on it, or Firstmate handling a worker's question), what
 * waits on the captain, what is stuck and what is queued, sorted the way the
 * Harbour sorts the fleet (lib/harbour.ts). Pure, so it is unit-tested.
 */
import { harbour } from '../harbour';
import type { TaskSummary } from '../types';

export interface OnIt {
	/** Under way now, the stuck first. */
	tasks: TaskSummary[];
	working: number;
	stuck: number;
	waiting: number;
	queued: number;
	/** The line, in plain words. */
	line: string;
}

export function onIt(tasks: TaskSummary[], now: number): OnIt {
	const h = harbour(tasks, now);
	const trouble = new Set(h.trouble.map((t) => t.id));
	const working = [
		...h.waitingOnFirstmate,
		...h.underWay.filter((t) => !trouble.has(t.id) && t.status !== 'done')
	];
	const parts: string[] = [];
	if (working.length) parts.push(`${working.length} under way`);
	if (h.needsYou.length) parts.push(`${h.needsYou.length} waiting on you`);
	if (h.trouble.length) parts.push(`${h.trouble.length} stuck`);
	if (h.queued.length) parts.push(`${h.queued.length} queued`);
	return {
		tasks: [...h.trouble, ...working],
		working: working.length,
		stuck: h.trouble.length,
		waiting: h.needsYou.length,
		queued: h.queued.length,
		line: parts.length ? `Firstmate is on: ${parts.join(' · ')}` : 'Firstmate has nothing under way'
	};
}
