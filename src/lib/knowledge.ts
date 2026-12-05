/**
 * Fleet → Knowledge, as the browser sees it: whether this ship may use its
 * teams' Docket (wheelhouse-cloud docs/protocol.md §6.13), which teams, what
 * its crews may do there, and the MCP server Firstmate and its crews reach
 * each through. Never a token: those stay in the connector's secret store.
 */

/**
 *   not-paired   this ship has not joined a fleet
 *   waiting      paired, but the connector has not heard from the gateway yet (remote access stopped, or still connecting)
 *   not-offered  the gateway gives ships no knowledge access (no Docket there, or an older gateway)
 *   connected    one team's Docket or more is registered for Firstmate and its crews
 *   not-in-team  the gateway gives knowledge access, but the captain is in no team that has it
 *   removed      access this ship had was taken away (the captain left the team, the team lost Knowledge, an owner took it back)
 */
export type KnowledgeState =
	'not-paired' | 'waiting' | 'not-offered' | 'connected' | 'not-in-team' | 'removed';

export type KnowledgeScope =
	'knowledge:read' | 'knowledge:write' | 'ontology:propose' | 'ontology:publish';

/** What each scope lets a crew do, in the order the page lists them (§6.13). */
export const KNOWLEDGE_SCOPES: readonly { scope: KnowledgeScope; label: string; tools: string }[] =
	[
		{
			scope: 'knowledge:read',
			label: 'Search and read the team’s knowledge',
			tools: 'docket_search, docket_get, docket_ontology'
		},
		{ scope: 'knowledge:write', label: 'File facts', tools: 'docket_remember' },
		{
			scope: 'ontology:propose',
			label: 'Propose ontology changes',
			tools: 'docket_propose_ontology_change, docket_ontology_proposals'
		},
		{
			scope: 'ontology:publish',
			label: 'Publish ontology changes',
			tools: 'docket_publish_ontology_change'
		}
	];

export interface KnowledgeTeamView {
	slug: string;
	name: string;
	/** The captain's role in the team: owner, admin or member. */
	role: string;
	scopes: string[];
	/** The MCP server name Firstmate and its crews see, such as `docket-payments`. */
	server: string;
	/** When the gateway replaces its token (ISO), and when that token stops working. */
	refreshAt: string;
	expiresAt: string;
	/** Its token has expired: the connector has not heard from the gateway since. */
	expired: boolean;
}

export interface KnowledgeView {
	state: KnowledgeState;
	gateway: string | null;
	/** The connector is online now. */
	online: boolean;
	teams: KnowledgeTeamView[];
	/** Teams whose access went, newest first. */
	withdrawn: { slug: string; name: string; at: string }[];
	/** When the gateway last said what this ship may use (ISO). */
	receivedAt: string | null;
	/** Registering the servers with Claude Code: which are registered, and any trouble. */
	registration: { at: string; servers: string[]; error: string | null } | null;
}

/** The MCP server name a team's Docket is registered under. */
export const knowledgeServer = (slug: string) => `docket-${slug}`;

/* ------------------------------------------------------------------------ */
/* Setting it up, and whether it is used                                    */
/* ------------------------------------------------------------------------ */

/** What Wheelhouse tells Firstmate and its crews to do with the team's knowledge. */
export interface KnowledgeHabits {
	/** Search it before work (Firstmate when it plans, crews before they read code). */
	search: boolean;
	/** File what they learned after work, when the team lets crews file. */
	file: boolean;
	/** Say in their reports which facts they used and filed. */
	report: boolean;
}

export const DEFAULT_HABITS: KnowledgeHabits = { search: true, file: true, report: true };

/**
 * The captain's choices for team knowledge on this ship, kept by Wheelhouse in its cloud
 * directory (`knowledge-prefs.json`). The gateway decides what crews may do; these only
 * decide which team this ship works for and what Wheelhouse tells its agents.
 */
export interface KnowledgePrefs {
	/** The team this ship works for: what crews learn is filed there. Null: not chosen yet. */
	worksFor: string | null;
	habits: KnowledgeHabits;
	/** When the captain last saved the habits (ISO); null until then. */
	habitsAt: string | null;
	/** The projects the team's knowledge learns from, by project id; null until chosen. */
	sources: string[] | null;
	/** When a first survey was asked of Firstmate (ISO); null until then. */
	surveyedAt: string | null;
}

export const emptyKnowledgePrefs = (): KnowledgePrefs => ({
	worksFor: null,
	habits: { ...DEFAULT_HABITS },
	habitsAt: null,
	sources: null,
	surveyedAt: null
});

/** The team this ship works for: the one chosen while it is still a team of this ship's, else the only or first one. */
export function worksForTeam(
	view: Pick<KnowledgeView, 'teams'>,
	prefs: Pick<KnowledgePrefs, 'worksFor'>
): KnowledgeTeamView | null {
	return view.teams.find((t) => t.slug === prefs.worksFor) ?? view.teams[0] ?? null;
}

/** A team lets this ship's crews file what they learn. */
export const mayFile = (team: Pick<KnowledgeTeamView, 'scopes'> | null) =>
	!!team?.scopes.includes('knowledge:write');

/**
 * One call a crew made to a team's knowledge, as the bridge counts it (knowledge-usage.ts).
 * Never what was asked or answered: only which tool, and whether it found or filed anything.
 *
 *   search  docket_search or docket_ask: `hit` when it found something, else `miss`
 *   read    docket_get or docket_ontology
 *   file    docket_remember and the other writes: `filed`
 *   any     `error` when the call failed
 */
export interface KnowledgeUsageEvent {
	at: string;
	team: string;
	kind: 'search' | 'read' | 'file';
	outcome: 'hit' | 'miss' | 'ok' | 'filed' | 'error';
}

/** The last week's calls, for Fleet → Knowledge. */
export interface KnowledgeUsage {
	/** The start of the window (ISO). */
	since: string;
	searches: number;
	/** Searches that found something. */
	answered: number;
	reads: number;
	filed: number;
	failed: number;
	/** The newest call (ISO), or null when none in the window. */
	lastAt: string | null;
	/** The same counts for each team, by slug. */
	teams: Record<string, { searches: number; answered: number; reads: number; filed: number }>;
}

export const USAGE_WINDOW_DAYS = 7;

/** Counts the calls at or after `since`. */
export function summariseUsage(events: KnowledgeUsageEvent[], since: Date): KnowledgeUsage {
	const u: KnowledgeUsage = {
		since: since.toISOString(),
		searches: 0,
		answered: 0,
		reads: 0,
		filed: 0,
		failed: 0,
		lastAt: null,
		teams: {}
	};
	const from = since.getTime();
	for (const e of events) {
		const at = Date.parse(e.at);
		if (!(at >= from)) continue;
		const t = (u.teams[e.team] ??= { searches: 0, answered: 0, reads: 0, filed: 0 });
		if (e.outcome === 'error') u.failed++;
		else if (e.kind === 'search') {
			u.searches++;
			t.searches++;
			if (e.outcome === 'hit') {
				u.answered++;
				t.answered++;
			}
		} else if (e.kind === 'read') {
			u.reads++;
			t.reads++;
		} else if (e.outcome === 'filed') {
			u.filed++;
			t.filed++;
		}
		if (!u.lastAt || e.at > u.lastAt) u.lastAt = e.at;
	}
	return u;
}

/** The guided setup's steps, in order (/fleet/knowledge/setup). */
export const SETUP_STEPS = ['team', 'access', 'sources', 'habits', 'survey'] as const;
export type KnowledgeSetupStep = (typeof SETUP_STEPS)[number];

export const SETUP_TITLES: Record<KnowledgeSetupStep, string> = {
	team: 'Your team',
	access: 'What crews may do',
	sources: 'What to learn from',
	habits: 'How crews use it',
	survey: 'First survey'
};

export const isSetupStep = (s: unknown): s is KnowledgeSetupStep =>
	typeof s === 'string' && (SETUP_STEPS as readonly string[]).includes(s);

/**
 *   done     nothing left to do here
 *   todo     the captain can do it now
 *   blocked  it waits on something outside Wheelhouse (the gateway, a team owner): `why` says what
 */
export interface SetupStepState {
	step: KnowledgeSetupStep;
	title: string;
	state: 'done' | 'todo' | 'blocked';
	/** One line on where it stands, in plain words. */
	detail: string;
}

/**
 * Where the guided setup stands for this ship: one entry a step. Pure, so the Knowledge
 * page, the setup page and the tests share it. `usage` counts a survey as done once a
 * crew has filed anything.
 */
export function setupSteps(
	view: KnowledgeView,
	prefs: KnowledgePrefs,
	usage: Pick<KnowledgeUsage, 'filed'> | null = null
): SetupStepState[] {
	const team = worksForTeam(view, prefs);
	const connected = view.state === 'connected' && !!team;
	const filing = mayFile(team);
	const s = (
		step: KnowledgeSetupStep,
		state: SetupStepState['state'],
		detail: string
	): SetupStepState => ({ step, title: SETUP_TITLES[step], state, detail });
	const chosen = !!team && (prefs.worksFor === team.slug || view.teams.length === 1);
	const sources = prefs.sources?.length ?? 0;
	return [
		!connected
			? s('team', 'blocked', NOT_CONNECTED[view.state])
			: chosen
				? s('team', 'done', `${team.name} · ${team.role}. This ship works for it.`)
				: s(
						'team',
						'todo',
						`You’re on ${view.teams.length} teams: choose the one this ship works for.`
					),
		!connected
			? s('access', 'blocked', 'Once this ship reaches a team, its crews’ access shows here.')
			: filing
				? s('access', 'done', 'Crews search, read and file what they learn.')
				: s(
						'access',
						'blocked',
						'Crews may search and read, but not file: the team decides that on its gateway.'
					),
		sources
			? s('sources', 'done', `${sources} project${sources === 1 ? '' : 's'} to learn from.`)
			: s('sources', 'todo', 'Pick the projects the team’s knowledge should learn from.'),
		prefs.habitsAt
			? s('habits', 'done', habitsLine(prefs.habits, filing))
			: s(
					'habits',
					'todo',
					'Tell Firstmate and its crews to search it before work and file after.'
				),
		(usage?.filed ?? 0) > 0
			? s('survey', 'done', 'Crews have filed what they found.')
			: prefs.surveyedAt
				? s('survey', 'todo', 'Asked of Firstmate: facts show here once crews file them.')
				: !filing
					? s('survey', 'blocked', 'A survey files facts, so it waits until crews may file.')
					: s('survey', 'todo', 'Send a crew to read each project and file what it finds.')
	];
}

const NOT_CONNECTED: Record<KnowledgeState, string> = {
	'not-paired': 'This ship has not joined a fleet yet.',
	waiting: 'Not heard from the gateway yet: team knowledge comes while remote access runs.',
	'not-offered': 'This gateway gives ships no team knowledge.',
	connected: 'Connected, but on no team yet.',
	'not-in-team': 'You’re on no team with knowledge yet: make or join one on your gateway.',
	removed: 'This ship’s access to its team’s knowledge was taken away.'
};

function habitsLine(h: KnowledgeHabits, filing: boolean): string {
	const on = [
		h.search && 'search before work',
		h.file && filing && 'file after',
		h.report && 'say what they used'
	].filter(Boolean);
	return on.length ? `Crews ${on.join(', ')}.` : 'Wheelhouse tells crews nothing about it.';
}

/**
 * What the material Wheelhouse installs tells agents about the team's knowledge
 * (material/bundle.ts): null when there is nothing to tell (no team reached, or every
 * habit off).
 */
export interface KnowledgeRule {
	/** The team this ship works for, and its MCP server. */
	team: string;
	server: string;
	/** The other teams' servers, which crews may also search. */
	others: string[];
	search: boolean;
	/** Crews file after work: the habit is on and the team lets them. */
	file: boolean;
	report: boolean;
}

export function knowledgeRule(view: KnowledgeView, prefs: KnowledgePrefs): KnowledgeRule | null {
	const team = view.state === 'connected' ? worksForTeam(view, prefs) : null;
	if (!team) return null;
	const h = prefs.habits;
	const rule: KnowledgeRule = {
		team: team.name,
		server: team.server,
		others: view.teams.filter((t) => t.slug !== team.slug).map((t) => t.server),
		search: h.search,
		file: h.file && mayFile(team),
		report: h.report
	};
	return rule.search || rule.file || rule.report ? rule : null;
}

/**
 * Everything Fleet → Knowledge and its guided setup show about this ship's team knowledge
 * (GET /api/fleet/knowledge): the connector's view (never a token), the captain's
 * choices, the last week's usage and where the setup stands.
 */
export interface KnowledgeSetupView {
	view: KnowledgeView;
	prefs: KnowledgePrefs;
	usage: KnowledgeUsage;
	steps: SetupStepState[];
	/** The team this ship works for, when it reaches one. */
	team: KnowledgeTeamView | null;
}

/**
 * The message the setup's first survey drafts in Firstmate's chat: one crew a project,
 * each reading it and filing what it finds into the team's knowledge with evidence. The
 * captain sends it; Wheelhouse dispatches nothing itself.
 */
export function surveyDraft(
	team: Pick<KnowledgeTeamView, 'name' | 'server'>,
	projects: { id: string; name: string }[]
): string {
	const list = projects.map((p) => (p.name && p.name !== p.id ? `${p.name} (${p.id})` : p.id));
	return [
		`Please survey ${list.length === 1 ? 'this project' : 'these projects'} for ${team.name}’s team knowledge: ${list.join(', ')}.`,
		`Send one crew to each. Each crew searches \`${team.server}\` first, then reads the repository and files what it finds with \`docket_remember\`: the services it runs, their APIs, its pipelines and environments, what it calls and depends on, and who owns it. One fact a call, each with its evidence (the repository and path). Names of secrets and variables only, never values.`,
		'Each crew reports what it filed and anything it could not tell.'
	].join('\n\n');
}
