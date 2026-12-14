// Admin > Connected now: who is using remotes right now, across the whole gateway. Read-only, and
// made only from what the gateway already holds: its machines' sockets and its live relay sessions,
// never anything that passes through them.
import type { LiveSession } from '../store.js';
import { ago, html, type Html } from './html.js';

/** A machine whose connector is online and serving relay streams, and whose account it is. */
export interface OnlineMachine {
	device_id: string;
	device_name: string;
	owner_name: string;
	online_since: number;
}

export interface ConnectedPerson {
	userId: string;
	name: string;
	disabled: boolean;
	/** The machines they have a session open on, by name. */
	machines: string[];
	sessions: number;
	lastActivity: number;
}

export interface ConnectedMachine {
	deviceId: string;
	name: string;
	owner: string;
	onlineSince: number;
	sessions: number;
	/** When one of its sessions was last used; null while none is open. */
	lastActivity: number | null;
}

export interface ConnectedNow {
	/** People with at least one live relay session. */
	people: ConnectedPerson[];
	/** Machines online now, those with sessions open first. */
	machines: ConnectedMachine[];
	sessions: number;
}

/** The counts and lists for the page, from the live sessions and the machines online. */
export function connectedNow(sessions: LiveSession[], online: OnlineMachine[]): ConnectedNow {
	const people = new Map<string, ConnectedPerson>();
	const personDevices = new Map<string, Set<string>>();
	const onDevice = new Map<string, { sessions: number; lastActivity: number }>();
	for (const s of sessions) {
		const person = people.get(s.user_id) ?? { userId: s.user_id, name: s.user_name, disabled: s.user_disabled, machines: [], sessions: 0, lastActivity: 0 };
		person.sessions++;
		person.lastActivity = Math.max(person.lastActivity, s.last_seen_at);
		const devices = personDevices.get(s.user_id) ?? new Set<string>();
		if (!devices.has(s.device_id)) {
			devices.add(s.device_id);
			person.machines.push(s.device_name);
		}
		personDevices.set(s.user_id, devices);
		people.set(s.user_id, person);
		const device = onDevice.get(s.device_id) ?? { sessions: 0, lastActivity: 0 };
		device.sessions++;
		device.lastActivity = Math.max(device.lastActivity, s.last_seen_at);
		onDevice.set(s.device_id, device);
	}
	const machines = online.map((m) => ({
		deviceId: m.device_id,
		name: m.device_name,
		owner: m.owner_name,
		onlineSince: m.online_since,
		sessions: onDevice.get(m.device_id)?.sessions ?? 0,
		lastActivity: onDevice.get(m.device_id)?.lastActivity ?? null
	}));
	machines.sort((a, b) => (b.lastActivity ?? 0) - (a.lastActivity ?? 0) || a.name.localeCompare(b.name));
	return { people: [...people.values()].sort((a, b) => b.lastActivity - a.lastActivity), machines, sessions: sessions.length };
}

/** At most this many rows per list, so a busy gateway's page stays short. */
const ROWS = 50;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function more(n: number, one: string, many?: string): Html | '' {
	return n > ROWS ? html`<p class="small muted">And ${plural(n - ROWS, one, many)} more.</p>` : '';
}

/** The page's body, below Admin's tabs; app.js keeps `[data-connected-now]` current while it is open. */
export function connectedNowBody(v: ConnectedNow, now = Date.now()): Html {
	return html`<div data-connected-now>
		<p class="lede" data-headline><strong>${plural(v.people.length, 'person', 'people')} connected now</strong> across ${plural(v.machines.length, 'machine')} online.</p>
		<div class="stats connected-stats">
			<div class="surface stat" data-stat="people"><div class="k">People connected</div><div class="v">${v.people.length}<small>with a session open</small></div></div>
			<div class="surface stat" data-stat="machines"><div class="k">Machines online</div><div class="v">${v.machines.length}<small>connected now</small></div></div>
			<div class="surface stat" data-stat="sessions"><div class="k">Sessions open</div><div class="v">${v.sessions}<small>remote sessions</small></div></div>
		</div>
		<p class="small muted">Someone counts as connected while they have a remote session open on a machine. A machine counts as online while its connector is connected and serving. This page keeps itself current.</p>
		<p class="section-label">People connected now</p>
		${v.people.length
			? html`<section class="card"><table class="log stack"><thead><tr><th>Account</th><th>On</th><th class="num">Sessions</th><th>Last activity</th></tr></thead>
				<tbody>${v.people.slice(0, ROWS).map((p) => html`<tr><td data-label="Account">${p.name}${p.disabled ? ' (disabled)' : ''}</td><td data-label="On">${p.machines.join(', ')}</td><td data-label="Sessions" class="num">${p.sessions}</td><td data-label="Last activity">${ago(p.lastActivity, now)}</td></tr>`)}</tbody></table>
				${more(v.people.length, 'person', 'people')}</section>`
			: html`<section class="surface empty"><p>Nobody has a remote session open right now.</p></section>`}
		<p class="section-label">Machines online now</p>
		${v.machines.length
			? html`<section class="card"><table class="log stack"><thead><tr><th>Machine</th><th>Account</th><th>Online since</th><th class="num">Sessions</th><th>Last activity</th></tr></thead>
				<tbody>${v.machines.slice(0, ROWS).map((m) => html`<tr><td data-label="Machine">${m.name}</td><td data-label="Account">${m.owner}</td><td data-label="Online since">${ago(m.onlineSince, now)}</td><td data-label="Sessions" class="num">${m.sessions}</td><td data-label="Last activity">${m.lastActivity ? ago(m.lastActivity, now) : 'No session open'}</td></tr>`)}</tbody></table>
				${more(v.machines.length, 'machine')}</section>`
			: html`<section class="surface empty"><p>No machine is online right now.</p></section>`}
	</div>`;
}
