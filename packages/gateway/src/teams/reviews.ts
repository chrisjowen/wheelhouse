// Reviews between ships (docs/teams.md, "Reviews between ships"): pull requests a team's ships ask the
// rest of the team to review, who each one is for, who has taken it, and the team's must-have passage
// steps. "For you" is the dev portal's to say: you own something the change touches, or something you
// own calls what it changes. Fleetyard keeps only what other ships may see of a PR (its title, link,
// what it touches, its checks and who is reviewing it), never its diff and never a crew's draft
// comments: a reviewer's crew drafts, and the reviewer posts on GitHub themselves.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { ownersOf, touches } from './basics.js';
import { checkWriter, looksSecret } from './facts.js';
import type { Evidence, Resource, TeamRecord } from './record.js';

export const REVIEWS_SCHEMA = 'fleetyard-reviews.v1';

export const PR_STATES = ['open', 'merged', 'closed'] as const;
export type PrState = (typeof PR_STATES)[number];
export const CHECK_STATES = ['passed', 'failed', 'pending'] as const;
export type CheckState = (typeof CHECK_STATES)[number];
/** How a reviewer takes a PR: their crew does a first pass and drafts, or they review it alone. */
export const REVIEW_MODES = ['crew', 'myself'] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];
/** Where a reviewer is: reviewing, their crew's first pass drafted, or done on GitHub either way. */
export const REVIEWER_STATES = ['reviewing', 'first_pass', 'approved', 'changes_requested'] as const;
export type ReviewerState = (typeof REVIEWER_STATES)[number];
const DONE: ReadonlySet<ReviewerState> = new Set(['approved', 'changes_requested']);

const isOneOf = <T extends string>(list: readonly T[]) => (v: unknown): v is T => typeof v === 'string' && (list as readonly string[]).includes(v);
export const isReviewMode = isOneOf(REVIEW_MODES);
export const isReviewerState = isOneOf(REVIEWER_STATES);

/** At most this many records a request says it touches, and checks it reports. */
const MAX_TOUCHES = 50;
const MAX_CHECKS = 50;
/** A team's own must-have steps, or a company's own, at most. */
export const MAX_STEPS = 20;
/** How long a merged or closed PR stays on the board's Done list. */
const DONE_FOR = 14 * 24 * 60 * 60 * 1000;

export interface Check {
	name: string;
	state: CheckState;
	url?: string;
	detail?: string;
}

/** A PR a ship asked its team to review. */
export interface ReviewRequest {
	id: string;
	team_id: string;
	author_id: string;
	device_id: string | null;
	/** The crew that asked, as it names itself (facts.ts, checkWriter). */
	writer: string;
	repo: string;
	number: number;
	url: string;
	title: string;
	summary: string;
	/** Dev portal record ids the change touches, as the crew read them from its diff. */
	touches: string[];
	checks: Check[];
	state: PrState;
	opened_at: number;
	updated_at: number;
	closed_at: number | null;
}

export interface Reviewer {
	review_id: string;
	user_id: string;
	mode: ReviewMode;
	state: ReviewerState;
	taken_at: number;
	updated_at: number;
}

export interface Suggestion {
	review_id: string;
	user_id: string;
	by_id: string;
	note: string;
	at: number;
}

/**
 * A step every PR must pass, shown and checked on its passage: the team's own addition (`team_id`),
 * or a company must-have every one of its teams gets and can't remove, reorder away or unblock
 * (`org_id`, the team's company fleet, `teams.org_id`) — never both.
 */
export interface PassageStep {
	id: string;
	team_id: string | null;
	org_id: string | null;
	position: number;
	label: string;
	/** The check (a GitHub check run or status name) whose result says whether the step passed. */
	check_name: string;
	/** What it checks, in words. */
	about: string;
	/**
	 * Whether the team holds merges on it: enforced by GitHub branch protection requiring `check_name`,
	 * never by Fleetyard. Fleetyard shows a PR as held while such a step hasn't passed.
	 */
	blocks_merge: boolean;
	created_by: string | null;
	created_at: number;
	updated_at: number;
}

export type PassageScope = 'company' | 'team';

/** Whether a step is a company must-have (every team gets it) or one team's own addition. */
export const stepScope = (s: Pick<PassageStep, 'org_id'>): PassageScope => (s.org_id ? 'company' : 'team');

// ---- what a ship sends ----

export interface PrIn {
	writer: string;
	repo: string;
	number: number;
	url: string;
	title: string;
	summary: string;
	touches: string[];
	checks: Check[];
	state: PrState;
}

export interface Problem {
	field: string;
	message: string;
}

const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9._-]{0,99})(?:\/[A-Za-z0-9._-]{1,100})?$/;
const RECORD_ID = /^[a-z][a-z_]{0,39}\.[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/;
const WEB_URL = /^https?:\/\/[^\s"'<>]{1,500}$/i;

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ').slice(0, max) : '');

/**
 * A review request as a ship sends it, checked whole: the PR (repository, number, address, title),
 * what it touches in the dev portal, its checks, and whether it is still open. Problems refuse it all.
 */
export function checkPr(v: unknown): { pr: PrIn } | { problems: Problem[] } {
	const problems: Problem[] = [];
	const bad = (field: string, message: string) => problems.push({ field, message });
	if (!v || typeof v !== 'object' || Array.isArray(v)) return { problems: [{ field: 'body', message: 'Expected a JSON object: { writer, pr, touches, checks }.' }] };
	const o = v as Record<string, unknown>;
	if (o.schema !== undefined && o.schema !== REVIEWS_SCHEMA) bad('schema', `This gateway takes ${REVIEWS_SCHEMA}.`);
	const writer = checkWriter(o.writer);
	if (!writer) bad('writer', 'Say which crew is asking: writer, such as "firstmate (claude-code)".');
	const pr = o.pr && typeof o.pr === 'object' && !Array.isArray(o.pr) ? (o.pr as Record<string, unknown>) : undefined;
	if (!pr) bad('pr', 'Expected pr: { repo, number, url, title }.');
	const repo = typeof pr?.repo === 'string' ? pr.repo.trim() : '';
	if (pr && !REPO.test(repo)) bad('pr.repo', 'The repository, as name or owner/name.');
	const number = pr?.number;
	if (pr && !(typeof number === 'number' && Number.isSafeInteger(number) && number > 0)) bad('pr.number', 'The pull request number.');
	const url = typeof pr?.url === 'string' ? pr.url.trim() : '';
	if (pr && !WEB_URL.test(url)) bad('pr.url', 'The pull request’s http(s) address.');
	const title = text(pr?.title, 200);
	if (pr && !title) bad('pr.title', 'The pull request’s title.');
	const summary = text(pr?.summary, 600);
	const state = pr?.state ?? 'open';
	if (!isOneOf(PR_STATES)(state)) bad('pr.state', `One of ${PR_STATES.join(', ')}.`);
	for (const [field, value] of [['pr.title', title], ['pr.summary', summary], ['pr.url', url]] as const) {
		if (value && looksSecret(value)) bad(field, 'This looks like a secret. Leave secrets out of a review request.');
	}
	const rawTouches = o.touches ?? [];
	const touched: string[] = [];
	if (!Array.isArray(rawTouches)) bad('touches', 'A list of dev portal record ids, such as "api.refunds-create".');
	else {
		if (rawTouches.length > MAX_TOUCHES) bad('touches', `At most ${MAX_TOUCHES} records.`);
		rawTouches.slice(0, MAX_TOUCHES).forEach((t, i) => {
			if (typeof t === 'string' && RECORD_ID.test(t)) {
				if (!touched.includes(t)) touched.push(t);
			} else bad(`touches[${i}]`, 'A dev portal record id: type.name, such as "service.payments-api".');
		});
	}
	const rawChecks = o.checks ?? [];
	const checks: Check[] = [];
	if (!Array.isArray(rawChecks)) bad('checks', 'A list of { name, state, url? }.');
	else {
		if (rawChecks.length > MAX_CHECKS) bad('checks', `At most ${MAX_CHECKS} checks.`);
		rawChecks.slice(0, MAX_CHECKS).forEach((c, i) => {
			const r = c && typeof c === 'object' ? (c as Record<string, unknown>) : {};
			const name = text(r.name, 100);
			const curl = typeof r.url === 'string' ? r.url.trim() : undefined;
			const detail = text(r.detail, 200);
			if (!name) bad(`checks[${i}].name`, 'The check’s name, as GitHub shows it.');
			if (!isOneOf(CHECK_STATES)(r.state)) bad(`checks[${i}].state`, `One of ${CHECK_STATES.join(', ')}.`);
			if (curl !== undefined && !WEB_URL.test(curl)) bad(`checks[${i}].url`, 'An http(s) address.');
			if (detail && looksSecret(detail)) bad(`checks[${i}].detail`, 'This looks like a secret.');
			if (name && isOneOf(CHECK_STATES)(r.state)) {
				const check: Check = { name, state: r.state };
				if (curl) check.url = curl;
				if (detail) check.detail = detail;
				const same = checks.findIndex((x) => x.name.toLowerCase() === name.toLowerCase());
				if (same >= 0) checks[same] = check;
				else checks.push(check);
			}
		});
	}
	if (problems.length) return { problems };
	return { pr: { writer: writer!, repo: repo.toLowerCase(), number: number as number, url, title, summary, touches: touched, checks, state: state as PrState } };
}

/** A must-have step as an owner or admin writes it, checked. */
export function checkStep(v: { label?: unknown; check?: unknown; about?: unknown }): { label: string; check: string; about: string } | { error: string } {
	const label = text(v.label, 60);
	const check = text(v.check, 100);
	const about = text(v.about, 300);
	if (!label) return { error: 'Name the step, such as “Security scan”.' };
	if (!check) return { error: 'Say which check proves it: the name GitHub shows for the check run or status.' };
	if ([label, check, about].some(looksSecret)) return { error: 'That looks like a secret. Leave secrets out of a step.' };
	return { label, check, about };
}

// ---- the must-have steps on one PR ----

export interface StepResult {
	id: string;
	scope: PassageScope;
	label: string;
	check: string;
	about: string;
	blocksMerge: boolean;
	/** `not_reported`: the PR's ship hasn't reported this check. */
	state: CheckState | 'not_reported';
	url?: string;
	detail?: string;
}

/** Each of the PR's must-have steps (the company's, then the team's own) against the checks its ship reported, by check name. */
export function mustHaves(steps: PassageStep[], checks: Check[]): StepResult[] {
	return steps.map((s) => {
		const c = checks.find((x) => x.name.toLowerCase() === s.check_name.toLowerCase());
		return {
			id: s.id,
			scope: stepScope(s),
			label: s.label,
			check: s.check_name,
			about: s.about,
			blocksMerge: s.blocks_merge,
			state: c?.state ?? 'not_reported',
			...(c?.url ? { url: c.url } : {}),
			...(c?.detail ? { detail: c.detail } : {})
		};
	});
}

/** The must-have steps holding a PR's merge: those that block merges and haven't passed. */
export const heldBy = (results: StepResult[]) => results.filter((r) => r.blocksMerge && r.state !== 'passed');

// ---- who a PR is for ----

export interface Why {
	/** `owner`: you own what it touches. `consumer`: something you own calls what it changes. */
	kind: 'owner' | 'consumer';
	/** What the change touches. */
	record: { id: string; title: string; type: string };
	/** Yours that it reaches: what you own (owner), or what of yours calls it (consumer). */
	yours: { id: string; title: string; type: string };
	/** The API of `record` yours calls, when it calls one rather than the record itself. */
	via?: string;
	evidence: Evidence[];
}

const brief = (r: Resource | undefined, id: string) => ({ id, title: r?.title ?? id, type: r?.type ?? id.split('.')[0]! });

/** The repository record a PR's repository is, by name: `repository.<name>`, or one whose title is the name. */
export function repositoryOf(record: TeamRecord, repo: string): Resource | undefined {
	const name = repo.split('/').at(-1)!.toLowerCase();
	return record.get(`repository.${name}`) ?? record.ofType('repository').find((r) => r.title.toLowerCase() === name);
}

/**
 * Why a PR is for this person, from the dev portal (the recommended answer: you own something the
 * change touches, or you are a listed owner of it). They own something it touches: a record it names,
 * its repository, or a service living in that repository. Or something they own calls (or depends
 * on) a record it names, or an API a named service exposes: the change reaches them as its consumer.
 * Only records the crew named count for consumers, so a change to one part of a repository doesn't
 * reach everyone who calls anything in it.
 */
export function whyFor(record: TeamRecord, pr: Pick<ReviewRequest, 'repo' | 'touches'>, person: Resource | undefined): Why[] {
	if (!person) return [];
	const out: Why[] = [];
	const seen = new Set<string>();
	const add = (w: Why) => {
		const k = `${w.kind}\u0000${w.record.id}\u0000${w.yours.id}\u0000${w.via ?? ''}`;
		if (!seen.has(k)) {
			seen.add(k);
			out.push(w);
		}
	};
	const owned = (r: Resource) => {
		for (const o of ownersOf(record, r)) if (o.id === person.id) add({ kind: 'owner', record: brief(r, r.id), yours: brief(r, r.id), evidence: o.link.evidence });
	};
	const named = pr.touches.map((id) => record.get(id)).filter((r): r is Resource => !!r);
	const repo = repositoryOf(record, pr.repo);
	for (const r of named) owned(r);
	if (repo) {
		owned(repo);
		for (const { from } of record.into(repo.id, 'lives_in')) if (from.type === 'service') owned(from);
	}
	for (const r of named) {
		for (const t of touches(record, r, person).yoursCallIt) add({ kind: 'consumer', record: brief(r, r.id), yours: { id: t.id, title: t.title, type: t.type }, ...(t.via ? { via: t.via } : {}), evidence: t.evidence });
	}
	return out;
}

// ---- the store ----

type Row = Omit<ReviewRequest, 'touches' | 'checks'> & { touches: string; checks: string };
const fromRow = (r: Row): ReviewRequest => ({ ...r, touches: JSON.parse(r.touches) as string[], checks: JSON.parse(r.checks) as Check[] });

export class ReviewStore {
	/**
	 * Told after a request's PR is written (asked, brought up to date, or merged or closed), so a fleet's
	 * review topic follows it (src/comms/comms.ts). What it throws never fails the write.
	 */
	onPr?: (review: ReviewRequest) => Promise<void> | void;

	constructor(
		private db: Db,
		readonly now: () => number = Date.now
	) {}

	private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
		return (await this.db.query<T>(sql, params))[0];
	}

	/**
	 * Opens a review request for a PR, or brings the ship's own request for it up to date (its title,
	 * what it touches, its checks, whether it merged). A PR is one request per team, kept by the
	 * person whose ship first asked: 'not_yours' when someone else's ship already has.
	 */
	async upsert(teamId: string, authorId: string, deviceId: string | null, pr: PrIn, at = this.now()): Promise<{ review: ReviewRequest; opened: boolean } | 'not_yours'> {
		const closedAt = pr.state === 'open' ? null : at;
		const made = await this.db.query<Row>(
			`insert into team_reviews (id, team_id, author_id, device_id, writer, repo, number, url, title, summary, touches, checks, state, opened_at, updated_at, closed_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$14,$15)
			 on conflict (team_id, repo, number) do update set device_id = excluded.device_id, writer = excluded.writer, url = excluded.url, title = excluded.title,
			   summary = excluded.summary, touches = excluded.touches, checks = excluded.checks, state = excluded.state, updated_at = excluded.updated_at,
			   closed_at = case when excluded.state = 'open' then null else coalesce(team_reviews.closed_at, excluded.closed_at) end
			 where team_reviews.author_id = excluded.author_id
			 returning *, (xmax = 0) as inserted`,
			[crypto.randomUUID(), teamId, authorId, deviceId, pr.writer, pr.repo, pr.number, pr.url, pr.title, pr.summary, JSON.stringify(pr.touches), JSON.stringify(pr.checks), pr.state, at, closedAt]
		);
		const row = made[0] as (Row & { inserted?: boolean }) | undefined;
		if (!row) return 'not_yours';
		const { inserted, ...rest } = row;
		const review = fromRow(rest);
		await this.told(review);
		return { review, opened: !!inserted };
	}

	/** Says a request's PR is open again, merged or closed; undefined when it isn't this team's. */
	async setPrState(teamId: string, id: string, state: PrState, at = this.now()): Promise<ReviewRequest | undefined> {
		const r = await this.one<Row>(
			`update team_reviews set state = $3, updated_at = $4, closed_at = case when $3 = 'open' then null else coalesce(closed_at, $4) end
			 where team_id = $1 and id = $2 returning *`,
			[teamId, id, state, at]
		);
		if (!r) return undefined;
		const review = fromRow(r);
		await this.told(review);
		return review;
	}

	private async told(review: ReviewRequest): Promise<void> {
		try {
			await this.onPr?.(review);
		} catch (err) {
			console.error('reviews: telling of a PR:', (err as Error).message);
		}
	}

	async byPr(teamId: string, repo: string, number: number): Promise<ReviewRequest | undefined> {
		const r = await this.one<Row>('select * from team_reviews where team_id = $1 and repo = $2 and number = $3', [teamId, repo, number]);
		return r && fromRow(r);
	}

	async get(teamId: string, id: string): Promise<ReviewRequest | undefined> {
		if (!/^[0-9a-f-]{36}$/.test(id)) return undefined;
		const r = await this.one<Row>('select * from team_reviews where team_id = $1 and id = $2', [teamId, id]);
		return r && fromRow(r);
	}

	/** Open requests, and those merged or closed lately, oldest first. */
	async live(teamId: string): Promise<ReviewRequest[]> {
		const rows = await this.db.query<Row>(
			`select * from team_reviews where team_id = $1 and (state = 'open' or closed_at > $2) order by opened_at, number limit 500`,
			[teamId, this.now() - DONE_FOR]
		);
		return rows.map(fromRow);
	}

	reviewers(reviewIds: string[]) {
		if (!reviewIds.length) return Promise.resolve([] as Reviewer[]);
		return this.db.query<Reviewer>('select * from team_reviewers where review_id = any($1::uuid[]) order by taken_at', [reviewIds]);
	}

	suggestions(reviewIds: string[]) {
		if (!reviewIds.length) return Promise.resolve([] as Suggestion[]);
		return this.db.query<Suggestion>('select * from team_review_suggestions where review_id = any($1::uuid[]) order by at', [reviewIds]);
	}

	/** Takes a review, or changes how: back to reviewing in the new mode. */
	async take(reviewId: string, userId: string, mode: ReviewMode): Promise<void> {
		const at = this.now();
		await this.db.query(
			`insert into team_reviewers (review_id, user_id, mode, state, taken_at, updated_at) values ($1,$2,$3,'reviewing',$4,$4)
			 on conflict (review_id, user_id) do update set mode = excluded.mode, state = 'reviewing', updated_at = excluded.updated_at`,
			[reviewId, userId, mode, at]
		);
		// Taking it answers any suggestion that they should.
		await this.db.query('delete from team_review_suggestions where review_id = $1 and user_id = $2', [reviewId, userId]);
	}

	/** Stops reviewing; false when they weren't. */
	async release(reviewId: string, userId: string): Promise<boolean> {
		return (await this.db.query('delete from team_reviewers where review_id = $1 and user_id = $2 returning user_id', [reviewId, userId])).length > 0;
	}

	/** Where a reviewer is; false when they aren't reviewing it. */
	async setState(reviewId: string, userId: string, state: ReviewerState): Promise<boolean> {
		return (await this.db.query('update team_reviewers set state = $3, updated_at = $4 where review_id = $1 and user_id = $2 returning user_id', [reviewId, userId, state, this.now()])).length > 0;
	}

	/** Suggests a teammate review it; a second suggestion for the same person replaces the first. */
	async suggest(reviewId: string, userId: string, byId: string, note: string): Promise<void> {
		await this.db.query(
			`insert into team_review_suggestions (review_id, user_id, by_id, note, at) values ($1,$2,$3,$4,$5)
			 on conflict (review_id, user_id) do update set by_id = excluded.by_id, note = excluded.note, at = excluded.at`,
			[reviewId, userId, byId, note, this.now()]
		);
	}

	// ---- must-have steps ----

	/** A team's own must-have steps, in order. */
	teamSteps(teamId: string) {
		return this.db.query<PassageStep>('select * from team_passage_steps where team_id = $1 order by position, created_at', [teamId]);
	}

	/** A company's must-have steps: every one of its teams gets them, and a team can't remove them. */
	companySteps(orgId: string) {
		return this.db.query<PassageStep>('select * from team_passage_steps where org_id = $1 order by position, created_at', [orgId]);
	}

	/** The steps shown and checked on this team's PRs: the company's must-haves first, then the team's own additions. */
	async steps(teamId: string, orgId: string): Promise<PassageStep[]> {
		const [company, team] = await Promise.all([this.companySteps(orgId), this.teamSteps(teamId)]);
		return [...company, ...team];
	}

	/** A new step at the end of the team's own must-haves; 'full' at MAX_STEPS, 'taken' when another of the team's own steps already reads that check. */
	async addStep(teamId: string, s: { label: string; check: string; about: string; blocksMerge: boolean }, by: string | null): Promise<PassageStep | 'full' | 'taken'> {
		const at = this.now();
		const made = await this.db.query<PassageStep>(
			`insert into team_passage_steps (id, team_id, org_id, position, label, check_name, about, blocks_merge, created_by, created_at, updated_at)
			 select $1, $2, null, coalesce(max(position), 0) + 1, $3, $4, $5, $6, $7, $8, $8 from team_passage_steps where team_id = $2
			 having count(*) < $9
			 on conflict (team_id, lower(check_name)) where team_id is not null do nothing returning *`,
			[crypto.randomUUID(), teamId, s.label, s.check, s.about, s.blocksMerge, by, at, MAX_STEPS]
		);
		if (made[0]) return made[0];
		return (await this.teamSteps(teamId)).length >= MAX_STEPS ? 'full' : 'taken';
	}

	/** A new step at the end of the company's own must-haves; 'full' at MAX_STEPS, 'taken' when another of them already reads that check. */
	async addCompanyStep(orgId: string, s: { label: string; check: string; about: string; blocksMerge: boolean }, by: string | null): Promise<PassageStep | 'full' | 'taken'> {
		const at = this.now();
		const made = await this.db.query<PassageStep>(
			`insert into team_passage_steps (id, team_id, org_id, position, label, check_name, about, blocks_merge, created_by, created_at, updated_at)
			 select $1, null, $2, coalesce(max(position), 0) + 1, $3, $4, $5, $6, $7, $8, $8 from team_passage_steps where org_id = $2
			 having count(*) < $9
			 on conflict (org_id, lower(check_name)) where org_id is not null do nothing returning *`,
			[crypto.randomUUID(), orgId, s.label, s.check, s.about, s.blocksMerge, by, at, MAX_STEPS]
		);
		if (made[0]) return made[0];
		return (await this.companySteps(orgId)).length >= MAX_STEPS ? 'full' : 'taken';
	}

	/** Switches merge blocking on or off for one of a team's own steps; false when it isn't that team's own (a company step included). */
	async setBlocks(teamId: string, id: string, blocks: boolean): Promise<boolean> {
		return (await this.db.query('update team_passage_steps set blocks_merge = $3, updated_at = $4 where team_id = $1 and id = $2 returning id', [teamId, id, blocks, this.now()])).length > 0;
	}

	/** Switches merge blocking on or off for one of the company's own steps; false when it isn't one of them. */
	setCompanyBlocks(orgId: string, id: string, blocks: boolean): Promise<boolean> {
		return this.db.query('update team_passage_steps set blocks_merge = $3, updated_at = $4 where org_id = $1 and id = $2 returning id', [orgId, id, blocks, this.now()]).then((r) => r.length > 0);
	}

	/** Removes one of a team's own steps; undefined when it isn't that team's own (a company step included). */
	async removeStep(teamId: string, id: string): Promise<PassageStep | undefined> {
		return (await this.db.query<PassageStep>('delete from team_passage_steps where team_id = $1 and id = $2 returning *', [teamId, id]))[0];
	}

	/** Removes one of the company's own steps; undefined when it isn't one of them. */
	async removeCompanyStep(orgId: string, id: string): Promise<PassageStep | undefined> {
		return (await this.db.query<PassageStep>('delete from team_passage_steps where org_id = $1 and id = $2 returning *', [orgId, id]))[0];
	}

	/** Moves one of a team's own steps one place up or down; false when it can't move that way. */
	async moveStep(teamId: string, id: string, dir: 'up' | 'down'): Promise<boolean> {
		const steps = await this.teamSteps(teamId);
		const i = steps.findIndex((s) => s.id === id);
		const j = dir === 'up' ? i - 1 : i + 1;
		if (i < 0 || j < 0 || j >= steps.length) return false;
		const order = steps.map((s) => s.id);
		[order[i], order[j]] = [order[j]!, order[i]!];
		await this.db.query(
			'update team_passage_steps s set position = o.n from unnest($2::uuid[]) with ordinality as o(id, n) where s.team_id = $1 and s.id = o.id',
			[teamId, order]
		);
		return true;
	}

	/** Moves one of the company's own steps one place up or down; false when it can't move that way. */
	async moveCompanyStep(orgId: string, id: string, dir: 'up' | 'down'): Promise<boolean> {
		const steps = await this.companySteps(orgId);
		const i = steps.findIndex((s) => s.id === id);
		const j = dir === 'up' ? i - 1 : i + 1;
		if (i < 0 || j < 0 || j >= steps.length) return false;
		const order = steps.map((s) => s.id);
		[order[i], order[j]] = [order[j]!, order[i]!];
		await this.db.query(
			'update team_passage_steps s set position = o.n from unnest($2::uuid[]) with ordinality as o(id, n) where s.org_id = $1 and s.id = o.id',
			[orgId, order]
		);
		return true;
	}
}

export const doneState = (s: ReviewerState) => DONE.has(s);
