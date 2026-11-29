import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { MonitorSnapshot } from '../../monitor';
import type { RunResult } from '../firstmate/exec';
import type { CollectDeps } from './collect';
import { parsePs, parseSessionFile, parseTmuxPanes, parseTmuxWindows } from './parse';
import { buildSnapshot, type SnapshotInput } from './snapshot';

/**
 * A computer made of saved output, for the Monitor's tests: `ps`, tmux and
 * Claude's session files as the fixtures describe them, at one moment.
 */

/** The moment the fixtures describe: 2026-11-28T12:00:00Z. */
export const NOW = Date.parse('2026-11-28T12:00:00Z');

export const fixture = (name: string): string =>
	readFileSync(path.join(import.meta.dirname, 'fixtures', name), 'utf8');

const session = (pid: number, over: Record<string, unknown>) =>
	JSON.stringify({
		pid,
		procStart: 'Sat Nov 28 07:00:00 2026',
		version: '2.1.119',
		kind: 'interactive',
		entrypoint: 'cli',
		tmux: null,
		...over
	});

/**
 * Claude's `sessions/<pid>.json` files: live ones (some in tmux, one in a
 * folder with a quote in its name), one whose process is gone, one whose pid
 * is now node, and two that are not session files at all.
 */
export const SESSION_FILES: Record<string, string> = {
	'502.json': session(502, {
		sessionId: '11111111-1111-4111-8111-111111111111',
		cwd: '/Users/me/git/firstmate',
		startedAt: 1795849201000,
		tmux: 'main:0.0'
	}),
	'602.json': session(602, {
		sessionId: '22222222-2222-4222-8222-222222222222',
		cwd: '/Users/me/git/wheelhouse-monitor',
		startedAt: '2026-11-28T10:50:01Z',
		kind: 'agent',
		entrypoint: 'sdk-cli',
		tmux: { session: 'main', window: 1 }
	}),
	'603.json': session(603, {
		sessionId: '77777777-7777-4777-8777-777777777777',
		cwd: '/Users/me/mcp',
		startedAt: 1795867100001
	}),
	'902.json': session(902, {
		sessionId: '33333333-3333-4333-8333-333333333333',
		cwd: '/Users/me/git/other',
		startedAt: 1795865401000,
		version: '2.1.118'
	}),
	'952.json': session(952, {
		sessionId: '44444444-4444-4444-8444-444444444444',
		cwd: '/Users/me/git/unsafe',
		startedAt: 1795866901000
	}),
	'1002.json': session(1002, {
		sessionId: '55555555-5555-4555-8555-555555555555',
		cwd: "/Users/me/it's here",
		startedAt: 1795856401
	}),
	'1102.json': session(1102, {
		sessionId: '66666666-6666-4666-8666-666666666666',
		cwd: '/Users/me/gone',
		startedAt: 1795857200001
	}),
	'1200.json': '{ not json',
	'1300.json': '[1,2,3]',
	'README.txt': 'ignored: not a pid.json'
};

/** The pids of the live sessions, in the order of the files. */
export const SESSION_PIDS = [502, 602, 603, 902, 952, 1002, 1102];

export function fixtureSessions() {
	return SESSION_PIDS.flatMap((pid) => {
		const parsed = parseSessionFile(SESSION_FILES[`${pid}.json`], `${pid}.json`);
		return 'session' in parsed ? [parsed.session] : [];
	});
}

/**
 * The task ids the fixtures' Firstmate records as second mates: the window
 * `fm-wheelhouse-monitor-plugin` (and the Claude in it, pid 602) is one; the
 * other `fm-` windows are workers.
 */
export const FIXTURE_SECOND_MATES: ReadonlySet<string> = new Set(['wheelhouse-monitor-plugin']);

/** A Firstmate task record (`state/<id>.meta`) of the given kind, as fm-spawn.sh writes it, in part. */
export const metaOf = (id: string, kind: string): string =>
	`window=wh-firstmate-a8242e93:fm-${id}\nendpoint_task_id=${id}\nharness=claude\nkind=${kind}\nmode=${kind}\n`;

/** A Firstmate home on disk with `state/<id>.meta` for each record given; remove it with `cleanup`. */
export async function firstmateHome(
	metas: Record<string, string>
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
	const dir = await mkdtemp(path.join(tmpdir(), 'wh-monitor-fm-'));
	await mkdir(path.join(dir, 'state'));
	for (const [name, text] of Object.entries(metas)) {
		await writeFile(path.join(dir, 'state', name), text);
	}
	return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export function fixtureSnapshot(over: Partial<SnapshotInput> = {}): MonitorSnapshot {
	return buildSnapshot({
		now: NOW,
		procs: parsePs(fixture('ps.txt')).procs,
		sessions: fixtureSessions(),
		windows: parseTmuxWindows(fixture('tmux-windows.txt')).windows,
		panes: parseTmuxPanes(fixture('tmux-panes.txt')).panes,
		home: '/Users/me',
		secondMates: FIXTURE_SECOND_MATES,
		...over
	});
}

/** A Claude folder on disk with the session files in `sessions/`; remove it with `cleanup`. */
export async function claudeFolder(
	files: Record<string, string> = SESSION_FILES
): Promise<{ dir: string; cleanup: () => Promise<void> }> {
	const dir = await mkdtemp(path.join(tmpdir(), 'wh-monitor-'));
	await mkdir(path.join(dir, 'sessions'));
	for (const [name, text] of Object.entries(files)) {
		await writeFile(path.join(dir, 'sessions', name), text);
	}
	return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export const ok = (stdout: string): RunResult => ({ ok: true, stdout, stderr: '', durationMs: 1 });

export const failed = (
	kind: 'spawn-error' | 'exit' | 'timeout',
	message: string,
	stderr = ''
): RunResult => ({
	ok: false,
	kind,
	code: kind === 'exit' ? 1 : null,
	signal: null,
	stdout: '',
	stderr,
	message,
	durationMs: 1
});

/** `deps.run` that answers from the fixtures, as ps and tmux would, and keeps every call. */
export function fakeRun(
	answers: {
		ps?: RunResult;
		windows?: RunResult;
		panes?: RunResult;
		tmux?: (bin: string, args: string[]) => RunResult;
	} = {}
): { run: CollectDeps['run']; calls: string[][] } {
	const calls: string[][] = [];
	const run: CollectDeps['run'] = async (file, args) => {
		calls.push([file, ...args]);
		if (file === 'ps') return answers.ps ?? ok(fixture('ps.txt'));
		if (file.endsWith('tmux')) {
			if (answers.tmux) return answers.tmux(file, args);
			if (args[0] === 'list-windows') return answers.windows ?? ok(fixture('tmux-windows.txt'));
			if (args[0] === 'list-panes') return answers.panes ?? ok(fixture('tmux-panes.txt'));
		}
		return failed('spawn-error', `unexpected ${file}`);
	};
	return { run, calls };
}
