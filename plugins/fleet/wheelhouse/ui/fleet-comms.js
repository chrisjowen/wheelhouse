/**
 * <fleet-comms>: a fleet's comms, the topics view, as Fleetyard and Wheelhouse both show it
 * (docs/design.md, "Fleet comms"). No framework and no build step: one ES module and its stylesheet,
 * static/fleet-comms.css, which Wheelhouse vendors pinned by Fleetyard release (docs/fleet-comms-element.md).
 *
 * On the left, the fleet's conversations: the crew room, PRs asked to be reviewed, questions, what the
 * fleet saved as knowledge, what merged, and its latest activity; on the right, the one open, with a box
 * to post in it. Who is in the fleet shows whether each is around, away or heads down, never what they
 * run. The element draws from a snapshot, then applies each event as it lands, in cursor order.
 *
 * It talks to its host through a transport (FleetCommsTransport below): Fleetyard's is
 * `fleetyardTransport` here, a session fetch plus the fleet's live socket; Wheelhouse's goes through
 * its own server and SSE stream. Set it as the `transport` property (or `data.transport`). On Fleetyard
 * a `data-base` attribute (the fleet's address, `/fleets/<slug>`) makes the element use
 * `fleetyardTransport` itself, over the server-drawn view inside it.
 *
 * Every value from the fleet (names, titles, messages) is set as text, never as HTML.
 *
 * @typedef {{ id: string, name: string, login: string|null, mate: boolean }} Actor
 * @typedef {{ cursor: number, topic: string, kind: string, at: number, actor: Actor|null, body: Record<string, any>, clientId?: string, hidden?: boolean, deleted?: boolean }} CommsEvent
 * @typedef {{ id: string, kind: 'crew_room'|'review'|'question', title: string, state: string, createdBy: string|null, createdAt: number, lastCursor: number, lastAt: number, read: number, unread: boolean, pr?: Record<string, any> }} Topic
 * @typedef {{ id: string, name: string, login: string|null, role: string, presence: 'around'|'heads_down'|'away', mateAboard: boolean }} Person
 * @typedef {{ schema: string, fleet: { id: string, slug: string, name: string, role: string }, cursor: number, people: Person[], topics: Topic[], events: CommsEvent[], me?: string }} Snapshot
 * @typedef {{ t: 'event', event: CommsEvent } | { t: 'events', events: CommsEvent[] } | { t: 'snapshot', snapshot: Snapshot }
 *   | { t: 'presence', people: Person[] } | { t: 'read', topic: string, cursor: number }
 *   | { t: 'status', state: 'live'|'retry'|'off', text: string } | { t: 'stale' }} TransportMessage
 * @typedef {object} FleetCommsTransport
 * @property {string} me The person's user id.
 * @property {() => Promise<Snapshot>} snapshot Everything to draw from scratch.
 * @property {(cursor: number) => Promise<{ events: CommsEvent[], cursor: number, more: boolean, snapshotRequired: boolean }>} since
 *   The fleet's events after `cursor`; the element asks after a `stale` message.
 * @property {(from: number, fn: (m: TransportMessage) => void) => () => void} subscribe
 *   Live from `from`: each event after it once, in order. Returns a function that stops it.
 * @property {(p: { topic?: string, text: string, answer?: boolean, clientId: string }) => Promise<{ event: CommsEvent }>} post
 * @property {(topic: string, cursor: number) => Promise<unknown>} markRead
 * @property {(on: boolean) => Promise<{ headsDown: boolean, people: Person[] }>} headsDown
 * @property {(topic: string) => Promise<unknown>} [askMate] Only where the person's own first mate can be asked (Wheelhouse).
 * @property {string} [askMateHint] Why asking isn't offered here, beside the disabled button.
 * @property {(q: { title: string, text?: string, clientId: string }) => Promise<{ topic: Topic, event: CommsEvent }>} [askQuestion]
 *   Asks the fleet a question: its new question topic, which the element opens. Without it, no box to ask in.
 * @property {(topic: string, answer: number) => Promise<{ event: CommsEvent, state?: CommsEvent }>} [saveKnowledge]
 *   Saves a reply (by its cursor) in a question to the fleet's knowledge. Without it, no Save button.
 * @property {(cursor: number) => Promise<{ event: CommsEvent }>} [hidePost]
 *   Hides a post (by its cursor) from the whole fleet; offered to its owners and admins. Without it, no Hide.
 * @property {string} [startHref] The fleet's getting-started page, linked from the header.
 */

/** The element's version; Wheelhouse records which one it vendored. The wire it expects is comms v1. */
export const FLEET_COMMS_VERSION = '1.4.0';

const PRESENCE = { around: 'Around', heads_down: 'Heads down', away: 'Away' };
const VERDICT = {
	approve: { label: 'Approves', tone: 'approve' },
	comments: { label: 'Comments', tone: 'comments' },
	changes: { label: 'Changes requested', tone: 'changes' }
};

/** Lucide icons, as both apps draw them. */
const ICONS = {
	pr: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M13 6h3a2 2 0 0 1 2 2v7"/><line x1="6" x2="6" y1="9" y2="21"/>',
	merge: '<circle cx="18" cy="18" r="3"/><circle cx="6" cy="6" r="3"/><path d="M6 21V9a9 9 0 0 0 9 9"/>',
	book: '<path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/>',
	join: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
	leave: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="22" x2="16" y1="11" y2="11"/>',
	eyeoff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
	question: '<circle cx="12" cy="12" r="10"/><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"/><path d="M12 17h.01"/>',
	chat: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>',
	anchor: '<path d="M12 22V8"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/><circle cx="12" cy="5" r="3"/>',
	back: '<path d="m15 18-6-6 6-6"/>',
	list: '<line x1="8" x2="21" y1="6" y2="6"/><line x1="8" x2="21" y1="12" y2="12"/><line x1="8" x2="21" y1="18" y2="18"/><line x1="3" x2="3.01" y1="6" y2="6"/><line x1="3" x2="3.01" y1="12" y2="12"/><line x1="3" x2="3.01" y1="18" y2="18"/>',
	check: '<path d="M20 6 9 17l-5-5"/>',
	moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
	send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>'
};

// ---- safe HTML ----

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
class Html {
	constructor(value) {
		this.value = value;
	}
	toString() {
		return this.value;
	}
}
const raw = (s) => new Html(s);
const put = (v) => (v instanceof Html ? v.value : Array.isArray(v) ? v.map(put).join('') : v === undefined || v === null || v === false ? '' : esc(v));
/** Tagged template that escapes every interpolation unless it is already Html. */
function html(strings, ...values) {
	let out = strings[0];
	values.forEach((v, i) => (out += put(v) + strings[i + 1]));
	return new Html(out);
}
const icon = (name, size = 18) =>
	raw(`<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`);
/** A message's text: escaped, with `code` kept. */
const fmt = (s) => raw(esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>'));
const str = (v) => (typeof v === 'string' ? v : '');
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const first = (name) => name.split(/\s+/)[0] || name;

export function initials(name) {
	const words = name.replace(/[’']s\b/g, '').split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
	return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? words[0]?.[1] ?? '')).toUpperCase() || '?';
}

export function ago(ms, now = Date.now()) {
	if (!ms) return 'never';
	const s = Math.max(0, Math.round((now - ms) / 1000));
	if (s < 45) return 'just now';
	const m = Math.round(s / 60);
	if (m < 60) return `${m} min ago`;
	const h = Math.round(m / 60);
	if (h < 36) return `${h} h ago`;
	return `${Math.round(h / 24)} days ago`;
}

/** A fleet's name as a title: its last word in the accent. */
function fleetTitle(name) {
	const i = name.lastIndexOf(' ');
	return i > 0 ? html`${name.slice(0, i)} <em>${name.slice(i + 1)}</em>` : html`<em>${name}</em>`;
}

// ---- the state: a snapshot, moved on by each event ----

/**
 * The fleet's comms as the element holds them. `apply` moves it on by one event, as the gateway did when
 * it committed it: a topic opened, its state, its PR, its latest cursor, and whether it is unread.
 */
export class CommsState {
	/** @param {Snapshot} s @param {string} me */
	constructor(s, me) {
		this.me = me;
		this.fleet = s.fleet;
		this.cursor = s.cursor;
		/** @type {Person[]} */
		this.people = s.people;
		/** @type {Topic[]} */
		this.topics = s.topics.map((t) => ({ ...t }));
		/** @type {CommsEvent[]} */
		this.events = [...s.events].sort((a, b) => a.cursor - b.cursor);
		this.seen = new Set(this.events.map((e) => e.cursor));
	}

	topic(id) {
		return this.topics.find((t) => t.id === id);
	}

	/** Applies one event; false when it was applied already, or is of a topic this state doesn't know. */
	apply(e) {
		if (this.seen.has(e.cursor)) return false;
		let t = this.topic(e.topic);
		if (!t && e.kind === 'topic.opened') {
			t = { id: e.topic, kind: str(e.body.kind) || 'question', title: str(e.body.title), state: 'open', createdBy: e.actor?.id ?? null, createdAt: e.at, lastCursor: 0, lastAt: e.at, read: 0, unread: false };
			this.topics.splice(1, 0, t);
		}
		if (!t) return false;
		this.seen.add(e.cursor);
		this.events.push(e);
		if (this.events.length > 1 && this.events.at(-2).cursor > e.cursor) this.events.sort((a, b) => a.cursor - b.cursor);
		this.cursor = Math.max(this.cursor, e.cursor);
		t.lastCursor = Math.max(t.lastCursor, e.cursor);
		t.lastAt = Math.max(t.lastAt, e.at);
		if (e.kind === 'topic.state' && typeof e.body.state === 'string') t.state = e.body.state;
		if (e.kind === 'review.requested') t.pr = e.body;
		// An owner or admin hid a post: it stays in its place, without its text.
		if (e.kind === 'post.hidden') {
			const post = this.events.find((x) => x.cursor === e.body.cursor);
			if (post) Object.assign(post, { body: {}, hidden: true });
		}
		// Its author changed or deleted a post (crew chat, <fleet-chat>): the same here.
		if (e.kind === 'post.edited' || e.kind === 'post.deleted') {
			const post = this.events.find((x) => x.cursor === e.body.cursor);
			if (post && e.kind === 'post.edited' && !post.deleted && !post.hidden) post.body = { ...post.body, text: str(e.body.text), edited: e.at };
			if (post && e.kind === 'post.deleted') Object.assign(post, { body: {}, deleted: true });
		}
		// What the person posts themselves is read; the gateway marks it so too.
		if (e.actor && e.actor.id === this.me && !e.actor.mate) t.read = Math.max(t.read, e.cursor);
		t.unread = t.lastCursor > t.read;
		// Latest activity first, the crew room always at the top.
		const room = this.topics.find((x) => x.kind === 'crew_room');
		this.topics = [room, ...this.topics.filter((x) => x !== room).sort((a, b) => b.lastCursor - a.lastCursor || b.createdAt - a.createdAt)].filter(Boolean);
		return true;
	}

	/** Marks a topic read up to `cursor` here (never back). */
	read(topicId, cursor) {
		const t = this.topic(topicId);
		if (!t) return;
		t.read = Math.max(t.read, Math.min(cursor, t.lastCursor));
		t.unread = t.lastCursor > t.read;
	}
}

// ---- drawing ----

/**
 * The view's markup for a state: the same as Fleetyard's server draws (src/control/comms-page.ts), so
 * the element can take over that page without a jump.
 * @param {CommsState} s
 * @param {{ topic: string, picked: boolean, base: string, now?: number, canAsk: boolean, askHint: string, canAskQuestion?: boolean, canSave?: boolean, canHide?: boolean, startHref?: string, status: [string, string], error?: string }} o
 */
export function drawComms(s, o) {
	const now = o.now ?? Date.now();
	const base = o.base;
	const people = new Map(s.people.map((p, i) => [p.id, { ...p, hue: i % 6 }]));
	const hue = (id) => people.get(id)?.hue ?? [...id].reduce((n, c) => n + c.charCodeAt(0), 0) % 6;
	const byTopic = new Map();
	for (const e of s.events) byTopic.set(e.topic, [...(byTopic.get(e.topic) ?? []), e]);
	const eventsOf = (t) => byTopic.get(t.id) ?? [];
	const when = (at) => ago(at, now);

	const avatar = (a, op = {}) =>
		html`<span class="fc-av${op.size ? ` ${op.size}` : ''}${op.mate ? ' mate' : ''}" data-hue="${hue(a.id)}" aria-hidden="true">${op.mate ? icon('anchor', 14) : initials(a.name)}</span>`;
	const actorName = (a) => (a.mate ? `${first(a.name)}’s first mate` : a.id === s.me ? 'You' : a.name);
	const me = s.people.find((p) => p.id === s.me);
	const headsDown = me?.presence === 'heads_down';
	const around = s.people.filter((p) => p.presence !== 'away').length;

	const room = s.topics.find((t) => t.kind === 'crew_room');
	const current = s.topics.find((t) => t.id === o.topic) ?? room;
	const reviews = s.topics.filter((t) => t.kind === 'review');
	const open = reviews.filter((t) => t.state === 'open');
	const merged = reviews.filter((t) => t.state !== 'open');
	const questions = s.topics.filter((t) => t.kind === 'question');
	const knowledge = s.events.filter((e) => e.kind === 'knowledge.saved').reverse();
	const activity = s.events.filter((e) => e.kind === 'member.joined' || e.kind === 'member.left' || e.kind === 'review.requested' || (e.kind === 'topic.state' && e.body.state === 'merged') || e.kind === 'knowledge.saved').reverse().slice(0, 5);
	const topicTitle = (id) => s.topics.find((t) => t.id === id)?.title ?? '';

	/** Who has sent their first mate to a review, and what each said to their latest ask. */
	const reviewers = (t) => {
		const out = new Map();
		for (const e of eventsOf(t)) {
			if (!e.actor) continue;
			// Asking again after a verdict sends their first mate back to it.
			if (e.kind === 'review.asked') out.set(e.actor.id, { actor: e.actor });
			if (e.kind === 'review.verdict') out.set(e.actor.id, { actor: e.actor, verdict: str(e.body.verdict) });
		}
		return [...out.values()];
	};
	const lastPost = (t) => eventsOf(t).filter((e) => (e.kind === 'post' && !e.hidden && !e.deleted) || e.kind === 'review.verdict').at(-1);
	/** What a member.joined or member.left says they did. */
	const came = (e) => (e.kind === 'member.joined' ? 'joined the fleet' : e.body.removed ? 'was removed from the fleet' : 'left the fleet');
	// An owner or admin hides any post, where the host lets them.
	const canHide = o.canHide !== false && (s.fleet.role === 'owner' || s.fleet.role === 'admin');
	const snip = (e) => {
		if (!e?.actor) return '';
		const who = e.actor.mate ? `${first(e.actor.name)}’s first mate` : first(e.actor.name);
		return `${who}: ${e.kind === 'review.verdict' ? (VERDICT[str(e.body.verdict)]?.label ?? 'Reviewed') : str(e.body.text).replace(/`/g, '')}`;
	};
	const saved = (t) => eventsOf(t).some((e) => e.kind === 'knowledge.saved');

	const row = (t) => {
		const here = t.id === current.id;
		let ic = icon('chat', 15);
		let cls = 'talk';
		let sub = snip(lastPost(t));
		if (t.kind === 'review') {
			const done = t.state !== 'open';
			ic = icon(done ? 'merge' : 'pr', 15);
			cls = done ? 'merged' : 'pr';
			const rs = reviewers(t);
			const by = people.get(t.createdBy ?? '');
			sub = html`${done ? html`<span class="fc-pill merged">${t.state === 'merged' ? 'Merged' : 'Closed'}</span>` : ''}${rs.map((r) => avatar(r.actor, { mate: true, size: 'xs' }))}<span>${rs.length ? `${rs.filter((r) => r.verdict).length}/${rs.length} reviews in` : `${by ? first(by.name) : 'Someone'} asked for review`}</span>`;
		} else if (t.kind === 'question') {
			ic = icon('question', 15);
			cls = 'q';
			const last = snip(lastPost(t));
			sub = html`${saved(t) ? html`<span class="fc-pill q">${icon('book', 12)} Saved</span>` : ''}<span>${last || 'No answers yet'}</span>`;
		}
		return html`<li><a class="fc-trow${t.unread && !here ? ' unread' : ''}" href="${base}?topic=${t.id}" data-topic="${t.id}"${here ? raw(' aria-current="true"') : ''}>
			<span class="fc-ti ${cls}">${ic}</span><span class="fc-tt">${t.unread && !here ? html`<span class="sr-only">Unread: </span>` : ''}${fmt(t.title)}</span><span class="fc-tw">${when(t.lastAt)}</span>
			<span class="fc-tl">${sub}</span></a></li>`;
	};
	const sect = (title, ic, items, empty, data, top = '') =>
		html`<div class="fc-sect" data-section="${data}"><h2>${icon(ic, 14)} ${title} <span class="n">${items.length}</span></h2>${top}${items.length ? html`<ul class="fc-tlist">${items.map(row)}</ul>` : html`<p class="fc-empty">${empty}</p>`}</div>`;

	const activityLine = (e) => {
		const who = e.actor ? first(e.actor.name) : 'Someone';
		if (e.kind === 'member.joined' || e.kind === 'member.left') {
			const left = e.kind === 'member.left';
			return html`<li><span class="fc-ic ${left ? 'leave' : 'join'}">${icon(left ? 'leave' : 'join', 12)}</span><span><b>${who}</b> ${came(e)}</span><time>${when(e.at)}</time></li>`;
		}
		if (e.kind === 'knowledge.saved') return html`<li><span class="fc-ic know">${icon('book', 12)}</span><span>Knowledge: <b>${str(e.body.title)}</b></span><time>${when(e.at)}</time></li>`;
		const pr = s.topics.find((t) => t.id === e.topic)?.pr;
		const number = pr ? ` #${num(pr.number)}` : '';
		if (e.kind === 'topic.state') return html`<li><span class="fc-ic merge">${icon('merge', 12)}</span><span><b>${who}</b> merged${number}</span><time>${when(e.at)}</time></li>`;
		return html`<li><span class="fc-ic pr">${icon('pr', 12)}</span><span><b>${who}</b> raised${number}</span><time>${when(e.at)}</time></li>`;
	};

	const prCard = (t) => {
		const pr = t.pr ?? {};
		const isOpen = t.state === 'open';
		const rs = reviewers(t);
		const mine = rs.find((r) => r.actor.id === s.me);
		// One verdict per ask: their first mate is on it until it answers, then they may ask again.
		const asked = !!mine && !mine.verdict;
		return html`<div class="fc-card fc-prcard${isOpen ? '' : ' merged'}" data-pr>
			<div class="t"><span class="fc-pricon">${icon(isOpen ? 'pr' : 'merge', 16)}</span>
				<div class="grow"><div class="ttl">${fmt(str(pr.title) || t.title)}</div>
				<div class="fc-meta"><span>${str(pr.repo)} #${num(pr.number)}</span><span><span class="add">+${num(pr.add)}</span> <span class="del">−${num(pr.del)}</span> · ${num(pr.files)} files</span>${isOpen ? html`<span class="fc-pill open">Review requested</span>` : html`<span class="fc-pill merged">${t.state === 'merged' ? 'Merged' : 'Closed'}</span>`}</div></div></div>
			${rs.length
				? html`<div class="fc-reviewers">${rs.map(
						(r) => html`<span class="fc-rv">${avatar(r.actor, { mate: true, size: 'xs' })}${first(r.actor.name)}’s first mate ${r.verdict ? html`<span class="fc-pill ${VERDICT[r.verdict]?.tone ?? 'muted'}">${VERDICT[r.verdict]?.label ?? r.verdict}</span>` : html`<span class="fc-pill working">Reviewing</span>`}</span>`
					)}</div>`
				: ''}
			${isOpen
				? o.canAsk
					? html`<div class="acts"><button type="button" class="fc-gbtn" data-ask-mate="${t.id}"${asked ? raw(' disabled') : ''}>${icon('anchor', 14)} ${asked ? 'Your first mate is on it' : mine ? 'Ask my first mate again' : 'Ask my first mate to review'}</button></div>`
					: html`<div class="acts"><button type="button" class="fc-gbtn" disabled>${icon('anchor', 14)} Ask my first mate to review</button><span class="muted small">${o.askHint}</span></div>`
				: ''}
		</div>`;
	};

	const message = (e, q) => {
		const a = e.actor;
		if (e.kind === 'topic.opened' || e.kind === 'review.requested') return '';
		if (e.kind === 'member.joined' || e.kind === 'member.left') {
			const left = e.kind === 'member.left';
			return html`<div class="fc-evt"><span class="fc-ic ${left ? 'leave' : 'join'}">${icon(left ? 'leave' : 'join', 13)}</span><span><b>${a ? a.name : 'Someone'}</b> ${came(e)}</span><time>${when(e.at)}</time></div>`;
		}
		if (e.kind === 'review.asked') return html`<div class="fc-evt"><span class="fc-ic pr">${icon('anchor', 13)}</span><span><b>${a ? first(a.name) : 'Someone'}</b> asked their first mate to review</span><time>${when(e.at)}</time></div>`;
		if (e.kind === 'topic.state') {
			const state = str(e.body.state);
			return html`<div class="fc-evt"><span class="fc-ic ${state === 'merged' ? 'merge' : 'know'}">${icon(state === 'merged' ? 'merge' : 'check', 13)}</span><span><b>${a ? first(a.name) : 'Someone'}</b> ${state === 'merged' ? 'merged it' : state === 'answered' ? 'marked it answered' : state === 'closed' ? 'closed it' : 'opened it again'}</span><time>${when(e.at)}</time></div>`;
		}
		if (e.kind === 'knowledge.saved') {
			return html`<div class="fc-evt"><span class="fc-ic know">${icon('book', 13)}</span><span><b>${a ? first(a.name) : 'Someone'}</b> saved the answer as fleet knowledge</span><time>${when(e.at)}</time></div>`;
		}
		if (e.kind === 'post.hidden' || e.kind === 'post.edited' || e.kind === 'post.deleted' || e.kind === 'topic.renamed' || !a) return '';
		if (e.hidden) return html`<div class="fc-evt" data-cursor="${e.cursor}" data-hidden><span class="fc-ic leave">${icon('eyeoff', 13)}</span><span>A message was hidden by a fleet owner or admin</span><time>${when(e.at)}</time></div>`;
		if (e.deleted) return html`<div class="fc-evt" data-cursor="${e.cursor}" data-deleted><span class="fc-ic leave">${icon('eyeoff', 13)}</span><span>Message deleted</span><time>${when(e.at)}</time></div>`;
		let body;
		if (e.kind === 'review.verdict') {
			const v = VERDICT[str(e.body.verdict)];
			const notes = Array.isArray(e.body.notes) ? e.body.notes.map(str).filter(Boolean).slice(0, 5) : [];
			body = html`<div class="fc-review"><div class="rt"><span class="fc-pill ${v?.tone ?? 'muted'}">${v?.label ?? 'Reviewed'}</span><span>${fmt(e.body.summary)}</span></div>${notes.length ? html`<ul>${notes.map((n) => html`<li>${fmt(n)}</li>`)}</ul>` : ''}</div>`;
		} else {
			// On an open question, whoever asked, whoever answered, or an owner or admin saves a reply as knowledge.
			const save = !!q && q.state === 'open' && o.canSave !== false && (!!e.body.answer || a.id !== q.createdBy) && (s.me === q.createdBy || s.me === a.id || s.fleet.role === 'owner' || s.fleet.role === 'admin');
			const foot = q && (e.body.answer || save)
				? html`<div class="fc-foot">${e.body.answer ? html`<span class="fc-pill q">${icon('check', 12)} Answer</span>` : ''}${save ? html`<form method="post" action="${base}/comms/${q.id}/knowledge" data-save-knowledge><input type="hidden" name="answer" value="${e.cursor}"><button type="submit" class="fc-gbtn sm">${icon('book', 12)} Save as knowledge</button></form>` : ''}</div>`
				: '';
			body = html`<p>${fmt(e.body.text)}</p>${foot}`;
		}
		return html`<article class="fc-msg${a.mate ? ' mate' : ''}" data-cursor="${e.cursor}">${avatar(a, { mate: a.mate })}<div class="fc-who"><b>${actorName(a)}</b>${a.mate ? html`<span class="fc-mate-tag">${icon('anchor', 11)} first mate</span>` : ''}<time>${when(e.at)}</time>${canHide && e.kind === 'post' ? html`<form class="fc-hideform" method="post" action="${base}/comms/hide" data-hide-post><input type="hidden" name="cursor" value="${e.cursor}"><button type="submit" class="fc-hide" title="Hide this message from the whole fleet">${icon('eyeoff', 12)} Hide</button></form>` : ''}</div><div class="fc-body">${body}</div></article>`;
	};

	const kcard = (e) =>
		html`<div class="fc-card fc-kcard"><div class="kt">${fmt(e.body.title)}</div><div class="ks">${icon('book', 12)} Saved as fleet knowledge${e.body.from ? ` · ${str(e.body.from)}` : ''}</div></div>`;

	const back = html`<a class="fc-back" href="${base}" data-topics>${icon('back', 14)} All topics</a>`;
	let head;
	const evs = eventsOf(current);
	if (current.kind === 'review') {
		const by = people.get(current.createdBy ?? '');
		head = html`<div class="fc-tophead">${back}<div class="tm">${by ? avatar(by, { size: 'xs' }) : ''}<span>${by ? (by.id === s.me ? 'You' : by.name) : 'Someone'} opened this PR and asked the fleet for review · ${when(current.createdAt)}</span></div>${prCard(current)}</div>`;
	} else if (current.kind === 'question') {
		const by = people.get(current.createdBy ?? '');
		const k = evs.find((e) => e.kind === 'knowledge.saved');
		head = html`<div class="fc-tophead">${back}${k ? html`<span class="fc-pill q">${icon('book', 12)} Answered, saved as knowledge</span>` : html`<span class="fc-pill q">${icon('question', 12)} Question</span>`}<h2>${fmt(current.title)}</h2><div class="tm">${by ? avatar(by, { size: 'xs' }) : ''}<span>Asked by ${by ? (by.id === s.me ? 'you' : by.name) : 'someone'} · ${when(current.createdAt)}</span></div>${k ? kcard(k) : ''}</div>`;
	} else {
		head = html`<div class="fc-tophead">${back}<h2>Crew room</h2><div class="tm"><span>Open talk for the whole fleet</span><span>${s.people.length} aboard</span></div></div>`;
	}
	const composer =
		current.state === 'open'
			? html`<form class="fc-composer" method="post" action="${base}/comms" data-composer>
				<input type="hidden" name="topic" value="${current.kind === 'crew_room' ? '' : current.id}">
				<label class="sr-only" for="fc-text">Message</label>
				<textarea id="fc-text" name="text" rows="1" maxlength="4000" required placeholder="${current.kind === 'crew_room' ? 'Message the crew room…' : 'Reply in this topic…'}"></textarea>
				${current.kind === 'question' ? html`<label class="fc-answer"><input type="checkbox" name="answer" value="1"> Answer</label>` : ''}
				<button class="fc-send" type="submit">${icon('send', 15)} Send</button>
				<p class="fc-cerr" data-composer-error${o.error ? '' : raw(' hidden')}>${o.error ?? ''}</p>
			</form>`
			: html`<p class="fc-readonly">${icon('check', 14)} This topic is ${current.state}. Talk in the <a href="${base}" data-topic="${room.id}">crew room</a>.</p>`;
	const lines = evs.map((e) => message(e, current.kind === 'question' ? current : undefined)).filter((m) => m !== '');
	const body = lines.length
		? lines
		: html`<p class="fc-empty pad">${current.kind === 'question' ? 'No answers yet.' : current.kind === 'review' ? 'No one has picked this up yet.' : 'Nothing said here yet.'}</p>`;

	return html`<div class="fc" data-fleet-comms data-pane="${o.picked ? 'topic' : 'list'}" data-cursor="${s.cursor}"${headsDown ? raw(' data-heads-down') : ''}>
		<header class="fc-head">
			<div class="fc-title"><p class="mono-label">Fleet · /${s.fleet.slug}</p><h1>${fleetTitle(s.fleet.name)}</h1>
				<p class="fc-sub">${s.people.length} crew · <span data-around>${around} around now</span> · only what’s posted here is shared <span class="fc-live" data-live-status data-state="${o.status[0]}">${o.status[1]}</span></p></div>
			<div class="fc-crew" aria-label="Who is in the fleet" data-crew>${s.people.map(
				(p) =>
					html`<span class="fc-cm${p.presence === 'away' ? ' off' : ''}" title="${p.name} · ${p.role} · ${PRESENCE[p.presence]}${p.mateAboard ? ' · first mate aboard' : ''}" data-person="${p.id}" data-presence="${p.presence}"><span class="fc-avw">${avatar(p)}<span class="fc-pres ${p.presence}"><span class="sr-only">${PRESENCE[p.presence]}</span></span></span><span>${p.id === s.me ? 'You' : first(p.name)}</span></span>`
			)}</div>
			<span class="fc-grow"></span>
			<form method="post" action="${base}/comms/heads-down" data-heads-down-form>
				<input type="hidden" name="on" value="${headsDown ? '0' : '1'}"><input type="hidden" name="topic" value="${o.picked ? current.id : ''}">
				<button type="submit" class="fc-hd" aria-pressed="${headsDown ? 'true' : 'false'}" title="${headsDown ? 'The fleet sees you as busy. Turn it off when you’re back.' : 'Show the fleet you’re busy, for up to 12 hours.'}"><span class="sw"></span>${icon('moon', 14)} Heads down</button>
			</form>
			${o.startHref ? html`<a class="fc-link" href="${o.startHref}" data-getting-started-link>Getting started</a>` : ''}
		</header>
		${headsDown ? html`<div class="fc-held" data-held>${icon('moon', 16)}<span class="grow"><b>Heads down.</b> The fleet sees you as busy. Unread dots still collect in the list; nothing pings you.</span></div>` : ''}
		<div class="fc-b">
			<aside class="fc-inbox" aria-label="Topics">
				<div class="fc-sect" data-section="crew"><ul class="fc-tlist">${row(room)}</ul></div>
				${sect('Review requests', 'pr', open, 'No open review requests. When someone asks the fleet to review a PR, it lands here.', 'reviews')}
				${sect('Questions', 'question', questions, 'No questions yet. Ask one: whoever knows answers, and the answer can be saved as the fleet’s knowledge.', 'questions', o.canAskQuestion !== false ? html`<form class="fc-ask" method="post" action="${base}/comms/questions" data-ask-form><label class="sr-only" for="fc-ask">Ask the fleet a question</label><input id="fc-ask" name="title" maxlength="200" required autocomplete="off" placeholder="Ask the fleet a question…"><button type="submit" class="fc-gbtn">${icon('question', 14)} Ask</button></form>` : '')}
				<div class="fc-sect" data-section="knowledge"><h2>${icon('book', 14)} Latest knowledge <span class="n">${knowledge.length}</span></h2>${knowledge.length
					? html`<ul class="fc-klist">${knowledge.slice(0, 3).map(
							(e) => html`<li><a class="fc-kitem" href="${base}?topic=${e.topic}" data-topic="${e.topic}"><span class="kt">${fmt(e.body.title)}</span><span class="ks">${icon('question', 12)} ${str(e.body.from) || topicTitle(e.topic)} · ${when(e.at)}</span></a></li>`
						)}</ul>`
					: html`<p class="fc-empty">Answers the fleet saves as knowledge show here.</p>`}</div>
				${merged.length ? sect('Merged', 'merge', merged, '', 'merged') : ''}
				<div class="fc-sect" data-section="activity"><h2>${icon('list', 14)} Fleet activity</h2>${activity.length ? html`<ul class="fc-siglist">${activity.map(activityLine)}</ul>` : html`<p class="fc-empty">Nothing yet.</p>`}</div>
				<p class="fc-privacy"><b>Only what’s posted here is shared.</b> The fleet sees who is in it, never what you or your first mate are running.</p>
			</aside>
			<section class="fc-topic" aria-label="${current.title}" data-current="${current.id}">
				${head}
				<div class="fc-tbody" aria-live="polite" data-tbody>${body}</div>
				${composer}
			</section>
		</div>
	</div>`;
}

// ---- the element ----

const clientId = () => `fc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Links fleet-comms.css from beside this script, unless the page has a stylesheet of that name already. */
function linkStyles() {
	if (document.querySelector('link[rel="stylesheet"][href*="fleet-comms.css"]')) return;
	const link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = new URL('./fleet-comms.css', import.meta.url).href;
	document.head.append(link);
}
/** Outside a browser (a test importing the drawing), there is no HTMLElement to extend. */
const Element = typeof HTMLElement === 'undefined' ? class {} : HTMLElement;

export class FleetComms extends Element {
	constructor() {
		super();
		/** @type {FleetCommsTransport | null} */
		this._t = null;
		/** @type {CommsState | null} */
		this.state = null;
		this.current = '';
		this.picked = false;
		/** @type {[string, string]} */
		this.status = ['off', 'Connecting…'];
		this.error = '';
		this.stop = null;
		this.started = null;
		this.frame = 0;
		this.readTimer = 0;
		this.clock = 0;
		this.baseTitle = '';
		this.onClick = (ev) => this.click(ev);
		this.onSubmit = (ev) => this.submit(ev);
		this.onKey = (ev) => {
			if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing && ev.target.matches?.('[data-composer] textarea')) {
				ev.preventDefault();
				ev.target.form.requestSubmit();
			}
		};
		this.onVisible = () => {
			this.readCurrent();
			this.title();
		};
		this.onPop = () => {
			const topic = new URL(location.href).searchParams.get('topic');
			this.current = topic ?? '';
			this.picked = !!topic;
			this.draw();
		};
	}

	/** @param {FleetCommsTransport} t */
	set transport(t) {
		if (t === this._t) return;
		this.halt();
		this._t = t;
		if (this.isConnected && t) this.start();
	}
	get transport() {
		return this._t;
	}

	/** Wheelhouse hands a plugin element its provider's value as `data`; a transport in it is used. */
	set data(d) {
		this._data = d;
		if (d && typeof d === 'object' && d.transport) this.transport = d.transport;
	}
	get data() {
		return this._data;
	}

	connectedCallback() {
		linkStyles();
		this.addEventListener('click', this.onClick);
		this.addEventListener('submit', this.onSubmit);
		this.addEventListener('keydown', this.onKey);
		document.addEventListener('visibilitychange', this.onVisible);
		if (this.hasAttribute('sync-url')) window.addEventListener('popstate', this.onPop);
		if (!this.current) {
			this.current = this.dataset.topic ?? '';
			this.picked = this.dataset.picked === 'true';
		}
		if (!this._t && this.dataset.base) this._t = fleetyardTransport({ base: this.dataset.base, me: this.dataset.me ?? '', startHref: this.dataset.start });
		if (this._t) this.start();
	}

	disconnectedCallback() {
		this.removeEventListener('click', this.onClick);
		this.removeEventListener('submit', this.onSubmit);
		this.removeEventListener('keydown', this.onKey);
		document.removeEventListener('visibilitychange', this.onVisible);
		window.removeEventListener('popstate', this.onPop);
		this.halt();
	}

	halt() {
		if (this.stop) this.stop();
		this.stop = null;
		this.started = null;
		clearInterval(this.clock);
		clearTimeout(this.readTimer);
		cancelAnimationFrame(this.frame);
		this.frame = 0;
	}

	start() {
		if (this.started) return this.started;
		const t = this._t;
		this.started = (async () => {
			try {
				const snap = await t.snapshot();
				if (t !== this._t) return;
				this.state = new CommsState(snap, t.me || snap.me || '');
				this.readCurrent();
				this.draw(true);
				this.stop = t.subscribe(this.state.cursor, (m) => this.hear(m));
				this.clock = setInterval(() => this.draw(), 60_000);
			} catch (err) {
				this.say('off', 'Not live');
				this.started = null;
				console.error('fleet-comms:', err);
			}
		})();
		return this.started;
	}

	/** @param {TransportMessage} m */
	hear(m) {
		const s = this.state;
		if (!s) return;
		if (m.t === 'event') this.land([m.event]);
		else if (m.t === 'events') this.land(m.events);
		else if (m.t === 'snapshot') this.reset(m.snapshot);
		else if (m.t === 'presence') {
			s.people = m.people;
			this.draw();
		} else if (m.t === 'read') {
			s.read(m.topic, m.cursor);
			this.draw();
		} else if (m.t === 'status') this.say(m.state, m.text);
		else if (m.t === 'stale') void this.catchUp();
	}

	land(events) {
		const s = this.state;
		let moved = false;
		let unknown = false;
		for (const e of events) {
			if (s.apply(e)) moved = true;
			else if (!s.seen.has(e.cursor)) unknown = true;
		}
		// An event of a topic this view never heard of: start again from a snapshot.
		if (unknown) return void this.resync();
		if (!moved) return;
		this.readCurrent();
		this.draw();
	}

	reset(snap) {
		this.state = new CommsState(snap, this._t?.me || snap.me || this.state?.me || '');
		this.readCurrent();
		this.draw();
	}

	async resync() {
		try {
			this.reset(await this._t.snapshot());
		} catch {
			// The next event or reconnect tries again.
		}
	}

	/** Pulls what was missed, after the transport says its stream fell behind. */
	async catchUp() {
		const t = this._t;
		try {
			for (let page = 0; page < 10; page++) {
				const r = await t.since(this.state.cursor);
				if (r.snapshotRequired) return this.resync();
				if (r.events.length) this.land(r.events);
				if (!r.more) return;
			}
			await this.resync();
		} catch {
			// The next event or reconnect tries again.
		}
	}

	say(state, text) {
		this.status = [state, text];
		const el = this.querySelector('[data-live-status]');
		if (el) {
			el.dataset.state = state;
			el.textContent = text;
		}
	}

	currentTopic() {
		const s = this.state;
		return s && (s.topic(this.current) ?? s.topics.find((t) => t.kind === 'crew_room'));
	}

	/** Opening a topic reads it, while the view is in front of the person. */
	readCurrent() {
		const t = this.currentTopic();
		if (!t || !t.unread || document.visibilityState === 'hidden') return;
		this.state.read(t.id, t.lastCursor);
		clearTimeout(this.readTimer);
		const cursor = t.lastCursor;
		this.readTimer = setTimeout(() => void this._t?.markRead(t.id, cursor).catch(() => {}), 300);
	}

	open(topicId, picked = true) {
		this.current = topicId;
		this.picked = picked;
		this.error = '';
		if (this.hasAttribute('sync-url')) {
			const url = new URL(location.href);
			if (picked) url.searchParams.set('topic', topicId);
			else url.searchParams.delete('topic');
			history.pushState(null, '', url);
		}
		this.readCurrent();
		this.draw(true);
		this.dispatchEvent(new CustomEvent('fleet-comms:topic', { detail: { topic: topicId }, bubbles: true }));
	}

	click(ev) {
		const a = ev.target.closest?.('a[data-topic], a[data-topics], button[data-ask-mate]');
		if (!a || !this.contains(a) || !this.state) return;
		if (a.matches('button[data-ask-mate]')) return void this.ask(a);
		if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button) return;
		ev.preventDefault();
		if (a.matches('[data-topics]')) this.open(this.currentTopic().id, false);
		else this.open(a.dataset.topic);
	}

	async ask(button) {
		if (!this._t?.askMate) return;
		button.disabled = true;
		try {
			await this._t.askMate(button.dataset.askMate);
		} catch (err) {
			button.disabled = false;
			this.error = err?.message || 'Your first mate wasn’t asked. Try again.';
			this.draw();
		}
	}

	async submit(ev) {
		const form = ev.target;
		if (!this.state || !this._t) return;
		if (form.matches('[data-ask-form]')) {
			ev.preventDefault();
			const title = form.elements.title.value.trim();
			if (!title || !this._t.askQuestion) return;
			const button = form.querySelector('button[type=submit]');
			button.disabled = true;
			try {
				const r = await this._t.askQuestion({ title, clientId: clientId() });
				this.error = '';
				if (r?.event) this.land([r.event]);
				if (r?.topic) this.open(r.topic.id);
			} catch (err) {
				button.disabled = false;
				this.error = err?.message || 'That question wasn’t asked. Try again.';
				this.draw();
			}
		} else if (form.matches('[data-save-knowledge]')) {
			ev.preventDefault();
			if (!this._t.saveKnowledge) return;
			const button = form.querySelector('button[type=submit]');
			button.disabled = true;
			try {
				const r = await this._t.saveKnowledge(this.currentTopic().id, Number(form.elements.answer.value));
				this.error = '';
				this.land([r?.event, r?.state].filter(Boolean));
			} catch (err) {
				button.disabled = false;
				this.error = err?.message || 'That answer wasn’t saved. Try again.';
				this.draw();
			}
		} else if (form.matches('[data-hide-post]')) {
			ev.preventDefault();
			if (!this._t.hidePost || !window.confirm('Hide this message from the whole fleet? Nobody will see its text again.')) return;
			const button = form.querySelector('button[type=submit]');
			button.disabled = true;
			try {
				const r = await this._t.hidePost(Number(form.elements.cursor.value));
				this.error = '';
				if (r?.event) this.land([r.event]);
			} catch (err) {
				button.disabled = false;
				this.error = err?.message || 'That message wasn’t hidden. Try again.';
				this.draw();
			}
		} else if (form.matches('[data-composer]')) {
			ev.preventDefault();
			const box = form.querySelector('textarea');
			const text = box.value.trim();
			if (!text) return;
			const button = form.querySelector('button[type=submit]');
			button.disabled = true;
			try {
				const r = await this._t.post({ text, topic: form.elements.topic.value || undefined, ...(form.elements.answer?.checked ? { answer: true } : {}), clientId: clientId() });
				const now = this.querySelector('[data-composer] textarea');
				if (now && now.value.trim() === text) now.value = '';
				this.error = '';
				if (r?.event) this.land([r.event]);
				else this.draw();
			} catch (err) {
				this.error = err?.message || 'That didn’t post. Try again.';
				this.draw();
			} finally {
				const b = this.querySelector('[data-composer] button[type=submit]');
				if (b) b.disabled = false;
			}
		} else if (form.matches('[data-heads-down-form]')) {
			ev.preventDefault();
			try {
				const r = await this._t.headsDown(form.elements.on.value === '1');
				if (r?.people) this.state.people = r.people;
			} finally {
				this.draw();
			}
		}
	}

	/** Unread topics in the tab's title while it is in the background, unless heads down (`title-unread`). */
	title() {
		if (!this.hasAttribute('title-unread') || !this.state) return;
		if (!this.baseTitle) this.baseTitle = document.title;
		// Crew chat's channels are <fleet-chat>'s to count.
		const n = this.state.topics.filter((t) => t.unread && t.kind !== 'channel').length;
		const me = this.state.people.find((p) => p.id === this.state.me);
		document.title = n && document.hidden && me?.presence !== 'heads_down' ? `(${n}) ${this.baseTitle}` : this.baseTitle;
	}

	/** Redraws on the next frame (or now), keeping what is being typed and where each list was scrolled. */
	draw(now = false) {
		if (!this.state) return;
		if (now) {
			cancelAnimationFrame(this.frame);
			this.frame = 0;
			return this.paint();
		}
		if (this.frame) return;
		this.frame = requestAnimationFrame(() => {
			this.frame = 0;
			this.paint();
		});
	}

	paint() {
		const box = this.querySelector('[data-composer] textarea');
		const draft = box ? { value: box.value, focused: document.activeElement === box, start: box.selectionStart, end: box.selectionEnd, topic: box.form.elements.topic.value } : null;
		const body = this.querySelector('[data-tbody]');
		const sameTopic = body && body.closest('[data-current]')?.dataset.current === this.currentTopic()?.id;
		const atEnd = !body || !sameTopic || body.scrollHeight - body.scrollTop - body.clientHeight < 40;
		const scrolled = body ? body.scrollTop : 0;
		const list = this.querySelector('.fc-inbox');
		const listTop = list ? list.scrollTop : 0;
		const t = this._t ?? {};
		this.innerHTML = drawComms(this.state, {
			topic: this.current,
			picked: this.picked,
			base: this.dataset.base ?? '',
			canAsk: typeof t.askMate === 'function',
			canAskQuestion: typeof t.askQuestion === 'function',
			canSave: typeof t.saveKnowledge === 'function',
			canHide: typeof t.hidePost === 'function',
			askHint: t.askMateHint ?? 'Your first mate is asked from Wheelhouse.',
			startHref: t.startHref,
			status: this.status,
			error: this.error || undefined
		}).value;
		const nbox = this.querySelector('[data-composer] textarea');
		if (nbox && draft && draft.topic === nbox.form.elements.topic.value) {
			nbox.value = draft.value;
			if (draft.focused) {
				nbox.focus();
				nbox.setSelectionRange(draft.start, draft.end);
			}
		}
		const nbody = this.querySelector('[data-tbody]');
		if (nbody) nbody.scrollTop = atEnd ? nbody.scrollHeight : scrolled;
		const nlist = this.querySelector('.fc-inbox');
		if (nlist) nlist.scrollTop = listTop;
		this.title();
	}
}

// ---- Fleetyard's transport: a session fetch and the fleet's live socket ----

/**
 * The transport on fleetyard.io: JSON from the fleet's own page routes with the session cookie, and its
 * live socket (`<base>/comms/live?after=<cursor>`), which catches up from a cursor and then sends each
 * event once. A dropped socket comes back with backoff and jitter from the last cursor it saw; a silent
 * one counts as dropped.
 * @param {{ base: string, me: string, startHref?: string }} o
 * @returns {FleetCommsTransport}
 */
export function fleetyardTransport(o) {
	const QUIET_MS = 60_000;
	const get = async (path) => {
		const res = await fetch(o.base + path, { credentials: 'same-origin', headers: { accept: 'application/json' } });
		if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `HTTP ${res.status}`);
		return res.json();
	};
	const send = async (path, body) => {
		const res = await fetch(o.base + path, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', accept: 'application/json' }, body: JSON.stringify(body) });
		const json = await res.json().catch(() => ({}));
		if (!res.ok) throw new Error(json.error || 'That didn’t go through. Try again.');
		return json;
	};
	return {
		me: o.me,
		startHref: o.startHref,
		askMateHint: 'Your first mate is asked from Wheelhouse.',
		snapshot: () => get('/comms/snapshot'),
		since: (cursor) => get(`/comms?after=${encodeURIComponent(cursor)}`),
		post: (p) => send('/comms', p),
		askQuestion: (q) => send('/comms/questions', q),
		saveKnowledge: (topic, answer) => send(`/comms/${encodeURIComponent(topic)}/knowledge`, { answer }),
		hidePost: (cursor) => send('/comms/hide', { cursor }),
		markRead: (topic, cursor) => send('/comms/read', { topic, cursor }),
		headsDown: (on) => send('/comms/heads-down', { on }),
		subscribe(from, fn) {
			let cursor = from;
			let socket = null;
			let tries = 0;
			let retryTimer = 0;
			let quietTimer = 0;
			let stopped = false;
			const say = (state, text) => fn({ t: 'status', state, text });
			const quiet = () => {
				clearTimeout(quietTimer);
				quietTimer = setTimeout(() => socket && socket.close(), QUIET_MS);
			};
			const connect = () => {
				clearTimeout(retryTimer);
				if (stopped || (socket && socket.readyState <= 1)) return;
				const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${o.base}/comms/live?after=${cursor}`);
				socket = ws;
				quiet();
				ws.onmessage = (m) => {
					quiet();
					let msg;
					try {
						msg = JSON.parse(m.data);
					} catch {
						return;
					}
					if (msg.t === 'events') {
						cursor = Math.max(cursor, msg.cursor);
						if (msg.events.length) fn({ t: 'events', events: msg.events });
					} else if (msg.t === 'event') {
						cursor = Math.max(cursor, msg.event.cursor);
						fn({ t: 'event', event: msg.event });
					} else if (msg.t === 'snapshot') {
						cursor = msg.cursor;
						const { t: _, ...snapshot } = msg;
						fn({ t: 'snapshot', snapshot });
					} else if (msg.t === 'presence') fn({ t: 'presence', people: msg.people });
					else if (msg.t === 'read') fn({ t: 'read', topic: msg.topic, cursor: msg.cursor });
					else if (msg.t === 'live') {
						// Caught up: who is around now, this window included.
						tries = 0;
						cursor = Math.max(cursor, msg.cursor);
						say('live', 'Live');
						fn({ t: 'presence', people: msg.people });
					}
				};
				ws.onclose = (e) => {
					clearTimeout(quietTimer);
					if (socket === ws) socket = null;
					if (stopped) return;
					if (e.code === 4401) {
						stopped = true;
						return say('off', 'Signed out: reload to sign in');
					}
					if (e.code === 4403 || e.code === 4404) {
						stopped = true;
						return say('off', 'Not live');
					}
					const wait = Math.min(30_000, 1000 * 2 ** tries++) * (0.5 + Math.random() / 2);
					say('retry', 'Reconnecting…');
					retryTimer = setTimeout(connect, wait);
				};
			};
			const online = () => {
				tries = 0;
				if (socket) socket.close();
				else connect();
			};
			const hide = () => {
				stopped = true;
				if (socket) socket.close();
			};
			// Back from the browser's page cache: listen again, from where it was.
			const show = (ev) => {
				if (!ev.persisted) return;
				stopped = false;
				tries = 0;
				connect();
			};
			window.addEventListener('online', online);
			window.addEventListener('pagehide', hide);
			window.addEventListener('pageshow', show);
			connect();
			return () => {
				stopped = true;
				clearTimeout(retryTimer);
				clearTimeout(quietTimer);
				window.removeEventListener('online', online);
				window.removeEventListener('pagehide', hide);
				window.removeEventListener('pageshow', show);
				if (socket) socket.close();
			};
		}
	};
}

if (typeof customElements !== 'undefined' && !customElements.get('fleet-comms')) customElements.define('fleet-comms', FleetComms);
