// What a hosted machine's connector reports about it (protocol.md §4.3), so the gateway leaves a
// machine running while it works with no one watching: CPU use and counts of Firstmate tasks.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HOME_NAME, type Activity, type HomeActivity } from '../protocol.js';

/** States in a Firstmate task's status file that mean its crewmate is still at it. */
const IN_FLIGHT = new Set(['working', 'paused']);

/** CPU busy (0–1) across all cores since the last call; the first call measures since boot. */
export function cpuMeter(cpus: () => os.CpuInfo[] = os.cpus): () => number {
	let last = { busy: 0, total: 0 };
	return () => {
		let busy = 0;
		let total = 0;
		for (const c of cpus()) {
			const t = c.times.user + c.times.nice + c.times.sys + c.times.irq + c.times.idle;
			total += t;
			busy += t - c.times.idle;
		}
		const d = total - last.total;
		const f = d > 0 ? (busy - last.busy) / d : 0;
		last = { busy, total };
		return Math.min(1, Math.max(0, f));
	};
}

/** Firstmate tasks in flight: status files in `<home>/state` whose last line is `working` or `paused`. */
export function tasksInFlight(firstmateHome: string): number {
	const dir = path.join(firstmateHome, 'state');
	let names: string[];
	try {
		names = fs.readdirSync(dir).filter((n) => n.endsWith('.status'));
	} catch {
		return 0;
	}
	let n = 0;
	for (const name of names) {
		try {
			const last = fs.readFileSync(path.join(dir, name), 'utf8').trimEnd().split('\n').pop() ?? '';
			if (IN_FLIGHT.has(last.split(/[\s:]/, 1)[0]!)) n++;
		} catch {
			// gone since it was listed
		}
	}
	return n;
}

/** Homes under the hosted `captain` account: the configured home and visible sibling directories with a `state` directory. */
function firstmateHomes(firstmateHome: string): { name: string; path: string }[] {
	const configured = path.resolve(firstmateHome);
	const byPath = new Map<string, string>([[configured, path.basename(configured)]]);
	const captain = path.dirname(configured);
	if (path.basename(captain) === 'captain') {
		try {
			for (const entry of fs.readdirSync(captain, { withFileTypes: true })) {
				if (!entry.isDirectory() || !HOME_NAME.test(entry.name)) continue;
				const candidate = path.join(captain, entry.name);
				try {
					if (fs.statSync(path.join(candidate, 'state')).isDirectory()) byPath.set(candidate, entry.name);
				} catch {
					// Not a Firstmate home.
				}
			}
		} catch {
			// The configured home is still reported if its parent is unavailable.
		}
	}
	return [...byPath].map(([home, name]) => ({ name, path: home })).sort((a, b) => a.name.localeCompare(b.name));
}

/** The report for this machine: CPU and counts for each Firstmate home beneath `captain`. */
export function activityProbe(firstmateHome?: string): () => Activity {
	const cpu = cpuMeter();
	return () => {
		const homes: HomeActivity[] = firstmateHome
			? firstmateHomes(firstmateHome).map(({ name, path: home }) => ({ name, tasks: tasksInFlight(home) }))
			: [];
		return { cpu: cpu(), tasks: homes.reduce((sum, home) => sum + home.tasks, 0), ...(firstmateHome ? { homes } : {}) };
	};
}
