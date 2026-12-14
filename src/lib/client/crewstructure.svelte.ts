import type { CrewReport } from '$lib/crewstructure';

/** How often a task's crew is read again while its worker is at it. */
const POLL_MS = 6_000;

/**
 * Each open task's crew structure (GET /api/tasks/:id/crew-structure), shared
 * by what shows it (the Timeline's lanes, the overview's line): read when a
 * view first watches the task, and again every few seconds while the worker
 * is at it, once however many views watch it. Null when the task has none to
 * show, or it could not be read (and then `reasons` says why, when it can).
 */
class CrewReads {
	reports = $state<Record<string, CrewReport | null>>({});
	/** Why a task's crew cannot be read, when it cannot. */
	reasons = $state<Record<string, string | null>>({});
	private watchers = new Map<string, { n: number; timer: ReturnType<typeof setInterval> }>();

	private read(id: string): void {
		fetch(`/api/tasks/${encodeURIComponent(id)}/crew-structure`)
			.then((r) => (r.ok ? r.json() : null))
			.then((v: { available: boolean; value?: CrewReport; reason?: string } | null) => {
				if (!v) return;
				this.reports[id] = v.available ? (v.value ?? null) : null;
				this.reasons[id] = v.available ? null : (v.reason ?? null);
			})
			.catch(() => {});
	}

	/** Watch a task's crew; the returned function stops watching. */
	watch(id: string): () => void {
		let w = this.watchers.get(id);
		if (!w) {
			const timer = setInterval(() => {
				// A crew that is over does not change.
				const r = this.reports[id];
				if (r === undefined || r?.live !== false) this.read(id);
			}, POLL_MS);
			w = { n: 0, timer };
			this.watchers.set(id, w);
			this.read(id);
		}
		w.n++;
		const watcher = w;
		return () => {
			if (--watcher.n > 0) return;
			clearInterval(watcher.timer);
			this.watchers.delete(id);
		};
	}
}

export const crewReads = new CrewReads();
