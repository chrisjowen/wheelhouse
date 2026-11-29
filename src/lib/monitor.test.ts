import { describe, expect, it } from 'vitest';
import {
	TARGET_RE,
	argsOf,
	cpuLabel,
	isLongRunning,
	isSafeCwd,
	isSafeSessionId,
	isSafeTarget,
	joinCommand,
	resumeCommand,
	shellQuote,
	shortAge,
	tmuxAttachCommand,
	utcMoment
} from './monitor';

describe('join targets', () => {
	it('allows exactly the safe characters', () => {
		expect(TARGET_RE.source).toBe('^[A-Za-z0-9_.:@%+-]+$');
		for (const t of ['main:1', 'fm-task:3', 'work_1.a:@12', 'a+b:%3', 'x@y:z'])
			expect(isSafeTarget(t)).toBe(true);
	});

	it('refuses anything else, and anything that could be an option', () => {
		const bad = [
			'',
			' ',
			'a b',
			"a'b",
			'a;b',
			'a&&b',
			'a|b',
			'$(id)',
			'`id`',
			'a\nb',
			'a\u0000b',
			'a"b',
			'a\\b',
			'a/b',
			'é:1',
			'-t',
			'--x',
			'x'.repeat(201),
			'main:1\n',
			null,
			undefined,
			5,
			{}
		];
		for (const t of bad) expect(isSafeTarget(t), JSON.stringify(t)).toBe(false);
	});
});

describe('join commands', () => {
	it('quotes a word in single quotes and escapes embedded quotes', () => {
		expect(shellQuote('abc')).toBe("'abc'");
		expect(shellQuote("it's")).toBe(`'it'\\''s'`);
		expect(shellQuote('$(x) `y` ; z')).toBe("'$(x) `y` ; z'");
	});

	it('is exactly tmux attach -t with the target quoted', () => {
		expect(tmuxAttachCommand('main:3')).toBe("tmux attach -t 'main:3'");
		expect(tmuxAttachCommand('a b:1')).toBeNull();
		expect(tmuxAttachCommand(undefined)).toBeNull();
	});

	it('resumes with claude --resume from the session folder', () => {
		const id = '55555555-5555-4555-8555-555555555555';
		expect(resumeCommand(id, '/Users/me/proj')).toEqual({
			command: `cd '/Users/me/proj' && claude --resume ${id}`,
			fromFolder: true
		});
		expect(resumeCommand(id, "/Users/me/it's here")).toEqual({
			command: `cd '/Users/me/it'\\''s here' && claude --resume ${id}`,
			fromFolder: true
		});
		for (const cwd of ['', 'relative/dir', '/a\nb'])
			expect(resumeCommand(id, cwd)).toEqual({
				command: `claude --resume ${id}`,
				fromFolder: false
			});
	});

	it('refuses a session id that could carry shell syntax', () => {
		for (const id of ['', 'a b', 'a;rm -rf /', '$(id)', 'a\nb', 'x'.repeat(101), null]) {
			expect(isSafeSessionId(id)).toBe(false);
			expect(resumeCommand(id, '/x')).toBeNull();
		}
		expect(isSafeSessionId('abc_DEF-123')).toBe(true);
	});

	it('wants folders absolute and on one line', () => {
		expect(isSafeCwd('/Users/me')).toBe(true);
		expect(isSafeCwd('Users/me')).toBe(false);
		expect(isSafeCwd('/a\tb')).toBe(false);
		expect(isSafeCwd(`/${'a'.repeat(600)}`)).toBe(false);
	});

	it('builds from the join the server described, and checks it again', () => {
		expect(joinCommand({ kind: 'tmux', target: 'main:1' })?.command).toBe(
			"tmux attach -t 'main:1'"
		);
		expect(joinCommand({ kind: 'tmux', target: 'main:1; rm -rf ~' })).toBeNull();
		expect(joinCommand({ kind: 'resume', sessionId: 'abc-1', cwd: '/x' })?.command).toBe(
			"cd '/x' && claude --resume abc-1"
		);
		expect(joinCommand({ kind: 'resume', sessionId: 'a b', cwd: '/x' })).toBeNull();
		expect(joinCommand({ kind: 'none', reason: 'x' })).toBeNull();
		expect(joinCommand(null)).toBeNull();
		expect(joinCommand('main:1')).toBeNull();
	});
});

describe('how a snapshot reads', () => {
	it('shortens ages', () => {
		expect(shortAge(5)).toBe('5s');
		expect(shortAge(12 * 60)).toBe('12m');
		expect(shortAge(3 * 3600 + 5 * 60)).toBe('3h 05m');
		expect(shortAge(2 * 86400 + 4 * 3600)).toBe('2d 4h');
		for (const bad of [null, undefined, -1, NaN]) expect(shortAge(bad)).toBe('–');
	});

	it('says moments in UTC, CPU with a percent, arguments after the program', () => {
		expect(utcMoment(Date.parse('2026-11-28T10:50:01Z'))).toBe('2026-11-28 10:50:01Z');
		expect(utcMoment(null)).toBe('');
		expect(cpuLabel(12.5)).toBe('12.5%');
		expect(cpuLabel(undefined)).toBe('–');
		expect(argsOf('node server.js --port 80')).toBe('server.js --port 80');
		expect(argsOf('claude')).toBe('');
	});

	it('flags a program that has run longer than the threshold', () => {
		expect(isLongRunning(3600, 60)).toBe(true);
		expect(isLongRunning(3599, 60)).toBe(false);
		expect(isLongRunning(301, 5)).toBe(true);
	});
});
