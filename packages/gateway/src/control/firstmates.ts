// Machines as grants (docs/design.md, "Machines as grants"): a fleet's Firstmates, every machine its
// people connected to it with its status and never its terminals; Your machines, each machine of
// yours against each of your fleets; and the fleets a machine joins when it is approved.
import type { FleetShip } from '../grants.js';
import type { Organization, OrgRole } from '../store.js';
import type { FleetOf } from '../teams/fleets.js';
import { computerBaseName } from './fleet.js';
import { ago, html, icon, initials, type Html } from './html.js';

/** How a ship is now, from its socket: words and a tone, never colour alone. */
export interface ShipStatus {
	word: string;
	tone: 'good' | 'work' | 'off';
	/** Firstmate tasks in flight, when its connector reports them (protocol.md §4.3). */
	tasks?: number;
}

/**
 * One physical machine: a computer paired as "<name>" and its Firstmate link paired as "<name>
 * (Firstmate)" are one, as My machines shows them. Each identity keeps its own grant; acting on the
 * machine acts on both.
 */
export interface MachineGroup {
	/** Its first identity's id: what its forms name. */
	id: string;
	ids: string[];
	name: string;
	platform: string;
	agent_version: string;
	user_id: string;
	person: string;
	github_login: string | null;
	hosted: boolean;
	/** Whether a Firstmate link is one of its identities. */
	link: boolean;
	last_seen_at: number | null;
	granted_at: number;
}

/** Groups ships into machines: one person's "<name>" and "<name> (Firstmate)" are one machine. */
export function groupMachines(ships: FleetShip[]): MachineGroup[] {
	const groups: MachineGroup[] = [];
	const byKey = new Map<string, MachineGroup>();
	for (const s of ships) {
		const linkOnly = computerBaseName(s.name) !== s.name.trim();
		const key = `${s.user_id}\n${computerBaseName(s.name).toLowerCase()}`;
		const found = byKey.get(key);
		// Only a computer and its Firstmate link merge: two computers with one name stay two.
		if (found && found.link !== linkOnly && !s.hosted && !found.hosted) {
			found.ids.push(s.device_id);
			found.link = true;
			if (!linkOnly) Object.assign(found, { name: s.name, platform: s.platform || found.platform, agent_version: s.agent_version || found.agent_version });
			found.last_seen_at = Math.max(found.last_seen_at ?? 0, s.last_seen_at ?? 0) || null;
			found.granted_at = Math.min(found.granted_at, s.granted_at);
			continue;
		}
		const group: MachineGroup = {
			id: s.device_id,
			ids: [s.device_id],
			name: linkOnly ? computerBaseName(s.name) : s.name,
			platform: s.platform,
			agent_version: s.agent_version,
			user_id: s.user_id,
			person: s.person,
			github_login: s.github_login,
			hosted: s.hosted,
			link: linkOnly,
			last_seen_at: s.last_seen_at,
			granted_at: s.granted_at
		};
		groups.push(group);
		if (!byKey.has(key)) byKey.set(key, group);
	}
	return groups;
}

/**
 * A ship's status from its socket on this gateway: connected or not, and busy, never what it is doing.
 * Connected with remotes stopped (protocol.md §4, `serve`) still counts: its Firstmate is there.
 */
export function shipStatusOn(hub: { connected(deviceId: string): { activity?: { tasks?: number } } | undefined }): (deviceId: string) => ShipStatus {
	return (deviceId) => {
		const link = hub.connected(deviceId);
		if (!link) return { word: 'Offline', tone: 'off' };
		const tasks = link.activity?.tasks;
		if (tasks) return { word: 'Working', tone: 'work', tasks };
		return { word: 'Online', tone: 'good' };
	};
}

/** A machine's status: the best of its identities', with their tasks together. */
export function machineStatus(m: MachineGroup, shipStatus: (deviceId: string) => ShipStatus): ShipStatus {
	const all = m.ids.map(shipStatus);
	const best = all.find((s) => s.tone === 'work') ?? all.find((s) => s.tone === 'good') ?? all.find((s) => s.word !== 'Offline') ?? all[0]!;
	const tasks = all.reduce((n, s) => n + (s.tasks ?? 0), 0);
	return { ...best, ...(tasks ? { tasks } : {}) };
}

/** What a machine is, in a few words. */
const kindOf = (m: MachineGroup) =>
	m.hosted ? 'Cloud machine' : `${m.platform ? `${m.platform} · ` : ''}own computer${m.link ? ' · with its Firstmate link' : ''}`;

/** A ship's status pill, with its tasks when it reports them. */
function statusPill(s: ShipStatus): Html {
	return html`<span class="pill tone-${s.tone}" data-status>${s.word}${s.tasks ? html` · ${s.tasks} task${s.tasks === 1 ? '' : 's'}` : ''}</span>`;
}

/** Who may take a machine out of a fleet: its owner, and the fleet's owners and admins. */
export const mayRemove = (role: OrgRole, me: string, owner: string) => owner === me || role === 'owner' || role === 'admin';

/** A fleet's Firstmates: every machine connected to it, grouped by person, and yours that aren't. */
export function firstmatesPage(opts: {
	fleet: Organization & { role: OrgRole };
	me: string;
	machines: MachineGroup[];
	status: (m: MachineGroup) => ShipStatus;
	/** Your machines this fleet doesn't have, to connect; none for a personal fleet, which has them all. */
	yours: MachineGroup[];
	error?: string;
}): Html {
	const { fleet } = opts;
	const base = `/fleets/${fleet.slug}`;
	const org = fleet.kind === 'company';
	const people = new Map<string, MachineGroup[]>();
	for (const m of opts.machines) people.set(m.user_id, [...(people.get(m.user_id) ?? []), m]);
	const status = new Map(opts.machines.map((m) => [m.id, opts.status(m)]));
	const online = [...status.values()].filter((s) => s.tone !== 'off').length;
	return html`<p class="crumbs"><a href="${base}">${fleet.name}</a> / Firstmates</p>
		<div class="page-head"><div><h1><em>Firstmates</em></h1>
			<p class="lede">${org
				? html`Every machine ${fleet.name}’s people connected to it. Members see each Firstmate’s status; remote access to a machine stays with its owner.`
				: 'Every machine of yours. A personal fleet has them all; remote access is on Machines.'}</p></div>
			<div class="actions"><a class="button" href="/account/machines">${icon('machines', 16)} Your machines</a><a class="button primary" href="/pair?fleet=${fleet.slug}">${icon('link', 16)} Connect a machine</a></div></div>
		${opts.error ? html`<div class="callout warn" role="alert"><p>${opts.error}</p></div>` : ''}
		<section class="stats connected-stats" data-firstmate-stats>
			<div class="stat surface"><div class="k">Machines</div><div class="v">${opts.machines.length}</div></div>
			<div class="stat surface"><div class="k">Online</div><div class="v">${online}</div></div>
			<div class="stat surface"><div class="k">People</div><div class="v">${people.size}</div></div>
		</section>
		${opts.machines.length
			? [...people.values()].map((machines, i) => {
					const who = machines[0]!;
					const self = who.user_id === opts.me;
					return html`<p class="section-label">${who.person}${self ? ' (you)' : ''}</p>
						<section class="surface" data-person-machines="${who.user_id}">
							${machines.map((m) => {
								const s = status.get(m.id)!;
								return html`<div class="mate-row" data-machine="${m.id}">
									<span class="avatar" data-hue="${i % 6}">${initials(m.name)}</span>
									<div>
										<div class="title"><strong class="mono">${m.name}</strong>${self ? html`<span class="badge-own">Yours</span>` : ''}${statusPill(s)}</div>
										<p class="where">${kindOf(m)}${m.agent_version ? ` · Wheelhouse ${m.agent_version}` : ''} · ${s.tone !== 'off' ? 'connected' : m.last_seen_at ? `last seen ${ago(m.last_seen_at)}` : 'not connected yet'}${org ? ` · in the fleet since ${ago(m.granted_at)}` : ''}</p>
									</div>
									<div class="actions">
										${self ? html`<a class="button ghost" href="/machines">Open on Machines</a>` : ''}
										${org && mayRemove(fleet.role, opts.me, m.user_id)
											? html`<form method="post" action="${base}/firstmates/${m.id}/remove" data-confirm="${`Remove ${m.name} from ${fleet.name}? It stays ${self ? 'your' : `${m.person}’s`} machine, still paired, with its own Firstmate. It stops reading and filing ${fleet.name}’s knowledge and receiving its events, and leaves this list. ${self ? 'You stay' : `${m.person} stays`} a member${self ? '' : ': to remove them, use People'}.`}"><button class="danger">Remove from fleet</button></form>`
											: ''}
									</div>
								</div>`;
							})}
						</section>`;
				})
			: html`<section class="surface empty" data-no-firstmates><h2>No machines yet</h2><p>${org ? html`Connect a machine of yours: pair it with <a href="/pair?fleet=${fleet.slug}">Connect a machine</a>, or switch on one you have already paired below.` : html`Pair the machine running Wheelhouse on <a href="/pair">Pair a machine</a>.`}</p></section>`}
		${org && opts.yours.length
			? html`<p class="section-label">Yours, not in ${fleet.name}</p>
				<section class="surface" data-connect-yours>
					${opts.yours.map(
						(m) => html`<div class="mate-row" data-yours="${m.id}">
							<span class="avatar">${initials(m.name)}</span>
							<div><div class="title"><strong class="mono">${m.name}</strong></div><p class="where">${kindOf(m)}</p></div>
							<div class="actions"><form method="post" action="${base}/firstmates/${m.id}/connect"><button class="primary">Connect</button></form></div>
						</div>`
					)}
				</section>`
			: ''}
		<details class="more-options"><summary>What connecting a machine shares</summary><ul class="small">
			<li><strong>Its Firstmate’s status</strong>: online, tasks in progress. Never its terminals or files: only its owner opens it.</li>
			<li><strong>The fleet’s knowledge</strong>: its crews read it and file to it, as the owner’s role allows.</li>
			<li><strong>The fleet’s events</strong>, once they reach ships.</li>
			<li>Removing it from the fleet ends all three at once. It stays paired, and its owner a member.</li>
		</ul></details>`;
}

/** Your machines: each machine of yours, against each organisation fleet you are in. */
export function yourMachinesPage(opts: { machines: MachineGroup[]; fleets: FleetOf[]; on: (m: MachineGroup, fleetId: string) => boolean; status: (m: MachineGroup) => ShipStatus; saved?: string }): Html {
	const orgs = opts.fleets.filter((f) => f.kind === 'company');
	return html`<p class="mono-label">Account</p>
		<div class="page-head"><div><h1>Your <em>machines</em></h1>
			<p class="lede">Each machine is paired once, to you. Switch each of your fleets on or off for it: off ends that fleet’s access and nothing else.</p></div>
			<div class="actions"><a class="button primary" href="/pair">${icon('link', 16)} Pair a machine</a></div></div>
		${opts.saved ? html`<div class="callout" role="status" data-saved><p>${opts.saved}</p></div>` : ''}
		${!opts.machines.length
			? html`<section class="surface empty"><h2>No machines yet</h2><p>Pair the machine running Wheelhouse on <a href="/pair">Pair a machine</a>.</p></section>`
			: !orgs.length
				? html`<section class="surface empty" data-no-org-fleets><p>You are in no organisation fleet, so your machines are yours alone. <a href="/fleets/new">Create a fleet</a> or <a href="/join">join one</a> to share their Firstmates’ status and its knowledge.</p></section>`
				: html`<table class="log stack" data-your-machines>
						<thead><tr><th>Machine</th>${orgs.map((f) => html`<th>${f.name}</th>`)}</tr></thead>
						<tbody>
							${opts.machines.map(
								(m) => html`<tr data-machine="${m.id}">
									<td data-label="Machine"><strong class="mono">${m.name}</strong> ${statusPill(opts.status(m))}<div class="small muted">${kindOf(m)}</div></td>
									${orgs.map((f) => {
										const on = opts.on(m, f.id);
										return html`<td data-label="${f.name}"><form method="post" action="/account/machines/${m.id}/fleets/${f.slug}" class="inline">
											<input type="hidden" name="on" value="${on ? '0' : '1'}">
											<button class="${on ? 'primary' : 'ghost'}" aria-pressed="${on ? 'true' : 'false'}" data-grant="${f.slug}" aria-label="${m.name} in ${f.name}: ${on ? 'on, switch off' : 'off, switch on'}">${on ? 'On' : 'Off'}</button>
										</form></td>`;
									})}
								</tr>`
							)}
						</tbody>
					</table>`}
		<p class="small muted">Remote access to each machine stays yours alone, whatever fleets it is in. Your personal fleet has every one. To rename or unpair a machine, use <a href="/machines">Machines</a>: unpairing ends its access everywhere.</p>`;
}

/** The approval page's "Connect it to": your organisation fleets, those `ticked` checked. */
export function connectToFleets(fleets: FleetOf[], ticked: (f: FleetOf) => boolean): Html | '' {
	const orgs = fleets.filter((f) => f.kind === 'company');
	if (!orgs.length) return '';
	return html`<fieldset class="picks" data-connect-to>
		<legend>Connect it to</legend>
		<p class="small muted">Its Firstmate shows in each fleet you tick, its crews read that fleet’s knowledge, and the fleet’s events can reach it. You can change this later in Your machines.</p>
		${orgs.map(
			(f) => html`<label class="pick"><input type="checkbox" name="fleet_${f.id}" value="1"${ticked(f) ? ' checked' : ''}> <span><strong>${f.name}</strong> <span class="muted small">/${f.slug}</span></span></label>`
		)}
		<p class="small muted">Remote access to this machine stays yours alone, whatever fleets it joins.</p>
	</fieldset>`;
}
