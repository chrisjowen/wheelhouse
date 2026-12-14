// Fleetyard v1's routes (docs/design.md, "Fleetyard v1"), on a gateway with WHC_CONSOLE=v1: Account,
// Fleets (each fleet's Overview, Activity, Members and Settings) and Admin, and nothing else. Every other page goes to Account. What Wheelhouse and connectors
// use stays as it is: pairing (whose approval page is v1's "Connect this computer?"), the signed /v1
// APIs, the relay and opening a computer from here. Comms stay behind Admin's Comms switch, and cloud
// machines behind its Wheelhouse Cloud switch.
import crypto from 'node:crypto';
import type { Comms } from '../comms/comms.js';
import type { Notifications } from '../notify/notifications.js';
import { NotifyRoutes, type NotifyEvents } from './v1-notify-routes.js';
import { settingsNav, settingsPath } from './v1-notify.js';
import { CommsRetention, parseRetention, retentionWords } from '../comms/retention.js';
import type { CurrentTask } from '../comms/ship-events.js';
import { fits } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import type { Mailer } from '../mail.js';
import type { DeviceLink, Hub } from '../relay/hub.js';
import type { Device, Organization, OrgRole, Store } from '../store.js';
import type { Team } from '../teams/teams.js';
import { checkFleetSlug, managesPeople, type Fleets } from '../teams/fleets.js';
import type { Teams } from '../teams/service.js';
import { canInviteAs, checkAddress } from '../teams/teams.js';
import { FEATURES, FeatureSwitches, isFeature, type Feature } from './features.js';
import { inviteToFleet, slugFrom } from './fleet-routes.js';
import type { Html, V1Menu } from './html.js';
import { Flashes, OnceForms } from './once.js';
import type { PageKit, TeamCtx } from './team-routes.js';
import {
	accountPage,
	activityPage,
	adminPage,
	fleetSide,
	fleetsPage,
	handoffPage,
	isManager,
	isShow,
	membersPage,
	overviewPage,
	roleWord,
	settingsPage,
	SHOWS,
	tabPath,
	type ActivityItem,
	type Computer,
	type FleetTab,
	type MemberRow,
	type Show
} from './v1.js';

/** What the routes need from the control plane besides its page kit. */
export interface V1Kit<C> extends PageKit<C> {
	/** The Open form for a computer that is online, with its passkey ceremony. */
	openForm(c: C, device: Device, link: DeviceLink): Html;
	/** How the page asks for a fresh passkey before a change (Control.stepupMode). */
	stepupMode(c: C): string;
	/** A fresh passkey, or the form's own; otherwise renders a page that asks for it and re-posts (Control.stepup). */
	stepup(c: C, body: Record<string, unknown>, what: string, opts?: { formAction?: string }): Promise<boolean>;
	/** Where passkeys are optional (WHC_PASSKEYS=optional), what that weakens; empty otherwise (Control.passkeysOptionalNote). */
	passkeysNote(): Html | '';
}

/** What a hand-off link from Wheelhouse asks Fleetyard to do in a fleet (protocol.md §6.14, "Hand-off links"). */
export const HANDOFF_ACTIONS = ['invite', 'cancel', 'role', 'remove'] as const;
export type HandoffAction = (typeof HANDOFF_ACTIONS)[number];

/** The hosts a hand-off may send someone back to: Wheelhouse on their own computer. */
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * Where a hand-off may send someone back to: an http(s) address on this computer's loopback, where
 * Wheelhouse listens, and nowhere else, so a hand-off link is never an open redirect.
 */
export function wheelhouseReturn(raw: unknown): string | undefined {
	if (typeof raw !== 'string' || !raw || raw.length > 2048) return undefined;
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return undefined;
	}
	if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || !LOOPBACK.has(url.hostname)) return undefined;
	return url.href;
}

/** The return address with what came of the hand-off: `fleetyard=done` or `fleetyard=cancelled`, and the action. */
export function returnWith(back: string, outcome: 'done' | 'cancelled', action: HandoffAction): string {
	const url = new URL(back);
	url.searchParams.set('fleetyard', outcome);
	url.searchParams.set('action', action);
	return url.href;
}

/** A role as a hand-off link names it, Member or Manager, as the fleet stores it. */
const handoffRole = (raw: unknown): OrgRole | undefined => (raw === 'member' ? 'member' : raw === 'manager' ? 'admin' : undefined);

type Fleet = Organization & { role: OrgRole };
/** A fleet tab's page title. */
const TAB_TITLE: Record<FleetTab, string> = { overview: 'Overview', activity: 'Activity', members: 'Members', settings: 'Settings' };
/** A refusal: what to say, and its status. */
type Refusal = { error: string; status: number };
/** A hand-off checked and ready to confirm: what it does, in words, and doing it. */
interface Handoff {
	title: string;
	what: string;
	detail: string;
	button: string;
	danger: boolean;
	/** The fields the confirm form carries back. */
	fields: Record<string, string>;
	run(): Promise<Refusal | undefined>;
}

/** Why someone can't make or join a fleet yet: v1 needs a computer of theirs on the Gateway first. */
export function joinRefusal(connected: boolean): string | undefined {
	return connected ? undefined : 'Connect a computer to the Gateway first: you need to be on the Gateway to create or join a fleet.';
}

/** Pages kept as they are: pairing, opening a computer, passkeys and signing out. */
const KEPT = [
	/^\/pair(\/|$)/,
	/^\/machines\/[0-9a-f-]{36}\/(open|end|rename|remove)$/,
	/^\/machines\/[0-9a-f-]{36}\/(open|pins)\/(options|verify)$/,
	/^\/app\//,
	/^\/resume\//,
	/^\/account\/passkeys(\/|$)/,
	/^\/signout(-all)?$/
];
/** Cloud machines and launching them, kept for whoever has Wheelhouse Cloud switched on. */
const CLOUD = [/^\/hosted(\/|$)/, /^\/mates(\/|$)/, /^\/account\/mate-keys\//];

/** How many events Activity shows at most, and Overview's latest. */
const ACTIVITY = 200;
const LATEST = 7;
const WEEK = 7 * 86_400_000;
/** Passage steps that mean a task is done with: it is no longer in flight. */
const DONE_STEPS = new Set(['landed', 'released', 'deployed', 'on npm', 'done']);

/** Whether one of someone's tasks is still going: not landed, its PR not merged or closed, and heard of this week. */
const inFlight = (t: CurrentTask, now: number) => now - t.at < WEEK && !DONE_STEPS.has((t.step ?? '').toLowerCase()) && t.pr?.state !== 'merged' && t.pr?.state !== 'closed';

export class V1Routes<C extends TeamCtx> {
	readonly switches: FeatureSwitches;
	/** How long each fleet's comms are kept: its managers choose, within Admin's limit. */
	readonly retention: CommsRetention;
	private forms = new OnceForms<string>();
	private inviteForms = new OnceForms<Refusal | { link: string; mailed: boolean }>();
	private handoffForms = new OnceForms<Refusal | undefined>();
	private created = new Flashes<{ link: string; address: string; mailed: boolean }>();
	private saved = new Flashes<string>();
	/** The fleets' comms, where their ships' events and people joining are (control.useComms). */
	comms?: Comms;
	/** Settings' event sources, notification rules and routing preview (control.useNotify). */
	notifyRoutes?: NotifyRoutes<C>;
	/** The capture host's sources, so Activity can show a delivery no rule matched (control.useNotify). */
	private events?: NotifyEvents;

	constructor(
		private store: Store,
		private hub: Hub,
		private teams: Teams | undefined,
		private fleets: Fleets | undefined,
		private entitlements: Entitlements,
		private kit: V1Kit<C>,
		private origin: string,
		private brandName: string,
		private mailer?: Mailer
	) {
		this.switches = new FeatureSwitches(store.db, () => store.now());
		this.retention = new CommsRetention(store.db, () => store.now());
	}

	/** The computers of someone's that are on the Gateway (paired, not removed, not a cloud machine), most recently seen first. */
	private computers(userId: string): Promise<Device[]> {
		return this.store.db.query<Device>(
			`select d.* from devices d where d.user_id = $1 and d.revoked_at is null
			 and not exists (select 1 from hosted_machines h where h.device_id = d.id)
			 order by coalesce(d.last_seen_at, d.paired_at) desc, d.id`,
			[userId]
		);
	}

	/** Whether someone is on the Gateway: a computer of theirs is connected to it. */
	async connected(userId: string): Promise<boolean> {
		return (await this.computers(userId)).length > 0;
	}

	/** What the menu under their name shows them. */
	async menu(userId: string): Promise<V1Menu> {
		const [on, devices, user] = await Promise.all([this.switches.for(userId), this.computers(userId), this.store.getUser(userId)]);
		const device = devices.find((d) => this.hub.link(d.id)) ?? devices[0];
		return {
			fleets: on.fleets && !!this.fleets,
			connected: devices.length > 0,
			login: user?.github_login ?? null,
			email: user ? (user.emails.split(',').find(Boolean) ?? user.password_email) : null,
			computer: device && { name: device.name, online: !!this.hub.link(device.id) }
		};
	}

	/** Gives a fleet's Settings its notification pages: event sources (where the gateway takes events), rules and the routing preview. */
	useNotify(notify: Notifications, events?: NotifyEvents): void {
		if (!this.fleets) return;
		this.events = events;
		this.notifyRoutes = new NotifyRoutes<C>(notify, events, this.store, this.fleets, this.entitlements, {
			page: (c, fleet, title, body, status) => this.settingsPage(c, fleet, title, body, status),
			redirect: (c, location) => this.kit.redirect(c, location),
			message: (c, status, title, text) => this.kit.message(c, status, title, text)
		});
	}

	/** One of Settings' own pages, in the fleet's frame: its menu down the left, Settings current. */
	private async settingsPage(c: C, fleet: Fleet, title: string, body: Html, status?: number) {
		const [yours, people] = await Promise.all([this.yours(c.auth!.user.id), this.fleets!.people(fleet.id)]);
		const side = fleetSide({
			fleet,
			tab: 'settings',
			fleets: yours.map((f) => ({ slug: f.slug, name: f.name, role: f.role, online: f.people.filter((p) => p.online).length })),
			members: people.length,
			comms: (await this.switches.for(c.auth!.user.id)).comms
		});
		const crumbs = [{ label: 'Fleets', href: '/fleets' }, { label: fleet.name, href: `/fleets/${fleet.slug}` }, { label: 'Settings', href: tabPath(fleet.slug, 'settings') }, { label: title }];
		this.kit.page(c, `${title} · ${fleet.name}`, body, { active: 'fleets', status, side, crumbs });
	}

	/** Whether a feature is on for them. */
	async on(userId: string, feature: Feature): Promise<boolean> {
		return (await this.switches.for(userId))[feature];
	}

	/**
	 * Handles a signed-in request; false when the control plane's own handler keeps it (KEPT, and the
	 * comms and cloud pages whose switch is on for them). Every other page goes to Account.
	 */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		const user = c.auth!.user;
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		if (KEPT.some((r) => r.test(p))) return false;
		const on = await this.switches.for(user.id);
		if (CLOUD.some((r) => r.test(p))) {
			if (on.cloud) return false;
			return done(this.away(c, method));
		}
		if (method === 'GET' && p === '/account') return done(this.account(c));
		if (method === 'POST' && p === '/account/details') return done(this.saveDetails(c, body));
		if (p === '/admin' || p.startsWith('/admin/')) return done(this.admin(c, method, p, body));
		if (p === '/fleets' || p.startsWith('/fleets/') || p === '/join' || p.startsWith('/join/')) {
			if (!on.fleets || !this.fleets || !this.teams) return done(this.away(c, method));
			return this.fleetsArea(c, method, p, body, on.comms);
		}
		return done(this.away(c, method));
	}

	/** Anything else: a page goes to Account, and nothing else is done. */
	private away(c: C, method: string) {
		if (method === 'GET') return this.kit.redirect(c, '/account');
		return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
	}

	// ---- Account ----

	private async account(c: C, error?: string, status = 200) {
		const user = c.auth!.user;
		const devices = await this.computers(user.id);
		// One computer per person in v1: the one online now, else the one seen last.
		const device = devices.find((d) => this.hub.link(d.id)) ?? devices[0];
		const link = device && this.hub.link(device.id);
		const computer: Computer | undefined = device && { device, online: !!link, open: link ? this.kit.openForm(c, device, link) : '' };
		const body = accountPage({
			name: user.name,
			login: user.github_login,
			email: user.emails.split(',').find(Boolean) ?? user.password_email,
			computer,
			cloud: await this.on(user.id, 'cloud'),
			fleets: !!c.v1?.fleets,
			passkeys: await this.store.listPasskeys(user.id),
			saved: this.saved.take(c.url.searchParams.get('saved'), c.auth!.session.id),
			error,
			stepup: this.kit.stepupMode(c),
			passkeysNote: this.kit.passkeysNote()
		});
		this.kit.page(c, 'Account', body, { active: 'account', status, crumbs: [{ label: 'Account' }] });
	}

	private async saveDetails(c: C, body: Record<string, unknown>) {
		const user = c.auth!.user;
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		if (!name) return this.account(c, 'Give your name.', 400);
		if (name !== user.name) {
			await this.store.setUserName(user.id, name);
			await this.store.audit('account.renamed', { userId: user.id, ip: c.ip, detail: { from: user.name, to: name } });
			c.auth!.user = { ...user, name };
		}
		this.kit.redirect(c, `/account?saved=${this.saved.put(c.auth!.session.id, 'Saved')}`);
	}

	// ---- Admin: feature switches ----

	private async admin(c: C, method: string, p: string, body: Record<string, unknown>, error?: string): Promise<void> {
		const user = c.auth!.user;
		if (!user.is_admin) return this.kit.message(c, 403, 'Admins only', 'You need to be an admin to see this.');
		if (method === 'GET' && p === '/admin') {
			const saved = this.saved.take(c.url.searchParams.get('saved'), c.auth!.session.id);
			const body = adminPage({ switches: await this.switches.list(), retention: await this.retention.limits(), error, saved });
			return this.kit.page(c, 'Admin', body, { active: 'admin', status: error ? 400 : 200, crumbs: [{ label: 'Admin' }] });
		}
		if (method === 'GET') return this.kit.redirect(c, '/admin');
		if (p.startsWith('/admin/retention/')) return this.adminRetention(c, p, body);
		const m = /^\/admin\/features\/([a-z]+)\/(everyone|accounts)(?:\/([0-9a-f-]{36})\/remove)?$/.exec(p);
		const feature = m?.[1];
		if (!m || !isFeature(feature)) return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
		const name = FEATURES.find((f) => f.key === feature)!.name;
		const back = (said: string) => this.kit.redirect(c, `/admin?saved=${this.saved.put(c.auth!.session.id, said)}`);
		const again = (why: string) => this.admin(c, 'GET', '/admin', {}, why);
		if (m[2] === 'everyone') {
			const everyone = body.on === '1';
			await this.switches.setEveryone(feature, everyone, user.id);
			await this.store.audit('admin.feature.changed', { userId: user.id, ip: c.ip, detail: { feature, everyone } });
			const made = feature === 'knowledge' && everyone ? await this.makeDockets(user.id, c.ip) : 0;
			return back(`${name} is ${everyone ? 'on' : 'off'} for everyone.${made ? ` Made a knowledge store for ${made} fleet${made === 1 ? '' : 's'}.` : ''}`);
		}
		if (m[3]) {
			if (await this.switches.removeAccount(feature, m[3])) await this.store.audit('admin.feature.changed', { userId: user.id, ip: c.ip, detail: { feature, removed: m[3] } });
			return back(`Saved.`);
		}
		const typed = String(body.account ?? '').slice(0, 200);
		const who = await this.switches.findAccount(typed);
		if (!who) return again(`No account here is ${typed.trim() || 'that'}: type an @GitHub login or a verified email of someone who has signed in.`);
		await this.switches.addAccount(feature, who.id, user.id);
		await this.store.audit('admin.feature.changed', { userId: user.id, ip: c.ip, detail: { feature, added: who.id } });
		const made = feature === 'knowledge' ? await this.makeDockets(user.id, c.ip, who.id) : 0;
		back(`${name} is on for ${who.name}.${made ? ` Made a knowledge store for ${made} fleet${made === 1 ? '' : 's'}.` : ''}`);
	}

	/**
	 * Fleet knowledge was switched on: each fleet it now covers that has no knowledge store (Docket) gets
	 * one, where its plan has knowledge. Every fleet's, when it is on for everyone; else the fleets the
	 * account it was switched on for owns. A fleet whose store failed before is tried again. How many
	 * were made.
	 */
	private async makeDockets(by: string, ip: string, ownerId?: string): Promise<number> {
		if (!this.teams) return 0;
		const homes = await this.store.db.query<Team>(
			`select t.* from organizations o join teams t on t.id = (select h.id from teams h where h.org_id = o.id order by h.created_at, h.id limit 1)
			 where o.kind = 'company' and t.docket_state in ('off', 'failed')
			   and ($1::uuid is null or exists (select 1 from org_members m where m.org_id = o.id and m.user_id = $1::uuid and m.role = 'owner'))
			 order by o.created_at, o.id`,
			[ownerId ?? null]
		);
		let made = 0;
		for (const team of homes) {
			if (!(await this.entitlements.team(team)).knowledge.on) continue;
			await this.teams.provision(team);
			if (team.docket_state !== 'ready') continue;
			made++;
			await this.store.audit('team.docket.made', { userId: by, ip, detail: { team: team.id, fleet: team.org_id, via: 'admin.knowledge' } });
		}
		return made;
	}

	/** Admin's limit on how long fleets keep comms: for every fleet, and for fleets it names besides. */
	private async adminRetention(c: C, p: string, body: Record<string, unknown>): Promise<void> {
		const user = c.auth!.user;
		const back = (said: string) => this.kit.redirect(c, `/admin?saved=${this.saved.put(c.auth!.session.id, said)}`);
		const again = (why: string) => this.admin(c, 'GET', '/admin', {}, why);
		const removed = /^\/admin\/retention\/fleets\/([0-9a-f-]{36})\/remove$/.exec(p);
		if (removed) {
			if (await this.retention.unlimitFleet(removed[1]!)) await this.store.audit('admin.comms_retention.changed', { userId: user.id, ip: c.ip, detail: { fleet: removed[1], removed: true } });
			return back('Saved.');
		}
		if (p !== '/admin/retention/everyone' && p !== '/admin/retention/fleets') return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
		const max = parseRetention(body.max);
		if (max === undefined) return again('Pick how long comms can be kept.');
		if (p === '/admin/retention/everyone') {
			await this.retention.limitEveryone(max, user.id);
			await this.store.audit('admin.comms_retention.changed', { userId: user.id, ip: c.ip, detail: { everyone: max } });
			return back(`Fleets can keep comms ${max === null ? 'forever' : `up to ${retentionWords(max)}`}.`);
		}
		const typed = String(body.fleet ?? '').slice(0, 200);
		const fleet = await this.retention.findFleet(typed);
		if (!fleet) return again(`No fleet here is at ${typed.trim() || 'that address'}: type a fleet's address, as in /fleets/<address>.`);
		await this.retention.limitFleet(fleet.id, max, user.id);
		await this.store.audit('admin.comms_retention.changed', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, max } });
		back(`${fleet.name} can keep comms ${max === null ? 'forever' : `up to ${retentionWords(max)}`}.`);
	}

	// ---- Fleets ----

	private async fleetsArea(c: C, method: string, p: string, body: Record<string, unknown>, comms: boolean): Promise<boolean> {
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		if (method === 'GET' && (p === '/fleets' || p === '/fleets/')) return done(this.list(c));
		if (method === 'POST' && p === '/fleets') return done(this.create(c, body));
		if (method === 'GET' && p === '/join') return done(this.kit.redirect(c, '/fleets'));
		let m = /^\/join\/invites\/([0-9a-f-]{36})\/(accept|decline)$/.exec(p);
		if (m && method === 'POST') return done(this.answer(c, m[1]!, m[2] as 'accept' | 'decline'));
		// An invite link: the fleet routes show and take it, once this person is on the Gateway.
		m = /^\/join\/([A-Za-z0-9_-]{20,64})$/.exec(p);
		if (m) {
			const refused = joinRefusal(await this.connected(c.auth!.user.id));
			if (!refused) return false;
			return done(this.kit.message(c, 403, 'Connect a computer first', refused));
		}
		m = /^\/fleets\/([a-z0-9][a-z0-9._-]{0,62})(\/.*)?$/.exec(p);
		const fleet = m && (await this.fleets!.of(m[1]!, c.auth!.user.id));
		if (!m || !fleet || fleet.kind !== 'company') return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		const rest = m[2] ?? '';
		// The fleet's comms, behind Admin's Comms switch: the fleet routes keep them.
		const toComms = rest.startsWith('/comms') || (method === 'GET' && !rest && (c.url.searchParams.has('comms') || c.url.searchParams.has('topic')));
		if (toComms) return comms ? false : done(this.away(c, method));
		if (method === 'GET') {
			const tab: FleetTab | undefined = rest === '' || rest === '/' ? 'overview' : rest === '/activity' ? 'activity' : rest === '/members' ? 'members' : rest === '/settings' ? 'settings' : undefined;
			if (tab) return done(this.fleet(c, fleet, tab, comms));
		}
		if (rest.startsWith('/settings/') && this.notifyRoutes && (await this.notifyRoutes.handle(c, fleet, method, rest.slice('/settings'.length), body))) return true;
		if (method === 'POST' && rest === '/invites') return done(this.invite(c, fleet, body, comms));
		if (method === 'POST' && rest === '/retention') return done(this.keep(c, fleet, body, comms));
		if (method === 'POST' && rest === '/name') return done(this.rename(c, fleet, body, comms));
		const h = /^\/confirm\/([a-z]+)$/.exec(rest);
		if (h && (HANDOFF_ACTIONS as readonly string[]).includes(h[1]!) && (method === 'GET' || method === 'POST')) {
			return done(this.handoff(c, fleet, h[1] as HandoffAction, method, body));
		}
		const r = /^\/(invites|people)\/([0-9a-f-]{36})\/(revoke|remove|role)$/.exec(rest);
		if (r && method === 'POST' && r[1] === 'invites' && r[3] === 'revoke') return done(this.revoke(c, fleet, r[2]!));
		if (r && method === 'POST' && r[1] === 'people' && r[3] === 'remove') return done(this.remove(c, fleet, r[2]!, comms));
		if (r && method === 'POST' && r[1] === 'people' && r[3] === 'role') return done(this.role(c, fleet, r[2]!, body, comms));
		if (method === 'POST' && rest === '/leave') return done(this.leave(c, fleet, comms));
		if (method === 'POST' && rest === '/delete') return done(this.destroy(c, fleet, body, comms));
		return done(method === 'GET' ? this.kit.redirect(c, `/fleets/${fleet.slug}`) : this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
	}

	/** Which of these people have a computer online now. */
	private async onlineOf(userIds: string[]): Promise<Set<string>> {
		const seen = await this.gateway(userIds);
		return new Set([...seen].filter(([, g]) => g.state === 'online').map(([id]) => id));
	}

	/** The organisation fleets someone is in, each with its people and who of them is online now. */
	private async yours(userId: string) {
		const fleets = (await this.fleets!.visible(userId)).filter((f) => f.kind === 'company');
		const people = await Promise.all(fleets.map((f) => this.fleets!.people(f.id)));
		const online = await this.onlineOf([...new Set(people.flat().map((p) => p.user_id))]);
		return fleets.map((f, i) => ({ ...f, people: people[i]!.map((p) => ({ user_id: p.user_id, name: p.name, online: online.has(p.user_id) })) }));
	}

	private async list(c: C, form?: { values?: { name: string }; error?: string; status?: number }) {
		const user = c.auth!.user;
		const fleets = await this.yours(user.id);
		const last = await Promise.all(fleets.map(async (f) => (this.comms ? (await this.comms.store.activity(f.id, 1))[0] : undefined)));
		const invites = (await this.fleets!.waitingFor(user)).map((w) => ({ id: w.invite.id, fleet: w.fleet.name, inviter: w.inviter, role: w.invite.role as OrgRole, at: w.invite.created_at }));
		const body = fleetsPage({
			me: user.id,
			connected: await this.connected(user.id),
			fleets: fleets.map((f, i) => ({ slug: f.slug, name: f.name, role: f.role, people: f.people, last: last[i] })),
			invites,
			once: this.forms.issue(c.auth!.session.id),
			creating: c.url.searchParams.get('new') === '1' || !!form,
			values: form?.values,
			error: form?.error,
			now: this.store.now()
		});
		this.kit.page(c, 'Fleets', body, { active: 'fleets', status: form?.status, crumbs: [{ label: 'Fleets' }] });
	}

	/** A free address for a new fleet, from its name: the name's own, else with a short suffix. */
	private async freeSlug(name: string): Promise<string | undefined> {
		const base = slugFrom(name).slice(0, 32).replace(/-+$/, '') || 'fleet';
		for (const slug of [base, ...Array.from({ length: 5 }, () => `${base}-${crypto.randomBytes(2).toString('hex')}`)]) {
			if (checkFleetSlug(slug)) continue;
			if (!(await this.store.db.query('select 1 from organizations where slug = $1', [slug])).length && !(await this.teams!.store.bySlug(slug))) return slug;
		}
		return undefined;
	}

	private async create(c: C, body: Record<string, unknown>) {
		const user = c.auth!.user;
		// A fleet gets a knowledge store (Docket) only while Admin's Fleet knowledge is on for its maker.
		const knowledgeOn = await this.on(user.id, 'knowledge');
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		const again = (error: string, status = 400) => this.list(c, { values: { name }, error, status });
		const refused = joinRefusal(await this.connected(user.id));
		if (refused) return again(refused, 403);
		if (!name) return again('Give the fleet a name.');
		const made = this.forms.run(body.once, c.auth!.session.id, async () => {
			const { teams, knowledge } = await this.entitlements.personal(user.id);
			if (!teams.on) return 'disabled';
			if (!fits(teams.limits.teams, await this.teams!.store.countMadeBy(user.id))) return 'limit';
			const slug = await this.freeSlug(name);
			if (!slug) return 'taken';
			const result = await this.fleets!.create(name, slug, user, teams.limits.teams, () => knowledge.on && knowledgeOn);
			if (typeof result === 'string') return result;
			await this.store.audit('fleet.created', { userId: user.id, ip: c.ip, detail: { fleet: result.fleet.id, kind: 'team', slug, team: result.team.id, docket: result.team.docket_state, via: 'v1' } });
			return `/fleets/${result.fleet.slug}`;
		});
		if (!made) return again('This form is out of date: try again.', 409);
		const result = await made;
		if (result === 'taken') return again('Pick another name: that one is taken.', 409);
		if (result === 'limit') return again('You have made as many fleets as one person can.', 403);
		if (result === 'disabled') return again('Making fleets is turned off for your account.', 403);
		this.kit.redirect(c, result);
	}

	/** Accepts or declines an invite waiting for this person: accepting needs a computer of theirs on the Gateway. */
	private async answer(c: C, inviteId: string, answer: 'accept' | 'decline') {
		const user = c.auth!.user;
		const found = (await this.fleets!.waitingFor(user)).find((w) => w.invite.id === inviteId);
		if (!found) return this.list(c, { error: 'That invite isn’t waiting for you any more.', status: 410 });
		if (answer === 'decline') {
			await this.fleets!.decline(found.invite);
			await this.store.audit('fleet.invite.declined', { userId: user.id, ip: c.ip, detail: { fleet: found.fleet.id, invite: inviteId } });
			return this.kit.redirect(c, '/fleets');
		}
		const refused = joinRefusal(await this.connected(user.id));
		if (refused) return this.list(c, { error: refused, status: 403 });
		const team = await this.teams!.store.get(found.invite.team_id);
		if (!team || !(await this.entitlements.team(team)).teams.on) return this.list(c, { error: 'Fleets are turned off for that fleet.', status: 403 });
		if (!(await this.fleets!.accept(found.invite, user.id))) return this.list(c, { error: 'That invite was just used, cancelled or expired.', status: 410 });
		await this.store.audit('fleet.joined', { userId: user.id, ip: c.ip, detail: { fleet: found.fleet.id, team: team.id, invite: inviteId, role: found.invite.role } });
		this.kit.redirect(c, `/fleets/${found.fleet.slug}`);
	}

	/**
	 * Whether each of these people has a computer connected to the Gateway, and online now: the one
	 * online, else the one seen last, by name.
	 */
	private async gateway(userIds: string[]): Promise<Map<string, { state: 'online' | 'offline'; computer: string; seen: number | null }>> {
		const seen = new Map<string, { state: 'online' | 'offline'; computer: string; seen: number | null }>();
		if (!userIds.length) return seen;
		const devices = await this.store.db.query<{ id: string; user_id: string; name: string; last_seen_at: number | null }>(
			`select d.id, d.user_id, d.name, d.last_seen_at from devices d where d.user_id = any($1::uuid[]) and d.revoked_at is null
			 and not exists (select 1 from hosted_machines h where h.device_id = d.id)
			 order by coalesce(d.last_seen_at, d.paired_at) desc, d.id`,
			[userIds]
		);
		for (const d of devices) {
			const online = !!this.hub.link(d.id);
			if (seen.get(d.user_id)?.state === 'online' || (seen.has(d.user_id) && !online)) continue;
			seen.set(d.user_id, { state: online ? 'online' : 'offline', computer: d.name, seen: d.last_seen_at });
		}
		return seen;
	}

	/** A fleet's people as its pages show them: where their computer is, and what their ships say they are on. */
	private async members(fleet: Fleet): Promise<{ rows: MemberRow[]; tasks: Map<string, CurrentTask[]> }> {
		const people = await this.fleets!.people(fleet.id);
		const [gateway, tasks] = await Promise.all([this.gateway(people.map((p) => p.user_id)), this.comms ? this.comms.currentTasks(fleet.id) : new Map<string, CurrentTask[]>()]);
		const now = this.store.now();
		const rows = people.map((p): MemberRow => {
			const g = gateway.get(p.user_id);
			const going = (tasks.get(p.user_id) ?? []).find((t) => inFlight(t, now));
			return { ...p, gateway: g?.state ?? 'none', computer: g?.computer, seen: g?.seen, task: going && { title: going.task.title, step: going.step } };
		});
		return { rows, tasks };
	}

	/** A fleet's page: its menu down the left, and the tab asked for. */
	private async fleet(c: C, fleet: Fleet, tab: FleetTab, comms: boolean, flash: { error?: string; status?: number } = {}) {
		const user = c.auth!.user;
		const now = this.store.now();
		const [yours, { rows, tasks }] = await Promise.all([this.yours(user.id), this.members(fleet)]);
		const saved = this.saved.take(c.url.searchParams.get('saved'), c.auth!.session.id);
		let body: Html;
		if (tab === 'overview') {
			const going = [...tasks.values()].flat().filter((t) => inFlight(t, now));
			const [latest, merged, invites] = await Promise.all([
				this.comms ? this.comms.store.activity(fleet.id, LATEST) : [],
				this.comms ? this.comms.store.activity(fleet.id, 1000, { kinds: ['ship.pr.merged'], since: now - WEEK }) : [],
				this.fleets!.liveInvites(fleet.id)
			]);
			body = overviewPage({ fleet, me: user.id, people: rows, invites: invites.length, tasks: { inFlight: going.length, ships: new Set(going.map((t) => t.ship?.id ?? '')).size }, merged: merged.length, latest, now });
		} else if (tab === 'activity') {
			const show: Show = isShow(c.url.searchParams.get('show')) ? (c.url.searchParams.get('show') as Show) : 'all';
			const asked = c.url.searchParams.get('who') ?? '';
			const who = rows.some((p) => p.user_id === asked) ? asked : '';
			const merge = show === 'all' && !who;
			const [events, counts, kept] = await Promise.all([
				this.comms ? this.comms.store.activity(fleet.id, ACTIVITY, { kinds: SHOWS[show].kinds, actor: who || undefined }) : [],
				this.comms ? this.comms.store.activityCounts(fleet.id) : new Map<string, number>(),
				this.retention.kept(fleet.id)
			]);
			const since = kept === null ? 0 : now - kept * 86_400_000;
			const [unrouted, unroutedTotal] = this.events
				? await Promise.all([merge ? this.events.store.unrouted(fleet.id, since, ACTIVITY) : Promise.resolve([]), this.events.store.unroutedCount(fleet.id, since)])
				: [[], 0];
			const items: ActivityItem[] = merge
				? [
						...events.map((event): ActivityItem => ({ t: 'event', event })),
						...unrouted.map(
							(u): ActivityItem => ({
								t: 'unrouted',
								unrouted: { at: u.at, source: u.source_name, kind: u.kind, href: `${settingsPath(fleet.slug, 'sources')}/${u.source_id}/deliveries/${u.id}` }
							})
						)
					]
						.sort((a, b) => (b.t === 'event' ? b.event.at : b.unrouted.at) - (a.t === 'event' ? a.event.at : a.unrouted.at))
						.slice(0, ACTIVITY)
				: events.map((event): ActivityItem => ({ t: 'event', event }));
			const count = (k: Show) => [...counts].filter(([kind]) => !SHOWS[k].kinds || (SHOWS[k].kinds as readonly string[]).includes(kind)).reduce((n, [, v]) => n + v, 0);
			const countsRecord = Object.fromEntries((Object.keys(SHOWS) as Show[]).map((k) => [k, count(k)])) as Record<Show, number>;
			countsRecord.all += unroutedTotal;
			body = activityPage({
				fleet,
				me: user.id,
				items,
				show,
				who,
				counts: countsRecord,
				people: rows,
				kept,
				limit: ACTIVITY,
				now
			});
		} else if (tab === 'members') {
			body = membersPage({
				fleet,
				me: user.id,
				people: rows,
				invites: managesPeople(fleet.role) ? await this.fleets!.liveInvites(fleet.id) : [],
				once: this.inviteForms.issue(c.auth!.session.id),
				created: this.created.take(c.url.searchParams.get('created'), c.auth!.session.id),
				saved,
				error: flash.error,
				now
			});
		} else {
			body = settingsPage({ fleet, retention: await this.retention.of(fleet.id), stepup: this.kit.stepupMode(c), saved, error: flash.error, nav: this.notifyRoutes ? settingsNav(fleet, 'general') : undefined });
		}
		const side = fleetSide({
			fleet,
			tab,
			fleets: yours.map((f) => ({ slug: f.slug, name: f.name, role: f.role, online: f.people.filter((p) => p.online).length })),
			members: rows.length,
			comms
		});
		const crumbs = [{ label: 'Fleets', href: '/fleets' }, { label: fleet.name, ...(tab === 'overview' ? {} : { href: `/fleets/${fleet.slug}` }) }];
		this.kit.page(c, tab === 'overview' ? fleet.name : `${TAB_TITLE[tab]} · ${fleet.name}`, body, { active: 'fleets', status: flash.status, side, crumbs });
	}

	/** Invites someone by email or GitHub login, as a member, or as a manager (an admin) when an owner asks. */
	private async invite(c: C, fleet: Fleet, body: Record<string, unknown>, comms: boolean) {
		const again = (error: string, status = 400) => this.fleet(c, fleet, 'members', comms, { error, status });
		const checked = await this.checkInvite(c, fleet, body.address, body.role === 'admin' ? 'admin' : 'member');
		if ('error' in checked) return again(checked.error, checked.status);
		const made = this.inviteForms.run(body.once, c.auth!.session.id, () => this.sendInvite(c, fleet, checked));
		if (!made) return again('This form is out of date: try again.', 409);
		const result = await made;
		if ('error' in result) return again(result.error, result.status);
		this.kit.redirect(c, `${tabPath(fleet.slug, 'members')}?created=${this.created.put(c.auth!.session.id, { link: result.link, address: checked.address, mailed: result.mailed })}`);
	}

	/** A manager's choice of how long the fleet keeps its comms and activity, within Admin's limit. */
	private async keep(c: C, fleet: Fleet, body: Record<string, unknown>, comms: boolean) {
		const user = c.auth!.user;
		const again = (error: string, status = 400) => this.fleet(c, fleet, 'settings', comms, { error, status });
		if (!isManager(fleet.role)) return again('Only the fleet’s managers choose how long comms are kept.', 403);
		const days = parseRetention(body.days);
		if (days === undefined) return again('Pick how long to keep comms.');
		if (!(await this.retention.choose(fleet.id, days, user.id))) {
			const { limit } = await this.retention.of(fleet.id);
			return again(`This Gateway keeps comms ${limit === null ? 'forever' : `at most ${retentionWords(limit)}`}.`);
		}
		await this.store.audit('fleet.comms_retention.changed', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, days } });
		this.kit.redirect(c, `${tabPath(fleet.slug, 'settings')}?saved=${this.saved.put(c.auth!.session.id, 'Saved')}`);
	}

	/** A manager renames the fleet; its address stays. */
	private async rename(c: C, fleet: Fleet, body: Record<string, unknown>, comms: boolean) {
		const user = c.auth!.user;
		const again = (error: string, status = 400) => this.fleet(c, fleet, 'settings', comms, { error, status });
		if (!isManager(fleet.role)) return again('Only the fleet’s managers rename it.', 403);
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		if (!name) return again('Give the fleet a name.');
		if (name !== fleet.name) {
			await this.fleets!.rename(fleet.id, name);
			await this.store.audit('fleet.renamed', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, from: fleet.name, to: name } });
		}
		this.kit.redirect(c, `${tabPath(fleet.slug, 'settings')}?saved=${this.saved.put(c.auth!.session.id, 'Saved')}`);
	}

	/** Whether this person may invite that address as that role here, and the fleet's team to invite to. */
	private async checkInvite(c: C, fleet: Fleet, rawAddress: unknown, role: 'member' | 'admin'): Promise<Refusal | { address: string; role: 'member' | 'admin'; teamId: string; max: number | null }> {
		const actor = fleet.role === 'billing' ? 'member' : fleet.role;
		if (!managesPeople(fleet.role) || !canInviteAs(actor, role)) return { error: 'You can’t make that invite.', status: 403 };
		const address = checkAddress(String(rawAddress ?? '').slice(0, 200));
		if (typeof address !== 'string') return { error: address.error, status: 400 };
		const home = await this.fleets!.homeTeam(fleet.id);
		if (!home) return { error: 'This fleet has no team to invite to.', status: 409 };
		const max = (await this.entitlements.team(home, c.auth!.user.id)).teams.limits.invites;
		return { address, role, teamId: home.id, max };
	}

	private async sendInvite(c: C, fleet: Fleet, i: { address: string; role: 'member' | 'admin'; teamId: string; max: number | null }): Promise<Refusal | { link: string; mailed: boolean }> {
		if (!fits(i.max, (await this.fleets!.liveInvites(fleet.id)).length)) return { error: `A fleet can have ${i.max} invites waiting at once. Cancel some first.`, status: 409 };
		const kit = { teams: this.teams!, store: this.store, origin: this.origin, brandName: this.brandName, mailer: this.mailer };
		return inviteToFleet(kit, c.auth!.user, c.ip, fleet, i.teamId, i.address, i.role);
	}

	private async revoke(c: C, fleet: Fleet, inviteId: string) {
		if (managesPeople(fleet.role)) await this.cancelInvite(c, fleet, inviteId);
		this.kit.redirect(c, tabPath(fleet.slug, 'members'));
	}

	/** Cancels one of the fleet's invites; false when it wasn't waiting. Scoped to the fleet: another fleet's invite cancels nothing. */
	private async cancelInvite(c: C, fleet: Fleet, inviteId: string): Promise<boolean> {
		if (!(await this.fleets!.revokeInvite(fleet.id, inviteId))) return false;
		await this.store.audit('fleet.invite.revoked', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, invite: inviteId } });
		return true;
	}

	private async remove(c: C, fleet: Fleet, userId: string, comms: boolean) {
		const refused = await this.removePerson(c, fleet, userId);
		if (refused) return this.fleet(c, fleet, 'members', comms, refused);
		this.kit.redirect(c, tabPath(fleet.slug, 'members'));
	}

	/** An owner makes someone a Member or a Manager. */
	private async role(c: C, fleet: Fleet, userId: string, body: Record<string, unknown>, comms: boolean) {
		const role: OrgRole | undefined = body.role === 'admin' ? 'admin' : body.role === 'member' ? 'member' : undefined;
		if (!role) return this.fleet(c, fleet, 'members', comms, { error: 'Make them Member or Manager.', status: 400 });
		const refused = await this.changeRole(c, fleet, userId, role);
		if (refused) return this.fleet(c, fleet, 'members', comms, refused);
		this.kit.redirect(c, `${tabPath(fleet.slug, 'members')}?saved=${this.saved.put(c.auth!.session.id, 'Saved')}`);
	}

	/** Why this person can't remove them, if they can't: owners remove anyone but themselves, admins remove members. */
	private mayRemove(c: C, fleet: Fleet, userId: string, target: OrgRole | undefined): Refusal | undefined {
		if (!target) return { error: 'They are not in this fleet.', status: 404 };
		const may = fleet.role === 'owner' || (fleet.role === 'admin' && (target === 'member' || target === 'billing'));
		if (!may || userId === c.auth!.user.id) return { error: 'You can’t remove them.', status: 403 };
		return undefined;
	}

	private async removePerson(c: C, fleet: Fleet, userId: string): Promise<Refusal | undefined> {
		const target = await this.store.orgRole(fleet.id, userId);
		const refused = this.mayRemove(c, fleet, userId, target);
		if (refused) return refused;
		const r = await this.fleets!.remove(fleet.id, userId, c.auth!.user.id);
		if (r === 'last-owner') return { error: 'A fleet needs an owner.', status: 409 };
		if (typeof r === 'object') return { error: `They are the only owner of ${r.teamOwner}.`, status: 409 };
		if (r === 'removed') {
			await this.store.grants.removePerson(fleet.id, userId, c.auth!.user.id);
			await this.store.audit('fleet.member.removed', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, member: userId, role: target } });
		}
		return undefined;
	}

	/** Why this person can't make them Member or Manager, if they can't: managers change roles, never their own; only an owner changes another owner's. */
	private mayChangeRole(c: C, fleet: Fleet, userId: string, target: OrgRole | undefined): Refusal | undefined {
		if (!managesPeople(fleet.role)) return { error: 'Only the fleet’s managers change roles.', status: 403 };
		if (!target) return { error: 'They are not in this fleet.', status: 404 };
		if (userId === c.auth!.user.id) return { error: 'You can’t change your own role.', status: 403 };
		if (target === 'owner' && fleet.role !== 'owner') return { error: 'Only the fleet’s owner changes an owner’s role.', status: 403 };
		return undefined;
	}

	private async changeRole(c: C, fleet: Fleet, userId: string, role: OrgRole): Promise<Refusal | undefined> {
		const before = await this.store.orgRole(fleet.id, userId);
		const refused = this.mayChangeRole(c, fleet, userId, before);
		if (refused) return refused;
		if (before === role) return undefined;
		const r = await this.fleets!.setRole(fleet.id, userId, role as 'member' | 'admin');
		if (r === 'missing') return { error: 'They are not in this fleet.', status: 404 };
		if (r === 'last-owner') return { error: 'A fleet needs an owner.', status: 409 };
		if (typeof r === 'object') return { error: `They are the only owner of ${r.teamOwner}.`, status: 409 };
		await this.store.audit('fleet.role.changed', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, member: userId, from: before, to: role } });
		return undefined;
	}

	// ---- Hand-off links from Wheelhouse (protocol.md §6.14, "Hand-off links") ----

	/**
	 * A change Wheelhouse asked for, confirmed here: the link (a GET) only shows what will happen; the
	 * person's passkey confirms it (a POST, with the session's step-up rules), and only then is it done
	 * and they go back to the Wheelhouse address given, which must be on their own computer.
	 */
	private async handoff(c: C, fleet: Fleet, action: HandoffAction, method: 'GET' | 'POST', body: Record<string, unknown>) {
		const params: Record<string, unknown> = method === 'GET' ? Object.fromEntries(c.url.searchParams) : body;
		const given = params.return;
		const back = given === undefined || given === '' ? undefined : wheelhouseReturn(given);
		if (given && !back) return this.kit.message(c, 400, 'Not a Wheelhouse address', 'This link sends you back to somewhere that isn’t Wheelhouse on your computer, so nothing was done. Start again from Wheelhouse.');
		const home = `/fleets/${fleet.slug}`;
		const cancel = back ? returnWith(back, 'cancelled', action) : home;
		// Confirming ends in a redirect to Wheelhouse, which the page's form-action must allow: that one
		// checked origin, on these pages only.
		const formAction = back ? new URL(back).origin : undefined;
		const planned = await this.plan(c, fleet, action, params);
		const show = (h: Handoff | undefined, refusal?: Refusal) =>
			this.kit.page(
				c,
				h?.title ?? 'Can’t do that',
				handoffPage({ fleet, action, handoff: h, back, cancel, once: this.handoffForms.issue(c.auth!.session.id), stepup: this.kit.stepupMode(c), error: refusal?.error }),
				{
					active: 'fleets',
					status: refusal?.status ?? 200,
					narrow: true,
					formAction,
					crumbs: [{ label: 'Fleets', href: '/fleets' }, { label: fleet.name, href: `/fleets/${fleet.slug}` }, { label: h?.title ?? 'Can’t do that' }]
				}
			);
		if ('error' in planned) return show(undefined, planned);
		if (method === 'GET') return show(planned);
		if (!(await this.kit.stepup(c, body, planned.what.replace(/\.$/, '').replace(/^./, (l) => l.toLowerCase()), { formAction }))) return;
		const ran = this.handoffForms.run(body.once, c.auth!.session.id, () => planned.run());
		if (!ran) return show(planned, { error: 'This form is out of date: try again.', status: 409 });
		const refused = await ran;
		if (refused) return show(planned, refused);
		this.kit.redirect(c, back ? returnWith(back, 'done', action) : home);
	}

	/** Checks a hand-off against the fleet and this person's role in it, and says exactly what it will do. */
	private async plan(c: C, fleet: Fleet, action: HandoffAction, params: Record<string, unknown>): Promise<Handoff | Refusal> {
		const str = (k: string) => (typeof params[k] === 'string' ? (params[k] as string) : '');
		const back: Record<string, string> = str('return') ? { return: str('return') } : {};
		const uuid = (k: string) => (/^[0-9a-f-]{36}$/.test(str(k)) ? str(k) : undefined);
		if (action === 'invite') {
			const role = handoffRole(str('role') || 'member');
			if (!role) return { error: 'Invite them as Member or Manager.', status: 400 };
			const checked = await this.checkInvite(c, fleet, str('address'), role as 'member' | 'admin');
			if ('error' in checked) return checked;
			const github = checked.address.startsWith('@');
			return {
				title: 'Invite someone',
				what: `Invite ${checked.address} to ${fleet.name} as ${roleWord(role)}.`,
				detail: `${github ? 'It waits on their Fleets page once they sign in with GitHub' : this.mailer ? 'We email them a link, and it waits on their Fleets page' : 'It waits on their Fleets page once they sign in with this email'}. They join once they accept and their computer is on the Gateway. The invite lasts 7 days.`,
				button: 'Send invite',
				danger: false,
				fields: { address: checked.address, role: role === 'admin' ? 'manager' : 'member', ...back },
				run: async () => {
					const sent = await this.sendInvite(c, fleet, checked);
					return 'error' in sent ? sent : undefined;
				}
			};
		}
		if (action === 'cancel') {
			if (!managesPeople(fleet.role)) return { error: 'Only the fleet’s managers cancel invites.', status: 403 };
			const id = uuid('invite');
			const invite = id && (await this.fleets!.liveInvites(fleet.id)).find((i) => i.id === id);
			if (!invite) return { error: 'That invite isn’t waiting any more.', status: 404 };
			const who = invite.address || 'anyone with the link';
			return {
				title: 'Cancel an invite',
				what: `Cancel the invite to ${fleet.name} for ${who}.`,
				detail: `Its link stops working, and it leaves their Fleets page. You can invite them again later.`,
				button: 'Cancel invite',
				danger: true,
				fields: { invite: invite.id, ...back },
				run: async () => ((await this.cancelInvite(c, fleet, invite.id)) ? undefined : { error: 'That invite isn’t waiting any more.', status: 410 })
			};
		}
		const id = uuid('person');
		const person = id && (await this.fleets!.people(fleet.id)).find((p) => p.user_id === id);
		if (!id || !person) return { error: 'They are not in this fleet.', status: 404 };
		const name = person.github_login ? `${person.name} (@${person.github_login})` : person.name;
		if (action === 'role') {
			const role = handoffRole(str('role'));
			if (!role) return { error: 'Make them Member or Manager.', status: 400 };
			const refused = this.mayChangeRole(c, fleet, id, person.role);
			if (refused) return refused;
			return {
				title: 'Change a role',
				what: `Make ${name} ${role === 'admin' ? 'a Manager' : 'a Member'} of ${fleet.name}.`,
				detail:
					person.role === role
						? `They are ${roleWord(role) === 'Manager' ? 'a Manager' : 'a Member'} already: nothing changes.`
						: role === 'admin'
							? 'Managers invite people, cancel invites and remove members.'
							: 'They stop managing the fleet: no more inviting or removing people.',
				button: `Make ${roleWord(role)}`,
				danger: false,
				fields: { person: id, role: role === 'admin' ? 'manager' : 'member', ...back },
				run: () => this.changeRole(c, fleet, id, role)
			};
		}
		const refused = this.mayRemove(c, fleet, id, person.role);
		if (refused) return refused;
		return {
			title: 'Remove someone',
			what: `Remove ${name} from ${fleet.name}.`,
			detail: 'They leave the fleet and its teams, and their machines leave it with them. Their own account and machines stay theirs. To have them back, invite them again.',
			button: 'Remove',
			danger: true,
			fields: { person: id, ...back },
			run: () => this.removePerson(c, fleet, id)
		};
	}

	private async leave(c: C, fleet: Organization & { role: OrgRole }, comms: boolean) {
		const r = await this.fleets!.remove(fleet.id, c.auth!.user.id);
		if (r === 'last-owner') return this.fleet(c, fleet, 'settings', comms, { error: 'You are its only owner, and a fleet needs one.', status: 409 });
		if (typeof r === 'object') return this.fleet(c, fleet, 'settings', comms, { error: `You are the only owner of ${r.teamOwner}.`, status: 409 });
		await this.store.grants.removePerson(fleet.id, c.auth!.user.id, c.auth!.user.id);
		await this.store.audit('fleet.left', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id } });
		this.kit.redirect(c, '/fleets');
	}

	/** A manager deletes the fleet for everyone in it, confirmed by typing its name and a fresh passkey: its team, people, invites, comms and activity go with it. */
	private async destroy(c: C, fleet: Fleet, body: Record<string, unknown>, comms: boolean) {
		const again = (error: string, status = 400) => this.fleet(c, fleet, 'settings', comms, { error, status });
		if (!isManager(fleet.role)) return again('Only the fleet’s managers delete it.', 403);
		if (String(body.confirm ?? '').trim() !== fleet.name) return again('Type the fleet’s name exactly to delete it.');
		if (!(await this.kit.stepup(c, body, `delete ${fleet.name}`))) return;
		await this.fleets!.destroy(fleet.id);
		await this.store.audit('fleet.deleted', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, name: fleet.name } });
		this.kit.redirect(c, '/fleets');
	}
}
