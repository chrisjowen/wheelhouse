// A fleet's notification rules (docs/notifications.md, "Rules" and "External sources"): "when this kind
// of event happens, where these fields match, send this kind of notification to these people". The
// fleet's owners and admins keep them on Fleetyard, one set for each of its event sources and one for its
// members' ships. Planning an event against them is one pure step, used alike by a real delivery, by
// Send a sample event, and by the Routing preview, so what the preview shows is what happens.
import type { Db } from '../db.js';
import { randomId } from '../events/sources.js';
import type { OrgRole } from '../store.js';
import { defaultActions, fill, isNotifyKind, KINDS, line, MAX_BODY, MAX_TITLE, type About, type Action, type NormalEvent, type NotifyKind } from './model.js';

/** The fields a rule may filter on. Nothing else is, so a rule never reads a field Fleetyard doesn't keep. */
export const FILTER_KEYS = ['repo', 'base', 'branch', 'draft', 'conclusion', 'workflow', 'project', 'step'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filter = Partial<Record<FilterKey, string[] | boolean>>;

/** Who a rule reaches. */
export type Route =
	| { fleet: true }
	| { role: 'owner' | 'admin' | 'member' }
	| { team: string }
	| { people: string[] }
	| { requested_reviewers: true }
	| { pr_author: true }
	| { actor: true };
export const ROUTE_KINDS = ['requested_reviewers', 'pr_author', 'actor', 'fleet', 'role', 'team', 'people'] as const;
export type RouteKind = (typeof ROUTE_KINDS)[number];

export interface Rule {
	id: string;
	org_id: string;
	/** The source whose events it reads; null for the fleet's members' ships. */
	source_id: string | null;
	name: string;
	on: string;
	filter: Filter;
	as: NotifyKind;
	title: string | null;
	body: string | null;
	to: Route;
	else: Route | null;
	send: 'auto' | 'off';
	enabled: boolean;
	made_by: string | null;
	made_at: number;
	fired: number;
	last_fired_at: number | null;
}

/** The ship kinds a fleet rule may read, with what each is in words. */
export const SHIP_RULE_KINDS = [
	{ kind: 'ship.pr.raised', label: 'PR raised' },
	{ kind: 'ship.pr.merged', label: 'PR merged' },
	{ kind: 'ship.pr.closed', label: 'PR closed' },
	{ kind: 'ship.task.waiting', label: 'Task blocked' },
	{ kind: 'ship.task.step', label: 'Passage step' },
	{ kind: 'ship.preview.ready', label: 'Preview ready' },
	{ kind: 'ship.document.added', label: 'Document added' },
	{ kind: 'ship.task.dispatched', label: 'Task dispatched' }
] as const;

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
const ROLES = ['owner', 'admin', 'member'] as const;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const LOGIN = /^[A-Za-z0-9-]{1,39}$/;

/** A route as stored or sent, checked; undefined when it isn't one. */
export function checkRoute(v: unknown): Route | undefined {
	const o = obj(v);
	if (o.fleet === true) return { fleet: true };
	if (o.requested_reviewers === true) return { requested_reviewers: true };
	if (o.pr_author === true) return { pr_author: true };
	if (o.actor === true) return { actor: true };
	if ((ROLES as readonly unknown[]).includes(o.role)) return { role: o.role as 'owner' | 'admin' | 'member' };
	if (typeof o.team === 'string' && SLUG.test(o.team)) return { team: o.team };
	if (Array.isArray(o.people) && o.people.length >= 1 && o.people.length <= 20 && o.people.every((p) => typeof p === 'string' && (LOGIN.test(p) || /^[0-9a-f-]{36}$/.test(p)))) {
		return { people: [...new Set(o.people as string[])] };
	}
	return undefined;
}

export const routeKind = (r: Route): RouteKind => Object.keys(r)[0] as RouteKind;

/** A route in words, as a rule's sentence says it. */
export function routeWords(r: Route | null, names: (login: string) => string = (l) => `@${l}`): string {
	if (!r) return 'nobody';
	if ('fleet' in r) return 'everyone in the fleet';
	if ('role' in r) return r.role === 'owner' ? 'the fleet’s owners' : r.role === 'admin' ? 'the fleet’s managers' : 'every member';
	if ('team' in r) return `team ${r.team}`;
	if ('people' in r) return r.people.map(names).join(', ');
	if ('requested_reviewers' in r) return 'the requested reviewers';
	if ('pr_author' in r) return 'the PR’s author';
	return 'whoever did it';
}

/** A rule's filter as stored or sent: each key one of FILTER_KEYS, `draft` true or false, the rest lists of at most 10 words. */
export function checkFilter(v: unknown): Filter {
	const out: Filter = {};
	for (const [k, raw] of Object.entries(obj(v))) {
		if (!(FILTER_KEYS as readonly string[]).includes(k)) continue;
		if (k === 'draft') {
			if (typeof raw === 'boolean') out.draft = raw;
			continue;
		}
		const list = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(',') : [])
			.map((x) => (typeof x === 'string' ? x.trim() : ''))
			.filter((x) => x && x.length <= 140)
			.slice(0, 10);
		if (list.length) out[k as Exclude<FilterKey, 'draft'>] = [...new Set(k === 'repo' ? list.map((x) => x.toLowerCase()) : list)];
	}
	return out;
}

/** What an event says for one filter key; undefined when it doesn't say. */
export function filterValue(e: NormalEvent, key: FilterKey): string | boolean | undefined {
	const b = e.body;
	const pr = obj(b.pr);
	const run = obj(b.run);
	switch (key) {
		case 'repo':
			return str(b.repo) ?? str(pr.repo);
		case 'base':
			return str(pr.base);
		case 'branch':
			return str(pr.branch) ?? str(run.branch);
		case 'draft':
			return typeof pr.draft === 'boolean' ? pr.draft : undefined;
		case 'conclusion':
			return str(run.conclusion);
		case 'workflow':
			return str(run.name);
		case 'project':
			return str(obj(b.task).project);
		case 'step':
			return str(b.step);
	}
}

const FILTER_WORDS: Record<FilterKey, string> = { repo: 'repo', base: 'base branch', branch: 'branch', draft: 'draft', conclusion: 'conclusion', workflow: 'workflow', project: 'project', step: 'step' };

/** Whether an event is one a rule reads, and if not, why, in words (a near miss for the preview). */
export function matches(rule: Pick<Rule, 'on' | 'filter'>, e: NormalEvent): { ok: true } | { ok: false; why: string } {
	if (rule.on !== e.kind) return { ok: false, why: `It is for ${rule.on}.` };
	for (const key of FILTER_KEYS) {
		const want = rule.filter[key];
		if (want === undefined) continue;
		const got = filterValue(e, key);
		const ok = typeof want === 'boolean' ? got === want : typeof got === 'string' && want.some((w) => w.toLowerCase() === got.toLowerCase());
		if (!ok) return { ok: false, why: `Filter: ${FILTER_WORDS[key]} is ${typeof want === 'boolean' ? String(want) : want.join(' or ')}, but it is ${got === undefined ? 'not given' : String(got)}.` };
	}
	return { ok: true };
}

/** A rule's filter in words. */
export function filterWords(f: Filter): string {
	return Object.entries(f)
		.map(([k, v]) => `${FILTER_WORDS[k as FilterKey]} is ${typeof v === 'boolean' ? String(v) : (v as string[]).join(' or ')}`)
		.join(', ');
}

/** What a template may name: who did it, the repo, the PR, the run, the release, the task and its step. */
export function templateVars(e: NormalEvent): Record<string, unknown> {
	const b = e.body;
	return {
		actor: e.actor.name ?? e.actor.login ?? 'Someone',
		member: e.actor.name ?? e.actor.login ?? 'Someone',
		repo: str(b.repo) ?? str(obj(b.pr).repo) ?? '',
		pr: b.pr,
		run: b.run,
		release: b.release,
		task: b.task,
		step: b.step,
		waiting: b.waiting,
		ship: e.ship
	};
}

/** The title and body a kind of event gets when its rule names none. */
function defaults(e: NormalEvent, as: NotifyKind): { title: string; body: string } {
	const k = e.kind;
	if (k === 'github.pull_request.review_requested') return { title: '{actor} asks you to review {repo}#{pr.number}', body: '{pr.title}' };
	if (k === 'github.pull_request.opened') return { title: '{actor} opened {repo}#{pr.number}', body: '{pr.title}' };
	if (k === 'github.pull_request.closed') return { title: '{repo}#{pr.number} closed', body: '{pr.title}' };
	if (k === 'github.workflow_run.completed') return { title: '{run.name} {run.conclusion} on {run.branch}', body: '{repo}' };
	if (k === 'github.release.published') return { title: '{release.name} ({release.tag}) released by {actor}', body: '{repo}' };
	if (k === 'ship.pr.raised') return { title: as === 'review' ? '{member} asks for your review' : '{member} raised {pr.repo}#{pr.number}', body: '{task.title}: {pr.title}' };
	if (k === 'ship.pr.merged') return { title: '{member} merged {pr.repo}#{pr.number}', body: '{task.title}' };
	if (k === 'ship.pr.closed') return { title: '{member} closed {pr.repo}#{pr.number}', body: '{task.title}' };
	if (k === 'ship.task.waiting') return { title: '{member} is blocked on {task.title}', body: '{waiting.why}' };
	if (k === 'ship.task.step') return { title: '{task.title} reached {step}', body: '{member}' };
	if (k === 'ship.preview.ready') return { title: '{member} has a preview ready', body: '{task.title}' };
	if (k === 'ship.document.added') return { title: '{member} added a document', body: '{task.title}' };
	if (k === 'ship.task.dispatched') return { title: '{member} dispatched {task.title}', body: '' };
	return { title: `${KINDS[as].label}: {actor}`, body: e.kind };
}

/** What an event is about, for its notifications: its task, its PR, its run or release. */
export function aboutOf(e: NormalEvent): About {
	const b = e.body;
	const out: About = {};
	const task = obj(b.task);
	if (str(task.id) && str(task.title)) out.task = { id: task.id as string, title: task.title as string, ...(str(task.project) ? { project: task.project as string } : {}) };
	const pr = obj(b.pr);
	const repo = str(b.repo) ?? str(pr.repo);
	const prs = Array.isArray(b.prs) ? (b.prs as number[]) : [];
	const number = typeof pr.number === 'number' ? pr.number : prs[0];
	if (repo && typeof number === 'number') {
		out.pr = { url: str(pr.url) ?? `https://github.com/${repo}/pull/${number}`, repo, number, ...(str(pr.title) ? { title: pr.title as string } : {}) };
	}
	const run = obj(b.run);
	if (str(run.url)) out.run = { url: run.url as string, ...(str(run.name) ? { name: run.name as string } : {}) };
	const release = obj(b.release);
	if (str(release.url)) out.release = { url: release.url as string, ...(str(release.tag) ? { tag: release.tag as string } : {}) };
	return out;
}

/** Someone in the fleet, as routing reads them. */
export interface RoutePerson {
	user_id: string;
	name: string;
	github_login: string | null;
	role: OrgRole;
	/** Whether they have fleet chat: only they get notifications. */
	reachable: boolean;
}

/** One person a send reaches, and how they were found. */
export interface Reached {
	id: string;
	name: string;
	login: string | null;
	via: string;
}

/** One rule's send for an event: the card, and who it reaches. */
export interface PlannedSend {
	rule: Pick<Rule, 'id' | 'name' | 'as' | 'to' | 'else'>;
	kind: NotifyKind;
	title: string;
	body: string;
	about: About;
	actions: Action[];
	/** The route it went by: the rule's `to`, or its `else` when `to` found nobody. */
	to: Route;
	usedElse: boolean;
	recipients: Reached[];
	/** GitHub logins it named that are no fleet member's. */
	unmatched: string[];
	/** People it would have reached, and why it didn't. */
	skipped: { name: string; why: string }[];
}

export interface Plan {
	event: NormalEvent;
	/** Each rule of the event's source and kind, whether it matched, and why not. */
	rules: { rule: Rule; matched: boolean; why?: string }[];
	/** How many of the source's rules are for other kinds. */
	otherKinds: number;
	sends: PlannedSend[];
}

const RANK: Record<OrgRole, number> = { owner: 3, admin: 2, billing: 1, member: 1 };

/** What routing knows of the fleet besides its people: its teams' people, and the PR's author when the event doesn't say. */
export interface RouteContext {
	people: RoutePerson[];
	teams: Map<string, Set<string>>;
	/** The GitHub login, or the member's user id, of whoever opened the event's PR, found in what the fleet heard before. */
	prAuthor?: { login?: string; member?: string };
}

/**
 * Plans an event against a fleet's rules: each rule of its source that reads its kind, in order, and for
 * each that matches, the card and who it reaches. Each person gets at most one notification for one
 * event, from the first rule that reaches them. The event's actor is never reached by the fleet, a role
 * or a team, only when a rule names them.
 */
export function plan(e: NormalEvent, rules: Rule[], ctx: RouteContext): Plan {
	const byLogin = new Map(ctx.people.filter((p) => p.github_login).map((p) => [p.github_login!.toLowerCase(), p]));
	const byId = new Map(ctx.people.map((p) => [p.user_id, p]));
	const actorId = e.actor.member ?? (e.actor.login ? byLogin.get(e.actor.login.toLowerCase())?.user_id : undefined);
	const reached = new Map<string, string>();
	const out: Plan = { event: e, rules: [], otherKinds: 0, sends: [] };
	for (const rule of rules) {
		if (rule.on !== e.kind) {
			out.otherKinds++;
			continue;
		}
		const m = matches(rule, e);
		if (!m.ok) {
			out.rules.push({ rule, matched: false, why: m.why });
			continue;
		}
		if (!rule.enabled || rule.send === 'off') {
			out.rules.push({ rule, matched: false, why: 'It is switched off.' });
			continue;
		}
		out.rules.push({ rule, matched: true });
		const resolve = (route: Route) => {
			const found: { person?: RoutePerson; login?: string; via: string; self?: boolean }[] = [];
			const everyone = (via: string, keep: (p: RoutePerson) => boolean) => ctx.people.filter(keep).forEach((p) => found.push({ person: p, via, self: p.user_id === actorId }));
			const login = (l: string | undefined, via: string) => {
				if (!l) return;
				const p = byLogin.get(l.toLowerCase());
				found.push(p ? { person: p, via: `${via} @${l}` } : { login: l, via });
			};
			if ('fleet' in route) everyone('everyone in the fleet', () => true);
			else if ('role' in route) everyone(routeWords(route), (p) => RANK[p.role] >= RANK[route.role]);
			else if ('team' in route) everyone(`team ${route.team}`, (p) => !!ctx.teams.get(route.team)?.has(p.user_id));
			else if ('people' in route) {
				for (const who of route.people) {
					const p = byId.get(who) ?? byLogin.get(who.toLowerCase());
					found.push(p ? { person: p, via: 'named in the rule' } : { login: who, via: 'named in the rule' });
				}
			} else if ('requested_reviewers' in route) {
				for (const l of (Array.isArray(e.body.requested) ? e.body.requested : []) as string[]) login(l, 'requested reviewer');
				const team = str(e.body.requestedTeam);
				if (team) ctx.teams.get(team)?.forEach((id) => byId.get(id) && id !== actorId && found.push({ person: byId.get(id)!, via: `requested team ${team}` }));
			} else if ('pr_author' in route) {
				const author = str(obj(e.body.pr).author) ?? ctx.prAuthor?.login;
				const member = e.source === null ? actorId : ctx.prAuthor?.member;
				if (author) login(author, 'PR author');
				else if (member && byId.get(member)) found.push({ person: byId.get(member)!, via: 'PR author' });
			} else {
				const who = str(obj(e.body.run).actor) ?? e.actor.login;
				if (e.source === null && actorId && byId.get(actorId)) found.push({ person: byId.get(actorId)!, via: 'whose ship it was' });
				else login(who, 'did it on GitHub');
			}
			return found;
		};
		let route = rule.to;
		let found = resolve(route);
		let usedElse = false;
		if (!found.some((f) => f.person && !f.self) && rule.else) {
			const unmatchedFirst = found;
			route = rule.else;
			found = [...unmatchedFirst.filter((f) => !f.person), ...resolve(route)];
			usedElse = true;
		}
		const vars = templateVars(e);
		const d = defaults(e, rule.as);
		const title = line(fill(rule.title ?? d.title, vars), MAX_TITLE) || line(fill(d.title, vars), MAX_TITLE) || KINDS[rule.as].label;
		const body = fill(rule.body ?? d.body, vars).trim().slice(0, MAX_BODY);
		const about = aboutOf(e);
		const send: PlannedSend = {
			rule: { id: rule.id, name: rule.name, as: rule.as, to: rule.to, else: rule.else },
			kind: rule.as,
			title,
			body,
			about,
			// A fleet source has no member's ship to reply to.
			actions: defaultActions(rule.as, about, { reply: e.source === null, replyTo: e.source === null ? (e.actor.name ?? '').split(/\s+/)[0] || undefined : undefined }),
			to: route,
			usedElse,
			recipients: [],
			unmatched: [],
			skipped: []
		};
		for (const f of found) {
			if (!f.person) {
				if (f.login && !send.unmatched.includes(f.login)) send.unmatched.push(f.login);
				continue;
			}
			const p = f.person;
			if (f.self) send.skipped.push({ name: p.name, why: 'They did it: everyone, a role or a team never reaches whoever did it.' });
			else if (!p.reachable) send.skipped.push({ name: p.name, why: 'Fleet chat is off for them.' });
			else if (reached.has(p.user_id)) {
				if (reached.get(p.user_id) !== rule.id) send.skipped.push({ name: p.name, why: 'Already reached by an earlier rule.' });
			} else {
				reached.set(p.user_id, rule.id);
				send.recipients.push({ id: p.user_id, name: p.name, login: p.github_login, via: f.via });
			}
		}
		for (const l of send.unmatched) send.skipped.push({ name: `@${l}`, why: 'No one in this fleet has that GitHub login.' });
		out.sends.push(send);
	}
	return out;
}

export const newRuleId = () => `sr_${randomId(8)}`;

interface RuleRow extends Omit<Rule, 'on' | 'as' | 'to' | 'else'> {
	on_kind: string;
	as_kind: NotifyKind;
	to_route: Route;
	else_route: Route | null;
}

const rule = (r: RuleRow): Rule => {
	const { on_kind, as_kind, to_route, else_route, ...rest } = r;
	return { ...rest, on: on_kind, as: isNotifyKind(as_kind) ? as_kind : 'fyi', to: checkRoute(to_route) ?? { fleet: true }, else: else_route ? (checkRoute(else_route) ?? null) : null, filter: checkFilter(r.filter) };
};

/** What a rule is made of, as its form or a starter gives it. */
export type RuleInput = Pick<Rule, 'name' | 'on' | 'filter' | 'as' | 'title' | 'body' | 'to' | 'else' | 'enabled'> & { source_id: string | null };

export class RuleStore {
	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	/** A fleet's rules: its members' ships' first, then each source's, each set most specific then newest first. */
	async list(orgId: string): Promise<Rule[]> {
		const rows = await this.db.query<RuleRow>('select * from fleet_notify_rules where org_id = $1 order by source_id nulls first, made_at desc, id', [orgId]);
		return order(rows.map(rule));
	}

	/** The rules that read one source's events (null: the members' ships), in the order they are tried. */
	async of(orgId: string, sourceId: string | null): Promise<Rule[]> {
		const rows = await this.db.query<RuleRow>('select * from fleet_notify_rules where org_id = $1 and source_id is not distinct from $2::uuid order by made_at desc, id', [orgId, sourceId]);
		return order(rows.map(rule));
	}

	async get(orgId: string, id: string): Promise<Rule | undefined> {
		const row = (await this.db.query<RuleRow>('select * from fleet_notify_rules where org_id = $1 and id = $2', [orgId, id]))[0];
		return row && rule(row);
	}

	async create(orgId: string, r: RuleInput, by: string): Promise<Rule> {
		const rows = await this.db.query<RuleRow>(
			`insert into fleet_notify_rules (id, org_id, source_id, name, on_kind, filter, as_kind, title, body, to_route, else_route, send, enabled, made_by, made_at)
			 values ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10::jsonb,$11::jsonb,'auto',$12,$13,$14) returning *`,
			[newRuleId(), orgId, r.source_id, r.name, r.on, JSON.stringify(r.filter), r.as, r.title, r.body, JSON.stringify(r.to), r.else ? JSON.stringify(r.else) : null, r.enabled, by, this.now()]
		);
		return rule(rows[0]!);
	}

	async update(orgId: string, id: string, r: RuleInput): Promise<boolean> {
		const rows = await this.db.query(
			`update fleet_notify_rules set source_id = $3, name = $4, on_kind = $5, filter = $6::jsonb, as_kind = $7, title = $8, body = $9, to_route = $10::jsonb, else_route = $11::jsonb, enabled = $12
			 where org_id = $1 and id = $2 returning id`,
			[orgId, id, r.source_id, r.name, r.on, JSON.stringify(r.filter), r.as, r.title, r.body, JSON.stringify(r.to), r.else ? JSON.stringify(r.else) : null, r.enabled]
		);
		return rows.length > 0;
	}

	async setEnabled(orgId: string, id: string, enabled: boolean): Promise<boolean> {
		return (await this.db.query('update fleet_notify_rules set enabled = $3 where org_id = $1 and id = $2 returning id', [orgId, id, enabled])).length > 0;
	}

	async remove(orgId: string, id: string): Promise<boolean> {
		return (await this.db.query('delete from fleet_notify_rules where org_id = $1 and id = $2 returning id', [orgId, id])).length > 0;
	}

	/** Counts a firing of each of these rules. */
	async fired(ids: string[]): Promise<void> {
		if (ids.length) await this.db.query('update fleet_notify_rules set fired = fired + 1, last_fired_at = $2 where id = any($1::text[])', [ids, this.now()]);
	}
}

/** Rules in the order they are tried: those with more filters first, then the newest. */
const order = (rules: Rule[]) => rules.map((r, i) => ({ r, i, n: Object.keys(r.filter).length })).sort((a, b) => b.n - a.n || a.i - b.i).map((x) => x.r);

/** The rules Add a source offers a GitHub source, one per kind it accepts (docs/notifications.md, "Defaults"). */
export function githubStarters(teamSlug: string | null): (Omit<RuleInput, 'source_id' | 'enabled'> & { ticked: boolean })[] {
	const team: Route = teamSlug ? { team: teamSlug } : { fleet: true };
	return [
		{ ticked: true, name: 'Review requested → requested reviewers', on: 'github.pull_request.review_requested', filter: {}, as: 'review', title: null, body: null, to: { requested_reviewers: true }, else: teamSlug ? { team: teamSlug } : null },
		{ ticked: true, name: 'Workflow failed → whoever pushed', on: 'github.workflow_run.completed', filter: { conclusion: ['failure'] }, as: 'alert', title: '{run.name} failed on {run.branch}', body: null, to: { actor: true }, else: { role: 'admin' } },
		{ ticked: true, name: 'Release published → everyone', on: 'github.release.published', filter: {}, as: 'fyi', title: null, body: null, to: { fleet: true }, else: null },
		{ ticked: false, name: 'PR opened → the fleet reviews', on: 'github.pull_request.opened', filter: {}, as: 'review', title: null, body: null, to: team, else: null }
	];
}
