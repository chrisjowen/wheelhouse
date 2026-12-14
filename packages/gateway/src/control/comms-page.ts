// A fleet's comms on Fleetyard (docs/design.md, "Fleet comms"): the fleet's default page, the topics
// view Wheelhouse shows too. On the left, its conversations: the crew room, PRs asked to be reviewed,
// questions, what the fleet saved as knowledge, what merged, and the fleet's latest activity; on the
// right, the one open, with a box to post in it. Who is in the fleet shows whether each is around, away or
// heads down. A topic is opened by its link and posting is a plain form, so the page works without its
// script; with it, <fleet-comms> (static/fleet-comms.js, the element Wheelhouse vendors) takes the view
// over, listens on the fleet's live socket and applies what lands. It draws the same markup as this.
// Opening a topic reads it.
import type { Comms, CommsPerson } from '../comms/comms.js';
import { ago, esc, html, icon, initials, raw, type Html } from './html.js';

type Snapshot = Awaited<ReturnType<Comms['snapshot']>>;
type TopicView = Snapshot['topics'][number];
type EventView = Snapshot['events'][number];
type Actor = NonNullable<EventView['actor']>;

const PRESENCE: Record<string, string> = { around: 'Around', heads_down: 'Heads down', away: 'Away' };

const VERDICT: Record<string, { label: string; tone: string }> = {
	approve: { label: 'Approves', tone: 'approve' },
	comments: { label: 'Comments', tone: 'comments' },
	changes: { label: 'Changes requested', tone: 'changes' }
};

/** A message's text: escaped, with `code` kept. */
const fmt = (s: unknown): Html => raw(esc(s).replace(/`([^`\n]+)`/g, '<code>$1</code>'));
const first = (name: string) => name.split(/\s+/)[0] || name;
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

export function commsPage(opts: { snapshot: Snapshot; topic: string; picked: boolean; base: string; me: string; now?: number; start?: string }): Html {
	const { snapshot: s, base } = opts;
	const now = opts.now ?? Date.now();
	const people = new Map<string, CommsPerson & { hue: number }>(s.people.map((p, i) => [p.id, { ...p, hue: i % 6 }]));
	const hue = (id: string) => people.get(id)?.hue ?? [...id].reduce((n, c) => n + c.charCodeAt(0), 0) % 6;
	const byTopic = new Map<string, EventView[]>();
	for (const e of s.events) byTopic.set(e.topic, [...(byTopic.get(e.topic) ?? []), e]);
	const eventsOf = (t: TopicView) => byTopic.get(t.id) ?? [];
	const when = (at: number) => ago(at, now);

	const avatar = (a: { id: string; name: string }, o: { mate?: boolean; size?: 'sm' | 'xs' } = {}) =>
		html`<span class="fc-av${o.size ? ` ${o.size}` : ''}${o.mate ? ' mate' : ''}" data-hue="${hue(a.id)}" aria-hidden="true">${o.mate ? icon('anchor', 14) : initials(a.name)}</span>`;
	const actorName = (a: Actor) => (a.mate ? `${first(a.name)}’s first mate` : a.id === opts.me ? 'You' : a.name);
	const me = s.people.find((p) => p.id === opts.me);
	const headsDown = me?.presence === 'heads_down';
	const around = s.people.filter((p) => p.presence !== 'away').length;

	const room = s.topics.find((t) => t.kind === 'crew_room')!;
	const current = s.topics.find((t) => t.id === opts.topic) ?? room;
	const reviews = s.topics.filter((t) => t.kind === 'review');
	const open = reviews.filter((t) => t.state === 'open');
	const merged = reviews.filter((t) => t.state !== 'open');
	const questions = s.topics.filter((t) => t.kind === 'question');
	const knowledge = s.events.filter((e) => e.kind === 'knowledge.saved').reverse();
	const activity = s.events.filter((e) => e.kind === 'member.joined' || e.kind === 'member.left' || e.kind === 'review.requested' || (e.kind === 'topic.state' && e.body.state === 'merged') || e.kind === 'knowledge.saved').reverse().slice(0, 5);
	const topicTitle = (id: string) => s.topics.find((t) => t.id === id)?.title ?? '';

	/** Who has sent their first mate to a review, and what each said to their latest ask. */
	const reviewers = (t: TopicView) => {
		const out = new Map<string, { actor: Actor; verdict?: string }>();
		for (const e of eventsOf(t)) {
			if (!e.actor) continue;
			// Asking again after a verdict sends their first mate back to it.
			if (e.kind === 'review.asked') out.set(e.actor.id, { actor: e.actor });
			if (e.kind === 'review.verdict') out.set(e.actor.id, { actor: e.actor, verdict: str(e.body.verdict) });
		}
		return [...out.values()];
	};
	const lastPost = (t: TopicView) => eventsOf(t).filter((e) => (e.kind === 'post' && !e.hidden) || e.kind === 'review.verdict').at(-1);
	/** What a member.joined or member.left says they did. */
	const came = (e: EventView) => (e.kind === 'member.joined' ? 'joined the fleet' : e.body.removed ? 'was removed from the fleet' : 'left the fleet');
	// An owner or admin hides any post, where the host lets them.
	const canHide = s.fleet.role === 'owner' || s.fleet.role === 'admin';
	const snip = (e: EventView | undefined) => {
		if (!e?.actor) return '';
		const who = e.actor.mate ? `${first(e.actor.name)}’s first mate` : first(e.actor.name);
		return `${who}: ${e.kind === 'review.verdict' ? (VERDICT[str(e.body.verdict)]?.label ?? 'Reviewed') : str(e.body.text).replace(/`/g, '')}`;
	};
	const saved = (t: TopicView) => eventsOf(t).some((e) => e.kind === 'knowledge.saved');

	const row = (t: TopicView) => {
		const here = t.id === current.id;
		let ic = icon('chat', 15);
		let cls = 'talk';
		let sub: Html | string = snip(lastPost(t));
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
	const sect = (title: string, ic: Parameters<typeof icon>[0], items: TopicView[], empty: string, data: string, top: Html | string = '') =>
		html`<div class="fc-sect" data-section="${data}"><h2>${icon(ic, 14)} ${title} <span class="n">${items.length}</span></h2>${top}${items.length ? html`<ul class="fc-tlist">${items.map(row)}</ul>` : html`<p class="fc-empty">${empty}</p>`}</div>`;

	const activityLine = (e: EventView) => {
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

	const prCard = (t: TopicView) => {
		const pr = t.pr ?? {};
		const isOpen = t.state === 'open';
		const rs = reviewers(t);
		return html`<div class="fc-card fc-prcard${isOpen ? '' : ' merged'}" data-pr>
			<div class="t"><span class="fc-pricon">${icon(isOpen ? 'pr' : 'merge', 16)}</span>
				<div class="grow"><div class="ttl">${fmt(str(pr.title) || t.title)}</div>
				<div class="fc-meta"><span>${str(pr.repo)} #${num(pr.number)}</span><span><span class="add">+${num(pr.add)}</span> <span class="del">−${num(pr.del)}</span> · ${num(pr.files)} files</span>${isOpen ? html`<span class="fc-pill open">Review requested</span>` : html`<span class="fc-pill merged">${t.state === 'merged' ? 'Merged' : 'Closed'}</span>`}</div></div></div>
			${rs.length
				? html`<div class="fc-reviewers">${rs.map(
						(r) => html`<span class="fc-rv">${avatar(r.actor, { mate: true, size: 'xs' })}${first(r.actor.name)}’s first mate ${r.verdict ? html`<span class="fc-pill ${VERDICT[r.verdict]?.tone ?? 'muted'}">${VERDICT[r.verdict]?.label ?? r.verdict}</span>` : html`<span class="fc-pill working">Reviewing</span>`}</span>`
					)}</div>`
				: ''}
			${isOpen ? html`<div class="acts"><button type="button" class="fc-gbtn" disabled>${icon('anchor', 14)} Ask my first mate to review</button><span class="muted small">Your first mate is asked from Wheelhouse.</span></div>` : ''}
		</div>`;
	};

	const message = (e: EventView, q?: TopicView): Html | string => {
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
		if (e.kind === 'post.hidden' || !a) return '';
		if (e.hidden) return html`<div class="fc-evt" data-cursor="${e.cursor}" data-hidden><span class="fc-ic leave">${icon('eyeoff', 13)}</span><span>A message was hidden by a fleet owner or admin</span><time>${when(e.at)}</time></div>`;
		let body: Html;
		if (e.kind === 'review.verdict') {
			const v = VERDICT[str(e.body.verdict)];
			const notes = Array.isArray(e.body.notes) ? (e.body.notes as unknown[]).map(str).filter(Boolean).slice(0, 5) : [];
			body = html`<div class="fc-review"><div class="rt"><span class="fc-pill ${v?.tone ?? 'muted'}">${v?.label ?? 'Reviewed'}</span><span>${fmt(e.body.summary)}</span></div>${notes.length ? html`<ul>${notes.map((n) => html`<li>${fmt(n)}</li>`)}</ul>` : ''}</div>`;
		} else {
			// On an open question, whoever asked, whoever answered, or an owner or admin saves a reply as knowledge.
			const save = !!q && q.state === 'open' && (!!e.body.answer || a.id !== q.createdBy) && (opts.me === q.createdBy || opts.me === a.id || s.fleet.role === 'owner' || s.fleet.role === 'admin');
			const foot = q && (e.body.answer || save)
				? html`<div class="fc-foot">${e.body.answer ? html`<span class="fc-pill q">${icon('check', 12)} Answer</span>` : ''}${save ? html`<form method="post" action="${base}/comms/${q.id}/knowledge" data-save-knowledge><input type="hidden" name="answer" value="${e.cursor}"><button type="submit" class="fc-gbtn sm">${icon('book', 12)} Save as knowledge</button></form>` : ''}</div>`
				: '';
			body = html`<p>${fmt(e.body.text)}</p>${foot}`;
		}
		return html`<article class="fc-msg${a.mate ? ' mate' : ''}" data-cursor="${e.cursor}">${avatar(a, { mate: a.mate })}<div class="fc-who"><b>${actorName(a)}</b>${a.mate ? html`<span class="fc-mate-tag">${icon('anchor', 11)} first mate</span>` : ''}<time>${when(e.at)}</time>${canHide && e.kind === 'post' ? html`<form class="fc-hideform" method="post" action="${base}/comms/hide" data-hide-post><input type="hidden" name="cursor" value="${e.cursor}"><button type="submit" class="fc-hide" title="Hide this message from the whole fleet">${icon('eyeoff', 12)} Hide</button></form>` : ''}</div><div class="fc-body">${body}</div></article>`;
	};

	const kcard = (e: EventView) =>
		html`<div class="fc-card fc-kcard"><div class="kt">${fmt(e.body.title)}</div><div class="ks">${icon('book', 12)} Saved as fleet knowledge${e.body.from ? ` · ${str(e.body.from)}` : ''}</div></div>`;

	const back = html`<a class="fc-back" href="${base}" data-topics>${icon('back', 14)} All topics</a>`;
	let head: Html;
	const evs = eventsOf(current);
	if (current.kind === 'review') {
		const by = people.get(current.createdBy ?? '');
		head = html`<div class="fc-tophead">${back}<div class="tm">${by ? avatar(by, { size: 'xs' }) : ''}<span>${by ? (by.id === opts.me ? 'You' : by.name) : 'Someone'} opened this PR and asked the fleet for review · ${when(current.createdAt)}</span></div>${prCard(current)}</div>`;
	} else if (current.kind === 'question') {
		const by = people.get(current.createdBy ?? '');
		const k = evs.find((e) => e.kind === 'knowledge.saved');
		head = html`<div class="fc-tophead">${back}${k ? html`<span class="fc-pill q">${icon('book', 12)} Answered, saved as knowledge</span>` : html`<span class="fc-pill q">${icon('question', 12)} Question</span>`}<h2>${fmt(current.title)}</h2><div class="tm">${by ? avatar(by, { size: 'xs' }) : ''}<span>Asked by ${by ? (by.id === opts.me ? 'you' : by.name) : 'someone'} · ${when(current.createdAt)}</span></div>${k ? kcard(k) : ''}</div>`;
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
				<p class="fc-cerr" data-composer-error hidden></p>
			</form>`
			: html`<p class="fc-readonly">${icon('check', 14)} This topic is ${current.state}. Talk in the <a href="${base}" data-topic="${room.id}">crew room</a>.</p>`;
	const lines = evs.map((e) => message(e, current.kind === 'question' ? current : undefined)).filter((m) => m !== '');
	const body = lines.length
		? lines
		: html`<p class="fc-empty pad">${current.kind === 'question' ? 'No answers yet.' : current.kind === 'review' ? 'No one has picked this up yet.' : 'Nothing said here yet.'}</p>`;

	const view = html`<div class="fc" data-fleet-comms data-pane="${opts.picked ? 'topic' : 'list'}" data-cursor="${s.cursor}"${headsDown ? raw(' data-heads-down') : ''}>
		<header class="fc-head">
			<div class="fc-title"><p class="mono-label">Fleet · /${s.fleet.slug}</p><h1>${fleetTitle(s.fleet.name)}</h1>
				<p class="fc-sub">${s.people.length} crew · <span data-around>${around} around now</span> · only what’s posted here is shared <span class="fc-live" data-live-status data-state="off">Connecting…</span></p></div>
			<div class="fc-crew" aria-label="Who is in the fleet" data-crew>${s.people.map(
				(p) =>
					html`<span class="fc-cm${p.presence === 'away' ? ' off' : ''}" title="${p.name} · ${p.role} · ${PRESENCE[p.presence]}${p.mateAboard ? ' · first mate aboard' : ''}" data-person="${p.id}" data-presence="${p.presence}"><span class="fc-avw">${avatar(p)}<span class="fc-pres ${p.presence}"><span class="sr-only">${PRESENCE[p.presence]}</span></span></span><span>${p.id === opts.me ? 'You' : first(p.name)}</span></span>`
			)}</div>
			<span class="fc-grow"></span>
			<form method="post" action="${base}/comms/heads-down" data-heads-down-form>
				<input type="hidden" name="on" value="${headsDown ? '0' : '1'}"><input type="hidden" name="topic" value="${opts.picked ? current.id : ''}">
				<button type="submit" class="fc-hd" aria-pressed="${headsDown ? 'true' : 'false'}" title="${headsDown ? 'The fleet sees you as busy. Turn it off when you’re back.' : 'Show the fleet you’re busy, for up to 12 hours.'}"><span class="sw"></span>${icon('moon', 14)} Heads down</button>
			</form>
			${opts.start ? html`<a class="fc-link" href="${opts.start}" data-getting-started-link>Getting started</a>` : ''}
		</header>
		${headsDown ? html`<div class="fc-held" data-held>${icon('moon', 16)}<span class="grow"><b>Heads down.</b> The fleet sees you as busy. Unread dots still collect in the list; nothing pings you.</span></div>` : ''}
		<div class="fc-b">
			<aside class="fc-inbox" aria-label="Topics">
				<div class="fc-sect" data-section="crew"><ul class="fc-tlist">${row(room)}</ul></div>
				${sect('Review requests', 'pr', open, 'No open review requests. When someone asks the fleet to review a PR, it lands here.', 'reviews')}
				${sect('Questions', 'question', questions, 'No questions yet. Ask one: whoever knows answers, and the answer can be saved as the fleet’s knowledge.', 'questions', html`<form class="fc-ask" method="post" action="${base}/comms/questions" data-ask-form><label class="sr-only" for="fc-ask">Ask the fleet a question</label><input id="fc-ask" name="title" maxlength="200" required autocomplete="off" placeholder="Ask the fleet a question…"><button type="submit" class="fc-gbtn">${icon('question', 14)} Ask</button></form>`)}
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
	return html`<fleet-comms data-base="${base}" data-me="${opts.me}" data-topic="${opts.picked ? current.id : ''}" data-picked="${opts.picked ? 'true' : 'false'}"${opts.start ? html` data-start="${opts.start}"` : ''} sync-url title-unread>${view}</fleet-comms>
	<script type="module" src="/static/fleet-comms.js"></script>`;
}

/** A fleet's name as a title: its last word in the accent. */
function fleetTitle(name: string): Html {
	const i = name.lastIndexOf(' ');
	return i > 0 ? html`${name.slice(0, i)} <em>${name.slice(i + 1)}</em>` : html`<em>${name}</em>`;
}
