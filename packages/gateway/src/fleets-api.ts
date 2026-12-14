// Wheelhouse's way to a person's fleets (protocol.md §6.14, docs/design.md "Fleets from Wheelhouse"):
// the Fleet plugin makes or joins a fleet, lists its people and its machines, and takes the ship's own
// machine out of a fleet or puts it back, through the paired connection. Every request is signed with
// the ship's device key, method, path and body included, and acts for that ship's person only, within
// their role:
//
//   GET  /v1/fleets                                   their fleets, which this ship is in, invites waiting
//   POST /v1/fleets                                   make a fleet (this ship joins it)
//   POST /v1/fleets/invite                            what an invite link is for, without using it
//   POST /v1/fleets/join                              join with an invite link, or one waiting for them (this ship joins)
//   GET  /v1/fleets/<slug>/people                     the fleet's people, whether they're on, their current tasks, invites waiting
//   GET  /v1/fleets/<slug>/machines                   the fleet's machines and Firstmates: status, never terminals
//   POST /v1/fleets/<slug>/machines/<id>/remove       take a machine of their own out of the fleet
//   POST /v1/fleets/<slug>/machines/<id>/connect      put a machine of their own back in
//   GET  /v1/fleets/<slug>/cloud                      the fleet's cloud policy, and their cloud machines launched for it
//   POST /v1/fleets/<slug>/cloud/<id>/ephemeral       one of those deleted when idle, or stopped
//   POST /v1/fleets/<slug>/cloud/<id>/delete          delete one of those, its name typed to confirm
//   GET  /v1/fleets/<slug>/events                     the fleet's events feed, its sources, and their own routes
//   POST /v1/fleets/<slug>/events/routes              where one source's events reach them
//   GET  /v1/fleets/<slug>/comms?after=<cursor>       the fleet's comms since a cursor, or "start from a snapshot"
//   GET  /v1/fleets/<slug>/comms/snapshot             its people, topics and their latest events, from scratch
//   POST /v1/fleets/<slug>/comms                      a message from the person, in the crew room or an open topic
//   POST /v1/fleets/<slug>/comms/read                 how far the person has read a topic
//   POST /v1/fleets/<slug>/comms/reviews              the person asks the fleet to review their PR: a review topic
//   POST /v1/fleets/<slug>/comms/reviews/state        their PR is open, merged or closed: its topic follows
//   POST /v1/fleets/<slug>/comms/<topic>/ask          the person sends their own first mate to review a PR topic
//   POST /v1/fleets/<slug>/comms/<topic>/verdict      their first mate's verdict, once per open ask of theirs
//   POST /v1/fleets/<slug>/comms/questions            the person asks the fleet a question: a question topic
//   POST /v1/fleets/<slug>/comms/<topic>/knowledge    an answer to a question saved to the fleet's Docket
//   POST /v1/fleets/<slug>/comms/hide                 an owner or admin hides a post
//   POST /v1/fleets/<slug>/comms/ships                what this ship's Firstmate did: tasks, passage steps, PRs, screenshots, documents, previews
//   GET  /v1/fleets/<slug>/notifications?after=<seq>  the person's notifications changed after a seq, or everything open
//   POST /v1/fleets/<slug>/notifications              the person sends one: by hand, or by their own rules for their own ship's events
//   GET  /v1/fleets/<slug>/notifications/sent         what they sent lately, and who handed each to their Firstmate
//   POST /v1/fleets/<slug>/notifications/<id>/state   their own copy dismissed, open again, or handed to their Firstmate
//   POST /v1/fleets/<slug>/notifications/clear        their open notifications dismissed up to a seq
//
// A cloud machine is launched with the machines API (§6.10 `mate.machine`, with `fleet`), approved with the
// owner's passkey on Fleetyard as before. The cloud policy and the event sources are set on Fleetyard.
//
// What an owner or admin does to other people stays on Fleetyard behind its passkey session (invites
// beyond the first, roles, removing someone else's machine, cloud and event policy, event sources): these
// answers link there (`manage`).
// Remote access is never in any of it: it stays with each machine's owner whatever fleets it is in.
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { json } from './api.js';
import { CloudPolicies, mayLaunch, whoWords, type CloudPolicy } from './cloud-policy.js';
import { EMAIL, inviteToFleet, inviteToken, MAX_EMAILS, slugFrom, usableInvite, type InviteKit } from './control/fleet-routes.js';
import { groupMachines, machineStatus, type MachineGroup, type ShipStatus } from './control/firstmates.js';
import type { Entitlements } from './entitlements/service.js';
import { DEFAULT_ROUTE, EventRoutes, isEventRoute } from './events/routes.js';
import type { EventStore } from './events/sources.js';
import { centsWords, HostedError, type Hosted } from './hosted/hosted.js';
import { KNOWLEDGE_WRITER, type Comms } from './comms/comms.js';
import type { Notifications } from './notify/notifications.js';
import type { Mailer } from './mail.js';
import { fleetsMessage } from './protocol.js';
import { Refused, ShipRequests } from './ship-requests.js';
import type { Device, HostedMachine, Organization, OrgRole, Store, User } from './store.js';
import { checkFleetSlug, Fleets, managesPeople } from './teams/fleets.js';
import type { Teams } from './teams/service.js';

export const FLEETS_SCHEMA = 'fleetyard-fleets.v1';
/** Requests one ship may make in a window, reads and changes together. */
const CALLS_PER_WINDOW = 120;
const CALL_WINDOW_MS = 10 * 60_000;
/** A request's body, at most. */
const MAX_BODY = 16 * 1024;

type Fleet = Organization & { role: OrgRole };
/** What a comms path names after `/comms`. */
type CommsWhat = 'snapshot' | 'read' | 'reviews' | 'reviews/state' | 'questions' | 'hide' | 'ships' | 'ask' | 'verdict' | 'knowledge';

export class FleetsApi {
	private ships: ShipRequests;
	private fleets: Fleets;
	private invites: InviteKit;
	private policies: CloudPolicies;
	private routes: EventRoutes;
	/** The gateway's cloud machines, for a fleet's cloud page; none on a gateway without them. */
	hosted?: Hosted;
	/** The fleets' event sources, on a gateway with a capture host (docs/events.md). */
	events?: EventStore;
	/** The fleets' comms (docs/design.md, "Fleet comms"). */
	comms?: Comms;
	/** The fleets' notifications (docs/notifications.md), kept with their comms. */
	notify?: Notifications;
	/**
	 * Under Fleetyard v1, whether Admin's Fleet knowledge is on for someone: a fleet they make gets a
	 * knowledge store (Docket) only then. Without it, as before, the fleet's plan decides.
	 */
	knowledgeSwitch?: (userId: string) => Promise<boolean>;

	constructor(
		private store: Store,
		private teams: Teams,
		private entitlements: Entitlements,
		private origin: string,
		brandName: string,
		mailer: Mailer | undefined,
		/** A ship's status now, from its socket. */
		private shipStatus: (deviceId: string) => ShipStatus,
		/** Whether fleets are held back for this person, as Fleetyard's own pages are while teams are coming soon. */
		private heldBack: (user: User) => boolean = () => false
	) {
		this.ships = new ShipRequests(store, { calls: CALLS_PER_WINDOW, windowMs: CALL_WINDOW_MS });
		this.fleets = new Fleets(store.db, teams);
		this.invites = { teams, store, origin, brandName, mailer };
		this.policies = new CloudPolicies(store.db, () => store.now());
		this.routes = new EventRoutes(store.db, () => store.now());
	}

	sweep() {
		this.ships.sweep();
		this.comms?.shipLimit.sweep();
	}

	async handle(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
		try {
			const url = new URL(req.url ?? '/', 'http://x');
			const method = req.method ?? 'GET';
			if (method !== 'GET' && method !== 'POST') throw new Refused(405, 'method_not_allowed', 'Use GET, or POST to change something.');
			const raw = method === 'POST' ? await body(req) : Buffer.alloc(0);
			const sha = crypto.createHash('sha256').update(raw).digest('base64url');
			const device = await this.ships.caller(req, (id, ts, nonce) => fleetsMessage(id, ts, nonce, method, url.pathname + url.search, sha));
			const user = (await this.store.getUser(device.user_id))!;
			if (this.heldBack(user)) throw new Refused(404, 'not_found', 'Fleets are coming soon on this gateway.');
			const p = url.pathname.replace(/\/$/, '');
			const call: Call = { device, user, ip, body: () => parse(raw) };
			if (p === '/v1/fleets') {
				if (method === 'GET') return json(res, 200, await this.list(call));
				return json(res, 201, await this.create(call));
			}
			if (p === '/v1/fleets/invite' || p === '/v1/fleets/join') {
				if (method !== 'POST') throw new Refused(405, 'method_not_allowed', 'Use POST, with the invite in the body.');
				return json(res, 200, p === '/v1/fleets/invite' ? await this.lookUp(call) : await this.join(call));
			}
			const c = /^\/v1\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/(cloud|events)(?:\/([0-9a-f-]{36})\/(ephemeral|delete)|\/(routes))?$/.exec(p);
			if (c && (c[2] === 'cloud' ? !c[5] : !c[3])) {
				const fleet = await this.fleets.of(c[1]!, user.id);
				if (!fleet) throw new Refused(404, 'not_found', 'There is nothing here.');
				const change = !!(c[3] || c[5]);
				if (method !== (change ? 'POST' : 'GET')) throw new Refused(405, 'method_not_allowed', change ? 'Use POST.' : 'Use GET.');
				if (c[2] === 'events') return json(res, 200, change ? await this.route(call, fleet) : await this.eventsView(call, fleet));
				if (!change) return json(res, 200, await this.cloud(call, fleet));
				return json(res, 200, await this.cloudChange(call, fleet, c[3]!, c[4] as 'ephemeral' | 'delete'));
			}
			const k = /^\/v1\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/comms(?:\/(snapshot|read|reviews|reviews\/state|questions|hide|ships)|\/([0-9a-f-]{36})\/(ask|verdict|knowledge))?$/.exec(p);
			if (k) {
				const fleet = await this.fleets.of(k[1]!, user.id);
				if (!fleet || !this.comms) throw new Refused(404, 'not_found', 'There is nothing here.');
				return json(res, 200, await this.commsCall(call, fleet, method, (k[2] ?? k[4]) as CommsWhat | undefined, url.searchParams, k[3]));
			}
			const n = /^\/v1\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/notifications(?:\/(sent|clear)|\/(ntf_[a-z2-7]{12})\/(state))?$/.exec(p);
			if (n) {
				const fleet = await this.fleets.of(n[1]!, user.id);
				if (!fleet || !this.comms || !this.notify) throw new Refused(404, 'not_found', 'There is nothing here.');
				return json(res, 200, await this.notifyCall(call, fleet, method, (n[2] ?? n[4]) as 'sent' | 'clear' | 'state' | undefined, url.searchParams, n[3]));
			}
			const m = /^\/v1\/fleets\/([a-z0-9][a-z0-9._-]{0,62})\/(people|machines)(?:\/([0-9a-f-]{36})\/(remove|connect))?$/.exec(p);
			if (!m) throw new Refused(404, 'not_found', 'There is nothing here.');
			const fleet = await this.fleets.of(m[1]!, user.id);
			if (!fleet) throw new Refused(404, 'not_found', 'There is nothing here.');
			if (m[3]) {
				if (method !== 'POST') throw new Refused(405, 'method_not_allowed', 'Use POST.');
				return json(res, 200, await this.grant(call, fleet, m[3], m[4] as 'remove' | 'connect'));
			}
			if (method !== 'GET') throw new Refused(405, 'method_not_allowed', 'Use GET.');
			return json(res, 200, m[2] === 'people' ? await this.people(call, fleet) : await this.machines(call, fleet));
		} catch (err) {
			if (err instanceof Refused) return json(res, err.status, { error: err.code, message: err.message, ...err.detail });
			throw err;
		}
	}

	// ---- helpers ----

	/** Fleetyard's page for something only an owner or admin does there, behind its passkey session. */
	private manage = (fleet: Pick<Organization, 'slug'>, page = '') => `${this.origin}/fleets/${fleet.slug}${page}`;

	private fleetView = (f: Pick<Fleet, 'id' | 'slug' | 'name' | 'kind' | 'role'>) => ({ id: f.id, slug: f.slug, name: f.name, kind: f.kind, role: f.role });

	/**
	 * Changes come from the person's own computer only: a hosted machine's connector is the machine,
	 * not its owner, so it may read but never make, join or leave a fleet for them.
	 */
	private async computer(device: Device): Promise<void> {
		if (await this.store.getHostedByDevice(device.id)) throw new Refused(403, 'not_allowed', 'A cloud machine can’t change its owner’s fleets: do it from their own computer.');
	}

	/** The person's machines, grouped (a computer and its Firstmate link are one), and the one this ship is. */
	private async mine(call: Call): Promise<{ machines: MachineGroup[]; here?: MachineGroup }> {
		const machines = groupMachines(await this.store.grants.machinesOf(call.user.id));
		return { machines, here: machines.find((m) => m.ids.includes(call.device.id)) };
	}

	/** Puts this ship's machine in an organisation fleet, as connecting it on Fleetyard would. Answers the identities it connected. */
	private async connectHere(call: Call, fleet: Pick<Organization, 'id' | 'kind'>): Promise<string[]> {
		if (fleet.kind !== 'company') return [];
		const { here } = await this.mine(call);
		const connected = await this.store.grants.connect(fleet.id, here?.ids ?? [call.device.id], call.user.id);
		for (const id of connected) await this.store.audit('fleet.machine.connected', { userId: call.user.id, deviceId: id, ip: call.ip, detail: { fleet: fleet.id, via: 'wheelhouse' } });
		return connected;
	}

	private machineView(m: MachineGroup, me: string, here: string) {
		return {
			id: m.id,
			ids: m.ids,
			name: m.name,
			kind: m.hosted ? ('hosted' as const) : ('computer' as const),
			platform: m.platform,
			agentVersion: m.agent_version,
			firstmateLink: m.link,
			owner: { id: m.user_id, name: m.person, login: m.github_login },
			yours: m.user_id === me,
			thisShip: m.ids.includes(here),
			status: machineStatus(m, this.shipStatus),
			lastSeenAt: m.last_seen_at,
			since: m.granted_at
		};
	}

	// ---- reads ----

	/** Their fleets, which of them this ship is in, and invites waiting for them by name. */
	private async list(call: Call) {
		const { user, device } = call;
		const [visible, granted, waiting, personal, open] = await Promise.all([
			this.fleets.visible(user.id),
			this.store.grants.fleetIds(device.id),
			this.fleets.waitingFor(user),
			this.entitlements.personal(user.id),
			this.fleets.canChoosePersonal(user.id)
		]);
		return {
			schema: FLEETS_SCHEMA,
			ship: { id: device.id, name: device.name, kind: (await this.store.getHostedByDevice(device.id)) ? 'hosted' : 'computer' },
			// A personal fleet has every machine of its owner's; an organisation fleet those it holds a grant on.
			fleets: visible.map((f) => ({ ...this.fleetView(f), thisShip: f.kind === 'personal' || granted.has(f.id), manage: this.manage(f) })),
			waiting: waiting.map((w) => ({ id: w.invite.id, fleet: { slug: w.fleet.slug, name: w.fleet.name }, role: w.invite.role, inviter: w.inviter, expiresAt: w.invite.expires_at })),
			canCreate: { team: personal.teams.on, personal: open },
			console: `${this.origin}/fleets`
		};
	}

	/**
	 * Everyone in the fleet, whether they're on now, their current tasks from their ships' events where the
	 * person has fleet comms (docs/events.md, "Ships sending events"), and, for its owners and admins,
	 * invites waiting.
	 */
	private async people(call: Call, fleet: Fleet) {
		const comms = this.comms;
		const [people, ships, invites, current] = await Promise.all([
			this.fleets.people(fleet.id),
			fleet.kind === 'company' ? this.store.grants.ships(fleet.id) : this.store.grants.machinesOf(fleet.personal_of ?? ''),
			managesPeople(fleet.role) && fleet.kind === 'company' ? this.fleets.liveInvites(fleet.id) : Promise.resolve([]),
			comms && !(await comms.off(fleet, call.user.id)) ? comms.currentTasks(fleet.id) : Promise.resolve(undefined)
		]);
		const machines = groupMachines(ships);
		return {
			schema: FLEETS_SCHEMA,
			fleet: this.fleetView(fleet),
			people: people.map((p) => {
				const theirs = machines.filter((m) => m.user_id === p.user_id).map((m) => machineStatus(m, this.shipStatus));
				return {
					id: p.user_id,
					name: p.name,
					login: p.github_login,
					role: p.role,
					joinedAt: p.joined_at,
					online: theirs.some((s) => s.tone !== 'off'),
					machines: theirs.length,
					tasks: theirs.reduce((n, s) => n + (s.tasks ?? 0), 0),
					...(current ? { current: current.get(p.user_id) ?? [] } : {})
				};
			}),
			// Only who and what role: the link itself is the secret, and stays on Fleetyard.
			...(managesPeople(fleet.role) ? { waiting: invites.map((i) => ({ id: i.id, kind: i.kind, address: i.address, role: i.role, createdAt: i.created_at, expiresAt: i.expires_at })) } : {}),
			manage: this.manage(fleet, '/people')
		};
	}

	/** The fleet's machines with their Firstmates' status, and the person's own machines it doesn't have. */
	private async machines(call: Call, fleet: Fleet) {
		const me = call.user.id;
		const org = fleet.kind === 'company';
		const mine = await this.mine(call);
		const machines = org ? groupMachines(await this.store.grants.ships(fleet.id)) : mine.machines;
		const inFleet = new Set(machines.flatMap((m) => m.ids));
		return {
			schema: FLEETS_SCHEMA,
			fleet: this.fleetView(fleet),
			machines: machines.map((m) => this.machineView(m, me, call.device.id)),
			// A personal fleet has them all, with no grant to give or take back.
			yoursOutside: org ? mine.machines.filter((m) => !m.ids.some((id) => inFleet.has(id))).map((m) => this.machineView(m, me, call.device.id)) : [],
			manage: this.manage(fleet, '/firstmates')
		};
	}

	/** A cloud machine as Wheelhouse shows it: never its keys, its address or how to reach it. */
	private cloudView(m: HostedMachine, slugs: Map<string, string>) {
		const reachable = this.hosted?.isReachable(m) ?? false;
		return {
			id: m.id,
			name: m.name,
			size: m.size,
			region: m.region,
			crew: m.crew === 'room' ? ('second-mate' as const) : ('firstmate' as const),
			state: m.state,
			reachable,
			ephemeral: m.ephemeral,
			launchedFor: m.launched_for ? (slugs.get(m.launched_for) ?? null) : null,
			createdAt: m.created_at,
			runningSince: m.running_since,
			stopReason: m.stop_reason
		};
	}

	/** The person's cloud machines that belong with this fleet: launched for it, or, in their own fleet, any from before. */
	private async cloudMachines(call: Call, fleet: Fleet): Promise<HostedMachine[]> {
		if (!this.hosted) return [];
		const all = await this.hosted.list(call.user.id);
		return all.filter((m) => m.launched_for === fleet.id || (fleet.kind === 'personal' && m.launched_for === null));
	}

	/** Whether the person may launch for the fleet now, and why not, in words. */
	private async launchable(call: Call, fleet: Fleet, policy: CloudPolicy, spent: number): Promise<string | null> {
		if (!this.hosted?.enabled) return 'This gateway has no cloud machines.';
		if (!(await this.hosted.canCreate(call.user, 'room'))) return 'Cloud machines are coming soon to your account.';
		if (!policy.enabled) return `Cloud machines are off for ${fleet.name}. An owner or admin turns them on in its Permissions on Fleetyard.`;
		if (!mayLaunch(policy, fleet.role)) return `In ${fleet.name}, ${whoWords(policy.who).toLowerCase()} may launch cloud machines.`;
		if (policy.capCents !== null && spent >= policy.capCents) return `${fleet.name} has reached its monthly cloud cap of ${centsWords(policy.capCents)}.`;
		return null;
	}

	/** The fleet's cloud policy, what was launched for it this month, and the person's own cloud machines in it. */
	private async cloud(call: Call, fleet: Fleet) {
		const policy = await this.policies.of(fleet);
		const spent = this.hosted ? await this.hosted.launchedSpend(fleet.id) : 0;
		const why = await this.launchable(call, fleet, policy, spent);
		const machines = await this.cloudMachines(call, fleet);
		return {
			schema: FLEETS_SCHEMA,
			fleet: this.fleetView(fleet),
			policy: { on: policy.enabled, who: policy.who, capCents: policy.capCents, spentCents: spent, ephemeralDefault: policy.ephemeralDefault },
			canLaunch: why === null,
			why,
			machines: machines.map((m) => this.cloudView(m, new Map([[fleet.id, fleet.slug]]))),
			manage: this.manage(fleet, '/permissions')
		};
	}

	/** One of the person's own cloud machines in this fleet: ephemeral or not, or deleted. */
	private async cloudChange(call: Call, fleet: Fleet, id: string, action: 'ephemeral' | 'delete') {
		await this.computer(call.device);
		const { user, ip } = call;
		const m = (await this.cloudMachines(call, fleet)).find((x) => x.id === id);
		if (!m) throw new Refused(404, 'not_found', 'That cloud machine is not one of yours in this fleet.');
		const b = call.body();
		const audit = (kind: string, detail: Record<string, unknown> = {}) =>
			this.store.audit(kind, { userId: user.id, deviceId: call.device.id, ip, detail: { machine: m.name, fleet: fleet.id, via: 'wheelhouse', ...detail } });
		const slugs = new Map([[fleet.id, fleet.slug]]);
		if (action === 'ephemeral') {
			if (typeof b.on !== 'boolean') throw new Refused(400, 'bad_request', 'Send { on: true } or { on: false }.');
			const changed = (await this.store.updateHosted(m.id, { ephemeral: b.on })) ?? m;
			await audit('hosted.ephemeral_changed', { ephemeral: b.on });
			return { schema: FLEETS_SCHEMA, fleet: this.fleetView(fleet), machine: this.cloudView(changed, slugs) };
		}
		// Deleting takes typing its name, as on Fleetyard; its disk goes with it.
		if (String(b.confirm ?? '').trim().toLowerCase() !== m.name.toLowerCase()) throw new Refused(400, 'bad_request', `Type ${m.name} exactly to delete it.`);
		let gone: HostedMachine;
		try {
			gone = await this.hosted!.remove(m);
		} catch (err) {
			if (err instanceof HostedError) throw new Refused(409, 'not_done', err.message);
			throw err;
		}
		await audit('hosted.deleted');
		return { schema: FLEETS_SCHEMA, fleet: this.fleetView(fleet), machine: this.cloudView(gone, slugs) };
	}

	/** The fleet's events as the person sees them: what came in, from which source, and where each source reaches them. */
	private async eventsView(call: Call, fleet: Fleet) {
		const base = { schema: FLEETS_SCHEMA, fleet: this.fleetView(fleet), manage: this.manage(fleet, '/permissions') };
		if (!this.events) return { ...base, on: false, why: 'This gateway takes no events.', sources: [], feed: [] };
		const ents = await this.entitlements.of(fleet.id, { userId: call.user.id });
		if (!ents.events.on) return { ...base, on: false, why: `Events are off for ${fleet.name}.`, sources: [], feed: [] };
		const [sources, mine, feed] = await Promise.all([
			this.events.list(fleet.id),
			this.routes.of(fleet.id, call.user.id),
			this.routes.feed(fleet.id, ents.events.limits.retention_days ?? null)
		]);
		const routeOf = (id: string) => mine.get(id) ?? DEFAULT_ROUTE;
		return {
			...base,
			on: true,
			why: null,
			// Delivery to ships comes in a later gateway stage (docs/events.md): the routes are kept for it.
			delivering: false,
			sources: sources.map((s) => ({ id: s.id, name: s.name, preset: s.preset, paused: s.paused, route: routeOf(s.id) })),
			feed: feed.map((r) => ({ id: r.id, at: r.at, source: { id: r.source_id, name: r.source_name }, kind: r.kind, outcome: r.outcome, route: routeOf(r.source_id) }))
		};
	}

	/** Where one of the fleet's sources reaches the person: their own choice, for them alone. */
	private async route(call: Call, fleet: Fleet) {
		if (!this.events) throw new Refused(404, 'not_found', 'This gateway takes no events.');
		const b = call.body();
		const source = typeof b.source === 'string' && /^[0-9a-f-]{36}$/.test(b.source) ? await this.events.get(fleet.id, b.source) : undefined;
		if (!source) throw new Refused(404, 'not_found', 'There is no such source in this fleet.');
		if (!isEventRoute(b.route)) throw new Refused(400, 'bad_request', 'route is firstmate, brief or off.');
		await this.routes.set(fleet.id, call.user.id, source.id, b.route);
		return this.eventsView(call, fleet);
	}

	// ---- comms ----

	/**
	 * The fleet's comms, for a member on a plan with `fleet_chat`: catching up, a snapshot, and, from their
	 * own computer only, a message, how far they have read, a PR of theirs to review and where it is, their
	 * first mate sent to review a PR, that first mate's verdict, a question, an answer saved as knowledge,
	 * or, for an owner or admin, a post hidden. A cloud machine may read but never post; any ship of theirs
	 * connected to the fleet, a cloud machine too, sends what its own Firstmate did.
	 */
	private async commsCall(call: Call, fleet: Fleet, method: string, what: CommsWhat | undefined, query: URLSearchParams, topic?: string) {
		const comms = this.comms!;
		await comms.gate(fleet, call.user.id);
		const want = what === 'snapshot' || (what === undefined && method !== 'POST') ? 'GET' : 'POST';
		if (method !== want) throw new Refused(405, 'method_not_allowed', want === 'POST' ? 'Use POST.' : 'Use GET.');
		if (what === 'snapshot') return comms.snapshot(fleet, call.user.id);
		if (method === 'GET') {
			const after = query.get('after');
			const limit = Number(query.get('limit') ?? '');
			return comms.since(fleet, call.user.id, after === null || after === '' ? undefined : Number(after), Number.isSafeInteger(limit) && limit > 0 ? limit : undefined);
		}
		if (what === 'ships') {
			// The ship's own doing, not its person's say (docs/events.md, "Ships sending events"), from a ship in the fleet.
			if (!(await this.store.grants.fleetIds(call.device.id)).has(fleet.id)) throw new Refused(403, 'not_allowed', 'This ship isn’t connected to this fleet.');
			const { here } = await this.mine(call);
			return comms.shipEvents(fleet, call.user.id, { id: here?.id ?? call.device.id, name: here?.name ?? call.device.name }, call.body());
		}
		await this.computer(call.device);
		if (what === 'read') return comms.read(fleet, call.user.id, call.body());
		const audit = (kind: string, review: string, detail: Record<string, unknown>) =>
			this.store.audit(kind, { userId: call.user.id, deviceId: call.device.id, ip: call.ip, detail: { fleet: fleet.id, review, ...detail, via: 'wheelhouse' } });
		if (what === 'reviews') {
			const asked = await comms.requestReview(fleet, call.user.id, call.device.id, call.body());
			if (asked.opened) await audit('fleet.review.requested', asked.review, { topic: asked.topic.id, pr: `${asked.topic.pr?.repo}#${asked.topic.pr?.number}` });
			return asked;
		}
		if (what === 'reviews/state') {
			const said = await comms.reviewState(fleet, call.user.id, call.body());
			if (said.changed) await audit('fleet.review.pr_state', said.review, { topic: said.topic.id, state: said.topic.state });
			return said;
		}
		if (what === 'ask') {
			const asked = await comms.askMate(fleet, call.user.id, topic!);
			if (asked.opened) await audit('fleet.review.asked', asked.review ?? '', { topic: topic! });
			return asked;
		}
		if (what === 'verdict') {
			// The one post a first mate makes, through its member's Wheelhouse (docs/design.md, "Fleet comms").
			const said = await comms.verdict(fleet, call.user.id, topic!, call.body());
			if (!said.replay) await audit('fleet.review.verdict', said.review ?? '', { topic: topic!, verdict: said.event.body.verdict });
			return said;
		}
		if (what === 'questions') return comms.askQuestion(fleet, call.user.id, call.body());
		if (what === 'hide') {
			const hid = await comms.hide(fleet, call.user.id, call.body());
			if (!hid.replay) {
				await this.store.audit('fleet.comms.post_hidden', { userId: call.user.id, deviceId: call.device.id, ip: call.ip, detail: { fleet: fleet.id, topic: hid.post.topic, post: hid.post.cursor, author: hid.post.actor?.id ?? null, via: 'wheelhouse' } });
			}
			return hid;
		}
		if (what === 'knowledge') {
			const saved = await comms.saveKnowledge(fleet, call.user.id, topic!, call.body());
			await this.store.audit('team.facts.filed', {
				userId: call.user.id,
				deviceId: call.device.id,
				ip: call.ip,
				detail: { fleet: fleet.id, team: saved.team.id, writer: KNOWLEDGE_WRITER, filed: [saved.fact], topic: topic!, via: 'wheelhouse' }
			});
			return saved;
		}
		return comms.post(fleet, call.user.id, call.body());
	}

	// ---- notifications ----

	/**
	 * The person's notifications in a fleet (docs/notifications.md, "The API"), for a member with fleet
	 * chat. Any ship of theirs reads them and changes their own copies' state, a cloud machine too, since
	 * a phone reaches them through it. Sending comes from their own computer only: by hand, or, for
	 * `rule`, `default` and `passage`, by their Wheelhouse for its own ship, which must be in the fleet.
	 */
	private async notifyCall(call: Call, fleet: Fleet, method: string, what: 'sent' | 'clear' | 'state' | undefined, query: URLSearchParams, id?: string) {
		const notify = this.notify!;
		await this.comms!.gate(fleet, call.user.id);
		const want = what === 'sent' || (what === undefined && method === 'GET') ? 'GET' : 'POST';
		if (method !== want) throw new Refused(405, 'method_not_allowed', want === 'POST' ? 'Use POST.' : 'Use GET.');
		if (what === 'sent') return notify.sent(fleet, call.user.id);
		if (what === 'clear') return notify.clear(fleet, call.user.id, call.body());
		if (what === 'state') return notify.setState(fleet, call.user.id, id!, call.body());
		if (method === 'GET') {
			const after = query.get('after');
			return notify.since(fleet, call.user.id, after === null || after === '' ? undefined : Number(after));
		}
		await this.computer(call.device);
		const b = call.body();
		const via = (b.source as { via?: unknown } | undefined)?.via;
		if ((via === 'rule' || via === 'default' || via === 'passage') && !(await this.store.grants.fleetIds(call.device.id)).has(fleet.id)) {
			throw new Refused(403, 'not_allowed', 'This ship isn’t connected to this fleet.');
		}
		const { here } = await this.mine(call);
		const sent = await notify.send(fleet, call.user, { id: here?.id ?? call.device.id, name: here?.name ?? call.device.name }, b);
		if (!sent.replay) {
			await this.store.audit('fleet.notification.sent', {
				userId: call.user.id,
				deviceId: call.device.id,
				ip: call.ip,
				detail: { fleet: fleet.id, notification: sent.notification.id, kind: sent.notification.kind, recipients: sent.recipients, via, by: 'wheelhouse' }
			});
		}
		return sent;
	}

	// ---- changes ----

	/** Makes a fleet: "Just me", their personal one, or a team fleet they own, with optional email invites. */
	private async create(call: Call) {
		await this.computer(call.device);
		const { user, ip } = call;
		const b = call.body();
		const kind = b.kind === 'personal' ? 'personal' : 'team';
		if (kind === 'personal') {
			if (!(await this.fleets.canChoosePersonal(user.id))) throw new Refused(409, 'exists', 'You have a personal fleet already.');
			const fleet = (await this.fleets.choosePersonal(user.id))!;
			await this.store.audit('fleet.created', { userId: user.id, deviceId: call.device.id, ip, detail: { fleet: fleet.id, kind: 'personal', via: 'wheelhouse' } });
			return { schema: FLEETS_SCHEMA, fleet: this.fleetView({ ...fleet, role: 'owner' }), thisShip: true, invited: [], manage: this.manage(fleet) };
		}
		const name = String(b.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		const slug = (String(b.slug ?? '').trim().toLowerCase() || slugFrom(name)).slice(0, 40);
		if (!name) throw new Refused(400, 'bad_request', 'Give the fleet a name.');
		const bad = checkFleetSlug(slug);
		if (bad) throw new Refused(bad === 'That address is taken.' ? 409 : 400, bad === 'That address is taken.' ? 'taken' : 'bad_request', bad);
		if (b.invites !== undefined && !Array.isArray(b.invites)) throw new Refused(400, 'bad_request', 'invites is a list of email addresses.');
		const emails = [...new Set(((b.invites as unknown[]) ?? []).map((e) => String(e).trim().toLowerCase()).filter(Boolean))];
		const notEmail = emails.find((e) => !EMAIL.test(e) || e.length > 200);
		if (notEmail) throw new Refused(400, 'bad_request', `"${notEmail.slice(0, 200)}" is not an email address.`);
		if (emails.length > MAX_EMAILS) throw new Refused(400, 'bad_request', `Invite up to ${MAX_EMAILS} people as you make it; invite more on Fleetyard.`);
		const { teams } = await this.entitlements.personal(user.id);
		if (!teams.on) throw new Refused(403, 'not_entitled', 'Making team fleets is turned off for your account.');
		// Under Fleetyard v1, a fleet gets a knowledge store only while Admin's Fleet knowledge is on for its maker.
		const knowledgeOn = this.knowledgeSwitch ? await this.knowledgeSwitch(user.id) : true;
		const made = await this.fleets.create(name, slug, user, teams.limits.teams, async (team) => knowledgeOn && (await this.entitlements.team(team)).knowledge.on);
		if (made === 'taken') throw new Refused(409, 'taken', 'That address is taken.');
		if (made === 'limit') throw new Refused(403, 'limit', 'You have made as many team fleets as one person can.');
		await this.store.audit('fleet.created', { userId: user.id, deviceId: call.device.id, ip, detail: { fleet: made.fleet.id, kind: 'team', slug, team: made.team.id, docket: made.team.docket_state, via: 'wheelhouse' } });
		const invited = [];
		for (const address of emails) {
			const sent = await inviteToFleet(this.invites, user, ip, made.fleet, made.team.id, address, 'member');
			invited.push({ address, mailed: sent.mailed });
		}
		await this.connectHere(call, made.fleet);
		return { schema: FLEETS_SCHEMA, fleet: this.fleetView({ ...made.fleet, role: 'owner' }), thisShip: true, invited, manage: this.manage(made.fleet) };
	}

	/** The invite behind a pasted link, or one waiting for them by name: checked, never used. */
	private async invite(call: Call) {
		const b = call.body();
		if (typeof b.inviteId === 'string') {
			const found = (await this.fleets.waitingFor(call.user)).find((w) => w.invite.id === b.inviteId);
			if (!found) throw new Refused(410, 'invite_not_valid', 'That invite isn’t waiting for you any more.');
			const team = await this.teams.store.get(found.invite.team_id);
			const fleet = team && (await this.store.getOrg(team.org_id));
			if (!team || !fleet) throw new Refused(410, 'invite_not_valid', 'That invite isn’t waiting for you any more.');
			if (!(await this.entitlements.team(team)).teams.on) throw new Refused(403, 'teams_off', 'Teams are disabled for this fleet.');
			return { invite: found.invite, team, fleet };
		}
		const token = inviteToken(String(b.invite ?? '').slice(0, 400));
		if (!token) throw new Refused(400, 'bad_request', 'That isn’t an invite link. It looks like …/join/ followed by a long code.');
		const found = await usableInvite(this.teams, this.store, this.entitlements, token, call.user);
		if (!found) throw new Refused(410, 'invite_not_valid', 'This invite has expired, was cancelled, or was already used. Ask the fleet for a new one.');
		if (found.refused) throw new Refused(403, 'not_your_invite', found.refused);
		return found;
	}

	/** What an invite is for: the fleet, who sent it, the role, and whether they're in it already. */
	private async lookUp(call: Call) {
		await this.computer(call.device);
		const { invite, team, fleet } = await this.invite(call);
		const inviter = invite.created_by ? ((await this.store.getUser(invite.created_by))?.name ?? null) : null;
		const already = !!(await this.teams.store.roleOf(team.id, call.user.id));
		return { schema: FLEETS_SCHEMA, invite: { fleet: { slug: fleet.slug, name: fleet.name }, role: invite.role, inviter, expiresAt: invite.expires_at, already } };
	}

	/** Joins with an invite: they're in the fleet with its role, and this ship's machine with them. */
	private async join(call: Call) {
		await this.computer(call.device);
		const { invite, team, fleet } = await this.invite(call);
		const { user, ip } = call;
		const already = !!(await this.teams.store.roleOf(team.id, user.id));
		if (!already) {
			// Used first, then joined: a single-use invite raced by two people lets only one in.
			if (!(await this.fleets.accept(invite, user.id))) throw new Refused(410, 'invite_not_valid', 'This invite was just used, cancelled or expired.');
			await this.store.audit('fleet.joined', { userId: user.id, deviceId: call.device.id, ip, detail: { fleet: fleet.id, team: team.id, invite: invite.id, role: invite.role, via: 'wheelhouse' } });
		}
		await this.connectHere(call, fleet);
		const role = (await this.store.orgRole(fleet.id, user.id))!;
		return { schema: FLEETS_SCHEMA, fleet: this.fleetView({ ...fleet, role }), already, thisShip: true, manage: this.manage(fleet) };
	}

	/**
	 * Takes a machine of the person's own out of an organisation fleet, or puts it back. The pairing
	 * stays either way, and so does their membership. Someone else's machine is for an owner or admin
	 * on Fleetyard, behind its passkey session.
	 */
	private async grant(call: Call, fleet: Fleet, deviceId: string, action: 'remove' | 'connect') {
		await this.computer(call.device);
		if (fleet.kind !== 'company') throw new Refused(409, 'personal_fleet', 'A personal fleet has every machine of yours, with nothing to remove.');
		const { user, ip } = call;
		const machine = (await this.mine(call)).machines.find((m) => m.ids.includes(deviceId));
		if (!machine) {
			const theirs = groupMachines(await this.store.grants.ships(fleet.id)).some((m) => m.ids.includes(deviceId));
			if (theirs) throw new Refused(403, 'not_yours', 'Only its owner removes a machine here. An owner or admin of the fleet can remove it on Fleetyard.', { manage: this.manage(fleet, '/firstmates') });
			throw new Refused(404, 'not_found', 'That machine is not one of yours.');
		}
		const changed = action === 'remove' ? await this.store.grants.remove(fleet.id, machine.ids, user.id) : await this.store.grants.connect(fleet.id, machine.ids, user.id);
		for (const id of changed) {
			await this.store.audit(action === 'remove' ? 'fleet.machine.removed' : 'fleet.machine.connected', { userId: user.id, deviceId: id, ip, detail: { fleet: fleet.id, owner: user.id, via: 'wheelhouse' } });
		}
		const inFleet = (await this.store.grants.fleetIds(machine.id)).has(fleet.id);
		return { schema: FLEETS_SCHEMA, fleet: this.fleetView(fleet), machine: { ...this.machineView(machine, user.id, call.device.id), inFleet }, changed };
	}
}

interface Call {
	device: Device;
	user: User;
	ip: string;
	/** The request's body as a JSON object; throws Refused when it isn't one. */
	body: () => Record<string, unknown>;
}

function parse(raw: Buffer): Record<string, unknown> {
	try {
		const v = JSON.parse(raw.toString('utf8') || '{}');
		if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
		return v as Record<string, unknown>;
	} catch {
		throw new Refused(400, 'bad_request', 'Expected a JSON object.');
	}
}

async function body(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let n = 0;
	for await (const chunk of req) {
		n += (chunk as Buffer).length;
		if (n > MAX_BODY) throw new Refused(413, 'too_large', `A request is at most ${MAX_BODY / 1024} KB.`);
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}
