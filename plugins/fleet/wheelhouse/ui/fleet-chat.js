/**
 * <fleet-chat>: a fleet's crew chat, full screen, as Wheelhouse and Fleetyard both show it
 * (docs/design.md, "Fleet comms", "Crew chat"). No framework and no build step: one ES module and its
 * stylesheet, static/fleet-chat.css, which Wheelhouse vendors pinned by Fleetyard release
 * (docs/fleet-comms-element.md, "Crew chat").
 *
 * On the left, the rail: the crew room and the fleet's channels, each with how many messages the person
 * hasn't read, the archived ones folded away, and its crew, each person with their first mate under
 * them. On the right, the conversation open: its messages by day, grouped by who wrote them, and the box
 * to write in. Anyone makes a channel, renames it or archives it; whoever wrote a message changes or
 * deletes it; an owner or admin hides anyone's. The element draws from a snapshot of the fleet's comms,
 * then applies each event as it lands, in cursor order.
 *
 * It talks to its host through a transport (FleetChatTransport below): Fleetyard's is
 * `fleetyardChatTransport` here, a session fetch plus the fleet's live socket; Wheelhouse's goes through
 * its own server and SSE stream. Set it as the `transport` property (or `data.transport`). On Fleetyard
 * a `data-base` attribute (the fleet's address, `/fleets/<slug>`) makes the element use
 * `fleetyardChatTransport` itself.
 *
 * Every value from the fleet (names, channel names, messages) is set as text, never as HTML.
 *
 * @typedef {{ id: string, name: string, login: string|null, mate: boolean }} Actor
 * @typedef {{ cursor: number, topic: string, kind: string, at: number, actor: Actor|null, body: Record<string, any>, clientId?: string, hidden?: boolean, deleted?: boolean }} CommsEvent
 * @typedef {{ id: string, kind: string, title: string, purpose?: string, state: string, createdBy: string|null, createdAt: number, lastCursor: number, lastAt: number, read: number, unread: boolean, unreadCount?: number }} Topic
 * @typedef {{ id: string, name: string, login: string|null, role: string, presence: 'around'|'heads_down'|'away', mateAboard: boolean }} Person
 * @typedef {{ schema: string, fleet: { id: string, slug: string, name: string, role: string }, cursor: number, people: Person[], topics: Topic[], events: CommsEvent[], me?: string }} Snapshot
 * @typedef {{ t: 'event', event: CommsEvent } | { t: 'events', events: CommsEvent[] } | { t: 'snapshot', snapshot: Snapshot }
 *   | { t: 'presence', people: Person[] } | { t: 'read', topic: string, cursor: number }
 *   | { t: 'status', state: 'live'|'retry'|'off', text: string } | { t: 'stale' }} TransportMessage
 * @typedef {object} FleetChatTransport
 * @property {string} me The person's user id.
 * @property {() => Promise<Snapshot>} snapshot Everything to draw from scratch.
 * @property {(cursor: number) => Promise<{ events: CommsEvent[], cursor: number, more: boolean, snapshotRequired: boolean }>} since
 *   The fleet's events after `cursor`; the element asks after a `stale` message.
 * @property {(from: number, fn: (m: TransportMessage) => void) => () => void} subscribe
 *   Live from `from`: each event after it once, in order. Returns a function that stops it.
 * @property {(p: { topic?: string, text: string, clientId: string }) => Promise<{ event: CommsEvent }>} post
 * @property {(topic: string, cursor: number) => Promise<unknown>} markRead
 * @property {(topic: string, before: number) => Promise<{ events: CommsEvent[], more: boolean }>} history One topic's events before a cursor.
 * @property {(c: { name: string, purpose?: string, clientId: string }) => Promise<{ topic: Topic, event: CommsEvent }>} createChannel
 * @property {(topic: string, c: { name?: string, purpose?: string }) => Promise<{ topic: Topic, event?: CommsEvent }>} renameChannel
 * @property {(topic: string, archived: boolean) => Promise<{ topic: Topic, event?: CommsEvent }>} archiveChannel
 * @property {(cursor: number, text: string) => Promise<{ post: CommsEvent, event?: CommsEvent }>} editPost
 * @property {(cursor: number) => Promise<{ post: CommsEvent, event: CommsEvent }>} deletePost
 * @property {(cursor: number) => Promise<{ event: CommsEvent }>} [hidePost] Offered to the fleet's owners and admins.
 * @property {(on: boolean) => Promise<{ headsDown: boolean, people: Person[] }>} [headsDown]
 */

/** The element's version; Wheelhouse records which one it vendored. The wire it expects is comms v1. */
export const FLEET_CHAT_VERSION = '1.0.0';

const PRESENCE = { around: 'Around', heads_down: 'Heads down', away: 'Away' };
const ROLE = { owner: 'Owner', admin: 'Admin', member: 'Member' };
/** Messages one after another from the same writer, closer than this, are drawn as one group. */
const GROUP_MS = 5 * 60_000;
const DAY_MS = 86_400_000;

/** Lucide icons, as both apps draw them. */
const ICONS = {
	ship: '<path d="M2 21c.6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1 .6.5 1.2 1 2.5 1 2.5 0 2.5-2 5-2 1.3 0 1.9.5 2.5 1"/><path d="M19.38 20A11.6 11.6 0 0 0 21 14l-9-4-9 4c0 2.9.94 5.34 2.81 7.76"/><path d="M19 13V7a2 2 0 0 0-2-2H7a2 2 0 0 0-2 2v6"/><path d="M12 10v4"/><path d="M12 2v3"/>',
	anchor: '<path d="M12 22V8"/><path d="M5 12H2a10 10 0 0 0 20 0h-3"/><circle cx="12" cy="5" r="3"/>',
	plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
	back: '<path d="m15 18-6-6 6-6"/>',
	send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
	pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/>',
	trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
	eyeoff: '<path d="M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.747 10.747 0 0 1-1.444 2.49"/><path d="M14.084 14.158a3 3 0 0 1-4.242-4.242"/><path d="M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143"/><path d="m2 2 20 20"/>',
	archive: '<rect width="20" height="5" x="2" y="3" rx="1"/><path d="M4 8v11a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
	join: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="19" x2="19" y1="8" y2="14"/><line x1="22" x2="16" y1="11" y2="11"/>',
	leave: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><line x1="22" x2="16" y1="11" y2="11"/>',
	hash: '<line x1="4" x2="20" y1="9" y2="9"/><line x1="4" x2="20" y1="15" y2="15"/><line x1="10" x2="8" y1="3" y2="21"/><line x1="16" x2="14" y1="3" y2="21"/>',
	moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
	x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
	down: '<path d="m6 9 6 6 6-6"/>'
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
/** A message's text: escaped, with `code` kept and web addresses made links. */
export const fmt = (s) =>
	raw(
		esc(s)
			.replace(/`([^`\n]+)`/g, '<code>$1</code>')
			.replace(/\bhttps?:\/\/[^\s<]+[^\s<.,;:!?)'"]/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`)
	);
const str = (v) => (typeof v === 'string' ? v : '');
const first = (name) => name.split(/\s+/)[0] || name;

export function initials(name) {
	const words = name.replace(/[’']s\b/g, '').split(/[\s._-]+/).filter((w) => /^[\p{L}\p{N}]/u.test(w));
	return ((words[0]?.[0] ?? '') + (words[1]?.[0] ?? words[0]?.[1] ?? '')).toUpperCase() || '?';
}

/** A time of day, as 14:05. */
const clock = (ms) => {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};
const midnight = (ms) => {
	const d = new Date(ms);
	d.setHours(0, 0, 0, 0);
	return d.getTime();
};
/** A day's divider: Today, Yesterday, or the date. */
export function dayLabel(ms, now = Date.now()) {
	const days = Math.round((midnight(now) - midnight(ms)) / DAY_MS);
	if (days === 0) return 'Today';
	if (days === 1) return 'Yesterday';
	return new Date(ms).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', ...(days > 300 ? { year: 'numeric' } : {}) });
}

const isChat = (t) => t.kind === 'crew_room' || t.kind === 'channel';
/** A message that counts as unread: someone else's post (their first mate's too), not deleted or hidden. */
const counts = (e, me) => e.kind === 'post' && !e.deleted && !e.hidden && !!e.actor && (e.actor.id !== me || e.actor.mate);

// ---- the state: a snapshot, moved on by each event ----

/**
 * The fleet's chat as the element holds it. `apply` moves it on by one event, as the gateway did when it
 * committed it: a channel opened, renamed or archived, a message posted, changed or deleted, and how much
 * of each conversation the person hasn't read.
 */
export class ChatState {
	/** @param {Snapshot} s @param {string} me */
	constructor(s, me) {
		this.me = me;
		this.fleet = s.fleet;
		this.cursor = s.cursor;
		/** @type {Person[]} */
		this.people = s.people;
		/** @type {Map<string, Topic>} Every topic of the snapshot's: chat draws the crew room and channels. */
		this.topics = new Map(s.topics.map((t) => [t.id, { ...t, purpose: t.purpose ?? '', unreadCount: t.unreadCount ?? 0 }]));
		/** @type {Map<string, CommsEvent[]>} */
		this.events = new Map();
		this.seen = new Set();
		/** Topics whose history goes further back than what is held, by the oldest cursor held. */
		this.older = new Map();
		for (const e of [...s.events].sort((a, b) => a.cursor - b.cursor)) this.hold(e);
		for (const t of this.topics.values()) if ((this.events.get(t.id)?.length ?? 0) >= 50) this.older.set(t.id, this.events.get(t.id)[0].cursor);
	}

	hold(e) {
		this.seen.add(e.cursor);
		const list = this.events.get(e.topic) ?? [];
		list.push(e);
		if (list.length > 1 && list.at(-2).cursor > e.cursor) list.sort((a, b) => a.cursor - b.cursor);
		this.events.set(e.topic, list);
	}

	topic(id) {
		return this.topics.get(id);
	}

	/** The crew room, then open channels by name. */
	chats() {
		const all = [...this.topics.values()].filter((t) => isChat(t) && t.state === 'open');
		return all.sort((a, b) => (a.kind === 'crew_room' ? -1 : b.kind === 'crew_room' ? 1 : a.title.localeCompare(b.title)));
	}

	archived() {
		return [...this.topics.values()].filter((t) => t.kind === 'channel' && t.state !== 'open').sort((a, b) => a.title.localeCompare(b.title));
	}

	crewRoom() {
		return [...this.topics.values()].find((t) => t.kind === 'crew_room');
	}

	post(cursor, topic) {
		return (this.events.get(topic) ?? []).find((e) => e.cursor === cursor);
	}

	/** Every chat's unread messages together. */
	unread() {
		return [...this.topics.values()].filter(isChat).reduce((n, t) => n + (t.unreadCount ?? 0), 0);
	}

	/**
	 * Applies one event: 'applied', 'seen' (applied already), 'other' (of a topic chat doesn't draw), or
	 * 'unknown' (of a topic this state hasn't heard of, which a fresh snapshot would know).
	 */
	apply(e) {
		if (this.seen.has(e.cursor)) return 'seen';
		let t = this.topic(e.topic);
		if (!t && e.kind === 'topic.opened') {
			t = { id: e.topic, kind: str(e.body.kind) || 'question', title: str(e.body.title), purpose: str(e.body.purpose), state: 'open', createdBy: e.actor?.id ?? null, createdAt: e.at, lastCursor: 0, lastAt: e.at, read: 0, unread: false, unreadCount: 0 };
			// Whoever made it has read it.
			if (e.actor?.id === this.me) t.read = e.cursor;
			this.topics.set(t.id, t);
		}
		this.cursor = Math.max(this.cursor, e.cursor);
		if (!t) {
			this.seen.add(e.cursor);
			return e.kind === 'post' || e.kind.startsWith('post.') || e.kind.startsWith('topic.') ? 'unknown' : 'other';
		}
		this.hold(e);
		t.lastCursor = Math.max(t.lastCursor, e.cursor);
		t.lastAt = Math.max(t.lastAt, e.at);
		if (e.kind === 'topic.state' && typeof e.body.state === 'string') t.state = e.body.state;
		if (e.kind === 'topic.renamed') {
			t.title = str(e.body.title) || t.title;
			t.purpose = str(e.body.purpose);
		}
		const target = (e.kind === 'post.edited' || e.kind === 'post.deleted' || e.kind === 'post.hidden') && this.post(e.body.cursor, e.topic);
		if (target && e.kind === 'post.edited' && !target.deleted && !target.hidden) target.body = { ...target.body, text: str(e.body.text), edited: e.at };
		if (target && (e.kind === 'post.deleted' || e.kind === 'post.hidden')) {
			if (counts(target, this.me) && target.cursor > t.read) t.unreadCount = Math.max(0, (t.unreadCount ?? 0) - 1);
			Object.assign(target, { body: {}, ...(e.kind === 'post.deleted' ? { deleted: true } : { hidden: true }) });
		}
		if (counts(e, this.me) && e.cursor > t.read) t.unreadCount = (t.unreadCount ?? 0) + 1;
		// What the person does themselves is read; the gateway marks a post of theirs so too.
		if (e.actor && e.actor.id === this.me && !e.actor.mate && (e.kind === 'post' || e.kind === 'topic.opened')) {
			t.read = Math.max(t.read, e.cursor);
			t.unreadCount = 0;
		}
		t.unread = t.lastCursor > t.read && (t.unreadCount ?? 0) > 0;
		return 'applied';
	}

	/** Marks a topic read up to `cursor` here (never back). */
	read(topicId, cursor) {
		const t = this.topic(topicId);
		if (!t) return;
		t.read = Math.max(t.read, Math.min(cursor, t.lastCursor));
		t.unreadCount = t.read >= t.lastCursor ? 0 : (this.events.get(topicId) ?? []).filter((e) => e.cursor > t.read && counts(e, this.me)).length;
		t.unread = t.unreadCount > 0;
	}

	/** Older events of one topic, from its history. */
	prepend(topicId, events, more) {
		for (const e of events) if (!this.seen.has(e.cursor)) this.hold(e);
		const list = this.events.get(topicId) ?? [];
		if (more && list.length) this.older.set(topicId, list[0].cursor);
		else this.older.delete(topicId);
	}
}

// ---- drawing ----

/**
 * The view's markup for a state.
 * @param {ChatState} s
 * @param {{ topic: string, pane: 'rail'|'main', now?: number, canHide: boolean, canHeadsDown: boolean, status: [string, string], error?: string, editing?: number|null, dialog?: { kind: 'new'|'rename', error?: string }|null, loadingOlder?: boolean }} o
 */
export function drawChat(s, o) {
	const now = o.now ?? Date.now();
	const people = new Map(s.people.map((p, i) => [p.id, { ...p, hue: i % 6 }]));
	const hue = (id) => people.get(id)?.hue ?? [...id].reduce((n, c) => n + c.charCodeAt(0), 0) % 6;
	const avatar = (a, op = {}) =>
		html`<span class="fct-av${op.size ? ` ${op.size}` : ''}${op.mate ? ' mate' : ''}" data-hue="${hue(a.id)}" aria-hidden="true">${op.mate ? icon('anchor', 14) : initials(a.name)}</span>`;
	const actorName = (a) => (a.mate ? `${first(a.name)}’s first mate` : a.id === s.me ? 'You' : a.name);
	const me = s.people.find((p) => p.id === s.me);
	const manager = s.fleet.role === 'owner' || s.fleet.role === 'admin';
	const current = s.topic(o.topic) ?? s.crewRoom();
	const around = s.people.filter((p) => p.presence !== 'away').length;

	// ---- the rail ----
	const badge = (t) => (t.unreadCount && t.id !== current?.id ? html`<span class="fct-badge" title="${t.unreadCount} unread">${t.unreadCount > 99 ? '99+' : t.unreadCount}</span>` : '');
	const row = (t) =>
		html`<a class="fct-ch${t.unreadCount && t.id !== current?.id ? ' unread' : ''}" href="?topic=${t.id}" data-topic="${t.id}"${t.id === current?.id ? raw(' aria-current="true"') : ''}>${
			t.kind === 'crew_room' ? html`<span class="ti">${icon('ship', 14)}</span>` : html`<span class="hash" aria-hidden="true">#</span>`
		}<span class="t">${t.kind === 'crew_room' ? 'Crew room' : t.title}</span>${badge(t)}</a>`;
	const archived = s.archived();
	const order = ['around', 'heads_down', 'away'];
	const crew = [...s.people].sort((a, b) => (a.id === s.me ? -1 : b.id === s.me ? 1 : order.indexOf(a.presence) - order.indexOf(b.presence) || a.name.localeCompare(b.name)));
	const person = (p) => html`<div class="fct-person${p.presence === 'away' ? ' off' : ''}" data-person="${p.id}" data-presence="${p.presence}">
			<span class="fct-avw">${avatar(p, { size: 'sm' })}<span class="fct-pres ${p.presence}"><span class="sr-only">${PRESENCE[p.presence]}</span></span></span>
			<span class="nm">${p.id === s.me ? `${p.name} (you)` : p.name}</span>
			<span class="st">${PRESENCE[p.presence]} · ${ROLE[p.role] ?? p.role}</span>
		</div>
		<div class="fct-mate${p.mateAboard ? '' : ' none'}" data-mate="${p.id}">${p.mateAboard ? avatar(p, { mate: true, size: 'xs' }) : icon('anchor', 12)}<span>${p.mateAboard ? `${first(p.name)}’s first mate` : 'No first mate aboard'}</span><span class="mdot${p.mateAboard ? ' on' : ''}"></span></div>`;
	const rail = html`<nav class="fct-rail" aria-label="Channels and crew">
		<div class="fct-railscroll">
			<div class="fct-fleet"><p class="fct-label">Crew chat</p><strong>${s.fleet.name}</strong><span class="fct-live" data-live-status data-state="${o.status[0]}">${o.status[1]}</span></div>
			<section class="fct-sect" data-section="channels"><header><p class="fct-label">Channels</p><button type="button" class="fct-iconbtn" data-act="new-channel" title="New channel" aria-label="New channel">${icon('plus', 14)}</button></header>${s.chats().map(row)}</section>
			${archived.length ? html`<details class="fct-sect fct-archived" data-section="archived"${archived.some((t) => t.id === current?.id) ? raw(' open') : ''}><summary><p class="fct-label">Archived · ${archived.length}</p>${icon('down', 13)}</summary>${archived.map(row)}</details>` : ''}
			<section class="fct-sect" data-section="crew"><header><p class="fct-label">Crew · ${around} around</p></header>${crew.map(person)}</section>
			<p class="fct-privacy">The fleet sees who is in it and what is posted here, <b>never what you or your first mate are running.</b></p>
		</div>
		${me
			? html`<div class="fct-railfoot"><span class="fct-avw">${avatar(me, { size: 'sm' })}<span class="fct-pres ${me.presence}"></span></span><div class="who-me"><b>${me.name}</b><span>${PRESENCE[me.presence]} · ${ROLE[me.role] ?? me.role}</span></div>${
					o.canHeadsDown
						? html`<button type="button" class="fct-hd" data-act="heads-down" aria-pressed="${me.presence === 'heads_down' ? 'true' : 'false'}" title="${me.presence === 'heads_down' ? 'The fleet sees you as busy. Turn it off when you’re back.' : 'Heads down: show the fleet you’re busy'}">${icon('moon', 13)}<span class="sw"></span></button>`
						: ''
				}</div>`
			: ''}
	</nav>`;

	// ---- the conversation ----
	if (!current) return html`<div class="fct" data-fleet-chat data-pane="rail">${rail}<section class="fct-main"><p class="fct-empty">Nothing to show yet.</p></section></div>`;
	const open = current.state === 'open';
	const isChannel = current.kind === 'channel';
	const title = isChannel ? html`<span class="hash">#</span>${current.title}` : html`Crew <em>room</em>`;
	const sub = isChannel
		? current.purpose || (open ? 'No purpose set yet.' : '')
		: `Open talk for the whole fleet · ${s.people.length} aboard · ${s.people.filter((p) => p.mateAboard).length} first mates aboard`;
	const head = html`<header class="fct-head">
		<button type="button" class="fct-iconbtn fct-back" data-act="rail" aria-label="Channels">${icon('back', 16)}</button>
		<div class="ttl"><h1>${title}</h1><div class="sub">${!open ? html`<span class="fct-pill">${icon('archive', 11)} Archived</span> ` : ''}${sub}</div></div>
		${isChannel
			? html`<div class="acts">${open ? html`<button type="button" class="fct-btn" data-act="rename">${icon('pencil', 13)} Rename</button>` : ''}<button type="button" class="fct-btn" data-act="${open ? 'archive' : 'unarchive'}">${icon('archive', 13)} ${open ? 'Archive' : 'Bring back'}</button></div>`
			: ''}
	</header>`;

	const events = s.events.get(current.id) ?? [];
	const lines = [];
	let day = '';
	let prev = null;
	let unreadShown = false;
	for (const e of events) {
		const d = dayLabel(e.at, now);
		if (d !== day) {
			lines.push(html`<div class="fct-day" role="separator">${d}</div>`);
			day = d;
			prev = null;
		}
		if (!unreadShown && current.read > 0 && e.cursor > current.read && counts(e, s.me)) {
			unreadShown = true;
			lines.push(html`<div class="fct-new" role="separator">New</div>`);
			prev = null;
		}
		const line = message(e, prev);
		if (line) {
			lines.push(line);
			prev = e;
		}
	}
	function message(e, p) {
		const a = e.actor;
		const who = a ? (a.id === s.me && !a.mate ? 'You' : a.mate ? `${first(a.name)}’s first mate` : first(a.name)) : 'Someone';
		if (e.kind === 'topic.opened') return isChannel ? html`<div class="fct-evt"><span class="fct-ic">${icon('hash', 12)}</span><span><b>${who}</b> made #${str(e.body.title)}</span><time>${clock(e.at)}</time></div>` : '';
		if (e.kind === 'topic.renamed') {
			const from = e.body.from ?? {};
			const what = str(from.title) !== str(e.body.title) ? html`renamed #${str(from.title)} to <b>#${str(e.body.title)}</b>` : html`set the purpose: ${str(e.body.purpose) || 'none'}`;
			return html`<div class="fct-evt"><span class="fct-ic">${icon('pencil', 12)}</span><span><b>${who}</b> ${what}</span><time>${clock(e.at)}</time></div>`;
		}
		if (e.kind === 'topic.state') return html`<div class="fct-evt"><span class="fct-ic">${icon('archive', 12)}</span><span><b>${who}</b> ${e.body.state === 'archived' ? 'archived this channel' : 'brought this channel back'}</span><time>${clock(e.at)}</time></div>`;
		if (e.kind === 'member.joined' || e.kind === 'member.left') {
			const left = e.kind === 'member.left';
			return html`<div class="fct-evt"><span class="fct-ic ${left ? 'leave' : 'join'}">${icon(left ? 'leave' : 'join', 12)}</span><span><b>${a ? a.name : 'Someone'}</b> ${left ? (e.body.removed ? 'was removed from the fleet' : 'left the fleet') : 'joined the fleet'}</span><time>${clock(e.at)}</time></div>`;
		}
		if (e.kind !== 'post' || !a) return '';
		if (e.deleted || e.hidden) return html`<div class="fct-evt gone" data-cursor="${e.cursor}"><span class="fct-ic">${icon(e.deleted ? 'trash' : 'eyeoff', 12)}</span><span>${e.deleted ? 'Message deleted' : 'A message was hidden by a fleet owner or admin'}</span><time>${clock(e.at)}</time></div>`;
		const cont = p && p.kind === 'post' && !p.deleted && !p.hidden && p.actor?.id === a.id && p.actor?.mate === a.mate && e.at - p.at < GROUP_MS;
		const mine = a.id === s.me;
		const editing = o.editing === e.cursor;
		const tools =
			open && !editing && (mine || (manager && o.canHide))
				? html`<div class="fct-tools">${mine ? html`<button type="button" data-edit="${e.cursor}" title="Change this message">${icon('pencil', 13)} Edit</button><button type="button" data-delete="${e.cursor}" title="Delete this message">${icon('trash', 13)} Delete</button>` : ''}${
						!mine && manager && o.canHide ? html`<button type="button" data-hide="${e.cursor}" title="Hide this message from the whole fleet">${icon('eyeoff', 13)} Hide</button>` : ''
					}</div>`
				: '';
		const body = editing
			? html`<form class="fct-edit" data-edit-form="${e.cursor}"><label class="sr-only" for="fct-edit-${e.cursor}">Change the message</label><textarea id="fct-edit-${e.cursor}" name="text" rows="2" maxlength="4000" required>${str(e.body.text)}</textarea><div class="row"><span class="hint">Enter saves · Esc cancels</span><button type="button" class="fct-btn" data-act="cancel-edit">Cancel</button><button type="submit" class="fct-send sm">Save</button></div></form>`
			: html`<p>${fmt(e.body.text)}${e.body.edited ? html` <span class="fct-edited" title="Changed at ${clock(e.body.edited)}">(edited)</span>` : ''}</p>`;
		return html`<article class="fct-msg${a.mate ? ' mate' : ''}${cont ? ' cont' : ''}" data-cursor="${e.cursor}">${cont ? html`<time class="fct-gutter">${clock(e.at)}</time>` : avatar(a, { mate: a.mate })}${
			cont ? '' : html`<div class="fct-who"><b>${actorName(a)}</b>${a.mate ? html`<span class="fct-mate-tag">${icon('anchor', 11)} first mate</span>` : ''}<time>${clock(e.at)}</time></div>`
		}<div class="fct-body">${body}</div>${tools}</article>`;
	}
	const older = s.older.has(current.id) ? html`<div class="fct-older"><button type="button" class="fct-btn" data-act="older"${o.loadingOlder ? raw(' disabled') : ''}>${o.loadingOlder ? 'Loading…' : 'Load earlier messages'}</button></div>` : '';
	const intro = isChannel
		? html`<div class="fct-intro"><h2>#${current.title}</h2><p>${current.purpose || 'A channel for the whole fleet.'} Everyone in ${s.fleet.name} can read and post here, with their first mates.</p></div>`
		: html`<div class="fct-intro"><h2>Crew <em>room</em></h2><p>Open talk for the whole of ${s.fleet.name}: people and their first mates.</p></div>`;
	const feed = html`<div class="fct-feed" data-feed data-current="${current.id}" aria-live="polite">${older || intro}${lines.length ? lines : html`<p class="fct-empty">Nothing said here yet. Say hello.</p>`}</div>`;
	const composer = open
		? html`<form class="fct-composer" data-composer data-topic="${current.id}">
			<label class="sr-only" for="fct-text">Message</label>
			<textarea id="fct-text" name="text" rows="1" maxlength="4000" placeholder="${isChannel ? `Message #${current.title}…` : 'Message the crew room…'}"></textarea>
			<div class="fct-ctools"><span class="hint">Enter to send · Shift+Enter for a new line</span><button type="submit" class="fct-send">${icon('send', 14)} Send</button></div>
			<p class="fct-cerr" data-composer-error${o.error ? '' : raw(' hidden')}>${o.error ?? ''}</p>
		</form>`
		: html`<p class="fct-readonly">${icon('archive', 14)} This channel is archived: read it here, or bring it back to talk in it.${o.error ? html` <span class="fct-cerr">${o.error}</span>` : ''}</p>`;

	// ---- a channel made or renamed ----
	let dialog = '';
	if (o.dialog) {
		const renaming = o.dialog.kind === 'rename' && isChannel;
		dialog = html`<div class="fct-scrim" data-act="close-dialog"></div><div class="fct-dialog" role="dialog" aria-modal="true" aria-labelledby="fct-dlg-title">
			<h2 id="fct-dlg-title">${renaming ? html`Rename <em>#${current.title}</em>` : html`New <em>channel</em>`}</h2>
			<form data-channel-form="${renaming ? 'rename' : 'new'}">
				<label>Name<span class="fct-namebox"><span class="hash">#</span><input name="name" required maxlength="41" autocomplete="off" spellcheck="false" placeholder="e.g. incidents" value="${renaming ? current.title : ''}"></span></label>
				<p class="hint">Lower case letters, digits and dashes. Everyone in the fleet can read and post in it.</p>
				<label>What it’s for <span class="hint">(optional)</span><input name="purpose" maxlength="200" autocomplete="off" value="${renaming ? current.purpose ?? '' : ''}"></label>
				${o.dialog.error ? html`<p class="fct-cerr">${o.dialog.error}</p>` : ''}
				<div class="actions"><button type="button" class="fct-btn" data-act="close-dialog">Cancel</button><button type="submit" class="fct-send">${renaming ? 'Save' : 'Create channel'}</button></div>
			</form>
		</div>`;
	}

	return html`<div class="fct" data-fleet-chat data-pane="${o.pane}">${rail}<section class="fct-main" aria-label="${isChannel ? `#${current.title}` : 'Crew room'}">${head}${feed}${composer}</section>${dialog}</div>`;
}

// ---- the element ----

const clientId = () => `fct-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** Links fleet-chat.css from beside this script, unless the page has a stylesheet of that name already. */
function linkStyles() {
	if (document.querySelector('link[rel="stylesheet"][href*="fleet-chat.css"]')) return;
	const link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = new URL('./fleet-chat.css', import.meta.url).href;
	document.head.append(link);
}
/** Outside a browser (a test importing the drawing), there is no HTMLElement to extend. */
const Element = typeof HTMLElement === 'undefined' ? class {} : HTMLElement;

export class FleetChat extends Element {
	constructor() {
		super();
		/** @type {FleetChatTransport|null} */
		this._t = null;
		this._data = null;
		/** @type {ChatState|null} */
		this.state = null;
		this.current = '';
		this.pane = 'main';
		this.status = ['off', 'Connecting…'];
		this.error = '';
		this.editing = null;
		this.dialog = null;
		this.loadingOlder = false;
		this.drafts = new Map();
		this.stop = null;
		this.started = null;
		this.frame = 0;
		this.resyncAt = 0;
		this.onClick = (ev) => this.click(ev);
		this.onSubmit = (ev) => void this.submit(ev);
		this.onKey = (ev) => this.key(ev);
		this.onInput = (ev) => this.input(ev);
		this.onVisible = () => {
			this.readCurrent();
			this.title();
		};
		this.onPop = () => {
			const topic = new URL(location.href).searchParams.get('topic') ?? '';
			this.current = topic;
			this.pane = topic ? 'main' : this.pane;
			this.editing = null;
			this.readCurrent();
			this.draw(true);
		};
	}

	/** @param {FleetChatTransport} t */
	set transport(t) {
		if (t === this._t) return;
		this.halt();
		this._t = t;
		if (this.isConnected && t) this.start();
	}
	get transport() {
		return this._t;
	}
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
		this.addEventListener('input', this.onInput);
		document.addEventListener('visibilitychange', this.onVisible);
		if (this.hasAttribute('sync-url')) window.addEventListener('popstate', this.onPop);
		if (!this.current) {
			this.current = this.dataset.topic ?? '';
			this.pane = this.dataset.picked === 'false' && matchMedia('(max-width: 760px)').matches ? 'rail' : 'main';
		}
		if (!this._t && this.dataset.base) this._t = fleetyardChatTransport({ base: this.dataset.base, me: this.dataset.me ?? '' });
		if (this._t) this.start();
	}

	disconnectedCallback() {
		this.removeEventListener('click', this.onClick);
		this.removeEventListener('submit', this.onSubmit);
		this.removeEventListener('keydown', this.onKey);
		this.removeEventListener('input', this.onInput);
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
				this.state = new ChatState(snap, t.me || snap.me || '');
				this.readCurrent();
				this.draw(true);
				this.stop = t.subscribe(this.state.cursor, (m) => this.hear(m));
				// Day dividers move on at midnight.
				this.clock = setInterval(() => this.draw(), 60_000);
			} catch (err) {
				this.say('off', 'Not live');
				this.started = null;
				console.error('fleet-chat:', err);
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
			const r = s.apply(e);
			if (r === 'applied') moved = true;
			else if (r === 'unknown') unknown = true;
		}
		// A message in a conversation this view never heard of: start again from a snapshot.
		if (unknown) return void this.resync();
		if (!moved) return;
		this.readCurrent();
		this.draw();
	}

	reset(snap) {
		this.state = new ChatState(snap, this._t?.me || snap.me || this.state?.me || '');
		this.readCurrent();
		this.draw();
	}

	async resync() {
		// One at a time, and not more than every few seconds.
		if (this.resyncing || Date.now() - this.resyncAt < 3000) return;
		this.resyncing = true;
		this.resyncAt = Date.now();
		try {
			this.reset(await this._t.snapshot());
		} catch {
			// The next event or reconnect tries again.
		} finally {
			this.resyncing = false;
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
		return s && (s.topic(this.current) ?? s.crewRoom());
	}

	/** Opening a conversation reads it, while the view is in front of the person. */
	readCurrent() {
		const t = this.currentTopic();
		if (!t || !t.unreadCount || document.visibilityState === 'hidden' || this.pane === 'rail') {
			this.unreadChanged();
			return;
		}
		const cursor = t.lastCursor;
		this.state.read(t.id, cursor);
		this.unreadChanged();
		clearTimeout(this.readTimer);
		this.readTimer = setTimeout(() => void this._t?.markRead(t.id, cursor).catch(() => {}), 300);
	}

	unreadChanged() {
		const n = this.state ? this.state.unread() : 0;
		if (n === this.lastUnread) return;
		this.lastUnread = n;
		this.dispatchEvent(new CustomEvent('fleet-chat:unread', { detail: { count: n }, bubbles: true }));
	}

	open(topicId) {
		this.keepDraft();
		this.current = topicId;
		this.pane = 'main';
		this.error = '';
		this.editing = null;
		if (this.hasAttribute('sync-url')) {
			const url = new URL(location.href);
			url.searchParams.set('topic', topicId);
			history.pushState(null, '', url);
		}
		this.readCurrent();
		this.draw(true);
		this.querySelector('[data-composer] textarea')?.focus({ preventScroll: true });
		this.dispatchEvent(new CustomEvent('fleet-chat:topic', { detail: { topic: topicId }, bubbles: true }));
	}

	keepDraft() {
		const box = this.querySelector('[data-composer] textarea');
		if (box) this.drafts.set(box.form.dataset.topic, box.value);
	}

	click(ev) {
		const el = ev.target.closest?.('a[data-topic], button[data-act], div[data-act], button[data-edit], button[data-delete], button[data-hide]');
		if (!el || !this.contains(el) || !this.state) return;
		if (el.matches('a[data-topic]')) {
			if (ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button) return;
			ev.preventDefault();
			return this.open(el.dataset.topic);
		}
		if (el.dataset.edit) {
			this.editing = Number(el.dataset.edit);
			this.draw(true);
			const box = this.querySelector('[data-edit-form] textarea');
			if (box) {
				box.focus();
				box.setSelectionRange(box.value.length, box.value.length);
			}
			return;
		}
		if (el.dataset.delete) return void this.removePost(Number(el.dataset.delete));
		if (el.dataset.hide) return void this.hidePost(Number(el.dataset.hide));
		const act = el.dataset.act;
		if (act === 'new-channel' || act === 'rename') {
			this.dialog = { kind: act === 'rename' ? 'rename' : 'new' };
			this.draw(true);
			this.querySelector('[data-channel-form] input[name=name]')?.focus();
		} else if (act === 'close-dialog') {
			this.dialog = null;
			this.draw(true);
		} else if (act === 'cancel-edit') {
			this.editing = null;
			this.draw(true);
		} else if (act === 'archive' || act === 'unarchive') void this.archive(act === 'archive');
		else if (act === 'older') void this.older();
		else if (act === 'rail') {
			this.keepDraft();
			this.pane = 'rail';
			this.draw(true);
		} else if (act === 'heads-down') void this.headsDown();
	}

	key(ev) {
		const box = ev.target;
		if (!(box instanceof HTMLTextAreaElement)) {
			if (ev.key === 'Escape' && this.dialog) {
				this.dialog = null;
				this.draw(true);
			}
			return;
		}
		if (ev.key === 'Escape') {
			if (box.closest('[data-edit-form]')) {
				this.editing = null;
				this.draw(true);
			}
			return;
		}
		// Enter sends (or saves an edit); Shift+Enter is a new line, and so is Enter mid-composition.
		if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) {
			ev.preventDefault();
			box.form?.requestSubmit();
		}
	}

	input(ev) {
		const box = ev.target;
		if (!(box instanceof HTMLTextAreaElement)) return;
		box.style.height = 'auto';
		box.style.height = `${Math.min(box.scrollHeight, 180)}px`;
	}

	async submit(ev) {
		const form = ev.target;
		if (!this.state || !this._t) return;
		ev.preventDefault();
		const button = form.querySelector('button[type=submit]');
		if (form.matches('[data-composer]')) {
			const box = form.querySelector('textarea');
			const text = box.value.trim();
			if (!text) return;
			button.disabled = true;
			const topic = form.dataset.topic;
			const room = this.state.topic(topic)?.kind === 'crew_room';
			try {
				const r = await this._t.post({ text, ...(room ? {} : { topic }), clientId: clientId() });
				const now = this.querySelector('[data-composer] textarea');
				if (now && now.value.trim() === text) {
					now.value = '';
					now.style.height = '';
				}
				this.drafts.delete(topic);
				this.error = '';
				if (r?.event) this.land([r.event]);
				this.draw();
			} catch (err) {
				this.error = err?.message || 'That didn’t post. Try again.';
				this.draw();
			} finally {
				const b = this.querySelector('[data-composer] button[type=submit]');
				if (b) b.disabled = false;
			}
		} else if (form.matches('[data-edit-form]')) {
			const cursor = Number(form.dataset.editForm);
			const text = form.elements.text.value.trim();
			if (!text) return void this.removePost(cursor);
			button.disabled = true;
			try {
				const r = await this._t.editPost(cursor, text);
				this.editing = null;
				this.error = '';
				if (r?.event) this.land([r.event]);
				this.draw(true);
			} catch (err) {
				button.disabled = false;
				this.error = err?.message || 'That message wasn’t changed. Try again.';
				this.draw();
			}
		} else if (form.matches('[data-channel-form]')) {
			const name = form.elements.name.value;
			const purpose = form.elements.purpose.value;
			button.disabled = true;
			try {
				if (form.dataset.channelForm === 'rename') {
					const t = this.currentTopic();
					const r = await this._t.renameChannel(t.id, { name, purpose });
					if (r?.event) this.land([r.event]);
					this.dialog = null;
					this.draw(true);
				} else {
					const r = await this._t.createChannel({ name, purpose, clientId: clientId() });
					if (r?.event) this.land([r.event]);
					this.dialog = null;
					if (r?.topic) this.open(r.topic.id);
				}
			} catch (err) {
				this.dialog = { ...this.dialog, error: err?.message || 'That didn’t go through. Try again.' };
				this.draw(true);
				const input = this.querySelector('[data-channel-form] input[name=name]');
				if (input) {
					input.value = name;
					this.querySelector('[data-channel-form] input[name=purpose]').value = purpose;
					input.focus();
				}
			}
		}
	}

	async removePost(cursor) {
		if (!window.confirm('Delete this message? The fleet will see that a message was deleted, but not what it said.')) return;
		try {
			const r = await this._t.deletePost(cursor);
			this.editing = null;
			this.error = '';
			if (r?.event) this.land([r.event]);
			this.draw(true);
		} catch (err) {
			this.error = err?.message || 'That message wasn’t deleted. Try again.';
			this.draw();
		}
	}

	async hidePost(cursor) {
		if (!this._t.hidePost || !window.confirm('Hide this message from the whole fleet? Nobody will see its text again.')) return;
		try {
			const r = await this._t.hidePost(cursor);
			this.error = '';
			if (r?.event) this.land([r.event]);
		} catch (err) {
			this.error = err?.message || 'That message wasn’t hidden. Try again.';
			this.draw();
		}
	}

	async archive(archived) {
		const t = this.currentTopic();
		if (!t || t.kind !== 'channel') return;
		if (archived && !window.confirm(`Archive #${t.title}? It stays readable, and anyone can bring it back.`)) return;
		try {
			const r = await this._t.archiveChannel(t.id, archived);
			this.error = '';
			if (r?.event) this.land([r.event]);
			this.draw(true);
		} catch (err) {
			this.error = err?.message || 'That didn’t go through. Try again.';
			this.draw();
		}
	}

	async older() {
		const t = this.currentTopic();
		const before = t && this.state.older.get(t.id);
		if (!before || this.loadingOlder) return;
		this.loadingOlder = true;
		this.draw(true);
		const feed = this.querySelector('[data-feed]');
		const fromEnd = feed ? feed.scrollHeight - feed.scrollTop : 0;
		try {
			const r = await this._t.history(t.id, before);
			this.state.prepend(t.id, r.events ?? [], !!r.more);
		} catch (err) {
			this.error = err?.message || 'Earlier messages didn’t load. Try again.';
		} finally {
			this.loadingOlder = false;
			this.paint({ keepFromEnd: fromEnd });
		}
	}

	async headsDown() {
		const me = this.state.people.find((p) => p.id === this.state.me);
		if (!this._t.headsDown || !me) return;
		try {
			const r = await this._t.headsDown(me.presence !== 'heads_down');
			if (r?.people) this.state.people = r.people;
		} finally {
			this.draw();
		}
	}

	/** Unread messages in the tab's title while it is in the background, unless heads down (`title-unread`). */
	title() {
		if (!this.hasAttribute('title-unread') || !this.state) return;
		if (!this.baseTitle) this.baseTitle = document.title;
		const n = this.state.unread();
		const me = this.state.people.find((p) => p.id === this.state.me);
		document.title = n && document.hidden && me?.presence !== 'heads_down' ? `(${n}) ${this.baseTitle}` : this.baseTitle;
	}

	/** Redraws on the next frame (or now), keeping what is being typed and where the conversation was scrolled. */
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

	paint(opts = {}) {
		const box = this.querySelector('[data-composer] textarea');
		const draft = box ? { value: box.value, focused: document.activeElement === box, start: box.selectionStart, end: box.selectionEnd, topic: box.form.dataset.topic } : null;
		if (draft) this.drafts.set(draft.topic, draft.value);
		const editBox = this.querySelector('[data-edit-form] textarea');
		const editDraft = editBox ? { cursor: editBox.form.dataset.editForm, value: editBox.value, focused: document.activeElement === editBox } : null;
		const feed = this.querySelector('[data-feed]');
		const same = feed && feed.dataset.current === this.currentTopic()?.id;
		const atEnd = !feed || !same || feed.scrollHeight - feed.scrollTop - feed.clientHeight < 60;
		const scrolled = feed ? feed.scrollTop : 0;
		const rail = this.querySelector('.fct-railscroll');
		const railTop = rail ? rail.scrollTop : 0;
		const t = this._t ?? {};
		this.innerHTML = drawChat(this.state, {
			topic: this.current,
			pane: this.pane,
			canHide: typeof t.hidePost === 'function',
			canHeadsDown: typeof t.headsDown === 'function',
			status: this.status,
			error: this.error || undefined,
			editing: this.editing,
			dialog: this.dialog,
			loadingOlder: this.loadingOlder
		}).value;
		const nbox = this.querySelector('[data-composer] textarea');
		if (nbox) {
			const kept = this.drafts.get(nbox.form.dataset.topic);
			if (kept) {
				nbox.value = kept;
				nbox.style.height = `${Math.min(nbox.scrollHeight, 180)}px`;
			}
			if (draft && draft.focused && draft.topic === nbox.form.dataset.topic) {
				nbox.focus({ preventScroll: true });
				nbox.setSelectionRange(draft.start, draft.end);
			}
		}
		const nedit = this.querySelector('[data-edit-form] textarea');
		if (nedit && editDraft && editDraft.cursor === nedit.form.dataset.editForm) {
			nedit.value = editDraft.value;
			if (editDraft.focused) nedit.focus({ preventScroll: true });
		}
		const nfeed = this.querySelector('[data-feed]');
		if (nfeed) {
			if (opts.keepFromEnd) nfeed.scrollTop = nfeed.scrollHeight - opts.keepFromEnd;
			else nfeed.scrollTop = atEnd ? nfeed.scrollHeight : scrolled;
		}
		const nrail = this.querySelector('.fct-railscroll');
		if (nrail) nrail.scrollTop = railTop;
		this.title();
		this.unreadChanged();
	}
}

// ---- Fleetyard's transport: a session fetch and the fleet's live socket ----

/**
 * The transport on fleetyard.io: JSON from the fleet's own page routes with the session cookie, and its
 * live socket (`<base>/comms/live?after=<cursor>`), which catches up from a cursor and then sends each
 * event once. A dropped socket comes back with backoff and jitter from the last cursor it saw; a silent
 * one counts as dropped.
 * @param {{ base: string, me: string }} o
 * @returns {FleetChatTransport}
 */
export function fleetyardChatTransport(o) {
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
	const q = encodeURIComponent;
	return {
		me: o.me,
		snapshot: () => get('/comms/snapshot'),
		since: (cursor) => get(`/comms?after=${q(cursor)}`),
		history: (topic, before) => get(`/comms/history?topic=${q(topic)}&before=${q(before)}`),
		post: (p) => send('/comms', p),
		markRead: (topic, cursor) => send('/comms/read', { topic, cursor }),
		createChannel: (c) => send('/comms/channels', c),
		renameChannel: (topic, c) => send(`/comms/${q(topic)}/rename`, c),
		archiveChannel: (topic, archived) => send(`/comms/${q(topic)}/archive`, { archived }),
		editPost: (cursor, text) => send('/comms/edit', { cursor, text }),
		deletePost: (cursor) => send('/comms/delete', { cursor }),
		hidePost: (cursor) => send('/comms/hide', { cursor }),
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

if (typeof customElements !== 'undefined' && !customElements.get('fleet-chat')) customElements.define('fleet-chat', FleetChat);
