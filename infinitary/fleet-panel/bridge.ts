import type { PanelIntegrations } from '@infinitary/contracts';

/**
 * The panel's only ways out of its frame: the "Fleet bridge" connection (the Wheelhouse Fleet
 * bridge's MCP face) and the person's own GitHub connection. Each call goes through
 * `integrations.call`, under that action's rule in Infinitary's Settings, so a first call may
 * wait on the person's approval card; that is an answer here, never an error.
 */

export const BRIDGE = 'Fleet bridge';
export const GITHUB = 'github';

export type Answer<T> =
	{ ok: true; value: T } | { ok: false; waiting: boolean; missing: boolean; message: string };

/** A refusal that only waits on the person's card in Infinitary. */
const WAITING = /approv|waits? on|asks? you|card/i;
/** The connection is not there: no "Fleet bridge" in Settings yet. */
const MISSING =
	/no (integration|connection)|not (one of|named|connected)|unknown (integration|connection)|isn't connected|not found/i;

export async function call<T>(
	integrations: PanelIntegrations,
	connection: string,
	action: string,
	input?: unknown
): Promise<Answer<T>> {
	let answer: { text: string; refused?: 'refused' | 'invalid' };
	try {
		answer = await integrations.call(connection, action, input ?? {});
	} catch (e) {
		const message = e instanceof Error ? e.message : String(e);
		return { ok: false, waiting: false, missing: MISSING.test(message), message };
	}
	if (answer.refused)
		return {
			ok: false,
			waiting: WAITING.test(answer.text),
			missing: MISSING.test(answer.text),
			message: answer.text
		};
	try {
		return { ok: true, value: JSON.parse(answer.text) as T };
	} catch {
		return { ok: false, waiting: false, missing: false, message: answer.text };
	}
}

// --- what the bridge answers (cli/fleet-bridge in Wheelhouse) ---------------------------------

export type Tone = '' | 'ok' | 'warn' | 'danger' | 'captain';

export type Who = { id: string; name: string; login: string | null; mate: boolean };
export type Pr = { url: string; repo: string; number: number; title: string | null };

export type FeedItem = {
	cursor: number;
	at: number;
	kind: string;
	type: 'task' | 'pr' | 'post' | 'review' | 'question' | 'other';
	tone: Tone;
	who: Who | null;
	mine: boolean;
	forYou: boolean;
	text: string;
	quote: string | null;
	task: { id: string; title: string; project: string | null } | null;
	pr: Pr | null;
	ship: string | null;
	sent?: boolean;
};

export type MemberTask = {
	task: { id: string; title: string; project: string | null };
	ship: { id: string; name: string } | null;
	step: string | null;
	pr: { url: string; repo: string; number: number; state: string } | null;
	at: string | null;
	infinitary: boolean;
};

export type Person = {
	id: string;
	name: string;
	login: string | null;
	role: string;
	online: boolean;
	machines: number;
	you: boolean;
	current: MemberTask[];
};

export type Note = {
	id: string;
	kind: string;
	title: string;
	body: string | null;
	from: string | null;
	via: string | null;
	rule: string | null;
	source: string | null;
	pr: Pr | null;
	topic: string | null;
	actions: { kind: string; label: string; href: string | null }[];
	at: number;
	state: string;
	handing?: boolean;
};

export type Review = {
	topic: string | null;
	notification: string | null;
	pr: Pr;
	by: string | null;
	via: string;
	add: number | null;
	del: number | null;
	files: number | null;
	at: number;
	handed?: boolean;
	sent: boolean;
};

export type Status = {
	running: boolean;
	message?: string;
	version?: string;
	paired: { gateway: string; ship: string; user: string | null } | null;
	pairing: {
		gateway: string;
		code: string;
		fingerprint: string;
		verificationUri: string;
		expiresAt: number;
	} | null;
	pairingError: string | null;
	fleet: { slug: string; name: string } | null;
	settings: { share: boolean; inbound: boolean; autoHand: boolean };
	infinitary: { ok: boolean; trouble: string | null; message: string | null; views: string | null };
	lastSync: number | null;
	problems: string[];
	feed?: { fleet: string | null; items: FeedItem[] };
	people?: { me: string | null; people: Person[] };
	notifications?: { open: Note[]; done: Note[] };
	reviews?: Review[];
};

export type Fleets = {
	fleets: {
		slug: string;
		name: string;
		kind: 'company' | 'personal';
		role: string;
		thisShip: boolean;
	}[];
	waiting: { id: string; fleet: { slug: string; name: string } }[];
};

export const readAll = (integrations: PanelIntegrations) =>
	call<Status>(integrations, BRIDGE, 'bridge_status', {
		include: ['feed', 'people', 'notifications', 'reviews']
	});

// --- GitHub, through the person's own connection -----------------------------------------------

type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** A GitHub REST answer's body, however the connection wraps it. */
function bodyOf(v: unknown): unknown {
	if (isJson(v) && 'body' in v && (isJson(v.body) || Array.isArray(v.body))) return v.body;
	return v;
}

export type PrFacts = {
	add: number;
	del: number;
	files: number;
	checks: { tone: 'ok' | 'warn' | 'danger' | 'idle'; words: string };
};

/** A pull request's size and its checks, read as the person. */
export async function prFacts(integrations: PanelIntegrations, pr: Pr): Promise<Answer<PrFacts>> {
	const got = await call<unknown>(integrations, GITHUB, 'read', {
		path: `/repos/${pr.repo}/pulls/${pr.number}`
	});
	if (!got.ok) return got;
	const p = bodyOf(got.value);
	if (!isJson(p))
		return {
			ok: false,
			waiting: false,
			missing: false,
			message: "GitHub's answer could not be read."
		};
	const facts: PrFacts = {
		add: Number(p.additions) || 0,
		del: Number(p.deletions) || 0,
		files: Number(p.changed_files) || 0,
		checks: { tone: 'idle', words: 'Checks not read' }
	};
	const sha = isJson(p.head) && typeof p.head.sha === 'string' ? p.head.sha : null;
	if (!sha) return { ok: true, value: facts };
	const runs = await call<unknown>(integrations, GITHUB, 'read', {
		path: `/repos/${pr.repo}/commits/${sha}/check-runs?per_page=100`
	});
	if (runs.ok) {
		const b = bodyOf(runs.value);
		const list = isJson(b) && Array.isArray(b.check_runs) ? b.check_runs.filter(isJson) : [];
		const failed = list.filter((r) =>
			['failure', 'timed_out', 'cancelled', 'action_required'].includes(String(r.conclusion))
		);
		const running = list.filter((r) => r.status !== 'completed');
		facts.checks =
			list.length === 0
				? { tone: 'idle', words: 'No checks' }
				: failed.length
					? {
							tone: 'danger',
							words: `Checks failed: ${failed
								.map((r) => String(r.name))
								.slice(0, 2)
								.join(', ')}`
						}
					: running.length
						? { tone: 'warn', words: 'Checks running' }
						: { tone: 'ok', words: 'Checks passed' };
	}
	return { ok: true, value: facts };
}

export type Verdict = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

/** The person's review, posted to GitHub as them. */
export function postReview(integrations: PanelIntegrations, pr: Pr, event: Verdict, body: string) {
	return call<unknown>(integrations, GITHUB, 'write', {
		method: 'POST',
		path: `/repos/${pr.repo}/pulls/${pr.number}/reviews`,
		body: JSON.stringify(body ? { event, body } : { event })
	});
}
