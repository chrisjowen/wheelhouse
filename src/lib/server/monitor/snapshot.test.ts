import { describe, expect, it } from 'vitest';
import type { MonitorProc, SessionFile, TmuxWindow } from './parse';
import { parsePs } from './parse';
import {
	MAX_PROGRAMS_PER_SESSION,
	TOP_PROCESSES,
	buildSnapshot,
	descendants,
	isClaudeCommand,
	stateLabel
} from './snapshot';
import { NOW, fixture, fixtureSessions, fixtureSnapshot } from './testing';

const proc = (
	pid: number,
	ppid: number,
	command: string,
	extra: Partial<MonitorProc> = {}
): MonitorProc => ({ pid, ppid, stat: 'S', ageSec: 10, cpu: 0, rssKb: 1, command, ...extra });

const file = (pid: number, over: Partial<SessionFile> = {}): SessionFile => ({
	pid,
	sessionId: `s${pid}`,
	cwd: '/x',
	startedAtMs: null,
	version: '',
	kind: '',
	entrypoint: '',
	tmuxReported: null,
	...over
});

const window = (id: string, name: string, over: Partial<TmuxWindow> = {}): TmuxWindow => ({
	session: 's',
	index: 0,
	id,
	paneCount: 1,
	activityMs: null,
	activePanePid: 5,
	activePaneDead: false,
	name,
	...over
});

const childrenOf = () => {
	const children = new Map<number, number[]>();
	for (const p of parsePs(fixture('ps.txt')).procs)
		children.set(p.ppid, [...(children.get(p.ppid) ?? []), p.pid]);
	return children;
};

describe('what is Claude', () => {
	it('is claude, the native versioned binary, and node or bun running claude only', () => {
		for (const c of [
			'claude',
			'/Users/me/.local/bin/claude --resume x',
			'/Users/me/.local/share/claude/versions/2.1.119',
			'node /x/@anthropic-ai/claude-code/cli.js',
			'node --no-warnings /usr/local/bin/claude',
			'bun /home/me/.bun/bin/claude'
		])
			expect(isClaudeCommand(c), c).toBe(true);
		for (const c of [
			'',
			'node server.js',
			'npm test',
			'tail -f claude',
			'claude-mem worker',
			'/Applications/Claude.app/Contents/MacOS/Claude',
			'python claude.py',
			'-zsh'
		])
			expect(isClaudeCommand(c), c).toBe(false);
	});

	it('names the ps state letter', () => {
		expect(stateLabel('S+')).toBe('sleeping');
		expect(stateLabel('R')).toBe('running');
		expect(stateLabel('Z')).toBe('zombie');
		expect(stateLabel('Ss')).toBe('sleeping');
		expect(stateLabel('?')).toBe('unknown');
	});
});

describe('descendants', () => {
	it('walks the tree depth first, with depths, and stops at other sessions', () => {
		const children = childrenOf();
		expect(descendants(children, 602).map((d) => [d.pid, d.depth])).toEqual([
			[603, 1],
			[604, 1],
			[605, 2],
			[606, 1],
			[607, 1],
			[608, 1]
		]);
		expect(descendants(children, 604).map((d) => d.pid)).toEqual([605]);
		expect(descendants(children, 1002, { stopAt: new Set([1003]) }).map((d) => d.pid)).toEqual([
			1004
		]);
		expect(descendants(children, 99999)).toEqual([]);
	});

	it('survives a cycle and a deep chain', () => {
		const cycle = new Map([
			[1, [2]],
			[2, [3]],
			[3, [1, 2]]
		]);
		expect(descendants(cycle, 1).map((d) => d.pid)).toEqual([2, 3]);
		const chain = new Map<number, number[]>();
		for (let i = 1; i < 200; i++) chain.set(i, [i + 1]);
		expect(descendants(chain, 1).length).toBeLessThanOrEqual(13);
	});
});

describe('sessions', () => {
	it('keeps only live claude sessions: the pid is alive and its command is claude', () => {
		const s = fixtureSnapshot();
		expect(s.sessions.map((r) => r.pid)).toEqual([502, 1002, 602, 902, 952]);
		// 1102.json has no process; 603.json names a process that is node, not claude.
		expect(s.notes.map((n) => n.text)).toEqual([
			'2 session files are left over from a process that is gone or is no longer claude, and are not shown.'
		]);
	});

	it('has the documented columns, from ps and the session file', () => {
		const row = fixtureSnapshot().sessions.find((r) => r.pid === 602)!;
		expect(row).toMatchObject({
			kind: 'agent',
			cwd: '/Users/me/git/wheelhouse-monitor',
			cwdShort: '~/git/wheelhouse-monitor',
			version: '2.1.119',
			sessionId: '22222222-2222-4222-8222-222222222222',
			ageSec: 1 * 3600 + 9 * 60 + 59,
			startedAtMs: Date.parse('2026-11-28T10:50:01Z'),
			cpu: 3.2,
			rssKb: 400000,
			agentTask: 'wheelhouse-monitor-plugin'
		});
		expect(row.tmux).toEqual({
			target: 'main:1',
			session: 'main',
			windowIndex: 1,
			windowName: 'fm-wheelhouse-monitor-plugin'
		});
	});

	it('finds the tmux window from the process ancestry, including a claude that is the pane process', () => {
		const s = buildSnapshot({
			now: NOW,
			procs: [proc(10, 1, 'tmux'), proc(20, 10, 'claude')],
			sessions: [file(20, { sessionId: 'abc' })],
			windows: [window('@9', 'one', { session: 'w', index: 3, activePanePid: 20 })],
			panes: [
				{
					session: 'w',
					windowIndex: 3,
					windowId: '@9',
					paneId: '%1',
					pid: 20,
					dead: false,
					windowName: 'one'
				}
			]
		});
		expect(s.sessions[0].tmux?.target).toBe('w:3');
		expect(s.sessions[0].join).toEqual({ kind: 'tmux', target: 'w:3' });
		expect(s.sessions[0].agentTask).toBeNull();
	});

	it('joins by tmux in a safe window, by resume outside tmux, and by nothing for an unsafe name', () => {
		const byPid = Object.fromEntries(fixtureSnapshot().sessions.map((r) => [r.pid, r]));
		expect(byPid[502].join).toEqual({ kind: 'tmux', target: 'main:0' });
		expect(byPid[602].join).toEqual({ kind: 'tmux', target: 'main:1' });
		expect(byPid[1002].join).toEqual({
			kind: 'resume',
			sessionId: '55555555-5555-4555-8555-555555555555',
			cwd: "/Users/me/it's here"
		});
		expect(byPid[952].join.kind).toBe('none');
		expect(byPid[952].join).toMatchObject({ reason: expect.stringMatching(/characters/) });
		expect(byPid[1002].tmux).toBeNull();
	});

	it('offers the tmux target the session file reports when the ancestry finds no pane', () => {
		const sessions = [file(20, { sessionId: 'abc', tmuxReported: 'main:2.0' })];
		const s = buildSnapshot({ now: NOW, procs: [proc(20, 1, 'claude')], sessions });
		expect(s.sessions[0].join).toEqual({ kind: 'tmux', target: 'main:2.0' });
		const unsafe = buildSnapshot({
			now: NOW,
			procs: [proc(20, 1, 'claude')],
			sessions: [{ ...sessions[0], tmuxReported: 'a; b' }]
		});
		expect(unsafe.sessions[0].join.kind).toBe('resume');
	});

	it('does not count a zombie claude as live', () => {
		const s = buildSnapshot({
			now: NOW,
			procs: [proc(1, 0, 'claude', { stat: 'Z' })],
			sessions: [file(1)]
		});
		expect(s.sessions).toEqual([]);
	});
});

describe('programs', () => {
	it('are the descendants of each session, redacted and shortened', () => {
		const row = fixtureSnapshot().sessions.find((r) => r.pid === 602)!;
		expect(row.programs.map((p) => [p.pid, p.depth, p.name, p.state])).toEqual([
			[603, 1, 'node', 'sleeping'],
			[604, 1, 'npm', 'sleeping'],
			[605, 2, 'node', 'running'],
			[606, 1, 'sleep', 'sleeping'],
			[607, 1, '<img', 'sleeping'],
			[608, 1, '(defunct)', 'zombie']
		]);
		expect(row.programs[0].command).toBe('node /Users/me/mcp/server.js --token *** --port 8080');
		expect(row.programs[4].command).toBe('<img src=x onerror=alert(1)> --password ***');
		expect(row.programs[3].ageSec).toBe(2 * 86400 + 3 * 3600);
		expect(row.programCount).toBe(6);
	});

	it('never include the secrets of their command lines, in the whole snapshot', () => {
		const json = JSON.stringify(fixtureSnapshot());
		for (const secret of [
			'abc123secret',
			'hunter2',
			'topsecret',
			'ghp_abcdefghijklmnop',
			'sk-ant-api03',
			'ANTHROPIC_API_KEY'
		])
			expect(json, secret).not.toContain(secret);
		const env = fixtureSnapshot()
			.sessions.find((r) => r.pid === 1002)!
			.programs.find((p) => p.pid === 1004)!;
		expect(env.command).toBe('env API_KEY=*** GITHUB_TOKEN=*** python3 job.py');
	});

	it('are at most 160 characters a command line', () => {
		const s = buildSnapshot({
			now: NOW,
			procs: [proc(1, 0, 'claude'), proc(2, 1, `node ${'x'.repeat(1000)}`)],
			sessions: [file(1)]
		});
		expect(s.sessions[0].programs[0].command.length).toBeLessThanOrEqual(160);
	});

	it('leave another live session below a session as its own row, not a program of the parent', () => {
		const procs = [
			proc(1, 0, 'claude'),
			proc(2, 1, 'node worker.js'),
			proc(3, 2, 'claude'),
			proc(4, 3, 'sleep 5')
		];
		const s = buildSnapshot({ now: NOW, procs, sessions: [file(1), file(3)] });
		expect(s.sessions.find((r) => r.pid === 1)!.programs.map((p) => p.pid)).toEqual([2]);
		expect(s.sessions.find((r) => r.pid === 3)!.programs.map((p) => p.pid)).toEqual([4]);
	});

	it('are capped, and the snapshot says so', () => {
		const procs = [proc(1, 0, 'claude')];
		for (let i = 0; i < 500; i++) procs.push(proc(100 + i, 1, `sleep ${i}`));
		const s = buildSnapshot({ now: NOW, procs, sessions: [file(1)] });
		expect(s.sessions[0].programs).toHaveLength(MAX_PROGRAMS_PER_SESSION);
		expect(s.sessions[0].programCount).toBe(500);
		expect(s.sessions[0].programsHidden).toBe(500 - MAX_PROGRAMS_PER_SESSION);
		expect(s.totals.programs).toBe(500);
		expect(s.notes.some((n) => /more programs/.test(n.text))).toBe(true);
	});

	it('leave sessions capped too', () => {
		const many: MonitorProc[] = [];
		const sessions: SessionFile[] = [];
		for (let i = 1; i <= 300; i++) {
			many.push(proc(i, 0, 'claude'));
			sessions.push(file(i));
		}
		const big = buildSnapshot({ now: NOW, procs: many, sessions });
		expect(big.sessions).toHaveLength(200);
		expect(big.totals.sessions).toBe(300);
		expect(big.notes.some((n) => /100 more sessions/.test(n.text))).toBe(true);
	});
});

describe('top processes', () => {
	it('are the busiest by CPU and by memory, masked, each with the session it runs under', () => {
		const snap = fixtureSnapshot();
		const byPid = new Map(snap.top.map((p) => [p.pid, p]));
		// node --test (605) is the busiest by CPU, the first claude (502) holds the most memory.
		expect([...snap.top].sort((a, b) => b.cpu - a.cpu)[0].pid).toBe(605);
		expect([...snap.top].sort((a, b) => b.rssKb - a.rssKb)[0].pid).toBe(502);
		expect(byPid.get(605)!.sessionPid).toBe(602);
		expect(byPid.get(502)!.sessionPid).toBe(502);
		expect(byPid.get(1)?.sessionPid ?? null).toBeNull();
		// No zombie, and no secret.
		expect(byPid.has(608)).toBe(false);
		expect(JSON.stringify(snap.top)).not.toMatch(/abc123secret|hunter2|topsecret|ghp_/);
		expect(snap.totals.processes).toBeGreaterThan(snap.top.length - 1);
	});

	it('keep at most TOP_PROCESSES by each measure', () => {
		const procs = Array.from({ length: 100 }, (_, i) =>
			proc(1000 + i, 1, `job ${i}`, { cpu: i, rssKb: 100 - i })
		);
		const snap = buildSnapshot({ now: NOW, procs, sessions: [] });
		expect(snap.top.length).toBe(TOP_PROCESSES * 2);
		expect(snap.totals.processes).toBe(100);
	});
});

describe('agents', () => {
	it('are worker windows by the fm- prefix, with the task id and the claude process in the pane', () => {
		const agents = fixtureSnapshot().agents;
		expect(agents.map((a) => a.taskId)).toEqual([
			'|~|weird|~|name',
			'idle-task',
			'old-task',
			'two-panes',
			'unsafe',
			'wheelhouse-monitor-plugin'
		]);
		const a = agents.find((x) => x.taskId === 'wheelhouse-monitor-plugin')!;
		expect(a).toMatchObject({
			secondMate: true,
			state: 'running',
			alive: true,
			target: 'main:1',
			ageSec: 4200,
			idleSec: 5,
			join: { kind: 'tmux', target: 'main:1' }
		});
		expect(a.claude.map((c) => [c.pid, c.sessionId, c.hasSession])).toEqual([
			[602, '22222222-2222-4222-8222-222222222222', true]
		]);
	});

	it('tell a dead window, a live window with no claude, and several panes apart', () => {
		const by = Object.fromEntries(fixtureSnapshot().agents.map((a) => [a.taskId, a]));
		expect(by['old-task']).toMatchObject({ state: 'dead', alive: false });
		expect(by['idle-task']).toMatchObject({ state: 'no-claude', alive: true });
		expect(by['two-panes'].claude.map((c) => [c.pid, c.hasSession])).toEqual([
			[902, true],
			[912, false]
		]);
		expect(by['two-panes'].cpu).toBeCloseTo(1.2);
		expect(by['two-panes'].rssKb).toBe(500000);
		expect(by.unsafe.join.kind).toBe('none');
	});

	it('are not windows without the fm- prefix, or with nothing after it', () => {
		const s = buildSnapshot({
			now: NOW,
			procs: [proc(5, 1, '-zsh')],
			sessions: [],
			windows: [window('@1', 'firstmate'), window('@2', 'fm-'), window('@3', 'fm-x')]
		});
		expect(s.agents.map((a) => a.taskId)).toEqual(['x']);
	});

	it('still come from the windows when the panes call failed (the active pane stands in)', () => {
		const a = fixtureSnapshot({ panes: null }).agents.find(
			(x) => x.taskId === 'wheelhouse-monitor-plugin'
		)!;
		expect(a.state).toBe('running');
	});

	it('are none without tmux data, and sessions still show with resume joins', () => {
		const s = fixtureSnapshot({ windows: null, panes: null });
		expect(s.agents).toEqual([]);
		expect(s.sessions.find((r) => r.pid === 502)?.tmux?.target).toBe('main:0.0');
		expect(s.sessions.find((r) => r.pid === 952)?.join.kind).toBe('resume');
	});
});

describe('second mates', () => {
	it('are the fm- windows whose task Firstmate records as a second mate, and their own Claude session', () => {
		const s = fixtureSnapshot();
		expect(s.agents.filter((a) => a.secondMate).map((a) => a.taskId)).toEqual([
			'wheelhouse-monitor-plugin'
		]);
		expect(s.sessions.filter((r) => r.secondMate).map((r) => r.pid)).toEqual([602]);
		// A mate's window keeps its Join and its worker-style fields.
		const mate = s.agents.find((a) => a.secondMate)!;
		expect(mate.join).toEqual({ kind: 'tmux', target: 'main:1' });
		expect(s.sessions.find((r) => r.pid === 602)!.join).toEqual({ kind: 'tmux', target: 'main:1' });
		// The other worker sessions, in or out of tmux, are not.
		expect(s.sessions.filter((r) => !r.secondMate).map((r) => r.pid)).toEqual([
			502, 1002, 902, 952
		]);
	});

	it('are none when Firstmate has no record (the default), however the window is named', () => {
		const s = fixtureSnapshot({ secondMates: undefined });
		expect(s.agents.some((a) => a.secondMate)).toBe(false);
		expect(s.sessions.some((r) => r.secondMate)).toBe(false);
	});

	it('are matched by the whole task id, not a prefix of it, and never for a window outside fm-', () => {
		const s = fixtureSnapshot({ secondMates: new Set(['wheelhouse', 'firstmate', 'two']) });
		expect(s.agents.some((a) => a.secondMate)).toBe(false);
		expect(s.sessions.some((r) => r.secondMate)).toBe(false);
	});

	it('mark a window with no Claude too (a second mate that is not running claude)', () => {
		const s = fixtureSnapshot({ secondMates: new Set(['idle-task', 'old-task']) });
		expect(s.agents.filter((a) => a.secondMate).map((a) => [a.taskId, a.state])).toEqual([
			['idle-task', 'no-claude'],
			['old-task', 'dead']
		]);
	});
});

describe('the snapshot', () => {
	it('is plain JSON', () => {
		const s = fixtureSnapshot();
		expect(JSON.parse(JSON.stringify(s))).toEqual(s);
		expect(fixtureSessions()).toHaveLength(7);
	});
});
