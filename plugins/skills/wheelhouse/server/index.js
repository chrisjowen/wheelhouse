/**
 * Skills, bundled with Wheelhouse in the installed-plugin format: which
 * skills the crew has, which each crew role is given, and which each task's
 * agents used and when. A **Skills** page in the menu (its Catalogue, Crew
 * roles and Usage tabs) and a **Skills** tab on each task, both drawn by this
 * plugin's elements (wheelhouse/ui/index.js).
 *
 * It reads only. The catalogue comes from the folders each harness loads
 * skills from (catalogue.js); what was used comes from the workers' Claude
 * Code transcripts and Firstmate's own (transcripts.js), found through the
 * worktree and branch Firstmate records for each task (`state/<task>.meta`),
 * and placed on the task's steps by its status lines (`state/<task>.status`).
 *
 * What each role is given is this plugin's own record, in its settings: the
 * skills turned off for the whole crew (`off`) and those held back from one
 * role (`notFirstmate`, `notSecondmate`, `notShip`, `notScout`). The page
 * saves them with the host's `saveSettings`, on the captain's click. Wheelhouse
 * measures given against used with them; Firstmate does not read them, so they
 * change nothing a worker is launched with.
 *
 * @typedef {import('@chrisjowen/wheelhouse-plugin-sdk').ProviderContext} ProviderContext
 * @typedef {import('@chrisjowen/wheelhouse-plugin-sdk').TaskSummary} TaskSummary
 */

import path from 'node:path';
import { catalogue, claudeConfigDir, HARNESSES } from './catalogue.js';
import { folderSessions, sessionUses } from './transcripts.js';

const DAY = 24 * 60 * 60_000;
const WEEKS = 12;
/** Uses are counted over this long; transcripts older than this are not read. */
const WINDOW_MS = 30 * DAY;
/** The most tasks read for the Usage tab, the most recent first: Wheelhouse keeps about this many crews read. */
const MAX_TASKS = 30;
/** How long a provider waits for transcripts before answering with what it has. */
const BUDGET_MS = 6_000;
const CATALOGUE_TTL_MS = 30_000;
const TASK_ID = /^[a-z0-9][a-z0-9._-]{0,127}$/i;

/** The crew roles a skill can be given to, and the setting that holds each one's held-back list. */
export const ROLES = [
	{ id: 'firstmate', name: 'Firstmate', hint: 'its own session', setting: 'notFirstmate' },
	{ id: 'secondmate', name: 'Second mate', hint: 'runs a lane of tasks', setting: 'notSecondmate' },
	{ id: 'ship', name: 'Worker · ship', hint: 'builds and opens the PR', setting: 'notShip' },
	{ id: 'scout', name: 'Worker · scout', hint: 'researches and reports', setting: 'notScout' }
];

const SOURCE = 'the skill folders and the crew’s Claude Code transcripts';
const available = (value) => ({
	available: true,
	value,
	source: SOURCE,
	observedAt: new Date().toISOString()
});
const unavailable = (reason) => ({ available: false, reason });

const names = (v) =>
	Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim()) : [];

/** The plugin's settings, read: the skills turned off, and each role's held-back skills. */
export function readSettings(s) {
	const not = {};
	for (const r of ROLES) not[r.id] = names(s?.[r.setting]);
	return { off: names(s?.off), not };
}

/** A role from a task kind (`ship`, `scout`, `secondmate`); a worker ships unless it says otherwise. */
export const roleOf = (kind) =>
	kind === 'scout' || kind === 'secondmate' || kind === 'firstmate' ? kind : 'ship';

/** The `key=value` lines of a Firstmate meta file. */
export function metaFields(text) {
	const out = {};
	for (const line of String(text ?? '').split('\n')) {
		const i = line.indexOf('=');
		if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
	}
	return out;
}

/**
 * A task's steps, from its status lines (`working [at=<epoch>]: setup done`):
 * each phase the worker reported, in order, with when. Notes are not steps.
 */
export function statusSteps(text) {
	const out = [];
	for (const line of String(text ?? '').split('\n')) {
		const m = /^([a-z-]+)(?: \[([^\]]*)\])?:\s*(.*)$/.exec(line.trim());
		if (!m || m[1] === 'note') continue;
		const at = /(?:^|\s)at=(\d{9,11})(?:\s|$)/.exec(m[2] ?? '')?.[1];
		if (!at) continue;
		const words = m[3].replace(/\s+/g, ' ').trim();
		out.push({
			at: Number(at) * 1000,
			state: m[1],
			label: words.length > 90 ? `${words.slice(0, 89).trimEnd()}…` : words || m[1]
		});
	}
	return out.sort((a, b) => a.at - b.at);
}

/** The step a moment falls in: the last one that started at or before it (-1 for before the first). */
export function stepAt(steps, at) {
	let i = -1;
	for (let k = 0; k < steps.length; k++) if (steps[k].at <= at) i = k;
	return i;
}

/** Where the Firstmate home is on disk, asked of the home itself once. */
let homeDir = null;
async function firstmateDir(ctx) {
	if (homeDir) return homeDir;
	const r = await ctx.exec({
		argv: [process.execPath, '-e', 'process.stdout.write(process.cwd())'],
		cwd: 'home',
		timeoutMs: 3_000,
		maxBytes: 4096
	});
	if (r.ok && r.stdout.trim()) homeDir = r.stdout.trim();
	return homeDir;
}

let listed = null;
/** The catalogue, shared by every provider for a little while. */
async function skillList(ctx) {
	const now = Date.now();
	if (listed && now - listed.at < CATALOGUE_TTL_MS) return listed.value;
	const dir = await firstmateDir(ctx);
	const value = catalogue({
		firstmateDir: dir,
		projects: ctx.projects.map((p) => ({ id: p.id, path: p.path ?? null }))
	});
	listed = { at: now, value };
	value.catch(() => {
		if (listed?.value === value) listed = null;
	});
	return value;
}

/** What Firstmate records about a task: its worker's harness, kind, worktree, branch and spawn. */
async function taskMeta(ctx, task) {
	if (!TASK_ID.test(task.id)) return null;
	const text = await ctx.readFile(`state/${task.id}.meta`, { root: 'home', maxBytes: 16 * 1024 });
	if (text === null) return null;
	const f = metaFields(text);
	const spawn = /^s(\d{9,11})(?:\.|$)/.exec(f.spawn_gen ?? '')?.[1];
	return {
		harness: f.harness || 'claude',
		kind: f.kind || null,
		worktree: f.worktree || null,
		branch: f.branch || null,
		spawnedAt: spawn ? Number(spawn) * 1000 : null
	};
}

/**
 * One task's uses, by agent: the skills its worker and each helper used, from
 * the task's crew structure, which Wheelhouse folds from the worker's Claude
 * Code transcripts (`ctx.crewStructure`, docs/crew-structure.md).
 */
async function taskUses(ctx, task, meta) {
	const harness = meta?.harness ?? task.worker?.harness ?? 'claude';
	if (harness !== 'claude') return { harness, readable: false, note: null, uses: [], agents: {} };
	const view = await ctx.crewStructure(task.id);
	if (!view?.available) {
		const note = view?.reason ?? 'Wheelhouse cannot read this task’s crew.';
		return { harness, readable: true, note, uses: [], agents: {} };
	}
	const uses = [];
	const agents = {};
	for (const a of view.value.fold.agents) {
		if (a.id !== 'main') agents[a.id] = { type: a.type, description: a.name };
		const mine = [...a.skills, ...a.steps.flatMap((st) => st.skills)];
		for (const u of mine) uses.push({ at: u.at, skill: u.skill, via: u.via, agent: a.id });
	}
	uses.sort((x, y) => x.at - y.at);
	return { harness, readable: true, note: null, uses, agents };
}

/**
 * The skills a role is given for a task: every skill the harness loads that
 * is on, for this project or every project, less the role's held-back ones.
 */
function givenTo(skills, settings, role, harness, projectId) {
	const held = new Set([...settings.off, ...(settings.not[role] ?? [])]);
	return skills
		.filter(
			(s) =>
				s.harnesses.includes(harness) &&
				(s.project === null || s.project === projectId) &&
				s.pluginOn !== false &&
				!held.has(s.name)
		)
		.map((s) => s.name);
}

/** Typed `/clear` is a command, not a skill: a typed or read name counts only when it is a skill here. */
const counts = (u, known) => u.via === 'invoked' || known.has(u.skill);

/** Every task's uses, read in the background; a call waits a little for it, then answers with what it has. */
let survey = null;
function surveyFleet(ctx) {
	const now = Date.now();
	if (survey && (survey.running || now - survey.at < 15_000)) return survey;
	const when = (t) => Date.parse(t.mergedAt ?? t.completedOn ?? t.since ?? '') || now;
	const tasks = ctx.tasks
		.filter((t) => now - when(t) < WINDOW_MS + 7 * DAY)
		.sort((a, b) => when(b) - when(a))
		.slice(0, MAX_TASKS);
	const run = {
		at: now,
		running: true,
		value: survey?.value ?? null,
		done: null
	};
	run.done = (async () => {
		const perTask = [];
		for (const t of tasks) {
			try {
				const meta = await taskMeta(ctx, t);
				const r = await taskUses(ctx, t, meta);
				perTask.push({
					task: t,
					role: roleOf(meta?.kind ?? t.kind),
					harness: r.harness,
					readable: r.readable,
					uses: r.uses.filter((u) => now - u.at < WEEKS * 7 * DAY)
				});
			} catch {
				// one task that cannot be read leaves the rest
			}
		}
		let firstmate = [];
		const dir = await firstmateDir(ctx);
		if (dir) {
			const projectsDir = path.join(claudeConfigDir(), 'projects');
			for (const f of await folderSessions(projectsDir, dir, now - WINDOW_MS, now)) {
				const got = await sessionUses(f);
				firstmate.push(...got.uses.filter((u) => now - u.at < WINDOW_MS));
			}
		}
		run.value = { perTask, firstmate, at: now };
		run.running = false;
		// Asked before Wheelhouse had read the fleet: ask again next time.
		if (!ctx.tasks.length) run.at = 0;
	})().catch(() => {
		run.running = false;
	});
	survey = run;
	return run;
}

const week = (now, at) => WEEKS - 1 - Math.floor((now - at) / (7 * DAY));

/** The Skills page: the catalogue, each role's given skills and the crew's use of them. */
async function overview(ctx) {
	const skills = await skillList(ctx);
	const settings = readSettings(ctx.settings);
	const run = surveyFleet(ctx);
	if (run.running) {
		await Promise.race([run.done, new Promise((r) => setTimeout(r, BUDGET_MS))]);
	}
	const now = Date.now();
	const known = new Set(skills.map((s) => s.name));
	const data = run.value ?? { perTask: [], firstmate: [], at: now };
	const stats = new Map(
		skills.map((s) => [
			s.name,
			{ uses30: 0, seen30: 0, inferred30: 0, last: null, spark: Array(WEEKS).fill(0), tasks: [] }
		])
	);
	const unknown = new Map();
	const tally = (u, task) => {
		if (!counts(u, known)) return;
		let st = stats.get(u.skill);
		if (!st) {
			st = unknown.get(u.skill) ?? {
				uses30: 0,
				seen30: 0,
				inferred30: 0,
				last: null,
				spark: Array(WEEKS).fill(0),
				tasks: []
			};
			unknown.set(u.skill, st);
		}
		const w = week(now, u.at);
		if (w >= 0 && w < WEEKS) st.spark[w]++;
		if (now - u.at < WINDOW_MS) {
			st.uses30++;
			if (u.via === 'read') st.inferred30++;
			else st.seen30++;
		}
		if (!st.last || u.at > st.last) st.last = u.at;
		if (task && !st.tasks.some((x) => x.id === task.id)) {
			st.tasks.push({ id: task.id, title: task.shortTitle || task.title, at: u.at, via: u.via });
		}
	};
	for (const p of data.perTask) for (const u of p.uses) tally(u, p.task);
	for (const u of data.firstmate) tally(u, null);

	// Given against used, per role.
	const roles = ROLES.map((r) => ({ id: r.id, name: r.name, hint: r.hint, setting: r.setting }));
	const byRole = [];
	const notGiven = new Map();
	for (const r of ROLES) {
		const given = new Set(givenTo(skills, settings, r.id, 'claude', null));
		const mine =
			r.id === 'firstmate'
				? [{ uses: data.firstmate, task: null }]
				: data.perTask
						.filter((p) => p.role === r.id && p.readable && p.uses.length)
						.map((p) => ({ uses: p.uses, task: p.task }));
		const used = new Set();
		for (const m of mine) {
			for (const u of m.uses) {
				if (!counts(u, known) || now - u.at >= WINDOW_MS) continue;
				used.add(u.skill);
				if (!given.has(u.skill)) {
					const k = `${r.id} ${u.skill}`;
					const e = notGiven.get(k) ?? { skill: u.skill, role: r.id, tasks: new Set() };
					e.tasks.add(m.task?.id ?? 'firstmate');
					notGiven.set(k, e);
				}
			}
		}
		byRole.push({
			role: r.id,
			tasks: r.id === 'firstmate' ? null : mine.length,
			given: given.size,
			used: used.size,
			usedGiven: [...used].filter((s) => given.has(s)).length
		});
	}
	const readable = data.perTask.filter((p) => p.readable);
	const withUses = readable.filter((p) =>
		p.uses.some((u) => counts(u, known) && now - u.at < WINDOW_MS)
	);
	const all = [...data.perTask.flatMap((p) => p.uses), ...data.firstmate].filter(
		(u) => counts(u, known) && now - u.at < WINDOW_MS
	);
	const byHarness = HARNESSES.map((h) => {
		const ts = data.perTask.filter((p) => p.harness === h.id);
		return {
			harness: h.id,
			tasks: ts.length,
			uses: ts.reduce(
				(n, p) => n + p.uses.filter((u) => counts(u, known) && now - u.at < WINDOW_MS).length,
				0
			),
			read: h.id === 'claude'
		};
	});
	return available({
		at: now,
		reading: run.running,
		harnesses: HARNESSES,
		roles,
		settings,
		skills: skills.map((s) => {
			const st = stats.get(s.name);
			return {
				...s,
				places: s.places.map((p) => ({ ...p, file: tilde(p.file) })),
				...st,
				tasks: st.tasks.sort((a, b) => b.at - a.at).slice(0, 6)
			};
		}),
		unknown: [...unknown.entries()].map(([name, st]) => ({
			name,
			...st,
			tasks: st.tasks.slice(0, 6)
		})),
		usage: {
			uses30: all.length,
			inferred30: all.filter((u) => u.via === 'read').length,
			typed30: all.filter((u) => u.via === 'typed').length,
			tasksRead: readable.length,
			tasksWithUses: withUses.length,
			firstmateUses: data.firstmate.filter((u) => counts(u, known) && now - u.at < WINDOW_MS)
				.length,
			byRole,
			usedNotGiven: [...notGiven.values()].map((e) => ({
				skill: e.skill,
				role: e.role,
				tasks: e.tasks.size
			})),
			byHarness
		}
	});
}

/** A path under the captain's home, written from `~`. */
function tilde(p) {
	const home = process.env.HOME;
	return home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
}

/** A task's Skills tab: which of its agents used which skills, and when, step by step. */
async function taskView(ctx) {
	const task = ctx.task;
	const meta = await taskMeta(ctx, task);
	if (!meta && !task.branch) return unavailable('Firstmate has no record of this task’s worker.');
	const skills = await skillList(ctx);
	const settings = readSettings(ctx.settings);
	const role = roleOf(meta?.kind ?? task.kind);
	const r = await taskUses(ctx, task, meta);
	const known = new Set(skills.map((s) => s.name));
	const steps = statusSteps(
		await ctx.readFile(`state/${task.id}.status`, { root: 'home', maxBytes: 64 * 1024 })
	);
	const given = givenTo(skills, settings, role, r.harness, task.projectId);
	const givenSet = new Set(given);
	const uses = r.uses
		.filter((u) => counts(u, known))
		.map((u) => ({
			at: u.at,
			skill: u.skill,
			via: u.via,
			agent: u.agent ?? 'main',
			step: stepAt(steps, u.at),
			given: givenSet.has(u.skill),
			known: known.has(u.skill)
		}));
	const agentIds = ['main', ...new Set(uses.map((u) => u.agent).filter((a) => a !== 'main'))];
	const agents = agentIds.map((id) => {
		const mine = uses.filter((u) => u.agent === id);
		const m = id === 'main' ? null : r.agents?.[id];
		return {
			id,
			label:
				id === 'main'
					? task.worker?.name && task.worker.name !== task.id
						? `Worker (${task.worker.name})`
						: 'Worker'
					: (m?.type ?? 'Helper'),
			description: m?.description ?? null,
			uses: mine.length,
			first: mine[0]?.at ?? null,
			last: mine.at(-1)?.at ?? null
		};
	});
	const used = new Set(uses.map((u) => u.skill));
	const start = meta?.spawnedAt ?? uses[0]?.at ?? steps[0]?.at ?? null;
	const end = Math.max(uses.at(-1)?.at ?? 0, steps.at(-1)?.at ?? 0, start ?? 0) || null;
	return available({
		task: { id: task.id, title: task.shortTitle || task.title },
		harness: r.harness,
		harnessName: HARNESSES.find((h) => h.id === r.harness)?.name ?? r.harness,
		readable: r.readable,
		note: r.note,
		role: { id: role, name: ROLES.find((x) => x.id === role)?.name ?? role },
		steps,
		start,
		end,
		agents,
		uses,
		given: given.length,
		usedGiven: [...used].filter((s) => givenSet.has(s)).length,
		usedNotGiven: [...used].filter((s) => !givenSet.has(s)),
		givenNotUsed: given.filter((s) => !used.has(s))
	});
}

export default {
	providers: [
		{ id: 'skills', scope: 'fleet', ttlMs: 30_000, timeoutMs: 10_000, fetch: overview },
		{ id: 'task', scope: 'task', ttlMs: 15_000, timeoutMs: 10_000, fetch: taskView }
	],
	contributions: [
		{
			slot: 'nav.page',
			id: 'skills',
			title: 'Skills',
			provider: 'skills',
			render: { element: 'skills-page' }
		},
		{
			slot: 'task.section',
			id: 'task',
			title: 'Skills',
			provider: 'task',
			when: 'provider-available',
			placement: { order: 60 },
			render: { element: 'skills-task' }
		}
	]
};
