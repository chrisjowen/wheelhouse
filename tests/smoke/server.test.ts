import { createHash } from 'node:crypto';
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import {
	appendFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer, request, type Server } from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import {
	backlogRow,
	createFakeFirstmate,
	snapshotFixture,
	taskRow,
	type FakeFirstmate
} from '../helpers/fake-firstmate';
import { startMcpAppServer } from '../fixtures/mcp-app-demo/mcp/server.mjs';
import { FakeGateway, RELAY, type DeviceSocket } from '../helpers/fake-cloud-gateway';
import { DEFAULT_GATEWAY } from '../../src/lib/cloud';
import { newDeviceKey } from '../../src/lib/server/cloud/protocol';
import { CloudSettings } from '../../src/lib/server/cloud/settings';

/**
 * Starts the built `wheelhouse open` CLI against a fake Firstmate home and
 * checks that the server comes up, reads Firstmate through its scripts, serves
 * the UI and API, and shuts down without touching Firstmate.
 * Requires `npm run build` first (`npm run test:smoke` does that).
 */

const CLI = path.resolve('dist/cli.js');
let fm: FakeFirstmate;
let cli: ChildProcess;
let output = '';
let base = '';
let firstmateSession: ChildProcess;
let stateDir: string;
let pluginsDir: string;
let retiredGatewaySettings: string;
const retiredGatewaySettingsContents = '{"kept":true}\n';
// The example MCP app plugin's server, which the plugin's settings point its service at.
let mcp: Awaited<ReturnType<typeof startMcpAppServer>> | null = null;
// The Claude session Firstmate's lock names, whose transcript the chat follows.
const SESSION_ID = '33333333-3333-4333-8333-333333333333';

async function waitFor<T>(
	fn: () => T | undefined | Promise<T | undefined>,
	ms = 20_000
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const v = await fn();
		if (v !== undefined) return v;
		if (Date.now() > end) throw new Error(`timed out; CLI output:\n${output}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}

beforeAll(async () => {
	if (!existsSync(CLI) || !existsSync(path.resolve('build/handler.js'))) {
		throw new Error('Run `npm run build` before the smoke test (or use `npm run test:smoke`).');
	}
	fm = createFakeFirstmate();
	stateDir = mkdtempSync(path.join(tmpdir(), 'wh-smoke-state-'));
	retiredGatewaySettings = path.join(stateDir, 'gateway', 'settings.json');
	mkdirSync(path.dirname(retiredGatewaySettings), { recursive: true, mode: 0o700 });
	writeFileSync(retiredGatewaySettings, retiredGatewaySettingsContents, { mode: 0o600 });
	pluginsDir = path.join(stateDir, 'plugins');
	mcp = await startMcpAppServer();
	writeFileSync(
		path.join(stateDir, 'plugins.json'),
		JSON.stringify({
			plugins: {
				'project-links': { projects: { wheelhouse: true } },
				'mcp-app-demo': { settings: { port: mcp.port } }
			}
		})
	);
	// The example MCP app plugin, installed as `wheelhouse plugin install` leaves one.
	cpSync(path.resolve('tests/fixtures/mcp-app-demo'), path.join(pluginsDir, 'mcp-app-demo'), {
		recursive: true
	});
	// The example host-route plugin, installed the same way and off until the test turns it on.
	cpSync(path.resolve('tests/fixtures/host-route-demo'), path.join(pluginsDir, 'host-route-demo'), {
		recursive: true
	});
	writeFileSync(
		path.join(pluginsDir, 'installed.json'),
		JSON.stringify({
			schema: 'wheelhouse-installed-plugins.v1',
			plugins: {
				'mcp-app-demo': {
					repository: 'chrisjowen/mcp-app-demo',
					ref: null,
					commit: '0123456789abcdef0123456789abcdef01234567',
					version: '0.1.0',
					installedAt: '2026-10-29T00:00:00Z',
					enabled: true
				},
				'host-route-demo': {
					repository: 'chrisjowen/host-route-demo',
					ref: null,
					commit: '89abcdef0123456789abcdef0123456789abcdef',
					version: '0.1.0',
					installedAt: '2026-10-31T00:00:00Z',
					enabled: true
				}
			}
		})
	);
	// A vault for the bundled Vault plugin to read through dist/wh-vault.js: names only, no values.
	mkdirSync(path.join(stateDir, 'vault'), { mode: 0o700 });
	writeFileSync(
		path.join(stateDir, 'vault', 'vault.json'),
		JSON.stringify({
			schema: 'wh-vault.v1',
			backend: 'keychain',
			secrets: {
				VERCEL_TOKEN: {
					projects: ['wheelhouse'],
					createdAt: '2026-10-28T09:00:00.000Z',
					updatedAt: '2026-10-28T09:00:00.000Z'
				}
			}
		})
	);
	writeFileSync(
		path.join(stateDir, 'vault', 'audit.jsonl'),
		`${JSON.stringify({ at: '2026-10-29T10:00:00.000Z', event: 'run', names: ['VERCEL_TOKEN'], task: 'wh-1', project: 'wheelhouse', program: 'vercel', outcome: 'ok', exit: 0, signal: null })}\n`
	);
	fm.set(
		'snapshot.json',
		snapshotFixture(
			{
				tasks: [taskRow({ id: 'wh-1', state: 'done', pr: 'https://github.com/o/r/pull/7' })],
				backlog: { present: true, records: [backlogRow('wh-2', 'queued')] }
			},
			fm.root
		)
	);
	fm.set('peek.txt', 'worker says hello\n');
	// Firstmate's transcript, in a Claude Code directory of the test's own: one call to the
	// example plugin's MCP server whose tool has an app, and one whose tool has none.
	const claudeProjects = path.join(stateDir, 'claude', 'projects', 'firstmate');
	mkdirSync(claudeProjects, { recursive: true });
	mkdirSync(path.join(fm.root, 'state'), { recursive: true });
	writeFileSync(path.join(fm.root, 'state', '.lock-session'), `${SESSION_ID}\n`);
	const rec = (type: string, uuid: string, content: unknown[]) =>
		JSON.stringify({
			type,
			uuid,
			cwd: fm.root,
			timestamp: '2026-10-29T09:00:00Z',
			message: { id: `m-${uuid}`, role: type, content }
		});
	writeFileSync(
		path.join(claudeProjects, `${SESSION_ID}.jsonl`),
		[
			rec('assistant', 'a1', [
				{
					type: 'tool_use',
					id: 'toolu_app',
					name: 'mcp__demo__show_status',
					input: { name: 'Ada' }
				},
				{ type: 'tool_use', id: 'toolu_plain', name: 'mcp__demo__model_only', input: {} }
			]),
			rec('user', 'u1', [
				{
					type: 'tool_result',
					tool_use_id: 'toolu_app',
					content: [{ type: 'text', text: '{"greeting":"Hello, Ada!","count":41}' }]
				},
				{ type: 'tool_result', tool_use_id: 'toolu_plain', content: 'done' }
			])
		].join('\n') + '\n'
	);
	// A steering message Firstmate sent wh-1, which the worker has read.
	const handled = path.join(fm.root, 'state', 'wh-1.inbox', 'handled');
	mkdirSync(handled, { recursive: true });
	writeFileSync(
		path.join(handled, '001.msg'),
		'schema=fm-task-inbox.v1\nat=2026-10-26T09:00:00Z\n--\nKeep the old route working until the next release.\n'
	);
	// Stands in for the running Firstmate session Wheelhouse shows; the fake's lock names it held.
	firstmateSession = spawn('sleep', ['120'], { stdio: 'ignore' });
	// A `claude` on PATH, as the captain has, so the session is judged on its lock alone;
	// Firstmate runs elsewhere here, so Wheelhouse never starts it.
	const bin = path.join(stateDir, 'bin');
	mkdirSync(bin);
	writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });

	cli = spawn(
		process.execPath,
		[
			CLI,
			'open',
			'--firstmate',
			fm.root,
			'--home',
			fm.root,
			'--port',
			'0',
			'--no-browser',
			'--state-dir',
			stateDir,
			'--plugins-dir',
			pluginsDir
		],
		{
			env: {
				...process.env,
				PATH: `${bin}${path.delimiter}${process.env.PATH}`,
				WHEELHOUSE_NO_GH: '1',
				// Project links is off by default; plugins.json turns it on for this project.
				WHEELHOUSE_CONFIG_DIR: stateDir,
				// Never the captain's own installed plugins.
				WHEELHOUSE_PLUGINS_DIR: pluginsDir,
				WHEELHOUSE_NM_EVIDENCE_DIR: path.join(fm.root, 'none'),
				// Never the machine's own run logs, transcripts or Claude limits.
				WHEELHOUSE_NM_LOGS_DIR: path.join(fm.root, 'none'),
				WHEELHOUSE_NO_USAGE: '1',
				CLAUDE_CONFIG_DIR: path.join(stateDir, 'claude'),
				// Any tmux call stays on a throwaway server, never the captain's or the crew's.
				TMUX: '',
				TMUX_TMPDIR: stateDir,
				WHEELHOUSE_TMUX_SOCKET: `wh-smoke-${process.pid}`
			}
		}
	);
	cli.stdout?.on('data', (d) => (output += d));
	cli.stderr?.on('data', (d) => (output += d));
	base = await waitFor(() => /listening on (http:\/\/127\.0\.0\.1:\d+)\//.exec(output)?.[1]);
});

afterAll(async () => {
	await mcp?.close();
	cli?.kill('SIGKILL');
	firstmateSession?.kill('SIGKILL');
	fm?.cleanup();
	if (stateDir) rmSync(stateDir, { recursive: true, force: true });
});

describe('wheelhouse open', () => {
	it('installs the bundled management skill in Claude user skills', () => {
		const skill = path.join(stateDir, 'claude/skills/manage-wheelhouse');
		expect(readFileSync(path.join(skill, 'SKILL.md'), 'utf8')).toContain('name: manage-wheelhouse');
		expect(readFileSync(path.join(skill, 'references/operations.md'), 'utf8')).toContain(
			'/api/wheelhouse/source'
		);
		expect(output).toContain('Wheelhouse skill installed at');
		expect(existsSync(path.join(fm.root, '.claude/skills/manage-wheelhouse'))).toBe(false);
	});
	it('records what it installed in its manifest and reports it in /api/health', async () => {
		const manifest = JSON.parse(
			readFileSync(path.join(stateDir, 'agent-material/manifest.json'), 'utf8')
		);
		expect(manifest.items['skill:manage-wheelhouse@claude']).toMatchObject({
			kind: 'skill-dir',
			target: path.join(stateDir, 'claude/skills/manage-wheelhouse')
		});
		const health = await (await fetch(`${base}/api/health`)).json();
		expect(health.material).toMatchObject({
			state: 'ok',
			items: [
				{ id: 'skill:manage-wheelhouse@claude', state: 'installed' },
				{ id: 'skill:wheelhouse-preview@claude', state: 'installed' },
				{ id: 'skill:wheelhouse-passage@claude', state: 'installed' },
				{
					id: 'block:wheelhouse@brief-include',
					state: 'installed',
					target: path.join(fm.root, 'config/brief-include.md')
				},
				{ id: 'context:session-start', state: 'installed' }
			],
			drift: []
		});
		expect(readFileSync(path.join(fm.root, 'config/brief-include.md'), 'utf8')).toContain(
			'## Wheelhouse'
		);
	});
	it('binds to loopback and reports compatibility in /api/health', async () => {
		expect(base).toMatch(/^http:\/\/127\.0\.0\.1:/);
		expect(output).toContain('Scripts:    compatible');
		const health = await waitFor(async () => {
			const h = await (await fetch(`${base}/api/health`)).json();
			return h.supervisor.available ? h : undefined;
		});
		expect(health.firstmate).toMatchObject({ compatible: true, home: fm.root });
		expect(health.supervisor.onWatch).toBe(true);
	});

	it('serves the fleet read through fm-fleet-snapshot.sh', async () => {
		const fleet = await waitFor(async () => {
			const f = await (await fetch(`${base}/api/fleet`)).json();
			return f.tasks.length ? f : undefined;
		});
		expect(fleet.stale).toBe(false);
		expect(fleet.tasks.find((t: { id: string }) => t.id === 'wh-1').status).toBe('needs-review');
		expect(fleet.tasks.find((t: { id: string }) => t.id === 'wh-2').status).toBe('queued');
	});

	it('shows Firstmate as already running elsewhere, and starts no second session', async () => {
		// The startup header also starts with "Firstmate:  ", so wait for the status line itself.
		await waitFor(() =>
			output.includes('Firstmate:  Firstmate is running in another terminal') ? true : undefined
		);
		const tmux = spawnSync(
			'tmux',
			['-L', `wh-smoke-${process.pid}`, 'has-session', '-t', '=wh-firstmate'],
			{
				env: { ...process.env, TMUX: '', TMUX_TMPDIR: stateDir }
			}
		);
		expect(tmux.status).not.toBe(0);
	});

	it('renders On deck as one list while All hands is on, and as before once it is off', async () => {
		const token =
			/sessionToken:"([A-Za-z0-9_-]+)"/.exec(await (await fetch(`${base}/`)).text())?.[1] ?? '';
		const allHands = (enabled: boolean) =>
			fetch(`${base}/api/features`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: base,
					'x-wheelhouse-session': token
				},
				body: JSON.stringify({ feature: 'allHands', enabled })
			});
		expect((await allHands(true)).status).toBe(200);
		try {
			const homeHtml = await (await fetch(`${base}/`)).text();
			const sections = [...homeHtml.matchAll(/data-deck-section="(\w+)"/g)].map((m) => m[1]);
			expect(sections).toEqual(['needs', 'under', 'landed']);
			expect(homeHtml).toMatch(
				/id="deck-head-needs"[^>]*>Needs you(?:<!--[^>]*-->)*<span[^>]*>1<\/span>/
			);
			expect(homeHtml).not.toContain('id="rail-tab-under"');
		} finally {
			expect((await allHands(false)).status).toBe(200);
		}
		const after = await (await fetch(`${base}/`)).text();
		expect(after).toMatch(/id="rail-tab-under"[^>]*aria-selected="true"/);
		expect(after).not.toContain('data-deck-section');
	});

	it('renders the home page with the rail, and the task page', async () => {
		const home = await fetch(`${base}/`);
		expect(home.status).toBe(200);
		const homeHtml = await home.text();
		expect(homeHtml).toContain('aria-label="Firstmate"');
		// On deck opens on Under way; the ready pull request counts on the Needs you tab.
		expect(homeHtml).toContain('1 thing needs you.');
		expect(homeHtml).toMatch(/id="rail-tab-under"[^>]*aria-selected="true"/);
		expect(homeHtml).toMatch(/>Needs you(?:<!--[^>]*-->)*<span[^>]*>1<\/span>/);
		const taskPage = await fetch(`${base}/tasks/wh-1`);
		expect(taskPage.status).toBe(200);
		const taskHtml = await taskPage.text();
		expect(taskHtml).toContain('Review evidence');
		expect(taskHtml).toContain('No screenshots saved');
		expect(taskHtml).toContain('No live preview reported');
		// The overview sits to the right of the tabs (above them on a phone, by its CSS order).
		expect(taskHtml.indexOf('Review evidence')).toBeGreaterThan(
			taskHtml.indexOf('aria-label="Timeline"')
		);
		expect((await fetch(`${base}/api/tasks/nope`)).status).toBe(404);
	});

	it('sends the old PR review address to the pull request, with no review plugin on', async () => {
		const review = await fetch(`${base}/tasks/wh-1/review`, { redirect: 'manual' });
		expect(review.status).toBe(307);
		expect(review.headers.get('location')).toBe('https://github.com/o/r/pull/7');
		const none = await fetch(`${base}/tasks/nope/review`, { redirect: 'manual' });
		expect(none.headers.get('location')).toBe('/tasks/nope');
	});

	it('renders the Harbour’s project cards, and a project’s own page with its work', async () => {
		// The Harbour is every project's card; the project's card names what waits on you.
		const board = await fetch(`${base}/harbour`);
		expect(board.status).toBe(200);
		const harbourHtml = await board.text();
		expect(harbourHtml).toContain('data-project="wheelhouse"');
		expect(harbourHtml).toContain('Pull request #7 is ready for your review.');
		// The old Projects page and a project-scoped Harbour now open the project's page.
		const old = await fetch(`${base}/projects`, { redirect: 'manual' });
		expect(old.headers.get('location')).toBe('/harbour');
		const scoped = await fetch(`${base}/harbour?project=wheelhouse`, { redirect: 'manual' });
		expect(scoped.headers.get('location')).toBe('/projects/wheelhouse');
		const projectPage = await fetch(`${base}/projects/wheelhouse`);
		expect(projectPage.status).toBe(200);
		const projectHtml = await projectPage.text();
		expect(projectHtml).toContain('Your move');
		// wh-1 waits on the captain's review with no screenshots or preview yet: said plainly.
		expect(projectHtml).toContain('No screenshots saved');
		expect(projectHtml).toContain('No live preview reported');
	});

	it('checks a task’s preview before embedding it, and says when there is none', async () => {
		const r = await fetch(`${base}/api/tasks/wh-1/preview`);
		expect(r.status).toBe(200);
		expect(r.headers.get('cache-control')).toBe('no-store');
		expect(await r.json()).toMatchObject({ url: null, state: 'none' });
		expect((await fetch(`${base}/api/tasks/nope/preview`)).status).toBe(404);
	});

	it('shows the build: the conversation, the checks and the docs', async () => {
		const d = await (await fetch(`${base}/api/tasks/wh-1`)).json();
		expect(d.build.conversation).toMatchObject({
			available: true,
			value: [
				{
					kind: 'steer',
					from: 'firstmate',
					title: 'Keep the old route working until the next release.',
					outcome: { state: 'read' }
				}
			]
		});
		expect(d.build.checks.available).toBe(false);
		// The old Conversation tab's link opens the timeline, where the conversation now is.
		const html = await (await fetch(`${base}/tasks/wh-1?tab=talk`)).text();
		expect(html).toContain('Keep the old route working until the next release.');
		expect(html).toContain('id="tab-timeline"');
		expect(html).not.toContain('id="tab-checks"');
		expect(html).not.toContain('id="tab-log"');
		// The overview's way back opens Harbour for the task's project, not the home page.
		expect(html).toMatch(/href="\/harbour\?project=[^"]+"/);
		expect(html).not.toMatch(/href="\/\?project=/);
		// The reader shows only a doc the task's list names.
		const doc = await fetch(`${base}/tasks/wh-1/doc?path=${encodeURIComponent('../secret.md')}`);
		expect(doc.status).toBe(200);
		expect(await doc.text()).toContain('This document cannot be shown');
	});

	it('shows the instructions the worker was given first, from its brief', async () => {
		const dir = path.join(fm.root, 'data', 'wh-1');
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			path.join(dir, 'brief.md'),
			"# Task\n## Captain's intent\nmake the gateway faster\n\n## Firstmate spec\n- Cache the routes.\n\n# Rules\nNever push to main.\n"
		);
		const d = await (await fetch(`${base}/api/tasks/wh-1`)).json();
		expect(d.brief).toMatchObject({
			available: true,
			value: {
				path: 'data/wh-1/brief.md',
				intent: 'make the gateway faster',
				spec: '- Cache the routes.',
				mate: null
			}
		});
		const html = await (await fetch(`${base}/tasks/wh-1`)).text();
		expect(html.indexOf('make the gateway faster')).toBeGreaterThan(0);
		expect(html.indexOf('make the gateway faster')).toBeLessThan(
			html.indexOf('data-stage="queued"')
		);
	});

	it('reads a Markdown file Firstmate names, and nothing outside its folders', async () => {
		const dir = path.join(fm.root, 'data', 'wh-1');
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, 'report.md'), '# Gateway design\n\n![shot](shot.png)\n');
		writeFileSync(path.join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		const outside = mkdtempSync(path.join(tmpdir(), 'wh-smoke-outside-'));
		writeFileSync(path.join(outside, 'secret.md'), '# Secret\n');
		const read = (p: string) => fetch(`${base}/files?path=${encodeURIComponent(p)}`);
		const ok = await read('data/wh-1/report.md');
		expect(ok.status).toBe(200);
		const html = await ok.text();
		expect(html).toContain('Gateway design');
		expect(html).toContain('data/wh-1/report.md');
		for (const p of [path.join(outside, 'secret.md'), '../../secret.md']) {
			const no = await (await read(p)).text();
			expect(no).toContain('This document cannot be shown');
			expect(no).not.toContain('# Secret');
		}
		const img = await fetch(
			`${base}/api/files?path=${encodeURIComponent(path.join(dir, 'shot.png'))}`
		);
		expect(img.status).toBe(200);
		expect(img.headers.get('content-type')).toBe('image/png');
		expect(img.headers.get('x-content-type-options')).toBe('nosniff');
		const refused = await fetch(
			`${base}/api/files?path=${encodeURIComponent(path.join(outside, 'secret.md'))}`
		);
		expect(refused.status).toBe(403);
		rmSync(outside, { recursive: true, force: true });
	});

	it('renders the insight pages, reading no real usage or limits', async () => {
		const decisions = await fetch(`${base}/decisions`);
		expect(decisions.status).toBe(200);
		expect(await decisions.text()).toContain('Decided for you');
		const time = await fetch(`${base}/time`);
		expect(time.status).toBe(200);
		expect(await time.text()).toContain('Where time went');
		const headroom = await fetch(`${base}/headroom`);
		expect(headroom.status).toBe(200);
		const html = await headroom.text();
		expect(html).toContain('Reading Claude’s limits is turned off.');
		expect(html).toContain('Wheelhouse is not reading Claude Code’s transcripts.');
		const rail = await fetch(`${base}/api/insights`);
		expect(rail.status).toBe(200);
		expect(await rail.json()).toMatchObject({
			schema: 'wheelhouse-rail-insights.v1',
			allowance: { state: 'unavailable' }
		});
	});

	it('serves bounded worker output on request', async () => {
		const out = await (await fetch(`${base}/api/tasks/wh-1/output?lines=10`)).json();
		expect(out).toMatchObject({ available: true, lines: ['worker says hello'], requested: 10 });
		const queued = await (await fetch(`${base}/api/tasks/wh-2/output`)).json();
		expect(queued.available).toBe(false);
	});

	it('loads the bundled plugins and renders their slots', async () => {
		const plugins = await (await fetch(`${base}/api/plugins`)).json();
		expect(plugins.plugins).toEqual([
			// Fleet: one switch for the whole of Wheelhouse, off by default.
			expect.objectContaining({
				id: 'fleet',
				state: 'loaded',
				source: 'builtin',
				enabledByDefault: false,
				perProject: false
			}),
			expect.objectContaining({ id: 'github-issues', state: 'loaded', source: 'builtin' }),
			expect.objectContaining({
				id: 'project-links',
				state: 'loaded',
				source: 'builtin',
				repository: null,
				commit: null
			}),
			expect.objectContaining({
				id: 'shared-review',
				state: 'loaded',
				source: 'builtin',
				enabledByDefault: false
			}),
			expect.objectContaining({ id: 'vault', state: 'loaded', source: 'builtin' }),
			expect.objectContaining({
				id: 'host-route-demo',
				state: 'loaded',
				source: 'installed',
				hostRoutes: ['{port}.localhost'],
				addressRewrites: ['{port}.localhost']
			}),
			expect.objectContaining({
				id: 'mcp-app-demo',
				state: 'loaded',
				source: 'installed',
				repository: 'chrisjowen/mcp-app-demo'
			})
		]);
		// The home has no improve to suggest.
		expect(plugins.enabled.wheelhouse).toEqual(['project-links', 'vault', 'mcp-app-demo']);
		expect(plugins.suggested).toEqual([]);
		// Once the home uses improve, the Plugins page and its Improvements page say how to install it.
		const improveJson = path.join(fm.root, '.harness', 'improve.json');
		mkdirSync(path.dirname(improveJson), { recursive: true });
		writeFileSync(improveJson, '{}');
		try {
			const again = await (await fetch(`${base}/api/plugins`)).json();
			expect(again.suggested.map((s: { command: string }) => s.command)).toEqual([
				'wheelhouse plugin install chrisjowen/improve'
			]);
			for (const at of ['/settings/plugins', '/plugins/improve/improvements']) {
				const html = await (await fetch(`${base}${at}`)).text();
				expect(html, at).toContain('Install the improve plugin');
				expect(html, at).toContain('wheelhouse plugin install chrisjowen/improve');
			}
		} finally {
			rmSync(improveJson);
		}
		const slots = await (await fetch(`${base}/api/slots?task=wh-1`)).json();
		expect(slots.entries.map((e: { slot: string }) => e.slot)).toContain('task.section');
		const taskHtml = await (await fetch(`${base}/tasks/wh-1`)).text();
		expect(taskHtml).toContain('data-slot="task.section"');
		expect(taskHtml.indexOf('data-slot="task.section"')).toBeGreaterThan(
			taskHtml.indexOf('aria-label="Timeline"')
		);
		const card = (await (await fetch(`${base}/api/slots?project=wheelhouse`)).json()).entries.find(
			(e: { key: string }) => e.key === 'project-links/summary@wheelhouse'
		);
		expect(card).toMatchObject({ render: { element: 'project-links-summary' } });
		const bundle = await fetch(`${base}${card.ui}`);
		expect(bundle.status).toBe(200);
		expect(bundle.headers.get('content-type')).toContain('text/javascript');
		const tab = await fetch(`${base}/harbour?project=wheelhouse&tab=project-links%2Flinks`);
		expect(tab.status).toBe(200);
		expect(await tab.text()).toContain('data-slot="project.tab"');
		expect((await fetch(`${base}/api/slots?task=a&project=b`)).status).toBe(400);
	});

	it('hosts a plugin’s MCP app: its server over HTTP, its UI from a sandbox on another origin', async () => {
		const html = await (await fetch(`${base}/`)).text();
		const token = /sessionToken:"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? '';
		const trusted = { origin: base, 'x-wheelhouse-session': token };
		const apps = (op: string, body: object, headers: Record<string, string> = trusted) =>
			fetch(`${base}/api/apps/${op}`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body)
			});
		const ref = { plugin: 'mcp-app-demo', contribution: 'status' };

		// Every app request reaching an MCP server needs the served Origin and the session token.
		expect((await apps('open', ref, {})).status).toBe(403);
		expect((await apps('run', ref, { 'x-wheelhouse-session': token })).status).toBe(403);
		expect(mcp!.state.initialize).toHaveLength(0);

		const open = await (await apps('open', ref)).json();
		expect(open).toMatchObject({
			state: 'ready',
			server: { id: 'demo', title: 'Demo server' },
			tool: { name: 'show_status' },
			csp: { connectDomains: ['https://api.example.com'] },
			input: { name: expect.stringMatching(/^the captain \(\d+ tasks? in the fleet\)$/) }
		});
		expect(open.html).toContain('ui/initialize');
		expect(mcp!.state.initialize[0]).toMatchObject({
			capabilities: { extensions: { 'io.modelcontextprotocol/ui': expect.any(Object) } },
			clientInfo: { name: 'wheelhouse' }
		});
		expect(output).toContain('MCP app mcp-app-demo/demo ui://demo/status.html opened with:');

		// The sandbox is its own loopback origin, serving the proxy under the app's policy.
		const sandbox = new URL(open.sandbox);
		expect(sandbox.hostname).toBe('127.0.0.1');
		expect(sandbox.origin).not.toBe(base);
		sandbox.searchParams.set('host', base);
		const page = await fetch(sandbox);
		expect(page.status).toBe(200);
		expect(page.headers.get('content-security-policy')).toContain(
			`connect-src 'self' https://api.example.com; frame-src 'none'`
		);
		expect(page.headers.get('content-security-policy')).toContain(`frame-ancestors ${base}`);
		expect((await fetch(`${sandbox.origin}/api/fleet`)).status).toBe(404);
		// It serves no policy but the one Wheelhouse signed.
		sandbox.searchParams.set('csp', JSON.stringify({ connectDomains: ['https://evil.example'] }));
		expect((await fetch(sandbox)).status).toBe(400);
		// The sandbox's origin cannot change anything in Wheelhouse, even with the token.
		const fromSandbox = { origin: sandbox.origin, 'x-wheelhouse-session': token };
		expect(
			(await apps('call', { ...ref, name: 'bump_count', confirmed: true }, fromSandbox)).status
		).toBe(403);

		expect(await (await apps('run', ref)).json()).toMatchObject({
			ok: true,
			result: { structuredContent: { greeting: `Hello, ${open.input.name}!` } }
		});
		expect((await apps('call', { ...ref, name: 'refresh_status' })).status).toBe(200);
		expect((await apps('call', { ...ref, name: 'model_only' })).status).toBe(403);
		const ask = await apps('call', { ...ref, name: 'bump_count' });
		expect(ask.status).toBe(409);
		expect(await ask.json()).toMatchObject({ confirm: { title: 'Bump the count' } });
		expect((await apps('call', { ...ref, name: 'bump_count', confirmed: true })).status).toBe(200);
		expect((await apps('read', { ...ref, uri: 'ui://demo/status.html' })).status).toBe(200);
		expect(mcp!.state.calls.map((c: { name: string }) => c.name)).toEqual([
			'show_status',
			'refresh_status',
			'bump_count'
		]);
		expect(output).toContain(
			'MCP app mcp-app-demo/demo: the app called bump_count (the captain agreed).'
		);
		expect((await apps('open', { ...ref, contribution: 'nope' })).status).toBe(404);

		// In the chat: an app under Firstmate's call to the server, with that call's arguments and
		// result from its transcript (followed while a page has the chat open), its UI read anew.
		const ac = new AbortController();
		const feed = await fetch(`${base}/api/firstmate/chat`, { signal: ac.signal });
		const reader = feed.body!.getReader();
		let events = '';
		while (!events.includes('toolu_app'))
			events += new TextDecoder().decode((await reader.read()).value);
		ac.abort();
		const calls = ['toolu_app', 'toolu_plain', 'toolu_nope'];
		expect((await apps('chat', { calls }, {})).status).toBe(403);
		expect(await (await apps('chat', { calls })).json()).toEqual({
			schema: 'wheelhouse-chat-apps.v1',
			apps: {
				toolu_app: {
					plugin: 'mcp-app-demo',
					server: { id: 'demo', title: 'Demo server' },
					title: 'Show status'
				}
			}
		});
		const chat = { chat: 'toolu_app' };
		const before = mcp!.state.calls.length;
		expect(await (await apps('open', chat)).json()).toMatchObject({
			state: 'ready',
			tool: { name: 'show_status' },
			input: { name: 'Ada' },
			sandbox: open.sandbox
		});
		expect(await (await apps('run', chat)).json()).toMatchObject({
			ok: true,
			result: { structuredContent: { greeting: 'Hello, Ada!', count: 41 } }
		});
		expect(mcp!.state.calls).toHaveLength(before);
		expect((await apps('call', { ...chat, name: 'model_only' })).status).toBe(403);
		expect((await apps('open', { chat: 'toolu_plain' })).status).toBe(200);
		expect((await apps('open', { chat: 'toolu_nope' })).status).toBe(404);

		const nav = await (await fetch(`${base}/plugins/mcp-app-demo/status`)).text();
		expect(nav).toContain('data-slot="nav.page"');
		expect(nav).toContain('Demo status');

		// With its server down, the app offers to start the service it runs on.
		await mcp!.close();
		mcp = null;
		expect(await (await apps('open', ref)).json()).toMatchObject({
			state: 'service',
			service: { plugin: 'mcp-app-demo', service: 'mcp', state: 'stopped', launchable: true }
		});
	});

	it('shows the vault by name through the bundled wh-vault, never a value', async () => {
		const fleetSlots = (await (await fetch(`${base}/api/slots`)).json()).entries;
		const page = fleetSlots.find((e: { key: string }) => e.key === 'vault/overview');
		expect(page).toMatchObject({
			slot: 'nav.page',
			title: 'Vault',
			render: { component: 'vault/overview' },
			content: { available: true, value: { secrets: [{ name: 'VERCEL_TOKEN' }] } }
		});
		const html = await (await fetch(`${base}/plugins/vault/overview`)).text();
		expect(html).toContain('VERCEL_TOKEN');
		const tab = (await (await fetch(`${base}/api/slots?project=wheelhouse`)).json()).entries.find(
			(e: { key: string }) => e.key === 'vault/secrets@wheelhouse'
		);
		expect(tab).toMatchObject({ slot: 'project.tab', content: { available: true } });
		const used = (await (await fetch(`${base}/api/slots?task=wh-1`)).json()).entries.find(
			(e: { key: string }) => e.key === 'vault/used'
		);
		expect(JSON.stringify(used.content.value)).toContain('VERCEL_TOKEN');
	});

	it('changes the vault only for its own pages, through the bundled wh-vault', async () => {
		const html = await (await fetch(`${base}/plugins/vault/overview`)).text();
		const token = /sessionToken:"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? '';
		const change = (body: object, headers: Record<string, string>) =>
			fetch(`${base}/api/vault`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(body)
			});
		const set = { action: 'set', name: 'OTHER', value: 'not-a-real-value', projects: [] };
		// Another site, or a caller without this launch's session token, changes nothing.
		expect(
			(await change(set, { origin: 'http://evil.example', 'x-wheelhouse-session': token })).status
		).toBe(403);
		expect((await change(set, { origin: base })).status).toBe(403);
		const trusted = { origin: base, 'x-wheelhouse-session': token };
		const bad = await change({ action: 'set', name: '1x', value: 'not-a-real-value' }, trusted);
		expect(bad.status).toBe(400);
		expect(await bad.text()).not.toContain('not-a-real-value');
		// The vault is read through wh-vault before any change: a name it does not hold is refused.
		const missing = await change({ action: 'remove', name: 'NOT_THERE' }, trusted);
		expect(missing.status).toBe(404);
		expect(missing.headers.get('cache-control')).toBe('no-store');
		expect((await missing.json()).message).toBe('The vault has no secret named NOT_THERE.');
	});

	it('serves one changed file’s diff, honestly unavailable without a worktree', async () => {
		expect((await fetch(`${base}/api/tasks/wh-1/diff`)).status).toBe(400);
		expect((await fetch(`${base}/api/tasks/nope/diff?path=a.txt`)).status).toBe(404);
		const res = await fetch(`${base}/api/tasks/wh-1/diff?path=${encodeURIComponent('../x')}`);
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('no-store');
		const d = await res.json();
		expect(d.available).toBe(false);
		expect(d.reason).toMatch(/worktree is gone/);
	});

	it('streams fleet and health over SSE', async () => {
		const ac = new AbortController();
		const res = await fetch(`${base}/api/events`, { signal: ac.signal });
		expect(res.headers.get('content-type')).toContain('text/event-stream');
		const reader = res.body!.getReader();
		let text = '';
		while (!text.includes('event: health'))
			text += new TextDecoder().decode((await reader.read()).value);
		ac.abort();
		expect(text).toContain('event: fleet');
	});

	it('refuses requests addressed to a foreign host (DNS rebinding)', async () => {
		const status = (host: string) =>
			new Promise<number | undefined>((resolve, reject) => {
				const req = request(`${base}/api/fleet`, { headers: { host } }, (res) => {
					res.resume();
					resolve(res.statusCode);
				});
				req.on('error', reject);
				req.end();
			});
		const port = new URL(base).port;
		expect(await status(`evil.example:${port}`)).toBe(421);
		expect(await status(`localhost:${port}`)).toBe(200);
	});

	it('hands a *.localhost host to a plugin’s host route, and shows addresses there, only while it is on', async () => {
		const host = `5173.localhost:${new URL(base).port}`;
		const get = (path: string) =>
			new Promise<{ status?: number; body: string }>((resolve, reject) => {
				const req = request(`${base}${path}`, { headers: { host } }, (res) => {
					let body = '';
					res.on('data', (c) => (body += c));
					res.on('end', () => resolve({ status: res.statusCode, body }));
				});
				req.on('error', reject);
				req.end();
			});
		const echo = (origin: string) =>
			new Promise<string>((resolve, reject) => {
				const ws = new WebSocket(`${base.replace('http', 'ws')}/live`, {
					headers: { host },
					origin
				});
				ws.on('open', () => ws.send('ping'));
				ws.on('message', (m) => {
					resolve(String(m));
					ws.terminate();
				});
				ws.on('unexpected-response', (_q, r) => reject(new Error(`refused ${r.statusCode}`)));
				ws.on('error', reject);
			});
		const configFile = path.join(stateDir, 'plugins.json');
		const saved = readFileSync(configFile, 'utf8');
		try {
			// Off (its default): refused as any foreign Host is, and pages show addresses as reported.
			expect(await get('/')).toMatchObject({ status: 421 });
			await expect(echo(`http://${host}`)).rejects.toThrow('refused 421');
			expect(await (await fetch(`${base}/`)).text()).toContain('addressRewrites:[]');

			const config = JSON.parse(saved);
			config.plugins['host-route-demo'] = { enabled: true };
			writeFileSync(configFile, JSON.stringify(config));
			const page = await waitFor(async () => {
				const r = await get('/app/route?x=1');
				return r.status === 200 ? r : undefined;
			});
			expect(JSON.parse(page.body)).toMatchObject({
				method: 'GET',
				url: '/app/route?x=1',
				port: 5173,
				origin: `http://${host}`,
				reservedPorts: expect.arrayContaining([Number(new URL(base).port)])
			});
			expect(await echo(`http://${host}`)).toBe('echo ping on 5173');
			// Core still refuses a socket or a change from another origin before the plugin sees it.
			await expect(echo('http://evil.example')).rejects.toThrow('refused 403');
			expect(await (await fetch(`${base}/`)).text()).toContain(
				'addressRewrites:["{port}.localhost"]'
			);
		} finally {
			writeFileSync(configFile, saved);
		}
	});

	describe('talking to Firstmate', () => {
		let token = '';
		const post = (key: string | null, body: unknown, headers: Record<string, string> = {}) =>
			fetch(`${base}/api/firstmate/messages`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					...(key ? { 'idempotency-key': key } : {}),
					...headers
				},
				body: JSON.stringify(body)
			});
		const trusted = () => ({ origin: base, 'x-wheelhouse-session': token });

		it('serves the home page with this launch’s session token', async () => {
			const html = await (await fetch(`${base}/`)).text();
			token = /sessionToken:"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? '';
			expect(token).toHaveLength(43);
			const health = await (await fetch(`${base}/api/health`)).json();
			expect(health.messaging).toMatchObject({ available: true });
			expect(health.messaging.store.startsWith(stateDir)).toBe(true);
		});

		it('retires the former Discord Gateway API, and leaves its settings alone', async () => {
			expect((await fetch(`${base}/api/gateway`)).status).toBe(404);
			expect(readFileSync(retiredGatewaySettings, 'utf8')).toBe(retiredGatewaySettingsContents);
		});

		it('does not register the retired Discord CLI command', () => {
			const help = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8' });
			expect(help.status).toBe(0);
			expect(help.stdout).not.toMatch(/^ {2}gateway\s/m);
		});

		it('takes a file attached in the chat, up past the adapter’s default body limit', async () => {
			const upload = (body: Uint8Array<ArrayBuffer>, headers: Record<string, string>) =>
				fetch(`${base}/api/firstmate/uploads`, {
					method: 'POST',
					headers: {
						'content-type': 'application/octet-stream',
						'x-wheelhouse-filetype': 'image/png',
						'x-wheelhouse-filename': encodeURIComponent('big shot.png'),
						...headers
					},
					body
				});
			// A PNG of 2 MB: four times adapter-node's default 512 KB limit.
			const png = new Uint8Array(2 * 1024 * 1024);
			png.set([137, 80, 78, 71, 13, 10, 26, 10]);
			// Refused on its headers; a small body, since an unread 2 MB one leaves the connection
			// the next request reuses hanging on Linux.
			expect((await upload(png.slice(0, 8), { origin: base })).status).toBe(403);
			const res = await upload(png, trusted());
			expect(res.status).toBe(201);
			const a = await res.json();
			expect(a).toMatchObject({ name: 'big shot.png', size: png.length, type: 'image/png' });
			// In Wheelhouse's own state directory, never Firstmate's home or a project.
			expect(a.path.startsWith(path.join(stateDir, 'uploads') + '/')).toBe(true);
			expect(readFileSync(a.path).length).toBe(png.length);
			const [day, id, name] = a.path.split('/').slice(-3);
			const thumb = await fetch(
				`${base}/api/firstmate/uploads/${day}/${id}/${encodeURIComponent(name)}`
			);
			expect(thumb.status).toBe(200);
			expect(thumb.headers.get('content-type')).toBe('image/png');
			expect(thumb.headers.get('x-content-type-options')).toBe('nosniff');
		});

		it('takes a plain-text file attached in the chat', async () => {
			// Sent as the chat sends it: an opaque body, the file's type in its own header.
			const res = await fetch(`${base}/api/firstmate/uploads`, {
				method: 'POST',
				headers: {
					'content-type': 'application/octet-stream',
					'x-wheelhouse-filetype': 'text/plain',
					'x-wheelhouse-filename': encodeURIComponent('notes.txt'),
					...trusted()
				},
				body: 'some notes\n'
			});
			expect(res.status).toBe(201);
			const a = await res.json();
			expect(a).toMatchObject({ name: 'notes.txt', size: 11, type: 'text/plain' });
			expect(readFileSync(a.path, 'utf8')).toBe('some notes\n');
		});

		it('refuses a send without the served Origin or the session token', async () => {
			const msg = { text: 'should not arrive' };
			expect((await post('wh-smoke-x', msg)).status).toBe(403);
			expect((await post('wh-smoke-x', msg, { origin: 'http://evil.example' })).status).toBe(403);
			expect((await post('wh-smoke-x', msg, { origin: base })).status).toBe(403);
			expect(
				(await post('wh-smoke-x', msg, { origin: base, 'x-wheelhouse-session': 'nope' })).status
			).toBe(403);
			expect(fm.notes()).toHaveLength(0);
		});

		it('streams the Firstmate session’s state for the chat', async () => {
			const ac = new AbortController();
			const res = await fetch(`${base}/api/firstmate/chat`, { signal: ac.signal });
			expect(res.headers.get('content-type')).toContain('text/event-stream');
			const reader = res.body!.getReader();
			let text = '';
			while (!text.includes('event: session'))
				text += new TextDecoder().decode((await reader.read()).value);
			ac.abort();
			const data = JSON.parse(/event: session\ndata: (.*)\n/.exec(text)![1]);
			expect(data).toMatchObject({ state: 'external', canSend: false });
		});

		it('offers the captain’s personal skills and Claude Code’s commands when Firstmate has none of its own', async () => {
			const { commands } = await (await fetch(`${base}/api/firstmate/commands`)).json();
			expect(commands.map((c: { name: string; source: string }) => [c.name, c.source])).toEqual([
				['manage-wheelhouse', 'personal'],
				['wheelhouse-passage', 'personal'],
				['wheelhouse-preview', 'personal'],
				['compact', 'builtin'],
				['clear', 'builtin'],
				['context', 'builtin']
			]);
		});

		it('guards typing into the session, and never types into one it does not own', async () => {
			const send = (
				path: string,
				headers: Record<string, string>,
				body: unknown = { text: 'hi' }
			) =>
				fetch(`${base}/api/firstmate/${path}`, {
					method: 'POST',
					headers: { 'content-type': 'application/json', ...headers },
					body: JSON.stringify(body)
				});
			for (const path of ['input', 'interrupt', 'pick', 'start']) {
				expect((await send(path, {})).status).toBe(403);
				expect((await send(path, { origin: base })).status).toBe(403);
				expect(
					(await send(path, { origin: 'http://evil.example', 'x-wheelhouse-session': token }))
						.status
				).toBe(403);
			}
			// Past the guard: Firstmate runs elsewhere (its lock is held), so nothing is typed or started.
			expect((await send('input', trusted())).status).toBe(409);
			expect((await send('interrupt', trusted())).status).toBe(409);
			expect((await send('pick', trusted(), { signature: 'x', press: 1 })).status).toBe(409);
			const started = await send('start', trusted());
			expect(started.status).toBe(200);
			expect((await started.json()).state).toBe('external');
		});

		it('guards Firstmate’s terminal on the WebSocket upgrade', async () => {
			const upgrade = (urlPath: string, protocols: string[], origin?: string) =>
				new Promise<number>((resolve) => {
					const ws = new WebSocket(`${base.replace('http', 'ws')}${urlPath}`, protocols, {
						...(origin ? { origin } : {})
					});
					ws.once('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0));
					ws.once('open', () => {
						ws.close();
						resolve(101);
					});
					ws.once('error', () => resolve(-1));
				});
			const terminal = '/api/firstmate/terminal';
			const protocol = 'wheelhouse.terminal.v1';
			const withToken = [protocol, `wheelhouse.token.${token}`];
			expect(await upgrade(terminal, [protocol], base)).toBe(403);
			expect(await upgrade(terminal, [protocol, 'wheelhouse.token.nope'], base)).toBe(403);
			expect(await upgrade(terminal, withToken)).toBe(403);
			expect(await upgrade(terminal, withToken, 'http://evil.example')).toBe(403);
			// Past the guard, only the session Wheelhouse runs is attached to; this one runs elsewhere.
			expect(await upgrade(terminal, withToken, base)).toBe(409);
			// Nothing else upgrades.
			expect(await upgrade('/api/firstmate/chat', withToken, base)).toBe(404);
		});

		it('sends once per request id, with task context as a body prefix', async () => {
			const msg = { text: 'What is left before this can land?', taskId: 'wh-1' };
			const first = await post('wh-smoke-1', msg, trusted());
			expect(first.status).toBe(201);
			const a = await first.json();
			expect(a).toMatchObject({
				replay: false,
				message: { delivery: 'delivered', taskId: 'wh-1' }
			});
			const again = await post('wh-smoke-1', msg, trusted());
			expect(again.status).toBe(200);
			const b = await again.json();
			expect(b).toMatchObject({ replay: true, message: { noteId: a.message.noteId } });
			expect(fm.notes().map((n) => n.body)).toEqual([
				'Re: wh-1\nWhat is left before this can land?'
			]);
			expect((await post('wh-smoke-1', { text: 'different' }, trusted())).status).toBe(422);
			expect((await post(null, msg, trusted())).status).toBe(400);
		});

		it('shows acknowledgement and Firstmate’s recorded reply from its receipts', async () => {
			const noteId = fm.notes()[0].id;
			fm.ack(noteId);
			fm.reply(noteId, 'One fixture left. PR: https://github.com/o/r/pull/7');
			const view = await waitFor(async () => {
				const v = await (await fetch(`${base}/api/firstmate/messages`)).json();
				return v.messages[0]?.reply ? v : undefined;
			});
			expect(view.messages).toEqual([
				expect.objectContaining({
					requestId: 'wh-smoke-1',
					delivery: 'delivered',
					acknowledged: true,
					reply: expect.objectContaining({
						body: 'One fixture left. PR: https://github.com/o/r/pull/7'
					})
				})
			]);
			const stored = readdirSync(path.join(stateDir, 'homes'));
			expect(stored).toHaveLength(1);
			// The reply can show before the store has saved the cursor that read it.
			const record = await waitFor(() => {
				const r = JSON.parse(
					readFileSync(path.join(stateDir, 'homes', stored[0], 'messages.json'), 'utf8')
				);
				return r.receiptCursor ? r : undefined;
			});
			expect(record).toMatchObject({ home: fm.root, receiptCursor: '000000000001' });
		});

		it('streams messages over SSE', async () => {
			const ac = new AbortController();
			const res = await fetch(`${base}/api/events`, { signal: ac.signal });
			const reader = res.body!.getReader();
			let text = '';
			while (!text.includes('event: messages'))
				text += new TextDecoder().decode((await reader.read()).value);
			ac.abort();
			expect(text).toContain('wh-smoke-1');
		});
	});

	it('restarts its own server when it dies, on the same port, and leaves Firstmate alone', async () => {
		/** Which server process answers the live stream. */
		const instance = async () => {
			const ac = new AbortController();
			const res = await fetch(`${base}/api/events`, { signal: ac.signal });
			const reader = res.body!.getReader();
			let text = '';
			while (!text.includes('event: fleet'))
				text += new TextDecoder().decode((await reader.read()).value);
			ac.abort();
			return JSON.parse(/event: server\ndata: (.*)\n/.exec(text)![1]).id as string;
		};
		// Simulate an unchanged managed skill from the preceding installed release.
		const skill = path.join(stateDir, 'claude/skills/manage-wheelhouse');
		const receiptFile = path.join(skill, '.wheelhouse-managed.json');
		const receipt = JSON.parse(readFileSync(receiptFile, 'utf8'));
		writeFileSync(path.join(skill, 'SKILL.md'), 'previous bundled skill');
		receipt.version = 'previous';
		receipt.files['SKILL.md'] = createHash('sha256').update('previous bundled skill').digest('hex');
		writeFileSync(receiptFile, JSON.stringify(receipt));
		const before = await instance();
		const server = spawnSync('pgrep', ['-P', String(cli.pid)])
			.stdout.toString()
			.trim();
		expect(server).toMatch(/^\d+$/);
		process.kill(Number(server), 'SIGKILL');
		await waitFor(() =>
			output.includes('was stopped by SIGKILL; restarting it') ? true : undefined
		);
		const after = await waitFor(() => instance().catch(() => undefined));
		expect(after).not.toBe(before);
		expect(readFileSync(path.join(skill, 'SKILL.md'), 'utf8')).toContain('name: manage-wheelhouse');
		expect(output).toContain('Wheelhouse skill updated at');
		expect(output).toContain(
			'Firstmate:  left as it is; Wheelhouse only restarted its own server.'
		);
		expect(cli.exitCode).toBeNull();
		expect(firstmateSession.exitCode).toBeNull();
		expect(firstmateSession.signalCode).toBeNull();
		const tmux = spawnSync(
			'tmux',
			['-L', `wh-smoke-${process.pid}`, 'has-session', '-t', '=wh-firstmate'],
			{ env: { ...process.env, TMUX: '', TMUX_TMPDIR: stateDir } }
		);
		expect(tmux.status).not.toBe(0);
	});

	it('restarts to load a plugin a plugin command turned on', async () => {
		// An installed plugin, turned off, as `wheelhouse plugin install` and `disable` leave one.
		const demo = path.join(pluginsDir, 'smoke-demo');
		mkdirSync(path.join(demo, '.wheelhouse-plugin'), { recursive: true });
		writeFileSync(
			path.join(demo, '.wheelhouse-plugin', 'plugin.json'),
			JSON.stringify({
				name: 'smoke-demo',
				version: '0.1.0',
				wheelhouse: { apiVersion: 1, server: 'server.mjs', contributions: [] }
			})
		);
		writeFileSync(
			path.join(demo, 'server.mjs'),
			'export default { providers: [], contributions: [] };\n'
		);
		writeFileSync(
			path.join(pluginsDir, 'installed.json'),
			JSON.stringify({
				schema: 'wheelhouse-installed-plugins.v1',
				plugins: {
					...JSON.parse(readFileSync(path.join(pluginsDir, 'installed.json'), 'utf8')).plugins,
					'smoke-demo': {
						repository: 'acme/smoke-demo',
						ref: null,
						commit: '0'.repeat(40),
						version: '0.1.0',
						installedAt: '2026-10-29T00:00:00.000Z',
						enabled: false
					}
				}
			})
		);
		const from = output.length;
		const { stdout } = await promisify(execFile)(process.execPath, [
			CLI,
			'plugin',
			'--plugins-dir',
			pluginsDir,
			'--config-dir',
			stateDir,
			'enable',
			'smoke-demo'
		]);
		expect(stdout).toContain(`Restarting Wheelhouse at ${base}/ to load smoke-demo.`);
		// Started with --port 0, it comes back on the port it first listened on.
		expect(
			await waitFor(
				() => /server is back on (http:\/\/127\.0\.0\.1:\d+)\//.exec(output.slice(from))?.[1]
			)
		).toBe(base);
		expect(output.slice(from)).toContain('Restarting Wheelhouse…');
		const plugins = await (await fetch(`${base}/api/plugins`)).json();
		expect(plugins.plugins).toContainEqual(
			expect.objectContaining({ id: 'smoke-demo', state: 'loaded', source: 'installed' })
		);
		// The old server's record is gone and the new one's is in its place.
		expect(readdirSync(path.join(pluginsDir, '.running'))).toHaveLength(1);
	});

	describe('Wheelhouse Cloud', () => {
		let gw: FakeGateway;
		let sock: DeviceSocket;
		let token = '';
		afterAll(async () => {
			await gw?.stop();
		});

		it('stays off for a paired machine until started on the Remotes page, then the watcher connects', async () => {
			const off = await (await fetch(`${base}/api/cloud`)).json();
			expect(off).toMatchObject({
				enabled: false,
				started: false,
				gateway: DEFAULT_GATEWAY,
				device: null,
				state: 'off'
			});
			gw = await FakeGateway.start();
			const socket = gw.nextSocket();
			// What `wheelhouse remote connect` leaves once the captain approved the code.
			const key = newDeviceKey();
			gw.devices.set('d-smoke', { publicKey: key.publicKey, name: 'Smoke', revoked: false });
			const settings = new CloudSettings(path.join(stateDir, 'cloud'));
			await settings.setKey(key);
			await settings.update((x) => {
				x.enabled = true;
				x.gateway = gw.origin;
				x.device = {
					id: 'd-smoke',
					name: 'Smoke',
					gateway: gw.origin,
					publicKey: key.publicKey,
					user: 'Captain',
					pairedAt: new Date().toISOString(),
					pins: null,
					pinnedAt: null,
					pending: null,
					undelivered: []
				};
			});
			// Paired and on, but `wheelhouse open` never connects by itself.
			await new Promise((r) => setTimeout(r, 4000));
			expect(gw.connects).toHaveLength(0);
			expect((await (await fetch(`${base}/api/cloud`)).json()).state).toBe('off');
			// Start, as the Remotes page sends it (Fleet → Remotes, behind the Fleet switch, off here).
			const html = await (await fetch(`${base}/`)).text();
			const local = /sessionToken:"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? '';
			const started = await fetch(`${base}/api/cloud`, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					origin: base,
					'x-wheelhouse-session': local
				},
				body: JSON.stringify({ action: 'start' })
			});
			expect(started.status).toBe(200);
			sock = await socket;
			const on = await waitFor(async () => {
				const v = await (await fetch(`${base}/api/cloud`)).json();
				return v.state === 'online' ? v : undefined;
			});
			expect(on.device).toMatchObject({ id: 'd-smoke', name: 'Smoke' });
			expect(output).toContain(`Wheelhouse Cloud: connected to ${gw.origin} as Smoke.`);
		});

		it('relays the app, telling the page where previews open', async () => {
			const home = await sock.request({ path: '/' });
			expect(home.status).toBe(200);
			const html = home.body.toString();
			token = /sessionToken:"([A-Za-z0-9_-]+)"/.exec(html)?.[1] ?? '';
			expect(token).toHaveLength(43);
			expect(html).toContain(`preview:"${RELAY.previewOrigin}"`);
			// Remote access is managed only on this machine, never through the cloud: its pages say
			// the session is already remote, without the controls, and the rest refuses.
			const gateway = await sock.request({ path: '/settings/gateway' });
			expect(gateway.status).toBe(200);
			expect(gateway.body.toString()).toContain('You are already connected remotely');
			expect(gateway.body.toString()).not.toContain('Remote access is off until you start it here');
			// Settings → Remote access moved into Fleet, on its Remote control card.
			const moved = await sock.request({ path: '/settings/remote' });
			expect(moved.status).toBe(307);
			expect(new Map(moved.headers).get('location')).toBe('/fleet?tab=remote');
			for (const p of ['/settings/cloud', '/api/cloud']) {
				const page = await sock.request({ path: p });
				expect(page.status).toBe(403);
				expect(page.body.toString()).toContain('only on this machine');
			}
		});

		it('passes Wheelhouse’s change guard only with the checked Origin and the session token', async () => {
			const change = (headers: [string, string][], originChecked: boolean) =>
				sock.request({
					method: 'POST',
					path: '/api/cloud',
					headers: [['content-type', 'application/json'], ...headers],
					body: Buffer.from(JSON.stringify({ action: 'gateway', gateway: '' })),
					originChecked
				});
			// No Origin reaches Wheelhouse unless the gateway checked it.
			expect(
				(
					await change(
						[
							['origin', RELAY.origin],
							['x-wheelhouse-session', token]
						],
						false
					)
				).status
			).toBe(403);
			expect((await change([['origin', RELAY.origin]], true)).status).toBe(403);
			// Past the guard: the cloud's own settings refuse a relayed change.
			const passed = await change(
				[
					['origin', RELAY.origin],
					['x-wheelhouse-session', token]
				],
				true
			);
			expect(passed.status).toBe(403);
			expect(passed.body.toString()).toContain('only on this machine');
		});

		it('streams the live events', async () => {
			const events = sock.request({ path: '/api/events' });
			await waitFor(() =>
				events.answer.body.toString().includes('event: fleet') ? true : undefined
			);
			sock.cancel(events.id);
		});

		it('relays the terminal upgrade through Wheelhouse’s own guard', async () => {
			const protocol = 'wheelhouse.terminal.v1';
			const open = async (protocols: string[]) => {
				const ws = sock.socket({
					path: '/api/firstmate/terminal',
					protocols,
					headers: [['origin', RELAY.origin]],
					originChecked: true
				});
				await ws.ready;
				return ws.reset?.status ?? (ws.accepted ? 101 : 0);
			};
			expect(await open([protocol])).toBe(403);
			// Past the guard; this session runs elsewhere, so Wheelhouse attaches to none.
			expect(await open([protocol, `wheelhouse.token.${token}`])).toBe(409);
		});

		it('relays every address on this computer Firstmate linked, and checks its frame against the relay', async () => {
			// A dev server that lets only this computer frame it, as many do.
			const site: Server = createServer((_req, res) => {
				res.writeHead(200, {
					'content-type': 'text/html',
					'content-security-policy': "frame-ancestors 'self' http://127.0.0.1:* http://localhost:*"
				});
				res.end('<h1>Tide tables</h1>');
			});
			await new Promise<void>((r) => site.listen(0, '127.0.0.1', r));
			const port = (site.address() as { port: number }).port;
			const address = `http://localhost:${port}/tides?day=1`;
			try {
				// Nobody has linked it yet: the relay refuses it.
				const before = await sock.request({ path: '/', target: { kind: 'port', port } });
				expect(before.reset?.code).toBe('refused');
				// Firstmate links it in a reply (not a task's preview).
				appendFileSync(
					path.join(stateDir, 'claude', 'projects', 'firstmate', `${SESSION_ID}.jsonl`),
					JSON.stringify({
						type: 'assistant',
						uuid: 'a-relay-link',
						cwd: fm.root,
						timestamp: '2026-10-29T09:05:00Z',
						message: {
							id: 'm-a-relay-link',
							role: 'assistant',
							content: [{ type: 'text', text: `The tide tables are up at ${address}` }]
						}
					}) + '\n'
				);
				const relayed = await waitFor(async () => {
					const r = await sock.request({ path: '/tides?day=1', target: { kind: 'port', port } });
					return r.reset ? undefined : r;
				});
				expect(relayed.status).toBe(200);
				expect(relayed.body.toString()).toContain('Tide tables');
				// Framed on this computer it is live; through the relay it refuses, and says why.
				const check = `/api/previews/check?url=${encodeURIComponent(address)}`;
				expect((await (await fetch(`${base}${check}`)).json()).state).toBe('live');
				const remote = await sock.request({ path: check });
				expect(remote.status).toBe(200);
				expect(JSON.parse(remote.body.toString())).toMatchObject({
					state: 'blocked',
					reason: expect.stringContaining('frame-ancestors')
				});
				// Wheelhouse's own port is never relayed as a preview, however often it is linked.
				const own = Number(new URL(base).port);
				const self = await sock.request({ path: '/', target: { kind: 'port', port: own } });
				expect(self.reset?.code).toBe('refused');
			} finally {
				site.close();
			}
		});

		it('never relays Wheelhouse’s restart, or a port that is not a preview', async () => {
			const restart = await sock.request({ method: 'POST', path: '/api/wheelhouse/restart' });
			expect(restart.reset?.code).toBe('refused');
			const port = await sock.request({ path: '/', target: { kind: 'port', port: 22 } });
			expect(port.reset?.code).toBe('refused');
		});

		it('says so in `wheelhouse remote status`', () => {
			const r = spawnSync(process.execPath, [CLI, 'remote', '--config-dir', stateDir, 'status'], {
				env: { ...process.env, HOME: stateDir },
				encoding: 'utf8'
			});
			expect(r.stdout).toMatch(/Connection: online since/);
			expect(r.stdout).toContain('Smoke (fingerprint ');
			expect(r.stdout).toMatch(/Relay sessions:\n\s+7b0c1d2e {2}Captain/);
		});

		it('disconnects when turned off here', async () => {
			const r = spawnSync(process.execPath, [CLI, 'remote', '--config-dir', stateDir, 'off'], {
				env: { ...process.env, HOME: stateDir },
				encoding: 'utf8'
			});
			expect(r.stdout).toContain('Wheelhouse Cloud is turned off.');
			await waitFor(() => (sock.closedWith !== null ? true : undefined));
			expect(gw.connects.filter((c) => c.ok)).toHaveLength(1);
		});

		it('keeps `remote run` going through a dropped connection and a stop from the gateway, until stopped', async () => {
			const configDir = path.join(stateDir, 'remote-run');
			const key = newDeviceKey();
			gw.devices.set('d-run', { publicKey: key.publicKey, name: 'Run', revoked: false });
			const settings = new CloudSettings(path.join(configDir, 'cloud'));
			await settings.setKey(key);
			await settings.update((x) => {
				x.enabled = true;
				x.gateway = gw.origin;
				x.device = {
					id: 'd-run',
					name: 'Run',
					gateway: gw.origin,
					publicKey: key.publicKey,
					user: 'Captain',
					pairedAt: new Date().toISOString(),
					pins: null,
					pinnedAt: null,
					pending: null,
					undelivered: []
				};
			});
			const first = gw.nextSocket();
			const run = spawn(
				process.execPath,
				[CLI, 'remote', '--config-dir', configDir, 'run', '--port', new URL(base).port],
				{ env: { ...process.env, HOME: stateDir } }
			);
			let runOutput = '';
			run.stdout?.on('data', (d) => (runOutput += d));
			run.stderr?.on('data', (d) => (runOutput += d));
			const exited = new Promise<number | null>((r) => run.once('exit', (code) => r(code)));
			try {
				const s1 = await first;
				const second = gw.nextSocket();
				s1.ws_.terminate();
				const s2 = await second;
				expect(s2.deviceId).toBe('d-run');
				s2.close(4409);
				await waitFor(() => (s2.closedWith !== null ? true : undefined));
				await new Promise((r) => setTimeout(r, 1500));
				expect(run.exitCode, runOutput).toBeNull();
				run.kill('SIGTERM');
				expect(await exited, runOutput).toBe(0);
			} finally {
				run.kill('SIGKILL');
			}
		});
	});

	it('closes cleanly, writes nothing to Firstmate, and leaves Firstmate running', async () => {
		const stateBefore = readdirSync(path.join(fm.root, 'state'));
		const exited = new Promise<number | null>((r) => cli.once('exit', (code) => r(code)));
		cli.kill('SIGTERM');
		expect(await exited).toBe(0);
		expect(output).toContain('Firstmate and its crew are still running');
		expect(readdirSync(path.join(pluginsDir, '.running'))).toEqual([]);
		expect(readdirSync(path.join(fm.root, 'state'))).toEqual(stateBefore);
		expect(firstmateSession.exitCode).toBeNull();
		expect(firstmateSession.signalCode).toBeNull();
	});
});
