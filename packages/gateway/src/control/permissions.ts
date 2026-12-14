// Fleetyard as the fleet's console (docs/design.md, "Fleets from Wheelhouse"): a fleet's Permissions page
// (what its crews may do with its knowledge, its cloud policy and cap, its event sources), and the map of
// what moved to Wheelhouse, where each person's machines, cloud machines, knowledge and events are now.
import { LAUNCH_WHO, MAX_CAP_CENTS, whoWords, type CloudPolicy } from '../cloud-policy.js';
import type { Entitlement } from '../entitlements/resolve.js';
import type { SourceSummary } from '../events/sources.js';
import { centsWords } from '../hosted/hosted.js';
import type { Organization, OrgRole } from '../store.js';
import type { ShipAccess } from '../teams/knowledge.js';
import type { PassageStep } from '../teams/reviews.js';
import type { Role, Team } from '../teams/teams.js';
import { ago, html, icon, type Html } from './html.js';
import { crewSwitches, CREW_SWITCHES } from './teams.js';

/**
 * Where Wheelhouse is: it runs on each person's own computer, at its default address there. Fleetyard
 * never reaches it; a link here opens it in the browser on that computer.
 */
export const WHEELHOUSE = 'http://localhost:4310';

/** What moved from Fleetyard to Wheelhouse, and where it is there. */
export const MOVED: { key: string; was: string; now: string; path: string }[] = [
	{ key: 'fleets', was: 'Making or joining a fleet', now: 'Fleet → Overview: connect this Mac, then create or join', path: '/fleet' },
	{ key: 'machines', was: 'The fleet’s machines and Firstmates', now: 'Fleet → Firstmates & machines', path: '/fleet/machines' },
	{ key: 'cloud', was: 'Launching and deleting cloud machines', now: 'Fleet → Firstmates & machines → New cloud machine, each ephemeral unless you say', path: '/fleet/machines/new' },
	{ key: 'mates', was: 'Second mates', now: 'Fleet → Firstmates & machines, and Second mates', path: '/second-mates' },
	{ key: 'knowledge', was: 'The team’s dev portal', now: 'Fleet → Knowledge: cards, a catalogue, a map and Ask', path: '/fleet/knowledge' },
	{ key: 'events', was: 'The events feed, and where events reach you', now: 'Fleet → Events', path: '/fleet/events' }
];

/** The map from each old page to its new home, with a way to open it. */
export function movedMap(opts: { id?: string; here?: string } = {}): Html {
	return html`<section class="surface rows" data-moved${opts.id ? html` id="${opts.id}"` : ''}>
		${MOVED.map(
			(m) => html`<div class="lrow" data-moved-row="${m.key}"${m.key === opts.here ? ' aria-current="true"' : ''}>
				<div><strong>${m.was}</strong><div class="small muted">${m.now}</div></div>
				<a class="go" href="${WHEELHOUSE}${m.path}" target="_blank" rel="noopener">Open in Wheelhouse ↗</a>
			</div>`
		)}
	</section>
	<p class="small muted">Wheelhouse runs on your own computer: these links open it there. Who is in the fleet, their roles, what they may do, billing and the audit log stay here, and so do your sign-in and your paired machines.</p>`;
}

/** A page that moved: what it was, and where it is now. */
export function movedPage(here?: string): Html {
	const m = MOVED.find((x) => x.key === here);
	return html`<p class="mono-label">Moved to Wheelhouse</p>
		<div class="page-head"><div><h1>${m ? m.was : 'This page'} is in <em>Wheelhouse</em> now</h1>
			<p class="lede">${m ? html`It is ${m.now}.` : ''} Fleetyard is the fleet’s console: its people, permissions, billing and audit.</p></div>
			${m ? html`<div class="actions"><a class="button primary" href="${WHEELHOUSE}${m.path}" target="_blank" rel="noopener" data-moved-open>Open in Wheelhouse ↗</a></div>` : ''}</div>
		<p class="section-label">Moved to Wheelhouse</p>
		${movedMap({ here })}`;
}

/** A fleet's event sources, as the Permissions page lists them. */
export interface SourcesView {
	on: boolean;
	/** Why there are none, when events are off. */
	why?: string;
	sources: SourceSummary[];
}

export function permissionsPage(opts: {
	fleet: Organization & { role: OrgRole };
	manage: boolean;
	teams: {
		team: Team;
		role: Role | undefined;
		crews: Record<(typeof CREW_SWITCHES)[number]['key'], Entitlement>;
		/** For its owners and admins: which ships reach its knowledge, which were taken away, its must-have steps, and whether its knowledge store can be made again. */
		manage?: { ships: ShipAccess[]; blocked: Blocked[]; steps: PassageStep[]; retry: boolean };
	}[];
	/** For the company fleet's owners and admins: its email domains and its must-have steps for every team. */
	company?: { domains: string[]; steps: PassageStep[] };
	policy: CloudPolicy;
	spentCents: number;
	/** The plan's own cap on the owner's machines, in cents, if any. */
	planCap: number | null;
	events: SourcesView;
	saved?: string;
	error?: string;
	now?: number;
}): Html {
	const { fleet, manage, policy } = opts;
	const now = opts.now ?? Date.now();
	const base = `/fleets/${fleet.slug}`;
	const off = manage ? '' : ' disabled';
	const capDollars = policy.capCents === null ? '' : String(Math.round(policy.capCents / 100));
	const pct = policy.capCents ? Math.min(100, Math.round((opts.spentCents / policy.capCents) * 100)) : 0;
	return html`<p class="mono-label">${fleet.name} · Permissions</p>
		<div class="page-head"><div><h1>What the fleet <em>may do</em></h1>
			<p class="lede">What crews may do with the team’s knowledge, who may launch cloud machines and how much they may spend, and where events come from. ${manage ? 'Owners and admins change these.' : 'Only an owner or admin changes these.'}</p></div></div>
		${opts.error ? html`<div class="callout warn" role="alert"><p>${opts.error}</p></div>` : ''}
		${opts.saved ? html`<div class="callout" role="status" data-saved><p>${opts.saved}</p></div>` : ''}

		<p class="section-label" id="knowledge">Crew knowledge</p>
		${opts.teams.length
			? opts.teams.map(
					(t) => html`<section class="card" data-crew-team="${t.team.slug}">
						<div class="box-head"><h2>${t.team.name}</h2><a class="small" href="/teams/${t.team.slug}/settings">Team settings</a></div>
						${crewSwitches({ team: t.team, role: t.role, crews: t.crews, next: `${base}/permissions` })}
					</section>`
				)
			: html`<section class="card"><p class="small muted">${fleet.kind === 'company' ? 'This fleet has no team you are on.' : 'A personal fleet has no team knowledge of its own.'}</p></section>`}
		<p class="small muted">Reading the team’s knowledge is always on for its members’ crews. Sharing your remote access with the fleet is never on: each machine’s owner alone opens it.</p>
		${opts.teams.map((t) => (t.manage ? accessSection(base, t.team, t.manage, opts.teams.length > 1) : ''))}
		${opts.company || opts.teams.some((t) => t.manage)
			? html`<p class="section-label" id="steps">Review must-haves</p>
				<p class="small muted">Each step names the GitHub check that proves it. One that blocks merges needs that check required in branch protection.</p>
				${opts.company ? stepsCard(`${base}/steps`, 'Every team', opts.company.steps) : ''}
				${opts.teams.map((t) => (t.manage ? stepsCard(`${base}/teams/${t.team.slug}/steps`, opts.teams.length > 1 || opts.company ? t.team.name : 'The team', t.manage.steps) : ''))}`
			: ''}
		${opts.company
			? html`<p class="section-label" id="company">Company</p>
				<section class="card compact" data-company>
					<form method="post" action="${base}/company" class="inline-add">
						<input name="name" required maxlength="60" aria-label="Name" value="${fleet.name}">
						<input name="domains" maxlength="300" aria-label="Email domains" value="${opts.company.domains.join(', ')}" placeholder="Email domains, such as acme.com">
						<button class="primary">Save</button>
					</form>
					<p class="small muted">Anyone with a verified email at one of these reads the fleet’s knowledge as a Viewer.</p>
				</section>`
			: ''}

		<p class="section-label" id="cloud">Cloud machines</p>
		<section class="card fleet-team-fields" data-cloud-policy>
			<p class="small muted">People launch cloud machines for ${fleet.name} from Wheelhouse (Fleet → Firstmates &amp; machines), each approved with their own passkey here. This is what they may do.</p>
			<form method="post" action="${base}/permissions/cloud">
				<label class="check"><input type="checkbox" name="enabled" value="1"${policy.enabled ? ' checked' : ''}${off}> Cloud machines on</label>
				<p class="small muted">Off, nobody launches one for this fleet. Machines already running keep running.</p>
				<div class="grid-form">
					<label>Who may launch one
						<select name="who"${off}>${LAUNCH_WHO.map((w) => html`<option value="${w}"${policy.who === w ? ' selected' : ''}>${whoWords(w)}</option>`)}</select></label>
					<label>Monthly cap, in US dollars
						<input name="cap" inputmode="numeric" pattern="[0-9]*" value="${capDollars}" placeholder="No cap"${off}>
						<span class="hint">For what is launched for this fleet. Past it, those machines stop and nobody launches more until next month.${opts.planCap !== null ? html` Each person’s plan also caps their own machines at ${centsWords(opts.planCap)} a month.` : ''}</span></label>
				</div>
				<label class="check"><input type="checkbox" name="ephemeral" value="1"${policy.ephemeralDefault ? ' checked' : ''}${off}> New machines are ephemeral</label>
				<p class="small muted">An ephemeral machine is deleted once it goes idle, not stopped, so it costs nothing after. Whoever launches one can switch it per machine in Wheelhouse.</p>
				${manage ? html`<button class="primary">Save</button>` : ''}
			</form>
			<dl class="facts" data-cloud-spend>
				<div><dt>Launched for ${fleet.name} this month</dt><dd>${centsWords(opts.spentCents)}${policy.capCents !== null ? html` of ${centsWords(policy.capCents)} (${pct}%)` : ''}</dd></div>
				<div><dt>Last changed</dt><dd>${policy.saved ? ago(policy.updatedAt, now) : 'Never: the defaults'}</dd></div>
			</dl>
		</section>

		<p class="section-label" id="sources">Event sources</p>
		<section class="card" data-event-sources>
			${opts.events.on
				? html`<p class="small muted">Where the fleet’s events come from, each with its own address and secret. Each person chooses where events reach them in Wheelhouse (Fleet → Events).</p>
					${opts.events.sources.length
						? html`<div class="rows">${opts.events.sources.map(
								(s) => html`<a class="lrow" href="/events/${fleet.slug}/s/${s.id}/setup" data-source="${s.id}"><div><strong>${s.name}</strong>${s.paused ? html` <span class="pill">Paused</span>` : ''}<div class="small muted">${s.preset} · ${s.last_at ? `last event ${ago(s.last_at, now)}` : 'no events yet'}</div></div><span class="go">Set up →</span></a>`
							)}</div>`
						: html`<p class="small muted">None yet.</p>`}
					<div class="actions">${manage ? html`<a class="button primary" href="/events/${fleet.slug}/new">${icon('add', 16)} Add a source</a>` : ''}<a class="button" href="/events/${fleet.slug}">Capture address and receipts</a><a class="button" href="/events/${fleet.slug}/limits">Limits</a></div>`
				: html`<p class="small muted" data-events-off>${opts.events.why ?? 'This gateway takes no events.'}</p>`}
		</section>`;
}

/** A ship a team's owners or admins took knowledge access from. */
export interface Blocked {
	device_id: string;
	ship: string;
	person: string;
	at: number;
}

/** A team's knowledge store, if it needs making again, and the ships that reach it (docs/teams.md, "A ship's knowledge access"). */
function accessSection(base: string, team: Team, m: NonNullable<Parameters<typeof permissionsPage>[0]['teams'][number]['manage']>, named: boolean): Html {
	const at = `${base}/teams/${team.slug}`;
	return html`<section class="card compact" data-knowledge="${team.slug}">
		<h3>${named ? html`${team.name}: ships with knowledge access` : 'Ships with knowledge access'}</h3>
		${m.retry
			? html`<div class="lrow" data-docket-retry><div><strong>Knowledge store ${team.docket_state === 'failed' ? 'failed' : 'not made yet'}</strong>${team.docket_error ? html`<div class="small muted">${team.docket_error}</div>` : ''}</div>
					<form method="post" action="${at}/docket/retry"><button>Try again</button></form></div>`
			: ''}
		<div class="rows">
			${m.ships.map(
				(s) => html`<div class="lrow" data-knowledge-ship="${s.device_id}"><div><strong>${s.ship}</strong> <span class="small muted">${s.person}</span></div>
					<form method="post" action="${at}/knowledge/${s.device_id}/block"><button class="danger">Take away</button></form></div>`
			)}
			${m.blocked.map(
				(b) => html`<div class="lrow" data-knowledge-blocked="${b.device_id}"><div><strong>${b.ship}</strong> <span class="small muted">${b.person} · taken away ${ago(b.at)}</span></div>
					<form method="post" action="${at}/knowledge/${b.device_id}/allow"><button>Give back</button></form></div>`
			)}
			${m.ships.length || m.blocked.length ? '' : html`<p class="small muted">No ship has used it in the last hour.</p>`}
		</div>
	</section>`;
}

/** One list of must-have steps, with moving, blocking, removing and adding one (docs/teams.md, "Reviews between ships"). */
function stepsCard(action: string, title: string, steps: PassageStep[]): Html {
	const act = (s: PassageStep, verb: string, label: string, cls = 'ghost') => html`<form method="post" action="${action}/${s.id}/${verb}"><button class="${cls}">${label}</button></form>`;
	return html`<section class="card compact" data-steps="${action}">
		<h3>${title}</h3>
		<div class="rows">
			${steps.map(
				(s, n) => html`<div class="lrow" data-step="${s.label}">
					<div><strong>${s.label}</strong> <span class="small muted mono">${s.check_name}</span>${s.blocks_merge ? html` <span class="pill">Blocks merges</span>` : ''}</div>
					<div class="actions">${n > 0 ? act(s, 'up', '↑') : ''}${n < steps.length - 1 ? act(s, 'down', '↓') : ''}${act(s, s.blocks_merge ? 'unblock' : 'block', s.blocks_merge ? 'Stop blocking' : 'Block merges')}${act(s, 'remove', 'Remove', 'danger')}</div>
				</div>`
			)}
		</div>
		<form method="post" action="${action}" class="inline-add" data-add-step>
			<input name="label" required maxlength="60" aria-label="Step" placeholder="New step, such as Security scan">
			<input name="check" required maxlength="100" class="mono" aria-label="Check that proves it" placeholder="Its check, such as snyk-scan">
			<label class="check"><input type="checkbox" name="blocks" value="1"> Blocks merges</label>
			<button>Add</button>
		</form>
	</section>`;
}

/** A cap typed in dollars: cents, null for none, or undefined when it isn't a cap. */
export function capCents(v: unknown): number | null | undefined {
	const s = String(v ?? '').trim().replace(/^\$/, '');
	if (!s) return null;
	if (!/^\d{1,7}$/.test(s)) return undefined;
	const cents = Number(s) * 100;
	return cents <= MAX_CAP_CENTS ? cents : undefined;
}
