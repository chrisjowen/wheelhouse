import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { RunOptions, RunResult } from '../firstmate/exec';
import { SNAPSHOT_TTL_MS, MonitorService, monitorEnv } from './service';
import { NOW, claudeFolder, failed, firstmateHome, fixture, metaOf, ok } from './testing';

let folder: Awaited<ReturnType<typeof claudeFolder>>;
beforeEach(async () => {
	folder = await claudeFolder();
});
afterEach(() => folder.cleanup());

function service(
	over: {
		run?: MonitorServiceRun;
		env?: NodeJS.ProcessEnv;
		clock?: { t: number };
		firstmateHome?: string;
	} = {}
) {
	const calls: { file: string; args: string[]; opts: RunOptions }[] = [];
	const clock = over.clock ?? { t: NOW };
	const run: MonitorServiceRun =
		over.run ??
		(async (file, args, opts) => {
			calls.push({ file, args, opts });
			if (file === 'ps') return ok(fixture('ps.txt'));
			return args[0] === 'list-windows'
				? ok(fixture('tmux-windows.txt'))
				: ok(fixture('tmux-panes.txt'));
		});
	const svc = new MonitorService({
		run,
		env: {
			HOME: '/Users/me',
			CLAUDE_CONFIG_DIR: folder.dir,
			TMUX: '/tmp/tmux-1/x,1,0',
			TMUX_PANE: '%1',
			...over.env
		},
		firstmateHome: over.firstmateHome,
		now: () => clock.t
	});
	return { svc, calls, clock };
}
type MonitorServiceRun = (file: string, args: string[], opts: RunOptions) => Promise<RunResult>;

describe('the environment ps and tmux run with', () => {
	it('is the server’s own in the C locale, without TMUX and TMUX_PANE', () => {
		const env = monitorEnv({ PATH: '/bin', LANG: 'de_DE', TMUX: 'x', TMUX_PANE: '%1', HOME: '/h' });
		expect(env).toEqual({ PATH: '/bin', LANG: 'de_DE', LC_ALL: 'C', HOME: '/h' });
	});
});

describe('MonitorService', () => {
	it('reads Claude’s folder from CLAUDE_CONFIG_DIR and runs in the home folder without tmux’s variables', async () => {
		const { svc, calls } = service();
		const s = await svc.snapshot();
		expect(s.sessions.map((r) => r.pid)).toEqual([502, 1002, 602, 902, 952]);
		for (const c of calls) {
			expect(c.opts.cwd).toBe('/Users/me');
			expect(c.opts.env?.TMUX).toBeUndefined();
			expect(c.opts.env?.TMUX_PANE).toBeUndefined();
			expect(c.opts.env?.LC_ALL).toBe('C');
		}
	});

	it('tells a second mate’s window from a worker’s by the Firstmate home it was given', async () => {
		const home = await firstmateHome({
			'wheelhouse-monitor-plugin.meta': metaOf('wheelhouse-monitor-plugin', 'secondmate')
		});
		try {
			const s = await service({ firstmateHome: home.dir }).svc.snapshot();
			expect(s.agents.filter((a) => a.secondMate).map((a) => a.taskId)).toEqual([
				'wheelhouse-monitor-plugin'
			]);
			expect(s.sessions.filter((r) => r.secondMate).map((r) => r.pid)).toEqual([602]);
			const without = await service().svc.snapshot();
			expect(without.agents.some((a) => a.secondMate)).toBe(false);
		} finally {
			await home.cleanup();
		}
	});

	it('reuses a snapshot for a moment, then reads again', async () => {
		const { svc, calls, clock } = service();
		await svc.snapshot();
		const first = calls.length;
		await svc.snapshot();
		expect(calls).toHaveLength(first);
		clock.t += SNAPSHOT_TTL_MS + 1;
		await svc.snapshot();
		expect(calls.length).toBe(first * 2);
	});

	it('shares a read already under way between pages', async () => {
		let release!: () => void;
		const gate = new Promise<void>((r) => (release = r));
		let ps = 0;
		const { svc } = service({
			run: async (file) => {
				if (file === 'ps') ps++;
				await gate;
				return file === 'ps'
					? ok(fixture('ps.txt'))
					: failed('exit', 'exit 1', 'no server running');
			}
		});
		const a = svc.snapshot();
		const b = svc.snapshot();
		release();
		const [x, y] = await Promise.all([a, b]);
		expect(ps).toBe(1);
		expect(x).toBe(y);
	});

	it('never throws: a runner that throws becomes a note and an empty snapshot', async () => {
		const { svc } = service({
			run: async () => {
				throw new Error('boom\u001b[31m');
			}
		});
		const s = await svc.snapshot();
		// ps and tmux throw inside collect's Promise.all, so the service answers for it.
		expect(s.sessions).toEqual([]);
		expect(s.notes).toHaveLength(1);
		expect(s.notes[0].level).toBe('warn');
		expect(s.notes[0].text).toMatch(/boom/);
		// eslint-disable-next-line no-control-regex
		expect(s.notes[0].text).not.toMatch(/\u001b/);
	});
});
