import {
	isSafeCwd,
	isSafeSessionId,
	isSafeTarget,
	type Join,
	type MonitorAgent,
	type MonitorNote,
	type MonitorProcess,
	type MonitorProgram,
	type MonitorSession,
	type MonitorSnapshot,
	type SessionTmux
} from '../../monitor';
import type { MonitorProc, SessionFile, TmuxPane, TmuxWindow } from './parse';
import { cleanText, executableName, shortCommand, truncate } from './redact';

/**
 * Build the Monitor's data from what was read: processes, session files and
 * tmux windows and panes. Pure: it takes plain data and `now`, and returns
 * plain JSON, so it is tested against saved output with no real processes.
 */

/** At most this many sessions, agents and programs in one snapshot. */
export const MAX_ROWS = 200;
/** At most this many programs under one session. */
export const MAX_PROGRAMS_PER_SESSION = 60;
/** The busiest processes kept for Top processes: this many by CPU, and this many by memory. */
export const TOP_PROCESSES = 25;
const MAX_DEPTH = 12;
/** Firstmate names a worker's tmux window `fm-<task id>`. */
const AGENT_PREFIX = 'fm-';

const basename = (p: string) => p.split('/').filter(Boolean).pop() ?? '';

/**
 * Whether a command line is Claude Code: the executable is `claude`, it is the
 * native installer's versioned binary (`.../claude/versions/<version>`), or it
 * is `node`/`bun` running a script named claude or Claude Code's own package.
 * That list is project judgment: extend it here, with a test, if a launcher is
 * missed.
 */
export function isClaudeCommand(command: string): boolean {
	const words = String(command).trim().split(/\s+/);
	const first = words[0] ?? '';
	if (!first) return false;
	if (basename(first) === 'claude') return true;
	if (/\/claude\/versions\/[^/\s]+$/.test(first)) return true;
	if (['node', 'nodejs', 'bun'].includes(basename(first))) {
		const script = words.slice(1).find((w) => !w.startsWith('-'));
		return (
			Boolean(script) &&
			(basename(script!) === 'claude' || /@anthropic-ai\/claude-code\//.test(script!))
		);
	}
	return false;
}

/** The process state, from the first letter of `ps` stat. */
const STATES: Record<string, string> = {
	R: 'running',
	S: 'sleeping',
	I: 'idle',
	U: 'waiting',
	D: 'waiting',
	T: 'stopped',
	Z: 'zombie'
};
export const stateLabel = (stat: string): string => STATES[String(stat)[0]] ?? 'unknown';

/** `~` for the home folder, for display only. */
function tildify(cwd: string, home: string): string {
	if (home && (cwd === home || cwd.startsWith(`${home}/`))) return `~${cwd.slice(home.length)}`;
	return cwd;
}

/** Processes by pid, and each process's children by pid (sorted). */
function processIndex(procs: MonitorProc[]) {
	const byPid = new Map<number, MonitorProc>();
	const children = new Map<number, number[]>();
	for (const p of procs) {
		byPid.set(p.pid, p);
		if (!children.has(p.ppid)) children.set(p.ppid, []);
		children.get(p.ppid)!.push(p.pid);
	}
	for (const list of children.values()) list.sort((a, b) => a - b);
	return { byPid, children };
}

/** The pids below `root` (not `root` itself), depth first, each with its depth; bounded and cycle-safe. */
export function descendants(
	children: Map<number, number[]>,
	root: number,
	{ stopAt = new Set<number>(), maxDepth = MAX_DEPTH } = {}
): { pid: number; depth: number }[] {
	const out: { pid: number; depth: number }[] = [];
	const seen = new Set([root]);
	const walk = (pid: number, depth: number) => {
		for (const child of children.get(pid) ?? []) {
			if (seen.has(child)) continue;
			seen.add(child);
			if (stopAt.has(child)) continue;
			out.push({ pid: child, depth });
			if (depth < maxDepth) walk(child, depth + 1);
		}
	};
	walk(root, 1);
	return out;
}

/** The pane that holds `pid`: the pane's own process or one of its ancestors. Null when none. */
function paneOf(
	pid: number,
	byPid: Map<number, MonitorProc>,
	paneByPid: Map<number, TmuxPane>
): TmuxPane | null {
	const seen = new Set<number>();
	for (let cur = pid, i = 0; cur > 1 && !seen.has(cur) && i < 64; i++) {
		seen.add(cur);
		const pane = paneByPid.get(cur);
		if (pane) return pane;
		cur = byPid.get(cur)?.ppid ?? 0;
	}
	return null;
}

/** `<session>:<window index>`, the target offered to `tmux attach -t`. */
const targetOf = (session: string, windowIndex: number) => `${session}:${windowIndex}`;

function tmuxJoin(session: string, windowIndex: number): Join {
	const target = targetOf(session, windowIndex);
	if (isSafeTarget(target)) return { kind: 'tmux', target };
	return {
		kind: 'none',
		reason:
			'The tmux session name has characters a safe command cannot carry (allowed: A-Z a-z 0-9 _ . : @ % + -).'
	};
}

export interface SnapshotInput {
	/** Epoch milliseconds. */
	now: number;
	procs: MonitorProc[];
	/** Parsed session files. */
	sessions: SessionFile[];
	/** Parsed tmux windows; null when tmux was not read. */
	windows?: TmuxWindow[] | null;
	/** Parsed tmux panes; null when they were not read. */
	panes?: TmuxPane[] | null;
	/** The home folder, shown as ~. */
	home?: string;
	/** Task ids Firstmate records as second mates (collect.ts reads them); a window `fm-<id>` of one is a second mate's. */
	secondMates?: ReadonlySet<string>;
}

export function buildSnapshot({
	now,
	procs,
	sessions,
	windows = null,
	panes = null,
	home = '',
	secondMates = new Set<string>()
}: SnapshotInput): MonitorSnapshot {
	const notes: MonitorNote[] = [];
	const { byPid, children } = processIndex(procs);

	// Panes: the panes call when it worked, else each window's active pane.
	const paneList: TmuxPane[] =
		panes ??
		(windows ?? [])
			.filter((w) => w.activePanePid)
			.map((w) => ({
				session: w.session,
				windowIndex: w.index,
				windowId: w.id,
				paneId: null,
				pid: w.activePanePid,
				dead: w.activePaneDead,
				windowName: w.name
			}));
	const paneByPid = new Map(paneList.filter((p) => p.pid).map((p) => [p.pid!, p]));
	const windowOf = new Map((windows ?? []).map((w) => [`${w.session}\u0000${w.id}`, w]));

	// Live Claude sessions: the pid is alive and its command is claude.
	const live: { s: SessionFile; proc: MonitorProc }[] = [];
	let stale = 0;
	for (const s of sessions) {
		const proc = byPid.get(s.pid);
		if (!proc || stateLabel(proc.stat) === 'zombie' || !isClaudeCommand(proc.command)) {
			stale++;
			continue;
		}
		live.push({ s, proc });
	}
	if (stale) {
		notes.push({
			level: 'info',
			text: `${stale} session ${stale === 1 ? 'file is' : 'files are'} left over from a process that is gone or is no longer claude, and ${stale === 1 ? 'is' : 'are'} not shown.`
		});
	}
	const liveIds = new Set(live.map((l) => l.s.pid));

	// Sessions, with the tmux window each runs in.
	const sessionRows: MonitorSession[] = live.map(({ s, proc }) => {
		const pane = paneOf(s.pid, byPid, paneByPid);
		const window = pane ? windowOf.get(`${pane.session}\u0000${pane.windowId}`) : null;
		const windowName = pane?.windowName ?? window?.name ?? '';
		const agentTask =
			pane && windowName.startsWith(AGENT_PREFIX) ? windowName.slice(AGENT_PREFIX.length) : null;
		let tmux: SessionTmux | null = null;
		let join: Join;
		if (pane) {
			tmux = {
				target: targetOf(pane.session, pane.windowIndex),
				session: pane.session,
				windowIndex: pane.windowIndex,
				windowName
			};
			join = tmuxJoin(pane.session, pane.windowIndex);
		} else if (s.tmuxReported && isSafeTarget(s.tmuxReported)) {
			tmux = {
				target: s.tmuxReported,
				session: '',
				windowIndex: null,
				windowName: '',
				reported: true
			};
			join = { kind: 'tmux', target: s.tmuxReported };
		} else if (isSafeSessionId(s.sessionId)) {
			join = { kind: 'resume', sessionId: s.sessionId, cwd: isSafeCwd(s.cwd) ? s.cwd : '' };
		} else {
			join = { kind: 'none', reason: 'This session has no session id to resume.' };
		}
		return {
			pid: s.pid,
			sessionId: s.sessionId,
			kind: s.kind,
			entrypoint: s.entrypoint,
			cwd: s.cwd,
			cwdShort: truncate(tildify(s.cwd, home), 120),
			version: s.version,
			startedAtMs: s.startedAtMs ?? now - proc.ageSec * 1000,
			ageSec: proc.ageSec,
			cpu: proc.cpu,
			rssKb: proc.rssKb,
			tmux,
			agentTask: agentTask || null,
			secondMate: Boolean(agentTask) && secondMates.has(agentTask!),
			join,
			programs: [],
			programCount: 0,
			programsHidden: 0
		};
	});

	// Programs: everything below each session, except another live session (it has its own).
	let programBudget = MAX_ROWS;
	/** Which live session each process runs under (the session's own pid for itself). */
	const sessionOf = new Map<number, number>();
	for (const row of sessionRows) {
		const below = descendants(children, row.pid, { stopAt: liveIds });
		sessionOf.set(row.pid, row.pid);
		for (const { pid } of below) sessionOf.set(pid, row.pid);
		row.programCount = below.length;
		const shown = below.slice(0, Math.min(MAX_PROGRAMS_PER_SESSION, programBudget));
		programBudget -= shown.length;
		row.programsHidden = below.length - shown.length;
		row.programs = shown.map(({ pid, depth }): MonitorProgram => {
			const p = byPid.get(pid)!;
			return {
				pid,
				ppid: p.ppid,
				depth,
				name: executableName(p.command),
				command: shortCommand(p.command),
				ageSec: p.ageSec,
				cpu: p.cpu,
				rssKb: p.rssKb,
				state: stateLabel(p.stat)
			};
		});
	}
	const programsHidden = sessionRows.reduce((n, r) => n + r.programsHidden, 0);
	if (programsHidden) {
		notes.push({
			level: 'info',
			text: `${programsHidden} more programs are running and are not shown (the page lists at most ${MAX_PROGRAMS_PER_SESSION} per session and ${MAX_ROWS} in all).`
		});
	}

	// Agents: Firstmate windows, workers and second mates alike (names starting fm-).
	const claudeByPid = new Map(sessionRows.map((r) => [r.pid, r]));
	const agentRows: MonitorAgent[] = [];
	for (const w of windows ?? []) {
		if (!w.name.startsWith(AGENT_PREFIX) || w.name.length === AGENT_PREFIX.length) continue;
		const windowPanes = paneList.filter((p) => p.session === w.session && p.windowId === w.id);
		const claude: MonitorAgent['claude'] = [];
		let alive = false;
		let oldest: number | null = null;
		for (const pane of windowPanes) {
			const proc = pane.pid ? byPid.get(pane.pid) : null;
			if (!pane.dead && proc && stateLabel(proc.stat) !== 'zombie') {
				alive = true;
				oldest = Math.max(oldest ?? 0, proc.ageSec);
			}
			if (!proc || !pane.pid) continue;
			const pids = [pane.pid, ...descendants(children, pane.pid).map((d) => d.pid)];
			for (const pid of pids) {
				const p = byPid.get(pid);
				if (!p || !isClaudeCommand(p.command) || claude.some((c) => c.pid === pid)) continue;
				const session = claudeByPid.get(pid);
				claude.push({
					pid,
					sessionId: session?.sessionId ?? '',
					ageSec: p.ageSec,
					cpu: p.cpu,
					rssKb: p.rssKb,
					hasSession: Boolean(session)
				});
			}
		}
		const state = !alive ? 'dead' : claude.length ? 'running' : 'no-claude';
		agentRows.push({
			taskId: truncate(cleanText(w.name.slice(AGENT_PREFIX.length), 100), 80),
			secondMate: secondMates.has(w.name.slice(AGENT_PREFIX.length)),
			windowName: w.name,
			session: w.session,
			windowIndex: w.index,
			target: targetOf(w.session, w.index),
			state,
			alive,
			ageSec: oldest,
			idleSec: w.activityMs ? Math.max(0, Math.round((now - w.activityMs) / 1000)) : null,
			claude,
			cpu: claude.reduce((n, c) => n + c.cpu, 0),
			rssKb: claude.reduce((n, c) => n + c.rssKb, 0),
			join: tmuxJoin(w.session, w.index)
		});
	}

	// Top processes: the busiest by CPU and by memory, from every process ps listed.
	const alive = procs.filter((p) => stateLabel(p.stat) !== 'zombie');
	const byCpu = [...alive]
		.sort((a, b) => b.cpu - a.cpu || b.rssKb - a.rssKb)
		.slice(0, TOP_PROCESSES);
	const byRss = [...alive]
		.sort((a, b) => b.rssKb - a.rssKb || b.cpu - a.cpu)
		.slice(0, TOP_PROCESSES);
	const top: MonitorProcess[] = [
		...new Map([...byCpu, ...byRss].map((p) => [p.pid, p])).values()
	].map((p) => ({
		pid: p.pid,
		ppid: p.ppid,
		name: executableName(p.command),
		command: shortCommand(p.command),
		ageSec: p.ageSec,
		cpu: p.cpu,
		rssKb: p.rssKb,
		state: stateLabel(p.stat),
		sessionPid: sessionOf.get(p.pid) ?? null
	}));

	sessionRows.sort((a, b) => b.ageSec - a.ageSec || a.pid - b.pid);
	agentRows.sort((a, b) => a.taskId.localeCompare(b.taskId));

	const sessionsShown = sessionRows.slice(0, MAX_ROWS);
	const agentsShown = agentRows.slice(0, MAX_ROWS);
	if (sessionRows.length > sessionsShown.length) {
		notes.push({
			level: 'info',
			text: `${sessionRows.length - sessionsShown.length} more sessions are not shown (at most ${MAX_ROWS}).`
		});
	}
	if (agentRows.length > agentsShown.length) {
		notes.push({
			level: 'info',
			text: `${agentRows.length - agentsShown.length} more agent windows are not shown (at most ${MAX_ROWS}).`
		});
	}

	return {
		generatedAtMs: now,
		notes,
		sessions: sessionsShown,
		agents: agentsShown,
		top,
		totals: {
			sessions: sessionRows.length,
			agents: agentRows.length,
			programs: sessionRows.reduce((n, r) => n + r.programCount, 0),
			processes: alive.length
		}
	};
}
