import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/** The bundled Skills plugin's server code (plugins/skills/wheelhouse/server/). */

const SERVER = path.resolve('plugins/skills/wheelhouse/server');
const load = async <T>(file: string) =>
	(await import(pathToFileURL(path.join(SERVER, file)).href)) as T;

/* eslint-disable @typescript-eslint/no-explicit-any */
let catalogue: any;
let transcripts: any;
let plugin: any;

let dir: string;
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const skill = (root: string, name: string, description: string) =>
	write(
		path.join(root, name, 'SKILL.md'),
		`---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`
	);
const line = (r: object) => `${JSON.stringify(r)}\n`;
const at = (m: number) => new Date(Date.UTC(2026, 11, 14, 10, m)).toISOString();
const call = (m: number, name: string, input: object) =>
	line({
		type: 'assistant',
		timestamp: at(m),
		message: { content: [{ type: 'tool_use', id: `t${m}`, name, input }] }
	});

beforeAll(async () => {
	catalogue = await load('catalogue.js');
	transcripts = await load('transcripts.js');
	plugin = await load('index.js');
	dir = mkdtempSync(path.join(tmpdir(), 'wh-skills-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('the skill catalogue', () => {
	it('reads front matter, folded descriptions included', () => {
		expect(
			catalogue.frontMatter(
				'---\nname: tdd\ndescription: >\n  Red, green,\n  refactor.\nuser-invocable: false\n---\nBody'
			)
		).toEqual({ name: 'tdd', description: 'Red, green, refactor.', 'user-invocable': 'false' });
		expect(catalogue.frontMatter('# No front matter')).toBeNull();
	});

	it('lists every skill where each harness keeps them, one entry per name', async () => {
		const home = path.join(dir, 'cat-home');
		const fm = path.join(dir, 'cat-firstmate');
		const env = { HOME: home };
		skill(path.join(fm, '.agents', 'skills'), 'afk', 'Run the fleet while the captain is away.');
		skill(path.join(home, '.claude', 'skills'), 'tdd', '"Red, green, refactor."');
		skill(path.join(home, '.agents', 'skills'), 'tdd', 'Red, green, refactor.');
		skill(path.join(home, '.claude', 'skills'), 'wheelhouse-preview', 'Show the captain work.');
		write(
			path.join(home, '.claude', 'skills', 'wheelhouse-preview', '.wheelhouse-managed.json'),
			'{}'
		);
		skill(path.join(dir, 'cat-lumen', '.claude', 'skills'), 'lumen-release', 'Cut a release.');
		const cache = path.join(home, '.claude', 'plugins', 'cache', 'm');
		skill(path.join(cache, 'superpowers', '5.1.0', 'skills'), 'brainstorming', 'Think first.');
		skill(path.join(cache, 'docket', '0.4.0', 'skills'), 'docket-sync', 'Sync the docket.');
		write(
			path.join(home, '.claude', 'plugins', 'installed_plugins.json'),
			JSON.stringify({
				plugins: {
					'superpowers@m': [
						{ scope: 'user', installPath: path.join(cache, 'superpowers', '5.1.0') }
					],
					'docket@m': [{ scope: 'user', installPath: path.join(cache, 'docket', '0.4.0') }]
				}
			})
		);
		write(
			path.join(home, '.claude', 'settings.json'),
			JSON.stringify({ enabledPlugins: { 'superpowers@m': true, 'docket@m': false } })
		);

		const list = await catalogue.catalogue({
			firstmateDir: fm,
			projects: [{ id: 'lumen', path: path.join(dir, 'cat-lumen') }],
			env
		});
		expect(list.map((s: any) => [s.name, s.source, s.harnesses, s.pluginOn])).toEqual([
			['afk', 'firstmate', ['claude', 'codex', 'pi', 'opencode'], null],
			['wheelhouse-preview', 'wheelhouse', ['claude'], null],
			['tdd', 'yours', ['claude', 'codex', 'pi', 'opencode'], null],
			['lumen-release', 'project', ['claude'], null],
			['docket:docket-sync', 'plugin', ['claude'], false],
			['superpowers:brainstorming', 'plugin', ['claude'], true]
		]);
		const tdd = list.find((s: any) => s.name === 'tdd');
		expect(tdd.description).toBe('Red, green, refactor.');
		expect(tdd.places).toHaveLength(2);
	});
});

describe('uses in a Claude Code transcript', () => {
	it('counts a skill call, a typed /name and a SKILL.md read, and nothing else', () => {
		const rec = (r: object) => transcripts.usesIn({ timestamp: at(1), ...r });
		const tool = (name: string, input: object) => ({
			type: 'assistant',
			message: { content: [{ type: 'tool_use', name, input }] }
		});
		expect(rec(tool('Skill', { skill: 'superpowers:tdd' }))).toMatchObject([
			{ skill: 'superpowers:tdd', via: 'invoked', agent: null }
		]);
		expect(
			rec(
				tool('Read', {
					file_path: '/h/.claude/plugins/cache/m/superpowers/5.1.0/skills/brainstorming/SKILL.md'
				})
			)
		).toMatchObject([{ skill: 'superpowers:brainstorming', via: 'read' }]);
		expect(
			rec(tool('Bash', { command: 'cat ~/.agents/skills/handoff/SKILL.md | head' }))
		).toMatchObject([{ skill: 'handoff', via: 'read' }]);
		expect(
			rec({ type: 'user', message: { content: '<command-name>/research</command-name>' } })
		).toMatchObject([{ skill: 'research', via: 'typed' }]);
		// Claude Code's own line after a skill loads, and a tool's output, are not uses.
		expect(
			rec({
				type: 'user',
				isMeta: true,
				message: { content: '<command-name>/research</command-name>' }
			})
		).toEqual([]);
		expect(
			rec({
				type: 'user',
				message: { content: [{ type: 'tool_result', content: 'skills/tdd/SKILL.md' }] }
			})
		).toEqual([]);
		expect(rec(tool('Read', { file_path: '/repo/README.md' }))).toEqual([]);
	});

	it('reads Firstmate’s sessions with their helpers, and reads on as they grow', async () => {
		const projects = path.join(dir, 'projects');
		const home = path.join(dir, 'firstmate-home');
		mkdirSync(home, { recursive: true });
		const folder = path.join(projects, transcripts.folderName(home));
		const mine = path.join(folder, 's1.jsonl');
		write(
			mine,
			line({ type: 'user', timestamp: at(0), message: { content: 'Good morning' } }) +
				call(1, 'Skill', { skill: 'tdd' }) +
				call(2, 'Read', { file_path: '/x/skills/research/SKILL.md' })
		);
		write(
			path.join(folder, 's1', 'subagents', 'agent-a1.jsonl'),
			call(3, 'Skill', { skill: 'grilling' })
		);
		write(
			path.join(folder, 's1', 'subagents', 'agent-a1.meta.json'),
			JSON.stringify({ agentType: 'Explore', description: 'Find the styles' })
		);

		expect(await transcripts.folderSessions(projects, home, 0, Date.now())).toEqual([mine]);
		const [a, b] = await Promise.all([
			transcripts.sessionUses(mine),
			transcripts.sessionUses(mine)
		]);
		expect(a.uses.map((u: any) => [u.skill, u.via, u.agent])).toEqual([
			['tdd', 'invoked', null],
			['research', 'read', null],
			['grilling', 'invoked', 'a1']
		]);
		expect(b.uses).toHaveLength(3);
		expect(a.agents).toEqual({ a1: { type: 'Explore', description: 'Find the styles' } });

		appendFileSync(mine, call(5, 'Skill', { skill: 'handoff' }));
		expect((await transcripts.sessionUses(mine)).uses.map((u: any) => u.skill)).toEqual([
			'tdd',
			'research',
			'handoff',
			'grilling'
		]);
	});
});

describe('a task’s Skills tab', () => {
	it('takes each agent’s uses from the task’s crew structure, on its status steps', async () => {
		const t0 = Date.UTC(2026, 11, 14, 10, 0);
		const use = (skill: string, via: string, m: number) => ({ skill, via, at: t0 + m * 60_000 });
		const task = { id: 'lumen-dark', projectId: 'lumen', title: 'Dark mode', kind: 'ship' };
		const files: Record<string, string> = {
			'state/lumen-dark.meta': `harness=claude\nkind=scout\nspawn_gen=s${t0 / 1000}.1\n`,
			'state/lumen-dark.status': `working [at=${t0 / 1000 + 120}]: setup done\n`
		};
		const home = path.join(dir, 'tab-home');
		skill(path.join(home, '.claude', 'skills'), 'tdd', 'Red, green, refactor.');
		vi.stubEnv('HOME', home);
		vi.stubEnv('CLAUDE_CONFIG_DIR', '');
		const asked: string[] = [];
		const ctx = {
			task,
			tasks: [task],
			projects: [],
			settings: { notScout: ['tdd'] },
			readFile: async (rel: string) => files[rel] ?? null,
			exec: async () => ({ ok: false, reason: 'no home here', stdout: '', stderr: '' }),
			crewStructure: async (id: string) => {
				asked.push(id);
				return {
					available: true,
					source: 'a test',
					observedAt: null,
					value: {
						fold: {
							agents: [
								{
									id: 'main',
									name: 'Worker',
									type: null,
									skills: [use('research', 'invoked', 1)],
									steps: []
								},
								{
									id: 'a1',
									name: 'Find the styles',
									type: 'Explore',
									skills: [],
									steps: [{ id: 'run', skills: [use('tdd', 'read', 3)] }]
								}
							]
						}
					}
				};
			}
		};
		const r = await plugin.default.providers[1].fetch(ctx);
		vi.unstubAllEnvs();
		expect(asked).toEqual(['lumen-dark']);
		expect(r.value.role).toEqual({ id: 'scout', name: 'Worker · scout' });
		// tdd is a skill here, held back from scouts; research is not on this computer.
		expect(r.value.uses).toEqual([
			{
				at: t0 + 60_000,
				skill: 'research',
				via: 'invoked',
				agent: 'main',
				step: -1,
				given: false,
				known: false
			},
			{
				at: t0 + 180_000,
				skill: 'tdd',
				via: 'read',
				agent: 'a1',
				step: 0,
				given: false,
				known: true
			}
		]);
		expect(r.value.usedNotGiven).toEqual(['research', 'tdd']);
		expect(r.value.agents.map((a: any) => [a.id, a.label, a.description])).toEqual([
			['main', 'Worker', null],
			['a1', 'Explore', 'Find the styles']
		]);
	});
});

describe('a task’s steps and roles', () => {
	it('takes steps from status lines, not notes, and places a moment in one', () => {
		const steps = plugin.statusSteps(
			'working [at=1797000000]: setup done\nnote [at=1797000100]: preview http://x\ndone [at=1797000600]: PR https://x/1\nnot a line'
		);
		expect(steps).toEqual([
			{ at: 1797000000000, state: 'working', label: 'setup done' },
			{ at: 1797000600000, state: 'done', label: 'PR https://x/1' }
		]);
		expect(plugin.stepAt(steps, 1796999999000)).toBe(-1);
		expect(plugin.stepAt(steps, 1797000300000)).toBe(0);
		expect(plugin.stepAt(steps, 1797000600000)).toBe(1);
	});

	it('reads each role’s held-back skills from its settings', () => {
		expect(plugin.readSettings({ off: ['a'], notScout: ['b', 3, ' '] })).toEqual({
			off: ['a'],
			not: { firstmate: [], secondmate: [], ship: [], scout: ['b'] }
		});
		expect([plugin.roleOf('scout'), plugin.roleOf(null), plugin.roleOf('secondmate')]).toEqual([
			'scout',
			'ship',
			'secondmate'
		]);
	});
});
