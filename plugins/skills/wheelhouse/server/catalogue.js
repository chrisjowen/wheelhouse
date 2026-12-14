/**
 * The skill catalogue: every skill on this computer, from where each harness
 * keeps them, read-only. A skill is a folder with a SKILL.md whose front
 * matter names and describes it.
 *
 * Where they are read from (the harnesses' own folders, nothing else):
 *   - Firstmate's checkout: `.agents/skills` (every harness; Claude Code sees
 *     it through `.claude/skills`) and `.claude/skills`;
 *   - the captain's own: `~/.claude/skills` (Claude Code), `~/.agents/skills`
 *     (Codex, Pi, OpenCode and the rest), `~/.codex/skills`, `~/.pi/agent/skills`
 *     and `~/.config/opencode/skills`; a folder holding Wheelhouse's
 *     `.wheelhouse-managed.json` receipt is one Wheelhouse installed;
 *   - Claude Code plugins installed for the captain or for Firstmate's
 *     checkout, named `plugin:skill`, on while `enabledPlugins` says so;
 *   - each project's clone: `.claude/skills` and `.agents/skills`.
 * One name found in several places is one skill, kept where it is found first
 * in that order, with every place and harness listed.
 */

import { readdir, readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

const NAME = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
const MAX_SKILL_BYTES = 64 * 1024;
const EXCERPT_CHARS = 700;
const RECEIPT = '.wheelhouse-managed.json';

/** The harnesses a catalogue entry can say it reaches. */
export const HARNESSES = [
	{ id: 'claude', name: 'Claude Code', short: 'CC' },
	{ id: 'codex', name: 'Codex', short: 'Cx' },
	{ id: 'pi', name: 'Pi', short: 'Pi' },
	{ id: 'opencode', name: 'OpenCode', short: 'OC' }
];

/** The folder every harness but Claude Code reads (`~/.agents/skills`, a checkout's `.agents/skills`). */
const AGENTS = ['codex', 'pi', 'opencode'];

/** Claude Code's config directory: `$CLAUDE_CONFIG_DIR`, else `~/.claude`. */
export const claudeConfigDir = (env = process.env) =>
	env.CLAUDE_CONFIG_DIR || path.join(env.HOME || homedir(), '.claude');

const userHome = (env = process.env) => env.HOME || homedir();

/** A YAML scalar as plain text: quotes taken off, escapes kept simple. */
function scalar(v) {
	const t = v.trim();
	if (t.length >= 2 && t[0] === '"' && t.endsWith('"')) {
		try {
			return JSON.parse(t);
		} catch {
			return t.slice(1, -1);
		}
	}
	if (t.length >= 2 && t[0] === "'" && t.endsWith("'")) return t.slice(1, -1).replace(/''/g, "'");
	return t;
}

/**
 * The top-level keys of a SKILL.md's front matter, as text: enough YAML for
 * what a skill's header holds (plain, quoted, folded `>` and literal `|`
 * values, and plain values that run on over indented lines). Null when the
 * file has none.
 */
export function frontMatter(text) {
	const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
	if (!m) return null;
	const out = {};
	const lines = m[1].split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		const kv = /^([A-Za-z_][\w-]*):(.*)$/.exec(lines[i]);
		if (!kv) continue;
		const [, key, rest] = kv;
		const more = [];
		while (i + 1 < lines.length && (/^\s+\S/.test(lines[i + 1]) || lines[i + 1].trim() === '')) {
			more.push(lines[++i].trim());
		}
		const head = rest.trim();
		if (/^[>|][+-]?$/.test(head)) {
			out[key] = head[0] === '|' ? more.join('\n').trim() : more.filter(Boolean).join(' ');
		} else if (!head && more.length) {
			out[key] = more.filter(Boolean).join(' ');
		} else {
			out[key] = scalar([head, ...more.filter(Boolean)].join(' '));
		}
	}
	return out;
}

/** The body of a SKILL.md, without its front matter, cut to a readable excerpt. */
function excerpt(text) {
	const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, '').trim();
	return body.length > EXCERPT_CHARS ? `${body.slice(0, EXCERPT_CHARS).trimEnd()}…` : body;
}

async function list(dir) {
	try {
		return (await readdir(dir)).filter((n) => !n.startsWith('.')).sort();
	} catch {
		return [];
	}
}

async function isFile(file) {
	try {
		return (await stat(file)).isFile();
	} catch {
		return false;
	}
}

async function readJson(file) {
	try {
		const v = JSON.parse(await readFile(file, 'utf8'));
		return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
	} catch {
		return null;
	}
}

/** The skill in `dir`, or null when it has no readable SKILL.md. */
async function skillIn(dir, prefix) {
	const file = path.join(dir, 'SKILL.md');
	let text;
	try {
		const s = await stat(file);
		if (!s.isFile()) return null;
		const fh = await readFile(file);
		text = fh.subarray(0, MAX_SKILL_BYTES).toString('utf8');
	} catch {
		return null;
	}
	const fm = frontMatter(text) ?? {};
	const own = typeof fm.name === 'string' && fm.name.trim() ? fm.name.trim() : path.basename(dir);
	const name = prefix + own;
	if (!NAME.test(name)) return null;
	const flag = fm['user-invocable'] ?? fm.user_invocable;
	return {
		name,
		description: typeof fm.description === 'string' ? fm.description.replace(/\s+/g, ' ') : '',
		invocable: flag !== false && flag !== 'false',
		excerpt: excerpt(text),
		file,
		wheelhouse: await isFile(path.join(dir, RECEIPT))
	};
}

/** The skills in `dir`: one per folder, or `dir` itself when it is one skill's folder. */
async function skillsIn(dir, prefix = '') {
	const own = await skillIn(dir, prefix);
	if (own) return [own];
	const out = [];
	for (const n of await list(dir)) {
		const s = await skillIn(path.join(dir, n), prefix);
		if (s) out.push(s);
	}
	return out;
}

/** Each root to read: its folder, the harnesses that read it, and whose skills they are. */
function roots(o) {
	const claude = claudeConfigDir(o.env);
	const home = userHome(o.env);
	const out = [];
	if (o.firstmateDir) {
		out.push(
			{
				dir: path.join(o.firstmateDir, '.agents', 'skills'),
				harnesses: ['claude', ...AGENTS],
				source: 'firstmate'
			},
			{
				dir: path.join(o.firstmateDir, '.claude', 'skills'),
				harnesses: ['claude'],
				source: 'firstmate'
			}
		);
	}
	out.push(
		{ dir: path.join(claude, 'skills'), harnesses: ['claude'], source: 'yours' },
		{ dir: path.join(home, '.agents', 'skills'), harnesses: AGENTS, source: 'yours' },
		{ dir: path.join(home, '.codex', 'skills'), harnesses: ['codex'], source: 'yours' },
		{ dir: path.join(home, '.pi', 'agent', 'skills'), harnesses: ['pi'], source: 'yours' },
		{
			dir: path.join(home, '.config', 'opencode', 'skills'),
			harnesses: ['opencode'],
			source: 'yours'
		}
	);
	for (const p of o.projects ?? []) {
		if (!p.path) continue;
		out.push(
			{
				dir: path.join(p.path, '.claude', 'skills'),
				harnesses: ['claude'],
				source: 'project',
				project: p.id
			},
			{
				dir: path.join(p.path, '.agents', 'skills'),
				harnesses: ['claude', ...AGENTS],
				source: 'project',
				project: p.id
			}
		);
	}
	return out;
}

const record = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const paths = (v) => (Array.isArray(v) ? v : [v]).filter((p) => typeof p === 'string' && p);

/**
 * The Claude Code plugins installed for the captain or for Firstmate's
 * checkout, each with whether it is on (`enabledPlugins` in the captain's
 * settings, then Firstmate's project settings, which win) and its skill folders.
 */
async function claudePlugins(o) {
	const config = claudeConfigDir(o.env);
	const enabled = {};
	const files = [path.join(config, 'settings.json')];
	if (o.firstmateDir) {
		files.push(
			path.join(o.firstmateDir, '.claude', 'settings.json'),
			path.join(o.firstmateDir, '.claude', 'settings.local.json')
		);
	}
	for (const f of files) Object.assign(enabled, record((await readJson(f))?.enabledPlugins));
	const installed = record(
		(await readJson(path.join(config, 'plugins', 'installed_plugins.json')))?.plugins
	);
	const root = o.firstmateDir ? path.resolve(o.firstmateDir) : null;
	const out = [];
	for (const [key, entries] of Object.entries(installed)) {
		if (!Array.isArray(entries)) continue;
		const install = entries
			.map(record)
			.find(
				(e) =>
					typeof e.installPath === 'string' &&
					(e.scope === 'user' ||
						(root && typeof e.projectPath === 'string' && path.resolve(e.projectPath) === root))
			)?.installPath;
		if (!install) continue;
		const manifest = await readJson(path.join(install, '.claude-plugin', 'plugin.json'));
		const name =
			typeof manifest?.name === 'string' && manifest.name ? manifest.name : key.split('@')[0];
		const dirs = [
			...new Set(['skills', ...paths(manifest?.skills)].map((p) => path.resolve(install, p)))
		];
		out.push({ key, name, on: enabled[key] === true, dirs });
	}
	return out;
}

const SOURCE_RANK = { firstmate: 0, wheelhouse: 1, yours: 2, project: 3, plugin: 4 };

/**
 * Every skill on this computer, sorted by source then name, with the
 * harnesses that can load it and each place it lives.
 * @param {{ firstmateDir: string | null, projects?: { id: string, path?: string | null }[], env?: NodeJS.ProcessEnv }} o
 */
export async function catalogue(o) {
	/** @type {Map<string, any>} */
	const byName = new Map();
	const add = (s, where) => {
		const source = s.wheelhouse && where.source === 'yours' ? 'wheelhouse' : where.source;
		let e = byName.get(s.name);
		if (!e) {
			e = {
				name: s.name,
				description: s.description,
				invocable: s.invocable,
				excerpt: s.excerpt,
				source,
				plugin: where.plugin ?? null,
				pluginOn: where.pluginOn ?? null,
				project: where.project ?? null,
				harnesses: [],
				places: []
			};
			byName.set(s.name, e);
		}
		for (const h of where.harnesses) if (!e.harnesses.includes(h)) e.harnesses.push(h);
		if (!e.places.some((p) => p.file === s.file)) {
			e.places.push({
				file: s.file,
				harnesses: where.harnesses,
				source,
				project: where.project ?? null
			});
		}
	};
	for (const r of roots(o)) for (const s of await skillsIn(r.dir)) add(s, r);
	for (const p of await claudePlugins(o)) {
		for (const dir of p.dirs) {
			for (const s of await skillsIn(dir, `${p.name}:`)) {
				add(s, { harnesses: ['claude'], source: 'plugin', plugin: p.name, pluginOn: p.on });
			}
		}
	}
	const order = HARNESSES.map((h) => h.id);
	return [...byName.values()]
		.map((e) => ({ ...e, harnesses: order.filter((h) => e.harnesses.includes(h)) }))
		.sort((a, b) => SOURCE_RANK[a.source] - SOURCE_RANK[b.source] || a.name.localeCompare(b.name));
}
