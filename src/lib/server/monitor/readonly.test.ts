import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The Monitor only looks. These read the code itself, so a change that makes
 * it write, signal, run a shell, reach the network or build HTML from process
 * text fails here before it is reviewed.
 */

const lib = path.resolve(import.meta.dirname, '..', '..');
const source = (dir: string, match: RegExp) =>
	readdirSync(dir)
		.filter((n) => match.test(n) && !/\.test\.|testing\.ts$/.test(n))
		.map((n) => ({ name: n, text: readFileSync(path.join(dir, n), 'utf8') }));

const server = source(import.meta.dirname, /\.ts$/);
const page = source(path.join(lib, 'components', 'wh', 'monitor'), /\.svelte$/);

describe('the Monitor is read-only', () => {
	it('has the files it is expected to have', () => {
		expect(server.map((f) => f.name).sort()).toEqual([
			'collect.ts',
			'parse.ts',
			'redact.ts',
			'service.ts',
			'snapshot.ts'
		]);
		expect(page.map((f) => f.name).sort()).toEqual([
			'JoinCopy.svelte',
			'MonitorPanel.svelte',
			'ProgramList.svelte',
			'TopProcesses.svelte'
		]);
	});

	it('never writes, removes, signals, shells out or reaches the network on the server', () => {
		const forbidden =
			/\b(?:writeFile|appendFile|unlink|rmdir|rename|mkdir|copyFile|ftruncate|chmod|child_process|execSync|execFile|fetch|WebSocket|node:https?|node:net|node:dgram)\b|\b(?:spawn|rm)\(|\.kill\(|process\.kill/;
		for (const f of server) expect(f.text, f.name).not.toMatch(forbidden);
	});

	it('only ever asks ps for the process list and tmux to list', () => {
		const collect = server.find((f) => f.name === 'collect.ts')!.text;
		const programs = [...collect.matchAll(/deps\.run\(\s*'([^']+)'/g)].map((m) => m[1]);
		expect(programs).toEqual(['ps']);
		const tmux = [...collect.matchAll(/runTmux\(deps, \['([^']+)'/g)].map((m) => m[1]);
		expect(tmux.sort()).toEqual(['list-panes', 'list-windows']);
		expect(collect).not.toMatch(/send-keys|attach|kill-|new-(session|window)|capture-pane/);
	});

	it('never reads a process’s environment', () => {
		const parse = server.find((f) => f.name === 'parse.ts')!.text;
		expect(parse).toContain("'pid=,ppid=,stat=,etime=,%cpu=,rss=,command='");
		for (const f of server)
			expect(f.text, f.name).not.toMatch(/\beww\b|\/proc\/\$?\{?[^'"`]*environ/);
	});

	it('only reads on the page: one GET, no HTML built from process text, nothing run', () => {
		for (const f of page) {
			expect(f.text, f.name).not.toMatch(
				/\{@html|innerHTML|outerHTML|insertAdjacentHTML|eval\(|new Function/
			);
			expect(f.text, f.name).not.toMatch(/method:|XMLHttpRequest|WebSocket|sendBeacon/);
		}
		const fetches = page.flatMap((f) => [...f.text.matchAll(/fetch\(([^)]*)\)/g)].map((m) => m[1]));
		expect(fetches).toEqual(["'/api/soundings/monitor'"]);
	});
});
