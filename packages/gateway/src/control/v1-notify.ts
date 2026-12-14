// A fleet's notification settings on Fleetyard v1 (docs/notifications.md): under its Settings, its event
// sources (adding GitHub with a payload URL and a secret, and each source's deliveries), its notification
// rules (when an event happens, where its fields match, notify these people as this kind), and a routing
// preview that runs sample events through the same rule code a real delivery does. Send a sample event
// sends a realistic GitHub delivery through the real path, and shows where it went and the card each
// person would see. Every member sees them; the fleet's managers change them.
import { GITHUB_EVENTS, GITHUB_KINDS } from '../events/github.js';
import { PRESETS, type EventSource, type Outcome, type Receipt } from '../events/sources.js';
import { KINDS, NOTIFY_KINDS, type NormalEvent, type NotifyKind } from '../notify/model.js';
import type { Routed } from '../notify/notifications.js';
import { filterWords, routeKind, routeWords, SHIP_RULE_KINDS, type Plan, type PlannedSend, type Route, type Rule } from '../notify/rules.js';
import { ago, html, icon, initials, raw, when, type Html } from './html.js';
import { isManager, type FleetHere } from './v1.js';

export const SETTINGS_TABS = ['general', 'sources', 'rules', 'preview'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
const SETTINGS: Record<SettingsTab, { label: string; path: string }> = {
	general: { label: 'General', path: '' },
	sources: { label: 'Event sources', path: '/sources' },
	rules: { label: 'Notification rules', path: '/rules' },
	preview: { label: 'Routing preview', path: '/preview' }
};
export const settingsPath = (slug: string, tab: SettingsTab = 'general') => `/fleets/${slug}/settings${SETTINGS[tab].path}`;

/** Settings' own tabs, over each of its pages. */
export function settingsNav(fleet: FleetHere, tab: SettingsTab): Html {
	return html`<nav class="tabs ny-tabs" aria-label="Settings">${SETTINGS_TABS.map(
		(t) => html`<a href="${settingsPath(fleet.slug, t)}" data-settings-tab="${t}"${t === tab ? raw(' aria-current="page"') : ''}>${SETTINGS[t].label}</a>`
	)}</nav>`;
}

const head = (fleet: FleetHere, title: string | Html, lede?: string | Html) =>
	html`<div class="page-head"><div><p class="mono-label">${fleet.name} · Settings</p><h1>${title}</h1>${lede ? html`<p class="lede">${lede}</p>` : ''}</div></div>`;

const managersOnly = html`<p class="small muted" data-read-only>Only the fleet’s managers change these.</p>`;
const fmt = (n: number) => n.toLocaleString('en-US');

const OUTCOME: Record<Outcome, { label: string; tone: string }> = {
	accepted: { label: 'Accepted', tone: 'tone-good' },
	held_back: { label: 'Held back', tone: 'tone-off' },
	limited: { label: 'Limited', tone: 'tone-warn' },
	bad_signature: { label: 'Bad signature', tone: 'tone-bad' },
	too_large: { label: 'Too large', tone: 'tone-bad' },
	replay: { label: 'Replay', tone: 'tone-off' },
	test: { label: 'Test', tone: 'tone-work' }
};

/** A kind's chip, coloured as Wheelhouse colours its card's edge. */
export const kindChip = (kind: NotifyKind) => html`<span class="ny-kind k-${kind}" data-kind="${kind}">${KINDS[kind].label}</span>`;

/** Why a fleet's sources can't be shown: no capture host on this gateway, or events off for the fleet. */
export type SourcesOff = { why: string } | undefined;

/** What the sources page knows of a fleet. */
export interface SourcesView {
	fleet: FleetHere;
	/** The fleet's capture address; every source is a path under it. */
	address: string;
	sources: (EventSource & { last_at: number | null; accepted: number })[];
	/** The most the fleet's plan allows; null for no limit. */
	most: number | null;
	retentionDays: number | null;
}

// ---- Event sources ----

export function sourcesPage(o: { fleet: FleetHere; off?: SourcesOff; view?: SourcesView; saved?: string }): Html {
	const { fleet } = o;
	const manage = isManager(fleet.role);
	const top = html`${head(fleet, 'Event sources', 'Where events come into this fleet from outside it, such as a GitHub repo’s webhook. Each source’s rules turn its events into notifications for the fleet’s people.')}${settingsNav(fleet, 'sources')}`;
	if (o.off || !o.view) return html`${top}<section class="card" data-sources-off><h2>Events are off</h2><p>${o.off?.why ?? 'This gateway takes no events.'}</p><p class="small muted">Rules for members’ ships and the routing preview still work.</p></section>`;
	const v = o.view;
	const canAdd = manage && (v.most === null || v.sources.length < v.most);
	return html`${top}
		${o.saved ? html`<p class="notice-text" data-saved>${o.saved}</p>` : ''}
		<div class="section-head"><p class="section-label">Sources</p>${canAdd ? html`<a class="button primary" href="${settingsPath(fleet.slug, 'sources')}/new" data-add-source>${icon('add', 16)}Add a source</a>` : ''}</div>
		${v.sources.length
			? html`<section class="card v1-list" data-sources>${v.sources.map(
					(s) => html`<a class="v1-row ny-src" href="${settingsPath(fleet.slug, 'sources')}/${s.id}" data-source="${s.id}">
						<span class="v1-ico">${icon(s.preset === 'github' ? 'pr' : 'events', 20)}</span>
						<div class="grow"><strong>${s.name}</strong> ${s.paused ? html`<span class="v1-chip">Paused</span>` : ''}
							<div class="small muted">${PRESETS[s.preset].label} · ${s.last_at ? html`last delivery <span title="${when(s.last_at)}">${ago(s.last_at)}</span>` : 'nothing delivered yet'} · ${fmt(s.accepted)} accepted today</div></div>
						${icon('back', 14)}
					</a>`
				)}</section>`
			: html`<section class="card empty" data-no-sources><h2>No sources yet</h2><p>${manage ? 'Add GitHub to turn reviews asked for, failed workflows and releases into notifications.' : 'The fleet’s managers add sources.'}</p></section>`}
		${manage && !canAdd ? html`<p class="small muted" data-sources-full>This fleet has all the sources its plan allows (${fmt(v.most ?? 0)}).</p>` : ''}
		<p class="section-label">Capture address</p>
		<section class="card small" data-capture-address>
			<p class="muted">Every source is a path under this address, with a secret of its own. Each delivery must carry a valid signature for its source.</p>
			<div class="copy-row"><input class="copy mono" readonly value="${v.address}" aria-label="Capture address" data-select><button type="button" class="ghost" data-copy-button>Copy</button></div>
		</section>
		<p class="section-label">What Fleetyard keeps</p>
		<section class="card small" data-keeps><ul>
			<li><strong>Each source’s secret</strong>, sealed with a key only this gateway holds. It is shown once, when it is made or rotated.</li>
			<li><strong>A receipt for each delivery</strong>, with its small normalised event (named fields only) and who it notified. Never the body or a header. Kept ${v.retentionDays === null ? 'with no limit' : `${fmt(v.retentionDays)} days`}.</li>
		</ul></section>`;
}

/** Add a source: GitHub, or Custom (signed). */
export function addSourcePage(fleet: FleetHere): Html {
	const base = `${settingsPath(fleet.slug, 'sources')}/new`;
	return html`${head(fleet, html`Add a <em>source</em>`, 'Pick where events come from. Each source gets its own path and secret.')}${settingsNav(fleet, 'sources')}
		<div class="choices" data-presets>
			<a class="surface choice" href="${base}/github" data-preset="github"><h2>${icon('pr', 18)} GitHub</h2><p class="small">${PRESETS.github.says}</p><p class="small muted">A webhook and a secret. Nothing to install.</p></a>
			<a class="surface choice" href="${base}/custom" data-preset="custom"><h2>${icon('events', 18)} ${PRESETS.custom.label}</h2><p class="small">${PRESETS.custom.says}</p><p class="small muted">Signed with HMAC-SHA256 over the raw body.</p></a>
		</div>`;
}

/** One starter rule, as Add a source offers it. */
export interface Starter {
	key: string;
	ticked: boolean;
	name: string;
	on: string;
	as: NotifyKind;
	to: Route;
	filter: string;
}

/** Setting up a source: where it comes from, what it accepts, who gets it, then connect. */
export function newSourcePage(o: { fleet: FleetHere; preset: 'github' | 'custom'; once: string; starters: Starter[]; error?: string; values?: { name?: string; kinds?: string[] } }): Html {
	const { fleet } = o;
	const github = o.preset === 'github';
	const picked = new Set(o.values?.kinds ?? GITHUB_KINDS.filter((k) => k.kind !== 'github.pull_request.opened').map((k) => k.kind));
	return html`${head(fleet, github ? html`Connect <em>GitHub</em>` : html`Custom <em>(signed)</em>`, PRESETS[o.preset].says)}${settingsNav(fleet, 'sources')}
		<form method="post" action="${settingsPath(fleet.slug, 'sources')}" class="card ny-steps" data-new-source="${o.preset}">
			<input type="hidden" name="once" value="${o.once}"><input type="hidden" name="preset" value="${o.preset}">
			<div class="ny-step"><span class="num">1</span><div><h3>Where it comes from</h3>
				<label>Name <input name="name" required maxlength="60" value="${o.values?.name ?? ''}" placeholder="${github ? 'e.g. tidepool repo' : 'e.g. Deploy bot'}"><span class="hint">What the fleet sees it as. ${github ? 'A repo or an organisation: its webhook says which.' : ''}</span></label></div></div>
			<div class="ny-step"><span class="num">2</span><div><h3>What it accepts</h3>
				${github
					? html`<div class="ny-checks">${GITHUB_KINDS.map(
							(k) => html`<label><input type="checkbox" name="kind:${k.kind}" value="1"${picked.has(k.kind) ? raw(' checked') : ''}> <span>${k.label}<span class="hint mono">${k.kind}</span></span></label>`
						)}</div><p class="small muted">GitHub’s ping is always taken, to say it is connected. Anything else is answered 2xx and held back.</p>`
					: html`<label>Kinds <input name="kinds" maxlength="600" class="mono" value="${(o.values?.kinds ?? ['custom.*']).join(' ')}"><span class="hint">Separated by spaces: exact, such as <span class="mono">custom.deploy.finished</span>, or a prefix, such as <span class="mono">custom.deploy.*</span>.</span></label>`}</div></div>
			<div class="ny-step"><span class="num">3</span><div><h3>Who gets it</h3>
				${o.starters.length
					? html`<p class="small muted">Starter rules for what it accepts. Change them under Notification rules at any time.</p><div class="ny-checks one">${o.starters.map(
							(s) => html`<label><input type="checkbox" name="starter:${s.key}" value="1"${s.ticked ? raw(' checked') : ''}> <span>${s.name}<span class="hint">${s.filter ? `${s.filter} · ` : ''}as ${KINDS[s.as].label.toLowerCase()}, to ${routeWords(s.to)}</span></span></label>`
						)}</div>`
					: html`<p class="small muted">Add rules for its kinds under Notification rules. An event no rule matches shows in Activity only.</p>`}</div></div>
			<div class="ny-step"><span class="num">4</span><div><h3>Connect</h3><p class="small muted">Making it shows its payload URL and its secret, once${github ? ', with what to paste into GitHub' : ''}.</p></div></div>
			${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
			<div class="actions"><button class="primary">${github ? 'Make the GitHub source' : 'Make the source'}</button><a class="button ghost" href="${settingsPath(fleet.slug, 'sources')}">Cancel</a></div>
		</form>`;
}

/** The kinds a source's sample menu offers. */
export const sampleKinds = (s: EventSource) =>
	s.preset === 'github'
		? [
				{ kind: 'github.pull_request.review_requested', label: 'Review requested' },
				{ kind: 'github.workflow_run.completed', label: 'Workflow failed' },
				{ kind: 'github.release.published', label: 'Release published' },
				{ kind: 'github.pull_request.opened', label: 'PR opened' },
				{ kind: 'github.pull_request.closed', label: 'PR merged' },
				{ kind: 'github.ping', label: 'GitHub’s ping' }
			]
		: s.accept.kinds.filter((k) => !k.includes('*')).map((k) => ({ kind: k, label: k }));

/** A source's page: its payload URL and secret, how to connect it, a sample, and its deliveries. */
export function sourcePage(o: {
	fleet: FleetHere;
	source: EventSource;
	url: string;
	shown?: { secret: string; rotated: boolean };
	pinged: number | null;
	receipts: Receipt[];
	rules: number;
	retentionDays: number | null;
	createdBy?: string;
	saved?: string;
	error?: string;
}): Html {
	const { fleet, source: s } = o;
	const manage = isManager(fleet.role);
	const base = `${settingsPath(fleet.slug, 'sources')}/${s.id}`;
	const github = s.preset === 'github';
	return html`${head(fleet, s.name, html`${PRESETS[s.preset].label} · the whole fleet${s.paused ? html` · <span class="v1-chip">Paused</span>` : ''}`)}${settingsNav(fleet, 'sources')}
		${o.saved ? html`<p class="notice-text" data-saved>${o.saved}</p>` : ''}
		${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
		${o.shown
			? html`<section class="card notice" data-secret-once><h2>${o.shown.rotated ? 'New secret' : 'Source made'}: copy its secret now</h2>
					<p>This is the only time it is shown. ${o.shown.rotated ? 'The one before keeps verifying for 24 hours.' : github ? 'Paste it into GitHub’s webhook, below.' : 'Put it in the sender, then send a test.'}</p>
					<div class="copy-row"><input class="copy mono" readonly value="${o.shown.secret}" aria-label="Secret" data-select><button type="button" class="ghost" data-copy-button>Copy</button></div></section>`
			: ''}
		<p class="section-label">${github ? 'Connect it in GitHub' : 'Connect'}</p>
		<section class="card ny-fields" data-connect>
			<div class="ny-field"><span class="lab">Payload URL</span><input class="copy mono" readonly value="${o.url}" aria-label="Payload URL" data-select data-source-url><button type="button" class="ghost" data-copy-button>Copy</button></div>
			${github ? html`<div class="ny-field"><span class="lab">Content type</span><span class="mono">application/json</span></div>` : ''}
			<div class="ny-field"><span class="lab">Secret</span><span class="mono" data-secret-masked>whsec_••••••••</span>${s.previous_until ? html`<span class="v1-chip gold" data-rotating>Old one verifies until ${when(s.previous_until)}</span>` : ''}</div>
			${github
				? html`<div class="ny-field"><span class="lab">Events</span><span>Let me select individual events: <b>${GITHUB_EVENTS.join(', ')}</b></span></div>
					<p class="small muted">In the repo or organisation on GitHub: <b>Settings → Webhooks → Add webhook</b>. Paste the payload URL and the secret, pick the content type and the events, and save. GitHub sends a ping at once.</p>
					<div class="ny-connected${o.pinged ? ' on' : ''}" data-connected="${o.pinged ? 'yes' : 'no'}">${o.pinged ? html`${icon('check', 16)} Connected: GitHub’s ping arrived ${ago(o.pinged)}.` : html`<span class="v1-dot"></span> Waiting for GitHub’s ping.`}</div>`
				: html`<p class="small muted">POST JSON here, such as <span class="mono">{"kind":"deploy.finished","title":"Deployed checkout-service"}</span>, signed as below.</p>`}
			<p class="small muted mono" data-check>${PRESETS[s.preset].check}</p>
		</section>
		<div class="section-head"><p class="section-label">Send a sample event</p><a class="small" href="${settingsPath(fleet.slug, 'rules')}">${fmt(o.rules)} ${o.rules === 1 ? 'rule' : 'rules'} for this source →</a></div>
		<section class="card" data-sample>
			<p class="small muted">A canned ${github ? 'GitHub delivery' : 'delivery'}, signed with this source’s own secret, goes through the real path: signature, normalising, rules and routing. It reaches nobody, and counts against no limit.</p>
			${manage
				? html`<form method="post" action="${base}/sample" class="ny-sample-form">
						<label>Sample <select name="kind" aria-label="Sample event">${sampleKinds(s).map((k) => html`<option value="${k.kind}">${k.label}</option>`)}</select></label>
						<label class="check"><input type="checkbox" name="tome" value="1"> Send it to me as well, to try it in Wheelhouse</label>
						<button class="primary" data-send-sample>${icon('send', 16)}Send sample event</button>
					</form>`
				: managersOnly}
		</section>
		<p class="section-label">Recent deliveries</p>
		${o.receipts.length
			? html`<table class="log ny-deliveries" data-receipts>
					<thead><tr><th>When</th><th>Event</th><th>Outcome</th><th>Delivery</th><th>Notified</th></tr></thead>
					<tbody>${o.receipts.map((r) => {
						const routed = r.routed as Routed | null;
						return html`<tr data-receipt="${r.outcome}">
							<td title="${when(r.at)}">${ago(r.at)}</td>
							<td class="mono small">${r.event || routed ? html`<a href="${base}/deliveries/${r.id}">${r.kind || 'none'}</a>` : r.kind || html`<span class="muted">none</span>`}</td>
							<td><span class="pill ${OUTCOME[r.outcome]?.tone ?? 'tone-off'}">${OUTCOME[r.outcome]?.label ?? r.outcome}</span></td>
							<td class="mono small">${(r.delivery ?? '').slice(0, 20) || html`<span class="muted">none</span>`}</td>
							<td>${routed ? (routed.notified ? `${fmt(routed.notified)} · ${routed.sent.map((x) => x.to.join(', ')).join('; ')}` : routed.test ? 'you (a test)' : html`<span class="muted">nobody</span>`) : html`<span class="muted">·</span>`}</td>
						</tr>`;
					})}</tbody>
				</table><p class="small muted">Kept ${o.retentionDays === null ? 'with no limit' : `${fmt(o.retentionDays)} days`}. Never the body or a header.</p>`
			: html`<section class="card empty" data-no-receipts><h2>Nothing yet</h2><p>Deliveries to this source show here.${manage ? ' Send a sample event to see one.' : ''}</p></section>`}
		${manage
			? html`<p class="section-label">Manage</p>
				<section class="card actions-card">
					<form method="post" action="${base}/rotate" class="inline" data-confirm="${s.previous_until ? 'The secret from the last rotation stops working now. Make a new one anyway?' : 'Make a new secret? The current one keeps working for 24 hours.'}"><input type="hidden" name="confirm" value="1"><button>Rotate secret</button></form>
					<form method="post" action="${base}/${s.paused ? 'resume' : 'pause'}" class="inline"><button>${s.paused ? 'Resume' : 'Pause'}</button></form>
					<form method="post" action="${base}/delete" class="inline" data-confirm="Delete this source? Its address stops working at once, and its rules and receipts go too."><button class="danger">Delete</button></form>
				</section>`
			: ''}
		<p class="small muted">Set up ${o.createdBy ? `by ${o.createdBy} ` : ''}${ago(s.created_at)}.</p>`;
}

// ---- where an event went: a delivery, a sample, or the preview ----

const tick = (ok: boolean) => html`<span class="ny-tick ${ok ? 'ok' : 'no'}">${ok ? icon('check', 14) : '×'}</span>`;

/** A card as the recipient's Wheelhouse draws it in their Fleet thread. */
export function card(send: PlannedSend, e: NormalEvent, to?: { name: string }): Html {
	const from = e.source ? `${e.source.name} · ${e.source.preset === 'github' ? 'GitHub' : 'Custom'}` : `${e.actor.name ?? 'A member'}${e.ship ? ` · ${e.ship.name}` : ''}`;
	const pr = send.about.pr;
	return html`<div class="ny-card k-${send.kind}" data-card="${send.kind}">
		<p class="who"><span class="avatar">${initials(e.source ? e.source.name : (e.actor.name ?? '?'))}</span>${from}<span class="k">${KINDS[send.kind].chip}</span></p>
		<h4>${send.title}</h4>
		${send.body ? html`<p class="body">${send.body}</p>` : ''}
		${pr ? html`<p class="meta">${pr.repo}#${pr.number}${to ? ` · for ${to.name}` : ''} · now</p>` : to ? html`<p class="meta">for ${to.name} · now</p>` : ''}
		<div class="acts">${send.actions.map((a, i) => html`<span class="${i === 0 ? 'main' : ''}">${a.label}</span>`)}<span class="dismiss">Dismiss</span></div>
	</div>`;
}

/** What happened to an event: its normalised form, each rule, and who got what. */
export function routeView(o: { plan: Plan; title: string; sub?: Html | string; routed?: Routed | null; test?: boolean; rulesHref: string }): Html {
	const { plan } = o;
	const e = plan.event;
	const reached = plan.sends.flatMap((s) => s.recipients.map((r) => ({ r, s })));
	const skipped = plan.sends.flatMap((s) => s.skipped.map((k) => ({ k, s })));
	return html`<section class="card ny-route" data-route="${e.kind}">
		<h2>${o.title}</h2>${o.sub ? html`<p class="small muted">${o.sub}</p>` : ''}
		<div class="ny-stage"><span class="dotn">1</span><div><h3>Event</h3><p class="small muted"><span class="mono">${e.kind}</span>${e.source ? ` · ${e.source.name}` : ` · ${e.actor.name ?? 'a member'}’s ship`}${e.actor.login ? ` · by @${e.actor.login}` : ''}</p>
			<details class="ny-raw"><summary>Normalised event</summary><pre class="ny-json">${JSON.stringify(e, null, 2)}</pre></details></div></div>
		<div class="ny-stage"><span class="dotn">2</span><div><h3>Rules · ${plan.rules.filter((r) => r.matched).length} of ${plan.rules.length + plan.otherKinds} matched</h3>
			${plan.rules.length
				? plan.rules.map((r) => html`<div class="ny-verdict" data-rule-result="${r.matched ? 'matched' : 'missed'}">${tick(r.matched)}<div><strong>${r.rule.name}</strong>${r.why ? html`<div class="why">${r.why}</div>` : ''}</div></div>`)
				: html`<p class="small muted" data-no-rule>No rule reads ${e.kind}. It shows in Activity only. <a href="${o.rulesHref}">Make a rule</a></p>`}
			${plan.otherKinds ? html`<p class="small muted">${plan.otherKinds} other ${plan.otherKinds === 1 ? 'rule is' : 'rules are'} for other kinds of event.</p>` : ''}</div></div>
		<div class="ny-stage"><span class="dotn">3</span><div><h3>Who gets what · ${reached.length} ${reached.length === 1 ? 'person' : 'people'}</h3>
			${reached.map(({ r, s }) => html`<div class="ny-to" data-to="${r.login ?? r.id}"><span class="avatar">${initials(r.name)}</span><div class="grow"><div class="ttl"><b>${r.name}</b> · ${kindChip(s.kind)} ${s.title}</div><div class="via">via ${r.via}${s.usedElse ? ' (the rule’s fallback)' : ''} · ${s.rule.name}</div></div></div>`)}
			${skipped.map(({ k }) => html`<div class="ny-to skip" data-skipped><span class="avatar">${initials(k.name.replace(/^@/, ''))}</span><div class="grow"><div class="ttl">${k.name}</div><div class="via">${k.why}</div></div></div>`)}
			${!reached.length && !skipped.length ? html`<p class="small muted">Nobody: ${plan.sends.length ? 'the rules that matched found no one in the fleet.' : 'no rule matched.'}</p>` : ''}</div></div>
		${plan.sends.length
			? html`<div class="ny-stage"><span class="dotn">4</span><div><h3>In their Wheelhouse</h3>
				<div class="ny-wh"><div class="ny-wh-top">${icon('anchor', 14)} <b>Fleet</b> · on the task rail, under Health</div>
					<div class="ny-wh-thread">${plan.sends.map((s) => card(s, e, s.recipients[0]))}</div></div>
				${o.test ? html`<p class="small muted">${o.routed?.test ? html`The first card was sent to you alone, marked as a test: it is in your Wheelhouse’s Fleet thread now.` : 'Nobody was notified: this was a sample.'}</p>` : ''}</div></div>`
			: ''}
	</section>`;
}

export function deliveryPage(o: { fleet: FleetHere; source: EventSource; receipt: Receipt; plan?: Plan; rulesHref: string }): Html {
	const { fleet, source: s, receipt: r } = o;
	const routed = r.routed as Routed | null;
	return html`${head(fleet, 'A delivery', html`${s.name} · <span class="mono">${r.kind}</span> · ${when(r.at)}`)}${settingsNav(fleet, 'sources')}
		<p><a href="${settingsPath(fleet.slug, 'sources')}/${s.id}">${icon('back', 14)} ${s.name}</a></p>
		<section class="card small"><p><span class="pill ${OUTCOME[r.outcome]?.tone ?? 'tone-off'}">${OUTCOME[r.outcome]?.label ?? r.outcome}</span> Delivery <span class="mono">${r.delivery ?? 'none'}</span> · ${fmt(r.bytes)} bytes</p>
			${routed ? html`<p>${routed.notified ? `Notified ${fmt(routed.notified)}: ${routed.sent.map((x) => `${x.kind} to ${x.to.join(', ')}`).join('; ')}.` : routed.test ? 'A test: its card went to whoever sent it, alone.' : 'Nobody was notified.'}${routed.unmatched.length ? ` No member has ${routed.unmatched.map((l) => `@${l}`).join(', ')}.` : ''}</p>` : ''}</section>
		${o.plan ? routeView({ plan: o.plan, title: 'Where it goes under today’s rules', sub: 'The same rules run again over the event it kept, writing nothing.', rulesHref: o.rulesHref }) : r.event ? html`<pre class="ny-json">${JSON.stringify(r.event, null, 2)}</pre>` : ''}`;
}

export function samplePage(o: { fleet: FleetHere; source: EventSource; outcome: Outcome; plan?: Plan; event?: NormalEvent; routed?: Routed; rulesHref: string }): Html {
	const { fleet, source: s } = o;
	return html`${head(fleet, 'Sample event', html`${s.name} · <span class="pill ${OUTCOME[o.outcome].tone}">${OUTCOME[o.outcome].label}</span>`)}${settingsNav(fleet, 'sources')}
		<p><a href="${settingsPath(fleet.slug, 'sources')}/${s.id}">${icon('back', 14)} ${s.name}</a></p>
		<section class="card small ny-checked" data-sample-result="${o.outcome}">
			<div class="ny-chk">${tick(o.outcome !== 'bad_signature')} Signed with this source’s secret${s.preset === 'github' ? ' (X-Hub-Signature-256)' : ''}, checked on the raw bytes</div>
			<div class="ny-chk">${tick(o.outcome !== 'replay')} A new delivery id</div>
			<div class="ny-chk">${tick(!!o.event)} Normalised to <span class="mono">${o.event?.kind ?? 'nothing'}</span>; the body dropped</div>
			<div class="ny-chk">${tick(true)} Answered ${o.outcome === 'bad_signature' ? '401' : '202'} · its receipt is a test</div>
		</section>
		${o.plan ? routeView({ plan: o.plan, title: 'Where it went', test: true, routed: o.routed, rulesHref: o.rulesHref }) : o.event?.kind === 'github.ping' ? html`<section class="card"><p>GitHub’s ping connects the source; it is routed to nobody.</p></section>` : ''}`;
}

// ---- Notification rules ----

/** A source a rule may read: the members' ships, or one of the fleet's sources. */
export interface RuleSource {
	id: string | null;
	name: string;
	preset: 'ships' | 'github' | 'custom';
}

const ruleSentence = (r: Rule, sourceName: string) =>
	html`<span class="ny-tok ev">${sourceName} · ${r.on.replace(/^(github|ship|custom)\./, '')}</span>${Object.keys(r.filter).length ? html` where <span class="ny-tok flt">${filterWords(r.filter)}</span>` : ''} → notify <span class="ny-tok who">${routeWords(r.to)}</span>${r.else ? html`, else <span class="ny-tok who">${routeWords(r.else)}</span>` : ''} as ${kindChip(r.as)}`;

export function rulesPage(o: { fleet: FleetHere; rules: Rule[]; sources: RuleSource[]; logins: { name: string; login: string | null }[]; saved?: string; error?: string }): Html {
	const { fleet } = o;
	const manage = isManager(fleet.role);
	const base = settingsPath(fleet.slug, 'rules');
	return html`${head(fleet, 'Notification rules', 'When an event happens, where its fields match, notify these people as this kind of card. These are the fleet’s rules; each member may also set their own in Wheelhouse.')}${settingsNav(fleet, 'rules')}
		${o.saved ? html`<p class="notice-text" data-saved>${o.saved}</p>` : ''}
		${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
		${o.sources.map((src) => {
			const mine = o.rules.filter((r) => r.source_id === src.id);
			return html`<div class="section-head"><p class="section-label">${src.name}</p>${manage ? html`<a class="button" href="${base}/new?source=${src.id ?? 'ships'}" data-new-rule="${src.id ?? 'ships'}">${icon('add', 16)}Rule</a>` : ''}</div>
				<section class="card ny-rules" data-rules="${src.id ?? 'ships'}">${mine.length
					? mine.map(
							(r) => html`<div class="ny-rule${r.enabled ? '' : ' off'}" data-rule="${r.id}">
								<div><div class="says"><strong>${r.name}</strong></div><div class="says">${ruleSentence(r, src.name)}</div>
									${r.title ? html`<div class="tmpl">Title: ${r.title}</div>` : ''}</div>
								<div class="side"><span class="fired">${r.fired ? `fired ${fmt(r.fired)} ${r.fired === 1 ? 'time' : 'times'}${r.last_fired_at ? `, last ${ago(r.last_fired_at)}` : ''}` : 'not fired yet'}</span>
									${manage
										? html`<form method="post" action="${base}/${r.id}/toggle"><button class="v1-switch" role="switch" aria-checked="${r.enabled ? 'true' : 'false'}" aria-label="${r.enabled ? 'Switch off' : 'Switch on'} ${r.name}"><i></i></button></form><a class="small" href="${base}/${r.id}">Edit</a>`
										: html`<span class="v1-chip">${r.enabled ? 'On' : 'Off'}</span>`}</div>
							</div>`
						)
					: html`<p class="muted small ny-none">No rules: ${src.preset === 'ships' ? 'members’ ship events' : 'its events'} show in Activity only.</p>`}</section>`;
		})}
		<p class="section-label">When no rule matches</p>
		<section class="card small" data-unmatched><p>The event shows in the fleet’s Activity only, and nobody is notified.</p></section>
		<p class="section-label">GitHub logins</p>
		<section class="card small v1-list" data-logins>
			<p class="muted">Rules find people by the GitHub login they sign in with. A login no member has notifies nobody; the preview says so.</p>
			${o.logins.map((p) => html`<div class="v1-row"><span class="avatar">${initials(p.name)}</span><div class="grow">${p.name}</div>${p.login ? html`<span class="mono">@${p.login}</span>` : html`<span class="muted">no GitHub login</span>`}</div>`)}
		</section>
		${manage ? '' : managersOnly}`;
}

/** What the rule form shows: a rule being made or changed, as typed. */
export interface RuleForm {
	name: string;
	on: string;
	filter: Record<string, string>;
	to: string;
	toWho: string;
	else: string;
	elseWho: string;
	as: NotifyKind;
	title: string;
	body: string;
	enabled: boolean;
}

/** A route as the form picks it: its kind, and who for people or a team. */
export function routeChoice(r: Route | null): { pick: string; who: string } {
	if (!r) return { pick: '', who: '' };
	const k = routeKind(r);
	if ('role' in r) return { pick: `role:${r.role}`, who: '' };
	if ('team' in r) return { pick: 'team', who: r.team };
	if ('people' in r) return { pick: 'people', who: r.people.join(', ') };
	return { pick: k, who: '' };
}

const ROUTE_PICKS = [
	{ v: 'requested_reviewers', label: 'The requested reviewers', for: 'github' },
	{ v: 'pr_author', label: 'The PR’s author', for: 'any' },
	{ v: 'actor', label: 'Whoever did it (the member whose ship it was)', for: 'any' },
	{ v: 'fleet', label: 'Everyone in the fleet', for: 'any' },
	{ v: 'role:admin', label: 'The fleet’s managers', for: 'any' },
	{ v: 'role:owner', label: 'The fleet’s owners', for: 'any' },
	{ v: 'team', label: 'A team…', for: 'any' },
	{ v: 'people', label: 'Named members…', for: 'any' }
] as const;

const FILTER_FIELDS: Record<RuleSource['preset'], { key: string; label: string; hint: string }[]> = {
	github: [
		{ key: 'repo', label: 'Repo', hint: 'owner/name, comma for any of several' },
		{ key: 'base', label: 'Base branch', hint: 'e.g. main' },
		{ key: 'branch', label: 'Branch', hint: 'the PR’s or the run’s' },
		{ key: 'conclusion', label: 'Conclusion', hint: 'failure, timed_out, cancelled, success' },
		{ key: 'workflow', label: 'Workflow', hint: 'e.g. CI' },
		{ key: 'draft', label: 'Draft', hint: 'true or false' }
	],
	ships: [
		{ key: 'project', label: 'Project', hint: 'the task’s project, comma for several' },
		{ key: 'step', label: 'Step', hint: 'for a passage step, e.g. Landed' },
		{ key: 'repo', label: 'Repo', hint: 'the PR’s owner/name' }
	],
	custom: []
};

export function ruleFormPage(o: { fleet: FleetHere; source: RuleSource; rule?: Rule; form: RuleForm; error?: string }): Html {
	const { fleet, source: src, form: f } = o;
	const base = settingsPath(fleet.slug, 'rules');
	const kinds: { kind: string; label: string }[] = src.preset === 'ships' ? [...SHIP_RULE_KINDS] : src.preset === 'github' ? [...GITHUB_KINDS] : [];
	const picks = ROUTE_PICKS.filter((p) => p.for === 'any' || p.for === src.preset);
	const select = (name: string, value: string, none?: string) =>
		html`<select name="${name}" aria-label="${name === 'to' ? 'Notify' : 'Else'}">${none ? html`<option value="">${none}</option>` : ''}${picks.map((p) => html`<option value="${p.v}"${p.v === value ? raw(' selected') : ''}>${p.label}</option>`)}</select>`;
	return html`${head(fleet, o.rule ? 'Edit a rule' : 'New rule', html`For ${src.name}`)}${settingsNav(fleet, 'rules')}
		<form method="post" action="${o.rule ? `${base}/${o.rule.id}` : base}" class="card ny-builder" data-rule-form>
			<input type="hidden" name="source" value="${src.id ?? 'ships'}">
			<div class="ny-bgrid">
				<span class="lab">Name</span><input name="name" maxlength="80" required value="${f.name}" placeholder="e.g. Review requested → requested reviewers">
				<span class="lab">When</span>${kinds.length
					? html`<select name="on" aria-label="When">${kinds.map((k) => html`<option value="${k.kind}"${k.kind === f.on ? raw(' selected') : ''}>${k.label} · ${k.kind}</option>`)}</select>`
					: html`<input name="on" class="mono" maxlength="120" required value="${f.on}" placeholder="custom.deploy.failed" aria-label="When">`}
				<span class="lab">Only if</span><div class="ny-filters">${FILTER_FIELDS[src.preset].map(
					(x) => html`<label>${x.label} <input name="f_${x.key}" value="${f.filter[x.key] ?? ''}" placeholder="any"><span class="hint">${x.hint}</span></label>`
				)}${FILTER_FIELDS[src.preset].length ? '' : html`<span class="small muted">A Custom source’s events have no fields to filter on.</span>`}</div>
				<span class="lab">Notify</span><div class="inline">${select('to', f.to)}<input name="to_who" value="${f.toWho}" placeholder="team slug, or logins" aria-label="Which team or members"></div>
				<span class="lab">Else</span><div class="inline">${select('else', f.else, 'Nobody: drop it')}<input name="else_who" value="${f.elseWho}" placeholder="team slug, or logins" aria-label="Which team or members, else"></div>
				<span class="lab">As</span><select name="as" aria-label="As">${NOTIFY_KINDS.map((k) => html`<option value="${k}"${k === f.as ? raw(' selected') : ''}>${KINDS[k].label} · ${KINDS[k].chip}</option>`)}</select>
				<span class="lab">Title</span><div><input name="title" maxlength="200" value="${f.title}" placeholder="the kind’s own, e.g. {actor} asks you to review {repo}#{pr.number}">
					<p class="hint">Fill in from the event: <span class="mono">{actor} {repo} {pr.number} {pr.title} {pr.author} {run.name} {run.branch} {run.conclusion} {release.name} {release.tag} {member} {task.title} {step} {waiting.why}</span></p></div>
				<span class="lab">Body</span><input name="body" maxlength="400" value="${f.body}" placeholder="the kind’s own, e.g. {pr.title}">
				<span class="lab">On</span><label class="check"><input type="checkbox" name="enabled" value="1"${f.enabled ? raw(' checked') : ''}> Switched on</label>
			</div>
			<p class="small muted">The event’s own actor is never reached by everyone, a role or a team: only when the rule names them. Each person gets one card per event, from the first rule that reaches them. A login no member has notifies nobody, and the rule’s Else takes over.</p>
			${o.error ? html`<p class="error" role="alert">${o.error}</p>` : ''}
			<div class="actions"><button class="primary">${o.rule ? 'Save rule' : 'Make rule'}</button><a class="button ghost" href="${base}">Cancel</a></div>
		</form>
		${o.rule ? html`<form method="post" action="${base}/${o.rule.id}/delete" data-confirm="Delete this rule?"><button class="danger">Delete rule</button></form>` : ''}`;
}

// ---- Routing preview ----

export interface Sample {
	key: string;
	label: string;
	says: string;
}

export function previewPage(o: { fleet: FleetHere; samples: Sample[]; picked: string; plan?: Plan; note?: string }): Html {
	const { fleet } = o;
	const base = settingsPath(fleet.slug, 'preview');
	return html`${head(fleet, 'Routing preview', 'Run a sample event through this fleet’s rules and see who would get what, and why. Nothing is sent.')}${settingsNav(fleet, 'preview')}
		<div class="ny-rp">
			<nav class="ny-samples" aria-label="Samples">${o.samples.map(
				(s) => html`<a class="ny-sample" href="${base}?sample=${s.key}" aria-pressed="${s.key === o.picked ? 'true' : 'false'}" data-sample="${s.key}"><strong>${s.label}</strong><span class="small muted">${s.says}</span></a>`
			)}</nav>
			<div>${o.note ? html`<p class="small muted" data-preview-note>${o.note}</p>` : ''}${o.plan ? routeView({ plan: o.plan, title: o.samples.find((s) => s.key === o.picked)?.label ?? 'Sample', rulesHref: settingsPath(fleet.slug, 'rules') }) : ''}</div>
		</div>`;
}
