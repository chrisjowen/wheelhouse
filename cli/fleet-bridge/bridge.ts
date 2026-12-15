import { platform, arch } from 'node:os';
import { DEFAULT_GATEWAY } from '../../src/lib/cloud';
import type { FleetsList } from '../../src/lib/fleets';
import { Connector, type ConnectorState } from '../../src/lib/server/cloud/connector';
import { fleetsCall, parseFleetsList, type FleetsAnswer } from '../../src/lib/server/cloud/fleets';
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
import { sendTaskEvents, type SentOutcome } from './outbound';
import { BridgeStore, type Settings, type Ship, type State } from './store';

/**
 * The Fleet bridge: a ship of its own that shares what Infinitary's first mate does with a
 * Wheelhouse fleet, as ship events (outbound.ts), without the first mate having to report it.
 *
 * It is optional. The Infinitary Fleet panel, fleet notifications for the first mate and the
 * first mate's own reports all go through the gateway's fleet MCP server (docs/infinitary.md);
 * the bridge is only the one part that has to run on this computer: Infinitary's task history
 * is behind its own local door, which it refuses to programs it started, so the bridge is the
 * person's own program, started from their terminal.
 *
 * Every request to the gateway is signed with the bridge's own device key (protocol.md
 * §6.14) and counts against the ship's 120 requests in 10 minutes; a tick sends at most four
 * batches.
 *
 * While paired it also keeps the ship's one socket to the gateway open (Wheelhouse's own
 * connector, §4), so its person shows as connected in the fleet; it serves nothing through it:
 * every relayed stream is refused.
 */

export const TICK_MS = 30_000;
/** "Sync now" runs a tick at most this often. */
const SYNC_MIN_MS = 10_000;

export interface BridgeDeps {
	store: BridgeStore;
	call?: typeof fleetsCall;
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

/** Where the bridge stands, for `wheelhouse fleet-bridge status`. */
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
	settings: { share: boolean };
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

	private infinitary: Status['infinitary'] = {
		ok: false,
		trouble: null,
		message: null,
		views: null
	};
	private problems = new Map<string, string>();
	private lastSync: number | null = null;
	private lastTick = 0;
	private ticking: Promise<void> | null = null;
	private timer: ReturnType<typeof setInterval> | null = null;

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
		});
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
			settings: { share: this.settings.share },
			infinitary: this.infinitary,
			lastSync: this.lastSync,
			problems: [...this.problems.values()],
			socket: this.socket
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
		void this.pairingFns
			.poll(gateway, key, started.start, { signal: abort.signal })
			.then(async (outcome) => {
				if (this.pairing !== pairing) return;
				this.pairing = null;
				if (outcome.status === 'approved') await this.keep(gateway, key, outcome.device);
				else this.pairingError = outcome.reason;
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
	}

	/** Forgets the pairing here and asks the gateway to forget it too. */
	async disconnect(): Promise<{ revoked: boolean; error: string | null }> {
		const p = this.paired;
		this.paired = null;
		this.presence?.stop();
		this.presence = null;
		this.socket = 'off';
		this.fleetName = null;
		await this.deps.store.forget();
		this.state = await this.deps.store.state();
		if (!p) return { revoked: false, error: null };
		const told = await this.pairingFns.unpair(p.ship.gateway, p.key, p.ship.deviceId);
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
	 * The person's choices: the fleet (by slug, or an invite link to join one), and whether to
	 * share. Picking a team fleet this ship is not in puts it in.
	 */
	async setup(params: { fleet?: string; invite?: string; share?: boolean }): Promise<Status> {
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
		if (typeof params.share === 'boolean') next.share = params.share;
		this.settings = next;
		await this.deps.store.saveSettings(next);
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
				if (this.settings.share && version.ok) await this.outbound(axi);
				else this.problem('share', null);
				this.lastSync = this.now();
				this.problem('tick', null);
			} catch (e) {
				this.problem('tick', (e as Error).message);
			}
			await this.deps.store.saveState(this.state);
		}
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
