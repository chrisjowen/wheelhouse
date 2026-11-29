import { describe, expect, it } from 'vitest';
import {
	PS_FORMAT,
	TMUX_SEP,
	parseEtime,
	parsePs,
	parseSessionFile,
	parseTmuxPanes,
	parseTmuxWindows
} from './parse';
import { SESSION_FILES, fixture } from './testing';

const session = (pid: number) => {
	const parsed = parseSessionFile(SESSION_FILES[`${pid}.json`], `${pid}.json`);
	if (!('session' in parsed)) throw new Error(parsed.error);
	return parsed.session;
};

describe('ps', () => {
	it('reads every elapsed-time shape', () => {
		expect(parseEtime('00:05')).toBe(5);
		expect(parseEtime('12:34')).toBe(754);
		expect(parseEtime('01:02:03')).toBe(3723);
		expect(parseEtime('2-03:00:00')).toBe(2 * 86400 + 3 * 3600);
		expect(parseEtime(' 10-04:00:00 ')).toBe(10 * 86400 + 4 * 3600);
		for (const bad of ['', 'abc', '5', '1:2', '1-2', '--:--', null])
			expect(parseEtime(bad)).toBeNull();
	});

	it('reads the fixture and counts the line it cannot read', () => {
		const { procs, skipped } = parsePs(fixture('ps.txt'));
		expect(skipped).toBe(1);
		expect(procs).toHaveLength(24);
		expect(procs.find((p) => p.pid === 502)).toEqual({
			pid: 502,
			ppid: 501,
			stat: 'S+',
			ageSec: 5 * 3600 + 9,
			cpu: 12.5,
			rssKb: 523456,
			command: 'claude'
		});
		expect(procs.find((p) => p.pid === 602)!.command).toMatch(
			/^\/Users\/me\/\.local\/bin\/claude --dangerously-skip-permissions --settings \{/
		);
		expect(procs.find((p) => p.pid === 606)!.ageSec).toBe(2 * 86400 + 3 * 3600);
		expect(procs.find((p) => p.pid === 608)!.stat).toBe('Z');
	});

	it('accepts a decimal comma and ignores blank lines; the format names the columns it reads', () => {
		const { procs } = parsePs('\n  7  1 S 00:01 1,5 100 cmd a b\n\n');
		expect(procs[0].cpu).toBe(1.5);
		expect(procs[0].command).toBe('cmd a b');
		expect(PS_FORMAT).toBe('pid=,ppid=,stat=,etime=,%cpu=,rss=,command=');
	});
});

describe('session files', () => {
	it('reads the documented fields', () => {
		const s = session(602);
		expect(s.pid).toBe(602);
		expect(s.sessionId).toBe('22222222-2222-4222-8222-222222222222');
		expect(s.cwd).toBe('/Users/me/git/wheelhouse-monitor');
		expect(s.startedAtMs).toBe(Date.parse('2026-11-28T10:50:01Z'));
		expect(s.version).toBe('2.1.119');
		expect(s.kind).toBe('agent');
		expect(s.entrypoint).toBe('sdk-cli');
		expect(s.tmuxReported).toBe('main:1');
	});

	it('takes startedAt as milliseconds, seconds or a date string, and tmux as a string or null', () => {
		expect(typeof session(502).startedAtMs).toBe('number');
		expect(session(502).tmuxReported).toBe('main:0.0');
		expect(session(1002).startedAtMs).toBe(1795856401 * 1000);
		expect(session(1002).tmuxReported).toBeNull();
	});

	it('falls back to the file name for the pid and rejects the unreadable', () => {
		expect(parseSessionFile('{"sessionId":"x"}', '77.json')).toMatchObject({
			session: { pid: 77 }
		});
		expect(parseSessionFile('{ not json', '1.json')).toEqual({ error: 'not valid JSON' });
		expect(parseSessionFile('[1]', '1.json')).toEqual({ error: 'not a JSON object' });
		expect(parseSessionFile('{}', 'x.json')).toEqual({ error: 'no process id' });
		expect(parseSessionFile('{"pid":-4}', 'x.json')).toEqual({ error: 'no process id' });
		expect(parseSessionFile('null', '1.json')).toEqual({ error: 'not a JSON object' });
	});

	it('cleans and caps every field and trusts none', () => {
		const hostile = JSON.stringify({
			pid: 5,
			sessionId: `a${'b'.repeat(500)}`,
			cwd: '/x\u001b]0;pwned\u0007\n/y',
			version: { not: 'text' },
			kind: 7,
			entrypoint: null,
			startedAt: 'never',
			tmux: { session: 's\u202e', window: 2 }
		});
		const parsed = parseSessionFile(hostile, '5.json');
		if (!('session' in parsed)) throw new Error(parsed.error);
		const s = parsed.session;
		expect(s.sessionId.length).toBeLessThanOrEqual(100);
		// eslint-disable-next-line no-control-regex
		expect(s.cwd).not.toMatch(/[\u0000-\u001f]/);
		expect(s.version).toBe('');
		expect(s.kind).toBe('7');
		expect(s.startedAtMs).toBeNull();
		expect(s.tmuxReported).toBe('s:2');
	});
});

describe('tmux', () => {
	it('reads windows and keeps separators inside the last field', () => {
		const { windows, skipped } = parseTmuxWindows(fixture('tmux-windows.txt'));
		expect(skipped).toBe(1);
		expect(windows).toHaveLength(7);
		expect(windows.find((x) => x.id === '@2')).toEqual({
			session: 'main',
			index: 1,
			id: '@2',
			paneCount: 1,
			activityMs: 1795867195000,
			activePanePid: 601,
			activePaneDead: false,
			name: 'fm-wheelhouse-monitor-plugin'
		});
		expect(windows.find((x) => x.id === '@3')!.activePaneDead).toBe(true);
		expect(windows.find((x) => x.id === '@8')!.name).toBe(`fm-${TMUX_SEP}weird${TMUX_SEP}name`);
		expect(windows.find((x) => x.id === '@7')!.session).toBe('we ird');
	});

	it('reads every pane', () => {
		const { panes, skipped } = parseTmuxPanes(fixture('tmux-panes.txt'));
		expect(skipped).toBe(0);
		expect(panes).toHaveLength(7);
		expect(panes.find((p) => p.paneId === '%6')).toEqual({
			session: 'main',
			windowIndex: 4,
			windowId: '@5',
			paneId: '%6',
			pid: 911,
			dead: false,
			windowName: 'fm-two-panes'
		});
		expect(panes.find((p) => p.paneId === '%3')!.dead).toBe(true);
	});

	it('skips rows that are not rows instead of throwing', () => {
		expect(parseTmuxWindows('nonsense\n||\n')).toEqual({ windows: [], skipped: 2 });
		expect(
			parseTmuxPanes(`a${TMUX_SEP}x${TMUX_SEP}y${TMUX_SEP}z${TMUX_SEP}1${TMUX_SEP}0${TMUX_SEP}n`)
		).toEqual({ panes: [], skipped: 1 });
		expect(parseTmuxWindows('')).toEqual({ windows: [], skipped: 0 });
	});
});
