import { platform, arch } from 'node:os';
import { DEFAULT_GATEWAY } from '../../src/lib/cloud';
import type { CommsEvent, CommsTopic } from '../../src/lib/comms';
import type { FleetPeople, FleetsList } from '../../src/lib/fleets';
import {
	parseCommsEvent,
	parseCommsPage,
	parseCommsSnapshot
} from '../../src/lib/server/cloud/comms';
import { Connector, type ConnectorState } from '../../src/lib/server/cloud/connector';
import { fetchFleet } from '../../src/lib/server/cloud/fleet';
import {
	fleetsCall,
	parseFleetPeople,
	parseFleetsList,
	type FleetsAnswer
} from '../../src/lib/server/cloud/fleets';
import {
	machineName,
	pairingKey,
	pollPairing,
	redeemPairingKey,
	startPairing,
	unpair,
	type PairStart
} from '../../src/lib/server/cloud/pairing';
import { newDeviceKey, type DeviceKey } from '../../src/lib/server/cloud/protocol';
import { Axi } from './axi';
import {
	feedItemOf,
	lineWords,
	noteOf,
	noteWords,
	requestId,
	reviewsWaiting,
	reviewWords,
	type FeedItem,
	type Note,
	type Review
} from './feed';
import { sendTaskEvents, type SentOutcome } from './outbound';
import { BridgeStore, type Settings, type Ship, type State } from './store';

/**
 * The Fleet bridge: a ship of its own that joins Infinitary to a Wheelhouse fleet.
 *
 * - **Infinitary → the fleet** (outbound.ts): what Infinitary's first mate does, as ship
 *   events, while the person shares it.
 * - **The fleet → Infinitary**: the fleet's comms, people and the person's notifications,
 *   read on each tick and kept here for the panel; a notification, a feed line or a review the
 *   person sends to their first mate goes into Infinitary's Inbox as a note, and a
 *   notification is marked handed on the gateway only once Infinitary says its first mate
 *   handled the note.
 * - **The person's own changes**: a message to the fleet, a notification dismissed or open
 *   again, joining a fleet. Each is sent only when the person asked for it, in the panel.
 *
 * Every request to the gateway is signed with the bridge's own device key (protocol.md
 * §6.14) and counts against the ship's 120 requests in 10 minutes, so a tick asks for little:
 * the comms after its cursor, the notifications after their seq, the people every other tick.
 *
 * While paired it also keeps the ship's one socket to the gateway open (Wheelhouse's own
 * connector, §4), so its person shows as connected in the fleet; it serves nothing through it:
 * every relayed stream is refused.
 */

export const TICK_MS = 30_000;
/** "Sync now" runs a tick at most this often. */
const SYNC_MIN_MS = 10_000;
/** The comms events kept for the feed. */
const KEEP_EVENTS = 400;
/** The comms snapshot is read again at most this often, for the review topics. */
const SNAPSHOT_MIN_MS = 2 * 60_000;

export type Changed = 'status' | 'feed' | 'people' | 'notifications' | 'reviews';

export interface BridgeDeps {
	store: BridgeStore;
	call?: typeof fleetsCall;
	/** Who the bridge's person is (§6.11's fleet document). */
	fleetDoc?: typeof fetchFleet;
	/** The ship's socket, which keeps it connected; none in the tests. */
	presence?:
		| ((
				ship: Ship,
				key: DeviceKey,
				onState: (state: ConnectorState, why: string | null) => void
		  ) => { stop(): void })
		| null;
	axi?: (settings: Settings) => Axi;
	pairing?: {
		start: typeof startPairing;
		poll: typeof pollPairing;
		redeem: typeof redeemPairingKey;
		unpair: typeof unpair;
	};
	now?: () => number;
	log?: (line: string) => void;
	version?: string;
}

interface Pairing {
	gateway: string;
	key: DeviceKey;
	start: PairStart;
	abort: AbortController;
}

/** Where the bridge stands, for the panel's strip and its first-run steps. */
export interface Status {
	running: true;
	version: string;
	paired: { gateway: string; ship: string; user: string | null } | null;
	pairing: {
		gateway: string;
		code: string;
		fingerprint: string;
		verificationUri: string;
		expiresAt: number;
	} | null;
	pairingError: string | null;
	fleet: { slug: string; name: string } | null;
	settings: { share: boolean; inbound: boolean; autoHand: boolean };
	infinitary: {
		ok: boolean;
		trouble: string | null;
		message: string | null;
		views: string | null;
	};
	lastSync: number | null;
	/** The ship's socket to the gateway: `online` while its person shows as connected. */
	socket: ConnectorState | 'off';
	problems: string[];
	counts: { notifications: number; reviews: number; online: number; members: number };
}

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** A gateway as the person names it: Fleetyard, or an http(s) address (http only on this computer). */
export function gatewayOf(raw: unknown): string {
	const s = typeof raw === 'string' ? raw.trim() : '';
	if (!s || /^fleetyard(\.io)?$/i.test(s)) return DEFAULT_GATEWAY;
	const u = URL.parse(/^[a-z]+:\/\//i.test(s) ? s : `https://${s}`);
	if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:'))
		throw new Error('A gateway is an https address, such as https://gateway.example.com.');
	const local =
		u.hostname === 'localhost' || u.hostname.endsWith('.localhost') || u.hostname === '127.0.0.1';
	if (u.protocol === 'http:' && !local)
		throw new Error('A gateway on another computer is reached over https.');
	return u.origin;
}

export class Bridge {
	private settings!: Settings;
	private state!: State;
	private paired: { ship: Ship; key: DeviceKey } | null = null;
	private pairing: Pairing | null = null;
	private pairingError: string | null = null;
	private fleetName: string | null = null;

	private events: CommsEvent[] = [];
	private cursor: number | null = null;
	private topics = new Map<string, CommsTopic>();
	private me: string | null = null;
	private myLogin: string | null = null;
	private snapshotAt = 0;
	private topicsStale = false;
	private people: FleetPeople | null = null;
	private notes = new Map<string, Note>();
	/** Feed lines (`event:<cursor>`) and reviews (`review:<url>`) sent to the first mate, this run. */
	private sent = new Set<string>();

	private infinitary: Status['infinitary'] = {
		ok: false,
		trouble: null,
		message: null,
		views: null
	};
	private problems = new Map<string, string>();
	private lastSync: number | null = null;
	private lastTick = 0;
	private ticks = 0;
	private ticking: Promise<void> | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;
	private listeners = new Set<(changed: Changed[]) => void>();

	private call: typeof fleetsCall;
	private now: () => number;
	private log: (line: string) => void;
	private pairingFns: NonNullable<BridgeDeps['pairing']>;
	private presence: { stop(): void } | null = null;
	private socket: ConnectorState | 'off' = 'off';

	constructor(private deps: BridgeDeps) {
		this.call = deps.call ?? fleetsCall;
		this.now = deps.now ?? Date.now;
		this.log = deps.log ?? (() => {});
		this.pairingFns = deps.pairing ?? {
			start: startPairing,
			poll: pollPairing,
			redeem: redeemPairingKey,
			unpair
		};
	}

	private axi(): Axi {
		return (
			this.deps.axi?.(this.settings) ??
			new Axi({ command: this.settings.axi, data: this.settings.infinitaryData })
		);
	}

	async load(): Promise<void> {
		await this.deps.store.ensure();
		this.settings = await this.deps.store.settings();
		this.state = await this.deps.store.state();
		this.paired = await this.deps.store.ship();
	}

	/** Ticks every `TICK_MS` from now on, the first at once, and opens the ship's socket. */
	start(): void {
		this.connectSocket();
		void this.tick();
		this.timer = setInterval(() => void this.tick(), TICK_MS);
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.pairing?.abort.abort();
		this.presence?.stop();
		this.presence = null;
	}

	/** The ship's socket, while paired: Wheelhouse's connector, relaying nothing. */
	private connectSocket() {
		this.presence?.stop();
		this.presence = null;
		const p = this.paired;
		const open =
			this.deps.presence === undefined
				? defaultPresence(this.deps.version ?? '0')
				: this.deps.presence;
		if (!p || !open) return;
		this.presence = open(p.ship, p.key, (state, why) => {
			this.socket = state;
			this.problem(
				'socket',
				state === 'stopped' && why ? `The gateway closed the bridge's connection: ${why}` : null
			);
			this.changed('status', 'people');
		});
	}

	onChange(listener: (changed: Changed[]) => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	private changed(...what: Changed[]) {
		for (const l of this.listeners) l(what);
	}

	private problem(area: string, message: string | null) {
		if (message) this.problems.set(area, message);
		else this.problems.delete(area);
	}

	// --- the gateway -------------------------------------------------------------------------

	private fleets(method: 'GET' | 'POST', path: string, body?: unknown): Promise<FleetsAnswer> {
		const p = this.paired;
		if (!p)
			return Promise.resolve({
				ok: false,
				status: 409,
				code: 'not_paired',
				message: 'The bridge is not connected to a fleet yet.',
				manage: null
			});
		return this.call(p.ship.gateway, p.ship.deviceId, p.key, method, path, body);
	}

	private fleetPath(rest = '') {
		return `/v1/fleets/${encodeURIComponent(this.settings.fleet ?? '')}${rest}`;
	}

	// --- status, pairing and the fleet --------------------------------------------------------

	status(): Status {
		const people = this.people?.people ?? [];
		const open = [...this.notes.values()].filter((n) => n.state === 'open');
		return {
			running: true,
			version: this.deps.version ?? '0',
			paired: this.paired
				? {
						gateway: this.paired.ship.gateway,
						ship: this.paired.ship.name,
						user: this.paired.ship.user
					}
				: null,
			pairing: this.pairing
				? {
						gateway: this.pairing.gateway,
						code: this.pairing.start.userCode,
						fingerprint: this.pairing.start.fingerprint,
						verificationUri: this.pairing.start.verificationUri,
						expiresAt: this.now() + this.pairing.start.expiresIn * 1000
					}
				: null,
			pairingError: this.pairingError,
			fleet: this.settings.fleet
				? { slug: this.settings.fleet, name: this.fleetName ?? this.settings.fleet }
				: null,
			settings: {
				share: this.settings.share,
				inbound: this.settings.inbound,
				autoHand: this.settings.autoHand
			},
			infinitary: this.infinitary,
			lastSync: this.lastSync,
			problems: [...this.problems.values()],
			socket: this.socket,
			counts: {
				notifications: open.length,
				reviews: this.reviews().length,
				online: people.filter((p) => p.online).length,
				members: people.length
			}
		};
	}

	/**
	 * Pairs the bridge as a ship of its own: with a one-time pairing key at once, or by the
	 * code the person types on the gateway's /pair page, which the bridge then waits for.
	 */
	async connect(params: { gateway?: string; key?: string }): Promise<Status> {
		if (this.paired)
			throw new Error(
				`The bridge is already paired with ${this.paired.ship.gateway}. To pair it again, run wheelhouse fleet-bridge unpair first.`
			);
		const gateway = gatewayOf(params.gateway);
		this.pairing?.abort.abort();
		this.pairing = null;
		this.pairingError = null;
		const key = newDeviceKey();
		const machine = {
			name: `${machineName().slice(0, 48)}-infinitary`,
			platform: `${platform()}-${arch()}`,
			version: this.deps.version ?? '0'
		};
		if (params.key !== undefined && params.key !== '') {
			const pk = pairingKey(params.key);
			if (!pk) throw new Error('A pairing key starts whpk_ and has 32 more characters.');
			const got = await this.pairingFns.redeem(gateway, key, pk, machine);
			if (!got.ok) throw new Error(got.error);
			await this.keep(gateway, key, got.device);
			return this.status();
		}
		const started = await this.pairingFns.start(gateway, key, machine);
		if (!started.ok) throw new Error(started.error);
		const abort = new AbortController();
		const pairing: Pairing = { gateway, key, start: started.start, abort };
		this.pairing = pairing;
		this.changed('status');
		void this.pairingFns
			.poll(gateway, key, started.start, { signal: abort.signal })
			.then(async (outcome) => {
				if (this.pairing !== pairing) return;
				this.pairing = null;
				if (outcome.status === 'approved') await this.keep(gateway, key, outcome.device);
				else this.pairingError = outcome.reason;
				this.changed('status');
			});
		return this.status();
	}

	cancelPairing(): Status {
		this.pairing?.abort.abort();
		this.pairing = null;
		return this.status();
	}

	private async keep(
		gateway: string,
		key: DeviceKey,
		device: { deviceId: string; name: string; user: string | null; pins: Ship['pins'] }
	) {
		const ship: Ship = {
			gateway,
			deviceId: device.deviceId,
			name: device.name,
			user: device.user,
			pins: device.pins,
			pairedAt: new Date(this.now()).toISOString()
		};
		await this.deps.store.keep(ship, key);
		this.paired = { ship, key };
		this.log(`paired with ${gateway} as ${ship.name} (${ship.deviceId})`);
		this.connectSocket();
		this.changed('status');
	}

	/** Forgets the pairing here and asks the gateway to forget it too. */
	async disconnect(): Promise<{ revoked: boolean; error: string | null }> {
		const p = this.paired;
		this.paired = null;
		this.presence?.stop();
		this.presence = null;
		this.socket = 'off';
		this.resetFleet();
		await this.deps.store.forget();
		this.state = await this.deps.store.state();
		if (!p) return { revoked: false, error: null };
		const told = await this.pairingFns.unpair(p.ship.gateway, p.key, p.ship.deviceId);
		this.changed('status', 'feed', 'people', 'notifications', 'reviews');
		return { revoked: told.ok, error: told.ok ? null : told.error };
	}

	/** The fleets the person is in, and whether this ship is in each. */
	async fleetsList(): Promise<FleetsList> {
		const got = await this.fleets('GET', '/v1/fleets');
		if (!got.ok) throw new Error(got.message);
		const list = parseFleetsList(got.value);
		if (!list) throw new Error('The gateway’s list of fleets could not be read.');
		return list;
	}

	/**
	 * The person's choices: the fleet (by slug, or an invite link to join one), and what goes
	 * each way. Picking a team fleet this ship is not in puts it in.
	 */
	async setup(params: {
		fleet?: string;
		invite?: string;
		share?: boolean;
		inbound?: boolean;
		autoHand?: boolean;
	}): Promise<Status> {
		const next = { ...this.settings };
		if (params.invite) {
			const got = await this.fleets('POST', '/v1/fleets/join', { invite: params.invite });
			if (!got.ok) throw new Error(got.message);
			const slug = isObj(got.value) && isObj(got.value.fleet) ? got.value.fleet.slug : null;
			if (typeof slug !== 'string')
				throw new Error('The gateway did not say which fleet it joined.');
			next.fleet = slug;
		} else if (params.fleet) {
			const list = await this.fleetsList();
			const f = list.fleets.find((x) => x.slug === params.fleet);
			if (!f) throw new Error(`You are not in a fleet called ${params.fleet}.`);
			if (!f.thisShip && this.paired) {
				const got = await this.fleets(
					'POST',
					`/v1/fleets/${encodeURIComponent(f.slug)}/machines/${encodeURIComponent(this.paired.ship.deviceId)}/connect`,
					{}
				);
				if (!got.ok) throw new Error(got.message);
			}
			next.fleet = f.slug;
			this.fleetName = f.name;
		}
		for (const k of ['share', 'inbound', 'autoHand'] as const)
			if (typeof params[k] === 'boolean') next[k] = params[k]!;
		const moved = next.fleet !== this.settings.fleet;
		this.settings = next;
		await this.deps.store.saveSettings(next);
		if (moved) {
			this.resetFleet();
			this.state.notifySeq = null;
			this.state.handing = {};
			await this.deps.store.saveState(this.state);
		}
		this.changed('status', 'feed', 'people', 'notifications', 'reviews');
		void this.tick(true);
		return this.status();
	}

	/** Infinitary's command and data folder, when they are not where the bridge looks. */
	async useInfinitary(params: { axi?: string | null; data?: string | null }): Promise<Status> {
		if (params.axi !== undefined) this.settings.axi = params.axi || null;
		if (params.data !== undefined) this.settings.infinitaryData = params.data || null;
		await this.deps.store.saveSettings(this.settings);
		await this.tick(true);
		return this.status();
	}

	private resetFleet() {
		this.events = [];
		this.cursor = null;
		this.topics.clear();
		this.me = null;
		this.myLogin = null;
		this.snapshotAt = 0;
		this.people = null;
		this.notes.clear();
		this.fleetName = null;
	}

	// --- the tick ------------------------------------------------------------------------------

	/** "Sync now": a tick, unless one ran in the last few seconds. */
	async sync(): Promise<Status> {
		await this.tick(this.now() - this.lastTick >= SYNC_MIN_MS);
		return this.status();
	}

	/** One tick; a tick already running is waited for rather than doubled. */
	tick(force = true): Promise<void> {
		if (this.ticking) return this.ticking;
		if (!force) return Promise.resolve();
		this.ticking = this.runTick().finally(() => {
			this.ticking = null;
		});
		return this.ticking;
	}

	private async runTick() {
		this.lastTick = this.now();
		this.ticks++;
		const changed = new Set<Changed>(['status']);
		const axi = this.axi();
		const version = await axi.viewsVersion();
		this.infinitary = version.ok
			? {
					ok: true,
					trouble: null,
					message: null,
					views: `${version.value.major}.${version.value.minor}`
				}
			: { ok: false, trouble: version.trouble, message: version.message, views: null };

		if (this.paired && this.settings.fleet) {
			try {
				if (!this.me) await this.whoAmI();
				if (this.settings.share && version.ok) await this.outbound(axi);
				else this.problem('share', null);
				if (await this.readComms()) changed.add('feed').add('reviews');
				if (this.ticks % 2 === 1 || !this.people)
					if (await this.readPeople()) changed.add('people');
				if (this.settings.inbound) {
					if (await this.readNotifications()) changed.add('notifications').add('reviews');
					if (version.ok && (await this.readReceipts(axi))) changed.add('notifications');
				}
				this.lastSync = this.now();
			} catch (e) {
				this.problem('tick', (e as Error).message);
			}
			await this.deps.store.saveState(this.state);
		}
		this.changed(...changed);
	}

	private async outbound(axi: Axi) {
		const sent = await sendTaskEvents(
			axi,
			this.state,
			async (events) => {
				const got = await this.fleets('POST', this.fleetPath('/comms/ships'), { events });
				if (!got.ok)
					return {
						ok: false,
						message:
							got.status === 403
								? `${got.message} The fleet's owner allows ships to send events in its settings ("Ships may send events").`
								: got.message
					};
				const list = isObj(got.value) && Array.isArray(got.value.events) ? got.value.events : [];
				return { ok: true, events: list.filter(isObj) as unknown as SentOutcome[] };
			},
			this.now()
		);
		if (sent.sent) this.log(`sent ${sent.sent} ship event(s) to ${this.settings.fleet}`);
		this.problem(
			'share',
			sent.error ?? (sent.refused.length ? `Refused: ${sent.refused.slice(0, 3).join('; ')}` : null)
		);
	}

	/** Who the bridge's person is, from the fleet document: the feed's "You". */
	private async whoAmI() {
		const p = this.paired;
		if (!p) return;
		const got = await (this.deps.fleetDoc ?? fetchFleet)(p.ship.gateway, p.ship.deviceId, p.key);
		if (got.outcome === 'ok' && got.document) {
			this.me = got.document.me.id;
			this.myLogin = got.document.me.login;
		}
	}

	private async snapshot(): Promise<boolean> {
		const got = await this.fleets('GET', this.fleetPath('/comms/snapshot'));
		if (!got.ok) {
			this.problem('comms', got.message);
			return false;
		}
		const snap = parseCommsSnapshot(got.value);
		if (!snap) {
			this.problem('comms', 'The fleet’s comms could not be read.');
			return false;
		}
		const raw = got.value as Record<string, unknown>;
		if (typeof raw.me === 'string') this.me = raw.me;
		this.fleetName = snap.fleet.name;
		this.topics = new Map(snap.topics.map((t) => [t.id, t]));
		const ships = (Array.isArray(raw.ships) ? raw.ships : [])
			.map(parseCommsEvent)
			.filter((e): e is CommsEvent => e !== null);
		const kept = new Map<number, CommsEvent>();
		for (const e of [...this.events, ...snap.events, ...ships]) kept.set(e.cursor, e);
		this.events = [...kept.values()].sort((a, b) => a.cursor - b.cursor).slice(-KEEP_EVENTS);
		this.cursor = snap.cursor;
		const mine = snap.people.find((p) => p.id === this.me);
		this.myLogin = mine?.login ?? this.myLogin;
		this.snapshotAt = this.now();
		this.topicsStale = false;
		this.problem('comms', null);
		return true;
	}

	private async readComms(): Promise<boolean> {
		if (
			this.cursor === null ||
			(this.topicsStale && this.now() - this.snapshotAt >= SNAPSHOT_MIN_MS)
		)
			return this.snapshot();
		const got = await this.fleets('GET', this.fleetPath(`/comms?after=${this.cursor}`));
		if (!got.ok) {
			this.problem('comms', got.message);
			return false;
		}
		const page = parseCommsPage(got.value);
		if (!page) return false;
		if (page.snapshotRequired) return this.snapshot();
		this.problem('comms', null);
		if (!page.events.length) {
			this.cursor = page.cursor;
			return false;
		}
		for (const e of page.events) {
			if (e.kind.startsWith('topic.') || e.kind.startsWith('review.')) this.topicsStale = true;
			const t = this.topics.get(e.topic);
			if (t && e.kind === 'topic.state' && isObj(e.body) && typeof e.body.state === 'string')
				t.state = e.body.state;
		}
		const kept = new Map(this.events.map((e) => [e.cursor, e]));
		for (const e of page.events) kept.set(e.cursor, e);
		this.events = [...kept.values()].sort((a, b) => a.cursor - b.cursor).slice(-KEEP_EVENTS);
		this.cursor = page.cursor;
		return true;
	}

	private async readPeople(): Promise<boolean> {
		const got = await this.fleets('GET', this.fleetPath('/people'));
		if (!got.ok) {
			this.problem('people', got.message);
			return false;
		}
		const people = parseFleetPeople(got.value);
		if (!people) return false;
		this.problem('people', null);
		const before = JSON.stringify(this.people);
		this.people = people;
		return JSON.stringify(people) !== before;
	}

	private async readNotifications(): Promise<boolean> {
		const seq = this.state.notifySeq;
		const got = await this.fleets(
			'GET',
			this.fleetPath(
				`/notifications${seq === null || this.notes.size === 0 ? '' : `?after=${seq}`}`
			)
		);
		if (!got.ok) {
			this.problem('notifications', got.message);
			return false;
		}
		this.problem('notifications', null);
		const v = isObj(got.value) ? got.value : {};
		const list = Array.isArray(v.notifications) ? v.notifications : [];
		let changed = false;
		const fresh: Note[] = [];
		for (const raw of list) {
			const n = noteOf(raw);
			if (!n) continue;
			const was = this.notes.get(n.id);
			if (!was && n.state === 'open') fresh.push(n);
			if (this.state.handing[n.id]) n.handing = true;
			this.notes.set(n.id, n);
			changed = true;
		}
		if (typeof v.seq === 'number') this.state.notifySeq = v.seq;
		const all = [...this.notes.values()].sort((a, b) => b.at - a.at);
		for (const n of all.slice(300)) this.notes.delete(n.id);
		if (this.settings.autoHand && seq !== null)
			for (const n of fresh) if (n.kind !== 'fyi' && n.kind !== 'note') await this.handNote(n);
		return changed;
	}

	/** Marks handed on the gateway each note Infinitary says its first mate handled. */
	private async readReceipts(axi: Axi): Promise<boolean> {
		const waiting = Object.entries(this.state.handing);
		if (!waiting.length) return false;
		const got = await axi.receipts(this.state.receiptsAfter ?? 0);
		if (!got.ok) return false;
		const handled = new Set(
			got.value.receipts.filter((r) => r.state === 'handled').map((r) => r.event)
		);
		this.state.receiptsAfter = got.value.cursor;
		let changed = false;
		for (const [id, h] of waiting) {
			if (!handled.has(h.event)) continue;
			const set = await this.fleets(
				'POST',
				this.fleetPath(`/notifications/${encodeURIComponent(id)}/state`),
				{
					state: 'handed_to_firstmate'
				}
			);
			if (set.ok || set.status === 404 || set.status === 409) {
				delete this.state.handing[id];
				const n = this.notes.get(id);
				if (n) {
					n.state = set.ok ? 'handed_to_firstmate' : n.state;
					n.handing = false;
				}
				changed = true;
			}
		}
		return changed;
	}

	// --- what the panel reads ------------------------------------------------------------------

	private names(): Map<string, string> {
		return new Map((this.people?.people ?? []).map((p) => [p.id, p.name]));
	}

	feed(params: { limit?: number } = {}): { fleet: string | null; items: FeedItem[] } {
		const limit = Math.min(Math.max(Number(params.limit) || 100, 1), KEEP_EVENTS);
		const items = this.events
			.map((e) => feedItemOf(e, this.me, this.topics, this.myLogin))
			.filter((x): x is FeedItem => x !== null)
			.map((f) => ({ ...f, sent: this.sent.has(`event:${f.cursor}`) }));
		return { fleet: this.settings.fleet, items: items.slice(-limit) };
	}

	peopleView() {
		const myShip = this.paired?.ship.deviceId ?? null;
		return {
			fleet: this.settings.fleet,
			me: this.me,
			people: (this.people?.people ?? []).map((p) => ({
				...p,
				you: p.id === this.me,
				current: (p.current ?? []).map((t) => ({
					...t,
					infinitary: !!t.ship && (t.ship.id === myShip || /infinitary/i.test(t.ship.name))
				}))
			}))
		};
	}

	notifications(): { open: Note[]; done: Note[] } {
		const all = [...this.notes.values()].sort((a, b) => b.at - a.at);
		return {
			open: all.filter((n) => n.state === 'open'),
			done: all.filter((n) => n.state !== 'open').slice(0, 30)
		};
	}

	reviews(): (Review & { sent: boolean })[] {
		return reviewsWaiting(
			[...this.topics.values()],
			[...this.notes.values()],
			this.me,
			this.names()
		).map((r) => ({ ...r, sent: r.handed || this.sent.has(`review:${r.pr.url}`) }));
	}

	// --- the person's changes ------------------------------------------------------------------

	private requireFleet() {
		if (!this.paired || !this.settings.fleet)
			throw new Error('The bridge is not connected to a fleet yet.');
	}

	/**
	 * A message from the person: to the whole fleet (its crew room, or a question topic), to
	 * some of its people (a notification each), or a reply to a notification (in its topic,
	 * else a note back to whoever sent it).
	 */
	async tell(params: {
		text?: string;
		to?: string[] | 'fleet';
		kind?: 'note' | 'question';
		re?: string;
		clientId?: string;
	}): Promise<{ sent: string }> {
		this.requireFleet();
		const text = (params.text ?? '').trim();
		if (!text) throw new Error('Write something to send.');
		if (text.length > 4000) throw new Error('That is more than 4,000 characters.');
		const clientId = requestId(params.clientId ?? `inf-${this.now().toString(36)}`).replace(
			/[^A-Za-z0-9_-]/g,
			'_'
		);
		const me = this.names().get(this.me ?? '') ?? 'Someone';
		let got: FleetsAnswer;
		let sent: string;
		if (params.re) {
			const n = this.notes.get(params.re);
			if (!n) throw new Error('That notification is not one of yours any more.');
			if (n.topic) {
				got = await this.fleets('POST', this.fleetPath('/comms'), {
					text,
					topic: n.topic,
					clientId
				});
				sent = 'reply';
			} else {
				const login = this.loginOf(n.from);
				if (!login) throw new Error(`There is nobody to reply to on “${n.title}”.`);
				got = await this.fleets('POST', this.fleetPath('/notifications'), {
					clientId,
					kind: 'note',
					to: { people: [login] },
					title: `${me} replied`.slice(0, 120),
					body: text.slice(0, 1000),
					re: n.id,
					source: { via: 'manual' }
				});
				sent = 'reply';
			}
		} else if (Array.isArray(params.to) && params.to.length) {
			got = await this.fleets('POST', this.fleetPath('/notifications'), {
				clientId,
				kind: params.kind === 'question' ? 'question' : 'note',
				to: { people: params.to.slice(0, 20) },
				title: (params.kind === 'question'
					? `${me} asks you a question`
					: `A note from ${me}`
				).slice(0, 120),
				body: text.slice(0, 1000),
				source: { via: 'manual' }
			});
			sent = 'notification';
		} else if (params.kind === 'question') {
			got = await this.fleets('POST', this.fleetPath('/comms/questions'), {
				title: text.replace(/\s+/g, ' ').slice(0, 200),
				...(text.length > 200 ? { text } : {}),
				clientId
			});
			sent = 'question';
		} else {
			got = await this.fleets('POST', this.fleetPath('/comms'), { text, clientId });
			sent = 'post';
		}
		if (!got.ok) throw new Error(got.message);
		void this.tick(true);
		return { sent };
	}

	private loginOf(name: string | null): string | null {
		if (!name) return null;
		return this.people?.people.find((p) => p.name === name)?.login ?? null;
	}

	/** The person's own copy of a notification: dismissed, or open again (Undo). */
	async notificationState(params: { id?: string; state?: string }): Promise<Note | null> {
		this.requireFleet();
		if (!params.id) throw new Error('Name the notification.');
		if (params.state !== 'open' && params.state !== 'dismissed')
			throw new Error('A notification is dismissed, or open again.');
		const got = await this.fleets(
			'POST',
			this.fleetPath(`/notifications/${encodeURIComponent(params.id)}/state`),
			{ state: params.state }
		);
		if (!got.ok) throw new Error(got.message);
		const n = isObj(got.value) ? noteOf(got.value.notification) : null;
		if (n) this.notes.set(n.id, n);
		this.changed('notifications', 'reviews', 'status');
		return n;
	}

	private async handNote(n: Note) {
		const fleet = this.settings.fleet ?? '';
		const got = await this.axi().note(
			noteWords(fleet, n),
			requestId('wh-notify', n.id),
			requestId(`fleet:${fleet}`)
		);
		if (got.ok) {
			this.state.handing[n.id] = {
				event: got.value.event,
				requestId: requestId('wh-notify', n.id),
				at: this.now()
			};
			n.handing = true;
		}
		return got;
	}

	/**
	 * Notes in Infinitary's Inbox, one per thing the person sends their first mate: a
	 * notification (marked handed once Infinitary says it was), a feed line, or a review.
	 * The same thing sent twice is recorded once.
	 */
	async sendToFirstMate(params: {
		items?: { notification?: string; event?: number; review?: string }[];
	}): Promise<{
		results: {
			item: unknown;
			ok: boolean;
			recorded?: boolean;
			listening?: number;
			message?: string;
		}[];
	}> {
		this.requireFleet();
		const fleet = this.settings.fleet ?? '';
		const items = (params.items ?? []).slice(0, 50);
		if (!items.length) throw new Error('Name what to send.');
		const results = [];
		const axi = this.axi();
		for (const item of items) {
			let got;
			if (item.notification) {
				const n = this.notes.get(item.notification);
				if (!n) {
					results.push({ item, ok: false, message: 'That notification is not here any more.' });
					continue;
				}
				got = await this.handNote(n);
			} else if (typeof item.event === 'number') {
				const e = this.events.find((x) => x.cursor === item.event);
				const f = e ? feedItemOf(e, this.me, this.topics, this.myLogin) : null;
				if (!f) {
					results.push({ item, ok: false, message: 'That line is not in the feed any more.' });
					continue;
				}
				got = await axi.note(
					lineWords(fleet, f),
					requestId('wh-fleet', fleet, f.cursor),
					requestId(`fleet:${fleet}`)
				);
				if (got.ok) this.sent.add(`event:${f.cursor}`);
			} else if (item.review) {
				const r = this.reviews().find((x) => x.topic === item.review || x.pr.url === item.review);
				if (!r) {
					results.push({ item, ok: false, message: 'That review is not waiting any more.' });
					continue;
				}
				got = await axi.note(
					reviewWords(fleet, r),
					requestId('wh-review', r.pr.repo, r.pr.number),
					requestId(`fleet:${fleet}`)
				);
				if (got.ok) this.sent.add(`review:${r.pr.url}`);
			} else {
				results.push({ item, ok: false, message: 'Name a notification, a feed line or a review.' });
				continue;
			}
			results.push(
				got.ok
					? { item, ok: true, recorded: got.value.recorded, listening: got.value.listening }
					: { item, ok: false, message: got.message }
			);
		}
		await this.deps.store.saveState(this.state);
		this.changed('notifications', 'feed');
		return { results };
	}
}

/** The ship's socket through Wheelhouse's own connector, refusing every relayed stream. */
function defaultPresence(version: string): NonNullable<BridgeDeps['presence']> {
	return (ship, key, onState) => {
		const c = new Connector({
			gateway: ship.gateway,
			deviceId: ship.deviceId,
			key,
			version,
			pins: ship.pins,
			targets: {
				appPort: () => 0,
				previewPorts: async () => new Set<number>(),
				enabled: () => false
			},
			events: { state: onState }
		});
		c.start();
		return c;
	};
}
