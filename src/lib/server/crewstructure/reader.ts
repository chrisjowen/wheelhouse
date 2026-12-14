import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { CREW_SCHEMA, foldCrew, type CrewReport } from '../../crewstructure';
import type { Available } from '../../types';
import { transcriptDirName } from '../buildlog/reader';
import { workerMeta } from '../crew/feeds';
import { claudeCrew, ClaudeTranscript, subagentId, type SubagentMeta } from './claude';

/**
 * Reads a task's crew structure, read-only and bounded: the Claude Code
 * transcripts of the task's worktree (the worker's sessions and each helper's
 * own file), through the transcript adapter (claude.ts), folded
 * (lib/crewstructure.ts) for the Timeline's crew lanes.
 *
 * Transcripts only grow, so each file is read from where the last read ended.
 * What was found is kept once the worktree is gone (its transcripts no longer
 * match then), like the build reader's docs.
 */

export interface CrewContext {
	taskId: string;
	/** The task's worktree as the fleet knows it (Firstmate's record of the worker wins). */
	worktree: string | null;
	branch: string | null;
	/** The task's window, epoch ms: from dispatch (or spawn) to cleanup (or merge). */
	since: number | null;
	until: number | null;
	/** The worker is still at it. */
	live: boolean;
}

export interface CrewStructureReaderOptions {
	/** Firstmate's home: each worker's record (harness, worktree, spawn time) is in its state. */
	homeDir: string;
	/** Claude Code's projects folder; null reads nothing. */
	projectsDir: string | null;
	now?: () => number;
}

/** A transcript may start a little before the dispatch is recorded, and end a little after cleanup. */
const SLACK_MS = 5 * 60_000;
/** The most sessions of one worktree read, newest first. */
const MAX_SESSIONS = 20;
/** The most helper files read per session. */
const MAX_SUBAGENTS = 200;
/** The most of one file read at once (the newest part, past it). */
const FILE_BYTES = 16 * 1024 * 1024;
const META_BYTES = 16 * 1024;
/** The most tasks whose reads are kept. */
const MAX_TASKS = 40;
/** A read this recent is reused rather than read again. */
const REUSE_MS = 2_000;

type View = Available<CrewReport>;

interface FileState {
	key: string;
	size: number;
	transcript: ClaudeTranscript;
}

interface TaskState {
	files: Map<string, FileState>;
	metas: Map<string, SubagentMeta>;
	at: number;
	view: Promise<View> | null;
	/** The last read that found a crew: kept once the worktree is gone. */
	found: View | null;
}

async function real(p: string): Promise<string> {
	try {
		return await realpath(p);
	} catch {
		return path.resolve(p);
	}
}

async function readRange(
	file: string,
	from: number,
	to: number
): Promise<{ text: string; end: number } | null> {
	const start = Math.max(from, to - FILE_BYTES);
	if (to <= start) return { text: '', end: to };
	const fh = await open(file, 'r').catch(() => null);
	if (!fh) return null;
	try {
		const buf = Buffer.alloc(to - start);
		const { bytesRead } = await fh.read(buf, 0, to - start, start);
		let text = buf.subarray(0, bytesRead).toString('utf8');
		// Started mid-file (the file is past the bound): drop the cut first line.
		if (start > from) text = text.slice(text.indexOf('\n') + 1);
		return { text, end: start + bytesRead };
	} finally {
		await fh.close();
	}
}

async function jsonlFiles(dir: string, since: number): Promise<{ file: string; mtime: number }[]> {
	const names = (await readdir(dir).catch(() => [] as string[])).filter((n) =>
		n.endsWith('.jsonl')
	);
	const out = await Promise.all(
		names.map(async (n) => {
			const file = path.join(dir, n);
			const st = await stat(file).catch(() => null);
			return st?.isFile() && st.mtimeMs >= since ? { file, mtime: st.mtimeMs } : null;
		})
	);
	return out.filter((x): x is { file: string; mtime: number } => !!x);
}

export class CrewStructureReader {
	private tasks = new Map<string, TaskState>();
	private now: () => number;

	constructor(private opts: CrewStructureReaderOptions) {
		this.now = opts.now ?? Date.now;
	}

	async read(c: CrewContext): Promise<View> {
		let s = this.tasks.get(c.taskId);
		if (s?.view && this.now() - s.at < REUSE_MS) return s.view;
		if (!s) {
			s = { files: new Map(), metas: new Map(), at: 0, view: null, found: null };
			for (const [old] of this.tasks) {
				if (this.tasks.size < MAX_TASKS) break;
				this.tasks.delete(old);
			}
			this.tasks.set(c.taskId, s);
		}
		s.at = this.now();
		const state = s;
		s.view = this.compute(c, state).catch(
			(): View =>
				state.found ?? {
					available: false,
					reason: 'The worker’s transcripts could not be read.'
				}
		);
		return s.view;
	}

	private async compute(c: CrewContext, s: TaskState): Promise<View> {
		if (!this.opts.projectsDir)
			return {
				available: false,
				reason: 'Wheelhouse cannot read Claude Code’s conversations on this computer.'
			};
		const meta = await workerMeta(this.opts.homeDir, c.taskId);
		if (meta && meta.harness !== 'claude')
			return (
				s.found ?? {
					available: false,
					reason: `Wheelhouse reads a Claude Code worker’s helpers; this worker runs ${meta.harness}.`
				}
			);
		const worktree = meta?.worktree ?? c.worktree;
		if (!worktree)
			return (
				s.found ?? {
					available: false,
					reason: 'Firstmate has not recorded where this worker works.'
				}
			);

		const dir = await real(worktree);
		const cwds = [...new Set([path.resolve(worktree), dir])];
		const start = c.since ?? meta?.spawnedAt ?? null;
		const since = start === null ? 0 : start - SLACK_MS;
		const until = c.until === null ? null : c.until + SLACK_MS;
		const match = { cwds, branch: c.branch, since, until };
		// The match is part of what a file was read under: a changed window reads it again.
		const key = JSON.stringify(match);

		const sessions = (
			await Promise.all(
				[...new Set(cwds.map(transcriptDirName))].map((f) =>
					jsonlFiles(path.join(this.opts.projectsDir!, f), since)
				)
			)
		)
			.flat()
			.sort((a, b) => b.mtime - a.mtime)
			.slice(0, MAX_SESSIONS);

		const read: ClaudeTranscript[] = [];
		for (const { file } of sessions) {
			read.push(await this.file(s, file, key, match, 'main'));
			const sub = path.join(file.slice(0, -'.jsonl'.length), 'subagents');
			const helpers = (await jsonlFiles(sub, since))
				.sort((a, b) => b.mtime - a.mtime)
				.slice(0, MAX_SUBAGENTS);
			for (const h of helpers) {
				const id = subagentId(h.file);
				if (!id) continue;
				if (!s.metas.has(id)) s.metas.set(id, await this.meta(h.file));
				read.push(await this.file(s, h.file, key, match, id));
			}
		}

		const { events, activity } = claudeCrew(c.taskId, read, s.metas);
		const fold = foldCrew(events);
		const view: View = {
			available: true,
			source: 'the worker’s Claude Code transcripts',
			observedAt: new Date(this.now()).toISOString(),
			value: {
				schema: CREW_SCHEMA,
				fold,
				activity,
				live: c.live,
				until: c.live ? Math.max(this.now(), fold.end) : fold.end
			}
		};
		if (fold.agents.length > 1) s.found = view;
		return fold.agents.length > 1 || !s.found ? view : s.found;
	}

	private async file(
		s: TaskState,
		file: string,
		key: string,
		match: ConstructorParameters<typeof ClaudeTranscript>[0],
		owner: string
	): Promise<ClaudeTranscript> {
		const st = await stat(file).catch(() => null);
		let f = s.files.get(file);
		if (!f || f.key !== key || !st || st.size < f.size) {
			f = { key, size: 0, transcript: new ClaudeTranscript(match, owner) };
			s.files.set(file, f);
		}
		if (!st || st.size === f.size) return f.transcript;
		const got = await readRange(file, f.size, st.size);
		if (!got) return f.transcript;
		// A partial last line is read again next time.
		const cut = got.text.endsWith('\n') ? got.text.length : got.text.lastIndexOf('\n') + 1;
		f.transcript.feed(got.text.slice(0, cut).split('\n'));
		f.size = got.end - Buffer.byteLength(got.text.slice(cut));
		return f.transcript;
	}

	private async meta(transcript: string): Promise<SubagentMeta> {
		const file = transcript.replace(/\.jsonl$/, '.meta.json');
		try {
			const st = await stat(file);
			if (st.size > META_BYTES) return {};
			const m = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
			const s = (v: unknown) => (typeof v === 'string' ? v.slice(0, 200) : undefined);
			return {
				agentType: s(m.agentType),
				description: s(m.description),
				toolUseId: s(m.toolUseId),
				parentAgentId: s(m.parentAgentId)
			};
		} catch {
			return {};
		}
	}
}
