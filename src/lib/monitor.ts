/**
 * Monitor: the part of the Health page that shows what is running on this
 * computer right now: every Claude session, every Firstmate agent window and
 * the programs each session started. This file is what the server
 * (server/monitor) and the page share: the shape of a snapshot, the Join
 * commands (built here and nowhere else, so a command the page copies is
 * exactly the one tested, and a target the page would refuse is never sent),
 * and how a snapshot reads in plain words.
 *
 * Strictly read-only. A page cannot run anything on this computer, so "join"
 * only ever means "the command to paste into a terminal".
 */

/* ----------------------------------------------------------------- join */

/** The characters a tmux target may have. Anything else is not offered. */
export const TARGET_RE = /^[A-Za-z0-9_.:@%+-]+$/;
/** A Claude session id: letters, digits, dash and underscore (UUIDs fit). */
export const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

const MAX_TARGET = 200;
const MAX_CWD = 500;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** Whether `target` is safe to put in a command: the allowed characters, and not an option. */
export function isSafeTarget(target: unknown): target is string {
	return (
		typeof target === 'string' &&
		target.length > 0 &&
		target.length <= MAX_TARGET &&
		TARGET_RE.test(target) &&
		!target.startsWith('-')
	);
}

export function isSafeSessionId(id: unknown): id is string {
	return typeof id === 'string' && SESSION_ID_RE.test(id);
}

/** A folder we are willing to `cd` into in a copied command: absolute, one line, no control characters. */
export function isSafeCwd(cwd: unknown): cwd is string {
	return (
		typeof cwd === 'string' && cwd.startsWith('/') && cwd.length <= MAX_CWD && !CONTROL.test(cwd)
	);
}

/** `text` as one POSIX shell word, in single quotes. */
export function shellQuote(text: string): string {
	return `'${String(text).replace(/'/g, `'\\''`)}'`;
}

/** `tmux attach -t '<target>'`, or null when the target is not safe. */
export function tmuxAttachCommand(target: unknown): string | null {
	return isSafeTarget(target) ? `tmux attach -t ${shellQuote(target)}` : null;
}

/**
 * `claude --resume <id>` run from the session's folder, or null when the id is
 * not safe. A folder that is not safe to name is left out and the result says
 * so through `fromFolder: false`.
 */
export function resumeCommand(
	sessionId: unknown,
	cwd: unknown
): { command: string; fromFolder: boolean } | null {
	if (!isSafeSessionId(sessionId)) return null;
	const resume = `claude --resume ${sessionId}`;
	if (isSafeCwd(cwd)) return { command: `cd ${shellQuote(cwd)} && ${resume}`, fromFolder: true };
	return { command: resume, fromFolder: false };
}

/**
 * What the server offers for Join: attach to a tmux window, resume a session
 * that is not in tmux, or nothing (with the reason).
 */
export type Join =
	| { kind: 'tmux'; target: string }
	| { kind: 'resume'; sessionId: string; cwd: string }
	| { kind: 'none'; reason: string };

/**
 * What a Join control copies, from the join the server described, checked
 * again here. Null when there is nothing safe to offer.
 */
export function joinCommand(join: unknown): { command: string; hint: string } | null {
	if (!join || typeof join !== 'object') return null;
	const j = join as Record<string, unknown>;
	if (j.kind === 'tmux') {
		const command = tmuxAttachCommand(j.target);
		return command ? { command, hint: 'Attach to the tmux window' } : null;
	}
	if (j.kind === 'resume') {
		const r = resumeCommand(j.sessionId, j.cwd);
		if (!r) return null;
		return {
			command: r.command,
			hint: r.fromFolder
				? 'Not in tmux: resumes the conversation from its folder'
				: 'Not in tmux: run it from the session’s folder'
		};
	}
	return null;
}

/* ------------------------------------------------------------- snapshot */

/** The tmux window a session runs in. */
export interface SessionTmux {
	/** `<session>:<window index>`, what `tmux attach -t` takes. */
	target: string;
	session: string;
	windowIndex: number | null;
	windowName: string;
	/** Reported by Claude's own session file, not found from the process tree. */
	reported?: boolean;
}

/** A program a Claude session started, anywhere below it in the process tree. */
export interface MonitorProgram {
	pid: number;
	ppid: number;
	/** How far below the session: 1 is a direct child. */
	depth: number;
	/** The executable's name. */
	name: string;
	/** The command line, masked (server/monitor/redact.ts) and at most 160 characters. */
	command: string;
	ageSec: number;
	cpu: number;
	rssKb: number;
	/** running, sleeping, idle, waiting, stopped, zombie or unknown. */
	state: string;
}

/**
 * One of the busiest processes on this computer (by CPU or by memory), from the same `ps`
 * read: the Health page's Top processes. Masked like a program.
 */
export interface MonitorProcess {
	pid: number;
	ppid: number;
	name: string;
	/** The command line, masked (server/monitor/redact.ts) and at most 160 characters. */
	command: string;
	ageSec: number;
	cpu: number;
	rssKb: number;
	state: string;
	/** The live Claude session it runs under, by pid; null for anything else. */
	sessionPid: number | null;
}

/** One live Claude session. */
export interface MonitorSession {
	pid: number;
	sessionId: string;
	kind: string;
	entrypoint: string;
	cwd: string;
	/** The folder with the home shown as ~. */
	cwdShort: string;
	version: string;
	startedAtMs: number;
	ageSec: number;
	cpu: number;
	rssKb: number;
	tmux: SessionTmux | null;
	/** The task id when it runs in a Firstmate worker window (`fm-<task>`). */
	agentTask: string | null;
	/** That window is a second mate's (see SECOND_MATE_LABEL); false for any other session. */
	secondMate: boolean;
	join: Join;
	programs: MonitorProgram[];
	/** Every program below the session, including those beyond the cap. */
	programCount: number;
	programsHidden: number;
}

export type AgentState = 'running' | 'no-claude' | 'dead';

/**
 * One Firstmate agent window (a tmux window named `fm-<task>`): a worker, or
 * a second mate, which Firstmate runs in a window named the same way.
 */
export interface MonitorAgent {
	taskId: string;
	/**
	 * The window is a second mate's: Firstmate's own record of the task
	 * (`state/<task>.meta`) says `kind=secondmate`. False when it says anything
	 * else or cannot be read.
	 */
	secondMate: boolean;
	windowName: string;
	session: string;
	windowIndex: number;
	target: string;
	state: AgentState;
	alive: boolean;
	/** Age of the oldest live process in the window's panes. */
	ageSec: number | null;
	/** Seconds since the window last had activity. */
	idleSec: number | null;
	claude: {
		pid: number;
		sessionId: string;
		ageSec: number;
		cpu: number;
		rssKb: number;
		hasSession: boolean;
	}[];
	cpu: number;
	rssKb: number;
	join: Join;
}

/** Something the page should say about what could not be read. */
export interface MonitorNote {
	level: 'info' | 'warn';
	text: string;
}

export interface MonitorSnapshot {
	generatedAtMs: number;
	notes: MonitorNote[];
	sessions: MonitorSession[];
	agents: MonitorAgent[];
	/** The busiest processes on this computer, by CPU and by memory (see TOP_PROCESSES). */
	top: MonitorProcess[];
	totals: { sessions: number; agents: number; programs: number; processes: number };
}

/* ------------------------------------------------------- plain words */

/** How a worker window's state reads, and how it is toned. */
export const AGENT_STATE: Record<AgentState, { label: string; tone: 'ok' | 'warn' | 'fail' }> = {
	running: { label: 'Claude running', tone: 'ok' },
	'no-claude': { label: 'Window open, no Claude', tone: 'warn' },
	dead: { label: 'Window dead', tone: 'fail' }
};

/** What the page calls an agent or session that is a second mate. */
export const SECOND_MATE_LABEL = 'Second mate';

/** 45s, 12m, 3h 05m, 2d 4h; a dash for no time. */
export function shortAge(sec: number | null | undefined): string {
	if (sec === null || sec === undefined || !Number.isFinite(sec) || sec < 0) return '–';
	if (sec < 60) return `${Math.floor(sec)}s`;
	const m = Math.floor(sec / 60);
	if (m < 60) return `${m}m`;
	const hours = Math.floor(m / 60);
	if (hours < 24) return `${hours}h ${String(m % 60).padStart(2, '0')}m`;
	return `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

/** A moment as UTC `YYYY-MM-DD HH:MM:SSZ`, for tooltips. Deterministic. */
export function utcMoment(ms: number | null | undefined): string {
	return typeof ms === 'number' && Number.isFinite(ms)
		? `${new Date(ms).toISOString().slice(0, 19).replace('T', ' ')}Z`
		: '';
}

/** CPU as ps reports it: 12.5%. */
export const cpuLabel = (pct: number | null | undefined): string =>
	typeof pct === 'number' && Number.isFinite(pct) ? `${pct.toFixed(1)}%` : '–';

/** A session id shortened to its first 8 characters; the page keeps the whole one in a tooltip. */
export const shortId = (id: string): string => id.slice(0, 8);

/** What follows the executable in a command line. */
export const argsOf = (command: string): string => command.split(' ').slice(1).join(' ');

/** A number of minutes in short words: 45 minutes, 1 hour, 1h 30m. */
export function minutesLabel(minutes: number): string {
	const m = Math.round(minutes);
	if (m < 60) return `${m} ${m === 1 ? 'minute' : 'minutes'}`;
	if (m % 60 === 0) return `${m / 60} ${m === 60 ? 'hour' : 'hours'}`;
	return shortAge(m * 60);
}

/** A program older than this many minutes is flagged long-running. */
export const isLongRunning = (ageSec: number, thresholdMinutes: number): boolean =>
	ageSec >= Math.round(thresholdMinutes * 60);
