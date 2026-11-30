import { homedir } from 'node:os';
import type { MonitorSnapshot } from '../../monitor';
import { runBounded, type RunOptions, type RunResult } from '../firstmate/exec';
import { claudeConfigDir } from '../sessions/commands';
import { collect, type CollectDeps } from './collect';
import { cleanText } from './redact';

/**
 * The Monitor, running (see lib/monitor.ts for what it is). The Health page
 * asks for a snapshot about every 3 seconds while it is open and visible; a
 * snapshot is kept for 2 seconds, and a read already under way is shared, so
 * two open pages (or a page and a slow `ps`) never multiply the work. Nothing
 * is read while no page asks.
 */

/** A snapshot is reused for this long. */
export const SNAPSHOT_TTL_MS = 2000;

export interface MonitorDeps {
	/** Run a command (runBounded). */
	run: (file: string, args: string[], opts: RunOptions) => Promise<RunResult>;
	env: NodeJS.ProcessEnv;
	/** Firstmate's operational home (its `state/` records say which agent windows are second mates). */
	firstmateHome?: string | null;
	now?: () => number;
}

/**
 * The environment `ps` and `tmux` run with: Wheelhouse's own, in the C locale
 * (so numbers read the same everywhere), without `TMUX` and `TMUX_PANE`. If
 * Wheelhouse was started from inside tmux those would point tmux at that one
 * server; the Monitor reads tmux's default server, where Firstmate's tmux
 * backend puts the crew it spawns (see sessions/tmux.ts).
 */
export function monitorEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const out: NodeJS.ProcessEnv = { ...env, LC_ALL: 'C' };
	delete out.TMUX;
	delete out.TMUX_PANE;
	return out;
}

export class MonitorService {
	private d: MonitorDeps;
	private now: () => number;
	private last: { at: number; value: MonitorSnapshot } | null = null;
	private reading: Promise<MonitorSnapshot> | null = null;

	constructor(deps: MonitorDeps) {
		this.d = deps;
		this.now = deps.now ?? Date.now;
	}

	/** The latest snapshot, never older than SNAPSHOT_TTL_MS. Never throws. */
	snapshot(): Promise<MonitorSnapshot> {
		if (this.last && this.now() - this.last.at < SNAPSHOT_TTL_MS)
			return Promise.resolve(this.last.value);
		this.reading ??= this.read().finally(() => {
			this.reading = null;
		});
		return this.reading;
	}

	private async read(): Promise<MonitorSnapshot> {
		const home = this.d.env.HOME || homedir();
		const env = monitorEnv(this.d.env);
		const deps: CollectDeps = {
			run: (file, args, o) =>
				this.d.run(file, args, {
					cwd: home,
					env,
					timeoutMs: o.timeoutMs,
					maxOutputBytes: o.maxOutputBytes
				}),
			claudeDir: claudeConfigDir(this.d.env),
			home,
			firstmateHome: this.d.firstmateHome,
			now: this.now
		};
		let value: MonitorSnapshot;
		try {
			value = await collect(deps);
		} catch (e) {
			value = {
				generatedAtMs: this.now(),
				notes: [
					{
						level: 'warn',
						text: `The Monitor could not read this computer: ${cleanText(e instanceof Error ? e.message : e, 200)}.`
					}
				],
				sessions: [],
				agents: [],
				top: [],
				totals: { sessions: 0, agents: 0, programs: 0, processes: 0 }
			};
		}
		this.last = { at: this.now(), value };
		return value;
	}
}

/** The Monitor as the server runs it. */
export const createMonitor = (env: NodeJS.ProcessEnv, firstmateHome: string): MonitorService =>
	new MonitorService({ run: runBounded, env, firstmateHome });
