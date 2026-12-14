import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Project, TaskSummary } from '../../types';
import type { BridgeCard, SlotEntry } from '../../plugins/types';
import { EMPTY_CONFIG, type PluginConfig } from './config';
import {
	checkManifest,
	MAX_TIMEOUT_MS,
	PluginRegistry,
	SUPPORTED_API_VERSIONS,
	type RegistryHost
} from './registry';
import { PLUGIN_API_VERSION, type Provider, type WheelhousePlugin } from './types';

const project = (id: string, p: Partial<Project> = {}): Project => ({
	id,
	name: id,
	description: null,
	posture: null,
	registered: true,
	path: null,
	passage: null,
	...p
});
const task = (id: string, projectId: string, t: Partial<TaskSummary> = {}) =>
	({ id, projectId, title: `Task ${id}`, status: 'working', pr: null, ...t }) as TaskSummary;

const text = (s: string) => [{ block: 'text.v1', text: s }];
const ok = (value: unknown) => ({
	available: true as const,
	value,
	source: 'a test',
	observedAt: null
});

function plugin(o: Partial<WheelhousePlugin> & { id: string }): WheelhousePlugin {
	return {
		apiVersion: PLUGIN_API_VERSION,
		name: o.id,
		version: '1.0.0',
		enabledByDefault: true,
		providers: [],
		contributions: [],
		...o
	};
}

function host(
	o: Partial<RegistryHost> & {
		config?: () => Promise<{ config: PluginConfig; error: string | null }>;
	} = {}
): RegistryHost {
	return {
		fleet: () => ({
			projects: [project('alpha'), project('beta')],
			tasks: [task('a-1', 'alpha'), task('b-1', 'beta')]
		}),
		worktree: () => null,
		config: async () => ({ config: EMPTY_CONFIG, error: null }),
		...o
	};
}

/** A plugin with one provider and one contribution in the given slot. */
function simple(id: string, provider: Partial<Provider>, slot: SlotEntry['slot'] = 'project.tab') {
	return plugin({
		id,
		providers: [
			{ id: 'p', scope: 'project', ttlMs: 60_000, fetch: async () => ok(text(id)), ...provider }
		],
		contributions: [
			{
				slot,
				id: 'c',
				title: id,
				provider: 'p',
				render: { blocks: true },
				...(slot === 'step.evidence' ? { placement: { step: 'pr' } } : {})
			}
		]
	});
}

describe('manifest checks and contract versions', () => {
	it('supports the current contract', () => {
		expect(SUPPORTED_API_VERSIONS).toContain(PLUGIN_API_VERSION);
	});

	it('refuses a plugin written for a contract it does not support, and says why', async () => {
		const future = simple('future', {});
		future.apiVersion = PLUGIN_API_VERSION + 1;
		const reg = new PluginRegistry([future, simple('fine', {})], host());
		const [refused, loaded] = reg.status();
		expect(refused).toMatchObject({ id: 'future', state: 'refused' });
		expect(refused.reason).toContain(`plugin contract ${PLUGIN_API_VERSION + 1}`);
		expect(loaded).toMatchObject({ id: 'fine', state: 'loaded', reason: null });
		// A refused plugin contributes nothing; the others still do.
		const view = await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(view.entries.map((e) => e.pluginId)).toEqual(['fine']);
	});

	it('refuses contract 0 and versions below the supported range', () => {
		const old = simple('old', {});
		old.apiVersion = 0;
		expect(checkManifest(old, new Set())).toContain('plugin contract 0');
	});

	it('refuses malformed manifests', () => {
		const taken = new Set(['dup']);
		expect(checkManifest(simple('Bad Id', {}), taken)).toContain('id');
		expect(checkManifest(simple('dup', {}), taken)).toContain('already uses');
		expect(checkManifest({ ...simple('v', {}), version: 'one' }, taken)).toContain('semantic');
		const missing = simple('m', {});
		missing.contributions[0].provider = 'nope';
		expect(checkManifest(missing, taken)).toContain('does not declare');
		const wide = simple('w', { scope: 'task' });
		expect(checkManifest(wide, taken)).toContain('task provider in project.tab');
		for (const f of ['', '/etc/x', '../x', 'a/../../x']) {
			expect(checkManifest({ ...simple('f', {}), enabledWhenFile: f }, taken)).toContain(
				'enabledWhenFile'
			);
		}
		expect(
			checkManifest({ ...simple('f', {}), enabledWhenFile: '.docket.yaml' }, taken)
		).toBeNull();
		const nostep = simple('s', { scope: 'task' }, 'task.section');
		nostep.contributions[0].slot = 'step.evidence';
		expect(checkManifest(nostep, taken)).toContain('names no step');
		const card = simple('b', { scope: 'fleet' }, 'bridge.card');
		card.contributions[0].render = { component: 'b/x' };
		expect(checkManifest(card, taken)).toContain('blocks only');
		const slot = simple('u', {});
		(slot.contributions[0] as { slot: string }).slot = 'sidebar';
		expect(checkManifest(slot, taken)).toContain('unknown slot');
	});
});

describe('filling slots', () => {
	it('fills each scope with only its own slots', async () => {
		const p = plugin({
			id: 'all',
			providers: [
				{
					id: 'fleet',
					scope: 'fleet',
					ttlMs: 1000,
					fetch: async (c) =>
						ok([
							{
								key: 'k',
								title: 'K',
								mentions: ['https://x.test/a'],
								blocks: text(`${c.projects.length} projects`)
							}
						])
				},
				{
					id: 'proj',
					scope: 'project',
					ttlMs: 1000,
					fetch: async (c) => ok(text(`${c.project!.id}: ${c.tasks.map((t) => t.id).join(',')}`))
				},
				{
					id: 'task',
					scope: 'task',
					ttlMs: 1000,
					fetch: async (c) => ok(text(`${c.task!.id} in ${c.project!.id}`))
				}
			],
			contributions: [
				{
					slot: 'bridge.card',
					id: 'card',
					title: 'Card',
					provider: 'fleet',
					render: { blocks: true }
				},
				{
					slot: 'project.tab',
					id: 'tab',
					title: 'Tab',
					provider: 'proj',
					render: { blocks: true }
				},
				{
					slot: 'harbour.card',
					id: 'hc',
					title: 'HC',
					provider: 'proj',
					render: { component: 'all/x' }
				},
				{
					slot: 'task.section',
					id: 'sec',
					title: 'Sec',
					provider: 'task',
					placement: { order: 250 },
					render: { blocks: true }
				},
				{
					slot: 'step.evidence',
					id: 'ev',
					title: 'Ev',
					provider: 'task',
					placement: { step: 'pr' },
					render: { blocks: true }
				}
			]
		});
		const reg = new PluginRegistry([p], host());

		const fleet = await reg.slots({ scope: 'fleet' });
		expect(fleet.entries.map((e) => e.slot)).toEqual(['bridge.card']);
		const cards = fleet.entries[0].content as { available: true; value: BridgeCard[] };
		expect(cards.value[0].blocks).toEqual(text('2 projects'));

		const proj = await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(proj.entries.map((e) => [e.slot, e.key])).toEqual([
			['harbour.card', 'all/hc@alpha'],
			['project.tab', 'all/tab@alpha']
		]);
		expect(proj.entries[1].content).toMatchObject({ available: true, value: text('alpha: a-1') });

		const t = await reg.slots({ scope: 'task', taskId: 'b-1' });
		expect(t.entries.map((e) => [e.slot, e.order, e.step])).toEqual([
			['task.section', 250, null],
			['step.evidence', 500, 'pr']
		]);
		expect(t.entries[0].content).toMatchObject({ value: text('b-1 in beta') });
	});

	it('returns nothing for an unknown project or task', async () => {
		const reg = new PluginRegistry([simple('x', {})], host());
		expect((await reg.slots({ scope: 'project', projectId: 'nope' })).entries).toEqual([]);
		expect((await reg.slots({ scope: 'task', taskId: 'nope' })).entries).toEqual([]);
	});

	it('validates blocks: unknown types fall back, unsafe links lose their URL', async () => {
		const reg = new PluginRegistry(
			[
				simple('v', {
					fetch: async () =>
						ok([
							{
								block: 'links.v1',
								links: [
									{ label: 'bad', href: 'javascript:alert(1)' },
									{ label: 'good', href: 'https://ok.test/' }
								]
							},
							{ block: 'chart.v9', data: 1 }
						])
				})
			],
			host()
		);
		const [e] = (await reg.slots({ scope: 'project', projectId: 'alpha' })).entries;
		expect(e.content).toMatchObject({
			available: true,
			value: [
				{ block: 'links.v1', links: [{ label: 'good', href: 'https://ok.test/' }] },
				{ block: 'unknown', type: 'chart.v9' }
			]
		});
	});

	it('hides a provider-available entry while its provider has nothing', async () => {
		const p = simple('quiet', { fetch: async () => ({ available: false, reason: 'nothing yet' }) });
		const reg = new PluginRegistry([p], host());
		expect((await reg.slots({ scope: 'project', projectId: 'alpha' })).entries[0].content).toEqual({
			available: false,
			reason: 'nothing yet'
		});
		p.contributions[0].when = 'provider-available';
		const reg2 = new PluginRegistry([p], host());
		expect((await reg2.slots({ scope: 'project', projectId: 'alpha' })).entries).toEqual([]);
	});

	it('runs a provider once per ttl and shares it between contributions', async () => {
		let calls = 0;
		let now = 0;
		const p = simple('cached', { ttlMs: 1000, fetch: async () => (calls++, ok(text('x'))) });
		p.contributions.push({ ...p.contributions[0], id: 'c2', slot: 'harbour.card' });
		const reg = new PluginRegistry([p], host({ now: () => now }));
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(calls).toBe(1);
		now = 999;
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(calls).toBe(1);
		now = 1000;
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(calls).toBe(2);
		await reg.slots({ scope: 'project', projectId: 'beta' });
		expect(calls).toBe(3);
	});

	it('serves the last good answer while it refreshes after the ttl', async () => {
		let now = 0;
		let n = 0;
		let release = () => {};
		const p = simple('swr', {
			ttlMs: 1000,
			fetch: async () => {
				n++;
				if (n > 1) await new Promise<void>((r) => (release = r));
				return ok(text(`v${n}`));
			}
		});
		const reg = new PluginRegistry([p], host({ now: () => now }));
		const read = async () =>
			(await reg.slots({ scope: 'project', projectId: 'alpha' })).entries[0].content;
		expect(await read()).toEqual(ok(text('v1')));
		now = 1000;
		// Expired: the old answer comes back at once, and one refresh starts.
		expect(await read()).toEqual(ok(text('v1')));
		expect(await read()).toEqual(ok(text('v1')));
		expect(n).toBe(2);
		release();
		await new Promise((r) => setTimeout(r, 0));
		expect(await read()).toEqual(ok(text('v2')));
		expect(n).toBe(2);
	});

	it('gives providers copies, so a provider cannot change the fleet', async () => {
		const fleet = { projects: [project('alpha')], tasks: [task('a-1', 'alpha')] };
		const p = simple('mut', {
			fetch: async (c) => {
				c.tasks[0].title = 'changed';
				c.project!.name = 'changed';
				return ok(text('x'));
			}
		});
		await new PluginRegistry([p], host({ fleet: () => fleet })).slots({
			scope: 'project',
			projectId: 'alpha'
		});
		expect(fleet.tasks[0].title).toBe('Task a-1');
		expect(fleet.projects[0].name).toBe('alpha');
	});
});

describe('error isolation', () => {
	it('a plugin that throws, hangs or returns junk never breaks the others', async () => {
		const reg = new PluginRegistry(
			[
				simple('throws', {
					fetch: async () => {
						throw new Error('kaboom');
					}
				}),
				simple('sync-throws', {
					fetch: () => {
						throw new Error('sync kaboom');
					}
				}),
				simple('hangs', { timeoutMs: 50, fetch: () => new Promise(() => {}) }),
				simple('junk', { fetch: async () => 'not available' as never }),
				simple('cyclic', {
					fetch: async () => {
						const a: Record<string, unknown> = {};
						a.a = a;
						return ok(a);
					}
				}),
				simple('notblocks', { fetch: async () => ok({ not: 'a list' }) }),
				simple('fine', {})
			],
			host()
		);
		const started = Date.now();
		const { entries } = await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(Date.now() - started).toBeLessThan(2000);
		const by = Object.fromEntries(entries.map((e) => [e.pluginId, e.content]));
		expect(by.throws).toEqual({ available: false, reason: 'The throws plugin failed: kaboom' });
		expect(by['sync-throws']).toEqual({
			available: false,
			reason: 'The sync-throws plugin failed: sync kaboom'
		});
		expect(by.hangs).toEqual({
			available: false,
			reason: 'The hangs plugin did not answer within 50 ms.'
		});
		expect(by.junk).toMatchObject({
			available: false,
			reason: expect.stringContaining('does not understand')
		});
		expect(by.cyclic).toMatchObject({
			available: false,
			reason: expect.stringContaining('cannot show')
		});
		expect(by.notblocks).toMatchObject({
			available: false,
			reason: expect.stringContaining('list of blocks')
		});
		expect(by.fine).toMatchObject({ available: true, value: text('fine') });
	});

	it('aborts a timed-out call and caps the timeout', async () => {
		let aborted = false;
		const reg = new PluginRegistry(
			[
				simple('slow', {
					timeoutMs: 20,
					fetch: (c) =>
						new Promise(() => c.signal.addEventListener('abort', () => (aborted = true)))
				})
			],
			host()
		);
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(aborted).toBe(true);
		expect(MAX_TIMEOUT_MS).toBe(10_000);
	});

	it('retries a failure sooner than a long ttl', async () => {
		let calls = 0;
		let now = 0;
		const reg = new PluginRegistry(
			[
				simple('flaky', {
					ttlMs: 3_600_000,
					fetch: async () => (calls++, { available: false, reason: 'down' })
				})
			],
			host({ now: () => now })
		);
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		now = 15_000;
		await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(calls).toBe(2);
	});

	it('keeps working when the plugins file cannot be read', async () => {
		const reg = new PluginRegistry(
			[simple('x', {})],
			host({
				config: async () => {
					throw new Error('disk gone');
				}
			})
		);
		expect((await reg.slots({ scope: 'project', projectId: 'alpha' })).entries).toHaveLength(1);
		expect((await reg.view()).config.error).toBe('disk gone');
	});
});

describe('per-project enablement', () => {
	const config = (c: PluginConfig) => async () => ({ config: c, error: null });

	it('follows the project setting, then the plugin setting, then the default', async () => {
		const on = simple('on', {});
		const off = { ...simple('off', {}), enabledByDefault: false };
		const reg = new PluginRegistry(
			[on, off],
			host({
				config: config({
					plugins: {
						on: { projects: { beta: false } },
						off: { enabled: true, projects: { alpha: false } }
					}
				})
			})
		);
		const ids = async (projectId: string) =>
			(await reg.slots({ scope: 'project', projectId })).entries.map((e) => e.pluginId);
		expect(await ids('alpha')).toEqual(['on']);
		expect(await ids('beta')).toEqual(['off']);
		expect((await reg.view()).enabled).toEqual({ alpha: ['on'], beta: ['off'] });
	});

	it('can be on by default only where a project’s clone has a file', async () => {
		const dir = mkdtempSync(path.join(tmpdir(), 'wh-plugin-when-'));
		try {
			mkdirSync(path.join(dir, 'a'));
			mkdirSync(path.join(dir, 'b'));
			writeFileSync(path.join(dir, 'a', '.marker'), '');
			const p = { ...simple('w', {}), enabledByDefault: true, enabledWhenFile: '.marker' };
			const fleet = () => ({
				projects: [
					project('alpha', { path: path.join(dir, 'a') }),
					project('beta', { path: path.join(dir, 'b') }),
					project('gamma')
				],
				tasks: [task('a-1', 'alpha'), task('b-1', 'beta')]
			});
			const reg = new PluginRegistry([p], host({ fleet }));
			expect((await reg.view()).enabled).toEqual({ alpha: ['w'], beta: [], gamma: [] });
			expect(reg.status()[0].enabledWhenFile).toBe('.marker');
			const forced = new PluginRegistry(
				[p],
				host({
					fleet,
					config: config({ plugins: { w: { projects: { beta: true, alpha: false } } } })
				})
			);
			expect((await forced.view()).enabled).toEqual({ alpha: [], beta: ['w'], gamma: [] });
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('task slots follow the task’s project; fleet providers see only enabled projects', async () => {
		const seen: string[][] = [];
		const p = plugin({
			id: 'p',
			providers: [
				{ id: 't', scope: 'task', ttlMs: 1, fetch: async () => ok(text('t')) },
				{
					id: 'f',
					scope: 'fleet',
					ttlMs: 1,
					fetch: async (c) => (seen.push(c.projects.map((x) => x.id)), ok([]))
				}
			],
			contributions: [
				{ slot: 'task.section', id: 's', title: 'S', provider: 't', render: { blocks: true } },
				{ slot: 'bridge.card', id: 'b', title: 'B', provider: 'f', render: { blocks: true } }
			]
		});
		const reg = new PluginRegistry(
			[p],
			host({ config: config({ plugins: { p: { projects: { alpha: false } } } }) })
		);
		expect((await reg.slots({ scope: 'task', taskId: 'a-1' })).entries).toEqual([]);
		expect((await reg.slots({ scope: 'task', taskId: 'b-1' })).entries).toHaveLength(1);
		await reg.slots({ scope: 'fleet' });
		expect(seen).toEqual([['beta']]);

		const none = new PluginRegistry(
			[p],
			host({ config: config({ plugins: { p: { enabled: false } } }) })
		);
		expect((await none.slots({ scope: 'fleet' })).entries).toEqual([]);
	});
});

describe('provider context', () => {
	let dir: string;
	let clone: string;
	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), 'wh-plugin-ctx-'));
		clone = path.join(dir, 'clone');
		mkdirSync(path.join(clone, 'docs'), { recursive: true });
		writeFileSync(path.join(clone, 'docs', 'a.md'), 'hello from a');
		writeFileSync(path.join(dir, 'secret.txt'), 'outside');
		symlinkSync(path.join(dir, 'secret.txt'), path.join(clone, 'escape.txt'));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	const fleet = () => ({
		projects: [project('alpha', { path: clone }), project('bare')],
		tasks: [task('a-1', 'alpha')]
	});

	it('reads files only inside the clone, bounded', async () => {
		const reads: (string | null)[] = [];
		const p = simple('r', {
			fetch: async (c) => {
				for (const rel of [
					'docs/a.md',
					'../secret.txt',
					'escape.txt',
					'/etc/hosts',
					'missing.md',
					'docs'
				]) {
					reads.push(await c.readFile(rel, { root: 'project', maxBytes: 5 }));
				}
				reads.push(await c.readFile('docs/a.md', { root: 'task', maxBytes: 100 }));
				return ok([]);
			}
		});
		await new PluginRegistry([p], host({ fleet })).slots({ scope: 'project', projectId: 'alpha' });
		expect(reads).toEqual(['hello', null, null, null, null, null, null]);
	});

	it('runs commands without a shell in the clone, with a minimal environment', async () => {
		const out: unknown[] = [];
		const p = simple('e', {
			fetch: async (c) => {
				out.push(await c.exec({ argv: ['pwd'], cwd: 'project', timeoutMs: 2000, maxBytes: 1000 }));
				out.push(
					await c.exec({
						argv: ['sh', '-c', 'echo $WHEELHOUSE_SECRET'],
						cwd: 'project',
						timeoutMs: 2000,
						maxBytes: 1000
					})
				);
				out.push(
					await c.exec({
						argv: ['echo', '$(whoami)'],
						cwd: 'project',
						timeoutMs: 2000,
						maxBytes: 1000
					})
				);
				out.push(await c.exec({ argv: ['pwd'], cwd: 'task', timeoutMs: 2000, maxBytes: 1000 }));
				out.push(
					await c.exec({ argv: ['sleep', '5'], cwd: 'project', timeoutMs: 50, maxBytes: 1000 })
				);
				return ok([]);
			}
		});
		await new PluginRegistry(
			[p],
			host({ fleet, env: { ...process.env, WHEELHOUSE_SECRET: 'leak' } })
		).slots({
			scope: 'project',
			projectId: 'alpha'
		});
		expect((out[0] as { stdout: string }).stdout.trim()).toMatch(/clone$/);
		expect(out[1]).toEqual({ ok: true, stdout: '\n' });
		expect(out[2]).toEqual({ ok: true, stdout: '$(whoami)\n' });
		expect(out[3]).toMatchObject({ ok: false, reason: 'there is no task directory to run in' });
		expect(out[4]).toMatchObject({ ok: false, reason: expect.stringContaining('timed out') });
	});

	it('hands a provider its settings, and changed files and crews for its own tasks only', async () => {
		const seen: unknown[] = [];
		const p = simple('s', {
			fetch: async (c) => {
				seen.push({ ...c.settings });
				c.settings.mutated = true;
				seen.push(await c.changedFiles('a-1'), await c.changedFiles('b-1'));
				seen.push(await c.crewStructure('a-1'), await c.crewStructure('b-1'));
				seen.push(
					await c.exec({
						argv: ['sh', '-c', 'echo oops >&2; exit 3'],
						cwd: 'project',
						timeoutMs: 2000,
						maxBytes: 1000
					})
				);
				return ok([]);
			}
		});
		const settings = { bin: '/x/docket' };
		await new PluginRegistry(
			[p],
			host({
				fleet: () => ({
					projects: [project('alpha', { path: clone }), project('beta')],
					tasks: [task('a-1', 'alpha'), task('b-1', 'beta')]
				}),
				changedFiles: async (id) => [`${id}.ts`],
				crewStructure: async (id) => ({ available: false, reason: `no crew for ${id}` }),
				config: async () => ({ config: { plugins: { s: { settings } } }, error: null })
			})
		).slots({ scope: 'project', projectId: 'alpha' });
		expect(seen).toEqual([
			{ bin: '/x/docket' },
			['a-1.ts'],
			null,
			{ available: false, reason: 'no crew for a-1' },
			null,
			{ ok: false, reason: 'exited with code 3', stdout: '', stderr: 'oops\n' }
		]);
		expect(settings).toEqual({ bin: '/x/docket' });
	});

	it('lets a fleet provider name a visible project, and no other', async () => {
		const out: unknown[] = [];
		const p = plugin({
			id: 'f',
			providers: [
				{
					id: 'f',
					scope: 'fleet',
					ttlMs: 1,
					fetch: async (c) => {
						out.push(
							await c.readFile('docs/a.md', { root: 'project', maxBytes: 100, project: 'alpha' })
						);
						out.push(await c.readFile('docs/a.md', { root: 'project', maxBytes: 100 }));
						out.push(
							await c.readFile('docs/a.md', { root: 'project', maxBytes: 100, project: 'bare' })
						);
						return ok([]);
					}
				}
			],
			contributions: [
				{ slot: 'bridge.card', id: 'b', title: 'B', provider: 'f', render: { blocks: true } }
			]
		});
		await new PluginRegistry([p], host({ fleet })).slots({ scope: 'fleet' });
		expect(out).toEqual(['hello from a', null, null]);
	});
});

describe('plugins about the Firstmate home', () => {
	const config = (c: PluginConfig) => async () => ({ config: c, error: null });
	let home: string;
	beforeEach(() => {
		home = mkdtempSync(path.join(tmpdir(), 'wh-plugin-home-'));
		mkdirSync(path.join(home, '.harness', 'proposals'), { recursive: true });
		writeFileSync(path.join(home, '.harness', 'proposals', 'b.yaml'), 'id: b');
		writeFileSync(path.join(home, '.harness', 'proposals', 'a.yaml'), 'id: a');
		writeFileSync(path.join(home, 'outside.txt'), 'x');
	});
	afterEach(() => rmSync(home, { recursive: true, force: true }));

	const homePlugin = (fetch: Provider['fetch']) =>
		plugin({
			id: 'h',
			enabledByDefault: undefined,
			enabledWhenHomeFile: '.harness/improve.json',
			providers: [
				{ id: 'f', scope: 'fleet', ttlMs: 1, fetch },
				{ id: 't', scope: 'task', ttlMs: 1, fetch: async () => ok({}) }
			],
			contributions: [
				{
					slot: 'home.card',
					id: 'card',
					title: 'Card',
					provider: 'f',
					render: { component: 'h/x' }
				},
				{
					slot: 'header.indicator',
					id: 'ind',
					title: 'Ind',
					provider: 'f',
					render: { component: 'h/y' }
				},
				{
					slot: 'nav.page',
					id: 'page',
					title: 'Page',
					provider: 'f',
					render: { component: 'h/z' }
				},
				{
					slot: 'task.section',
					id: 'sec',
					title: 'Sec',
					provider: 't',
					render: { component: 'h/s' }
				}
			]
		});
	const withUnassigned = () => ({
		projects: [project('alpha'), project('beta')],
		tasks: [task('a-1', 'alpha'), task('improve-x', 'unassigned')]
	});

	it('is on for the fleet and every task only while the home has the file', async () => {
		const p = homePlugin(async () => ok({}));
		const reg = new PluginRegistry([p], host({ home: () => home, fleet: withUnassigned }));
		expect(reg.status()[0].enabledWhenHomeFile).toBe('.harness/improve.json');
		expect((await reg.slots({ scope: 'fleet' })).entries).toEqual([]);
		expect((await reg.slots({ scope: 'task', taskId: 'improve-x' })).entries).toEqual([]);

		writeFileSync(path.join(home, '.harness', 'improve.json'), '{}');
		const fleet = (await reg.slots({ scope: 'fleet' })).entries;
		expect(fleet.map((e) => e.slot).sort()).toEqual(['header.indicator', 'home.card', 'nav.page']);
		expect((await reg.slots({ scope: 'task', taskId: 'improve-x' })).entries).toHaveLength(1);
		expect((await reg.view()).enabled).toEqual({ alpha: ['h'], beta: ['h'] });

		// The captain's file still wins.
		const off = new PluginRegistry(
			[p],
			host({
				home: () => home,
				fleet: withUnassigned,
				config: config({ plugins: { h: { enabled: false } } })
			})
		);
		expect((await off.slots({ scope: 'fleet' })).entries).toEqual([]);
		// Without a known home it stays off.
		const homeless = new PluginRegistry([p], host({ fleet: withUnassigned }));
		expect((await homeless.slots({ scope: 'fleet' })).entries).toEqual([]);
	});

	it('suggests installing improve while the home uses it and no plugin has its id', async () => {
		const none = new PluginRegistry([], host({ home: () => home, fleet: withUnassigned }));
		expect((await none.view()).suggested).toEqual([]);

		writeFileSync(path.join(home, '.harness', 'improve.json'), '{}');
		expect((await none.view()).suggested).toEqual([
			expect.objectContaining({
				id: 'improve',
				repository: 'chrisjowen/improve',
				command: 'wheelhouse plugin install chrisjowen/improve'
			})
		]);
		// Installed (loaded, off or failed alike), it is no longer suggested.
		const installed = new PluginRegistry(
			[plugin({ id: 'improve' })],
			host({ home: () => home, fleet: withUnassigned })
		);
		expect((await installed.view()).suggested).toEqual([]);
		// Without a known home there is nothing to go on.
		const homeless = new PluginRegistry([], host({ fleet: withUnassigned }));
		expect((await homeless.view()).suggested).toEqual([]);
	});

	it('sees every task, unassigned ones too, and reads only inside the home', async () => {
		writeFileSync(path.join(home, '.harness', 'improve.json'), '{}');
		symlinkSync(path.join(home, 'outside.txt'), path.join(home, '.harness', 'escape'));
		const seen: unknown[] = [];
		const p = homePlugin(async (c) => {
			seen.push(c.tasks.map((t) => t.id));
			seen.push(await c.listDir('.harness/proposals', { root: 'home' }));
			seen.push(await c.listDir('../', { root: 'home' }));
			seen.push(await c.listDir('missing', { root: 'home' }));
			seen.push(await c.readFile('.harness/proposals/a.yaml', { root: 'home', maxBytes: 100 }));
			seen.push(await c.readFile('/etc/hosts', { root: 'home', maxBytes: 100 }));
			const r = await c.exec({ argv: ['pwd'], cwd: 'home', timeoutMs: 2000, maxBytes: 1000 });
			seen.push(r.ok && realpathSync(r.stdout.trim()) === realpathSync(home));
			return ok({});
		});
		await new PluginRegistry([p], host({ home: () => home, fleet: withUnassigned })).slots({
			scope: 'fleet'
		});
		expect(seen).toEqual([
			['a-1', 'improve-x'],
			['a.yaml', 'b.yaml'],
			null,
			null,
			'id: a',
			null,
			true
		]);
	});

	it('gives an entry its contribution’s badge, dropping one that throws or is not a count', async () => {
		writeFileSync(path.join(home, '.harness', 'improve.json'), '{}');
		const p = homePlugin(async () => ok({ n: 3 }));
		p.contributions[0].badge = (v) => (v as { n: number }).n;
		p.contributions[1].badge = () => {
			throw new Error('no');
		};
		p.contributions[2].badge = () => 1.5;
		const by = Object.fromEntries(
			(
				await new PluginRegistry([p], host({ home: () => home, fleet: withUnassigned })).slots({
					scope: 'fleet'
				})
			).entries.map((e) => [e.slot, e.badge])
		);
		expect(by).toEqual({ 'home.card': 3, 'header.indicator': null, 'nav.page': null });
	});

	it('refuses a home file outside the home, and a header indicator drawn with blocks', () => {
		const p = homePlugin(async () => ok({}));
		expect(checkManifest({ ...p, enabledWhenHomeFile: '../x' }, new Set())).toContain(
			'enabledWhenHomeFile'
		);
		const blocks = homePlugin(async () => ok({}));
		blocks.contributions[1].render = { blocks: true };
		expect(checkManifest(blocks, new Set())).toContain('panel or an element only');
		expect(checkManifest(p, new Set())).toBeNull();
	});

	it('takes an installed plugin’s custom element only under its own id', () => {
		const p = homePlugin(async () => ok({}));
		const tagged = (element: string) => {
			const q = homePlugin(async () => ok({}));
			q.contributions[1].render = { element };
			return checkManifest({ ...q, id: p.id }, new Set());
		};
		expect(tagged(`${p.id}-indicator`)).toBeNull();
		expect(tagged('other-indicator')).toContain(`must be a custom element tag starting "${p.id}-"`);
		expect(tagged(`${p.id}-Bad Tag`)).toContain('must be a custom element tag');
	});
});

describe('MCP apps in the contract', () => {
	const service = (scope: 'fleet' | 'project') => ({
		id: 'mcp',
		title: 'MCP',
		scope,
		resolve: async () => ({ available: false as const, reason: 'off' })
	});
	const appPlugin = (o: Partial<WheelhousePlugin> = {}) =>
		plugin({
			id: 'apps',
			providers: [{ id: 'args', scope: 'project', ttlMs: 1000, fetch: async () => ok({ q: 1 }) }],
			contributions: [
				{
					slot: 'project.tab',
					id: 'view',
					title: 'View',
					provider: 'args',
					render: { app: { server: 'demo', tool: 'show' } }
				}
			],
			services: [service('project')],
			mcpServers: [{ id: 'demo', title: 'Demo', service: 'mcp', path: '/mcp' }],
			...o
		});

	it('takes an app from an MCP server the plugin declares, on one of its services', () => {
		expect(checkManifest(appPlugin(), new Set())).toBeNull();
		expect(checkManifest(appPlugin({ mcpServers: [] }), new Set())).toContain(
			'draws an app from an MCP server it does not declare, "demo"'
		);
		expect(
			checkManifest(
				appPlugin({ mcpServers: [{ id: 'demo', title: 'Demo', service: 'gone', path: '/mcp' }] }),
				new Set()
			)
		).toContain('served by a service it does not declare, "gone"');
	});

	it('keeps the MCP endpoint on the service’s own address', () => {
		for (const p of ['mcp', '//evil.example.com/mcp', '/\\evil', '', '/a b']) {
			expect(
				checkManifest(
					appPlugin({ mcpServers: [{ id: 'demo', title: 'Demo', service: 'mcp', path: p }] }),
					new Set()
				),
				p
			).toContain('must be a path on the service’s address'.replace('’', "'"));
		}
	});

	it('refuses an app with no tool, in the header, or from a per-project server in a fleet slot', () => {
		const p = appPlugin();
		p.contributions[0].render = { app: { server: 'demo', tool: '' } };
		expect(checkManifest(p, new Set())).toContain('names no tool for its app');
		const header = appPlugin();
		header.providers[0].scope = 'fleet';
		header.contributions[0].slot = 'header.indicator';
		expect(checkManifest(header, new Set())).toContain('panel or an element only');
		const fleet = appPlugin();
		fleet.providers[0].scope = 'fleet';
		fleet.contributions[0].slot = 'nav.page';
		expect(checkManifest(fleet, new Set())).toContain('from a per-project MCP server in nav.page');
		fleet.services = [service('fleet')];
		expect(checkManifest(fleet, new Set())).toBeNull();
	});

	it('fills an app with its provider’s arguments, and refuses arguments that are not an object', async () => {
		const reg = new PluginRegistry([appPlugin()], host());
		const view = await reg.slots({ scope: 'project', projectId: 'alpha' });
		expect(view.entries[0]).toMatchObject({
			render: { app: { server: 'demo', tool: 'show' } },
			content: { available: true, value: { q: 1 } }
		});
		expect(
			await reg.app({ plugin: 'apps', contribution: 'view', project: 'alpha', task: null })
		).toMatchObject({
			server: { id: 'demo', service: 'mcp', path: '/mcp' },
			tool: 'show',
			serviceProject: 'alpha',
			args: { available: true, value: { q: 1 } }
		});
		expect(
			await reg.app({ plugin: 'apps', contribution: 'view', project: null, task: null })
		).toBeNull();

		const list = appPlugin();
		list.providers[0].fetch = async () => ok([1, 2]);
		const bad = await new PluginRegistry([list], host()).slots({
			scope: 'project',
			projectId: 'alpha'
		});
		expect(bad.entries[0].content).toEqual({
			available: false,
			reason: 'The apps plugin gave its app arguments that are not an object.'
		});
	});

	it('finds the plugin MCP server a chat tool call went to by its Claude Code name', async () => {
		const fleetApps = appPlugin({ id: 'fleet-apps', services: [service('fleet')] });
		fleetApps.contributions = [];
		const reg = new PluginRegistry([appPlugin(), fleetApps], host());
		// Both plugins have a server called demo: the bare name answers to neither.
		expect(await reg.chatApp('mcp__demo__show', {})).toBeNull();
		expect(await reg.chatApp('mcp__plugin_fleet-apps_demo__show', { q: 1 })).toMatchObject({
			plugin: { id: 'fleet-apps' },
			server: { id: 'demo' },
			tool: 'show',
			serviceProject: null,
			args: { available: true, value: { q: 1 } }
		});
		// A per-project server is the one for the project the call names.
		expect(await reg.chatApp('mcp__plugin_apps_demo__show', { project: 'beta' })).toMatchObject({
			plugin: { id: 'apps' },
			serviceProject: 'beta'
		});
		expect(await reg.chatApp('mcp__plugin_apps_demo__show', {})).toBeNull();
		expect(await reg.chatApp('mcp__plugin_apps_demo__show', { project: 'nope' })).toBeNull();
		expect(await reg.chatApp('mcp__other__show', {})).toBeNull();
		expect(await reg.chatApp('Bash', {})).toBeNull();

		const only = new PluginRegistry([fleetApps], host());
		expect(await only.chatApp('mcp__demo__show', {})).toMatchObject({ tool: 'show' });
		// Off for the fleet, its server's calls stay text.
		const off = new PluginRegistry(
			[fleetApps],
			host({
				config: async () => ({
					config: { plugins: { 'fleet-apps': { enabled: false } } },
					error: null
				})
			})
		);
		expect(await off.chatApp('mcp__demo__show', {})).toBeNull();
	});

	it('names the task a task slot’s entry is about', async () => {
		const p = plugin({
			id: 'tasky',
			providers: [{ id: 'p', scope: 'task', ttlMs: 1000, fetch: async () => ok(text('x')) }],
			contributions: [
				{ slot: 'task.section', id: 'c', title: 'C', provider: 'p', render: { blocks: true } }
			]
		});
		const view = await new PluginRegistry([p], host()).slots({ scope: 'task', taskId: 'a-1' });
		expect(view.entries[0]).toMatchObject({ taskId: 'a-1', projectId: 'alpha' });
	});
});

describe('a plugin’s own page', () => {
	let clone: string;
	beforeEach(() => {
		clone = mkdtempSync(path.join(tmpdir(), 'wh-plugin-page-'));
		writeFileSync(path.join(clone, '.docket.yaml'), 'x');
	});
	afterEach(() => rmSync(clone, { recursive: true, force: true }));

	const docket = plugin({
		id: 'docket',
		enabledByDefault: undefined,
		enabledWhenFile: '.docket.yaml'
	});
	const settings = [
		{
			key: 'mode',
			title: 'Mode',
			description: null,
			type: 'text' as const,
			required: false,
			default: 'list',
			options: [{ value: 'list', label: 'Just list it' }]
		}
	];
	const registry = (config: PluginConfig, error: string | null = null) =>
		new PluginRegistry(
			[],
			host({
				fleet: () => ({
					projects: [project('alpha', { path: clone }), project('beta'), project('gamma')],
					tasks: []
				}),
				config: async () => ({ config, error })
			}),
			{
				plugins: [
					{
						plugin: docket,
						source: 'installed',
						repository: 'acme/docket',
						commit: 'abc',
						ui: null,
						description: 'Search the docket.',
						settings
					}
				]
			}
		);

	it('says where it is on, by its own rule and by the plugins file, with its settings', async () => {
		const view = await registry({
			plugins: { docket: { projects: { gamma: true }, settings: { mode: 'list', other: 1 } } }
		}).page('docket');
		expect(view).toMatchObject({
			schema: 'wheelhouse-plugin.v1',
			plugin: { id: 'docket', description: 'Search the docket.', settings },
			enabled: null,
			on: false,
			projects: [
				{ id: 'alpha', enabled: null, defaultOn: true, on: true },
				{ id: 'beta', enabled: null, defaultOn: false, on: false },
				{ id: 'gamma', enabled: true, defaultOn: false, on: true }
			],
			settings: [{ key: 'mode', current: 'list' }],
			configError: null
		});
	});

	it('turns it off everywhere but where a project says otherwise', async () => {
		const view = await registry({
			plugins: { docket: { enabled: false, projects: { beta: true } } }
		}).page('docket');
		expect(view?.on).toBe(false);
		expect(view?.projects.map((p) => p.on)).toEqual([false, true, false]);
	});

	it('says plainly when the plugins file cannot be used, and knows no other plugin', async () => {
		const reg = registry(EMPTY_CONFIG, '/x/plugins.json: not valid JSON');
		expect((await reg.page('docket'))?.configError).toMatch(
			/^Wheelhouse’s plugins file is not valid/
		);
		expect(await reg.page('nope')).toBeNull();
	});
});

describe('host routes and address rewrites', () => {
	const request = () => {};
	const proxy = (id: string, o: Partial<WheelhousePlugin> = {}) =>
		plugin({
			id,
			enabledByDefault: false,
			hostRoutes: [{ id: 'proxy', host: '{port}.localhost', request }],
			addressRewrites: [{ id: 'localhost', to: '{port}.localhost' }],
			...o
		});
	const configured = (plugins: PluginConfig['plugins']) => async () => ({
		config: { plugins },
		error: null
	});

	it('refuses a host that is not a *.localhost template, a route without code, or a host another plugin answers', () => {
		const taken = new Set<string>();
		const bad = (o: Partial<WheelhousePlugin>) => checkManifest(proxy('x', o), taken);
		expect(bad({ hostRoutes: [{ id: 'proxy', host: 'example.com', request }] })).toMatch(
			/answers "example.com", which is not a host name ending in .localhost/
		);
		expect(bad({ hostRoutes: [{ id: 'proxy', host: '{port}.localhost' } as never] })).toMatch(
			/has no request function/
		);
		expect(bad({ addressRewrites: [{ id: 'l', to: 'github.com' }] })).toMatch(
			/sends addresses to "github.com"/
		);
		const reg = new PluginRegistry([proxy('first'), proxy('second')], host());
		expect(reg.status()[1]).toMatchObject({ id: 'second', state: 'refused' });
		expect(reg.status()[1].reason).toContain('another plugin already answers {port}.localhost');
		expect(reg.status()[0]).toMatchObject({
			hostRoutes: ['{port}.localhost'],
			addressRewrites: ['{port}.localhost']
		});
	});

	it('answers a host, and shows addresses at its template, only while the plugin is on', async () => {
		let plugins: PluginConfig['plugins'] = {};
		const reg = new PluginRegistry(
			[proxy('proxy')],
			host({ config: async () => ({ config: { plugins }, error: null }) })
		);
		expect(await reg.hostRoute('5173.localhost')).toBeNull();
		expect(await reg.addressRewrites()).toEqual([]);

		plugins = { proxy: { enabled: true, settings: { ports: ['3000'] } } };
		expect(await reg.hostRoute('5173.localhost')).toMatchObject({
			plugin: 'proxy',
			route: { id: 'proxy' },
			port: 5173,
			settings: { ports: ['3000'] }
		});
		expect(await reg.hostRoute('5173.other.localhost')).toBeNull();
		expect(await reg.addressRewrites()).toEqual(['{port}.localhost']);

		// On for one project is on: what it does is about the whole computer.
		plugins = { proxy: { projects: { beta: true } } };
		expect(await reg.hostRoute('5173.localhost')).not.toBeNull();
	});

	it('hands providers the addresses Wheelhouse has shown and its own ports', async () => {
		const read = plugin({
			id: 'read',
			providers: [
				{
					id: 'p',
					scope: 'fleet',
					ttlMs: 60_000,
					fetch: async (ctx) =>
						ok(
							text(
								JSON.stringify([
									await ctx.loopbackAddresses(),
									ctx.reservedPorts(),
									ctx.hostedPreviews()?.pattern ?? null
								])
							)
						)
				}
			],
			contributions: [
				{ slot: 'home.card', id: 'c', title: 'Read', provider: 'p', render: { blocks: true } }
			]
		});
		const withHost = new PluginRegistry(
			[read],
			host({
				loopbackAddresses: async () => ['http://localhost:5173/'],
				reservedPorts: () => [4310],
				hostedPreviews: () => ({
					pattern: 'https://cs-{port}.app.github.dev',
					source: 'codespaces',
					reserved: [4310]
				})
			})
		);
		const [entry] = (await withHost.slots({ scope: 'fleet' })).entries;
		expect(entry.content).toMatchObject({
			value: text('[["http://localhost:5173/"],[4310],"https://cs-{port}.app.github.dev"]')
		});
		const without = new PluginRegistry([read], host());
		const [none] = (await without.slots({ scope: 'fleet' })).entries;
		expect(none.content).toMatchObject({ value: text('[[],[],null]') });
	});

	it('takes its settings from the plugins file each time, so a change applies at once', async () => {
		const reg = new PluginRegistry(
			[proxy('proxy')],
			host({ config: configured({ proxy: { enabled: true, settings: { a: 1 } } }) })
		);
		const first = await reg.hostRoute('1.localhost');
		first!.settings.a = 2;
		expect((await reg.hostRoute('1.localhost'))!.settings).toEqual({ a: 1 });
	});
});

describe('project tabs that open a pull request', () => {
	const reviewer = (id: string, o: Partial<WheelhousePlugin> = {}, query = '?pr={url}') => {
		const p = simple(id, {});
		p.contributions[0].opensPullRequest = query;
		return { ...p, ...o };
	};
	const configured = (plugins: PluginConfig['plugins']) => async () => ({
		config: { plugins },
		error: null
	});

	it('refuses one outside a project tab, or with a query that does not name {url} once', () => {
		const bad = (p: WheelhousePlugin) => checkManifest(p, new Set());
		expect(bad(reviewer('r'))).toBeNull();
		const card = simple('r', {}, 'harbour.card');
		card.contributions[0].opensPullRequest = '?pr={url}';
		expect(bad(card)).toMatch(/opens a pull request, which only a project.tab can/);
		for (const q of ['pr={url}', '?pr=1', '?a={url}&b={url}', '?pr={url}#top', '?pr= {url}']) {
			expect(bad(reviewer('r', {}, q))).toMatch(
				/is not a query \(starting "\?"\) naming \{url\} once/
			);
		}
	});

	it('names each project’s tab while its plugin is on there, the first plugin winning', async () => {
		const reg = new PluginRegistry(
			[simple('plain', {}), reviewer('review'), reviewer('other', {}, '?url={url}')],
			host({ config: configured({ review: { projects: { beta: false } } }) })
		);
		expect(await reg.pullRequestTabs()).toEqual({
			alpha: '/projects/alpha/review/c?pr={url}',
			beta: '/projects/beta/other/c?url={url}'
		});
	});

	it('names none while no such plugin is on', async () => {
		const reg = new PluginRegistry(
			[simple('plain', {}), reviewer('review', { enabledByDefault: false })],
			host()
		);
		expect(await reg.pullRequestTabs()).toEqual({});
	});
});

describe('the feedback capability', () => {
	const config = (c: PluginConfig) => async () => ({ config: c, error: null });
	const sender = (o: Partial<WheelhousePlugin> = {}, h: Partial<RegistryHost> = {}) =>
		new PluginRegistry(
			[plugin({ id: 'plan', name: 'Plan review', capabilities: ['feedback'], ...o })],
			host({
				fleet: () => ({
					projects: [project('alpha'), project('beta')],
					tasks: [task('a-1', 'alpha', { shortTitle: 'Plan it' })]
				}),
				...h
			})
		);

	it('lists what a plugin may do beyond reading', () => {
		expect(sender().status()[0].capabilities).toEqual(['feedback']);
		expect(new PluginRegistry([simple('plain', {})], host()).status()[0].capabilities).toEqual([]);
	});

	it('refuses a capability it does not know, or one declared twice', () => {
		expect(
			checkManifest(plugin({ id: 'x', capabilities: ['write' as never] }), new Set())
		).toContain('a capability Wheelhouse does not know, "write"');
		expect(
			checkManifest(plugin({ id: 'x', capabilities: ['feedback', 'feedback'] }), new Set())
		).toContain('declares a capability twice');
	});

	it('lets a plugin with it send about a task it is on for, with its name and the task’s title', async () => {
		expect(await sender().feedbackSender('plan', 'a-1')).toEqual({
			ok: true,
			plugin: { id: 'plan', name: 'Plan review' },
			task: { id: 'a-1', title: 'Plan it' }
		});
	});

	it('refuses a plugin without it, one off for the task’s project, and a task it does not know', async () => {
		expect(await sender({ capabilities: [] }).feedbackSender('plan', 'a-1')).toMatchObject({
			ok: false,
			status: 403,
			error: expect.stringContaining('does not ask for the feedback capability')
		});
		const off = sender(
			{},
			{ config: config({ plugins: { plan: { projects: { alpha: false } } } }) }
		);
		expect(await off.feedbackSender('plan', 'a-1')).toEqual({
			ok: false,
			status: 403,
			error: 'The Plan review plugin is off for a-1.'
		});
		expect(await sender().feedbackSender('plan', 'nope')).toMatchObject({ ok: false, status: 404 });
		expect(await sender().feedbackSender('other', 'a-1')).toMatchObject({ ok: false, status: 404 });
	});
});

describe('roles a plugin can take over', () => {
	const surface = (id: string, o: Partial<WheelhousePlugin> = {}) =>
		plugin({ id, provides: [{ role: 'review.surface' }], ...o });
	const withConfig = (config: PluginConfig) =>
		host({ config: async () => ({ config, error: null }) });

	it('checks a plugin’s roles, refusing one Wheelhouse does not know or a duplicate', () => {
		expect(checkManifest(surface('hr'), new Set())).toBeNull();
		expect(
			checkManifest(plugin({ id: 'x', provides: [{ role: 'chat.surface' as never }] }), new Set())
		).toContain('a role Wheelhouse does not know, "chat.surface"');
		expect(
			checkManifest(
				plugin({ id: 'x', provides: [{ role: 'review.surface' }, { role: 'review.surface' }] }),
				new Set()
			)
		).toContain('twice');
		const reg = new PluginRegistry([surface('hr'), plugin({ id: 'plain' })], host());
		expect(reg.status().map((s) => [s.id, s.provides])).toEqual([
			['hr', ['review.surface']],
			['plain', []]
		]);
	});

	it('leaves the built-in in place until a provider is chosen', async () => {
		const reg = new PluginRegistry([surface('hr'), plugin({ id: 'plain' })], host());
		expect(await reg.roles()).toEqual([
			{
				role: 'review.surface',
				chosen: null,
				active: null,
				providers: [{ id: 'hr', name: 'hr', on: true }]
			}
		]);
		expect(await reg.roleProvider('review.surface')).toBeNull();
		expect((await reg.view()).roles[0].active).toBeNull();
	});

	it('makes the chosen provider the one doing the job while it is on', async () => {
		const config: PluginConfig = { plugins: {}, roles: { 'review.surface': 'hr' } };
		const reg = new PluginRegistry([surface('hr', { name: 'Human Review' })], withConfig(config));
		expect(await reg.roleProvider('review.surface')).toEqual({ id: 'hr', name: 'Human Review' });
	});

	it('gives the job back to the built-in when the chosen plugin is off, gone or does not provide it', async () => {
		const off: PluginConfig = {
			plugins: { hr: { enabled: false } },
			roles: { 'review.surface': 'hr' }
		};
		const offReg = new PluginRegistry([surface('hr')], withConfig(off));
		expect(await offReg.roleProvider('review.surface')).toBeNull();
		expect((await offReg.roles())[0]).toMatchObject({
			chosen: 'hr',
			active: null,
			providers: [{ id: 'hr', on: false }]
		});

		const gone: PluginConfig = { plugins: {}, roles: { 'review.surface': 'removed' } };
		expect(
			await new PluginRegistry([surface('hr')], withConfig(gone)).roleProvider('review.surface')
		).toBeNull();

		const plain: PluginConfig = { plugins: {}, roles: { 'review.surface': 'plain' } };
		expect(
			await new PluginRegistry([plugin({ id: 'plain' })], withConfig(plain)).roleProvider(
				'review.surface'
			)
		).toBeNull();
	});

	it('has one provider at a time: the one chosen, whatever else provides the role', async () => {
		const config: PluginConfig = { plugins: {}, roles: { 'review.surface': 'second' } };
		const reg = new PluginRegistry([surface('first'), surface('second')], withConfig(config));
		const [view] = await reg.roles();
		expect(view.providers.map((p) => p.id)).toEqual(['first', 'second']);
		expect(view.active).toEqual({ id: 'second', name: 'second' });
	});
});
