import path from 'node:path';
import {
	SUMMARY_MAX,
	type AgentActivity,
	type CrewEvent,
	type CrewSource,
	type LeftOutcome,
	type StepOutcome
} from '../../crewstructure';

/**
 * The Claude Code transcript adapter: what a Claude Code worker's crew did,
 * read from the transcripts Claude Code already writes, turned into
 * `wheelhouse-crew-structure.v1` events. Nothing changes in the harness.
 *
 * - The worker's session, `<projects>/<worktree>/<session>.jsonl`: each Agent
 *   (Task, before Claude Code 2.1.63) call brings in a helper (a handoff, a
 *   join and its step); the call's result, or for a helper in the background
 *   its task notification, says how it ended (its step's outcome, the result
 *   back, its leaving). Records marked `isSidechain` with an `agentId` are that
 *   helper's own (older Claude Code kept them in the session's file).
 * - Each helper's own transcript, `<session>/subagents/agent-<id>.jsonl`, and
 *   its sidecar `agent-<id>.meta.json` (type, description, the call that
 *   started it, its parent two levels down): the helpers it brought in itself,
 *   the skills it used, and its activity.
 * - A skill counts as used when invoked (a Skill call) or when its SKILL.md is
 *   read (workers are told to read it when the name does not resolve).
 *
 * Which records are the task's: a worktree is pooled, so the folder alone also
 * holds earlier tasks' sessions. A session counts only when it started in the
 * task's worktree (or inside it; the worker may move elsewhere later, and its
 * helpers with it) and Claude Code does not say it was launched for another of
 * Firstmate's tasks (`launchedFor`: the folders Firstmate gives a worker name
 * its task). A record in it counts only when it is on the task's branch (or on
 * none yet: a worker starts on a detached HEAD and branches first, and a scout
 * never branches) and falls in the task's window, from dispatch to cleanup.
 *
 * Only names, counts, types and short descriptions are kept: never prompts,
 * tool input beyond a file path, or tool output. `ClaudeTranscript` reads one
 * file's lines as they are appended; `claudeCrew` turns the files into events
 * and each agent's activity. Both pure, so they are unit-tested.
 */

export const CLAUDE_SOURCE: CrewSource = {
	type: 'adapter',
	name: 'claude-transcript',
	version: '1'
};

export interface ClaudeMatch {
	/** The worktree as recorded and as resolved: a session must start in one, or inside one. */
	cwds: string[];
	/** The task's branch: a record on another branch is another task's. */
	branch: string | null;
	/** The task's window, epoch ms. */
	since: number;
	until: number | null;
	/** Firstmate's home and the task's id: a session launched for another of its tasks is not this one's. */
	launch?: { home: string; task: string } | null;
}

/** A subagent's sidecar, `agent-<id>.meta.json` (only these fields are read). */
export interface SubagentMeta {
	agentType?: string;
	description?: string;
	toolUseId?: string;
	parentAgentId?: string;
}

interface Spawn {
	at: number;
	/** The agent that made the call: `main` or a helper's id. */
	by: string;
	toolUseId: string;
	type: string | null;
	description: string | null;
	name: string | null;
}

interface Returned {
	at: number;
	toolUseId: string;
	agentId: string | null;
	/** `completed`, `async_launched` (it went on in the background), or another word. */
	status: string | null;
	error: boolean;
	tools: number | null;
}

interface Notice {
	at: number;
	toolUseId: string;
	status: string;
	summary: string | null;
}

interface SkillUse {
	at: number;
	agent: string;
	skill: string;
	via: 'invoked' | 'read';
}

interface Tally {
	first: number;
	last: number;
	model: string | null;
	tools: number;
	commands: number;
	commandsFailed: number;
	edits: number;
	files: Set<string>;
	mcp: Map<string, { calls: number; failed: number }>;
	tokensIn: number;
	tokensOut: number;
}

const AGENT_TOOLS = new Set(['Agent', 'Task']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
/** Bounds per file: a runaway transcript cannot grow what is kept without end. */
const MAX_SPAWNS = 1000;
const MAX_SKILLS = 1000;
const MAX_PENDING = 2000;
const MAX_FILES_COUNTED = 5000;
const MAX_MESSAGE_IDS = 50_000;

const str = (v: unknown, max = 120): string | null =>
	typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** A skill's name from the path of its SKILL.md: a plugin's are `<plugin>:<skill>`. */
export function skillFromPath(p: string): string | null {
	const m = /(?:^|\/)skills\/([^/]+)\/SKILL\.md$/.exec(p);
	if (!m) return null;
	const plugin = /\/plugins\/(?:cache|marketplaces)\/[^/]+\/([^/]+)\//.exec(p)?.[1];
	return plugin && plugin !== m[1] ? `${plugin}:${m[1]}` : m[1];
}

/**
 * The Firstmate task a Claude Code session was launched for, from the folders
 * its environment lists (`additionalWorkingDirectories`): Firstmate gives each
 * worker its steering inbox, `<home>/state/<task>.inbox`, and its data folder,
 * `<home>/data/<task>`. The inbox wins (a brief may add another task's data
 * folder). Null when neither is there.
 */
export function launchedFor(dirs: unknown, home: string): string | null {
	if (!Array.isArray(dirs)) return null;
	const root = `${home.replace(/\/+$/, '')}/`;
	const rel = dirs
		.filter((d): d is string => typeof d === 'string' && d.startsWith(root))
		.map((d) => d.slice(root.length).replace(/\/+$/, ''));
	for (const d of rel) {
		const m = /^state\/([^/]+)\.inbox$/.exec(d);
		if (m) return m[1];
	}
	for (const d of rel) {
		const m = /^data\/([^/]+)$/.exec(d);
		if (m) return m[1];
	}
	return null;
}

const NOTICE = /<task-notification>[\s\S]*?<\/task-notification>/g;
const tag = (s: string, t: string) =>
	new RegExp(`<${t}>([\\s\\S]*?)</${t}>`).exec(s)?.[1]?.trim() ?? null;

/** One transcript file, read a batch of lines at a time as it grows. */
export class ClaudeTranscript {
	spawns: Spawn[] = [];
	returns: Returned[] = [];
	notices = new Map<string, Notice>();
	skills: SkillUse[] = [];
	tallies = new Map<string, Tally>();
	/** Not the task's: the session started outside its worktree, or was launched for another task. Nothing in it counts. */
	foreign = false;
	private started = false;
	private pending = new Map<string, { agent: string; kind: string; server?: string }>();
	private messages = new Set<string>();

	/**
	 * `owner`: whose records these are when a record does not name its agent
	 * (`main`, or the helper's file). A helper's file is read only when its
	 * session counts, so where it works is not checked.
	 */
	constructor(
		private match: ClaudeMatch,
		private owner = 'main'
	) {}

	feed(lines: Iterable<string>): void {
		for (const line of lines) {
			if (!line.trim()) continue;
			let r: Record<string, unknown>;
			try {
				r = JSON.parse(line);
			} catch {
				continue;
			}
			if (r && typeof r === 'object') this.record(r);
		}
	}

	/** Whether the session is the task's, from where it started and what it was launched for. */
	private belongs(r: Record<string, unknown>): void {
		if (this.owner !== 'main') return;
		if (!this.started && typeof r.cwd === 'string' && r.cwd) {
			const cwd = r.cwd;
			this.started = true;
			if (!this.match.cwds.some((w) => cwd === w || cwd.startsWith(`${w}/`))) this.foreign = true;
		}
		const launch = this.match.launch;
		const a = r.attachment as Record<string, unknown> | undefined;
		if (!launch || r.type !== 'attachment' || a?.type !== 'environment') return;
		const snap = a.snapshot as Record<string, unknown> | undefined;
		const task = launchedFor(snap?.additionalWorkingDirectories, launch.home);
		if (task && task !== launch.task) this.foreign = true;
	}

	private counts(r: Record<string, unknown>, at: number): boolean {
		const m = this.match;
		if (at < m.since || (m.until !== null && at > m.until)) return false;
		const branch = typeof r.gitBranch === 'string' ? r.gitBranch : '';
		if (m.branch && branch && branch !== 'HEAD' && branch !== m.branch) return false;
		return true;
	}

	private tally(agent: string, at: number): Tally {
		let t = this.tallies.get(agent);
		if (!t) {
			t = {
				first: at,
				last: at,
				model: null,
				tools: 0,
				commands: 0,
				commandsFailed: 0,
				edits: 0,
				files: new Set(),
				mcp: new Map(),
				tokensIn: 0,
				tokensOut: 0
			};
			this.tallies.set(agent, t);
		}
		t.first = Math.min(t.first, at);
		t.last = Math.max(t.last, at);
		return t;
	}

	private record(r: Record<string, unknown>): void {
		if (this.foreign) return;
		this.belongs(r);
		if (this.foreign) return;
		const at = typeof r.timestamp === 'string' ? Date.parse(r.timestamp) : NaN;
		if (!Number.isFinite(at) || !this.counts(r, at)) return;
		// A background helper's end comes back as a queued notification (and again as a user turn).
		if (r.type === 'queue-operation') {
			if (typeof r.content === 'string') this.notify(r.content, at);
			return;
		}
		if (r.type !== 'user' && r.type !== 'assistant') return;
		const agent =
			r.isSidechain === true && typeof r.agentId === 'string' && r.agentId ? r.agentId : this.owner;
		const t = this.tally(agent, at);
		const msg = r.message as Record<string, unknown> | undefined;
		const content = msg?.content;
		if (r.type === 'assistant') {
			const model = str(msg?.model, 64);
			if (model && !model.startsWith('<')) t.model ??= model;
			this.usage(t, msg);
			if (Array.isArray(content))
				for (const b of content) if (b?.type === 'tool_use') this.toolUse(agent, t, b, at);
			return;
		}
		if (typeof content === 'string') this.notify(content, at);
		else if (Array.isArray(content))
			for (const b of content) {
				if (b?.type === 'text' && typeof b.text === 'string') this.notify(b.text, at);
				else if (b?.type === 'tool_result') this.toolResult(b, r.toolUseResult, at);
			}
	}

	private usage(t: Tally, msg: Record<string, unknown> | undefined): void {
		const u = msg?.usage as Record<string, unknown> | undefined;
		const id = typeof msg?.id === 'string' ? msg.id : null;
		if (!u) return;
		// Each content block of one reply repeats the reply's usage: count it once.
		if (id) {
			if (this.messages.has(id)) return;
			if (this.messages.size < MAX_MESSAGE_IDS) this.messages.add(id);
		}
		t.tokensIn += (num(u.input_tokens) ?? 0) + (num(u.cache_creation_input_tokens) ?? 0);
		t.tokensOut += num(u.output_tokens) ?? 0;
	}

	private toolUse(agent: string, t: Tally, b: Record<string, unknown>, at: number): void {
		const name = typeof b.name === 'string' ? b.name : '';
		const id = typeof b.id === 'string' ? b.id : null;
		const input = (b.input && typeof b.input === 'object' ? b.input : {}) as Record<
			string,
			unknown
		>;
		t.tools++;
		let kind = 'other';
		let server: string | undefined;
		if (AGENT_TOOLS.has(name) && id) {
			kind = 'agent';
			if (this.spawns.length < MAX_SPAWNS)
				this.spawns.push({
					at,
					by: agent,
					toolUseId: id,
					type: str(input.subagent_type, 64),
					description: str(input.description),
					name: str(input.name)
				});
		} else if (name === 'Skill') {
			const skill = str(input.skill) ?? str(input.command);
			if (skill) this.skill({ at, agent, skill, via: 'invoked' });
		} else if (name === 'Read') {
			const skill = typeof input.file_path === 'string' ? skillFromPath(input.file_path) : null;
			if (skill) this.skill({ at, agent, skill, via: 'read' });
		} else if (name === 'Bash') {
			kind = 'bash';
			t.commands++;
		} else if (EDIT_TOOLS.has(name)) {
			t.edits++;
			const file = input.file_path ?? input.notebook_path;
			if (typeof file === 'string' && t.files.size < MAX_FILES_COUNTED) t.files.add(file);
		} else if (name.startsWith('mcp__')) {
			kind = 'mcp';
			server = name.split('__')[1] || 'mcp';
			const m = t.mcp.get(server) ?? { calls: 0, failed: 0 };
			m.calls++;
			t.mcp.set(server, m);
		}
		if (id && kind !== 'other') {
			if (this.pending.size >= MAX_PENDING) {
				const oldest = this.pending.keys().next().value;
				if (oldest !== undefined) this.pending.delete(oldest);
			}
			this.pending.set(id, { agent, kind, server });
		}
	}

	private skill(s: SkillUse): void {
		if (this.skills.length >= MAX_SKILLS) return;
		// Reading the same SKILL.md again is the same use.
		if (
			s.via === 'read' &&
			this.skills.some((x) => x.agent === s.agent && x.skill === s.skill && x.via === 'read')
		)
			return;
		this.skills.push(s);
	}

	private toolResult(b: Record<string, unknown>, result: unknown, at: number): void {
		const id = typeof b.tool_use_id === 'string' ? b.tool_use_id : null;
		if (!id) return;
		const p = this.pending.get(id);
		if (!p) return;
		this.pending.delete(id);
		const error = b.is_error === true;
		if (p.kind === 'bash' && error) this.tallies.get(p.agent)!.commandsFailed++;
		else if (p.kind === 'mcp' && error && p.server) {
			const m = this.tallies.get(p.agent)?.mcp.get(p.server);
			if (m) m.failed++;
		} else if (p.kind === 'agent') {
			const r = (result && typeof result === 'object' ? result : {}) as Record<string, unknown>;
			this.returns.push({
				at,
				toolUseId: id,
				agentId: typeof r.agentId === 'string' && r.agentId ? r.agentId : null,
				status: str(r.status, 32),
				error,
				tools: num(r.totalToolUseCount)
			});
		}
	}

	private notify(text: string, at: number): void {
		if (!text.includes('<task-notification>')) return;
		for (const m of text.matchAll(NOTICE)) {
			const id = tag(m[0], 'tool-use-id');
			const status = tag(m[0], 'status');
			if (!id || !status || this.notices.has(id)) continue;
			this.notices.set(id, {
				at,
				toolUseId: id,
				status: status.toLowerCase(),
				summary: str(tag(m[0], 'summary'), SUMMARY_MAX)
			});
		}
	}
}

/** How a helper's run ended, from its call's result or its notification; null while it runs. */
function ending(
	ret: Returned | undefined,
	notice: Notice | undefined
): { at: number; step: StepOutcome; left: LeftOutcome; summary: string | null } | null {
	const summary = notice?.summary ?? null;
	if (notice) {
		const s = notice.status;
		if (s === 'completed') return { at: notice.at, step: 'ok', left: 'done', summary };
		if (s === 'failed' || s === 'error')
			return { at: notice.at, step: 'failed', left: 'failed', summary };
		return { at: notice.at, step: 'skipped', left: 'stopped', summary };
	}
	if (!ret) return null;
	if (ret.error) return { at: ret.at, step: 'failed', left: 'failed', summary: null };
	if (ret.status === 'async_launched') return null;
	return {
		at: ret.at,
		step: 'ok',
		left: 'done',
		summary: ret.tools !== null ? `${ret.tools} tool call${ret.tools === 1 ? '' : 's'}` : null
	};
}

const safeId = (s: string) => s.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 48);

/**
 * The crew from a task's transcripts: the worker's sessions and its helpers'
 * files, already read, and the helpers' sidecars by agent id. A session found
 * not to be the task's (`foreign`) is left out.
 */
export function claudeCrew(
	task: string,
	read: ClaudeTranscript[],
	metas: Map<string, SubagentMeta> = new Map()
): { events: CrewEvent[]; activity: Record<string, AgentActivity> } {
	const files = read.filter((f) => !f.foreign);
	const events: CrewEvent[] = [];
	const env = (id: string, at: number, agent: string) => ({
		v: 1 as const,
		id,
		at,
		task,
		agent,
		source: CLAUDE_SOURCE
	});

	// Every agent's tally, summed across the files that hold its records.
	const tallies = new Map<string, Tally>();
	for (const f of files)
		for (const [agent, t] of f.tallies) {
			const sum = tallies.get(agent);
			if (!sum) {
				tallies.set(agent, { ...t, files: new Set(t.files), mcp: new Map(t.mcp) });
				continue;
			}
			sum.first = Math.min(sum.first, t.first);
			sum.last = Math.max(sum.last, t.last);
			sum.model ??= t.model;
			sum.tools += t.tools;
			sum.commands += t.commands;
			sum.commandsFailed += t.commandsFailed;
			sum.edits += t.edits;
			for (const p of t.files) sum.files.add(p);
			for (const [s, m] of t.mcp) {
				const x = sum.mcp.get(s) ?? { calls: 0, failed: 0 };
				sum.mcp.set(s, { calls: x.calls + m.calls, failed: x.failed + m.failed });
			}
			sum.tokensIn += t.tokensIn;
			sum.tokensOut += t.tokensOut;
		}

	const spawns = new Map<string, Spawn>();
	for (const f of files)
		for (const s of f.spawns) if (!spawns.has(s.toolUseId)) spawns.set(s.toolUseId, s);
	const returns = new Map<string, Returned>();
	for (const f of files)
		for (const r of f.returns) if (!returns.has(r.toolUseId)) returns.set(r.toolUseId, r);
	const notices = new Map<string, Notice>();
	for (const f of files) for (const [id, n] of f.notices) if (!notices.has(id)) notices.set(id, n);
	const byCall = new Map<string, string>();
	for (const [agent, m] of metas) if (m.toolUseId) byCall.set(m.toolUseId, agent);
	for (const r of returns.values()) if (r.agentId) byCall.set(r.toolUseId, r.agentId);

	const main = tallies.get('main');
	if (main || spawns.size)
		events.push({
			...env(
				'cc-main-joined',
				main?.first ?? Math.min(...[...spawns.values()].map((s) => s.at)),
				'main'
			),
			kind: 'agent.joined',
			name: 'The worker',
			harness: 'claude',
			model: main?.model ?? undefined
		});

	const helpers = new Set<string>();
	// Helpers brought in by one turn share its time: a few ms apart keeps them in the order called.
	let last = -1;
	let k = 0;
	for (const s of [...spawns.values()].sort((a, b) => a.at - b.at)) {
		const child = byCall.get(s.toolUseId) ?? s.toolUseId;
		if (child === 'main' || helpers.has(child)) continue;
		helpers.add(child);
		k = s.at === last ? k + 3 : 0;
		last = s.at;
		const t0 = s.at + k;
		const meta = metas.get(child);
		const id = safeId(s.toolUseId);
		const title = s.description ?? meta?.description ?? s.type ?? 'Helper';
		const name = s.name ?? title;
		events.push(
			{
				...env(`cc-handoff-${id}`, t0, s.by),
				kind: 'message',
				to: child,
				intent: 'handoff',
				step: 'run',
				// The helper is named for its task; a named helper's task is the summary.
				summary: s.name && s.name !== title ? title : undefined
			},
			{
				...env(`cc-joined-${id}`, t0 + 1, child),
				kind: 'agent.joined',
				parent: s.by,
				name,
				type: s.type ?? meta?.agentType ?? undefined,
				harness: 'claude',
				model: tallies.get(child)?.model ?? undefined
			},
			{ ...env(`cc-step-${id}`, t0 + 2, child), kind: 'step.started', step: 'run', title }
		);
		const end = ending(returns.get(s.toolUseId), notices.get(s.toolUseId));
		if (!end) continue;
		const at = Math.max(end.at, t0 + 3);
		events.push(
			{
				...env(`cc-done-${id}`, at, child),
				kind: 'step.finished',
				step: 'run',
				outcome: end.step,
				summary: end.summary ?? undefined
			},
			...(end.left === 'stopped'
				? []
				: [
						{
							...env(`cc-back-${id}`, at + 1, child),
							kind: 'message' as const,
							to: s.by,
							intent: 'result' as const,
							step: 'run',
							summary: end.summary ?? undefined
						}
					]),
			{
				...env(`cc-left-${id}`, at + 2, child),
				kind: 'agent.left',
				outcome: end.left,
				summary: end.summary ?? undefined
			}
		);
	}

	// A helper whose records are here but whose call is not (it fell outside what was read).
	for (const [agent, t] of tallies) {
		if (agent === 'main' || helpers.has(agent)) continue;
		helpers.add(agent);
		const meta = metas.get(agent);
		const id = safeId(agent);
		const title = str(meta?.description) ?? str(meta?.agentType, 64) ?? 'Helper';
		events.push(
			{
				...env(`cc-joined-a-${id}`, t.first, agent),
				kind: 'agent.joined',
				parent: meta?.parentAgentId ?? 'main',
				name: title,
				type: str(meta?.agentType, 64) ?? undefined,
				harness: 'claude',
				model: t.model ?? undefined
			},
			{ ...env(`cc-step-a-${id}`, t.first + 1, agent), kind: 'step.started', step: 'run', title }
		);
	}

	const skills = files.flatMap((f) => f.skills).sort((a, b) => a.at - b.at);
	skills.forEach((k, n) =>
		events.push({
			...env(`cc-skill-${safeId(k.agent).slice(0, 24)}-${n}`, k.at, k.agent),
			kind: 'skill.used',
			skill: k.skill,
			via: k.via,
			...(k.agent !== 'main' && helpers.has(k.agent) ? { step: 'run' } : {})
		})
	);

	const activity: Record<string, AgentActivity> = {};
	for (const [agent, t] of tallies)
		activity[agent] = {
			tools: t.tools,
			commands: t.commands,
			commandsFailed: t.commandsFailed,
			edits: t.edits,
			files: t.files.size,
			mcp: [...t.mcp]
				.map(([server, m]) => ({ server, ...m }))
				.sort((a, b) => b.calls - a.calls)
				.slice(0, 8),
			tokensIn: t.tokensIn,
			tokensOut: t.tokensOut
		};
	return { events, activity };
}

/** The helper's id from its transcript's file name, `agent-<id>.jsonl`. */
export const subagentId = (file: string) =>
	/^agent-([\w-]{1,64})\.jsonl$/.exec(path.basename(file))?.[1] ?? null;
