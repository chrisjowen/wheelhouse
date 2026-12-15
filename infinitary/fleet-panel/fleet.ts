import type { PanelIntegrations } from '@infinitary/contracts';

/**
 * The panel's only ways out of its frame: the person's "Fleetyard" connection (the fleet MCP
 * server on Fleetyard or their team's gateway, which they signed in to in Infinitary) and their
 * own GitHub connection. Each call goes through `integrations.call`, under that action's rule in
 * Infinitary's Settings, so a first call may wait on the person's approval card; that is an
 * answer here, never an error.
 *
 * The server answers in the gateway's own shapes (its comms events, people and notifications);
 * this file turns them into what the views draw, so the views stay drawings.
 */

export const FLEETYARD = 'Fleetyard';
export const GITHUB = 'github';

/** The fleet MCP server's tools this panel calls. */
export const TOOLS = {
	fleets: 'fleet_list',
	feed: 'fleet_feed',
	people: 'fleet_people',
	notifications: 'fleet_notifications',
	notificationState: 'notification_state',
	reviews: 'reviews_waiting',
	tell: 'tell_fleet',
	firstMate: 'send_to_first_mate'
} as const;

export type Answer<T> =
	| { ok: true; value: T }
	| { ok: false; waiting: boolean; missing: boolean; signIn: boolean; message: string };

/** A refusal that only waits on the person's card in Infinitary. */
const WAITING = /approv|waits? on|asks? you|card/i;
/** The connection is not there: no "Fleetyard" in Settings yet. */
const MISSING =
	/no (integration|connection)|not (one of|named|connected)|unknown (integration|connection)|isn't connected|not found/i;
/** The connection is there but signed out: Infinitary says to sign in again in Settings. */
const SIGN_IN = /sign(ed)?[ -]?(in|out)|needs a sign-in|log ?in|unauthori[sz]ed|\b401\b/i;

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
		return { ok: false, waiting: false, missing: MISSING.test(message), signIn: false, message };
	}
	if (answer.refused) {
		const waiting = WAITING.test(answer.text);
		return {
			ok: false,
			waiting,
			missing: MISSING.test(answer.text),
			signIn: !waiting && SIGN_IN.test(answer.text),
			message: answer.text
		};
	}
	try {
		return { ok: true, value: JSON.parse(answer.text) as T };
	} catch {
		return { ok: false, waiting: false, missing: false, signIn: false, message: answer.text };
	}
}

const fleetyard = <T>(integrations: PanelIntegrations, tool: string, input?: unknown) =>
	call<T>(integrations, FLEETYARD, tool, input);

// --- what the views draw -------------------------------------------------------------------------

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
	/** The person's own. */
	mine: boolean;
	/** It asks something of the person: a task waiting on them, a review asked of them. */
	forYou: boolean;
	/** What happened, in words, naming the person "You". */
	text: string;
	/** What was said, for a post or a question. */
	quote: string | null;
	task: { id: string; title: string; project: string | null } | null;
	pr: Pr | null;
	ship: string | null;
	topic: string;
	/** Sent to the first mate from this panel. */
	sent?: boolean;
};

export type MemberTask = {
	task: { id: string; title: string; project: string | null };
	ship: { id: string; name: string } | null;
	step: string | null;
	pr: { url: string; repo: string; number: number; state: string } | null;
	at: string | null;
	/** Shared from Infinitary: by the first mate's own report or the Fleet bridge. */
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
	/** Sent to the first mate from this panel, and not yet marked handed by the fleet. */
	handing?: boolean;
};

export type Review = {
	/** The PR's review topic in fleet comms, when the fleet was asked; else its notification's. */
	topic: string | null;
	notification: string | null;
	pr: Pr;
	by: string | null;
	via: string;
	add: number | null;
	del: number | null;
	files: number | null;
	at: number;
	/** Its review notification was handed to the first mate already. */
	handed: boolean;
	/** Sent to the first mate, from this panel or before. */
	sent?: boolean;
};

export type FleetChoice = {
	slug: string;
	name: string;
	kind: 'company' | 'personal';
	role: string;
};

/** Everything the connected panel draws, in one read. */
export type Snapshot = {
	fleet: { slug: string; name: string };
	me: { id: string | null; name: string | null; login: string | null };
	feed: FeedItem[];
	people: Person[];
	notifications: { open: Note[]; done: Note[] };
	reviews: Review[];
	/** Each part that could not be read, with why; the rest still draws. */
	problems: string[];
	at: number;
};

// --- reading the gateway's answers ---------------------------------------------------------------

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 300) =>
	typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const time = (v: unknown) =>
	typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) || 0 : 0;

/** The list an answer carries under any of `keys`, or the answer itself when it is one. */
function listOf(v: unknown, ...keys: string[]): unknown[] {
	if (Array.isArray(v)) return v;
	if (!isObj(v)) return [];
	for (const k of keys) if (Array.isArray(v[k])) return v[k] as unknown[];
	return [];
}

function prOf(v: unknown): Pr | null {
	if (!isObj(v) || typeof v.url !== 'string' || !/^https?:\/\//.test(v.url)) return null;
	const n = Number(v.number);
	const fromUrl = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(v.url);
	return {
		url: v.url,
		repo: str(v.repo, 140) ?? fromUrl?.[1] ?? '',
		number: Number.isFinite(n) && n > 0 ? n : Number(fromUrl?.[2] ?? 0),
		title: str(v.title, 200)
	};
}

function taskOf(v: unknown): FeedItem['task'] {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	return { id: v.id, title: str(v.title, 200) ?? v.id, project: str(v.project, 100) };
}

const prWords = (pr: Pr | null) =>
	pr ? (pr.title ?? `${pr.repo} #${pr.number}`) : 'a pull request';

type Topic = {
	id: string;
	kind: string;
	title: string;
	state: string;
	createdBy: string | null;
	createdAt: number;
	pr: unknown;
};

function topicOf(v: unknown): Topic | null {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	return {
		id: v.id,
		kind: str(v.kind, 20) ?? '',
		title: str(v.title, 200) ?? '',
		state: str(v.state, 20) ?? 'open',
		createdBy: str(v.createdBy, 64),
		createdAt: time(v.createdAt),
		pr: v.pr
	};
}

/**
 * One comms event as a feed line, or null for one the feed does not show (reads, presence,
 * hidden posts).
 */
export function feedItemOf(
	v: unknown,
	me: string | null,
	topics: Map<string, Topic>,
	myLogin: string | null = null
): FeedItem | null {
	if (!isObj(v) || v.hidden === true) return null;
	const cursor = num(v.cursor);
	const kind = str(v.kind, 40);
	if (cursor === null || !kind) return null;
	const a = isObj(v.actor) ? v.actor : null;
	const who: Who | null =
		a && typeof a.id === 'string'
			? {
					id: a.id,
					name: str(a.name, 80) ?? 'Someone',
					login: str(a.login, 64),
					mate: a.mate === true
				}
			: null;
	const mine = !!me && who?.id === me;
	const name = mine ? 'You' : (who?.name ?? 'Someone');
	const mate = mine ? 'Your first mate' : `${who?.name ?? 'Someone'}'s first mate`;
	const b = isObj(v.body) ? v.body : {};
	const task = taskOf(b.task);
	const pr = prOf(b.pr);
	const ship = isObj(b.ship) ? str(b.ship.name, 80) : null;
	const topicId = str(v.topic, 80) ?? '';
	const topic = topics.get(topicId);
	const base = {
		cursor,
		at: time(v.at),
		kind,
		who,
		mine,
		task,
		pr,
		ship,
		topic: topicId,
		quote: null as string | null,
		forYou: false,
		tone: '' as Tone
	};
	const title = task?.title ?? 'a task';
	switch (kind) {
		case 'ship.task.dispatched':
			return { ...base, type: 'task', text: `${mate} started ${title}` };
		case 'ship.task.step':
			return {
				...base,
				type: 'task',
				tone: str(b.step) === 'Landed' ? 'ok' : '',
				text: `${title} moved to ${str(b.step, 40) ?? 'its next step'}`
			};
		case 'ship.task.waiting': {
			const w = isObj(b.waiting) ? b.waiting : {};
			const on = str(w.on, 64);
			const forYou = !!myLogin && !!on && on.toLowerCase() === myLogin.toLowerCase();
			return {
				...base,
				type: 'task',
				tone: 'warn',
				forYou: forYou && !mine,
				text: forYou
					? `${title} is waiting on you: ${str(w.why) ?? ''}`.trim()
					: `${title} is waiting: ${str(w.why) ?? 'blocked'}`
			};
		}
		case 'ship.pr.raised':
			return {
				...base,
				type: 'pr',
				tone: mine ? 'captain' : '',
				text: `${mate} raised a pull request: ${prWords(pr)}`
			};
		case 'ship.pr.merged':
			return { ...base, type: 'pr', tone: 'ok', text: `${name} merged ${prWords(pr)}` };
		case 'ship.pr.closed':
			return { ...base, type: 'pr', text: `${name} closed ${prWords(pr)} without merging` };
		case 'ship.preview.ready':
		case 'ship.document.added':
		case 'ship.screenshot.added': {
			const item = isObj(b.item) ? (str(b.item.name, 200) ?? '') : '';
			const what =
				kind === 'ship.preview.ready'
					? 'has a preview ready'
					: kind === 'ship.document.added'
						? 'added a document'
						: 'added a screenshot';
			return { ...base, type: 'task', tone: 'ok', text: `${mate} ${what}: ${item}`.trim() };
		}
		case 'post': {
			const text = str(b.text, 4000);
			if (!text) return null;
			const where = topic && topic.kind !== 'crew_room' ? ` in ${topic.title}` : '';
			return {
				...base,
				type: 'post',
				tone: mine ? 'captain' : '',
				quote: text,
				text: where ? `${name} replied${where}` : `${name} told the fleet`
			};
		}
		case 'topic.opened':
			if (b.kind !== 'question') return null;
			return {
				...base,
				type: 'question',
				quote: str(b.title, 200),
				text: `${name} asked the fleet`
			};
		case 'review.requested': {
			const p = pr ?? prOf(b) ?? (topic ? prOf(topic.pr) : null);
			return {
				...base,
				pr: p,
				type: 'review',
				text: `${name} asked the fleet to review ${prWords(p)}`
			};
		}
		case 'review.asked':
			return {
				...base,
				type: 'review',
				text: `${mate} is reviewing ${topic?.title ?? 'a pull request'}`
			};
		case 'review.verdict': {
			const verdict = str(b.verdict, 20);
			const words =
				verdict === 'approve'
					? 'approved'
					: verdict === 'changes'
						? 'asked for changes on'
						: 'commented on';
			return {
				...base,
				type: 'review',
				tone: verdict === 'approve' ? 'ok' : verdict === 'changes' ? 'warn' : '',
				quote: str(b.summary, 300),
				text: `${mate} ${words} ${topic?.title ?? 'a pull request'}`
			};
		}
		default:
			return null;
	}
}

/** A notification as Fleetyard sends it (wheelhouse-cloud docs/notifications.md), trimmed. */
export function noteOf(v: unknown): Note | null {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	const source = isObj(v.source) ? v.source : {};
	const member = isObj(source.member) ? source.member : null;
	const about = isObj(v.about) ? v.about : {};
	const srcName = isObj(source.source) ? str(source.source.name, 120) : null;
	const event = isObj(source.event) ? str(source.event.kind, 60) : null;
	return {
		id: v.id,
		kind: str(v.kind, 20) ?? 'note',
		title: str(v.title, 120) ?? '',
		body: str(v.body, 1000),
		from: member ? str(member.name, 80) : srcName,
		via: str(source.via, 20),
		rule: isObj(source.rule) ? str(source.rule.name, 120) : null,
		source: [srcName ?? (isObj(source.ship) ? str(source.ship.name, 80) : null), event]
			.filter(Boolean)
			.join(' · '),
		pr: prOf(about.pr),
		topic: str(about.topic, 80),
		actions: Array.isArray(v.actions)
			? v.actions.filter(isObj).map((a) => ({
					kind: str(a.kind, 40) ?? '',
					label: str(a.label, 60) ?? '',
					href: typeof a.href === 'string' && /^https?:\/\//.test(a.href) ? a.href : null
				}))
			: [],
		at: time(v.at),
		state: str(v.state, 30) ?? 'open'
	};
}

function personOf(v: unknown, me: string | null): Person | null {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	return {
		id: v.id,
		name: str(v.name, 80) ?? str(v.login, 64) ?? 'Someone',
		login: str(v.login, 64),
		role: str(v.role, 40) ?? 'member',
		online: v.online === true || v.presence === 'around' || v.presence === 'heads_down',
		machines: num(v.machines) ?? 0,
		you: v.you === true || (!!me && v.id === me),
		current: listOf(v.current).flatMap((c) => {
			if (!isObj(c)) return [];
			const task = taskOf(c.task);
			if (!task) return [];
			const ship =
				isObj(c.ship) && typeof c.ship.name === 'string'
					? { id: String(c.ship.id ?? ''), name: c.ship.name }
					: null;
			const pr = prOf(c.pr);
			return [
				{
					task,
					ship,
					step: str(c.step, 40),
					pr: pr
						? {
								url: pr.url,
								repo: pr.repo,
								number: pr.number,
								state: str(isObj(c.pr) ? c.pr.state : null, 20) ?? 'open'
							}
						: null,
					at:
						typeof c.at === 'string'
							? c.at
							: typeof c.at === 'number'
								? new Date(c.at).toISOString()
								: null,
					infinitary:
						c.infinitary === true || (!!ship && /infinitary/i.test(ship.name)) || c.via === 'mcp'
				}
			];
		})
	};
}

/**
 * The PRs waiting for the person's review: the fleet's open review topics someone else asked
 * for, and the person's open `review` notifications, one entry per PR. A server's own list
 * (`reviews_waiting`) comes first; the topics and notifications fill in what it leaves out.
 */
export function reviewsWaiting(
	listed: unknown[],
	topics: Topic[],
	notes: Note[],
	me: string | null,
	names: Map<string, string>
): Review[] {
	const out = new Map<string, Review>();
	for (const r of listed) {
		if (!isObj(r)) continue;
		const pr = prOf(isObj(r.pr) ? r.pr : r);
		if (!pr) continue;
		const by = isObj(r.by) ? str(r.by.name, 80) : str(r.by, 80);
		out.set(pr.url, {
			topic: str(r.topic, 80),
			notification: str(r.notification, 80),
			pr: { ...pr, title: pr.title ?? str(r.title, 200) },
			by,
			via: str(r.via, 40) ?? 'asked you',
			add: num(r.add ?? (isObj(r.pr) ? r.pr.add : null)),
			del: num(r.del ?? (isObj(r.pr) ? r.pr.del : null)),
			files: num(r.files ?? (isObj(r.pr) ? r.pr.files : null)),
			at: time(r.at),
			handed: r.handed === true
		});
	}
	for (const t of topics) {
		if (t.kind !== 'review' || t.state !== 'open' || (me && t.createdBy === me)) continue;
		const pr = prOf(t.pr);
		if (!pr || out.has(pr.url)) continue;
		const p = isObj(t.pr) ? t.pr : {};
		out.set(pr.url, {
			topic: t.id,
			notification: null,
			pr: { ...pr, title: pr.title ?? t.title },
			by: t.createdBy ? (names.get(t.createdBy) ?? null) : null,
			via: 'asked the fleet',
			add: num(p.add),
			del: num(p.del),
			files: num(p.files),
			at: t.createdAt,
			handed: false
		});
	}
	for (const n of notes) {
		if (n.kind !== 'review' || !n.pr) continue;
		const handed = n.state === 'handed_to_firstmate';
		const had = out.get(n.pr.url);
		if (n.state !== 'open') {
			if (had && handed) had.handed = true;
			continue;
		}
		if (had) {
			had.handed ||= handed;
			had.notification ??= n.id;
			had.via = 'asked you';
			continue;
		}
		out.set(n.pr.url, {
			topic: n.topic,
			notification: n.id,
			pr: { ...n.pr, title: n.pr.title ?? n.title },
			by: n.from,
			via: 'asked you',
			add: null,
			del: null,
			files: null,
			at: n.at,
			handed
		});
	}
	return [...out.values()].sort((a, b) => b.at - a.at);
}

// --- the calls -----------------------------------------------------------------------------------

/** The fleets the person is in, as the server lists them. */
export async function listFleets(integrations: PanelIntegrations): Promise<Answer<FleetChoice[]>> {
	const got = await fleetyard<unknown>(integrations, TOOLS.fleets);
	if (!got.ok) return got;
	return {
		ok: true,
		value: listOf(got.value, 'fleets').flatMap((f) =>
			isObj(f) && typeof f.slug === 'string'
				? [
						{
							slug: f.slug,
							name: str(f.name, 80) ?? f.slug,
							kind: f.kind === 'personal' ? ('personal' as const) : ('company' as const),
							role: str(f.role, 20) ?? 'member'
						}
					]
				: []
		)
	};
}

/**
 * The fleet, read in one go: its feed, people, the person's notifications and the reviews
 * waiting for them. The feed decides whether the fleet answers at all; a later part that fails
 * leaves its part empty and says why.
 */
export async function readFleet(
	integrations: PanelIntegrations,
	fleet: string
): Promise<Answer<Snapshot>> {
	const feed = await fleetyard<unknown>(integrations, TOOLS.feed, { fleet, limit: 150 });
	if (!feed.ok) return feed;
	const [people, notes, reviews] = await Promise.all([
		fleetyard<unknown>(integrations, TOOLS.people, { fleet }),
		fleetyard<unknown>(integrations, TOOLS.notifications, { fleet }),
		fleetyard<unknown>(integrations, TOOLS.reviews, { fleet })
	]);
	const problems: string[] = [];
	for (const [what, got] of [
		['people', people],
		['notifications', notes],
		['reviews', reviews]
	] as const)
		if (!got.ok && !got.waiting) problems.push(`${what}: ${got.message}`);

	// The feed names the fleet by its slug; the people answer names it whole, and the person.
	const f = isObj(feed.value) ? feed.value : {};
	const pv = people.ok && isObj(people.value) ? people.value : {};
	const fleetRef = isObj(pv.fleet) ? pv.fleet : isObj(f.fleet) ? f.fleet : {};
	const meId = str(pv.me, 64) ?? (isObj(pv.me) ? str(pv.me.id, 64) : null);
	const topics = new Map(
		listOf(f.topics)
			.map(topicOf)
			.filter((t): t is Topic => t !== null)
			.map((t) => [t.id, t])
	);
	const peopleList = listOf(pv, 'people')
		.map((p) => personOf(p, meId))
		.filter((p): p is Person => p !== null);
	const meP = peopleList.find((p) => p.you);
	const me = { id: meId ?? meP?.id ?? null, name: meP?.name ?? null, login: meP?.login ?? null };
	for (const p of peopleList) p.you ||= !!me.id && p.id === me.id;
	const items = listOf(f, 'events', 'items', 'feed')
		.map((e) => feedItemOf(e, me.id, topics, me.login))
		.filter((e): e is FeedItem => e !== null)
		.sort((a, b) => a.cursor - b.cursor);
	const all = notes.ok
		? listOf(notes.value, 'notifications', 'items')
				.map(noteOf)
				.filter((n): n is Note => n !== null)
				.sort((a, b) => b.at - a.at)
		: [];
	const names = new Map(peopleList.map((p) => [p.id, p.name]));
	return {
		ok: true,
		value: {
			fleet: {
				slug: str(fleetRef.slug, 64) ?? str(f.fleet, 64) ?? fleet,
				name: str(fleetRef.name, 80) ?? fleet
			},
			me,
			feed: items,
			people: peopleList,
			notifications: {
				open: all.filter((n) => n.state === 'open'),
				done: all.filter((n) => n.state !== 'open').slice(0, 30)
			},
			reviews: reviewsWaiting(
				reviews.ok ? listOf(reviews.value, 'reviews', 'items') : [],
				[...topics.values()],
				all,
				me.id,
				names
			),
			problems,
			at: Date.now()
		}
	};
}

/**
 * A message from the person: to the whole fleet (its crew room, or a question), to some of its
 * people by GitHub login (a notification each), or a reply to one of their notifications.
 */
export const tellFleet = (
	integrations: PanelIntegrations,
	input: {
		fleet: string;
		text: string;
		to?: string[] | 'fleet';
		kind?: 'note' | 'question';
		re?: string;
	}
) => fleetyard<unknown>(integrations, TOOLS.tell, input);

/** The person's own copy of a notification: dismissed (read and done with), or open again (Undo). */
export const notificationState = (
	integrations: PanelIntegrations,
	fleet: string,
	id: string,
	state: 'open' | 'dismissed'
) => fleetyard<unknown>(integrations, TOOLS.notificationState, { fleet, id, state });

/** What the person hands their first mate: a notification, a feed line or a review. */
export type Handed = { notification?: string; event?: number; review?: string };

/**
 * Hands items to the person's first mate through the fleet: the server keeps them for this
 * person alone and says so on the resource Infinitary's Automation rule listens to, which wakes
 * the first mate. A notification is marked handed with it.
 */
export const sendToFirstMate = (integrations: PanelIntegrations, fleet: string, items: Handed[]) =>
	fleetyard<unknown>(integrations, TOOLS.firstMate, { fleet, items });

// --- GitHub, through the person's own connection -----------------------------------------------

/** A GitHub REST answer's body, however the connection wraps it. */
function bodyOf(v: unknown): unknown {
	if (isObj(v) && 'body' in v && (isObj(v.body) || Array.isArray(v.body))) return v.body;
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
	if (!isObj(p))
		return {
			ok: false,
			waiting: false,
			missing: false,
			signIn: false,
			message: "GitHub's answer could not be read."
		};
	const facts: PrFacts = {
		add: Number(p.additions) || 0,
		del: Number(p.deletions) || 0,
		files: Number(p.changed_files) || 0,
		checks: { tone: 'idle', words: 'Checks not read' }
	};
	const sha = isObj(p.head) && typeof p.head.sha === 'string' ? p.head.sha : null;
	if (!sha) return { ok: true, value: facts };
	const runs = await call<unknown>(integrations, GITHUB, 'read', {
		path: `/repos/${pr.repo}/commits/${sha}/check-runs?per_page=100`
	});
	if (runs.ok) {
		const b = bodyOf(runs.value);
		const list = isObj(b) && Array.isArray(b.check_runs) ? b.check_runs.filter(isObj) : [];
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

// --- words for the first mate ---------------------------------------------------------------------

/** The most Infinitary puts in the message field for a panel (`point.draft`). */
export const DRAFT_MAX = 500;

/**
 * One line asking the person's first mate to report its own work to the fleet, for the message
 * field: the first mate shares through Fleetyard's `report_ship_event` with no bridge at all.
 */
export const reportWords = (fleet: string) =>
	`From now on, report your task milestones to my fleet ${fleet} with Fleetyard's report_ship_event: when you start a task, when it moves on or waits on someone, when you raise or merge a pull request, and when checks fail. Share titles and links only, never code or chat.`;
