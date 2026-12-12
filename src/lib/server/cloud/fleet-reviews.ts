import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { CommsTopic, FleetReviewAsk, FleetReviewOptIn, PrState } from '../../comms';
import type { FleetsResult } from '../../fleets';
import type { TaskSummary as Task } from '../../types';
import { githubPull } from '../firstmate/evidence';
import { runBounded } from '../firstmate/exec';

/**
 * The captain's PRs put to a fleet for review (wheelhouse-cloud docs/protocol.md §6.14
 * `POST …/comms/reviews` and `…/reviews/state`; design.md "Fleet comms", PR review
 * requests).
 *
 * - **Asked.** The captain clicks *Ask the fleet to review* on a task's PR, or a project
 *   of theirs is opted in (*Ask the fleet to review PRs from this project*, off unless
 *   they turn it on). The PR is read from GitHub here (its title, size and state) and
 *   becomes a review topic in the fleet's comms, which everyone in the fleet sees.
 *   Nothing else a task does reaches the fleet.
 * - **Followed.** Each PR put to a fleet is remembered here, and while it is open the
 *   sweep reads its state from what Wheelhouse knows (the task's recorded merge, else
 *   `gh pr view`) and tells the fleet when it merges or closes, so its topic follows.
 *
 * Kept in `<config>/cloud/comms/reviews.json`, beside the comms logs. A project opted in
 * keeps the PRs its tasks had then (`before`): only the ones raised after are asked.
 */

export const REVIEWS_SCHEMA = 'wheelhouse-fleet-reviews.v1';

/** A PR as GitHub says it is now, with what a review request carries. */
export interface PrFacts {
	title: string;
	state: PrState;
	draft: boolean;
	add?: number;
	del?: number;
	files?: number;
}

/** What it asks with: a §6.14 request through this Mac's pairing, and GitHub. */
export interface FleetReviewsDeps {
	call: <T>(method: 'GET' | 'POST', path: string, body?: unknown) => Promise<FleetsResult<T>>;
	pr: (url: string) => Promise<PrFacts | null>;
	now?: () => number;
}

export type AskResult =
	| { ok: true; asked: FleetReviewAsk; opened: boolean }
	| { ok: false; status: number; message: string };

interface Kept {
	schema: typeof REVIEWS_SCHEMA;
	asked: FleetReviewAsk[];
	projects: Record<string, FleetReviewOptIn>;
}

/** PRs put to fleets, at most: the oldest done ones go first. */
const MAX_ASKED = 500;
/** PR addresses a project had when it was opted in, at most. */
const MAX_BEFORE = 500;
/** How long an open PR's state read from GitHub is trusted. */
const STATE_TTL_MS = 2 * 60_000;
/** How long after an ask the sweep made failed before it tries again. */
const RETRY_MS = 10 * 60_000;

const empty = (): Kept => ({ schema: REVIEWS_SCHEMA, asked: [], projects: {} });

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);
const STATES = new Set<PrState>(['open', 'merged', 'closed']);
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;

function askedOf(v: unknown): FleetReviewAsk | null {
	if (!isObj(v)) return null;
	const { fleet, url, repo, number, topic, state } = v;
	if (typeof fleet !== 'string' || !SLUG.test(fleet)) return null;
	if (typeof url !== 'string' || !githubPull(url)) return null;
	if (typeof repo !== 'string' || typeof number !== 'number' || typeof topic !== 'string')
		return null;
	if (!STATES.has(state as PrState)) return null;
	return {
		fleet,
		url,
		repo,
		number,
		title: typeof v.title === 'string' ? v.title : '',
		topic,
		state: state as PrState,
		task: typeof v.task === 'string' ? v.task : null,
		project: typeof v.project === 'string' ? v.project : null,
		auto: v.auto === true,
		askedAt: typeof v.askedAt === 'number' ? v.askedAt : 0
	};
}

function optInOf(v: unknown): FleetReviewOptIn | null {
	if (!isObj(v) || typeof v.fleet !== 'string' || !SLUG.test(v.fleet)) return null;
	return {
		fleet: v.fleet,
		since: typeof v.since === 'number' ? v.since : 0,
		before: Array.isArray(v.before)
			? v.before.filter((u): u is string => typeof u === 'string').slice(0, MAX_BEFORE)
			: []
	};
}

/** The kept file, checked: anything it cannot read is left out. */
export function parseKept(v: unknown): Kept {
	if (!isObj(v) || v.schema !== REVIEWS_SCHEMA) return empty();
	const projects: Record<string, FleetReviewOptIn> = {};
	if (isObj(v.projects))
		for (const [id, o] of Object.entries(v.projects)) {
			const got = optInOf(o);
			if (got) projects[id] = got;
		}
	return {
		schema: REVIEWS_SCHEMA,
		asked: Array.isArray(v.asked)
			? v.asked.map(askedOf).filter((a): a is FleetReviewAsk => a !== null)
			: [],
		projects
	};
}

/**
 * The PR a task has, as the fleet takes it: a github.com pull request, `repo` as
 * `owner/name` in lower case; null for any other.
 */
export function taskPull(
	task: Pick<Task, 'pr'>
): { url: string; repo: string; number: number } | null {
	const url = task.pr?.url;
	const pull = url ? githubPull(url) : null;
	return pull
		? { url: url!, repo: `${pull.owner}/${pull.repo}`.toLowerCase(), number: pull.number }
		: null;
}

export class FleetReviews {
	private kept: Kept | null = null;
	private writing: Promise<void> = Promise.resolve();
	private sweeping = false;
	/** Each open PR's state, as last read, and when. */
	private states = new Map<string, { state: PrState; at: number }>();
	/** PRs the sweep failed to ask for, and when. */
	private failed = new Map<string, number>();
	private now: () => number;

	constructor(
		private file: string,
		private deps: FleetReviewsDeps
	) {
		this.now = deps.now ?? Date.now;
	}

	private async load(): Promise<Kept> {
		if (this.kept) return this.kept;
		let v: unknown = null;
		try {
			v = JSON.parse(await readFile(this.file, 'utf8'));
		} catch {
			// none yet, or unreadable: start again
		}
		this.kept = parseKept(v);
		return this.kept;
	}

	private save(): Promise<void> {
		const text = JSON.stringify(this.kept ?? empty(), null, '\t') + '\n';
		this.writing = this.writing
			.catch(() => {})
			.then(async () => {
				await mkdir(path.dirname(this.file), { recursive: true });
				const tmp = `${this.file}.${process.pid}.tmp`;
				await writeFile(tmp, text, { mode: 0o600 });
				await rename(tmp, this.file);
			});
		return this.writing;
	}

	/** The fleets a task's PR was put to. */
	async askedFor(task: Pick<Task, 'pr'>): Promise<FleetReviewAsk[]> {
		const url = task.pr?.url;
		return url ? (await this.load()).asked.filter((a) => a.url === url) : [];
	}

	/** The fleet a project asks to review its PRs, or null while it does not. */
	async optIn(project: string): Promise<FleetReviewOptIn | null> {
		return (await this.load()).projects[project] ?? null;
	}

	/**
	 * Opts a project in (a fleet) or out (null). Its tasks' PRs now (`existing`) stay
	 * as they are: only the PRs raised after are asked.
	 */
	async setOptIn(
		project: string,
		fleet: string | null,
		existing: readonly string[]
	): Promise<FleetReviewOptIn | null> {
		const kept = await this.load();
		const prior = kept.projects[project];
		if (!fleet) delete kept.projects[project];
		else if (prior?.fleet !== fleet)
			kept.projects[project] = {
				fleet,
				since: this.now(),
				before: [...new Set(existing)].slice(0, MAX_BEFORE)
			};
		await this.save();
		return kept.projects[project] ?? null;
	}

	/**
	 * Puts a task's PR to a fleet for review: read from GitHub, then `POST
	 * …/comms/reviews`. Asking again answers with the same topic. Only a task of this
	 * Wheelhouse's, so only the captain's own PR; Fleetyard refuses one someone else in
	 * the fleet asked for first.
	 */
	async ask(
		fleet: string,
		task: Pick<Task, 'id' | 'projectId' | 'pr'>,
		auto = false
	): Promise<AskResult> {
		if (!SLUG.test(fleet)) return { ok: false, status: 400, message: 'Name one of your fleets.' };
		const pull = taskPull(task);
		if (!pull)
			return {
				ok: false,
				status: 422,
				message: task.pr
					? 'Only a GitHub pull request can be put to the fleet.'
					: 'This task has no pull request yet.'
			};
		const facts = await this.deps.pr(pull.url);
		if (!facts)
			return {
				ok: false,
				status: 502,
				message: 'GitHub could not be read for this PR. Try again.'
			};
		if (facts.state !== 'open')
			return {
				ok: false,
				status: 409,
				message: `This PR is ${facts.state}: there is nothing to review.`
			};
		// A project's standing word waits for the PR to be ready; the captain's click does not.
		if (auto && facts.draft)
			return {
				ok: false,
				status: 409,
				message: 'This PR is a draft: it is asked once it is ready.'
			};
		const got = await this.deps.call<{ topic: CommsTopic; opened: boolean }>(
			'POST',
			`/v1/fleets/${encodeURIComponent(fleet)}/comms/reviews`,
			{
				pr: {
					repo: pull.repo,
					number: pull.number,
					url: pull.url,
					title: facts.title,
					...(facts.add !== undefined ? { add: facts.add } : {}),
					...(facts.del !== undefined ? { del: facts.del } : {}),
					...(facts.files !== undefined ? { files: facts.files } : {})
				}
			}
		);
		if (!got.ok) return { ok: false, status: got.status || 502, message: got.message };
		const asked: FleetReviewAsk = {
			fleet,
			url: pull.url,
			repo: pull.repo,
			number: pull.number,
			title: facts.title,
			topic: got.value.topic.id,
			state: 'open',
			task: task.id,
			project: task.projectId,
			auto,
			askedAt: this.now()
		};
		const kept = await this.load();
		const prior = kept.asked.findIndex((a) => a.fleet === fleet && a.url === pull.url);
		if (prior >= 0) kept.asked[prior] = { ...asked, askedAt: kept.asked[prior].askedAt };
		else kept.asked.push(asked);
		this.trim(kept);
		this.states.set(pull.url, { state: 'open', at: this.now() });
		await this.save();
		return { ok: true, asked: prior >= 0 ? kept.asked[prior] : asked, opened: got.value.opened };
	}

	/** Keeps the newest; a PR still open is never dropped for a done one. */
	private trim(kept: Kept): void {
		if (kept.asked.length <= MAX_ASKED) return;
		const done = kept.asked
			.filter((a) => a.state !== 'open')
			.sort((a, b) => a.askedAt - b.askedAt)
			.slice(0, kept.asked.length - MAX_ASKED);
		kept.asked = kept.asked.filter((a) => !done.includes(a));
	}

	/** A PR's state now: merged when the task's merge is recorded, else from GitHub (kept a while). */
	private async stateOf(url: string, tasks: readonly Task[]): Promise<PrState | null> {
		if (tasks.some((t) => t.pr?.url === url && t.mergedAt)) return 'merged';
		const seen = this.states.get(url);
		if (seen && this.now() - seen.at < STATE_TTL_MS) return seen.state;
		const facts = await this.deps.pr(url);
		if (!facts) return null;
		this.states.set(url, { state: facts.state, at: this.now() });
		return facts.state;
	}

	/**
	 * One look over the captain's tasks: each PR put to a fleet that merged or closed (or
	 * opened again) is told to that fleet, and each new PR of an opted-in project is put
	 * to its fleet. One sweep at a time.
	 */
	async sweep(tasks: readonly Task[]): Promise<void> {
		if (this.sweeping) return;
		this.sweeping = true;
		try {
			await this.follow(tasks);
			await this.autoAsk(tasks);
		} finally {
			this.sweeping = false;
		}
	}

	private async follow(tasks: readonly Task[]): Promise<void> {
		const kept = await this.load();
		let changed = false;
		const gone = new Set<FleetReviewAsk>();
		for (const a of kept.asked) {
			if (a.state === 'merged') continue;
			const state = await this.stateOf(a.url, tasks);
			if (!state || state === a.state) continue;
			const got = await this.deps.call<{ topic: CommsTopic; changed: boolean }>(
				'POST',
				`/v1/fleets/${encodeURIComponent(a.fleet)}/comms/reviews/state`,
				{ repo: a.repo, number: a.number, state }
			);
			if (got.ok) a.state = state;
			// Merged already on the fleet: nothing more to say.
			else if (got.status === 409) a.state = 'merged';
			// The fleet no longer has it (or the captain left it): stop following it.
			else if (got.status === 404 || got.status === 403) gone.add(a);
			else continue;
			changed = true;
		}
		if (gone.size) kept.asked = kept.asked.filter((a) => !gone.has(a));
		if (changed) await this.save();
	}

	private async autoAsk(tasks: readonly Task[]): Promise<void> {
		const kept = await this.load();
		for (const [project, opt] of Object.entries(kept.projects)) {
			for (const t of tasks) {
				if (t.projectId !== project || !t.pr || t.mergedAt) continue;
				const url = t.pr.url;
				if (opt.before.includes(url)) continue;
				if (kept.asked.some((a) => a.url === url && a.fleet === opt.fleet)) continue;
				const failedAt = this.failed.get(url);
				if (failedAt !== undefined && this.now() - failedAt < RETRY_MS) continue;
				const got = await this.ask(opt.fleet, t, true);
				if (got.ok) this.failed.delete(url);
				else this.failed.set(url, this.now());
			}
		}
	}
}

/** A PR from GitHub (`gh pr view`), or null when it cannot be read. */
export async function ghPr(
	url: string,
	env: NodeJS.ProcessEnv = process.env
): Promise<PrFacts | null> {
	if (env.WHEELHOUSE_NO_GH === '1' || !githubPull(url)) return null;
	const r = await runBounded(
		'gh',
		['pr', 'view', url, '--json', 'title,state,isDraft,additions,deletions,changedFiles'],
		{ env: { ...env, GH_PROMPT_DISABLED: '1' }, timeoutMs: 10_000, maxOutputBytes: 64 * 1024 }
	);
	if (!r.ok) return null;
	try {
		return parseGhPr(JSON.parse(r.stdout));
	} catch {
		return null;
	}
}

const whole = (v: unknown) =>
	typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;

/** `gh pr view --json title,state,isDraft,additions,deletions,changedFiles`, checked. */
export function parseGhPr(v: unknown): PrFacts | null {
	if (!isObj(v) || typeof v.title !== 'string' || !v.title.trim()) return null;
	const state = typeof v.state === 'string' ? v.state.toLowerCase() : '';
	if (!STATES.has(state as PrState)) return null;
	const facts: PrFacts = {
		title: v.title.trim().slice(0, 300),
		state: state as PrState,
		draft: v.isDraft === true
	};
	const add = whole(v.additions);
	const del = whole(v.deletions);
	const files = whole(v.changedFiles);
	if (add !== undefined) facts.add = add;
	if (del !== undefined) facts.del = del;
	if (files !== undefined) facts.files = files;
	return facts;
}
