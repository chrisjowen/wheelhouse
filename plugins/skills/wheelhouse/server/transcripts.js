/**
 * Which skills Firstmate used in its own sessions, from Claude Code's
 * transcripts of its home (one JSON record per line under
 * `~/.claude/projects/<folder>/`), read-only and a little at a time: each file
 * is read once and then only for what was appended since. A task's worker is
 * read by Wheelhouse itself (`ctx.crewStructure`); Firstmate's sessions are
 * not a task, so this plugin reads them.
 *
 * A use is one of:
 *   - `invoked`: the model called the Skill tool (`{"name":"Skill","input":{"skill":…}}`);
 *   - `typed`: the captain typed `/<skill>` (`<command-name>` in a user turn);
 *   - `read`: Firstmate read a skill's SKILL.md itself (a Read of it, or a
 *     shell command naming it); counted, and marked inferred.
 *
 * Helpers Firstmate starts write files of their own under
 * `<session>/subagents/agent-<id>.jsonl`; their uses count too.
 *
 * Only the lines that can hold a use are parsed: the file is searched for the
 * few markers above, and only those lines are read as JSON. Nothing is kept
 * beyond the skill's name, the time and how it was used.
 */

import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

/** Read at most this much at a time. */
const CHUNK_BYTES = 8 * 1024 * 1024;
const MARKERS = ['"name":"Skill"', 'SKILL.md', '<command-name>'].map((m) => Buffer.from(m));
const NL = 0x0a;
const SKILL_NAME = /^[a-z0-9][a-z0-9_.:-]{0,127}$/i;
/** Folder listings are reused this long. */
const LIST_TTL_MS = 20_000;

/** Claude Code's folder for a working directory under its projects directory. */
export const folderName = (dir) => dir.replace(/[^A-Za-z0-9]/g, '-');

/**
 * The skill a SKILL.md path is: its folder's name, or `plugin:skill` for one
 * in a Claude Code plugin's cache (`plugins/cache/<market>/<plugin>/<version>/…/skills/<skill>/SKILL.md`).
 */
export function skillFromPath(p) {
	const parts = String(p).replace(/\\/g, '/').split('/');
	if (parts.length < 2 || parts[parts.length - 1] !== 'SKILL.md') return null;
	const skill = parts[parts.length - 2];
	const cache = parts.lastIndexOf('cache');
	const plugin =
		cache > 0 && parts[cache - 1] === 'plugins' && parts.length > cache + 3
			? parts[cache + 2]
			: null;
	const name = plugin ? `${plugin}:${skill}` : skill;
	return SKILL_NAME.test(name) ? name : null;
}

const SHELL_SKILL = /([^\s'"`|;&<>()]+)\/SKILL\.md/g;

/** The uses in one transcript record (parsed), if any. */
export function usesIn(r) {
	if (!r || typeof r !== 'object') return [];
	const at = Date.parse(r.timestamp);
	if (Number.isNaN(at)) return [];
	const agent = typeof r.agentId === 'string' && r.agentId ? r.agentId : null;
	const content = r.message?.content;
	const out = [];
	const use = (skill, via) => {
		const s = typeof skill === 'string' ? skill.trim().replace(/^\//, '') : '';
		if (SKILL_NAME.test(s)) out.push({ at, skill: s, via, agent });
	};
	if (r.type === 'assistant' && Array.isArray(content)) {
		for (const c of content) {
			if (!c || c.type !== 'tool_use' || !c.input) continue;
			if (c.name === 'Skill') use(c.input.skill, 'invoked');
			else if (c.name === 'Read' && typeof c.input.file_path === 'string') {
				const s = skillFromPath(c.input.file_path);
				if (s) use(s, 'read');
			} else if (c.name === 'Bash' && typeof c.input.command === 'string') {
				const seen = new Set();
				for (const m of c.input.command.matchAll(SHELL_SKILL)) {
					const s = skillFromPath(`${m[1]}/SKILL.md`);
					if (s && !seen.has(s)) {
						seen.add(s);
						use(s, 'read');
					}
				}
			}
		}
	} else if (r.type === 'user' && !r.isMeta) {
		const texts =
			typeof content === 'string'
				? [content]
				: Array.isArray(content)
					? content
							.filter((c) => c?.type === 'text' && typeof c.text === 'string')
							.map((c) => c.text)
					: [];
		for (const t of texts) {
			const m = /<command-name>([^<]{1,200})<\/command-name>/.exec(t);
			if (m) use(m[1], 'typed');
		}
	}
	return out;
}

/** The complete lines in `buf` that hold a marker, each once. */
function markedLines(buf) {
	const starts = new Set();
	const lines = [];
	for (const m of MARKERS) {
		let i = buf.indexOf(m);
		while (i !== -1) {
			const s = buf.lastIndexOf(NL, i) + 1;
			const e = buf.indexOf(NL, i);
			if (e === -1) break;
			if (!starts.has(s)) {
				starts.add(s);
				lines.push([s, e]);
			}
			i = buf.indexOf(m, e);
		}
	}
	return lines.sort((a, b) => a[0] - b[0]).map(([s, e]) => buf.toString('utf8', s, e));
}

/**
 * Per file: how far it has been read and its uses. Kept for the life of the
 * server, and read on only as the file grows.
 * @type {Map<string, { reading: Promise<unknown> | null, offset: number, skipping: boolean, uses: any[] }>}
 */
const files = new Map();
const fresh = () => ({
	reading: null,
	offset: 0,
	skipping: false,
	uses: []
});

async function readRange(fh, start, end) {
	const buf = Buffer.alloc(end - start);
	let got = 0;
	while (got < buf.length) {
		const { bytesRead } = await fh.read(buf, got, buf.length - got, start + got);
		if (!bytesRead) break;
		got += bytesRead;
	}
	return buf.subarray(0, got);
}

/**
 * A transcript's uses, reading only what was appended since the last read.
 * One read of a file at a time: a second caller waits for the first.
 */
export function readUses(file) {
	const e = files.get(file) ?? fresh();
	files.set(file, e);
	const next = (e.reading ?? Promise.resolve()).then(() => readOn(file, e));
	const done = next.then(
		() => {},
		() => {}
	);
	e.reading = done;
	done.then(() => {
		if (e.reading === done) e.reading = null;
	});
	return next;
}

async function readOn(file, e) {
	let s;
	try {
		s = await stat(file);
	} catch {
		return [];
	}
	if (s.size < e.offset) {
		// Rewritten: start again.
		e.offset = 0;
		e.skipping = false;
		e.uses = [];
	}
	if (s.size === e.offset) return e.uses;
	let fh;
	try {
		fh = await open(file, 'r');
		while (e.offset < s.size) {
			const end = Math.min(s.size, e.offset + CHUNK_BYTES);
			const buf = await readRange(fh, e.offset, end);
			const lastNl = buf.lastIndexOf(NL);
			if (lastNl === -1) {
				if (end === s.size) break; // a line still being written
				// One line longer than a chunk (a large tool result): no use is in it.
				e.offset = end;
				e.skipping = true;
				continue;
			}
			let from = 0;
			if (e.skipping) {
				from = buf.indexOf(NL) + 1;
				e.skipping = false;
			}
			const whole = buf.subarray(from, lastNl + 1);
			for (const line of markedLines(whole)) {
				try {
					e.uses.push(...usesIn(JSON.parse(line)));
				} catch {
					// a line that is not a record
				}
			}
			e.offset += lastNl + 1;
		}
	} catch {
		// unreadable now; tried again next time
	} finally {
		await fh?.close();
	}
	return e.uses;
}

/** What a subagent was: its type and what it was asked, from the `.meta.json` beside its file. */
async function agentMeta(file) {
	try {
		const m = JSON.parse(await readFile(file.replace(/\.jsonl$/, '.meta.json'), 'utf8'));
		return {
			type: typeof m.agentType === 'string' ? m.agentType : null,
			description: typeof m.description === 'string' ? m.description.slice(0, 160) : null
		};
	} catch {
		return { type: null, description: null };
	}
}

const listings = new Map();

/** The `*.jsonl` files in a folder with when each last changed, reused for a few seconds. */
async function jsonlFiles(dir, now) {
	const hit = listings.get(dir);
	if (hit && now - hit.at < LIST_TTL_MS) return hit.value;
	const value = (async () => {
		let names;
		try {
			names = await readdir(dir);
		} catch {
			return [];
		}
		const out = [];
		for (const n of names) {
			if (!n.endsWith('.jsonl')) continue;
			try {
				const s = await stat(path.join(dir, n));
				if (s.isFile()) out.push({ file: path.join(dir, n), mtimeMs: s.mtimeMs });
			} catch {
				// gone
			}
		}
		return out;
	})();
	listings.set(dir, { at: now, value });
	return value;
}

async function real(p) {
	try {
		return await realpath(p);
	} catch {
		return p;
	}
}

/**
 * Every use in a session and its helpers' files: the session's own (agent
 * null, unless the record names one) and each helper's, with what each helper was.
 */
export async function sessionUses(file) {
	const uses = [...(await readUses(file))];
	const agents = {};
	const sub = path.join(file.replace(/\.jsonl$/, ''), 'subagents');
	let names = [];
	try {
		names = await readdir(sub);
	} catch {
		// no helpers
	}
	for (const n of names) {
		const m = /^agent-(.+)\.jsonl$/.exec(n);
		if (!m) continue;
		const f = path.join(sub, n);
		agents[m[1]] = await agentMeta(f);
		for (const u of await readUses(f)) uses.push({ ...u, agent: u.agent ?? m[1] });
	}
	return { uses, agents };
}

/** The sessions Claude Code kept in one folder (Firstmate's own, say) changed since `since`. */
export async function folderSessions(projectsDir, dir, since, now) {
	const out = [];
	for (const f of new Set([folderName(dir), folderName(await real(dir))])) {
		for (const t of await jsonlFiles(path.join(projectsDir, f), now)) {
			if (t.mtimeMs >= since) out.push(t.file);
		}
	}
	return out;
}

/** For tests: forget everything read. */
export function forgetTranscripts() {
	files.clear();
	listings.clear();
}
