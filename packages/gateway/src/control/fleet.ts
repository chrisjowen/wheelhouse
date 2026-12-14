// The fleet pages: machines (your own and hosted ones), adding a machine, a hosted machine, mates
// and billing. Each function renders a page body; the control plane loads the data and sends it.
import { BRAND } from '../brand.js';
import { AGENTS, answersWords, storedAnswers } from '../hosted/agents.js';
import { dollars, IDLE_STOP, IDLE_WARN, INCLUDED_HOURS, REGIONS, SIZES, isPlan, isSize, type Size } from '../hosted/catalog.js';
import { centsWords, MOVING, NEVER_PAIRED, pairing, resizable, type FleetSpend, type GithubOnMachine } from '../hosted/hosted.js';
import { LIMITS, machineSlug as machineSlugOf, sshShortCode } from '../protocol.js';
import type { HomeActivity } from '../protocol.js';
import type { Device, HostedMachine, Mate, MateLaunch, SshKey } from '../store.js';
import { ago, html, icon, initials, raw, when, type Html } from './html.js';
import { offChoice, SOON, type CloudOff } from './onboarding.js';

export type Tone = 'good' | 'work' | 'warn' | 'off' | 'bad';

/** One machine as the pages show it, whichever kind. */
export interface MateView extends Mate {
	/** Device name for a registered second mate's Firstmate. */
	parentName?: string;
	/** The latest reported task count for its home; absent when the home is not reported. */
	homeTasks?: number;
}

export interface LinkedComputerView {
	key: SshKey;
	device: Device;
	machineId: string;
	machineName: string;
	shortCode: string;
	approved: boolean;
	approvedAt?: number;
	passkeyName?: string;
	tookApproval: boolean;
	refusal?: string;
	liveConnections: number;
	lastUsedAt: number | null;
}

export interface MachineView {
	/** 'device:<id>' for your own, 'hosted:<id>' for a hosted one. */
	ref: string;
	kind: 'own' | 'hosted';
	name: string;
	device?: Device;
	hosted?: HostedMachine;
	/** Its connector is up, so Open goes through. */
	reachable: boolean;
	/** A Firstmate runs on it, so second mates can report to it. */
	firstmate: boolean;
	status: { word: string; tone: Tone };
	/** Hosted only: this month's running hours and cost. */
	usage?: { hours: number; cost: number; included: number };
	/** Hosted, auto-stop and running: when it stops if nothing uses it. */
	stopsAt?: number;
	/** Hosted and coming up: about how long that takes, in ms. */
	expectedMs?: number;
	/** Hosted: Open woke it, so its page opens it once it is reachable. */
	opening?: boolean;
	/** Hosted, on its own page: whether it holds its owner's GitHub credentials. */
	github?: { state: GithubOnMachine; reason?: string };
	/** No Stop action until the connector is reachable and its work/activity snapshot is clear. */
	drainBlocked?: boolean;
}

export function hostedStatus(m: HostedMachine, reachable: boolean): { word: string; tone: Tone } {
	switch (m.state) {
		case 'provisioning':
			return { word: 'Provisioning', tone: 'work' };
		case 'starting':
			return { word: 'Connecting', tone: 'work' };
		case 'running':
			return reachable ? { word: 'Reachable', tone: 'good' } : { word: 'Connecting', tone: 'work' };
		case 'stopping':
			return { word: 'Stopping', tone: 'warn' };
		case 'stopped':
			// EC2 reports a hibernated instance as stopped too; only the record knows its memory was kept.
			return { word: m.hibernated_at ? 'Hibernated' : 'Stopped', tone: 'off' };
		case 'deleting':
			return { word: 'Deleting', tone: 'bad' };
		case 'deleted':
			return { word: 'Deleted', tone: 'off' };
		default:
			return { word: 'Failed', tone: 'bad' };
	}
}

const pill = (s: { word: string; tone: Tone }, attrs: Html | '' = '') => html`<span class="pill tone-${s.tone}" ${attrs}>${s.word}</span>`;

/** A monogram tinted by one of six quiet hues, picked from the name. */
export function avatar(name: string, square = false): Html {
	const hue = [...name].reduce((a, c) => a + c.charCodeAt(0), 0) % 6;
	return html`<span class="avatar${square ? ' sq' : ''}" data-hue="${hue}">${initials(name)}</span>`;
}

const sizeOf = (m: HostedMachine) => (isSize(m.size) ? SIZES[m.size] : SIZES.small);
const regionOf = (m: HostedMachine) => REGIONS[m.region] ?? { label: m.region, where: m.region, open: false };
const planWords = (plan: string) => (plan === 'always' ? 'Always on' : 'Stops after 4 h idle');
const hours = (h: number) => (h < 10 ? h.toFixed(1).replace(/\.0$/, '') : String(Math.round(h)));

function duration(ms: number): string {
	const m = Math.max(0, Math.round(ms / 60_000));
	if (m < 60) return `${m} min`;
	const h = Math.floor(m / 60);
	return m % 60 ? `${h} h ${m % 60} min` : `${h} h`;
}

// ---- machines overview ----

export function statsStrip(views: MachineView[], mates: MateView[]): Html {
	const hosted = views.filter((v) => v.kind === 'hosted');
	const running = hosted.filter((v) => v.hosted!.state === 'running').length;
	const cost = hosted.reduce((s, v) => s + (v.usage?.cost ?? 0), 0);
	const counted = views.filter((v) => v.status.word !== 'Linked computer');
	const up = counted.filter((v) => v.reachable).length;
	const registered = mates.filter((m) => m.home);
	const working = registered.filter((m) => (m.homeTasks ?? 0) > 0).length;
	const idle = registered.filter((m) => m.homeTasks === 0).length;
	const waiting = registered.filter((m) => m.homeTasks === undefined).length;
	const mateNote = registered.length ? (working ? `${working} working` : idle ? `${idle} idle` : `${waiting} not running`) : 'planned';
	return html`<div class="stats">
		<div class="surface stat"><div class="k">Up now</div><div class="v">${up}<small>of ${counted.length}</small></div></div>
		<div class="surface stat"><div class="k">Hosted running</div><div class="v">${running}<small>of ${hosted.length}</small></div></div>
		<div class="surface stat"><div class="k">Second mates</div><div class="v">${mates.length}<small>${mateNote}</small></div></div>
		<div class="surface stat"><div class="k">This month</div><div class="v">${dollars(cost)}<small>estimated</small></div></div>
	</div>`;
}

export function mateState(m: MateView): { word: string; tone: Tone } {
	if (!m.home || m.homeTasks === undefined) return { word: 'Not running', tone: 'off' };
	return m.homeTasks > 0 ? { word: `Working · ${m.homeTasks} tasks`, tone: 'work' } : { word: 'Idle', tone: 'good' };
}

/** The mates on a machine, as a short list for its card. */
export function onIt(v: MachineView, mates: MateView[]): Html {
	const here = mates.filter((m) => m.machine_ref === v.ref);
	const items = [
		...(v.firstmate ? [html`<li>${dot(v.reachable ? 'good' : 'off')}<span>Firstmate <span class="role">its own</span></span></li>`] : []),
		...here.map((m) =>
			m.home
				? html`<li>${dot(mateState(m).tone)}<span class="grow"><a href="/mates#${m.id}">${m.name}</a> <span class="role">second mate</span><br><span class="who-for">for the Firstmate on ${m.parentName ?? 'a computer'} · ${mateState(m).word.toLowerCase()}</span></span></li>`
				: html`<li>${dot('off')}<a href="/mates#${m.id}">${m.name}</a> <span class="role">second mate</span></li>`
		)
	];
	return html`<div class="on-it"><p class="mono-label">On it</p>
		${items.length ? html`<ul>${items}</ul>` : html`<p class="small muted">Nothing yet.</p>`}
	</div>`;
}

const dot = (tone: Tone) => html`<span class="sdot ${tone}" aria-hidden="true"></span>`;

export function linkedComputerLines(machineId: string, links: LinkedComputerView[]): Html {
	return html`${links.map((link) =>
		!link.approved
			? html`<p class="linked-line"><span class="sdot" aria-hidden="true"></span><span><strong>${link.device.name} is waiting for your approval</strong> · <a href="/hosted/${machineId}">Review</a></span></p>`
			: html`<p class="linked-line"><span class="sdot ${link.liveConnections ? 'work' : 'good'}" aria-hidden="true"></span><span>Linked: <strong>${link.device.name}</strong> · ${link.liveConnections ? 'in use now' : link.lastUsedAt ? `last used ${ago(link.lastUsedAt)}` : 'not used yet'}</span></p>`
	)}`;
}

export function hostedCard(v: MachineView, mates: MateView[], open: Html | '', stepup: string, links: LinkedComputerView[] = []): Html {
	const m = v.hosted!;
	const s = sizeOf(m);
	const r = regionOf(m);
	return html`<article class="surface machine hosted" data-hosted="${m.id}" data-state="${m.state}" data-reachable="${v.reachable ? '1' : ''}">
		<div class="machine-head">
			<div class="who-row">${avatar(m.name, true)}<div><h2><a href="/hosted/${m.id}">${m.name}</a></h2><p class="meta">${icon('cloud', 14)} ${s.label} · ${r.where}</p></div></div>
			${pill(v.status, raw('data-status'))}
		</div>
		${progress(v, false)}
		${idleWarning(v)}
		${MOVING.includes(m.state) && m.state !== 'stopping'
			? ''
			: html`<dl class="facts">
					<div><dt>Plan</dt><dd>${planWords(m.plan)}</dd></div>
					<div><dt>This month</dt><dd>${usageLine(v)}</dd></div>
					${m.state === 'running' && m.running_since ? html`<div><dt>Running</dt><dd>${duration(Date.now() - m.running_since)}</dd></div>` : ''}
					${m.state === 'stopped' ? html`<div><dt>${m.hibernated_at ? 'Hibernated' : 'Stopped'}</dt><dd>${ago(m.state_at)}${m.stop_reason === 'idle' ? ', idle' : m.stop_reason === 'cap' ? ', at the monthly spend cap' : ''}${m.hibernated_at ? '; wakes where it left off' : ''}</dd></div>` : ''}
					${m.state === 'failed' ? html`<div><dt>Why</dt><dd>${m.stop_reason ?? 'unknown'}${neverPairedNote(m)}</dd></div>` : ''}
				</dl>`}
		${onIt(v, mates)}
		${linkedComputerLines(m.id, links)}
		<div class="actions">${hostedActions(v, open, stepup, v.drainBlocked || mates.some((mate) => mate.machine_ref === v.ref && (mate.homeTasks ?? 0) > 0))}<a class="button ghost" href="/hosted/${m.id}">Manage</a></div>
	</article>`;
}

/** A computer's own name without the " (Firstmate)" its Firstmate link identity is paired under. */
export const computerBaseName = (name: string) => name.replace(/\s*\(Firstmate\)\s*$/i, '').trim();

/**
 * A computer's Firstmate link: the client identity its Firstmate reaches hosted machines with, its
 * status and its own Unlink, which warns what unlinking stops. Shown in its computer's card when
 * that computer is paired too, else on a card of its own.
 */
export function firstmateLinkRole(d: Device, key: SshKey, links: LinkedComputerView[], mates: MateView[], grouped: boolean): Html {
	const children = mates.filter((mate) => mate.parent_ref === `device:${d.id}` && mate.home);
	const childMachines = [...new Set(children.map((mate) => mate.machine_ref.replace(/^hosted:/, '')))].map(
		(id) => links.find((link) => link.machineId === id)?.machineName ?? 'a hosted machine'
	);
	const approved = links.filter((link) => link.approved);
	const reach = links.length
		? links.map((link) => (link.approved ? html`<a href="/hosted/${link.machineId}">${link.machineName}</a>` : html`<a href="/hosted/${link.machineId}">Approve ${link.machineName}</a>`))
		: html`No hosted machines yet`;
	const base = computerBaseName(d.name);
	const warning = `Unlink Firstmate on ${base}? Firstmate there stops reaching your cloud machines at once${children.length ? `, and its ${children.length} second mate${children.length > 1 ? 's' : ''} there can no longer be reached from it` : ''}. Linking again means pairing it again and approving it with your passkey.`;
	return html`<section class="machine-role" data-linked-computer="${d.id}" data-role="firstmate-link">
		<div class="role-head"><h3>Firstmate link</h3><span class="dot ${approved.length ? 'online' : ''}" data-status>${approved.length ? 'Linked' : 'Not approved yet'}</span></div>
		<p class="small">${grouped ? '' : html`Runs Firstmate and ${BRAND.app} here. `}Firstmate on ${base} uses this link to reach your hosted second mates.</p>
		<dl class="facts">
			<div><dt>Reaches</dt><dd>${reach}</dd></div>
			<div><dt>Second mates</dt><dd>${children.length ? `${children.length} · on ${childMachines.join(', ')}` : 'None yet'}</dd></div>
			<div><dt>Code</dt><dd class="mono">${sshShortCode(key.public_key)}</dd></div>
			<div><dt>Fingerprint</dt><dd class="mono">${d.fingerprint}</dd></div>
		</dl>
		<div class="actions"><a class="button ghost" href="/account/mate-keys/${key.id}">Manage</a>
			<form method="post" action="/machines/${d.id}/remove" data-confirm="${warning}"><button class="danger">Unlink Firstmate</button></form></div>
		<p class="small muted">Unlinking stops Firstmate on ${base} reaching your cloud machines.</p>
	</section>`;
}

export function linkedComputerCard(d: Device, key: SshKey, links: LinkedComputerView[], mates: MateView[]): Html {
	return html`<article class="surface machine linked-computer">
		<div class="machine-head">
			<div class="who-row">${avatar(computerBaseName(d.name))}<div><h2>${computerBaseName(d.name)}</h2><p class="meta">${d.platform || 'Your computer'}</p></div></div>
			<span class="role-chip">Linked computer</span>
		</div>
		${firstmateLinkRole(d, key, links, mates, false)}
	</article>`;
}

function usageLine(v: MachineView): Html {
	const u = v.usage!;
	if (!u.included) return html`${dollars(u.cost)} · always on`;
	return html`${hours(u.hours)} of ${u.included} h · ${dollars(u.cost)}<meter class="usage" min="0" max="${u.included}" high="${u.included * 0.9}" value="${Math.min(u.hours, u.included)}"></meter>`;
}

/** What to do about a machine that never paired. */
export function neverPairedNote(m: HostedMachine): Html | '' {
	return m.state === 'failed' && m.stop_reason === NEVER_PAIRED
		? html`<p class="small" data-never-paired>It never paired, so it can't be used. Delete it and create a new one.</p>`
		: '';
}

/** Open, and the lifecycle buttons that make sense in its state. Open on a stopped machine wakes it, then opens it. */
export function hostedActions(v: MachineView, open: Html | '', stepup: string, drainBlocked = false): Html {
	const m = v.hosted!;
	const post = (action: string, label: string, cls = '') =>
		html`<form method="post" action="/hosted/${m.id}/${action}"><button class="${cls}">${label}</button></form>`;
	switch (m.state) {
		case 'running':
			return html`${v.reachable ? open : html`<button class="primary" disabled>Open</button>`}${pairing(m) || drainBlocked ? '' : post('stop', 'Stop')}`;
		case 'stopped':
			// One with a sealed origin asks for the passkey on its own origin once it is back (protocol.md §12.5).
			return html`<form method="post" action="/hosted/${m.id}/wake" data-stepup-form="${v.device?.sealed_origin_at ? '' : stepup}"><input type="hidden" name="stepup" value=""><input type="hidden" name="view" value=""><button class="primary">Open</button></form>${post('start', 'Start')}`;
		case 'failed':
			return html`<a class="button danger" href="/hosted/${m.id}#delete">Delete</a>`;
		default:
			return html`<button class="primary" disabled>Open</button>`;
	}
}

/** A machine coming up: where it has got to, client-side animated from the expected time. */
export function progress(v: MachineView, roomy: boolean): Html | '' {
	const m = v.hosted!;
	const steps =
		m.state === 'provisioning'
			? ['Reserving the machine', 'Starting Ubuntu', `Starting Firstmate, ${BRAND.app} and ${AGENTS[storedAnswers(m)?.agent ?? 'claude'].label}`]
			: m.state === 'starting'
				? ['Starting the machine', `${BRAND.app} and Firstmate coming back`]
				: m.state === 'running' && !v.reachable
					? []
					: null;
	if (!steps) return '';
	const booting = m.state !== 'running';
	return html`<div class="progress${roomy ? ' roomy' : ''}" data-progress data-since="${m.state_at}" data-expected="${v.expectedMs ?? 60_000}">
		<progress max="100" value="${booting ? 0 : 100}"></progress>
		<ol class="track">
			${steps.map((s, i) => html`<li data-step="${i}" data-of="${steps.length}">${s}</li>`)}
			<li data-step="last" class="${booting ? '' : 'now'}">Connecting to the gateway</li>
		</ol>
		<p class="small muted">${m.state === 'provisioning' ? 'A new machine takes about a minute. You can leave this page; it carries on.' : m.state === 'starting' ? 'A stopped machine takes about 30 seconds to wake.' : 'Almost there.'}${v.opening ? ` ${BRAND.app} opens by itself once it is back; if the machine checks your passkeys itself, it shows Ready and you press Open.` : ''}</p>
	</div>`;
}

export function idleWarning(v: MachineView): Html | '' {
	if (!v.stopsAt || v.stopsAt - Date.now() > IDLE_WARN) return '';
	const m = v.hosted!;
	return html`<div class="callout warn" data-idle-warning>
		<p><strong>${m.name} stops in ${duration(Math.max(60_000, v.stopsAt - Date.now()))}.</strong> Nothing has used it for ${duration(IDLE_STOP - IDLE_WARN)}. Its disk is kept, and opening it wakes it in about 30 seconds.</p>
		<div class="actions"><form method="post" action="/hosted/${m.id}/keep"><button class="primary">Keep running</button></form><form method="post" action="/hosted/${m.id}/stop"><button>Stop now</button></form></div>
	</div>`;
}

/** The linked computer that says most about how the machine is reached: one in use, else one approved. */
const leadLink = (links: LinkedComputerView[]) => links.find((link) => link.approved && link.liveConnections) ?? links.find((link) => link.approved) ?? links[0];

function howReached(v: MachineView, links: LinkedComputerView[], brandName: string): Html {
	const m = v.hosted!;
	const computer = leadLink(links);
	const computerName = computer?.device.name ?? 'Your computer';
	const computerTone: Tone = !computer ? 'off' : !computer.approved ? 'warn' : computer.liveConnections ? 'work' : 'good';
	const computerState = !computer
		? 'No computer linked yet'
		: !computer.approved
			? 'Waiting for your approval'
			: computer.liveConnections
				? `In use now · ${computer.liveConnections} connection${computer.liveConnections === 1 ? '' : 's'}`
				: computer.lastUsedAt
					? `Linked · last used ${ago(computer.lastUsedAt)}`
					: 'Linked · not used yet';
	const machineState = v.reachable ? `Online since ${ago(m.running_since)}` : m.state === 'stopped' ? `Offline · ${m.hibernated_at ? 'hibernated' : 'stopped'} ${ago(m.state_at)}` : `Offline · ${hostedStatus(m, false).word.toLowerCase()}`;
	return html`<p class="section-label">How it's reached</p>
		<section class="surface pad" data-how-reached>
			<div class="reach">
				<div class="node"><span class="box">${icon('link', 22)}</span><strong>${computerName}</strong><span class="sub">your computer</span></div>
				<div class="wire" data-tone="${computerTone}"><span class="dir">→ ${brandName}</span><span class="line"></span><span class="say">${computerState}</span></div>
				<div class="node hub"><span class="box">${icon('machines', 22)}</span><strong>${brandName}</strong><span class="sub">passes the connection along</span></div>
				<div class="wire" data-tone="${v.reachable ? 'good' : 'off'}"><span class="dir">← connects out</span><span class="line"></span><span class="say">${machineState}</span></div>
				<div class="node"><span class="box">${icon('cloud', 22)}</span><strong>${m.name}</strong><span class="sub">hosted · opens no ports</span></div>
			</div>
			<p class="reach-note">Your computer and the machine each connect out to ${brandName}, so nothing connects in to either. ${brandName} passes encrypted traffic it can't read. ${m.name} checks your passkey's approval itself; ${brandName} can't let a computer in on its own.</p>
		</section>`;
}

function linkedComputersSection(m: HostedMachine, links: LinkedComputerView[], reachable: boolean): Html {
	return html`<p class="section-label">Linked computers</p>
		<section class="surface" data-linked-computers="${m.id}">
			${links.length
				? links.map((link) => html`<div class="comp" data-linked-computer="${link.device.id}" data-approved="${link.approved ? '1' : '0'}">
					<span class="ic">${icon('link', 18)}</span>
					<div>
						<h3>${link.device.name} ${link.approved ? '' : pill({ word: 'Waiting for your approval', tone: 'warn' })}</h3>
						${link.approved
							? html`<p class="small muted" style="margin:0.1rem 0 0">Reaches ${m.name} for its second mates</p>
								<dl class="facts">
									<div><dt>Approved</dt><dd>With your passkey “${link.passkeyName ?? 'your passkey'}”, ${when(link.approvedAt)}</dd></div>
									<div><dt>${link.liveConnections ? 'Now' : 'Last used'}</dt><dd>${link.liveConnections ? pill({ word: `${link.liveConnections} connection${link.liveConnections === 1 ? '' : 's'} open`, tone: 'work' }) : link.lastUsedAt ? ago(link.lastUsedAt) : 'Not used yet'}</dd></div>
									<div><dt>On ${m.name}</dt><dd>${link.tookApproval ? 'Took your approval' : link.refusal ? `Didn't take your approval: ${link.refusal}` : reachable ? `Waiting for ${m.name} to take your approval` : `Will take your approval when it starts`}</dd></div>
								</dl>`
							: html`<p class="small" style="margin:0.35rem 0 0">Check that Wheelhouse on ${link.device.name} shows the same code: <span class="code-match">${link.shortCode}</span></p>
								<p class="small muted" style="margin:0.45rem 0 0">Approving lets ${link.device.name} reach ${m.name} for the second mates it sets up there. Your passkey signs the approval and ${m.name} checks it itself.</p>`}
					</div>
					<div class="actions"><form method="post" action="/account/mate-keys/${link.key.id}/machines/${m.id}/${link.approved ? 'remove' : 'approve'}" data-sign-mates data-next="/hosted/${m.id}" ${link.approved ? html`data-confirm="Unlink ${link.device.name} from ${m.name}?"` : ''}><button class="${link.approved ? 'danger' : 'primary'}">${link.approved ? 'Unlink' : 'Approve with passkey'}</button></form></div>
				</div>`)
				: html`<p class="empty">No computer has asked to reach this machine yet.</p>`}
			<div class="box-foot"><span class="small muted">A linked computer can reach this machine for the second mates it runs here. You approve each one with your passkey; unlinking takes it off at once.</span></div>
		</section>`;
}

// ---- add a machine ----


// ---- one hosted machine ----

export function hostedPage(v: MachineView, mates: MateView[], open: Html | '', stepup: string, brandName: string, links: LinkedComputerView[] = [], unknownHomes: HomeActivity[] = []): Html {
	const m = v.hosted!;
	const s = sizeOf(m);
	const r = regionOf(m);
	const here = mates.filter((x) => x.machine_ref === v.ref);
	const registered = here.filter((x) => x.home);
	const working = registered.find((mate) => (mate.homeTasks ?? 0) > 0);
	const unknownWorking = unknownHomes.find((home) => home.tasks > 0);
	const u = v.usage!;
	const ownParent = registered[0]?.parentName ?? leadLink(links)?.device.name;
	const ownCharter = `The Firstmate made with ${m.name}.${ownParent ? ` It is separate from the Firstmate on ${ownParent}: it has its own crew, and Open shows its own Wheelhouse.` : ''}`;
	const button = (action: string, label: string, fields: Record<string, string>, cls = '', disabled = false) =>
		html`<form method="post" action="/hosted/${m.id}/${action}" data-stepup-form="${action === 'plan' ? stepup : ''}"><input type="hidden" name="stepup" value="">${Object.entries(fields).map(
			([k, val]) => html`<input type="hidden" name="${k}" value="${val}">`
		)}<button class="${cls}" ${disabled ? raw('disabled aria-pressed="true"') : ''}>${label}</button></form>`;
	const runningWork = working
		? html`<p class="small"><strong>Won't stop while ${working.name} has work in flight.</strong></p>`
		: unknownWorking
			? html`<p class="small"><strong>Won't stop while this second Firstmate home has work in flight.</strong></p>`
			: v.drainBlocked
				? html`<p class="small"><strong>Stop is unavailable until Firstmate reports a fresh, drained work state.</strong></p>`
				: '';
	const stoppedNote = m.state === 'stopped' && (registered.length || unknownHomes.length)
		? html`<div class="callout warn"><p><strong>${registered[0]?.name ?? 'A second Firstmate home'} can't be reached while ${m.name} is stopped.</strong> ${registered[0]?.parentName ? `The Firstmate on ${registered[0].parentName} doesn't wake it by itself, so its work waits until you start the machine.` : `Its work waits until you start the machine.`}</p></div>`
		: '';
	return html`<p class="crumbs"><a href="/machines">Machines</a> / ${m.name}</p>
		<div class="page-head" data-hosted="${m.id}" data-state="${m.state}" data-reachable="${v.reachable ? '1' : ''}">
			<div><h1>${m.name}</h1>
			<p class="lede inline">${pill(v.status, raw('data-status'))} Hosted by ${brandName} · ${s.label} · ${s.vcpu} vCPU · ${s.memoryGb} GB · ${r.label}, ${r.where}</p></div>
			<div class="actions">${hostedActions(v, open, stepup, !!working || !!unknownWorking || v.drainBlocked)}</div>
		</div>
		${m.state === 'failed' ? html`<section class="surface pad"><p><strong>Failed: ${m.stop_reason ?? 'unknown'}.</strong></p>${neverPairedNote(m)}</section>` : ''}
		${progress(v, true) || idleWarning(v) ? html`<section class="surface pad">${progress(v, true)}${idleWarning(v)}</section>` : ''}
		${stoppedNote}
		${howReached(v, links, brandName)}
		<p class="section-label">Running on this machine</p>
		<section class="surface">
			${v.firstmate ? mateRow({ name: 'Firstmate', role: 'Firstmate', charter: ownCharter, where: html`on ${m.name}`, projects: [], badge: html`<span class="badge-own">This machine's own</span>`, state: pill(v.status) }) : ''}
			${here.map((mate) =>
				mate.home
					? mateRow({ name: mate.name, role: `Second mate · works for the Firstmate on ${mate.parentName ?? 'a computer'} · its questions go to that Wheelhouse`, charter: mate.charter || `A second Firstmate home (${mate.home}).`, where: html`on ${m.name}`, projects: [], id: mate.id, state: pill(mateState(mate)), side: html`Managed from ${mate.parentName ?? 'its computer'}’s Wheelhouse` })
					: mateRow({ name: mate.name, role: 'Second mate', charter: mate.charter, where: html`on ${m.name}`, projects: splitProjects(mate.projects), id: mate.id })
			)}
			${unknownHomes.map((home) => mateRow({ name: `A second Firstmate home (${home.name})`, role: 'The gateway has not learned which Firstmate it works for', charter: '', where: html`on ${m.name}`, projects: [], state: pill(home.tasks ? { word: `Working · ${home.tasks} tasks`, tone: 'work' } : { word: 'Idle', tone: 'good' }) }))}
			${!v.firstmate && !here.length && !unknownHomes.length ? html`<p class="empty">Nothing runs here yet.</p>` : ''}
			<div class="box-foot"><span class="small muted">A second mate here works for a Firstmate on another computer and reports to that Wheelhouse. Use that Wheelhouse to reach or manage it. A new second mate always gets a new machine of its own.</span>${v.firstmate ? html`<a class="button" href="/mates/new?parent=${v.ref}">Add a second mate for this Firstmate</a>` : ''}</div>
		</section>
		${linkedComputersSection(m, links, v.reachable)}
		<p class="section-label">Plan and cost</p>
		<section class="surface rows">
			<div class="row"><div>Size</div><div>${s.label} · ${s.vcpu} vCPU · ${s.memoryGb} GB · ${s.diskGb} GB disk<p class="small muted">${s.fits} ${resizable(m) ? 'Changing size needs the machine stopped.' : 'To change size, delete it and create a new one.'}</p>
				${m.state === 'stopped' && resizable(m)
					? html`<div class="actions">${(Object.keys(SIZES) as Size[]).map((k) => button('resize', SIZES[k].label, { size: k }, k === m.size ? 'primary' : '', k === m.size))}</div>`
					: ''}</div></div>
			<div class="row"><div>Running</div><div>${planWords(m.plan)}${runningWork}
				<p class="small muted">${m.plan === 'always'
					? 'Never stops on its own.'
					: `Stops when nothing has used it for 4 hours. ${INCLUDED_HOURS} running hours a month included, then ${dollars(s.extraHour)} an hour.`}</p>
				<div class="actions">${button('plan', `Stop when idle · ${dollars(s.monthly.auto)}/mo`, { plan: 'auto' }, m.plan === 'auto' ? 'primary' : '', m.plan === 'auto')}${button(
					'plan',
					`Always on · ${dollars(s.monthly.always)}/mo`,
					{ plan: 'always' },
					m.plan === 'always' ? 'primary' : '',
					m.plan === 'always'
				)}</div></div></div>
			${setupRow(m)}
			${githubRow(v)}
			<div class="row"><div>This month</div><div>${hours(u.hours)} running hours · <strong>${dollars(u.cost)}</strong> so far</div></div>
			<div class="row"><div>Region</div><div>${r.label}, ${r.where} <span class="mono muted">${m.region}</span></div></div>
			<div class="row"><div>Reachable</div><div>Only through ${brandName}. It opens no ports: the machine connects out, as your own computers do.</div></div>
			<div class="row"><div>Created</div><div>${ago(m.created_at)}${m.provisioner === 'local' ? html` · <span class="muted">a local stand-in (development)</span>` : ''}</div></div>
		</section>
		<p class="section-label">Danger</p>
		<section class="surface rows">
			<div class="row"><div>Delete machine</div><div>
				<p>Deletes the machine, its disk${here.length ? html`, and the ${here.length} second mate${here.length > 1 ? 's' : ''} on it` : ''}. Push anything you want to keep first.</p>
				<form method="post" action="/hosted/${m.id}/delete" id="delete" class="inline" data-typed-confirm="${m.name}" data-stepup-form="${stepup}">
					<input type="hidden" name="stepup" value="">
					<input name="confirm" autocomplete="off" spellcheck="false" placeholder="Type ${m.name} to confirm" aria-label="Type the machine's name to confirm">
					<button class="danger" ${m.state === 'deleting' ? 'disabled' : ''}>Delete ${m.name}</button>
				</form>
			</div></div>
		</section>`;
}

/** The agent it was launched with, and where it is signed in. */
/** Whether gh and git on the machine are signed in with the owner's GitHub account (hosted.md, "GitHub on the machine"). */
function githubRow(v: MachineView): Html | '' {
	const g = v.github;
	if (!g) return '';
	const m = v.hosted!;
	const words: Record<GithubOnMachine, Html> = {
		'signed-in': html`<strong>Signed in</strong> with your GitHub account: its <span class="mono">gh</span> and git clone, push and open pull requests as you.`,
		waiting: html`Signs in with your GitHub account once the machine is up.`,
		failed: html`It could not sign in (${g.reason ?? 'unknown'}). It tries again every few minutes.`,
		none: html`The gateway holds no GitHub token a machine can use for you now. <a href="/auth/github?next=${encodeURIComponent(`/hosted/${m.id}`)}&amp;for=machines">Sign in with GitHub again</a> to give it one.`,
		unsupported: html`Its connector is too old to take GitHub credentials: sign in to <span class="mono">gh</span> in its terminal instead.`
	};
	return html`<div class="row" data-github="${g.state}"><div>GitHub</div><div>${words[g.state]}</div></div>`;
}

function setupRow(m: HostedMachine): Html | '' {
	const a = storedAnswers(m);
	if (!a) return '';
	return html`<div class="row" data-setup><div>Agent</div><div>${answersWords(a)}
		<p class="small muted">${m.opened_at ? `Signed in on the machine itself, in ${BRAND.app}'s setup.` : 'Open setup to sign in directly on the machine.'}</p></div></div>`;
}

// ---- mates ----

export const splitProjects = (s: string) => s.split(',').map((p) => p.trim()).filter(Boolean);

function mateRow(x: { name: string; role: string; charter: string; where: Html; projects: string[]; id?: string; state?: Html; badge?: Html; side?: Html; actions?: Html | '' }): Html {
	return html`<div class="mate-row" ${x.id ? html`id="${x.id}"` : ''}>
		${avatar(x.name)}
		<div class="body">
			<div class="title"><h3>${x.name}</h3>${x.badge ?? ''}${x.state ?? ''}</div>
			${x.charter ? html`<p class="charter">${x.charter}</p>` : ''}
			<p class="where">${x.role} · ${x.where}</p>
			${x.projects.length ? html`<div class="tags">${x.projects.map((p) => html`<span class="tag">${p}</span>`)}</div>` : ''}
		</div>
		${x.side ? html`<span class="side">${x.side}</span>` : ''}${x.actions ?? ''}
	</div>`;
}


const machineHref = (v: MachineView) => (v.kind === 'hosted' ? `/hosted/${v.hosted!.id}` : '/machines');

export function mateNewPage(views: MachineView[], opts: { parent?: string; error?: string; values?: Record<string, string>; requestId?: string; region: string }): Html {
	const firsts = views.filter((v) => v.firstmate && (!v.hosted || !['deleting', 'deleted', 'failed'].includes(v.hosted.state)));
	if (!firsts.length) {
		return html`<h1>New <em>second mate</em></h1><section class="surface empty">A second mate works for a Firstmate, and you have none yet. <a href="/start">Get a Firstmate</a> first.</section>`;
	}
	const parent = opts.parent && firsts.some((f) => f.ref === opts.parent) ? opts.parent : firsts[0]!.ref;
	const val = opts.values ?? {};
	const size = (val.size as Size) in SIZES ? (val.size as Size) : 'small';
	const region = REGIONS[opts.region];
	return html`<p class="crumbs"><a href="/mates">Mates</a> / New second mate</p>
		<h1>New <em>second mate</em></h1>
		<p class="lede">A second mate gets a new machine of its own, its own Firstmate home, a charter that says what it owns, and the projects it may touch. It works for the Firstmate you pick, which seeds and starts it there and shows it in its ${BRAND.app}; its questions go there too.</p>
		${opts.error ? html`<p class="error" role="alert">${opts.error}</p>` : ''}
		<form method="post" action="/mates" class="surface pad" data-launch-form>
			<input type="hidden" name="requestId" value="${opts.requestId ?? crypto.randomUUID()}">
			<input type="hidden" name="plan" value="auto">
			<label>Works for <select name="parent">${firsts.map((f) => html`<option value="${f.ref}" ${f.ref === parent ? 'selected' : ''}>Firstmate on ${f.name}</option>`)}</select></label>
			<label>Name <input name="name" required maxlength="40" value="${val.name ?? ''}" placeholder="release-mate" autocomplete="off" spellcheck="false" pattern="[a-z0-9][a-z0-9\\-]*">
				<span class="hint">Lower-case letters, digits and dashes: it names its home folder and its machine.</span></label>
			<label>Charter <textarea name="charter" required maxlength="1000" placeholder="What it owns, what it must leave alone, and when to ask.">${val.charter ?? ''}</textarea>
				<span class="hint">For example: “Own releases for wheelhouse: cut them, publish to npm, watch CI. Never merge feature work.”</span></label>
			<label>Projects <input name="projects" maxlength="300" value="${val.projects ?? ''}" placeholder="wheelhouse, wheelhouse-cloud" autocomplete="off" spellcheck="false">
				<span class="hint">The repositories it may work in, separated by commas.</span></label>
			<fieldset class="choices-field"><legend>Its new machine</legend><div class="choices">
				${(Object.entries(SIZES) as [Size, (typeof SIZES)[Size]][]).map(
					([k, sz]) => html`<label class="choice"><input type="radio" name="size" value="${k}" ${k === size ? 'checked' : ''} data-price="${sz.monthly.auto}">
						<span class="t">${sz.label}<span class="price">${dollars(sz.monthly.auto)}/mo</span></span>
						<span class="s">${sz.vcpu} vCPU · ${sz.memoryGb} GB · ${sz.diskGb} GB disk</span><span class="s">${sz.fits}</span></label>`
				)}
			</div></fieldset>
			<label>Region <select name="region"><option value="${opts.region}">${region ? `${region.label}, ${region.where}` : opts.region}</option></select></label>
			<p class="small muted">Always a new machine: a second mate never moves onto one you have. It stops after 4 hours idle and its Firstmate wakes it. Display only while hosted machines are in preview: nothing is charged.</p>
			<div class="actions"><button class="primary">Continue</button><a class="button ghost" href="/mates">Cancel</a></div>
		</form>`;
}

/** The one passkey approval of a mate launch: it launches the mate's machine and lets the named computer reach it. */
export function mateLaunchPage(l: MateLaunch, parentName: string, computer: { name: string; code: string } | undefined, expired: boolean): Html {
	const sz = SIZES[l.size as Size] ?? SIZES.small;
	const r = REGIONS[l.region];
	const projects = splitProjects(l.projects);
	return html`<p class="crumbs"><a href="/mates">Mates</a> / ${l.name}</p>
		<section class="card">
			<h1>Launch <em>${l.name}</em>?</h1>
			<p>A new machine of its own for a second mate that works for the Firstmate on ${parentName}.${l.device_id ? ` ${parentName}'s ${BRAND.app} asked for it.` : ''}</p>
			<dl class="facts">
				<div><dt>Charter</dt><dd>${l.charter}</dd></div>
				${projects.length ? html`<div><dt>Projects</dt><dd>${projects.join(', ')}</dd></div>` : ''}
				<div><dt>Machine</dt><dd>${l.name} · ${sz.label} · ${sz.vcpu} vCPU · ${sz.memoryGb} GB · ${r ? `${r.label}, ${r.where}` : l.region} · ${dollars(sz.monthly[l.plan === 'always' ? 'always' : 'auto'])} a month</dd></div>
				${computer ? html`<div><dt>Reached from</dt><dd>${computer.name} · code <span class="code-match">${computer.code}</span></dd></div>` : ''}
			</dl>
			${expired
				? html`<p class="error">This request waited too long for your passkey and launched nothing. Ask for the second mate again.</p>`
				: html`${computer ? html`<p>Check that ${BRAND.app} on ${computer.name} shows the same code: <span class="code-match">${computer.code}</span>. Your passkey launches the machine and lets ${computer.name} reach it as <span class="mono">captain</span>, who can change anything there; the machine checks that signature itself.</p>` : html`<p>Your passkey launches the machine. Its Firstmate then needs a link to reach it: the next page shows how.</p>`}
					<form method="post" action="/mates/launch/${l.id}" data-sign-mates data-next="/mates/launch/${l.id}"><button class="primary">Launch with passkey</button></form>`}
			<p class="error" data-error hidden></p>
			<p><a href="/mates">Not now</a></p>
		</section>`;
}

/** What a mate's Firstmate is asked, in its chat: seed and start the mate on the machine launched for it. */
interface MateHandoff {
	gateway: string;
	brandName: string;
}

export function mateRequest(m: Mate, handoff: MateHandoff, machine?: { name: string; slug: string }, cloudParent = false): string {
	const projects = splitProjects(m.projects);
	if (!machine) {
		return [
			`Please set up a secondmate on this machine, working for you.`,
			`Name: ${m.name}`,
			`Charter: ${m.charter}`,
			`Projects: ${projects.length ? projects.join(', ') : 'none yet'}`
		].join('\n');
	}
	const dir = cloudParent ? 'WHC_CONNECTOR_DIR=~/.config/whc-mates ' : '';
	return [
		`Please set up a remote secondmate, working for you, on the new ${handoff.brandName} machine ${machine.name} that was launched for it. Do not create or launch another machine.`,
		`Name: ${m.name}`,
		`Charter: ${m.charter}`,
		`Projects: ${projects.length ? projects.join(', ') : 'none yet'}`,
		`Reach it as captain@fy-${machine.slug}: ${cloudParent ? `pair a client identity of your own (${dir}whc-connector pair --gateway ${handoff.gateway}), then ` : ''}run \`${dir}whc-connector ssh-setup ${machine.name} --write\` and wait for my passkey approval on ${handoff.brandName} if it asks.`,
		`Seed its home /home/captain/${m.home || m.name} (Firstmate code root /home/captain/firstmate) with your remote second-mate path, start it, and register it for this Firstmate.`
	].join('\n');
}

/** Where the machine opens with `m`'s request typed in its chat: the charter is cut short if the whole request would not fit in a path. */
export function mateDraftPath(m: Mate, handoff: MateHandoff, machine?: { name: string; slug: string }, cloudParent = false): string {
	const path = (charter: string) => `/?draft=${encodeURIComponent(mateRequest({ ...m, charter }, handoff, machine, cloudParent))}`;
	const chars = [...m.charter];
	let n = chars.length;
	let draft = path(m.charter);
	while (draft.length > LIMITS.maxPath && n > 0) draft = path(`${chars.slice(0, --n).join('')}…`);
	return draft;
}

/**
 * Hand a mate to its Firstmate: open that machine with the request ready to send. For a mate on a
 * machine of its own, the page follows that machine up and says how its Firstmate reaches it.
 */
export function mateHandPage(m: Mate, handoff: MateHandoff, f: MachineView | undefined, open: Html | '', on?: MachineView, link?: Html | ''): Html {
	const where = f ? f.name : 'a machine that is gone';
	const own = on && on.ref !== m.parent_ref ? on : undefined;
	const cloudParent = f?.kind === 'hosted';
	return html`<p class="crumbs"><a href="/mates">Mates</a> / ${m.name}</p>
		<h1>Hand <em>${m.name}</em> to its Firstmate</h1>
		${own
			? html`<section class="surface pad" data-hosted="${own.hosted?.id ?? ''}" data-state="${own.hosted?.state ?? ''}" data-reachable="${own.reachable ? '1' : ''}">
					<p><strong>Its machine:</strong> <a href="${machineHref(own)}">${own.name}</a> ${pill(own.status, raw('data-status'))} <span class="mono small">fy-${machineSlugOf(own.name)}</span></p>
					${progress(own, true)}
					${link ?? ''}
				</section>`
			: ''}
		<p class="lede">The Firstmate on ${where} ${own ? 'seeds and starts' : 'starts'} its second mates itself. Open its ${BRAND.app} and the request below is waiting in the chat: read it, then send it.</p>
		<section class="surface pad">
			<pre class="cmd request" data-request>${mateRequest(m, handoff, own ? { name: own.name, slug: machineSlugOf(own.name) } : undefined, cloudParent)}</pre>
			<div class="actions">${f
				? f.reachable
					? open
					: html`<span class="muted">${f.name} is ${f.status.word.toLowerCase()}. ${f.kind === 'hosted' ? html`<a href="${machineHref(f)}">Wake it</a>, then come back.` : 'Start its connector, then come back.'}</span>`
				: ''}<a class="button ghost" href="/mates">Later</a></div>
		</section>`;
}

// ---- billing ----

/** How far a fleet is through its monthly spend cap: past it, nearly there (80%), or neither. */
const spendLevel = (s: FleetSpend) => (s.cap === null ? undefined : s.spent > s.cap ? 'capped' : s.spent >= s.cap * 0.8 ? 'warning' : undefined);

/**
 * A fleet nearly at its monthly spend cap, or past it (docs/hosted.md, "Monthly spend cap"): the notice
 * its billing contacts see on its machines and billing pages.
 */
export function spendNotice(s: FleetSpend): Html | '' {
	const level = spendLevel(s);
	if (!level || s.cap === null) return '';
	const of = `${centsWords(s.spent)} of its ${centsWords(s.cap)} monthly spend cap`;
	return level === 'capped'
		? html`<div class="callout warn spend" data-spend-notice="capped"><p><strong>Your fleet has passed its monthly spend cap.</strong> It has spent ${of}, so its hosted machines are hibernated, keeping their disks, and none starts, launches, grows or switches to always on until next month or until the cap goes up.</p></div>`
		: html`<div class="callout warn spend" data-spend-notice="warning"><p><strong>Your fleet is close to its monthly spend cap.</strong> It has spent ${of}. Past the cap, its hosted machines hibernate, keeping their disks, until next month or until the cap goes up.</p></div>`;
}

function spendCapSection(s: FleetSpend): Html {
	const level = spendLevel(s);
	const tone = level === 'capped' ? 'tone-bad' : level === 'warning' ? 'tone-warn' : 'tone-good';
	return html`<p class="section-label">Monthly spend cap</p>
		<section class="surface rows" data-spend-cap>
			<div class="row"><div>This month</div><div>${s.cap === null
				? html`<span class="pill tone-off">${centsWords(s.spent)}, no cap</span><p class="muted small">Nothing caps what this fleet's hosted machines cost on this gateway.</p>`
				: html`<span class="pill ${tone}">${centsWords(s.spent)} of ${centsWords(s.cap)}</span><p class="muted small">Counts machines deleted this month too. A machine counts its monthly price only for the part of the month it exists, plus any extra hours.</p>`}</div></div>
			${s.cap === null
				? ''
				: html`<div class="row"><div>At the cap</div><div class="muted">At 80% you get a notice. A machine that would take the fleet past the cap isn't made, grown or switched to always on. Past it, every machine hibernates, keeping its disk, and none starts until next month or until the cap goes up.</div></div>`}
		</section>`;
}

export function billingPage(views: MachineView[], spend?: FleetSpend): Html {
	const hosted = views.filter((v) => v.kind === 'hosted');
	const total = hosted.reduce((s, v) => s + v.usage!.cost, 0);
	const month = new Date().toLocaleString('en', { month: 'long', timeZone: 'UTC' });
	return html`<h1><em>Billing</em></h1>
		<p class="lede">You pay only for machines we host; your own machines are free. A stopped auto-stop machine costs nothing for its compute.</p>
		${spend ? spendNotice(spend) : ''}
		<section class="surface"><table class="log">
			<thead><tr><th>Machine</th><th>Plan</th><th class="num">Hours</th><th class="num">Included</th><th class="num">Extra</th><th class="num">This month</th></tr></thead>
			<tbody>${hosted.length
				? hosted.map((v) => {
						const m = v.hosted!;
						const s = sizeOf(m);
						const plan = isPlan(m.plan) ? m.plan : 'auto';
						const extra = plan === 'auto' ? Math.max(0, Math.ceil(v.usage!.hours) - INCLUDED_HOURS) : 0;
						return html`<tr><td><a href="/hosted/${m.id}">${m.name}</a> ${pill(v.status)}</td>
							<td>${s.label}, ${plan === 'always' ? 'always on' : 'stops when idle'}<div class="small muted">${dollars(s.monthly[plan])} a month</div></td>
							<td class="num">${hours(v.usage!.hours)}</td><td class="num">${plan === 'auto' ? INCLUDED_HOURS : '—'}</td>
							<td class="num">${extra ? `${extra} h × ${dollars(s.extraHour)}` : '—'}</td><td class="num">${dollars(v.usage!.cost)}</td></tr>`;
					})
				: html`<tr><td colspan="6" class="muted">No hosted machines. <a href="/machines/new">Add one</a>.</td></tr>`}</tbody>
			<tfoot><tr><td colspan="5">Estimated for ${month}</td><td class="num">${dollars(total)}</td></tr></tfoot>
		</table></section>
		${spend ? spendCapSection(spend) : ''}
		<p class="section-label">Payment</p>
		<section class="surface rows">
			<div class="row"><div>Card</div><div class="muted">None. Billing is display-only while hosted machines are in preview: nothing is charged.</div></div>
			<div class="row"><div>Stopped machines</div><div class="muted">An auto-stop machine is not billed for compute while stopped; its disk is kept.</div></div>
		</section>`;
}
