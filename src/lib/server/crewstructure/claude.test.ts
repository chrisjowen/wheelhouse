import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
	appendFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { foldCrew } from '../../crewstructure';
import { transcriptDirName } from '../buildlog/reader';
import {
	claudeCrew,
	ClaudeTranscript,
	launchedFor,
	skillFromPath,
	type ClaudeMatch
} from './claude';
import { CrewStructureReader } from './reader';

const WT = '/pool/wheelhouse-a1/3/wheelhouse';
const T = Date.parse('2026-12-15T14:00:00Z');
const at = (m: number) => new Date(T + m * 60_000).toISOString();

/** Claude Code records as the worker's session writes them (only the fields the adapter reads). */
function session(branch: string, cwd = WT) {
	const out: object[] = [];
	const rec = (m: number, r: object, extra: object = {}) =>
		out.push({ timestamp: at(m), cwd, gitBranch: branch, sessionId: 's1', ...r, ...extra });
	const say = (m: number, id: string, blocks: object[], extra: object = {}) =>
		rec(
			m,
			{
				type: 'assistant',
				message: {
					id,
					model: 'claude-opus-5-5',
					content: blocks,
					usage: { input_tokens: 10, cache_creation_input_tokens: 90, output_tokens: 50 }
				}
			},
			extra
		);
	const back = (m: number, id: string, result: object | null, error = false, extra: object = {}) =>
		rec(
			m,
			{
				type: 'user',
				message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: error }] },
				...(result ? { toolUseResult: result } : {})
			},
			extra
		);
	return { out, rec, say, back };
}

const agent = (id: string, input: object) => ({ type: 'tool_use', id, name: 'Agent', input });
const tool = (id: string, name: string, input: object = {}) => ({
	type: 'tool_use',
	id,
	name,
	input
});
const lines = (rs: object[]) => rs.map((r) => JSON.stringify(r));

describe('the Claude transcript adapter', () => {
	const match: ClaudeMatch = { cwds: [WT], branch: 'fm/crew', since: T, until: null };

	it('turns Agent calls, their results and background notifications into the crew', () => {
		const s = session('fm/crew');
		// The worker starts on a detached HEAD, then branches.
		s.rec(0, { type: 'user', message: { content: 'the brief' } }, { gitBranch: 'HEAD' });
		s.say(1, 'm1', [
			agent('toolu_explore01', { subagent_type: 'Explore', description: 'Find themed components' })
		]);
		s.back(4, 'toolu_explore01', { status: 'completed', agentId: 'a1', totalToolUseCount: 12 });
		s.say(5, 'm2', [
			agent('toolu_pages0001', {
				subagent_type: 'general-purpose',
				description: 'Album grid in dark',
				run_in_background: true
			}),
			tool('toolu_skill0001', 'Skill', { skill: 'frontend-design' })
		]);
		s.back(5.1, 'toolu_pages0001', { status: 'async_launched', agentId: 'a2' });
		s.say(6, 'm3', [
			tool('toolu_read00001', 'Read', {
				file_path:
					'/Users/x/.claude/plugins/cache/mkt/superpowers/5.0.0/skills/test-driven-development/SKILL.md'
			}),
			tool('toolu_bash00001', 'Bash', { command: 'npm run check' }),
			tool('toolu_edit00001', 'Edit', { file_path: `${WT}/src/app.css` })
		]);
		s.back(6.5, 'toolu_bash00001', null, true);
		s.rec(20, {
			type: 'user',
			message: {
				content:
					'<task-notification><task-id>a2</task-id><tool-use-id>toolu_pages0001</tool-use-id><status>completed</status><summary>Agent "Album grid in dark" completed</summary></task-notification>'
			}
		});
		// A failed helper, and one still running.
		s.say(21, 'm4', [
			agent('toolu_share0001', { subagent_type: 'general-purpose', description: 'Share dialog' })
		]);
		s.back(24, 'toolu_share0001', null, true);
		s.say(25, 'm5', [
			agent('toolu_review001', { subagent_type: 'code-reviewer', description: 'Review the diff' })
		]);

		// The helper's own file: its records, and a helper it brought in itself.
		const h = session('fm/crew');
		const side = { isSidechain: true, agentId: 'a2' };
		h.rec(5.2, { type: 'user', message: { content: 'go' } }, side);
		h.say(
			7,
			'h1',
			[agent('toolu_nested001', { subagent_type: 'Explore', description: 'Find the grid styles' })],
			side
		);
		h.back(
			9,
			'toolu_nested001',
			{ status: 'completed', agentId: 'a3', totalToolUseCount: 3 },
			false,
			side
		);
		h.say(10, 'h2', [tool('toolu_mcp000001', 'mcp__chrome-devtools__take_screenshot')], side);

		const main = new ClaudeTranscript(match);
		main.feed(lines(s.out));
		const helper = new ClaudeTranscript(match, 'a2');
		helper.feed(lines(h.out));
		const { events, activity } = claudeCrew('crew', [main, helper]);
		const f = foldCrew(events);

		expect(f.agents.map((a) => [a.id, a.depth, a.name])).toEqual([
			['main', 0, 'The worker'],
			['a1', 1, 'Find themed components'],
			['a2', 1, 'Album grid in dark'],
			['a3', 2, 'Find the grid styles'],
			['toolu_share0001', 1, 'Share dialog'],
			['toolu_review001', 1, 'Review the diff']
		]);
		const by = Object.fromEntries(f.agents.map((a) => [a.id, a]));
		expect(by.a1).toMatchObject({ type: 'Explore', outcome: 'done', left: T + 4 * 60_000 + 2 });
		expect(by.a1.steps[0]).toMatchObject({ outcome: 'ok', summary: '12 tool calls' });
		expect(by.a2).toMatchObject({
			outcome: 'done',
			leftSummary: 'Agent "Album grid in dark" completed'
		});
		expect(by.toolu_share0001.steps[0].outcome).toBe('failed');
		expect(by.toolu_review001.left).toBeNull();
		expect(f.stats).toMatchObject({ agents: 6, working: 1, handoffs: 5, results: 4, failed: 1 });
		expect(by.main.skills.map((k) => [k.skill, k.via])).toEqual([
			['frontend-design', 'invoked'],
			['superpowers:test-driven-development', 'read']
		]);
		expect(activity.main).toMatchObject({
			tools: 8,
			commands: 1,
			commandsFailed: 1,
			edits: 1,
			files: 1,
			tokensIn: 500,
			tokensOut: 250
		});
		expect(activity.a2.mcp).toEqual([{ server: 'chrome-devtools', calls: 1, failed: 0 }]);
	});

	it('counts only the task’s records: its worktree, its branch, its window', () => {
		const other = session('fm/earlier-task');
		other.say(1, 'o1', [agent('toolu_other0001', { description: 'Earlier task' })]);
		const late = session('fm/crew');
		late.say(-30, 'l1', [agent('toolu_late00001', { description: 'Before dispatch' })]);
		const mine = session('fm/crew', `${WT}/src`);
		mine.say(3, 'n1', [agent('toolu_mine00001', { description: 'Mine' })]);
		const t = new ClaudeTranscript(match);
		t.feed(lines([...other.out, ...late.out, ...mine.out]));
		// A session that started in another slot (one whose folder name is the same).
		const elsewhere = session('fm/crew', '/pool/wheelhouse-a1/4/wheelhouse');
		elsewhere.say(2, 'e1', [agent('toolu_else00001', { description: 'Another slot' })]);
		const e = new ClaudeTranscript(match);
		e.feed(lines(elsewhere.out));
		expect(e.foreign).toBe(true);
		const f = foldCrew(claudeCrew('crew', [t, e]).events);
		expect(f.agents.map((a) => a.name)).toEqual(['The worker', 'Mine']);
	});

	it('keeps a session that moved out of its worktree, and drops one launched for another task', () => {
		const home = '/home/fm';
		const launched = (task: string) => ({
			type: 'attachment',
			attachment: {
				type: 'environment',
				snapshot: {
					workingDirectory: WT,
					additionalWorkingDirectories: [
						`${home}/state/operational-inbox`,
						`${home}/state/${task}.inbox`,
						`${home}/data/${task}`
					]
				}
			}
		});
		const withLaunch: ClaudeMatch = { ...match, launch: { home, task: 'crew' } };

		const mine = session('HEAD');
		mine.rec(0, launched('crew'));
		mine.say(2, 'm1', [agent('toolu_moved0001', { description: 'Set up accounts' })], {
			cwd: `${home}/data/crew`
		});
		const t = new ClaudeTranscript(withLaunch);
		t.feed(lines(mine.out));

		// An earlier scout in the same slot, on a detached HEAD and still going as this task starts.
		const scout = session('HEAD');
		scout.rec(-10, launched('earlier-scout'));
		scout.say(1, 's1', [agent('toolu_scout0001', { description: 'Research sources' })]);
		const o = new ClaudeTranscript(withLaunch);
		o.feed(lines(scout.out));
		expect(o.foreign).toBe(true);

		const f = foldCrew(claudeCrew('crew', [t, o]).events);
		expect(f.agents.map((a) => a.name)).toEqual(['The worker', 'Set up accounts']);
	});

	it('reads the task a session was launched for from the folders Firstmate gave it', () => {
		const home = '/home/fm';
		expect(
			launchedFor(
				[`${home}/state/operational-inbox`, `${home}/data/other`, `${home}/state/crew.inbox`],
				home
			)
		).toBe('crew');
		expect(launchedFor([`${home}/data/crew/`, '/elsewhere/data/x'], `${home}/`)).toBe('crew');
		expect(launchedFor([`${home}/.agents/skills`, '/elsewhere/state/x.inbox'], home)).toBeNull();
		expect(launchedFor(undefined, home)).toBeNull();
	});

	it('names a skill read from its SKILL.md', () => {
		expect(skillFromPath('/w/.claude/skills/tdd/SKILL.md')).toBe('tdd');
		expect(
			skillFromPath(
				'/u/.claude/plugins/cache/official/superpowers/5.1.0/skills/brainstorming/SKILL.md'
			)
		).toBe('superpowers:brainstorming');
		expect(skillFromPath('/w/docs/SKILL.md')).toBeNull();
	});
});

describe('CrewStructureReader', () => {
	let root: string;
	let home: string;
	let projects: string;
	let worktree: string;

	beforeEach(() => {
		root = realpathSync(mkdtempSync(path.join(tmpdir(), 'wh-crewstructure-')));
		home = path.join(root, 'home');
		projects = path.join(root, 'projects');
		worktree = path.join(root, 'slot');
		mkdirSync(path.join(home, 'state'), { recursive: true });
		mkdirSync(worktree, { recursive: true });
		writeFileSync(path.join(home, 'state', 'crew.meta'), `harness=claude\nworktree=${worktree}\n`);
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('reads the worker’s session and its helpers’ files, and what is appended later', async () => {
		const dir = path.join(projects, transcriptDirName(worktree));
		const s = session('fm/crew', worktree);
		s.say(1, 'm1', [agent('toolu_explore01', { subagent_type: 'Explore', description: 'Scan' })]);
		mkdirSync(path.join(dir, 's1', 'subagents'), { recursive: true });
		writeFileSync(path.join(dir, 's1.jsonl'), lines(s.out).join('\n') + '\n');
		writeFileSync(
			path.join(dir, 's1', 'subagents', 'agent-a1.meta.json'),
			JSON.stringify({ agentType: 'Explore', description: 'Scan', toolUseId: 'toolu_explore01' })
		);
		const h = session('fm/crew', worktree);
		h.say(2, 'h1', [tool('toolu_bash00001', 'Bash')], { isSidechain: true, agentId: 'a1' });
		writeFileSync(
			path.join(dir, 's1', 'subagents', 'agent-a1.jsonl'),
			lines(h.out).join('\n') + '\n'
		);

		let now = T + 5 * 60_000;
		const reader = new CrewStructureReader({
			homeDir: home,
			projectsDir: projects,
			now: () => now
		});
		// The files are written now, whatever T is: no window, so their times do not matter.
		const ctx = {
			taskId: 'crew',
			worktree,
			branch: 'fm/crew',
			since: null,
			until: null,
			live: true
		};
		const first = await reader.read(ctx);
		if (!first.available) throw new Error(first.reason);
		expect(first.value.fold.agents.map((a) => a.id)).toEqual(['main', 'a1']);
		expect(first.value.activity.a1.commands).toBe(1);
		expect(first.value.fold.agents[1].left).toBeNull();

		const more = session('fm/crew', worktree);
		more.back(4, 'toolu_explore01', { status: 'completed', agentId: 'a1', totalToolUseCount: 1 });
		appendFileSync(path.join(dir, 's1.jsonl'), lines(more.out).join('\n') + '\n');
		now += 10_000;
		const second = await reader.read(ctx);
		if (!second.available) throw new Error(second.reason);
		expect(second.value.fold.agents[1]).toMatchObject({ outcome: 'done' });
		expect(second.value.until).toBe(now);
	});

	it('says why when the worker runs another harness', async () => {
		writeFileSync(path.join(home, 'state', 'crew.meta'), `harness=codex\nworktree=${worktree}\n`);
		const reader = new CrewStructureReader({ homeDir: home, projectsDir: projects });
		const v = await reader.read({
			taskId: 'crew',
			worktree,
			branch: null,
			since: null,
			until: null,
			live: false
		});
		expect(v).toEqual({
			available: false,
			reason: 'Wheelhouse reads a Claude Code worker’s helpers; this worker runs codex.'
		});
	});
});

/**
 * Real Claude Code worker sessions, redacted (fixtures/): only the fields the
 * adapter reads, every path made up, prompts, text and tool output dropped.
 * `scout` is a scout that sent four helpers off in the background and was then
 * cleaned up (Firstmate no longer records its worktree); `moved` is a worker
 * whose session moved out of its worktree before it brought a helper in.
 */
describe('real worker sessions (redacted)', () => {
	const FIX = path.join(import.meta.dirname, 'fixtures');
	const HOME = '/home/fm';
	let projects: string;

	beforeEach(() => {
		projects = realpathSync(mkdtempSync(path.join(tmpdir(), 'wh-crewreal-')));
	});
	afterEach(() => rmSync(projects, { recursive: true, force: true }));

	/**
	 * A fixture's session and its helpers, written where Claude Code keeps them,
	 * moved in time to have just ended (the files are made now). Its window.
	 */
	function install(name: string, worktree: string): { since: number; until: number } {
		const own = readFileSync(path.join(FIX, `${name}.jsonl`), 'utf8')
			.trim()
			.split('\n');
		const times = own.map((l) => Date.parse(JSON.parse(l).timestamp));
		const shift = Date.now() - 60_000 - Math.max(...times);
		const move = (text: string) =>
			text
				.trim()
				.split('\n')
				.map((l) => {
					const r = JSON.parse(l);
					r.timestamp = new Date(Date.parse(r.timestamp) + shift).toISOString();
					return JSON.stringify(r);
				})
				.join('\n') + '\n';
		const dir = path.join(projects, transcriptDirName(worktree));
		const sub = path.join(dir, name, 'subagents');
		mkdirSync(sub, { recursive: true });
		writeFileSync(path.join(dir, `${name}.jsonl`), move(own.join('\n')));
		for (const f of readdirSync(FIX).filter((f) => f.startsWith(`${name}.agent-`))) {
			const text = readFileSync(path.join(FIX, f), 'utf8');
			const to = path.join(sub, f.slice(name.length + 1));
			writeFileSync(to, f.endsWith('.jsonl') ? move(text) : text);
		}
		return { since: Math.min(...times) + shift - 60_000, until: Date.now() };
	}

	it('finds a landed scout by the folders it was launched with, and its background helpers', async () => {
		const w = install('scout', '/pool/asklocal-c0/3/asklocal');
		const reader = new CrewStructureReader({ homeDir: HOME, projectsDir: projects });
		const v = await reader.read({
			taskId: 'sources-scout',
			worktree: null,
			branch: 'fm/sources-scout',
			...w,
			live: false
		});
		if (!v.available) throw new Error(v.reason);
		const f = v.value.fold;
		expect(f.agents.map((a) => [a.name, a.parent, a.type, a.outcome])).toEqual([
			['The worker', null, null, null],
			['Research experiences/attractions platforms', 'main', 'general-purpose', 'done'],
			['Research ticketing majors', 'main', 'general-purpose', 'done'],
			['Research community/music/listings sources', 'main', 'general-purpose', 'done'],
			['Research SG/Berlin/Newcastle local sources', 'main', 'general-purpose', 'done']
		]);
		expect(f.stats).toMatchObject({ agents: 5, working: 0, handoffs: 4, results: 4 });
	});

	it('keeps the helper of a worker that moved out of its worktree', async () => {
		const w = install('moved', '/pool/wheelhouse-a5/6/wheelhouse');
		const reader = new CrewStructureReader({ homeDir: HOME, projectsDir: projects });
		const v = await reader.read({
			taskId: 'bridge-v1',
			worktree: '/pool/wheelhouse-a5/6/wheelhouse',
			branch: 'fm/bridge-v1',
			...w,
			live: true
		});
		if (!v.available) throw new Error(v.reason);
		expect(v.value.fold.agents.map((a) => [a.name, a.outcome])).toEqual([
			['The worker', null],
			['Set up isolated test gateway accounts', 'done']
		]);
	});

	it('leaves a pooled slot’s earlier scout out of the next task there', async () => {
		const w = install('scout', '/pool/asklocal-c0/3/asklocal');
		const reader = new CrewStructureReader({ homeDir: HOME, projectsDir: projects });
		const v = await reader.read({
			taskId: 'next-task',
			worktree: '/pool/asklocal-c0/3/asklocal',
			branch: 'fm/next-task',
			...w,
			live: true
		});
		if (!v.available) throw new Error(v.reason);
		expect(v.value.fold.agents).toEqual([]);
	});

	it('says so when a landed task’s sessions cannot be found', async () => {
		const w = install('scout', '/pool/asklocal-c0/3/asklocal');
		const reader = new CrewStructureReader({ homeDir: HOME, projectsDir: projects });
		const v = await reader.read({
			taskId: 'never-ran',
			worktree: null,
			branch: 'fm/never-ran',
			...w,
			live: false
		});
		expect(v).toEqual({
			available: false,
			reason: 'Wheelhouse cannot find this worker’s Claude Code conversation.'
		});
	});
});
