import { taskDetail } from '$lib/server/detail';
import { loadSlots } from '$lib/server/runtime';
import { slotKey } from '$lib/plugins/keys';
import type { TaskDetail } from '$lib/types';
import type { PageServerLoad } from './$types';

/** How long the page waits for a focused task's evidence before it shows without it. */
const INLINE_MS = 300;

type Read = { detail: TaskDetail | null; problem: string | null };

// Plugin entries for the fleet: bridge.card cards follow Firstmate's replies that link them.
// Focused on a task (`?task=`), its evidence and plugin slots too, for its switches: evidence
// read in time comes with the page, slower streams in after it (a remote second mate's reads
// go over SSH), and the switches show the task from the fleet meanwhile.
export const load: PageServerLoad = async ({ url }) => {
	const id = url.searchParams.get('task');
	if (!id) return { slots: await loadSlots([slotKey.fleet]), slotsAt: Date.now(), focus: null };
	const read: Promise<Read> = taskDetail(id).then(
		(r) => (r.ok ? { detail: r.detail, problem: null } : { detail: null, problem: r.message }),
		(e: unknown) => ({
			detail: null,
			problem: `The task’s details cannot be read: ${(e as Error)?.message ?? e}`
		})
	);
	let timer: ReturnType<typeof setTimeout> | undefined;
	const [quick, slots] = await Promise.all([
		Promise.race([
			read,
			new Promise<null>((done) => (timer = setTimeout(() => done(null), INLINE_MS)))
		]).finally(() => clearTimeout(timer)),
		loadSlots([slotKey.fleet, slotKey.task(id)])
	]);
	const slotsAt = Date.now();
	return { slots, slotsAt, focus: { id, detail: quick ?? read, slots, slotsAt } };
};
