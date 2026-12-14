// Fleet pages (docs/design.md, "Fleets"): /start with no fleet yet, making one, a fleet's home with
// its getting-started list, its people, and joining one with an invite.
import type { Organization, OrgRole } from '../store.js';
import type { Person, Waiting } from '../teams/fleets.js';
import { FLEET_ROLES, managesPeople } from '../teams/fleets.js';
import type { Role, Team, TeamInvite } from '../teams/teams.js';
import { canInviteAs, inviteLogin } from '../teams/teams.js';
import { ago, html, icon, initials, when, type Html } from './html.js';
import { SOON } from './onboarding.js';
import { movedMap } from './permissions.js';

export const ROLE_LABEL: Record<OrgRole, string> = { owner: 'Owner', admin: 'Admin', billing: 'Billing', member: 'Member' };
const ROLE_SAYS: Record<(typeof FLEET_ROLES)[number], string> = {
	owner: 'Everything an admin can, and changing anyone’s role',
	admin: 'Invites people, removes members, cancels invites',
	member: 'Connects their own machines, reads the fleet’s knowledge, sees who is in it'
};

/** /start for someone in no fleet yet: make one, or join one they were invited to. */
export function noFleetsPage(opts: { name: string; waiting: number }): Html {
	return html`<p class="mono-label">Welcome aboard, ${opts.name}</p>
		<h1>You have no <em>fleets</em> yet</h1>
		<p class="lede">A fleet is where your Firstmates meet. Make one for yourself or your team, or join one you were invited to.</p>
		<div class="bigchoice" data-no-fleets>
			<a class="surface" href="/fleets/new" data-choice="create"><span class="ic">${icon('add', 22)}</span><h2>Create a fleet</h2>
				<p class="muted">Just you, or a team you’ll invite. You’re its owner.</p>
				<span class="go">Create a fleet →</span></a>
			<a class="surface" href="/join" data-choice="join"><span class="ic">${icon('link', 22)}</span><h2>Join with an invite</h2>
				<p class="muted">${opts.waiting ? html`<strong>${opts.waiting} invite${opts.waiting === 1 ? '' : 's'} waiting</strong> for you.` : 'No invites waiting for you. Paste a link someone sent you.'}</p>
				<span class="go">${opts.waiting ? 'See your invites →' : 'Join with a link →'}</span></a>
		</div>
		<p class="section-label">In a fleet</p>
		<section class="surface rows fleet-what">
			<div class="lrow"><span class="ic">${icon('mates')}</span><div><strong>People</strong><div class="small muted">Invite them, give each a role, remove them. A fleet is a team.</div></div></div>
			<div class="lrow"><span class="ic">${icon('machines')}</span><div><strong>Firstmates and machines</strong><div class="small muted">Everyone’s Firstmate, connected through the gateway. Remote access to a machine stays with its owner.</div></div></div>
			<div class="lrow"><span class="ic">${icon('teams')}</span><div><strong>Shared knowledge</strong><div class="small muted">One knowledge base the fleet’s crews read and file to.</div></div></div>
		</section>`;
}

/** Making a fleet: just you, or a team. */
export function newFleetPage(opts: {
	once: string;
	personalOpen: boolean;
	canMake: boolean;
	docketOn: boolean;
	values?: { kind?: string; name?: string; slug?: string; emails?: string };
	error?: string;
}): Html {
	const v = opts.values ?? {};
	const kind = v.kind === 'personal' && opts.personalOpen ? 'personal' : 'team';
	return html`<p class="crumbs"><a href="/fleets">Fleets</a> / New</p>
		<h1>Create a <em>fleet</em></h1>
		${opts.error ? html`<div class="callout warn" role="alert"><p>${opts.error}</p></div>` : ''}
		<form method="post" action="/fleets" class="card" data-new-fleet>
			<input type="hidden" name="once" value="${opts.once}">
			<p class="field-label">Who is it for?</p>
			<div class="choices fleet-kinds">
				<label class="choice${opts.personalOpen ? '' : ' soon'}" data-kind="personal"><input type="radio" name="kind" value="personal"${kind === 'personal' ? ' checked' : ''}${opts.personalOpen ? '' : ' disabled'}>
					<span class="t">Just me${opts.personalOpen ? '' : html` <span class="pill tone-off">Made</span>`}</span>
					<span class="s">A personal fleet: your own machines and Firstmates, nobody to manage. One per account.</span></label>
				<label class="choice${opts.canMake ? '' : ' soon'}" data-kind="team"><input type="radio" name="kind" value="team"${kind === 'team' ? ' checked' : ''}${opts.canMake ? '' : ' disabled'}>
					<span class="t">A team</span>
					<span class="s">An organisation: people and roles, shared knowledge, and later events and cloud machines.</span></label>
			</div>
			<div class="fleet-team-fields">
				<div class="grid-form">
					<label>Fleet name <input name="name" maxlength="60" value="${v.name ?? ''}" placeholder="e.g. Harbor &amp; Vale"></label>
					<label>Address <input name="slug" maxlength="40" pattern="[a-z0-9][a-z0-9-]*" value="${v.slug ?? ''}" placeholder="harbor-vale"><span class="hint">Lower-case letters, digits and dashes. Left empty, it comes from the name.</span></label>
				</div>
				<label>Invite by email <span class="muted small">(optional)</span><textarea name="emails" rows="2" maxlength="2000" placeholder="sam@example.com, priya@example.com">${v.emails ?? ''}</textarea>
					<span class="hint">Each gets an invite to join as a member. It works once and lasts 7 days.</span></label>
				<p class="small muted">${opts.docketOn ? 'Making it makes its knowledge base (a Docket) too.' : 'This Fleetyard has no Docket set up, so the fleet has no knowledge base until it does.'} No email domain is taken: you choose who joins.</p>
			</div>
			${opts.canMake ? '' : html`<p class="small muted">You have made as many team fleets as one person can.</p>`}
			<button class="primary">Create fleet</button>
		</form>`;
}

/** One item on a fleet's getting-started list. */
interface Step {
	done: boolean;
	title: string;
	says: Html | string;
	href?: string;
	soon?: boolean;
}

/** A fleet's home: what it is, your role, and what to do next. */
export function fleetHomePage(opts: {
	fleet: Organization & { role: OrgRole };
	progress: { machines: number; people: number; invites: number; knowledge: Team['docket_state'] | undefined; events: number };
	eventsOn: boolean;
	/** Whether an owner or admin has saved its cloud policy. */
	cloudSet?: boolean;
}): Html {
	const { fleet, progress: p } = opts;
	const org = fleet.kind === 'company';
	const base = `/fleets/${fleet.slug}`;
	const steps: Step[] = [
		{ done: true, title: 'Create the fleet', says: org ? 'You and anyone you invite.' : 'Just you.' },
		{
			done: p.machines > 0,
			title: 'Connect a machine',
			says: p.machines ? `${p.machines} connected.` : org ? 'Pair one and tick this fleet, or switch on one you have paired already.' : 'In Wheelhouse on that machine: Fleet → Connect, then approve it here.',
			href: `${base}/firstmates`
		},
		...(org
			? [
					{ done: p.people > 1 || p.invites > 0, title: 'Invite people', says: p.people > 1 ? `${p.people} people.` : p.invites ? `${p.invites} invite${p.invites === 1 ? '' : 's'} waiting.` : 'By email or GitHub login, each with a role.', href: `${base}/people` },
					{
						done: p.knowledge === 'ready',
						title: 'Shared knowledge',
						says: p.knowledge === 'ready' ? 'Ready: your crews read it and file to it.' : p.knowledge === 'off' ? 'No Docket connected yet.' : 'Being made.'
					}
				]
			: []),
		...(opts.eventsOn ? [{ done: p.events > 0, title: 'Event sources', says: p.events ? `${p.events} source${p.events === 1 ? '' : 's'}.` : 'Connect GitHub, Sentry or a webhook.', href: `${base}/permissions#sources` }] : []),
		{ done: !!opts.cloudSet, title: 'Cloud machines', says: opts.cloudSet ? 'Its cloud policy is set.' : 'Say who may launch them, and the monthly cap. People launch them from Wheelhouse.', href: `${base}/permissions#cloud` }
	];
	const done = steps.filter((s) => s.done).length;
	const next = steps.find((s) => !s.done && !s.soon);
	return html`<p class="mono-label">${org ? html`Organisation · /${fleet.slug}` : 'Personal fleet'}</p>
		<div class="page-head"><div><h1>${fleetTitle(fleet.name)}</h1>
			<p class="lede">${org ? html`A shared fleet for your team. You are ${ROLE_LABEL[fleet.role]}.` : 'Your own fleet: your machines and Firstmates.'}</p></div>
			<div class="actions"><a class="button" href="${base}/firstmates">${icon('machines', 16)} Firstmates</a>${org ? html`<a class="button" href="${base}/people">${icon('mates', 16)} People</a>` : ''}<a class="button" href="${base}/permissions">${icon('admin', 16)} Permissions</a></div></div>
		<section class="card" data-getting-started>
			<div class="box-head"><h2>Getting started</h2><span class="pill">${done} of ${steps.length}</span></div>
			<ol class="checklist">
				${steps.map(
					(s) => html`<li class="${s.done ? 'done' : s === next ? 'next' : ''}" data-step="${s.title}">
						<span class="tick" aria-hidden="true"></span>
						<div><strong>${s.href && !s.done ? html`<a href="${s.href}">${s.title}</a>` : s.title}</strong>${s.soon ? html` ${SOON}` : ''}<div class="small muted">${s.says}</div></div>
					</li>`
				)}
			</ol>
		</section>
		<p class="section-label" id="moved">Moved to Wheelhouse</p>
		${movedMap()}`;
}

/** A fleet's name as a title: its last word in the accent. */
function fleetTitle(name: string): Html {
	const i = name.lastIndexOf(' ');
	return i > 0 ? html`${name.slice(0, i)} <em>${name.slice(i + 1)}</em>` : html`<em>${name}</em>`;
}

/** A fleet's people: who is in it, their roles, invites, and leaving. */
export function peoplePage(opts: {
	fleet: Organization & { role: OrgRole };
	me: string;
	people: Person[];
	invites: TeamInvite[];
	once: string;
	created?: { link: string; address: string; role: Role; mailed: boolean };
	error?: string;
}): Html {
	const { fleet } = opts;
	const role = fleet.role;
	const manage = managesPeople(role);
	const base = `/fleets/${fleet.slug}`;
	const owners = opts.people.filter((m) => m.role === 'owner').length;
	return html`<p class="crumbs"><a href="${base}">${fleet.name}</a> / People</p>
		<h1><em>People</em></h1>
		<p class="lede">Who is in ${fleet.name} and what they may do. ${opts.people.length} ${opts.people.length === 1 ? 'person' : 'people'}.</p>
		${opts.error ? html`<div class="callout warn" role="alert"><p>${opts.error}</p></div>` : ''}
		${opts.created
			? html`<section class="card notice" data-invite-created>
					<h2>Invite made</h2>
					<p>${opts.created.address
						? html`For <strong>${opts.created.address}</strong>, as ${ROLE_LABEL[opts.created.role].toLowerCase()}, once.${inviteLogin(opts.created.address) ? ' Only that GitHub account can use it.' : opts.created.mailed ? ' We emailed them the link.' : ' Send them the link.'}`
						: html`Anyone signed in can join as ${ROLE_LABEL[opts.created.role].toLowerCase()} with this link until it expires.`} It is shown only now.</p>
					<input class="copy mono" readonly value="${opts.created.link}" aria-label="Invite link" data-copy>
				</section>`
			: ''}
		${manage
			? html`<section class="card" data-fleet-invite>
					<form method="post" action="${base}/invites">
						<input type="hidden" name="once" value="${opts.once}">
						<div class="grid-form">
							<label>Who <input name="address" maxlength="200" placeholder="email or @github-login"><span class="hint">An email address gets the invite by email. Empty: a link anyone signed in can use for a week.</span></label>
							<label>As <select name="role">${(['member', 'admin'] as Role[]).filter((r) => canInviteAs(role, r)).map((r) => html`<option value="${r}">${ROLE_LABEL[r]}</option>`)}</select></label>
							<button class="primary">Send invite</button>
						</div>
					</form>
				</section>`
			: ''}
		<p class="section-label">Members</p>
		<section class="surface" data-people>
			${opts.people.map((m, i) => {
				const self = m.user_id === opts.me;
				const lastOwner = m.role === 'owner' && owners <= 1;
				const canChange = role === 'owner' && !self;
				const canRemove = !self && !lastOwner && (role === 'owner' || (role === 'admin' && (m.role === 'member' || m.role === 'billing')));
				return html`<div class="mate-row" data-person="${m.user_id}">
					<span class="avatar" data-hue="${i % 6}">${initials(m.name)}</span>
					<div>
						<div class="title"><strong>${m.name}</strong>${self ? html`<span class="badge-own">You</span>` : ''}<span class="role-chip">${ROLE_LABEL[m.role]}</span></div>
						<p class="where">${m.github_login ? `@${m.github_login} · ` : ''}joined ${ago(m.joined_at)}</p>
					</div>
					<div class="actions">
						${canChange
							? html`<form class="inline" method="post" action="${base}/people/${m.user_id}/role">
									<select name="role" aria-label="Role for ${m.name}">${FLEET_ROLES.map((r) => html`<option value="${r}"${r === m.role ? ' selected' : ''}>${ROLE_LABEL[r]}</option>`)}</select>
									<button>Change</button>
								</form>`
							: ''}
						${canRemove ? html`<form method="post" action="${base}/people/${m.user_id}/remove"><button class="danger">Remove</button></form>` : ''}
						${self && !lastOwner ? html`<form method="post" action="${base}/leave"><button class="ghost">Leave fleet</button></form>` : ''}
					</div>
				</div>`;
			})}
		</section>
		${owners <= 1 && role === 'owner' ? html`<p class="small muted">You are the only owner: make someone else an owner before you can leave.</p>` : ''}
		${manage
			? html`<p class="section-label">Waiting invites</p>
				<section class="surface rows" data-invites>
					${opts.invites.length
						? opts.invites.map(
								(i) => html`<div class="lrow" data-invite="${i.id}">
									<div><strong>${i.kind === 'link' ? 'Link' : i.address}</strong> <span class="muted small">as ${ROLE_LABEL[i.role].toLowerCase()} · expires ${when(i.expires_at)}${i.kind === 'link' ? ` · used ${i.uses} time${i.uses === 1 ? '' : 's'}` : ''}</span></div>
									<form method="post" action="${base}/invites/${i.id}/revoke"><button class="danger">Cancel</button></form>
								</div>`
							)
						: html`<p class="empty">No invites waiting.</p>`}
				</section>`
			: ''}
		<details class="more-options"><summary>What each role may do</summary><ul class="small">${FLEET_ROLES.map((r) => html`<li><strong>${ROLE_LABEL[r]}:</strong> ${ROLE_SAYS[r]}.</li>`)}</ul></details>`;
}

/** /join: invites waiting for you by name, and pasting a link someone sent. */
export function joinListPage(opts: { waiting: Waiting[]; error?: string }): Html {
	return html`<p class="crumbs"><a href="/fleets">Fleets</a> / Join</p>
		<h1>Join a <em>fleet</em></h1>
		${opts.error ? html`<div class="callout warn" role="alert"><p>${opts.error}</p></div>` : ''}
		<p class="section-label">Invites for you</p>
		<section class="surface rows" data-waiting>
			${opts.waiting.length
				? opts.waiting.map(
						(w) => html`<div class="lrow" data-waiting-invite="${w.invite.id}">
							<div><strong>${w.fleet.name}</strong> <span class="muted small">/${w.fleet.slug} · as ${ROLE_LABEL[w.invite.role].toLowerCase()}${w.inviter ? ` · from ${w.inviter}` : ''} · expires ${when(w.invite.expires_at)}</span></div>
							<div class="actions">
								<form method="post" action="/join/invites/${w.invite.id}/accept"><button class="primary">Accept</button></form>
								<form method="post" action="/join/invites/${w.invite.id}/decline"><button class="ghost">Decline</button></form>
							</div>
						</div>`
					)
				: html`<p class="empty">No invites waiting for your email addresses or GitHub login.</p>`}
		</section>
		<p class="section-label">Have a link?</p>
		<section class="card">
			<form method="post" action="/join" class="inline" data-join-link>
				<input name="link" maxlength="400" placeholder="Paste the invite link" aria-label="Invite link">
				<button>Open</button>
			</form>
		</section>`;
}

/** One invite, by its link: whose fleet, as what, and what joining shares. */
export function fleetInvitePage(opts: { name: string; fleet: { name: string; slug: string }; role: Role; inviter?: string; token: string; already: boolean }): Html {
	return html`<p class="mono-label">Invitation</p>
		<h1>${opts.name}, <em>${opts.fleet.name}</em> invited you</h1>
		<section class="card" data-fleet-invite-show>
			<p><strong>${opts.fleet.name}</strong> <span class="muted">/${opts.fleet.slug}${opts.inviter ? ` · invited by ${opts.inviter}` : ''} · as ${ROLE_LABEL[opts.role].toLowerCase()}</span></p>
			<p class="section-label">Joining shares</p>
			<ul class="small">
				<li><strong>Your Firstmate’s status</strong>: online, tasks in progress, decisions waiting. Never your terminals.</li>
				<li><strong>Only the machines you connect</strong>: you choose, and can take any of them back.</li>
				<li><strong>The fleet’s knowledge</strong>: your crews read it and can file to it.</li>
			</ul>
			${opts.already
				? html`<p>You are in this fleet already. <a href="/fleets/${opts.fleet.slug}">Open it</a>.</p>`
				: html`<div class="actions"><form method="post" action="/join/${opts.token}"><button class="primary">Accept and join</button></form><a class="button ghost" href="/fleets">Not now</a></div>`}
		</section>`;
}
