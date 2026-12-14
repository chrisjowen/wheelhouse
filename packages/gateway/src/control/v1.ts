// Fleetyard v1's pages (docs/design.md, "Fleetyard v1"): Account, with your computer's connection to
// the Gateway and your details; Fleets, with invites waiting for you and your fleets as cards; a fleet,
// with its Overview, Activity, Members and Settings; and Admin's feature switches. Connecting starts in
// Wheelhouse, never here: Fleetyard finds out whether Wheelhouse runs on this computer and sends you to
// its Fleet page.
import { longer, RETENTION_CHOICES, retentionValue, retentionWords, type FleetRetention, type Retention, type RetentionLimits } from '../comms/retention.js';
import type { CommsEvent } from '../comms/store.js';
import type { Device, OrgRole, Passkey } from '../store.js';
import type { Switch } from './features.js';
import { ago, html, icon, initials, raw, when, type Html } from './html.js';

/** Where Wheelhouse listens on the computer it runs on, and its Fleet page, where connecting starts. */
export const LOCAL_WHEELHOUSE = 'http://127.0.0.1:4310';
export const LOCAL_FLEET_PAGE = `${LOCAL_WHEELHOUSE}/fleet`;
/** Where to get Wheelhouse, for now. */
export const INSTALL_URL = 'https://github.com/chrisjowen/wheelhouse';

/** A fleet role as v1 names it: owners and admins manage a fleet, everyone else is a member. */
export const isManager = (role: OrgRole | undefined) => role === 'owner' || role === 'admin';
export const roleWord = (role: OrgRole) => (isManager(role) ? 'Manager' : 'Member');

const dot = (on: boolean, extra = '') => html`<span class="v1-dot${on ? ' on' : ''}${extra}"></span>`;
const chip = (text: string, tone = '') => html`<span class="v1-chip${tone ? ` ${tone}` : ''}">${text}</span>`;

/** A retention picker: the choices up to `limit`, with `chosen` picked. */
const keepFor = (name: string, chosen: Retention, limit: Retention = null, label = 'Keep comms for') =>
	html`<select name="${name}" aria-label="${label}">${RETENTION_CHOICES.filter((r) => !longer(r, limit)).map(
		(r) => html`<option value="${retentionValue(r)}"${r === chosen ? raw(' selected') : ''}>${retentionWords(r)}</option>`
	)}</select>`;

/** Your computer on the Gateway: the one v1 shows (one computer per person). */
export interface Computer {
	device: Device;
	online: boolean;
	/** The Open form, with its passkey ceremony (Control.openForm); empty while it is offline. */
	open: Html | '';
}

export function accountPage(opts: {
	name: string;
	login: string | null;
	email: string | null;
	computer?: Computer;
	cloud: boolean;
	/** Fleets is on for them: the way back to it. */
	fleets?: boolean;
	passkeys: Passkey[];
	saved?: string;
	error?: string;
	stepup: string;
	/** Where passkeys are optional on this gateway, what that weakens. */
	passkeysNote?: Html | '';
}): Html {
	const handle = [opts.login && `@${opts.login}`, opts.email].filter(Boolean).join(' · ');
	return html`${opts.fleets ? html`<a class="v2-back" href="/fleets">${icon('back', 14)} Fleets</a>` : ''}
		<div class="v1-head">
			<span class="avatar v1-avatar-lg">${initials(opts.name)}</span>
			<div><h1>${opts.name}</h1>${handle ? html`<div class="muted">${handle}</div>` : ''}</div>
		</div>
		<p class="section-label">Connection</p>
		<div class="v1-boxes">${localBox(opts.computer)}${cloudBox(opts.cloud)}</div>
		<p class="section-label">Your details</p>
		<section class="card v1-details">
			<form method="post" action="/account/details">
				<label>Name <input name="name" value="${opts.name}" maxlength="60" required autocomplete="name"></label>
				<label>Email <input id="v1-email" value="${opts.email ?? ''}" readonly aria-readonly="true"><span class="hint">From how you sign in.</span></label>
				${opts.login ? html`<label>GitHub <input id="v1-github" value="@${opts.login}" readonly aria-readonly="true"></label>` : ''}
				<div class="actions"><button class="primary">Save</button>${opts.saved ? html`<span class="notice-text" data-saved>${opts.saved}</span>` : ''}${opts.error ? html`<span class="error">${opts.error}</span>` : ''}</div>
			</form>
		</section>
		<section class="card">
			<h2>Passkeys</h2>
			${opts.passkeysNote ?? ''}
			<p class="small muted">${opts.passkeysNote ? 'Opening your computer from here asks for one of these, or for signing in again.' : 'Opening your computer from here asks for one of these.'}</p>
			<ul class="list">${opts.passkeys.map((p) => html`<li><div><strong>${p.name}</strong><span class="small muted"> · added ${ago(p.created_at)} · last used ${ago(p.last_used_at)}</span></div></li>`)}</ul>
			<div class="actions">
				<form method="post" action="/account/passkeys/new" data-stepup-form="${opts.stepup}"><input type="hidden" name="stepup" value=""><button>Add a passkey</button></form>
				<form method="post" action="/signout"><button class="ghost">Sign out</button></form>
			</div>
		</section>`;
}

/**
 * Box one: your local Wheelhouse. Connected, it shows the computer and opens it from anywhere. Not
 * connected, the page looks for Wheelhouse on this computer (static/app.js, data-wheelhouse-probe):
 * found, it sends you to Wheelhouse's Fleet page to connect; not found (where it starts), it says how
 * to install it.
 */
function localBox(computer?: Computer): Html {
	if (computer) {
		const d = computer.device;
		return html`<section class="v1-box live" data-local-box="connected">
			<div class="v1-box-head"><span class="v1-ico">${icon('machines', 22)}</span><div><h2>Your local Wheelhouse</h2>
				<div class="v1-status">${dot(true)}Connected to the Gateway</div></div></div>
			<dl class="v1-kv">
				<dt>Computer</dt><dd>${d.name}${d.agent_version ? ` · Wheelhouse ${d.agent_version}` : ''}</dd>
				<dt>Connected</dt><dd>${when(d.paired_at)}</dd>
				<dt>Now</dt><dd data-computer-online="${computer.online ? 'yes' : 'no'}">${computer.online ? 'Online' : d.last_seen_at ? `Offline · last seen ${ago(d.last_seen_at)}` : 'Offline'}</dd>
				<dt>Device key</dt><dd class="mono">${d.fingerprint}</dd>
			</dl>
			<div class="actions">
				${computer.online ? computer.open : html`<span class="small muted">Open it here once it is online.</span>`}
				<form method="post" action="/machines/${d.id}/remove" data-confirm="Disconnect ${d.name} from the Gateway? Wheelhouse on it goes back to Not connected."><button class="danger">Disconnect</button></form>
			</div>
		</section>`;
	}
	return html`<section class="v1-box" data-local-box="not-connected" data-wheelhouse-probe="${raw(LOCAL_WHEELHOUSE)}">
		<div class="v1-box-head"><span class="v1-ico">${icon('machines', 22)}</span><div><h2>Connect your local Wheelhouse</h2>
			<div class="v1-status">${dot(false)}Not connected</div></div></div>
		<div data-probe="found" hidden>
			<p class="v1-found">${dot(true, ' sm')}Wheelhouse is running on this computer.</p>
			<p class="small muted">You connect from Wheelhouse's Fleet page. Approve it here, and you can reach it from anywhere.</p>
			<a class="button v1-gold lg" href="${LOCAL_FLEET_PAGE}" target="_blank" rel="noopener" data-open-wheelhouse>Open Wheelhouse to connect ↗</a>
		</div>
		<div data-probe="missing">
			<p class="v1-missing">No Wheelhouse found on this computer.</p>
			<p class="small muted">Install it, open it, then connect from its Fleet page:</p>
			<pre class="cmd">npm i -g @chrisjowen/wheelhouse
wheelhouse open</pre>
			<div class="actions"><a class="button v1-gold" href="${INSTALL_URL}" target="_blank" rel="noopener" data-install-wheelhouse>Install Wheelhouse ↗</a><a class="small" href="${LOCAL_FLEET_PAGE}" target="_blank" rel="noopener">Already installed? Open it</a></div>
		</div>
	</section>`;
}

/** Box two: Wheelhouse Cloud, coming soon unless an admin switched it on for you (Admin, "Wheelhouse Cloud"). */
function cloudBox(on: boolean): Html {
	if (!on) {
		return html`<section class="v1-box off" data-cloud-box="soon">
			<div class="v1-box-head"><span class="v1-ico">${icon('cloud', 22)}</span><div><h2>Run Wheelhouse Cloud ${chip('Coming soon')}</h2>
				<div class="small muted">No computer of your own needed</div></div></div>
			<p class="small muted">A Wheelhouse that runs for you in the cloud, already on the Gateway.</p>
			<button class="lg" disabled>Coming soon</button>
		</section>`;
	}
	return html`<section class="v1-box" data-cloud-box="on">
		<div class="v1-box-head"><span class="v1-ico">${icon('cloud', 22)}</span><div><h2>Run Wheelhouse Cloud ${chip('Early access', 'teal')}</h2>
			<div class="small muted">Switched on for your account</div></div></div>
		<p class="small muted">A Wheelhouse that runs for you in the cloud, already on the Gateway. Starting one comes after this first version.</p>
		<button class="lg" disabled title="Starting one comes after this first version">Start Wheelhouse Cloud</button>
	</section>`;
}

/** A fleet's people, by first name: you, Maya, Jonah. */
const firstName = (name: string) => name.split(/\s+/)[0] || name;
/** The same hue for the same id or name, so someone reads the same everywhere. */
const hue = (key: string) => [...key].reduce((a, ch) => a + ch.charCodeAt(0), 0) % 6;
const avatar = (key: string, name: string, cls = '') => html`<span class="avatar${cls ? ` ${cls}` : ''}" data-hue="${hue(key)}">${initials(name)}</span>`;

/** A fleet you are in, as Fleets shows it: a card. */
export interface FleetCard {
	slug: string;
	name: string;
	role: OrgRole;
	/** Its people, with whether a computer of theirs is online now. */
	people: { user_id: string; name: string; online: boolean }[];
	/** Its latest activity, if any. */
	last?: CommsEvent;
}

/** An invite waiting for you, by name. */
export interface InviteRow {
	id: string;
	fleet: string;
	inviter: string | null;
	role: OrgRole;
	at: number;
}

/** The notice in place of making or joining a fleet before you are on the Gateway. */
const connectFirst = html`<div class="v1-gate" data-connect-first>${dot(false)}<div class="grow"><strong>Connect a computer first.</strong>
	<div class="small muted">You need to be on the Gateway to create or join a fleet.</div></div><a class="button" href="/account">How to connect</a></div>`;

/** Who in a fleet is connected now, in words: "you, Maya, Jonah". */
const connectedNames = (people: { user_id: string; name: string; online: boolean }[], me: string) =>
	people.filter((p) => p.online).map((p) => (p.user_id === me ? 'you' : firstName(p.name))).join(', ');

export function fleetsPage(opts: { me: string; connected: boolean; fleets: FleetCard[]; invites: InviteRow[]; once: string; creating: boolean; values?: { name: string }; error?: string; now: number }): Html {
	const card = (f: FleetCard) => {
		const online = f.people.filter((p) => p.online).length;
		const shown = f.people.slice(0, 5);
		return html`<a class="v2-card" href="/fleets/${f.slug}" data-fleet="${f.slug}">
			<div class="v2-card-head">${avatar(f.slug, f.name, 'sq')}<div><h2>${f.name}</h2>
				<div class="small muted">${chip(roleWord(f.role), isManager(f.role) ? 'teal' : '')} ${f.people.length} ${f.people.length === 1 ? 'member' : 'members'}</div></div></div>
			<div class="v2-stack">${shown.map((p) => html`<span class="avatar${p.online ? ' on' : ''}" data-hue="${hue(p.user_id)}" title="${p.name}">${initials(p.name)}</span>`)}${f.people.length > shown.length ? html`<span class="more">+${f.people.length - shown.length}</span>` : ''}</div>
			<div class="v2-conn" data-connected-now="${online}">${dot(online > 0, ' sm')}${online ? html`<span><b>${online}</b> connected now</span> <span class="muted small">· ${connectedNames(f.people, opts.me)}</span>` : html`<span class="muted">Nobody connected</span>`}</div>
			<div class="v2-last">${icon('activity', 14)}<span>${f.last ? html`${describe(f.last, opts.me, true).text} · ${ago(f.last.at, opts.now)}` : 'No activity yet'}</span></div>
		</a>`;
	};
	const add = !opts.connected
		? html`<div class="v2-card add off" title="Connect a computer first" data-new-fleet-off><span class="plus">+</span><strong>Fleet</strong><span class="small">Connect a computer first</span></div>`
		: opts.creating
			? html`<form class="v2-card add form" method="post" action="/fleets" data-create-fleet>
					<input type="hidden" name="once" value="${opts.once}">
					<h2>New fleet</h2>
					<label>Fleet name <input name="name" value="${opts.values?.name ?? ''}" maxlength="60" placeholder="e.g. Core Wheelhouse" required autofocus></label>
					<p class="small muted">You'll be its Manager. Invite people from Members.</p>
					<div class="actions"><button class="primary">Create fleet</button><a class="button ghost" href="/fleets">Cancel</a></div>
				</form>`
			: html`<a class="v2-card add" href="/fleets?new=1" data-new-fleet><span class="plus">+</span><strong>Fleet</strong><span class="small">Create a fleet</span></a>`;
	return html`<div class="page-head"><div><h1>Fleets</h1><p class="lede">Your fleets. Open one to see who's connected and what their ships are doing.</p></div></div>
		${opts.connected ? '' : connectFirst}
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		${opts.invites.length
			? html`<p class="section-label">Invites for you</p>
				${opts.invites.map(
					(i) => html`<section class="card v1-invite" data-invite="${i.id}"><div class="v1-row">
						${avatar(i.fleet, i.fleet, 'sq')}
						<div class="grow"><strong>${i.fleet}</strong> ${chip('Invited', 'gold')}<div class="small muted">${i.inviter ?? 'Someone'} invited you as ${roleWord(i.role)} · ${ago(i.at, opts.now)}</div></div>
						<form method="post" action="/join/invites/${i.id}/accept"><button class="v1-gold"${opts.connected ? '' : raw(' disabled')}>Accept</button></form>
						<form method="post" action="/join/invites/${i.id}/decline"><button class="ghost">Decline</button></form>
					</div></section>`
				)}
				<p class="section-label">Your fleets</p>`
			: ''}
		<div class="v2-grid">${opts.fleets.map(card)}${add}</div>`;
}

// ---- a fleet: its own menu down the left, Overview, Activity, Members and Settings ----

export const FLEET_TABS = ['overview', 'activity', 'members', 'settings'] as const;
export type FleetTab = (typeof FLEET_TABS)[number];
const TAB: Record<FleetTab, { label: string; path: string; icon: Parameters<typeof icon>[0] }> = {
	overview: { label: 'Overview', path: '', icon: 'overview' },
	activity: { label: 'Activity', path: '/activity', icon: 'activity' },
	members: { label: 'Members', path: '/members', icon: 'mates' },
	settings: { label: 'Settings', path: '/settings', icon: 'settings' }
};
/** A tab's address in a fleet. */
export const tabPath = (slug: string, tab: FleetTab) => `/fleets/${slug}${TAB[tab].path}`;

/** The fleet a page is about, with your role in it. */
export interface FleetHere {
	slug: string;
	name: string;
	role: OrgRole;
}

/**
 * The fleet's menu down the left: the fleet switcher on top (every fleet you are in, with how many of
 * its people are connected, keeping you on the same tab), then its four items, and Comms where Admin's
 * Comms switch is on for you.
 */
export function fleetSide(opts: { fleet: FleetHere; tab: FleetTab | 'comms'; fleets: { slug: string; name: string; role: OrgRole; online: number }[]; members: number; comms: boolean }): Html {
	const { fleet } = opts;
	const to = (slug: string) => (opts.tab === 'comms' ? `/fleets/${slug}` : tabPath(slug, opts.tab));
	const current = (on: boolean) => (on ? raw(' aria-current="page"') : '');
	return html`<aside class="v2-side" aria-label="${fleet.name}">
		<details class="fleet-switch" data-fleet-switch>
			<summary>${avatar(fleet.slug, fleet.name, 'sq')}<span class="fs-name"><strong>${fleet.name}</strong><span>${roleWord(fleet.role)} · ${opts.members} ${opts.members === 1 ? 'member' : 'members'}</span></span>${icon('updown', 16)}<span class="sr-only">Switch fleet</span></summary>
			<div class="fs-menu">
				<p class="mono-label">Your fleets</p>
				${opts.fleets.map(
					(f) => html`<a href="${to(f.slug)}"${f.slug === fleet.slug ? raw(' aria-current="true"') : ''} data-switch-to="${f.slug}">${avatar(f.slug, f.name, 'sq')}<span class="fs-name"><strong>${f.name}</strong><span>${roleWord(f.role)}</span></span><span class="fs-meta" title="Connected now">${dot(f.online > 0, ' sm')}${f.online}</span></a>`
				)}
				<a href="/fleets" data-switch-new>${icon('teams', 16)} All fleets</a>
				<a href="/fleets?new=1" data-switch-create>${icon('add', 16)} New fleet</a>
			</div>
		</details>
		${FLEET_TABS.map(
			(t) => html`<a class="nav-item" href="${tabPath(fleet.slug, t)}" data-nav="${t}"${current(opts.tab === t)}>${icon(TAB[t].icon)}${TAB[t].label}${t === 'members' ? html`<span class="count">${opts.members}</span>` : ''}</a>`
		)}
		${opts.comms ? html`<a class="nav-item" href="/fleets/${fleet.slug}?comms=1" data-nav="comms" data-fleet-comms${current(opts.tab === 'comms')}>${icon('chat')}Comms</a>` : ''}
		<div class="nav-foot"><a class="nav-item" href="/fleets">${icon('back', 16)}All fleets</a></div>
	</aside>`;
}

/** A page's head in a fleet: the fleet's name over the page's title. */
const head = (fleet: FleetHere, title: string | Html, lede?: string | Html) =>
	html`<div class="page-head"><div><p class="mono-label">${fleet.name}</p><h1>${title}</h1>${lede ? html`<p class="lede">${lede}</p>` : ''}</div></div>`;

/** Someone in a fleet, with their computer on the Gateway and what their ships say they are working on. */
export interface MemberRow {
	user_id: string;
	name: string;
	github_login: string | null;
	role: OrgRole;
	/** A computer of theirs is online now, connected but offline, or none is connected. */
	gateway: 'online' | 'offline' | 'none';
	/** That computer's name, and when it was last seen. */
	computer?: string;
	seen?: number | null;
	/** Their latest task still going, with its passage step. */
	task?: { title: string; step: string | null };
}

const GATEWAY_SAYS: Record<MemberRow['gateway'], string> = { online: 'on the Gateway', offline: 'connected · offline', none: 'not connected' };

/** Where someone's computer is, in words. */
function where(p: MemberRow, now: number): Html {
	if (p.gateway === 'online') return html`${dot(true, ' sm')} On the Gateway${p.computer ? html` · <span class="mono">${p.computer}</span>` : ''}`;
	if (p.gateway === 'offline') return html`${dot(false, ' sm')} Connected · offline${p.seen ? `, seen ${ago(p.seen, now)}` : ''}`;
	return html`${dot(false, ' sm')} Not connected yet`;
}

const step = (s: string | null | undefined) => (s ? html`<span class="v2-step">${s}</span>` : '');

export function overviewPage(opts: {
	fleet: FleetHere & { created_at: number };
	me: string;
	people: MemberRow[];
	invites: number;
	tasks: { inFlight: number; ships: number };
	merged: number;
	latest: CommsEvent[];
	now: number;
}): Html {
	const { fleet } = opts;
	const on = opts.people.filter((p) => p.gateway === 'online');
	const off = opts.people.filter((p) => p.gateway !== 'online');
	const who = on.length
		? on.map(
				(p) => html`<div class="v2-who" data-connected="${p.user_id}">${avatar(p.user_id, p.name)}<div class="grow"><div><strong>${p.user_id === opts.me ? 'You' : p.name}</strong></div>
					<div class="task">${p.computer ? html`<span class="mono">${p.computer}</span> · ` : ''}${p.task ? p.task.title : 'idle'}</div></div>${p.task?.step ? step(p.task.step) : dot(true, ' sm')}</div>`
			)
		: html`<p class="empty muted">Nobody is connected right now.</p>`;
	return html`${head(fleet, html`<em>${fleet.name}</em>`, `${opts.people.length} ${opts.people.length === 1 ? 'member' : 'members'} · created ${ago(fleet.created_at, opts.now)}`)}
		<div class="v2-stats">
			<div class="v2-stat" data-stat="members"><p class="mono-label">Members</p><div class="n">${opts.people.length}</div><div class="s">${opts.invites ? `${opts.invites} invite${opts.invites > 1 ? 's' : ''} waiting` : 'No invites waiting'}</div></div>
			<div class="v2-stat" data-stat="connected"><p class="mono-label">Connected now</p><div class="n">${dot(on.length > 0)}${on.length}</div><div class="s">of ${opts.people.length}</div></div>
			<div class="v2-stat" data-stat="tasks"><p class="mono-label">Tasks in flight</p><div class="n">${opts.tasks.inFlight}</div><div class="s">${opts.tasks.inFlight ? `across ${opts.tasks.ships} ${opts.tasks.ships === 1 ? 'ship' : 'ships'}` : 'none right now'}</div></div>
			<div class="v2-stat" data-stat="merged"><p class="mono-label">PRs merged</p><div class="n">${opts.merged}</div><div class="s">last 7 days</div></div>
		</div>
		<div class="v2-two">
			<section class="v2-panel"><div class="head"><h2>Who's connected</h2><a href="${tabPath(fleet.slug, 'members')}">Members →</a></div>
				<div class="body">${who}${off.length ? html`<p class="small muted v2-off">Not connected: ${off.map((p) => (p.user_id === opts.me ? 'you' : p.name)).join(', ')}</p>` : ''}</div></section>
			<section class="v2-panel"><div class="head"><h2>Latest activity</h2><a href="${tabPath(fleet.slug, 'activity')}">All activity →</a></div>
				<div class="body">${opts.latest.length ? opts.latest.map((e) => eventRow(e, opts.me, opts.now, true)) : html`<p class="empty muted">Nothing yet. When members' ships dispatch tasks, raise PRs or have previews ready, it shows here.</p>`}</div></section>
		</div>`;
}

/** Activity's filters: which kinds each shows. */
export const SHOWS = {
	all: { label: 'All', kinds: undefined },
	tasks: { label: 'Tasks', kinds: ['ship.task.dispatched', 'ship.task.step', 'ship.task.waiting'] },
	prs: { label: 'Pull requests', kinds: ['ship.pr.raised', 'ship.pr.merged', 'ship.pr.closed'] },
	files: { label: 'Screenshots, docs & previews', kinds: ['ship.screenshot.added', 'ship.document.added', 'ship.preview.ready'] },
	members: { label: 'Members', kinds: ['member.joined', 'member.left'] }
} as const satisfies Record<string, { label: string; kinds: readonly string[] | undefined }>;
export type Show = keyof typeof SHOWS;
export const isShow = (v: unknown): v is Show => typeof v === 'string' && Object.hasOwn(SHOWS, v);

/** A day's heading in Activity, in UTC: Today, Yesterday, or the date. */
function dayOf(at: number, now: number): string {
	const day = (ms: number) => new Date(ms).toISOString().slice(0, 10);
	if (day(at) === day(now)) return 'Today';
	if (day(at) === day(now - 86_400_000)) return 'Yesterday';
	return new Date(at).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'UTC' });
}

/** An accepted delivery no rule matched, as Activity shows it alongside the fleet's own comms. */
export interface UnroutedActivity {
	at: number;
	source: string;
	kind: string;
	href: string;
}

/** One of Activity's rows: the fleet's own comms, or a source delivery no rule matched. */
export type ActivityItem = { t: 'event'; event: CommsEvent } | { t: 'unrouted'; unrouted: UnroutedActivity };

export function activityPage(opts: {
	fleet: FleetHere;
	me: string;
	items: ActivityItem[];
	show: Show;
	who: string;
	counts: Record<Show, number>;
	people: { user_id: string; name: string }[];
	kept: Retention;
	limit: number;
	now: number;
}): Html {
	const { fleet } = opts;
	const base = tabPath(fleet.slug, 'activity');
	const link = (show: Show) => `${base}${show === 'all' && !opts.who ? '' : `?show=${show}${opts.who ? `&who=${opts.who}` : ''}`}`;
	const days: { day: string; list: ActivityItem[] }[] = [];
	for (const i of opts.items) {
		const day = dayOf(i.t === 'event' ? i.event.at : i.unrouted.at, opts.now);
		if (days.at(-1)?.day !== day) days.push({ day, list: [] });
		days.at(-1)!.list.push(i);
	}
	return html`${head(fleet, 'Activity', `What the fleet's ships are doing: tasks, pull requests, screenshots, docs and previews, and people joining. Kept for ${retentionWords(opts.kept).toLowerCase()}.`)}
		<div class="v2-filters">
			${(Object.keys(SHOWS) as Show[]).map((k) => html`<a class="button" href="${link(k)}" aria-pressed="${k === opts.show ? 'true' : 'false'}" data-show="${k}">${SHOWS[k].label} <span class="c">${opts.counts[k]}</span></a>`)}
			<form method="get" action="${base}" class="v2-who-filter">
				${opts.show === 'all' ? '' : html`<input type="hidden" name="show" value="${opts.show}">`}
				<select name="who" aria-label="Member"><option value="">Everyone</option>${opts.people.map((p) => html`<option value="${p.user_id}"${p.user_id === opts.who ? raw(' selected') : ''}>${p.name}</option>`)}</select>
				<button>Show</button>
			</form>
		</div>
		${days.length
			? days.map((d) => html`<p class="v2-day">${d.day}</p><div class="v2-feed">${d.list.map((i) => (i.t === 'event' ? eventRow(i.event, opts.me, opts.now) : unroutedRow(i.unrouted, opts.now)))}</div>`)
			: html`<p class="v1-note" data-no-activity>${opts.show === 'all' && !opts.who ? 'Nothing yet. When members’ ships dispatch tasks, raise PRs or have previews ready, it shows here.' : 'Nothing here for this filter.'}</p>`}
		${opts.items.length >= opts.limit ? html`<p class="small muted">Showing the latest ${opts.limit}.</p>` : ''}`;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** One event as a line: its icon and tone, and what happened. `brief` leaves out links, for a fleet's card. */
function describe(e: CommsEvent, me: string, brief = false): { icon: Parameters<typeof icon>[0]; tone: string; text: Html } {
	const mine = e.actor_user === me;
	const who = html`<b>${mine ? 'You' : (e.actor_name ?? 'Someone')}</b>`;
	const task = html`<b>${str(obj(e.body.task).title) || 'a task'}</b>`;
	const pr = obj(e.body.pr);
	const prText = html`${str(pr.repo).split('/')[1] ?? str(pr.repo)}#${String(pr.number ?? '')}`;
	const prLink = brief || !str(pr.url) ? html`${prText}` : html`<a href="${str(pr.url)}" target="_blank" rel="noopener noreferrer" title="${str(pr.repo)}#${String(pr.number ?? '')}">${prText}</a>`;
	const prLine = html`${prLink}${str(pr.title) && !brief ? html` <span class="muted">${str(pr.title)}</span>` : ''}`;
	const item = obj(e.body.item);
	const local = item.local === true;
	// A link to someone's own computer opens only there: it is a link for them, and words for everyone else.
	const itemLine = brief || !str(item.url) || (local && !mine) ? html`<b>${str(item.name)}</b>` : html`<a href="${str(item.url)}" target="_blank" rel="noopener noreferrer">${str(item.name)}</a>`;
	const onTheirs = local && !brief ? html` <span class="muted small">(opens on ${mine ? 'your' : 'their'} computer)</span>` : '';
	switch (e.kind) {
		case 'ship.task.dispatched':
			return { icon: 'play', tone: 'task', text: html`${who} dispatched ${task}` };
		case 'ship.task.step':
			return { icon: 'step', tone: 'task', text: html`${task} moved to ${brief ? html`<b>${str(e.body.step)}</b>` : html`<span class="v2-step">${str(e.body.step)}</span>`}` };
		case 'ship.task.waiting':
			return { icon: 'step', tone: 'task', text: html`${task} is blocked${brief ? '' : html`: <span class="muted">${str(obj(e.body.waiting).why)}</span>`}` };
		case 'ship.pr.raised':
			return { icon: 'pr', tone: 'pr', text: html`${who} raised ${prLine}` };
		case 'ship.pr.merged':
			return { icon: 'merge', tone: 'merged', text: html`${who} merged ${prLine}` };
		case 'ship.pr.closed':
			return { icon: 'closed', tone: 'closed', text: html`${who} closed ${prLine} without merging` };
		case 'ship.screenshot.added':
			return { icon: 'image', tone: 'file', text: html`${who} added a screenshot ${itemLine}${onTheirs}` };
		case 'ship.document.added':
			return { icon: 'doc', tone: 'file', text: html`${who} added a document ${itemLine}${onTheirs}` };
		case 'ship.preview.ready':
			return { icon: 'preview', tone: 'file', text: html`${who} ${mine ? 'have' : 'has'} a preview ready: ${itemLine}${onTheirs}` };
		case 'member.joined':
			return { icon: 'join', tone: 'member', text: html`${who} joined the fleet` };
		case 'member.left':
			return { icon: 'leave', tone: 'member', text: e.body.removed ? html`${who} ${mine ? 'were' : 'was'} removed from the fleet` : html`${who} left the fleet` };
	}
	return { icon: 'activity', tone: '', text: html`${e.kind}` };
}

/** One event in a feed: compact on Overview, with the ship and task under it in Activity. */
function eventRow(e: CommsEvent, me: string, now: number, compact = false): Html {
	const d = describe(e, me);
	const ship = str(obj(e.body.ship).name);
	const t = obj(e.body.task);
	const meta = compact
		? []
		: [ship && html`<span class="mono">${ship}</span>`, str(t.id) && html`<span>task <span class="mono">${str(t.id)}</span>${str(t.project) ? ` · ${str(t.project)}` : ''}</span>`].filter(Boolean);
	return html`<div class="v2-ev tone-${d.tone}${compact ? ' compact' : ''}" data-event="${e.kind}">
		<span class="ic">${icon(d.icon, compact ? 14 : 16)}</span>
		<div><div class="what">${d.text}</div>${meta.length ? html`<div class="meta">${meta.map((m, i) => html`${i ? html`<span>·</span>` : ''}${m}`)}</div>` : ''}</div>
		<span class="t" title="${when(e.at)}">${compact ? ago(e.at, now) : new Date(e.at).toISOString().slice(11, 16)}</span>
	</div>`;
}

/** A delivery no rule matched, in Activity's feed: its source and kind, marked as such, with a link to it. */
function unroutedRow(u: UnroutedActivity, now: number): Html {
	return html`<div class="v2-ev tone-unrouted" data-event="unrouted">
		<span class="ic">${icon('activity', 16)}</span>
		<div><div class="what"><b>${u.source}</b> sent <span class="mono">${u.kind}</span> <span class="muted">· no rule matched</span></div><div class="meta"><a href="${u.href}">See the delivery</a></div></div>
		<span class="t" title="${when(u.at)}">${new Date(u.at).toISOString().slice(11, 16)}</span>
	</div>`;
}

/** An invite the fleet sent that is waiting. */
export interface SentInvite {
	id: string;
	address: string;
	role: OrgRole;
	created_at: number;
	expires_at: number;
}

export function membersPage(opts: {
	fleet: FleetHere;
	me: string;
	people: MemberRow[];
	invites: SentInvite[];
	once: string;
	created?: { link: string; address: string; mailed: boolean };
	saved?: string;
	error?: string;
	now: number;
}): Html {
	const { fleet } = opts;
	const manager = isManager(fleet.role);
	// Owners remove anyone but themselves; admins remove members (as hand-offs do).
	const mayRemove = (p: MemberRow) => p.user_id !== opts.me && (fleet.role === 'owner' || (fleet.role === 'admin' && !isManager(p.role)));
	// Managers change a Member's or Manager's role; only an owner changes another owner's.
	const mayChangeRole = (p: MemberRow) => manager && p.user_id !== opts.me && (p.role !== 'owner' || fleet.role === 'owner');
	const online = opts.people.filter((p) => p.gateway === 'online').length;
	return html`${head(fleet, 'Members', `${opts.people.length} ${opts.people.length === 1 ? 'person' : 'people'} · ${online} connected now`)}
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		${opts.saved ? html`<p class="notice-text" data-saved>${opts.saved}</p>` : ''}
		${opts.created
			? html`<section class="card notice" data-invite-created><h2>Invite sent to ${opts.created.address || 'a link'}</h2>
					<p>${opts.created.mailed ? 'We emailed them the link. ' : ''}It shows on their Fleets page once they sign in. The link works once, for 7 days; it is shown only now:</p>
					<input class="mono copy" readonly value="${opts.created.link}" data-select></section>`
			: ''}
		${manager
			? html`<section class="card"><h2>Invite someone</h2>
					<form method="post" action="/fleets/${fleet.slug}/invites" class="v2-invite v1-invite-form">
						<input type="hidden" name="once" value="${opts.once}">
						<label>Email or GitHub login <input name="address" placeholder="name@company.com or @login" maxlength="200" required></label>
						<label>Role <select name="role"><option value="member">Member</option>${fleet.role === 'owner' ? html`<option value="admin">Manager</option>` : ''}</select></label>
						<button class="primary">Send invite</button>
					</form>
					<p class="small muted">They join once they accept, and their computer is on the Gateway. Managers invite and remove people and change the fleet's settings.</p></section>`
			: ''}
		<p class="section-label">People</p>
		<section class="card v1-list v2-people">${opts.people.map(
			(p) => html`<div class="v1-row" data-person="${p.user_id}">${avatar(p.user_id, p.name)}
				<div class="grow"><strong>${p.name}</strong>${p.user_id === opts.me ? html` ${chip('You')}` : ''}${p.github_login ? html` <span class="muted small">@${p.github_login}</span>` : ''}
					<div class="small muted v2-status"><span data-gateway="${p.gateway}" title="${GATEWAY_SAYS[p.gateway]}">${where(p, opts.now)}</span>${p.task ? html` · working on <b>${p.task.title}</b> ${step(p.task.step)}` : ''}</div></div>
				${mayChangeRole(p)
					? html`<form method="post" action="/fleets/${fleet.slug}/people/${p.user_id}/role" class="inline" data-role-form>
							<select name="role" aria-label="Role for ${p.name}"><option value="member"${p.role === 'admin' ? '' : raw(' selected')}>Member</option><option value="admin"${p.role === 'admin' ? raw(' selected') : ''}>Manager</option></select><button class="ghost">Save</button></form>`
					: chip(roleWord(p.role), isManager(p.role) ? 'teal' : '')}
				${manager && mayRemove(p) ? html`<form method="post" action="/fleets/${fleet.slug}/people/${p.user_id}/remove" data-confirm="Remove ${p.name} from ${fleet.name}?"><button class="danger">Remove</button></form>` : ''}
			</div>`
		)}</section>
		${manager
			? html`<p class="section-label">Invites waiting</p>
				<section class="card v1-list v2-people">${opts.invites.length
					? opts.invites.map(
							(i) => html`<div class="v1-row" data-sent-invite="${i.id}">${avatar(i.address, i.address.replace(/^@/, '') || '?')}
								<div class="grow"><strong>${i.address || 'Anyone with the link'}</strong> ${chip('Invited', 'gold')}<div class="small muted">As ${roleWord(i.role)} · sent ${ago(i.created_at, opts.now)} · expires ${when(i.expires_at)}</div></div>
								<form method="post" action="/fleets/${fleet.slug}/invites/${i.id}/revoke"><button class="ghost">Cancel</button></form></div>`
						)
					: html`<p class="muted">No invites waiting.</p>`}</section>`
			: ''}`;
}

export function settingsPage(opts: { fleet: FleetHere; retention: FleetRetention; stepup: string; saved?: string; error?: string; nav?: Html }): Html {
	const { fleet } = opts;
	const manager = isManager(fleet.role);
	const r = opts.retention;
	return html`${head(fleet, 'Settings', manager ? undefined : 'Only the fleet’s managers change these.')}${opts.nav ?? ''}
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		${opts.saved ? html`<p class="notice-text" data-saved>${opts.saved}</p>` : ''}
		<section class="card v2-sets">
			<div class="v2-set" data-fleet-name><div><h3>Fleet name</h3><p>Shown to everyone in the fleet, here and in their Wheelhouse.</p></div>
				${manager
					? html`<form method="post" action="/fleets/${fleet.slug}/name" class="inline"><input name="name" value="${fleet.name}" maxlength="60" required aria-label="Fleet name"><button>Save</button></form>`
					: html`<strong>${fleet.name}</strong>`}</div>
			<div class="v2-set v1-retention" data-retention="${retentionValue(r.kept)}"><div><h3>Keep comms and activity for</h3><p>Older activity and messages drop at the next sweep; open topics keep everything. Up to the longest this Fleetyard allows.</p></div>
				${manager
					? html`<form method="post" action="/fleets/${fleet.slug}/retention" class="inline">${keepFor('days', r.kept, r.limit, 'Keep comms and activity for')}<button>Save</button></form>`
					: html`<strong>${retentionWords(r.kept).toLowerCase()}</strong>`}</div>
		</section>
		<p class="section-label">Leaving</p>
		<section class="card v2-sets">
			<div class="v2-set"><div><h3>Leave ${fleet.name}</h3><p>${fleet.role === 'owner' ? 'You own this fleet, so you stay in it.' : 'Your ships stop hearing the fleet. A manager can invite you back.'}</p></div>
				${fleet.role === 'owner' ? '' : html`<form method="post" action="/fleets/${fleet.slug}/leave" data-confirm="Leave ${fleet.name}?"><button class="danger">Leave fleet</button></form>`}</div>
		</section>
		${manager
			? html`<p class="section-label">Danger</p>
				<section class="card v2-sets">
					<div class="v2-set" data-delete-fleet><div><h3>Delete ${fleet.name}</h3><p>Removes the fleet for everyone in it: its people, invites, comms and activity. This can’t be undone.</p></div>
						<form method="post" action="/fleets/${fleet.slug}/delete" class="inline" data-typed-confirm="${fleet.name}" data-stepup-form="${opts.stepup}">
							<input type="hidden" name="stepup" value="">
							<input name="confirm" autocomplete="off" spellcheck="false" placeholder="Type ${fleet.name} to confirm" aria-label="Type the fleet’s name to confirm">
							<button class="danger">Delete fleet</button>
						</form>
					</div>
				</section>`
			: ''}`;
}

export function adminPage(opts: { switches: Switch[]; retention: RetentionLimits; error?: string; saved?: string }): Html {
	return html`<h1>Admin</h1>
		<p class="lede">Only Fleetyard admins see this page. Switch a feature on for everyone, or just for some accounts.</p>
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		${opts.saved ? html`<p class="notice-text" data-saved>${opts.saved}</p>` : ''}
		<p class="section-label">Features</p>
		${opts.switches.map(
			(s) => html`<section class="card v1-switch-card" data-feature="${s.key}">
				<div class="v1-row top">
					<div class="grow"><h2>${s.name}</h2><div class="small muted">${s.what}</div></div>
					<form method="post" action="/admin/features/${s.key}/everyone">
						<input type="hidden" name="on" value="${s.everyone ? '0' : '1'}">
						<button class="v1-switch" role="switch" aria-checked="${s.everyone ? 'true' : 'false'}" data-everyone="${s.everyone ? 'on' : 'off'}"><span>Everyone</span><i></i></button>
					</form>
				</div>
				<div class="v1-accounts">
					<span class="small muted">${s.everyone ? 'On for everyone.' : 'Also on for:'}</span>
					${s.accounts.map(
						(a) => html`<form method="post" action="/admin/features/${s.key}/accounts/${a.user_id}/remove" class="v1-acct" data-account="${a.github_login ?? a.user_id}">
							${a.github_login ? `@${a.github_login}` : a.name}<button title="Remove" aria-label="Remove ${a.name}">×</button></form>`
					)}
					${!s.accounts.length && !s.everyone ? html`<span class="small muted">nobody yet</span>` : ''}
					<form method="post" action="/admin/features/${s.key}/accounts" class="inline v1-add">
						<input name="account" placeholder="@github-login or email" maxlength="200" required aria-label="Account to switch ${s.name} on for"><button>Add</button>
					</form>
				</div>
			</section>`
		)}
		<p class="section-label">Comms retention</p>
		<section class="card" data-retention-limits>
			<div class="v1-row">
				<div class="grow"><h2>Longest a fleet can keep comms</h2><div class="small muted">Each fleet's managers choose up to this. Fleets that chose nothing keep 90 days.</div></div>
				<form method="post" action="/admin/retention/everyone" class="inline" data-retention-everyone>${keepFor('max', opts.retention.everyone, null, 'Longest for every fleet')}<button>Save</button></form>
			</div>
			<div class="v1-accounts">
				<span class="small muted">Fleets with their own limit:</span>
				${opts.retention.fleets.map(
					(f) => html`<form method="post" action="/admin/retention/fleets/${f.org_id}/remove" class="v1-acct" data-retention-fleet="${f.slug}">
						${f.slug} · ${retentionWords(f.limit).toLowerCase()}<button title="Remove" aria-label="Remove ${f.name}'s own limit">×</button></form>`
				)}
				${opts.retention.fleets.length ? '' : html`<span class="small muted">none</span>`}
				<form method="post" action="/admin/retention/fleets" class="inline v1-add">
					<input name="fleet" placeholder="fleet address" maxlength="200" required aria-label="Fleet address">${keepFor('max', opts.retention.everyone, null, 'Longest for this fleet')}<button>Add</button>
				</form>
			</div>
		</section>
		<p class="small muted">Who is an admin is set on the gateway, not here.</p>`;
}

/**
 * Connect a computer (protocol.md §3.7): your passkey makes a one-time pairing key, which you copy
 * into Wheelhouse on that computer. The page then follows the key until a computer uses it, and shows
 * that computer with a way to disconnect it (static/app.js, data-pair-key). A Wheelhouse from before
 * shows a code instead and sends it along (`code`); that code is typed here, as before.
 */
export function pairKeyPage(opts: { code: string; fleet: string; error: string | null; cancelled: boolean; minutes: number }): Html {
	return html`<section class="v1-center" data-pair-key>
		<h1>Connect <em>this computer</em></h1>
		<p class="lede">Make a one-time pairing key with your passkey, then paste it into Wheelhouse on the computer you are connecting.</p>
		${opts.cancelled ? html`<p class="notice-text" data-key-cancelled>That pairing key is cancelled. Nobody can use it now.</p>` : ''}
		<section class="card" data-key-state="make">
			<ol class="steps">
				<li>In Wheelhouse, open Fleet and press Connect.</li>
				<li>Make a pairing key here, copy it, and paste it into Wheelhouse.</li>
			</ol>
			<form data-make-pairing-key><div class="actions"><button class="v1-gold lg">Make a pairing key</button></div></form>
			<p class="small muted">It asks for your passkey. The key works once, for ${opts.minutes} minutes, and only for your account.</p>
			<p class="error" data-error hidden></p>
		</section>
		<section class="card" data-key-state="shown" hidden>
			<p class="small muted">Your one-time pairing key</p>
			<div class="copy-row"><input class="copy mono" readonly aria-label="Pairing key" data-select data-key-value><button type="button" class="ghost" data-copy-button>Copy</button></div>
			<p class="small"><strong>Paste it only into your own Wheelhouse</strong>, on the computer you are connecting. Never send it to anyone or paste it anywhere else: whoever has it can connect a computer to your account.</p>
			<p class="small muted" data-key-left>It works once, and runs out in ${opts.minutes} minutes.</p>
			<form method="post" action="" data-key-cancel><button class="ghost">Cancel this key</button></form>
		</section>
		<section class="card" data-key-state="used" hidden>
			<div class="v1-row"><span class="v1-ico">${icon('machines', 22)}</span><div class="grow"><strong data-key-computer></strong>
				<div class="small muted" data-key-computer-detail></div></div></div>
			<p>Connected to your account with this key just now. Wheelhouse picks this up in a few seconds.</p>
			<p class="small">Not you? Disconnect it now: it leaves the Gateway at once.</p>
			<div class="actions">
				<form method="post" action="" data-key-disconnect data-confirm="Disconnect this computer from the Gateway?"><button class="danger">Disconnect it</button></form>
				<a class="button primary" href="${LOCAL_FLEET_PAGE}" data-back-to-wheelhouse>Back to Wheelhouse</a>
			</div>
		</section>
		<section class="card" data-key-state="gone" hidden>
			<p data-key-gone-why>That key can't be used any more.</p>
			<div class="actions"><a class="button" href="/pair">Make a new key</a></div>
		</section>
		<details class="card" data-code-fallback${opts.code || opts.error ? ' open' : ''}>
			<summary>Wheelhouse showing a code instead?</summary>
			<p class="small muted">An older Wheelhouse shows a code like <span class="mono">BCDF-2345</span> and a key fingerprint. Type the code exactly as that computer's own screen shows it. Never use a code someone sent you.</p>
			<form method="post" action="/pair" class="code-form">
				${opts.fleet ? html`<input type="hidden" name="fleet" value="${opts.fleet}">` : ''}
				<label>Code <input name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="XXXX-XXXX" class="mono code"${opts.code ? html` value="${opts.code}"` : ''}></label>
				<button>Continue</button>
			</form>
			${opts.error ? html`<p class="error">${opts.error}</p>` : ''}
		</details>
	</section>`;
}

/** The approval page for connecting a computer (the pairing Wheelhouse started), as v1 shows it. */
export function connectPage(opts: {
	pairing: { id: string; name: string; platform: string; agent_version: string; user_code: string; created_at: number; choices: string[] };
	warning: Html | '';
	pins: Html | '';
	form: { attrs: Html; hidden: string; stepup: string };
}): Html {
	const p = opts.pairing;
	const code = `${p.user_code.slice(0, 4)}-${p.user_code.slice(4)}`;
	return html`<section class="v1-center">
		<h1>Connect <em>this computer</em>?</h1>
		<p class="lede">It joins the Gateway as yours. You can then reach it from anywhere, and join fleets with it.</p>
		${opts.warning}
		<section class="card">
			<div class="v1-row"><span class="v1-ico">${icon('machines', 22)}</span><div class="grow"><strong>${p.name}</strong>
				<div class="small muted">${[p.agent_version && `Wheelhouse ${p.agent_version}`, p.platform, `asked ${ago(p.created_at)}`].filter(Boolean).join(' · ')}</div></div></div>
			<p class="small muted v1-code-says">Wheelhouse is showing</p>
			<div class="v1-code" data-match-code>${code}</div>
			<p class="small muted">Only connect it if this code matches.</p>
		</section>
		${opts.pins}
		<form method="post" action="/pair/${p.id}/approve" ${opts.form.attrs} data-fingerprint-pick>
			<label>Computer name <input name="name" value="${p.name}" maxlength="60" required></label>
			<fieldset class="picks">
				<legend>Which key fingerprint does Wheelhouse show?</legend>
				<p class="small muted">It shows its key fingerprint next to the code. Pick the one that matches. A wrong pick turns this computer away.</p>
				${p.choices.map((fp) => html`<label class="pick"><input type="radio" name="fingerprint" value="${fp}" required> <span class="mono">${fp}</span></label>`)}
			</fieldset>
			<input type="hidden" name="${opts.form.hidden}" value="">
			<div class="actions"><button class="v1-gold lg" data-approve disabled>Connect</button></div>
		</form>
		<form method="post" action="/pair/${p.id}/deny" data-stepup-form="${opts.form.stepup}"><input type="hidden" name="stepup" value=""><button class="ghost">Not me</button></form>
	</section>`;
}

/** After connecting: the computer is on the Gateway, and Wheelhouse is where to go back to. */
export function connectedPage(name: string, pinned: Html | ''): Html {
	return html`<section class="v1-center" data-connected>
		<div class="v1-center-dot">${dot(true, ' lg')}</div>
		<h1>Connected</h1>
		<p class="lede">${name} is on the Gateway. Wheelhouse picks this up in a few seconds; you can close this tab.</p>
		${pinned}
		<div class="v1-stack"><a class="button primary lg" href="${LOCAL_FLEET_PAGE}" data-back-to-wheelhouse>Back to Wheelhouse</a><a class="button ghost" href="/account">See it on Fleetyard</a></div>
	</section>`;
}

/**
 * A change Wheelhouse handed over (protocol.md §6.14, "Hand-off links"): exactly what it will do, and a
 * button that confirms it with the passkey. Nothing is done until it is pressed. A hand-off that can't be
 * done says why, with the way back to Wheelhouse.
 */
export function handoffPage(opts: {
	fleet: { slug: string; name: string };
	action: string;
	handoff?: { title: string; what: string; detail: string; button: string; danger: boolean; fields: Record<string, string> };
	back?: string;
	cancel: string;
	once: string;
	stepup: string;
	error?: string;
}): Html {
	const h = opts.handoff;
	const backLabel = opts.back ? 'Back to Wheelhouse' : `Back to ${opts.fleet.name}`;
	return html`<section class="card" data-handoff="${opts.action}">
		<p class="crumbs">${opts.fleet.name}${opts.back ? ' · from Wheelhouse' : ''}</p>
		<h1>${h ? h.title : 'Can’t do that'}</h1>
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		${h
			? html`<p class="lede" data-handoff-what>${h.what}</p>
				<p class="small muted">${h.detail}</p>
				<form method="post" action="/fleets/${opts.fleet.slug}/confirm/${opts.action}" data-stepup-form="${opts.stepup}">
					<input type="hidden" name="once" value="${opts.once}">
					${Object.entries(h.fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
					<input type="hidden" name="stepup" value="">
					<p class="small muted">${opts.stepup ? 'You confirm with your passkey.' : 'You’re asked to confirm it is you only if you haven’t in the last 15 minutes.'}</p>
					<div class="actions"><button class="${h.danger ? 'danger' : 'primary'}" data-handoff-confirm>${h.button}</button><a class="button ghost" href="${opts.cancel}" data-handoff-cancel>Cancel</a></div>
				</form>`
			: html`<div class="actions"><a class="button" href="${opts.cancel}" data-handoff-cancel>${backLabel}</a></div>`}
	</section>`;
}
