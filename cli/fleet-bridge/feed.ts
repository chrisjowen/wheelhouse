import type { CommsEvent, CommsTopic } from '../../src/lib/comms';

/**
 * What the panel draws, shaped here so the panel stays a drawing: the fleet's comms events as
 * feed lines, its notifications as cards, the PRs waiting for the person's review, and the
 * words a note to Infinitary's first mate carries. Pure, so its tests pin the words.
 */

export interface Who {
	id: string;
	name: string;
	login: string | null;
	/** Their first mate did it. */
	mate: boolean;
}

export interface FeedPr {
	url: string;
	repo: string;
	number: number;
	title: string | null;
}

export type FeedType = 'task' | 'pr' | 'post' | 'review' | 'question' | 'other';
export type Tone = '' | 'ok' | 'warn' | 'danger' | 'captain';

/** One feed line. */
export interface FeedItem {
	cursor: number;
	at: number;
	kind: string;
	type: FeedType;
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
	pr: FeedPr | null;
	ship: string | null;
	topic: string;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 300) =>
	typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null;

function prOf(v: unknown): FeedPr | null {
	if (!isObj(v) || typeof v.url !== 'string' || !/^https?:\/\//.test(v.url)) return null;
	const n = Number(v.number);
	return {
		url: v.url,
		repo: str(v.repo, 140) ?? '',
		number: Number.isFinite(n) ? n : 0,
		title: str(v.title, 200)
	};
}

function taskOf(v: unknown): FeedItem['task'] {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	return { id: v.id, title: str(v.title, 200) ?? v.id, project: str(v.project, 100) };
}

const prWords = (pr: FeedPr | null) =>
	pr ? (pr.title ?? `${pr.repo} #${pr.number}`) : 'a pull request';

/**
 * One comms event as a feed line, or null for one the feed does not show (reads, presence,
 * hidden posts). `me` is the person's own user id; `topics` names each topic.
 */
export function feedItemOf(
	e: CommsEvent,
	me: string | null,
	topics: Map<string, CommsTopic>,
	myLogin: string | null = null
): FeedItem | null {
	if (e.hidden) return null;
	const who: Who | null = e.actor
		? { id: e.actor.id, name: e.actor.name, login: e.actor.login, mate: e.actor.mate }
		: null;
	const mine = !!me && who?.id === me;
	const name = mine ? 'You' : (who?.name ?? 'Someone');
	const mate = mine ? 'Your first mate' : `${who?.name ?? 'Someone'}'s first mate`;
	const b = e.body;
	const task = taskOf(b.task);
	const pr = prOf(b.pr);
	const ship = isObj(b.ship) ? str(b.ship.name, 80) : null;
	const topic = topics.get(e.topic);
	const base = {
		cursor: e.cursor,
		at: e.at,
		kind: e.kind,
		who,
		mine,
		task,
		pr,
		ship,
		topic: e.topic,
		quote: null as string | null,
		forYou: false,
		tone: '' as Tone
	};
	const title = task?.title ?? 'a task';
	switch (e.kind) {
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
				e.kind === 'ship.preview.ready'
					? 'has a preview ready'
					: e.kind === 'ship.document.added'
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
		case 'topic.opened': {
			if (b.kind !== 'question') return null;
			return {
				...base,
				type: 'question',
				quote: str(b.title, 200),
				text: `${name} asked the fleet`
			};
		}
		case 'review.requested': {
			const p = pr ?? (topic?.pr ? prOf(topic.pr) : null);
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
export interface Note {
	id: string;
	seq: number;
	kind: string;
	title: string;
	body: string | null;
	from: string | null;
	via: string | null;
	rule: string | null;
	source: string | null;
	pr: FeedPr | null;
	topic: string | null;
	actions: { kind: string; label: string; href: string | null }[];
	at: number;
	state: string;
	/** The bridge handed it to Infinitary's first mate, and is waiting for Infinitary to say so. */
	handing?: boolean;
}

export function noteOf(v: unknown): Note | null {
	if (!isObj(v) || typeof v.id !== 'string') return null;
	const source = isObj(v.source) ? v.source : {};
	const member = isObj(source.member) ? source.member : null;
	const about = isObj(v.about) ? v.about : {};
	const rule = isObj(source.rule) ? str(source.rule.name, 120) : null;
	const srcName = isObj(source.source) ? str(source.source.name, 120) : null;
	const event = isObj(source.event) ? str(source.event.kind, 60) : null;
	return {
		id: v.id,
		seq: Number(v.seq) || 0,
		kind: str(v.kind, 20) ?? 'note',
		title: str(v.title, 120) ?? '',
		body: str(v.body, 1000),
		from: member ? str(member.name, 80) : srcName,
		via: str(source.via, 20),
		rule,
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
		at: Number(v.at) || 0,
		state: str(v.state, 30) ?? 'open'
	};
}

/** The words a fleet notification carries into Infinitary's Inbox. */
export function noteWords(fleet: string, n: Note): string {
	const open = n.actions.find((a) => a.kind === 'open' && a.href);
	return [
		`[fleet ${fleet} · ${n.kind}] ${n.title}`,
		n.body,
		n.from && `from ${n.from}`,
		open ? `${open.label}: ${open.href}` : n.pr ? `PR: ${n.pr.url}` : null
	]
		.filter(Boolean)
		.join(' — ')
		.slice(0, 3800);
}

/** The words a feed line carries into Infinitary's Inbox. */
export function lineWords(fleet: string, f: FeedItem): string {
	return [
		`[fleet ${fleet} · ${f.kind}] ${f.text}`,
		f.quote,
		f.task && `task: ${f.task.title}${f.task.project ? ` (${f.task.project})` : ''}`,
		f.pr && `PR: ${f.pr.url}`
	]
		.filter(Boolean)
		.join(' — ')
		.slice(0, 3800);
}

/** A PR waiting for the person's review. */
export interface Review {
	/** The PR's review topic in fleet comms, when the fleet was asked; else its notification. */
	topic: string | null;
	notification: string | null;
	pr: FeedPr;
	by: string | null;
	via: string;
	add: number | null;
	del: number | null;
	files: number | null;
	at: number;
	/** Its review notification was handed to the first mate already. */
	handed: boolean;
}

/** The words asking Infinitary's first mate to review a PR. */
export function reviewWords(fleet: string, r: Review): string {
	return [
		`[fleet ${fleet} · review] Please review ${r.pr.repo} #${r.pr.number}${r.pr.title ? `: ${r.pr.title}` : ''}`,
		r.by && `asked by ${r.by}`,
		`PR: ${r.pr.url}`
	]
		.filter(Boolean)
		.join(' — ');
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * The PRs waiting for the person's review: the fleet's open review topics someone else
 * asked for, and the person's open `review` notifications, one entry per PR.
 */
export function reviewsWaiting(
	topics: CommsTopic[],
	notes: Note[],
	me: string | null,
	names: Map<string, string>
): Review[] {
	const out = new Map<string, Review>();
	for (const t of topics) {
		if (t.kind !== 'review' || t.state !== 'open' || (me && t.createdBy === me)) continue;
		const pr = prOf(t.pr);
		if (!pr) continue;
		const p = t.pr as Obj;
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
		const handed = n.state === 'handed_to_firstmate' || !!n.handing;
		const had = out.get(n.pr.url);
		if (n.state !== 'open') {
			if (had && handed) had.handed = true;
			continue;
		}
		if (had) {
			had.handed ||= handed;
			had.notification = n.id;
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

/** A request id Infinitary takes: letters, digits and `._:@/+-`, at most 128. */
export const requestId = (...parts: (string | number)[]) =>
	parts
		.join('-')
		.replace(/[^A-Za-z0-9._:@/+-]+/g, '_')
		.slice(0, 128);
