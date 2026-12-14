// Fleetyard's Events pages (docs/events.md): a fleet's capture address and sources, adding one, a
// source's Setup, Accepts, Limits and Receipts, and what the fleet lets in. A source's secret shows
// once, when it is made or rotated, and is masked everywhere else.
import type { Entitlement } from '../entitlements/resolve.js';
import { BURST, PRESETS, SOURCE_CEILINGS, daySharePortion, type EventSource, type Outcome, type Receipt, type SourceSummary } from '../events/sources.js';
import type { OrgRole, Organization } from '../store.js';
import { ago, html, icon, when, type Html } from './html.js';

export type SourceTab = 'setup' | 'accepts' | 'limits' | 'receipts';
export const SOURCE_TABS: SourceTab[] = ['setup', 'accepts', 'limits', 'receipts'];
const TAB_LABEL: Record<SourceTab, string> = { setup: 'Setup', accepts: 'What it accepts', limits: 'Limits', receipts: 'Receipts' };

const OUTCOME: Record<Outcome, { label: string; tone: string }> = {
	accepted: { label: 'Accepted', tone: 'tone-good' },
	held_back: { label: 'Held back', tone: 'tone-off' },
	limited: { label: 'Limited', tone: 'tone-warn' },
	bad_signature: { label: 'Bad signature', tone: 'tone-bad' },
	too_large: { label: 'Too large', tone: 'tone-bad' },
	replay: { label: 'Replay', tone: 'tone-off' },
	test: { label: 'Test', tone: 'tone-work' }
};

const ROLE_LABEL: Record<OrgRole, string> = { owner: 'Owner', admin: 'Admin', billing: 'Billing', member: 'Member' };
const fmt = (n: number) => n.toLocaleString('en-US');

/** Who may add and change a fleet's sources (docs/events.md, "Who may add sources"). */
export const canManageSources = (role: OrgRole | undefined) => role === 'owner' || role === 'admin';

export interface FleetView {
	org: Organization;
	role: OrgRole;
	/** The fleet's capture address: every source is a path under it. */
	address: string;
	events: Entitlement<'events'>;
	/**
	 * Ships sending events: `allowed` when the plan and the operator let the fleet choose, `on` once an
	 * owner or admin has allowed it (docs/events.md, "Ships sending events"), `kinds` the ones they may send.
	 */
	send: { allowed: boolean; on: boolean; kinds: readonly string[] };
	/**
	 * The ships its events reach (docs/design.md, "Machines as grants"): the machines connected to an
	 * organisation fleet, or every machine of a personal fleet's owner. A removed machine is not one.
	 */
	ships: number;
}

const fleetBase = (v: { org: Organization }) => `/events/${v.org.slug}`;
const sourceBase = (v: { org: Organization }, s: EventSource) => `${fleetBase(v)}/s/${s.id}`;
const sourceUrl = (v: FleetView, s: EventSource) => `${v.address}/${s.hook_path}`;
const fleetName = (org: Organization) => (org.kind === 'personal' ? 'Your own fleet' : org.name);

function head(v: FleetView, title: Html | string, lede?: Html | string, crumbs: { href: string; label: string }[] = []): Html {
	return html`<p class="crumbs"><a href="/events">Events</a> / ${crumbs.length ? html`<a href="${fleetBase(v)}">${fleetName(v.org)}</a>` : fleetName(v.org)}${crumbs.map((c, i) => html` / ${i === crumbs.length - 1 ? c.label : html`<a href="${c.href}">${c.label}</a>`}`)}</p>
		<div class="page-head"><div><h1>${title}</h1>${lede ? html`<p class="lede">${lede}</p>` : ''}</div></div>`;
}

/** A count against its limit, as a meter; none when there is no limit. */
function meter(label: string, used: number, limit: number | null): Html {
	const pct = limit ? Math.min(100, Math.round((used / limit) * 100)) : 0;
	return html`<div class="surface stat meter-stat" data-meter="${label}">
		<div class="k">${label}</div>
		<div class="v">${fmt(used)}<small>${limit === null ? 'no limit' : `of ${fmt(limit)}`}</small></div>
		${limit === null ? '' : html`<progress class="meter${pct >= 80 ? ' high' : ''}" max="${limit}" value="${Math.min(used, limit)}" aria-label="${label}">${pct}%</progress>`}
	</div>`;
}

/** /events: the fleets you are in, each to its Events page. */
export function fleetsPage(fleets: (Organization & { role: OrgRole })[]): Html {
	return html`<div class="page-head"><div><h1><em>Events</em></h1><p class="lede">Events come into a fleet at its capture address, from the sources its owners and admins set up. Pick a fleet.</p></div></div>
		<div class="machines">${fleets.map(
			(f) => html`<a class="surface machine" href="/events/${f.slug}" data-fleet="${f.slug}">
				<div class="machine-head"><h2>${fleetName(f)}</h2><span class="role-chip">${ROLE_LABEL[f.role]}</span></div>
				<p class="meta">${f.kind === 'personal' ? 'A fleet of one: you' : 'A company fleet'} · <span class="mono">${f.slug}</span></p>
			</a>`
		)}</div>`;
}

/** Why events are off for a fleet, in a card: the standard switched-off card. */
export function eventsOff(v: { org: Organization; events: Entitlement<'events'> }, by?: string): Html {
	const reason: Record<string, string> = {
		not_on_this_gateway: 'This gateway takes no events.',
		suspended: 'This fleet is suspended.',
		not_in_plan: 'Events aren’t in this fleet’s plan yet.',
		invite_only: 'Events are by invite on this fleet’s plan.',
		off_by_org: 'An owner or admin switched events off for this fleet.',
		off_by_team: 'Events are switched off for this team.',
		needs_role: 'Events need another role in this fleet.'
	};
	return html`<p class="crumbs"><a href="/events">Events</a> / ${fleetName(v.org)}</p>
		<section class="card" data-events-off>
			<h1>Events are off</h1>
			<p>${reason[v.events.reason ?? ''] ?? 'Events are off for this fleet.'}</p>
			${by || v.events.why ? html`<p class="muted small">${by ? `Switched off by ${by}` : ''}${by && v.events.why ? ': ' : ''}${v.events.why ?? ''}</p>` : ''}
			<p><a href="/events">Back to Events</a></p>
		</section>`;
}

/** A fleet's Events page: its capture address, its sources, its limits and what Fleetyard keeps. */
export function eventsPage(v: FleetView, o: { sources: SourceSummary[]; today: number; admins: { name: string; role: OrgRole }[] }): Html {
	const manage = canManageSources(v.role);
	const { limits } = v.events;
	const canAdd = manage && (limits.sources === null || o.sources.length < limits.sources);
	return html`${head(v, html`<em>Events</em>`, 'What comes into this fleet, from where, and what the gateway did with it. Events are checked here first; nothing reaches a ship that doesn’t pass.')}
		<p class="section-label">Capture address</p>
		<section class="card" data-capture-address>
			<p class="small muted">Every source is a path under this address, with a secret of its own. The address alone lets nobody in: each event must carry a valid signature for its source.</p>
			<div class="copy-row"><input class="copy mono" readonly value="${v.address}" aria-label="Capture address" data-select><button type="button" class="ghost" data-copy-button>Copy</button></div>
		</section>

		<div class="section-head"><p class="section-label">Sources</p>${canAdd ? html`<a class="button primary" href="${fleetBase(v)}/new" data-add-source>${icon('add', 16)}Add a source</a>` : ''}</div>
		${o.sources.length
			? html`<table class="log" data-sources>
					<thead><tr><th>Source</th><th>Scope</th><th>Last event</th><th class="num">Accepted</th><th class="num">Held back</th><th class="num">Refused</th></tr></thead>
					<tbody>${o.sources.map(
						(s) => html`<tr data-source="${s.id}">
							<td><a href="${sourceBase(v, s)}/setup"><strong>${s.name}</strong></a><br><span class="small muted">${PRESETS[s.preset].label}</span>
								${s.paused ? html` <span class="pill tone-off">Paused</span>` : ''}
								${s.bad_signatures >= 5 && s.bad_signatures > s.accepted ? html` <span class="pill tone-bad" data-failing>Failing signatures</span>` : ''}</td>
							<td>${s.team_id ? 'Team' : 'Whole fleet'}</td>
							<td>${s.last_at ? html`<span title="${when(s.last_at)}">${ago(s.last_at)}</span>` : html`<span class="muted">never</span>`}</td>
							<td class="num">${fmt(s.accepted)}</td>
							<td class="num">${fmt(s.held_back)}</td>
							<td class="num">${fmt(s.refused)}</td>
						</tr>`
					)}</tbody>
				</table>
				<p class="small muted">Counts are for the last 24 hours.</p>`
			: html`<section class="card empty" data-no-sources><h2>No sources yet</h2><p>${manage ? 'Add one: anything that can sign a POST can send this fleet events.' : 'An owner or admin of this fleet adds sources.'}</p></section>`}
		${manage && !canAdd ? html`<p class="small muted" data-sources-full>This fleet has all the sources its plan allows (${fmt(limits.sources ?? 0)}).</p>` : ''}
		${manage ? '' : askFor(o.admins)}

		<div class="section-head"><p class="section-label">This fleet’s limits</p><a class="small" href="${fleetBase(v)}/limits">${manage ? 'Change limits' : 'See limits'}</a></div>
		<div class="stats">
			${meter('Sources', o.sources.length, limits.sources)}
			${meter('Events today', o.today, limits.events_per_day)}
			<div class="surface stat" data-meter="Kept for"><div class="k">Kept for</div><div class="v">${limits.retention_days === null ? 'No limit' : `${fmt(limits.retention_days)} days`}</div></div>
			${meter('Waiting per ship', 0, limits.queue_per_ship)}
		</div>

		<p class="section-label">Who events reach</p>
		<section class="callout" data-reaches><p>${v.org.kind === 'company'
			? html`The ${v.ships === 1 ? 'machine' : `${fmt(v.ships)} machines`} connected to ${v.org.name}, on <a href="/fleets/${v.org.slug}/firstmates">Firstmates</a>. A machine removed from the fleet gets none of its events.`
			: html`Your ${v.ships === 1 ? 'machine' : `${fmt(v.ships)} machines`}.`} Events don’t reach ships yet: once this gateway delivers them, only these will.</p></section>

		<p class="section-label">What Fleetyard keeps</p>
		<section class="card small" data-keeps>
			<ul>
				<li><strong>Each source’s secret</strong>, sealed with a key only this gateway holds. It is shown once, when it is made or rotated, and never again: not in an event, a receipt, a log or any page.</li>
				<li><strong>A receipt for each delivery</strong>: when, the sender’s delivery id, the kind, what was done with it and its size. Never the body or a header. Receipts are kept ${limits.retention_days === null ? 'with no limit' : `${fmt(limits.retention_days)} days`}.</li>
				<li><strong>Only a small normalised event</strong> from each accepted delivery, on its receipt: named fields such as a title, never the body. Its source’s rules turn it into notifications for the fleet’s people; it doesn’t reach ships yet.</li>
			</ul>
		</section>`;
}

function askFor(admins: { name: string; role: OrgRole }[]): Html {
	return html`<section class="callout" data-ask-for-one><p><strong>Want a source?</strong> Ask ${admins.length ? html`${admins.map((a, i) => html`${i ? (i === admins.length - 1 ? ' or ' : ', ') : ''}${a.name} (${ROLE_LABEL[a.role].toLowerCase()})`)}` : 'an owner or admin of this fleet'} to add one. Sources are set up here, by the fleet’s owners and admins.</p></section>`;
}

/** Add a source: the presets, Custom (signed) the one this gateway has so far. */
export function addSourcePage(v: FleetView): Html {
	const later = [
		{ name: 'GitHub', says: 'Repo and org webhooks: CI, reviews asked, PRs merged.' },
		{ name: 'Slack', says: 'Mentions and direct messages, from an app made from a manifest.' },
		{ name: 'Microsoft Teams', says: 'An outgoing webhook: someone @mentions it in a channel.' }
	];
	return html`${head(v, html`Add a <em>source</em>`, 'Pick where events come from. Each source gets its own path and secret.', [{ href: '', label: 'Add a source' }])}
		<div class="choices" data-presets>
			<a class="surface choice" href="${fleetBase(v)}/new/custom" data-preset="custom">
				<h2>${PRESETS.custom.label}</h2>
				<p class="small">${PRESETS.custom.says}</p>
				<p class="small muted">Signed with HMAC-SHA256 over the raw body.</p>
			</a>
			${later.map(
				(p) => html`<div class="surface choice soon" aria-disabled="true" data-preset-later="${p.name}">
					<h2>${p.name} <span class="pill tone-off">Later</span></h2>
					<p class="small">${p.says}</p>
				</div>`
			)}
		</div>`;
}

/** Setting up a Custom (signed) source: its name and what it accepts. */
export function customSetupPage(v: FleetView, o: { once: string; error?: string; values?: { name?: string; kinds?: string } }): Html {
	return html`${head(v, html`Custom <em>(signed)</em>`, PRESETS.custom.says, [
			{ href: `${fleetBase(v)}/new`, label: 'Add a source' },
			{ href: '', label: 'Custom (signed)' }
		])}
		<section class="card">
			<form method="post" action="${fleetBase(v)}/sources" data-new-source>
				<input type="hidden" name="once" value="${o.once}">
				<input type="hidden" name="preset" value="custom">
				<ol class="steps">
					<li><strong>Where it comes from</strong>
						<label>Name <input name="name" required maxlength="60" value="${o.values?.name ?? ''}" placeholder="e.g. Deploy bot"><span class="hint">What the fleet sees it as.</span></label>
					</li>
					<li><strong>What it accepts</strong>
						<label>Kinds <input name="kinds" maxlength="600" class="mono" value="${o.values?.kinds ?? 'custom.*'}"><span class="hint">Separated by spaces or commas: exact, such as <span class="mono">custom.deploy.finished</span>, or a prefix, such as <span class="mono">custom.deploy.*</span>. A sender’s <span class="mono">kind</span> is put under <span class="mono">custom.</span>. Anything else is held back.</span></label>
					</li>
					<li><strong>Who gets it</strong>
						<p class="small muted">The machines connected to the fleet. Events reach them once this gateway delivers them.</p>
					</li>
					<li><strong>Connect</strong>
						<p class="small muted">Making it shows its address and its secret, once.</p>
					</li>
				</ol>
				${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
				<button class="primary">Make the source</button>
			</form>
		</section>`;
}

function sourceHead(v: FleetView, s: EventSource, tab: SourceTab): Html {
	return html`${head(v, s.name, html`${PRESETS[s.preset].label} · ${s.team_id ? 'a team’s source' : 'the whole fleet'}${s.paused ? html` · <span class="pill tone-off">Paused</span>` : ''}`, [{ href: '', label: s.name }])}
		<nav class="tabs" aria-label="Source">${SOURCE_TABS.map((t) => html`<a href="${sourceBase(v, s)}/${t}"${t === tab ? html` aria-current="page"` : ''}>${TAB_LABEL[t]}</a>`)}</nav>`;
}

const manageNote = html`<p class="small muted" data-read-only>Only an owner or admin of this fleet can change a source.</p>`;

/** A source's Setup tab: its address, its secret (once, or masked), how it is checked, Rotate, Pause, Send test. */
export function sourceSetupPage(v: FleetView, s: EventSource, o: { shown?: { secret: string; rotated: boolean }; tested?: Outcome; createdBy?: string; confirmRotate?: boolean }): Html {
	const manage = canManageSources(v.role);
	const base = sourceBase(v, s);
	return html`${sourceHead(v, s, 'setup')}
		${o.shown
			? html`<section class="card notice" data-secret-once>
					<h2>${o.shown.rotated ? 'New secret' : 'Source made'}: copy its secret now</h2>
					<p>This is the only time it is shown. ${o.shown.rotated ? 'The one before keeps verifying for 24 hours, so you can update the sender without missing events.' : 'Put it in the sender, then send a test.'}</p>
					<div class="copy-row"><input class="copy mono" readonly value="${o.shown.secret}" aria-label="Secret" data-select><button type="button" class="ghost" data-copy-button>Copy</button></div>
				</section>`
			: ''}
		${o.tested ? html`<div class="callout" role="status" data-tested><p>Test sent: <span class="pill ${OUTCOME[o.tested].tone}">${OUTCOME[o.tested].label}</span> ${o.tested === 'test' ? 'It passed the signature check. It is in Receipts, and went nowhere else.' : ''}</p></div>` : ''}
		<p class="section-label">Address</p>
		<section class="card">
			<div class="copy-row"><input class="copy mono" readonly value="${sourceUrl(v, s)}" aria-label="Source address" data-select data-source-url><button type="button" class="ghost" data-copy-button>Copy</button></div>
			<p class="small muted">POST JSON here, such as <span class="mono">{"kind":"deploy.finished","title":"Deployed checkout-service"}</span>. Only <span class="mono">kind</span> is read for now.</p>
		</section>
		<p class="section-label">Secret</p>
		<section class="card" data-secret>
			<p><span class="mono" data-secret-masked>whsec_••••••••</span> ${s.previous_until ? html`<span class="pill tone-work" data-rotating>The one before verifies until ${when(s.previous_until)}</span>` : ''}</p>
			<p class="small muted">Sealed with a key only this gateway holds. It can’t be shown again; rotate it to get a new one.</p>
			${o.confirmRotate
				? html`<div class="callout" role="alert" data-rotate-confirm><p>The secret from the last rotation stops working now, not after its 24 hours, if you rotate again this soon.</p></div>
					<form method="post" action="${base}/rotate"><input type="hidden" name="confirm" value="1"><button class="danger">Rotate anyway</button></form>`
				: manage
					? html`<form method="post" action="${base}/rotate" data-confirm="${s.previous_until ? 'The secret from the last rotation stops working now, not after its 24 hours. Make a new one anyway?' : 'Make a new secret? The current one keeps working for 24 hours.'}"><button>Rotate</button></form>`
					: ''}
		</section>
		<p class="section-label">How it is checked</p>
		<section class="card small" data-check>
			<p class="mono">${PRESETS[s.preset].check}</p>
			<p class="muted">Checked on the raw bytes, before anything reads them, in constant time. A bad signature is refused (401); a body over ${s.limits.max_kib} KiB too (413). Everything else is answered 2xx and counted, so the sender doesn’t switch the source off.</p>
		</section>
		${manage
			? html`<p class="section-label">Actions</p>
				<section class="card actions-card">
					<form method="post" action="${base}/test" class="inline"><button data-send-test>Send a test</button></form>
					<form method="post" action="${base}/${s.paused ? 'resume' : 'pause'}" class="inline"><button>${s.paused ? 'Resume' : 'Pause'}</button></form>
					<form method="post" action="${base}/delete" class="inline" data-confirm="Delete this source? Its address stops working at once, and its receipts go too."><button class="danger">Delete</button></form>
					<p class="small muted">Send a test signs a delivery with this source’s own secret and checks it like any other; it only writes a receipt. ${s.paused ? 'While paused, deliveries are answered 202 and nothing is kept.' : 'Pausing answers deliveries 202 and keeps nothing.'}</p>
				</section>`
			: manageNote}
		<p class="small muted">Set up ${o.createdBy ? `by ${o.createdBy} ` : ''}${ago(s.created_at)}.</p>`;
}

/** A source's Accepts tab: the kinds it takes. */
export function sourceAcceptsPage(v: FleetView, s: EventSource, o: { saved?: boolean; error?: string; kinds?: string } = {}): Html {
	const manage = canManageSources(v.role);
	return html`${sourceHead(v, s, 'accepts')}
		${o.saved ? html`<div class="callout" role="status"><p>Saved.</p></div>` : ''}
		<section class="card" data-accepts>
			<p class="small muted">Kinds, exact or a <span class="mono">prefix.*</span>. A delivery of any other kind is answered 2xx and held back.</p>
			${manage
				? html`<form method="post" action="${sourceBase(v, s)}/accepts">
						<label>Kinds <input name="kinds" class="mono" maxlength="600" value="${o.kinds ?? s.accept.kinds.join(' ')}"></label>
						${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
						<button class="primary">Save</button>
					</form>`
				: html`<ul>${s.accept.kinds.map((k) => html`<li class="mono">${k}</li>`)}</ul>${manageNote}`}
		</section>`;
}

/** A source's Limits tab: its rate, its share of the fleet's day, and its largest body. */
export function sourceLimitsPage(v: FleetView, s: EventSource, o: { saved?: boolean; error?: string; today: number } ): Html {
	const manage = canManageSources(v.role);
	const perDay = v.events.limits.events_per_day;
	const share = perDay === null ? null : daySharePortion(perDay, s.limits.day_share);
	const field = (name: keyof typeof SOURCE_CEILINGS, label: string, hint: string) =>
		html`<label>${label} <input name="${name}" type="number" min="1" max="${SOURCE_CEILINGS[name]}" value="${s.limits[name]}"${manage ? '' : ' disabled'}><span class="hint">${hint}</span></label>`;
	return html`${sourceHead(v, s, 'limits')}
		${o.saved ? html`<div class="callout" role="status"><p>Saved.</p></div>` : ''}
		<div class="stats">${meter('Accepted today', o.today, share)}</div>
		<section class="card" data-source-limits>
			<form method="post" action="${sourceBase(v, s)}/limits">
				<div class="grid-form">
					${field('per_minute', 'Deliveries a minute', `At most ${SOURCE_CEILINGS.per_minute}, in bursts of up to ${BURST}.`)}
					${field('day_share', 'Share of the fleet’s day, %', `At most ${SOURCE_CEILINGS.day_share}% of the fleet’s ${perDay === null ? 'day (it has no day limit)' : `${fmt(perDay)} a day`}.`)}
					${field('max_kib', 'Largest body, KiB', `At most ${SOURCE_CEILINGS.max_kib} KiB (1 MiB). Larger is refused with 413.`)}
				</div>
				${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
				${manage ? html`<button class="primary">Save</button>` : manageNote}
			</form>
		</section>`;
}

/** A source's Receipts tab: what came, and what was done with it. Never bodies. */
export function sourceReceiptsPage(v: FleetView, s: EventSource, receipts: Receipt[]): Html {
	return html`${sourceHead(v, s, 'receipts')}
		<p class="small muted">One for each delivery, newest first, kept ${v.events.limits.retention_days === null ? 'with no limit' : `${fmt(v.events.limits.retention_days)} days`}. A receipt never holds the body or a header.</p>
		${receipts.length
			? html`<table class="log" data-receipts>
					<thead><tr><th>When</th><th>Kind</th><th>Outcome</th><th>Delivery id</th><th class="num">Bytes</th><th class="num">Ships</th></tr></thead>
					<tbody>${receipts.map(
						(r) => html`<tr data-receipt="${r.outcome}">
							<td title="${when(r.at)}">${ago(r.at)}</td>
							<td class="mono">${r.kind || html`<span class="muted">none</span>`}</td>
							<td><span class="pill ${OUTCOME[r.outcome]?.tone ?? 'tone-off'}">${OUTCOME[r.outcome]?.label ?? r.outcome}</span></td>
							<td class="mono small">${r.delivery ?? html`<span class="muted">none</span>`}</td>
							<td class="num">${fmt(r.bytes)}</td>
							<td class="num">${fmt(r.ships)}</td>
						</tr>`
					)}</tbody>
				</table>`
			: html`<section class="card empty" data-no-receipts><h2>Nothing yet</h2><p>Deliveries to this source show here.${canManageSources(v.role) ? ' Send a test from Setup to see one.' : ''}</p></section>`}`;
}

/** The fleet's Limits page: what it lets in, narrowing what its plan allows. */
export function limitsPage(v: FleetView, o: { plan: Entitlement<'events'>; own: Readonly<Record<string, unknown>>; saved?: boolean; error?: string }): Html {
	const manage = canManageSources(v.role);
	const { limits } = v.events;
	// Empty, a field keeps the plan's own; filled, it narrows it.
	const row = (name: 'sources' | 'events_per_day' | 'retention_days', label: string, unit: string) => {
		const most = o.plan.limits[name];
		const own = typeof o.own[name] === 'number' ? (o.own[name] as number) : '';
		return html`<label>${label} <input name="${name}" type="number" min="1"${most === null ? '' : html` max="${most}"`} value="${own}" placeholder="${most === null ? 'no limit' : String(most)}"${manage ? '' : ' disabled'}><span class="hint">${most === null ? 'No limit on this plan.' : `At most ${fmt(most)}${unit ? ` ${unit}` : ''} on this plan.`} Set a lower one to narrow what comes in; leave it empty for the plan’s.</span></label>`;
	};
	return html`${head(v, html`Event <em>limits</em>`, 'What this fleet lets in. Each setting can only narrow what the plan allows; each source narrows it further.', [{ href: '', label: 'Limits' }])}
		${o.saved ? html`<div class="callout" role="status"><p>Saved.</p></div>` : ''}
		<p class="section-label">Who may add sources</p>
		<section class="card small" data-who-adds>
			<p>Owners and admins of this fleet add and change its sources.${v.org.kind === 'personal' ? ' In a fleet of one, that is you.' : ' Members see them, and ask.'}</p>
			<p class="muted">You are ${ROLE_LABEL[v.role].toLowerCase()} here.</p>
		</section>
		<p class="section-label">Presets</p>
		<section class="card small" data-allowed-presets>
			<ul>
				<li><strong>${PRESETS.custom.label}</strong>: allowed.</li>
				<li><strong>Custom (token only)</strong>: off. It is weaker than a signature; an owner or admin will be able to allow it once it exists.</li>
			</ul>
		</section>
		<form method="post" action="${fleetBase(v)}/limits" data-fleet-limits>
			<p class="section-label">Quotas and retention</p>
			<section class="card">
				<div class="grid-form">
					${row('sources', 'Sources', '')}
					${row('events_per_day', 'Events a day', 'a UTC day')}
					${row('retention_days', 'Kept for, days', 'days')}
				</div>
				<p class="small muted">Waiting per ship: ${limits.queue_per_ship === null ? 'no limit' : fmt(limits.queue_per_ship)}, from the plan.</p>
			</section>
			<p class="section-label">Ships sending events</p>
			<section class="card" data-ships-send>
				${v.send.allowed
					? html`<label class="check"><input type="checkbox" name="ships_send" value="1"${v.send.on ? ' checked' : ''}${manage ? '' : ' disabled'}> Ships in this fleet may send events</label>
						<p class="small muted">Off unless an owner or admin allows it. Even then, each ship sends nothing until its captain chooses what, and only these kinds: <span class="mono">${v.send.kinds.join(', ') || 'none'}</span>.</p>`
					: html`<p class="small muted">Ships can’t send events on this fleet’s plan.</p>`}
			</section>
			${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
			${manage ? html`<button class="primary">Save</button>` : manageNote}
		</form>`;
}
