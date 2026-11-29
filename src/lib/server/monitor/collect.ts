import { open, readdir } from 'node:fs/promises';
import path from 'node:path';
import type { MonitorNote, MonitorSnapshot } from '../../monitor';
import type { RunResult } from '../firstmate/exec';
import {
	PS_FORMAT,
	TMUX_PANE_FORMAT,
	TMUX_WINDOW_FORMAT,
	parsePs,
	parseSessionFile,
	parseTmuxPanes,
	parseTmuxWindows,
	type MonitorProc,
	type SessionFile,
	type TmuxPane,
	type TmuxWindow
} from './parse';
import { cleanText } from './redact';
import { buildSnapshot } from './snapshot';

/**
 * Everything the Monitor reads from this computer, and nothing it writes:
 * `ps` and `tmux list-*` through a bounded runner (an argument array, never a
 * shell), and Claude's session files with read-only file calls. A missing
 * folder, a missing program or an unreadable file leaves a note and a partial
 * page; nothing here throws to the caller.
 */

/** At most this many session files are looked at, each at most this many bytes. */
const MAX_SESSION_FILES = 500;
const MAX_SESSION_BYTES = 64 * 1024;
const PS_TIMEOUT_MS = 2000;
const TMUX_TIMEOUT_MS = 1500;
/** Where tmux usually is when the server's PATH does not have it. */
const TMUX_FALLBACKS = ['/opt/homebrew/bin/tmux', '/usr/local/bin/tmux', '/usr/bin/tmux'];

export interface CollectDeps {
	/** Run a program with a hard timeout and capped output (runBounded, with the Monitor's environment). */
	run: (
		file: string,
		args: string[],
		opts: { timeoutMs: number; maxOutputBytes: number }
	) => Promise<RunResult>;
	/** Claude's folder, which holds `sessions/`. */
	claudeDir: string;
	/** The home folder, shown as ~. */
	home: string;
	now?: () => number;
}

/** Read every `<pid>.json` in `dir`. Returns the sessions, how many files were unreadable, and why the folder was not read. */
export async function readSessions(dir: string): Promise<{
	sessions: SessionFile[];
	unreadable: number;
	problem: 'missing' | 'unreadable' | null;
}> {
	let names: string[];
	try {
		names = await readdir(dir);
	} catch (e) {
		return {
			sessions: [],
			unreadable: 0,
			problem: (e as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'missing' : 'unreadable'
		};
	}
	const files = names
		.filter((n) => /^\d+\.json$/.test(n))
		.sort()
		.slice(0, MAX_SESSION_FILES);
	const sessions: SessionFile[] = [];
	let unreadable = 0;
	await Promise.all(
		files.map(async (name) => {
			let handle;
			try {
				handle = await open(path.join(dir, name), 'r');
				const buf = Buffer.alloc(MAX_SESSION_BYTES + 1);
				const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
				if (bytesRead > MAX_SESSION_BYTES) throw new Error('too large');
				const parsed = parseSessionFile(buf.toString('utf8', 0, bytesRead), name);
				if ('session' in parsed) sessions.push(parsed.session);
				else unreadable++;
			} catch {
				unreadable++;
			} finally {
				await handle?.close().catch(() => {});
			}
		})
	);
	sessions.sort((a, b) => a.pid - b.pid);
	return { sessions, unreadable, problem: null };
}

/** tmux's own "there is nothing to list" answers. */
const noServer = (r: RunResult) =>
	/no server running|no sessions|error connecting|can't find|failed to connect/i.test(
		`${r.ok ? '' : r.stderr} ${r.ok ? '' : r.message}`
	);
/** tmux could not even be started: the program is not there (as opposed to it running and failing). */
const noProgram = (r: RunResult) => !r.ok && r.kind === 'spawn-error';

/** Run tmux, trying the usual install paths only when the program itself was not found. */
async function runTmux(deps: CollectDeps, args: string[]): Promise<RunResult> {
	let last: RunResult = {
		ok: false,
		kind: 'spawn-error',
		code: null,
		signal: null,
		stdout: '',
		stderr: '',
		message: 'tmux was not found',
		durationMs: 0
	};
	for (const bin of ['tmux', ...TMUX_FALLBACKS]) {
		const r = await deps.run(bin, args, {
			timeoutMs: TMUX_TIMEOUT_MS,
			maxOutputBytes: 1024 * 1024
		});
		if (r.ok || !noProgram(r)) return r;
		last = r;
	}
	return last;
}

const reason = (r: RunResult, fallback: string) =>
	cleanText(r.ok ? '' : r.message || r.stderr, 160) || fallback;

/** Read ps, tmux and the session files and build what the page shows. */
export async function collect(deps: CollectDeps): Promise<MonitorSnapshot> {
	const now = (deps.now ?? Date.now)();
	const home = deps.home;
	const notes: MonitorNote[] = [];
	const sessionsDir = path.join(deps.claudeDir, 'sessions');
	const [ps, tmuxWindows, tmuxPanes, files] = await Promise.all([
		deps.run('ps', ['-axww', '-o', PS_FORMAT], {
			timeoutMs: PS_TIMEOUT_MS,
			maxOutputBytes: 4 * 1024 * 1024
		}),
		runTmux(deps, ['list-windows', '-a', '-F', TMUX_WINDOW_FORMAT]),
		runTmux(deps, ['list-panes', '-a', '-F', TMUX_PANE_FORMAT]),
		readSessions(sessionsDir)
	]);

	let procs: MonitorProc[] = [];
	if (ps.ok) {
		const parsed = parsePs(ps.stdout);
		procs = parsed.procs;
		if (parsed.skipped)
			notes.push({
				level: 'info',
				text: `${parsed.skipped} lines of the process list could not be read and were skipped.`
			});
		if (!procs.length)
			notes.push({
				level: 'warn',
				text: 'The process list was empty, so no session can be checked as running.'
			});
	} else {
		notes.push({
			level: 'warn',
			text: `Could not read the process list (${reason(ps, 'ps failed')}). Sessions cannot be checked as running, so none are shown.`
		});
	}

	if (files.problem === 'missing') {
		const shown = sessionsDir.startsWith(home) ? `~${sessionsDir.slice(home.length)}` : sessionsDir;
		notes.push({
			level: 'warn',
			text: `No Claude sessions folder at ${cleanText(shown, 200)}. Start Claude Code once and it appears.`
		});
	} else if (files.problem) {
		notes.push({
			level: 'warn',
			text: 'The Claude sessions folder could not be read, so no sessions are shown.'
		});
	}
	if (files.unreadable) {
		const n = files.unreadable;
		notes.push({
			level: 'info',
			text: `${n} session ${n === 1 ? 'file' : 'files'} could not be read and ${n === 1 ? 'was' : 'were'} skipped.`
		});
	}

	let windows: TmuxWindow[] | null = null;
	let panes: TmuxPane[] | null = null;
	if (tmuxWindows.ok) {
		const parsed = parseTmuxWindows(tmuxWindows.stdout);
		windows = parsed.windows;
		if (parsed.skipped)
			notes.push({
				level: 'info',
				text: `${parsed.skipped} tmux windows could not be read and were skipped.`
			});
		if (tmuxPanes.ok) panes = parseTmuxPanes(tmuxPanes.stdout).panes;
	} else if (noProgram(tmuxWindows)) {
		notes.push({
			level: 'warn',
			text: 'tmux is not installed or not on the PATH Wheelhouse runs with, so agent windows and tmux join commands are not shown.'
		});
	} else if (noServer(tmuxWindows)) {
		windows = [];
		notes.push({ level: 'info', text: 'tmux is not running, so there are no agent windows.' });
	} else {
		notes.push({
			level: 'warn',
			text: `Could not read tmux (${reason(tmuxWindows, 'tmux failed')}), so agent windows and tmux join commands are not shown.`
		});
	}

	const snapshot = buildSnapshot({ now, procs, sessions: files.sessions, windows, panes, home });
	snapshot.notes = [...notes, ...snapshot.notes];
	return snapshot;
}
