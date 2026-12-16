import { grantsFile, readGrants, writeGrants } from './screens';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import type { RelaySession } from '../../cloud';
import { CommsFollower, CommsLog } from './comms';
import { Connector, type ConnectorState } from './connector';
import { fleetsCall } from './fleets';
import { FleetSync } from './fleet';
import { which } from '../sessions/tmux';
import {
	KnowledgeStore,
	registerWithClaude,
	type BridgeCommand,
	type RegistrarDeps
} from './knowledge';
import { OriginCertificate } from './origin-cert';
import type { RelayContext } from './relay';
import type { ReviewGrant } from '../../fleetreview';
import {
	alive,
	CloudSettings,
	lapsed,
	originDir,
	type CloudDevice,
	type CloudStatus,
	type PinsDecision
} from './settings';

/**
 * Keeps this machine's connector running while Wheelhouse Cloud is started
 * (and on) and the machine is paired, and stopped otherwise. Started means the
 * captain pressed Start on the Remotes page and has not stopped it since; a
 * pairing, `wheelhouse remote on` or an old settings file never starts it
 * (`startedOnly: false`, for `wheelhouse remote run`, needs only on). It reads
 * the settings every few seconds, so Start and Stop, `wheelhouse remote off`
 * or `disconnect` take effect in a running Wheelhouse on their own. It
 * writes the connector's status (online since, last heard from the gateway,
 * the relay sessions seen) for those to show. A new `reconnectAt` (Start or
 * Reconnect on a paired machine) closes the socket and connects again. It keeps the pending change of
 * pins a trusted passkey signed with the device's record, for the captain to
 * approve or reject here (the Remotes page or `wheelhouse remote pins`, in
 * whichever process), and hands their decision, or the change's lapse after
 * an hour, to the connector, which applies it and tells the gateway.
 *
 * Only one connector may hold a device's socket (the gateway closes the older
 * with 4409), so a service whose status file names another live process
 * leaves the socket to it.
 *
 * When the gateway says this ship's fleet changed (`fleet.changed`, §6.11),
 * it asks for the fleet document again and keeps it for Fleet → Remotes.
 *
 * With `knowledge` given, the connector asks for its teams' knowledge access
 * (§6.13): it keeps each `knowledge.access` set (knowledge.ts), registers
 * each team's Docket with Claude Code for Firstmate and its crews and removes
 * those whose access went, and passes on a bridge's ask for fresh tokens.
 * Unpaired, it forgets them all.
 *
 * With `comms` given, the connector hears its fleets' comms (§6.15) and keeps
 * each fleet's in its log beside the settings (`comms/<slug>.jsonl`), which
 * Wheelhouse's server passes on to its pages; nothing is asked for while the
 * Fleet plugin is off.
 *
 * With the device's sealed origin on (§12), the connector is the TLS endpoint
 * for this machine's own web origin, with the certificate and machine label
 * kept beside the settings (`origin/<device id>/`); turning it on or off
 * connects again.
 */

export interface CloudServiceOptions {
	settings: CloudSettings;
	version: string;
	/** The local Wheelhouse's port. */
	appPort: () => number;
	/** The ports Wheelhouse reports as previews. */
	previewPorts: () => Promise<Set<number>>;
	/** The fleet reviews open now (lib/fleetreview.ts); without it, no review relay session is served. */
	reviews?: () => Promise<ReviewGrant[]>;
	/** Wheelhouse is served with `vite dev` (the fleet preview): a review's panel loads Vite's modules. */
	devAssets?: boolean;
	log: (line: string) => void;
	/**
	 * Connect only while the captain has started remote access on the Remotes page (default),
	 * else whenever the cloud is on and paired: `wheelhouse remote run`, asked for explicitly.
	 */
	startedOnly?: boolean;
	pollMs?: number;
	pid?: number;
	now?: () => number;
	/** Where this ship's fleet document is asked for and kept; by default beside the settings. */
	fleet?: FleetSync;
	/** The roots and SCTs an origin certificate is checked against (§12.2); public roots and 2 by default. */
	origin?: { trust?: readonly string[]; minScts?: number };
	/**
	 * Knowledge access (§6.13): the command Claude Code runs for a team's
	 * Docket (`wheelhouse knowledge mcp <team>`), and how it is registered
	 * (`claude` on PATH by default). Without it the connector never asks for it.
	 * `switchedOn`: whether the Fleet plugin, which brings the team's knowledge,
	 * is on (plugins/fleet.ts); while it is off no team's server stays
	 * registered, and they come back when it is turned on again.
	 */
	knowledge?: {
		command: BridgeCommand;
		registrar?: RegistrarDeps;
		store?: KnowledgeStore;
		switchedOn?: () => Promise<boolean>;
	};
	/**
	 * Fleet comms (§6.15), kept in `comms/` beside the settings. `switchedOn`: whether the
	 * Fleet plugin is on; while it is off no fleet's comms are asked for.
	 */
	comms?: { switchedOn?: () => Promise<boolean> };
}

const POLL_MS = 3_000;
const SEEN_WRITE_MS = 15_000;
const MAX_SESSIONS = 20;
const HOLDER_FRESH_MS = 3 * 60_000;
/** The gateway takes `knowledge.refresh` at most every 10 s (§6.13). */
const KNOWLEDGE_REFRESH_MS = 10_000;

const decidedKey = (d: PinsDecision) => `${d.ref}:${d.at}`;

export class CloudService {
	private connector: Connector | null = null;
	/** The device and gateway the connector was started for, and the settings stamp then. */
	private running: {
		deviceId: string;
		gateway: string;
		pins: string;
		reconnectAt: string | null;
		sealed: boolean;
	} | null = null;
	private stamp = '';
	private timer: ReturnType<typeof setInterval> | null = null;
	private enabled = false;
	private status: CloudStatus | null = null;
	private writing: Promise<void> = Promise.resolve();
	private lastSeenWrite = 0;
	/** Why the connector stopped by itself; it stays stopped until the settings change. */
	private halted = false;
	private sessions = new Map<string, RelaySession>();
	private readonly pid: number;
	private readonly now: () => number;
	private ticking = false;
	/** Stopped: a look still in flight must not start a connector. */
	private closed = false;
	/** The decisions on changes of pins already handed to a connector by this process. */
	private handed = new Set<string>();
	private readonly fleet: FleetSync;
	/** Its teams' knowledge access, when asked for. */
	private readonly knowledge: KnowledgeStore | null;
	/** `knowledge.access` sets kept one at a time, and Claude Code registered one change at a time. */
	private keeping: Promise<unknown> = Promise.resolve();
	private registering: Promise<void> = Promise.resolve();
	/** The bridge's last ask for fresh tokens that was passed on, and when one last was. */
	private refreshHandled: number | null = null;
	private refreshSentAt = 0;
	/** Whether the Fleet plugin was on at the last look (null before the first). */
	private knowledgeOn: boolean | null = null;
	/** The fleets' comms, when asked for, and whether the Fleet plugin was on at the last look. */
	private readonly comms: CommsFollower | null = null;
	private commsOn = true;

	constructor(private opts: CloudServiceOptions) {
		this.pid = opts.pid ?? process.pid;
		this.now = opts.now ?? Date.now;
		this.fleet = opts.fleet ?? new FleetSync(opts.settings);
		this.knowledge = opts.knowledge
			? (opts.knowledge.store ??
				new KnowledgeStore(opts.settings.dir, opts.settings.keychain, this.now))
			: null;
		if (opts.comms) {
			this.comms = new CommsFollower({
				log: new CommsLog(path.join(opts.settings.dir, 'comms')),
				switchedOn: () => this.commsOn,
				snapshotCursor: (slug) => this.snapshotCursor(slug),
				say: (line) => opts.log(`Wheelhouse Cloud: ${line}`)
			});
		}
	}

	/** §6.14: the cursor of a fresh snapshot of a fleet's comms, to start its log again from. */
	private async snapshotCursor(slug: string): Promise<number | null> {
		const { settings } = await this.opts.settings.read();
		const found = settings.device ? await this.opts.settings.findKey() : null;
		if (!settings.device || !found) return null;
		const got = await fleetsCall(
			settings.device.gateway,
			settings.device.id,
			found.key,
			'GET',
			`/v1/fleets/${encodeURIComponent(slug)}/comms/snapshot`,
			undefined
		);
		const cursor = got.ok ? (got.value as { cursor?: unknown }).cursor : null;
		return typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor >= 0
			? cursor
			: null;
	}

	/** Fleet turned on again: its fleets' comms catch up. */
	private async followCommsSwitch(): Promise<void> {
		const switchedOn = this.opts.comms?.switchedOn;
		if (!this.comms || !switchedOn) return;
		const on = await switchedOn().catch(() => true);
		const was = this.commsOn;
		this.commsOn = on;
		if (on && !was) this.comms.resume();
	}

	/** Start watching the settings; resolves after the first look. */
	async start(): Promise<void> {
		if (this.timer) return;
		this.closed = false;
		this.timer = setInterval(() => void this.tick(), this.opts.pollMs ?? POLL_MS);
		this.timer.unref?.();
		await this.tick();
	}

	/** Close the socket and stop watching; the status says the connector stopped. */
	async stop(): Promise<void> {
		this.closed = true;
		if (this.timer) clearInterval(this.timer);
		this.timer = null;
		this.halt();
		await this.writing;
		await this.keeping;
		await this.registering;
		await this.comms?.settled();
	}

	get state(): ConnectorState | 'idle' {
		return this.connector?.state ?? 'idle';
	}

	private halt(): void {
		const c = this.connector;
		this.connector = null;
		this.running = null;
		c?.stop();
		if (this.status && this.status.pid === this.pid) {
			this.write({ ...this.status, state: 'stopped', reason: null, since: null });
		}
	}

	private write(s: CloudStatus): void {
		this.status = s;
		const next = { ...s, updatedAt: new Date(this.now()).toISOString() };
		this.writing = this.writing
			.then(() => this.opts.settings.writeStatus(next))
			.catch((e) =>
				this.opts.log(`Wheelhouse Cloud could not write its status: ${(e as Error).message}`)
			);
	}

	/** Another live process holds the device's socket. */
	private async heldElsewhere(deviceId: string): Promise<number | null> {
		const s = await this.opts.settings.readStatus();
		if (!s || s.pid === this.pid || s.deviceId !== deviceId || s.state === 'stopped') return null;
		// A live connector rewrites its status at least every minute or so (state changes, heartbeats);
		// an older one is from a process that is gone, whatever now has its pid.
		const fresh = this.now() - Date.parse(s.updatedAt) < HOLDER_FRESH_MS;
		return fresh && alive(s.pid) ? s.pid : null;
	}

	private async tick(): Promise<void> {
		if (this.ticking || this.closed) return;
		this.ticking = true;
		try {
			await this.look();
		} finally {
			this.ticking = false;
		}
	}

	private async look(): Promise<void> {
		const stamp = await this.opts.settings.stamp();
		const changed = stamp !== this.stamp;
		this.stamp = stamp;
		if (changed) this.halted = false;
		const { settings } = await this.opts.settings.read();
		this.enabled = settings.enabled && (settings.started || this.opts.startedOnly === false);
		if (!settings.device) await this.forgetKnowledge();
		await this.followFleetSwitch();
		await this.followCommsSwitch();
		const device = this.enabled ? settings.device : null;
		if (!device || this.halted) {
			if (this.connector) {
				if (!device) this.opts.log('Wheelhouse Cloud is stopped or not paired here; disconnected.');
				this.halt();
			}
			return;
		}
		const pins = JSON.stringify(device.pins);
		const same =
			this.running &&
			this.running.deviceId === device.id &&
			this.running.gateway === device.gateway &&
			this.running.reconnectAt === settings.reconnectAt &&
			this.running.sealed === !!device.sealedOrigin;
		if (same && this.connector) {
			await this.settlePins(this.connector, device);
			await this.passRefresh(this.connector);
			if (!this.running || this.running.pins === pins) return;
			// Changed some other way than a decision here: connect again trusting them.
			this.opts.log('Wheelhouse Cloud: the passkeys this machine trusts changed; reconnecting.');
		}
		if (this.connector) this.halt();
		const holder = await this.heldElsewhere(device.id);
		if (holder) {
			if (changed) {
				this.opts.log(
					`Wheelhouse Cloud is already connected by process ${holder}; leaving it to that one.`
				);
			}
			return;
		}
		const found = await this.opts.settings.findKey();
		if (this.closed) return;
		if (!found) {
			if (changed)
				this.opts.log(
					'Wheelhouse Cloud: this machine’s device key is missing. Pair it again: wheelhouse remote connect.'
				);
			return;
		}
		// The sessions seen before (newest first in the file), oldest first here.
		const before = await this.opts.settings.readStatus();
		if (this.closed) return;
		const seen = before?.deviceId === device.id ? [...before.sessions].reverse() : [];
		this.sessions = new Map(seen.map((s) => [s.id, s]));
		this.running = {
			deviceId: device.id,
			gateway: device.gateway,
			pins,
			reconnectAt: settings.reconnectAt,
			sealed: !!device.sealedOrigin
		};
		const base: CloudStatus = {
			pid: this.pid,
			state: 'connecting',
			reason: null,
			gateway: device.gateway,
			deviceId: device.id,
			since: null,
			lastSeen: null,
			updatedAt: '',
			sessions: [...this.sessions.values()].reverse()
		};
		this.status = base;
		const connector: Connector = new Connector({
			gateway: device.gateway,
			deviceId: device.id,
			key: found.key,
			version: this.opts.version,
			pins: device.pins,
			now: this.now,
			// Wheelhouse on a TV (lib/tv.ts): the grants TVs were given, kept across restarts.
			screens: {
				granted: readGrants(grantsFile(this.opts.settings.dir, device.id), this.now()),
				keep: (g) => writeGrants(grantsFile(this.opts.settings.dir, device.id), g)
			},
			sealedOrigin: device.sealedOrigin
				? new OriginCertificate({
						dir: originDir(this.opts.settings.dir, device.id),
						log: (line) => this.opts.log(`Wheelhouse Cloud: This machine ${line}`),
						now: this.now,
						...this.opts.origin
					})
				: null,
			targets: {
				appPort: this.opts.appPort,
				previewPorts: this.opts.previewPorts,
				reviews: this.opts.reviews,
				devAssets: this.opts.devAssets,
				enabled: () => this.enabled
			},
			events: {
				state: (state, reason) => {
					if (this.connector !== connector) return;
					const at = new Date(this.now()).toISOString();
					const was = this.status?.state;
					this.write({
						...this.status!,
						state,
						reason,
						notifies: connector.notifies ?? this.status!.notifies ?? null,
						since: state === 'online' ? at : null,
						lastSeen: state === 'online' ? at : this.status!.lastSeen
					});
					if (state === 'online' && was !== 'online') {
						this.opts.log(`Wheelhouse Cloud: connected to ${device.gateway} as ${device.name}.`);
					}
					if (state === 'stopped' && reason) {
						// It stays stopped, with its reason on record, until the settings change.
						this.halted = true;
						this.running = null;
						this.connector = null;
						this.opts.log(`Wheelhouse Cloud stopped: ${reason}`);
					}
				},
				seen: () => {
					if (this.connector !== connector || !this.status) return;
					const now = this.now();
					this.status.lastSeen = new Date(now).toISOString();
					if (now - this.lastSeenWrite >= SEEN_WRITE_MS) {
						this.lastSeenWrite = now;
						this.write(this.status);
					}
				},
				relayed: (r) => this.relayed(r),
				revoked: () => {
					void this.opts.settings.forget().catch(() => {});
				},
				proposed: async (p) => {
					let before: { ref: string; reason: 'replaced' | 'expired' } | null = null;
					await this.opts.settings.update((x) => {
						if (x.device?.id !== device.id) throw new Error('this machine is no longer paired');
						const was = x.device.pending;
						// The newest signed change replaces one still waiting, which counts as rejected.
						if (was && was.ref !== p.ref) {
							before = { ref: was.ref, reason: lapsed(was, this.now()) ? 'expired' : 'replaced' };
						}
						// A fresh id for every change, even one sent again under the same ref.
						x.device.pending = {
							...p,
							id: randomBytes(8).toString('hex'),
							requestedAt: new Date(this.now()).toISOString()
						};
					});
					const b = before as { ref: string; reason: 'replaced' | 'expired' } | null;
					if (b) connector.decide({ ref: b.ref, approved: false, reason: b.reason });
				},
				fleetChanged: (version) => {
					if (this.connector !== connector) return;
					void this.fleet
						.refresh({ version })
						.then((c) => {
							if (c?.error) this.opts.log(`Wheelhouse Cloud: fleet: ${c.error}`);
						})
						.catch((e: unknown) =>
							this.opts.log(
								`Wheelhouse Cloud: could not keep this ship's fleet: ${(e as Error).message}`
							)
						);
				},
				...(this.comms ? { comms: this.comms } : {}),
				...(this.knowledge
					? {
							knowledge: (msg) => this.keepKnowledge(connector, device, msg),
							knowledgeOffered: (offered) => {
								if (this.connector !== connector) return;
								void this.knowledgeOffered(device, offered);
							}
						}
					: {}),
				log: (line) => this.opts.log(`Wheelhouse Cloud: ${line}`)
			}
		});
		this.connector = connector;
		this.write(base);
		connector.start();
	}

	/**
	 * A `knowledge.access` set (§6.13), kept in place of the one before, one at
	 * a time; answered as soon as its tokens are kept, then registered.
	 */
	private keepKnowledge(
		connector: Connector,
		device: CloudDevice,
		msg: Record<string, unknown>
	): Promise<{ ok: true } | { ok: false; reason: string }> {
		const store = this.knowledge!;
		const kept = this.keeping.then(async () => {
			if (this.connector !== connector) {
				return { ok: false as const, reason: 'this connection is closing' };
			}
			const before = new Set((await store.read()).grants.map((g) => g.team.slug));
			const { stored, record } = await store.apply(msg, device);
			if (!stored.ok) {
				this.opts.log(
					`Wheelhouse Cloud: could not keep this ship’s knowledge access: ${stored.reason}`
				);
				return stored;
			}
			const now = record!.grants;
			const added = now.filter((g) => !before.has(g.team.slug));
			const gone = [...before].filter((s) => !now.some((g) => g.team.slug === s));
			for (const g of added)
				this.opts.log(
					`Wheelhouse Cloud: knowledge access to ${g.team.name} (docket-${g.team.slug}).`
				);
			for (const s of gone)
				this.opts.log(`Wheelhouse Cloud: knowledge access to ${s} was withdrawn.`);
			this.registerKnowledge();
			return stored;
		});
		this.keeping = kept.catch(() => {});
		return kept;
	}

	private async knowledgeOffered(device: CloudDevice, offered: boolean): Promise<void> {
		try {
			if (await this.knowledge!.offered(device, offered)) this.registerKnowledge();
		} catch (e) {
			this.opts.log(`Wheelhouse Cloud: could not note knowledge access: ${(e as Error).message}`);
		}
	}

	/** Fleet turned off or on again: its teams' servers go, or come back. */
	private async followFleetSwitch(): Promise<void> {
		const switchedOn = this.opts.knowledge?.switchedOn;
		if (!switchedOn || !this.knowledge) return;
		const on = await switchedOn().catch(() => true);
		const was = this.knowledgeOn;
		this.knowledgeOn = on;
		if (was !== null && was !== on) this.registerKnowledge();
		else if (was === null && !on) this.registerKnowledge();
	}

	/** Claude Code's servers made to match the teams kept now (none while Fleet is off). */
	private registerKnowledge(): void {
		const k = this.opts.knowledge;
		const store = this.knowledge;
		if (!k || !store) return;
		this.registering = this.registering
			.then(async () => {
				const r = await store.read();
				const on =
					this.knowledgeOn ?? (k.switchedOn ? await k.switchedOn().catch(() => true) : true);
				const result = await registerWithClaude(
					on ? r.grants : [],
					k.command,
					r.registration?.servers ?? [],
					k.registrar ?? { claude: which('claude', process.env.PATH) }
				);
				await store.update((x) => {
					x.registration = {
						at: new Date(this.now()).toISOString(),
						servers: result.servers,
						error: result.error
					};
				});
				if (result.error) this.opts.log(`Wheelhouse Cloud: ${result.error}`);
			})
			.catch((e: unknown) =>
				this.opts.log(
					`Wheelhouse Cloud: could not register the team’s knowledge with Claude Code: ${(e as Error).message}`
				)
			);
	}

	/** Unpaired: no team's knowledge stays, nor its servers. */
	private async forgetKnowledge(): Promise<void> {
		const store = this.knowledge;
		if (!store) return;
		const r = await store.read();
		if (!r.deviceId && !r.grants.length) {
			if (r.registration?.servers.length) this.registerKnowledge();
			return;
		}
		await store.clear();
		this.registerKnowledge();
	}

	/** A bridge asked for fresh tokens (it was refused with 401): ask the gateway, at most every 10 s. */
	private async passRefresh(connector: Connector): Promise<void> {
		if (!this.knowledge) return;
		const asked = await this.knowledge.refreshAsked();
		if (asked === null || asked === this.refreshHandled) return;
		if (this.now() - this.refreshSentAt < KNOWLEDGE_REFRESH_MS) return;
		if (!connector.refreshKnowledge()) return;
		this.refreshHandled = asked;
		this.refreshSentAt = this.now();
	}

	/**
	 * The pending change of pins: one past its hour lapses (as rejected), and a
	 * decision the captain made here, in this process or another, goes to the
	 * connector once, which applies it and tells the gateway.
	 */
	private async settlePins(connector: Connector, device: CloudDevice): Promise<void> {
		if (device.pending && lapsed(device.pending, this.now())) {
			// The decision this writes is handed over on the next look.
			await this.opts.settings.expirePins(device.pending.id, this.now());
			return;
		}
		const fresh = device.undelivered.filter((d) => !this.handed.has(decidedKey(d)));
		if (!fresh.length) return;
		const pins = JSON.stringify(device.pins);
		if (pins !== this.running!.pins && device.pins?.length) {
			connector.guard.repin(device.pins);
			this.running!.pins = pins;
		}
		for (const d of fresh) {
			this.handed.add(decidedKey(d));
			connector.decide({ ref: d.ref, approved: d.approved, reason: d.reason });
			this.opts.log(
				d.approved
					? `Wheelhouse Cloud: the new passkeys were approved here; this machine trusts them now.`
					: `Wheelhouse Cloud: the change of passkeys was ${d.reason ?? 'rejected'}; this machine trusts the same passkeys as before.`
			);
		}
		const sent = new Set(fresh.map(decidedKey));
		await this.opts.settings.update((x) => {
			if (x.device?.id !== device.id) return;
			x.device.undelivered = x.device.undelivered.filter((d) => !sent.has(decidedKey(d)));
		});
	}

	/** §6.4: a local log of each relay session, without paths, bodies or header values. */
	private relayed(r: RelayContext): void {
		const at = new Date(this.now()).toISOString();
		const had = this.sessions.get(r.sessionId);
		if (!had) {
			this.opts.log(
				`Wheelhouse Cloud: relay session ${r.sessionId.slice(0, 8)} opened by ${r.user.name || r.user.id}.`
			);
		}
		const s: RelaySession = had
			? { ...had, lastAt: at, requests: had.requests + 1 }
			: { id: r.sessionId, user: r.user.name || r.user.id, firstAt: at, lastAt: at, requests: 1 };
		this.sessions.delete(r.sessionId);
		this.sessions.set(r.sessionId, s);
		while (this.sessions.size > MAX_SESSIONS)
			this.sessions.delete(this.sessions.keys().next().value!);
		if (!this.status) return;
		this.status.sessions = [...this.sessions.values()].reverse();
		// A new session is written at once; counts ride along with the next write.
		if (!had) this.write(this.status);
	}
}
