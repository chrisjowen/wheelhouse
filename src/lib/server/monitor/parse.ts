import { parseDuration } from '../soundings/parse';
import { cleanText } from './redact';

/**
 * Parsers for the three things the Monitor reads: `ps` output, a Claude
 * session file and `tmux` output. Each takes text and returns plain data;
 * nothing here touches the computer, and a line or file it cannot read is
 * counted, never thrown.
 */

/** The `ps -o` columns, in the order parsePs expects them (`state` is not in Soundings' scan). */
export const PS_FORMAT = 'pid=,ppid=,stat=,etime=,%cpu=,rss=,command=';
const MAX_RAW_COMMAND = 8000;

/** One process, as the Monitor reads it (the command line is still raw: redact it before showing it). */
export interface MonitorProc {
	pid: number;
	ppid: number;
	stat: string;
	ageSec: number;
	cpu: number;
	rssKb: number;
	command: string;
}

const ETIME = /^(?:\d+-)?(?:\d+:)?\d+:\d{2}$/;

/** `ps` elapsed time (`[[dd-]hh:]mm:ss`) in seconds, or null when it is not one. */
export function parseEtime(text: unknown): number | null {
	const t = String(text).trim();
	return ETIME.test(t) ? parseDuration(t) : null;
}

const PS_LINE = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(\d+(?:[.,]\d+)?)\s+(\d+)\s+(.*)$/;

/**
 * Parse `ps -axww -o pid=,ppid=,stat=,etime=,%cpu=,rss=,command=`.
 * Returns the processes and how many lines could not be read.
 */
export function parsePs(text: string): { procs: MonitorProc[]; skipped: number } {
	const procs: MonitorProc[] = [];
	let skipped = 0;
	for (const line of String(text).split('\n')) {
		if (!line.trim()) continue;
		const m = PS_LINE.exec(line);
		const ageSec = m ? parseEtime(m[4]) : null;
		if (!m || ageSec === null) {
			skipped++;
			continue;
		}
		procs.push({
			pid: Number(m[1]),
			ppid: Number(m[2]),
			stat: m[3],
			ageSec,
			cpu: Number(m[5].replace(',', '.')),
			rssKb: Number(m[6]),
			command: m[7].slice(0, MAX_RAW_COMMAND)
		});
	}
	return { procs, skipped };
}

/** A Claude session file (`<claude dir>/sessions/<pid>.json`), every field cleaned and capped. */
export interface SessionFile {
	pid: number;
	sessionId: string;
	cwd: string;
	startedAtMs: number | null;
	version: string;
	kind: string;
	entrypoint: string;
	/** The tmux target the file reports, if any. Its format is not documented, so it is only a fallback. */
	tmuxReported: string | null;
}

/** A time as epoch milliseconds: a number (seconds or milliseconds) or a date string; null otherwise. */
function toMillis(value: unknown): number | null {
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		return value < 1e11 ? value * 1000 : value;
	}
	if (typeof value === 'string' && value.trim()) {
		const t = Date.parse(value);
		return Number.isNaN(t) ? null : t;
	}
	return null;
}

/** The tmux target a session file reports, as text: a string, or an object naming session and window. */
function reportedTmux(value: unknown): string | null {
	if (typeof value === 'string') return cleanText(value, 100) || null;
	if (value && typeof value === 'object') {
		const v = value as Record<string, unknown>;
		if (typeof v.target === 'string') return cleanText(v.target, 100) || null;
		const session = cleanText(v.session ?? v.session_name, 60);
		if (session) {
			const window = cleanText(v.window ?? v.window_index ?? v.windowIndex, 40);
			return window ? `${session}:${window}` : session;
		}
	}
	return null;
}

/**
 * Read one `<pid>.json`. Returns `{ session }` or `{ error }`; every field is
 * cleaned and capped, and none is trusted.
 */
export function parseSessionFile(
	text: string,
	fileName = ''
): { session: SessionFile } | { error: string } {
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return { error: 'not valid JSON' };
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'not a JSON object' };
	const r = raw as Record<string, unknown>;
	const fromName = /^(\d+)\.json$/.exec(fileName);
	const pid = Number.isInteger(r.pid) ? (r.pid as number) : fromName ? Number(fromName[1]) : NaN;
	if (!Number.isInteger(pid) || pid <= 0) return { error: 'no process id' };
	return {
		session: {
			pid,
			sessionId: cleanText(r.sessionId, 100),
			cwd: cleanText(r.cwd, 500),
			startedAtMs: toMillis(r.startedAt),
			version: cleanText(r.version, 40),
			kind: cleanText(r.kind, 30),
			entrypoint: cleanText(r.entrypoint, 30),
			tmuxReported: reportedTmux(r.tmux)
		}
	};
}

/** Separates the fields of the tmux formats below; chosen so a window name is unlikely to hold it. */
export const TMUX_SEP = '|~|';
/** `tmux list-windows -a -F` format: the window name is last, so it may hold anything. */
export const TMUX_WINDOW_FORMAT = [
	'#{session_name}',
	'#{window_index}',
	'#{window_id}',
	'#{window_panes}',
	'#{window_activity}',
	'#{pane_pid}',
	'#{pane_dead}',
	'#{window_name}'
].join(TMUX_SEP);
/** `tmux list-panes -a -F` format: every pane with its process id. */
export const TMUX_PANE_FORMAT = [
	'#{session_name}',
	'#{window_index}',
	'#{window_id}',
	'#{pane_id}',
	'#{pane_pid}',
	'#{pane_dead}',
	'#{window_name}'
].join(TMUX_SEP);

export interface TmuxWindow {
	session: string;
	index: number;
	id: string;
	paneCount: number;
	activityMs: number | null;
	activePanePid: number | null;
	activePaneDead: boolean;
	name: string;
}

export interface TmuxPane {
	session: string;
	windowIndex: number;
	windowId: string;
	/** Null when the panes call did not run and the window's active pane stands in. */
	paneId: string | null;
	pid: number | null;
	dead: boolean;
	windowName: string;
}

/** Split a tmux line into `count` fields; the last takes the rest. Null when there are too few. */
function fields(line: string, count: number): string[] | null {
	const parts = line.split(TMUX_SEP);
	if (parts.length < count) return null;
	return [...parts.slice(0, count - 1), parts.slice(count - 1).join(TMUX_SEP)];
}

const isIndex = (s: string) => /^\d+$/.test(s);

/** Parse `tmux list-windows -a -F TMUX_WINDOW_FORMAT`. */
export function parseTmuxWindows(text: string): { windows: TmuxWindow[]; skipped: number } {
	const windows: TmuxWindow[] = [];
	let skipped = 0;
	for (const line of String(text).split('\n')) {
		if (!line.trim()) continue;
		const f = fields(line, 8);
		if (!f || !isIndex(f[1]) || !/^@\d+$/.test(f[2])) {
			skipped++;
			continue;
		}
		windows.push({
			session: cleanText(f[0], 100),
			index: Number(f[1]),
			id: f[2],
			paneCount: Number(f[3]) || 1,
			activityMs: Number(f[4]) > 0 ? Number(f[4]) * 1000 : null,
			activePanePid: Number(f[5]) > 0 ? Number(f[5]) : null,
			activePaneDead: f[6] === '1',
			name: cleanText(f[7], 100)
		});
	}
	return { windows, skipped };
}

/** Parse `tmux list-panes -a -F TMUX_PANE_FORMAT`. */
export function parseTmuxPanes(text: string): { panes: TmuxPane[]; skipped: number } {
	const panes: TmuxPane[] = [];
	let skipped = 0;
	for (const line of String(text).split('\n')) {
		if (!line.trim()) continue;
		const f = fields(line, 7);
		if (!f || !isIndex(f[1]) || !/^@\d+$/.test(f[2]) || !/^%\d+$/.test(f[3])) {
			skipped++;
			continue;
		}
		panes.push({
			session: cleanText(f[0], 100),
			windowIndex: Number(f[1]),
			windowId: f[2],
			paneId: f[3],
			pid: Number(f[4]) > 0 ? Number(f[4]) : null,
			dead: f[5] === '1',
			windowName: cleanText(f[6], 100)
		});
	}
	return { panes, skipped };
}
