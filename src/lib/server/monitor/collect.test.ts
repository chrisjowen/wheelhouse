import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { collect, readSecondMates, readSessions } from './collect';
import { NOW, claudeFolder, failed, fakeRun, firstmateHome, fixture, metaOf, ok } from './testing';

let folder: Awaited<ReturnType<typeof claudeFolder>>;
beforeEach(async () => {
	folder = await claudeFolder();
});
afterEach(() => folder.cleanup());

const deps = (run: ReturnType<typeof fakeRun>['run'], claudeDir = folder.dir) => ({
	run,
	claudeDir,
	home: '/Users/me',
	now: () => NOW
});

describe('readSessions', () => {
	it('reads pid.json files only, and counts the unreadable ones', async () => {
		const { sessions, unreadable, problem } = await readSessions(path.join(folder.dir, 'sessions'));
		expect(problem).toBeNull();
		expect(sessions.map((s) => s.pid)).toEqual([502, 602, 603, 902, 952, 1002, 1102]);
		// 1200.json is not JSON, 1300.json is not an object; README.txt is not looked at.
		expect(unreadable).toBe(2);
	});

	it('says missing for a missing folder, and unreadable for a file that is not a folder', async () => {
		expect(await readSessions('/nonexistent/claude/sessions')).toEqual({
			sessions: [],
			unreadable: 0,
			problem: 'missing'
		});
		await writeFile(path.join(folder.dir, 'plain'), 'x');
		expect((await readSessions(path.join(folder.dir, 'plain'))).problem).toBe('unreadable');
	});

	it('skips a file that is too large, and an unreadable one, without throwing', async () => {
		const dir = await mkdtemp(path.join(tmpdir(), 'wh-monitor-big-'));
		try {
			await writeFile(path.join(dir, '10.json'), JSON.stringify({ pid: 10, sessionId: 'a' }));
			await writeFile(
				path.join(dir, '11.json'),
				JSON.stringify({ pid: 11, pad: 'x'.repeat(70 * 1024) })
			);
			await mkdir(path.join(dir, '12.json')); // a folder named like a session file
			const r = await readSessions(dir);
			expect(r.sessions.map((s) => s.pid)).toEqual([10]);
			expect(r.unreadable).toBe(2);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});
});

describe('readSecondMates', () => {
	let home: Awaited<ReturnType<typeof firstmateHome>>;
	afterEach(() => home?.cleanup());

	it('finds the ids whose task record says kind=secondmate, and no other kind', async () => {
		home = await firstmateHome({
			'mate-a.meta': metaOf('mate-a', 'secondmate'),
			'worker-b.meta': metaOf('worker-b', 'ship'),
			'scout-c.meta': metaOf('scout-c', 'scout'),
			'bare-d.meta': 'window=s:fm-bare-d\n'
		});
		const ids = ['mate-a', 'worker-b', 'scout-c', 'bare-d', 'no-record'];
		expect([...(await readSecondMates(home.dir, ids))]).toEqual(['mate-a']);
	});

	it('reads kind as Firstmate does: the last kind= line wins, and only a line that starts with it counts', async () => {
		home = await firstmateHome({
			'a.meta': 'kind=secondmate\nkind=ship\n',
			'b.meta': 'kind=ship\nkind=secondmate\n',
			'c.meta': 'note=kind=secondmate\n kind=secondmate\nmode=secondmate\n'
		});
		expect([...(await readSecondMates(home.dir, ['a', 'b', 'c']))]).toEqual(['b']);
	});

	it('leaves out a record that is a link, too large, or not a file, and an id that is not a task id', async () => {
		home = await firstmateHome({
			'real.meta': metaOf('real', 'secondmate'),
			'big.meta': `${metaOf('big', 'secondmate')}${'x'.repeat(70 * 1024)}`
		});
		await symlink(
			path.join(home.dir, 'state', 'real.meta'),
			path.join(home.dir, 'state', 'link.meta')
		);
		await mkdir(path.join(home.dir, 'state', 'dir.meta'));
		const ids = ['real', 'big', 'link', 'dir', '../real', 'a/b', '', '-x y'];
		expect([...(await readSecondMates(home.dir, ids))]).toEqual(['real']);
	});

	it('is empty with no home, a missing home or a home with no state folder, and never throws', async () => {
		expect((await readSecondMates(null, ['a'])).size).toBe(0);
		expect((await readSecondMates(undefined, ['a'])).size).toBe(0);
		expect((await readSecondMates('/nonexistent/firstmate', ['a'])).size).toBe(0);
		expect((await readSecondMates('/nonexistent/firstmate', [])).size).toBe(0);
	});

	it('opens a record once for an id asked about twice, and writes nothing', async () => {
		home = await firstmateHome({ 'mate.meta': metaOf('mate', 'secondmate') });
		const before = await readdir(path.join(home.dir, 'state'));
		expect([...(await readSecondMates(home.dir, ['mate', 'mate']))]).toEqual(['mate']);
		expect(await readdir(path.join(home.dir, 'state'))).toEqual(before);
	});
});

describe('collect', () => {
	it('marks the agent window and the Claude session of a second mate from Firstmate’s task record', async () => {
		const home = await firstmateHome({
			'wheelhouse-monitor-plugin.meta': metaOf('wheelhouse-monitor-plugin', 'secondmate'),
			'two-panes.meta': metaOf('two-panes', 'ship')
		});
		try {
			const s = await collect({ ...deps(fakeRun().run), firstmateHome: home.dir });
			expect(s.agents.filter((a) => a.secondMate).map((a) => a.taskId)).toEqual([
				'wheelhouse-monitor-plugin'
			]);
			expect(s.sessions.filter((r) => r.secondMate).map((r) => r.pid)).toEqual([602]);
		} finally {
			await home.cleanup();
		}
	});

	it('marks no second mate when Wheelhouse has no Firstmate home, and still lists every window', async () => {
		const s = await collect(deps(fakeRun().run));
		expect(s.agents).toHaveLength(6);
		expect(s.agents.some((a) => a.secondMate)).toBe(false);
		expect(s.sessions.some((r) => r.secondMate)).toBe(false);
	});

	it('looks at the record of an fm- window only, never of another window', async () => {
		const home = await firstmateHome({ 'firstmate.meta': metaOf('firstmate', 'secondmate') });
		try {
			const s = await collect({ ...deps(fakeRun().run), firstmateHome: home.dir });
			expect(s.agents.some((a) => a.secondMate)).toBe(false);
		} finally {
			await home.cleanup();
		}
	});

	it('builds the whole picture from ps, tmux and session files', async () => {
		const { run } = fakeRun();
		const s = await collect(deps(run));
		expect(s.sessions.map((r) => r.pid)).toEqual([502, 1002, 602, 902, 952]);
		expect(s.agents).toHaveLength(6);
		expect(s.totals.programs).toBe(8);
		const texts = s.notes.map((n) => n.text);
		expect(
			texts.some((t) => /2 session files could not be read/.test(t)),
			texts.join('\n')
		).toBe(true);
		expect(texts.some((t) => /1 lines of the process list/.test(t))).toBe(true);
		expect(texts.some((t) => /1 tmux windows could not be read/.test(t))).toBe(true);
	});

	it('runs only ps and tmux list-*, as argument arrays with bounded time and output', async () => {
		const { run, calls } = fakeRun();
		const seen: { timeoutMs: number; maxOutputBytes: number }[] = [];
		await collect(
			deps(async (file, args, opts) => {
				seen.push(opts);
				return run(file, args, opts);
			})
		);
		const lines = calls.map((a) => a.join(' '));
		expect(lines).toContain('ps -axww -o pid=,ppid=,stat=,etime=,%cpu=,rss=,command=');
		expect(lines.some((c) => c.startsWith('tmux list-windows -a -F '))).toBe(true);
		expect(lines.some((c) => c.startsWith('tmux list-panes -a -F '))).toBe(true);
		expect(calls).toHaveLength(3);
		// Read-only: never kill, send-keys, attach or new-*.
		for (const c of lines.filter((x) => x.startsWith('tmux')))
			expect(c).toMatch(/^tmux list-(windows|panes) /);
		for (const o of seen) {
			expect(o.timeoutMs).toBeLessThanOrEqual(2000);
			expect(o.maxOutputBytes).toBeLessThanOrEqual(4 * 1024 * 1024);
		}
	});

	it('says so plainly when ps fails, and shows no sessions', async () => {
		const { run } = fakeRun({ ps: failed('spawn-error', 'spawn ps ENOENT') });
		const s = await collect(deps(run));
		expect(s.sessions).toEqual([]);
		expect(
			s.notes.some((n) => n.level === 'warn' && /Could not read the process list/.test(n.text))
		).toBe(true);
	});

	it('shows sessions and says agents are missing when tmux is not installed, after trying the usual paths', async () => {
		const { run, calls } = fakeRun({ tmux: () => failed('spawn-error', 'spawn tmux ENOENT') });
		const s = await collect(deps(run));
		expect(s.agents).toEqual([]);
		expect(s.sessions).toHaveLength(5);
		expect(s.notes.some((n) => /tmux is not installed/.test(n.text))).toBe(true);
		expect(calls.some((a) => a[0] === '/opt/homebrew/bin/tmux')).toBe(true);
	});

	it('takes tmux with no server running as a quiet note, not a warning, and does not retry', async () => {
		const { run, calls } = fakeRun({
			tmux: () =>
				failed('exit', 'exited with code 1', 'no server running on /private/tmp/tmux-502/default')
		});
		const s = await collect(deps(run));
		expect(s.agents).toEqual([]);
		expect(s.notes.find((n) => /tmux is not running/.test(n.text))?.level).toBe('info');
		expect(calls.some((a) => a[0] === '/opt/homebrew/bin/tmux')).toBe(false);
	});

	it('warns, without retrying through other paths, when tmux fails another way', async () => {
		const { run, calls } = fakeRun({ tmux: () => failed('timeout', 'timed out after 1500 ms') });
		const s = await collect(deps(run));
		expect(s.notes.some((n) => n.level === 'warn' && /Could not read tmux/.test(n.text))).toBe(
			true
		);
		expect(calls.filter((a) => a[0].endsWith('tmux'))).toHaveLength(2);
	});

	it('keeps the rest of the picture when the sessions folder is missing, and says which folder', async () => {
		const { run } = fakeRun();
		const s = await collect(deps(run, '/nonexistent/.claude'));
		expect(s.sessions).toEqual([]);
		expect(s.agents).toHaveLength(6);
		expect(
			s.notes.some(
				(n) =>
					n.level === 'warn' &&
					/No Claude sessions folder at \/nonexistent\/\.claude\/sessions/.test(n.text)
			)
		).toBe(true);
	});

	it('shows the home folder as ~ in that message', async () => {
		const { run } = fakeRun();
		const s = await collect({ ...deps(run), claudeDir: '/Users/me/.claude' });
		expect(s.notes.some((n) => /~\/\.claude\/sessions/.test(n.text))).toBe(true);
	});

	it('copes with an empty process list', async () => {
		const { run } = fakeRun({ ps: ok('') });
		const s = await collect(deps(run));
		expect(s.notes.some((n) => /process list was empty/.test(n.text))).toBe(true);
		expect(s.sessions).toEqual([]);
	});

	it('hands back plain JSON', async () => {
		const s = await collect(deps(fakeRun().run));
		expect(JSON.parse(JSON.stringify(s))).toEqual(s);
		expect(fixture('ps.txt')).toContain('claude');
	});
});
