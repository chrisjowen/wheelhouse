import { describe, expect, it } from 'vitest';
import {
	MAX_COMMAND,
	cleanText,
	executableName,
	redactCommand,
	shortCommand,
	truncate
} from './redact';

describe('cleanText', () => {
	it('removes control, direction and zero-width characters and collapses space', () => {
		expect(cleanText('a\u001b[31m\tb\u202ec\u200bd\n e')).toBe('a [31m b c d e');
		expect(cleanText(42)).toBe('42');
		expect(cleanText({ x: 1 })).toBe('');
		expect(cleanText(null)).toBe('');
		expect(cleanText('x'.repeat(500), 10)).toBe(`${'x'.repeat(9)}…`);
	});

	it('never splits a surrogate pair when it cuts', () => {
		const out = truncate('😀'.repeat(10), 4);
		expect(out.endsWith('…')).toBe(true);
		expect(out).not.toMatch(/[\ud800-\udbff]…$/);
		expect(truncate('short', 10)).toBe('short');
	});
});

describe('redactCommand', () => {
	it('removes --settings JSON blobs whole, including nested braces and quotes', () => {
		const cmd =
			'claude --settings {"env":{"ANTHROPIC_API_KEY":"sk-ant-x"},"note":"a } brace \\" quote"} --resume abc-123';
		expect(redactCommand(cmd)).toBe('claude --settings <redacted> --resume abc-123');
		expect(redactCommand('claude --settings={"a":1} --verbose')).toBe(
			'claude --settings <redacted> --verbose'
		);
		expect(redactCommand('claude --settings \'{"a": 1}\' x')).toBe(
			'claude --settings <redacted> x'
		);
	});

	it('runs a --settings blob that ps cut short to the end of the line', () => {
		expect(redactCommand('claude --resume a --settings {"env":{"K":"v')).toBe(
			'claude --resume a --settings <redacted>'
		);
	});

	it('masks values after token, secret, password, key, authorization and bearer', () => {
		expect(redactCommand('node s.js --token abc123 --port 80')).toBe(
			'node s.js --token *** --port 80'
		);
		expect(redactCommand('tool --password=hunter2 run')).toBe('tool --password=*** run');
		expect(redactCommand('tool --api-key abc --other')).toBe('tool --api-key *** --other');
		expect(redactCommand('tool --client-secret "a b" next')).toBe('tool --client-secret *** next');
		expect(redactCommand('tool password hunter2')).toBe('tool password ***');
		expect(redactCommand('tool token: abc')).toBe('tool token: ***');
		expect(redactCommand('curl -H Authorization: Bearer abc123def https://x.test')).toBe(
			'curl -H Authorization: *** https://x.test'
		);
		expect(redactCommand('curl --oauth2-bearer abcdefgh https://x.test')).toBe(
			'curl --oauth2-bearer *** https://x.test'
		);
		expect(redactCommand('x Bearer abcdefghij y')).toBe('x Bearer *** y');
	});

	it('masks passwords given to curl, mysql, sshpass and openssl, and flags that say pass', () => {
		expect(redactCommand('curl -u alice:hunter2 https://x.test')).toBe(
			'curl -u alice:*** https://x.test'
		);
		expect(redactCommand('curl --user=alice:hunter2 https://x.test')).toBe(
			'curl --user=alice:*** https://x.test'
		);
		expect(redactCommand('mysql -uroot -phunter2 shop')).toBe('mysql -uroot -p*** shop');
		expect(redactCommand('sshpass -p hunter2 ssh host')).toBe('sshpass -p *** ssh host');
		expect(redactCommand('openssl enc -aes256 -k hunter2 -in a')).toBe(
			'openssl enc -aes256 -k *** -in a'
		);
		expect(redactCommand('node server.js --db-pass hunter2')).toBe('node server.js --db-pass ***');
		expect(redactCommand('tool --passphrase=hunter2')).toBe('tool --passphrase=***');
		// -p is a port for most programs, and stays.
		expect(redactCommand('ssh -p 2222 host')).toBe('ssh -p 2222 host');
	});

	it('does not let a flag that names a secret swallow the next flag', () => {
		expect(redactCommand('tool --api-key --verbose')).toBe('tool --api-key --verbose');
	});

	it('never shows environment-style assignments', () => {
		expect(redactCommand('env API_KEY=topsecret HOME=/Users/me python3 job.py')).toBe(
			'env API_KEY=*** HOME=*** python3 job.py'
		);
		expect(redactCommand('FOO="a b" run')).toBe('FOO=*** run');
	});

	it('masks credentials in URLs and well-known token shapes', () => {
		expect(redactCommand('git clone https://user:pw@github.com/a/b')).toBe(
			'git clone https://***@github.com/a/b'
		);
		expect(redactCommand('x ghp_abcdefghijklmnopqrstuvwxyz0123 y')).toBe('x *** y');
		expect(redactCommand('x sk-ant-api03-abcdefghijklmnopqrstuvwx y')).toBe('x *** y');
		expect(redactCommand('x xoxb-1234567890-abcdef y')).toBe('x *** y');
		expect(redactCommand('x AKIAABCDEFGHIJKLMNOP y')).toBe('x *** y');
		expect(redactCommand('x eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4 y')).toBe(
			'x *** y'
		);
	});

	it('passes ordinary commands through unchanged', () => {
		for (const c of [
			'claude',
			'npm test',
			'node --test tests/',
			'sleep 100000',
			'python3 -m http.server 8000',
			'ssh-agent -l'
		])
			expect(redactCommand(c)).toBe(c);
	});
});

describe('shortCommand', () => {
	it('redacts first, then caps at 160 characters', () => {
		const out = shortCommand(`node server.js --token SECRETVALUE ${'a'.repeat(400)}`);
		expect(out.length).toBeLessThanOrEqual(MAX_COMMAND);
		expect(out.endsWith('…')).toBe(true);
		expect(out).not.toMatch(/SECRETVALUE/);
		// A secret straddling the cut is masked before the cut, not shown in part.
		expect(shortCommand(`${'a '.repeat(76)}--token SUPERSECRETTOKEN rest`)).not.toMatch(/SUPER/);
	});

	it('is bounded for hostile input', () => {
		const started = Date.now();
		shortCommand(`${'--token '.repeat(5000)}x`);
		shortCommand('{'.repeat(50000));
		shortCommand(`--settings ${'{"a":'.repeat(5000)}`);
		expect(Date.now() - started).toBeLessThan(2000);
	});
});

describe('executableName', () => {
	it('is the last segment of the first word', () => {
		expect(executableName('/usr/local/bin/node server.js')).toBe('node');
		expect(executableName('-zsh')).toBe('-zsh');
		expect(executableName('')).toBe('?');
	});
});
