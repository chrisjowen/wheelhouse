// Hosted machines (docs/hosted.md): the gateway's record of each one, kept in step with what the
// provisioner says its instance is doing. Also meters running time, stops an auto-stop machine
// nothing has used for IDLE_STOP (hibernating it when its instance can), holds each fleet to its
// monthly spend cap, and hands each machine its owner's GitHub credentials.
import crypto from 'node:crypto';
import { tokenTag, type Github } from '../github.js';
import { fingerprint, hostKeysMessage, machineSlug, parseMateList, parseSshKey, verify, type MateList, type PinnedPasskey } from '../protocol.js';
import { pinnable } from '../control/webauthn.js';
import type { AwsInstanceIdentityProof } from './aws-identity.js';
import { homeDrainReportMessage, isSafeDrainReport } from './lifecycle.js';
import type { HostedLimits } from '../config.js';
import type { DeviceLink, Hub } from '../relay/hub.js';
import { allows, fits, type EntitlementSet, type Reason } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import { HOSTED_SLOTS, HOUR, type Device, type HostedMachine, type HostedState, type SignedMateList, type Store, type User } from '../store.js';
import { DEFAULT_ANSWERS, parseAnswers, storedAnswers, type SetupAnswers } from './agents.js';
import { DEFAULT_REGION, dollars, IDLE_CPU, IDLE_STOP, INCLUDED_HOURS, isPlan, isSize, monthCost, monthEnd, monthOf, monthShare, monthStart, SIZES, type Crew, type Plan, type Size } from './catalog.js';
import type { StandIns } from './local.js';
import type { InstanceState, Provisioner } from './provisioner.js';

export interface HostedHooks {
	/** A machine's device is gone with it: end its sessions. */
	deviceGone?(deviceId: string): Promise<void>;
	/** Open worker endpoints tracked by the Fleetyard mate-link product layer. */
	openWorkerEndpoints?(machineId: string): number;
}

export interface NewMachine {
	name: string;
	size: Size;
	region: string;
	plan: Plan;
	crew: Crew;
	/** What its setup wizard starts with: the agent and who pays. */
	answers: SetupAnswers;
}

/** Who asks for a machine: its owner, through their own entitlements, or an operator for them. */
export interface CreateOptions {
	/** Reserved for it beforehand (a mate launch signs its first mate list for it). */
	id?: string;
	/** An operator may launch for an invited-plan owner, within that owner's quotas. */
	by?: 'operator';
}

/** Every fleet's machines measured against the gateway's limits (HostedLimits). */
export interface GatewayLoad extends HostedLimits {
	/** Machines running or on their way up. */
	running: number;
	/** US dollars this month so far, at the catalogue's prices. */
	spend: number;
	/** US dollars by the end of this month, if every machine there now stays. */
	due: number;
}

/** States the provisioner moves on its own; the page keeps polling while a machine is in one. */
export const MOVING: readonly HostedState[] = ['provisioning', 'starting', 'stopping', 'deleting'];

/** States a machine counts against the gateway's running-machine limit in. */
const UP: readonly HostedState[] = ['provisioning', 'starting', 'running'];

/** One fleet's hosted machines this month against its monthly spend cap (docs/hosted.md, "Monthly spend cap"). */
export interface FleetSpend {
	/** Cents this month so far, at the catalogue's prices, counting machines deleted this month. */
	spent: number;
	/** Cents; null for no cap. */
	cap: number | null;
}

/** Why a machine feature is off when the fleet doesn't hold it at all, so its zero limits cap nothing. */
const NOT_HELD: readonly Reason[] = ['not_on_this_gateway', 'suspended', 'not_in_plan'];

/**
 * What a fleet's hosted machines may cost together this month, in cents: the lowest cap of the
 * machine features it holds, on or by invite; null for no cap.
 */
export function spendCap(ent: EntitlementSet): number | null {
	let cap: number | null = null;
	for (const { reason, limits } of [ent.cloud_firstmate, ent.cloud_second_mates]) {
		if ((reason && NOT_HELD.includes(reason)) || limits.monthly_spend === null) continue;
		cap = cap === null ? limits.monthly_spend : Math.min(cap, limits.monthly_spend);
	}
	return cap;
}

/** Whole cents, from dollars. */
const cents = (usd: number) => Math.round(usd * 100);

/** Cents as the pages show money. */
export const centsWords = (n: number) => dollars(n / 100);

/** Running hours in `now`'s month, counting the current run. */
function runHours(m: HostedMachine, now: number): number {
	let ms = m.meter_month === monthOf(now) ? m.meter_ms : 0;
	if (m.running_since) ms += Math.max(0, now - Math.max(m.running_since, monthStart(now)));
	return ms / 3_600_000;
}

/** When a machine stopped costing anything: deleted, or failed, as a failed one has no instance; null while it exists. */
const goneAt = (m: HostedMachine) => m.deleted_at ?? (m.state === 'failed' ? m.state_at : null);

/** Dollars a machine made at `now` would cost by the end of the month. */
const newMachineCost = (m: { size: Size; plan: Plan }, now: number) => SIZES[m.size].monthly[m.plan] * monthShare(now, null, now, monthEnd(now));

/** How long after launch an instance the provider doesn't list yet is taken as still appearing, not gone. */
const LAUNCH_GRACE = 10 * 60_000;
/** How long after a start or stop the provider may still report the state before it. */
const CATCH_UP = 60_000;

export class HostedError extends Error {}

/**
 * Why a customer can't launch a hosted machine: a cloud Firstmate and cloud second mates are coming
 * soon, so only a fleet the operator switches them on for (today's admins) has them.
 */
export const HOSTED_SOON = 'Hosted machines are coming soon.';
/** A machine feature the fleet's plan has only by invite, or not at all: coming soon to it. */
export const SOON_REASONS: readonly Reason[] = ['invite_only', 'not_in_plan'];

/** The entitlement a machine with this crew is launched under. */
export const crewFeature = (crew: string) => (crew === 'room' ? 'cloud_second_mates' : 'cloud_firstmate');

/** An AWS instance keeps the type it was launched with, so only other provisioners' machines change size. */
export const resizable = (m: HostedMachine) => m.provisioner !== 'aws';

/** Unpaired while its provisioning token still works: stopped now, it could never pair, so it can't stop. */
export const pairing = (m: HostedMachine, now = Date.now()) => !m.device_id && !m.token_used_at && !!m.token_expires_at && m.token_expires_at > now;

/** Why a machine whose token ran out before it paired is failed. */
export const NEVER_PAIRED = 'failed to pair';

/** How long a machine has to sign its tools in with GitHub credentials, or out again (protocol.md §6.7). */
const GITHUB_STORE_MS = 90_000;
const GITHUB_FORGET_MS = 15_000;
/** How soon a machine that couldn't take its credentials is tried again. */
const GITHUB_RETRY_MS = 2 * 60_000;
const IDLE_REFUSED_AUDIT_MS = 60 * 60_000;
/**
 * How long a machine stays hibernated before the sweep wakes it: EC2 doesn't support keeping an
 * instance hibernated for more than 60 days. Woken, it hibernates again once it has been idle.
 */
export const HIBERNATE_REFRESH = 50 * 24 * HOUR;

/** How long a machine has to write its owner's mate keys (protocol.md §6.8). */
const SSH_STORE_MS = 30_000;

/** A machine's SSH host keys as its connector last reported them. */
export function hostKeys(m: HostedMachine): string[] {
	try {
		const v = JSON.parse(m.ssh_host_keys ?? '[]');
		return Array.isArray(v) ? v.filter((k): k is string => typeof k === 'string') : [];
	} catch {
		return [];
	}
}

/** Whether a machine holds its owner's GitHub credentials, for its page. */
export type GithubOnMachine = 'signed-in' | 'waiting' | 'failed' | 'none' | 'unsupported';

export class Hosted {
	private sweeping = false;
	/** Deliveries of GitHub credentials in flight, by machine (`again`: asked for another pass), and when one last failed. */
	private delivering = new Map<string, { again: boolean; done: Promise<void> }>();
	private githubFailed = new Map<string, { at: number; reason: string }>();
	/** When each machine's refused idle or spend-cap stop was last audited, so it is audited at most hourly. */
	private idleRefusedAt = new Map<string, number>();
	/** Deliveries of mate keys, chained per machine so the last one sent is the latest list. */
	private sshDelivering = new Map<string, Promise<void>>();
	/** What each machine link did with the list it was handed last: took it, letting these computers in, or refused it. */
	private sshReady = new WeakMap<DeviceLink, { version: number; computers: Set<string> } | { version: number; refused: string }>();
	/** Each fleet's own monthly cap on what was launched for it (src/cloud-policy.ts), for the spend sweep. */
	policyCaps?: () => Promise<{ orgId: string; capCents: number }[]>;

	constructor(
		private store: Store,
		private hub: Hub,
		readonly provisioner: Provisioner | undefined,
		private entitlements: Entitlements,
		private standIns?: StandIns,
		private hooks: HostedHooks = {},
		private github?: Github,
		readonly region = DEFAULT_REGION,
		readonly limits: HostedLimits = {}
	) {}

	get enabled(): boolean {
		return !!this.provisioner;
	}

	/**
	 * Whether this user may launch a hosted machine for themselves, with this crew or any: their fleet
	 * is entitled to it (on beta, by invite only, on every provisioner: the admins).
	 */
	async canCreate(user: User, crew?: Crew): Promise<boolean> {
		if (!this.provisioner) return false;
		const ent = await this.entitlements.personal(user.id);
		return crew ? ent[crewFeature(crew)].on : ent.cloud_firstmate.on || ent.cloud_second_mates.on;
	}

	private get now() {
		return this.store.now();
	}

	/** Checks a request for a new machine; returns what is wrong with it, if anything. */
	static check(input: Record<string, unknown>, region = DEFAULT_REGION): NewMachine | string {
		const name = String(input.name ?? '').trim().slice(0, 40);
		if (!/^[A-Za-z0-9][A-Za-z0-9 ._-]*$/.test(name)) return 'Give the machine a name: letters, digits, spaces, dots, dashes.';
		if (!isSize(input.size)) return 'Pick a size.';
		if (input.region !== region) return 'Pick a region that is open.';
		if (!isPlan(input.plan)) return 'Pick how it keeps running.';
		const crew = input.crew === 'room' ? 'room' : 'first';
		// The launch page asks for the agent and who pays. A request without them still gets setup
		// answers, so the machine's Wheelhouse always runs its cloud setup.
		let answers: SetupAnswers = DEFAULT_ANSWERS;
		if (input.agent !== undefined) {
			const a = parseAnswers(input.agent, input.pay);
			if (typeof a === 'string') return a;
			answers = a;
		}
		return { name, size: input.size, region: input.region, plan: input.plan, crew, answers };
	}

	/**
	 * Every fleet's machines against the gateway's limits: those up now, and what this month's cost
	 * so far and will by its end, counting machines deleted this month.
	 */
	async load(now = this.now): Promise<GatewayLoad> {
		const rows = await this.store.listHostedBilledSince(monthStart(now));
		return {
			...this.limits,
			running: rows.filter((m) => UP.includes(m.state)).length,
			spend: rows.reduce((sum, m) => sum + this.usage(m, now).cost, 0),
			due: rows.reduce((sum, m) => sum + this.cost(m, now, monthEnd(now)), 0)
		};
	}

	/**
	 * The operator's circuit breaker, before any fleet's own rules: refuses a machine starting or, with
	 * `adding`, a new one, once every fleet's together would pass the gateway's limits.
	 */
	private async breaker(user: string, adding?: { size: Size; plan: Plan }): Promise<void> {
		const { maxMachines, monthlyBudget } = this.limits;
		if (maxMachines === undefined && monthlyBudget === undefined) return;
		const now = this.now;
		const load = await this.load(now);
		const full = maxMachines !== undefined && load.running >= maxMachines;
		const spent = monthlyBudget !== undefined && (load.spend >= monthlyBudget || (!!adding && load.due + newMachineCost(adding, now) > monthlyBudget));
		if (!full && !spent) return;
		await this.store.audit('hosted.gateway_limit', { userId: user, detail: { limit: full ? 'machines' : 'budget', running: load.running, spend: load.spend } });
		throw new HostedError('Hosted machines are paused on this gateway for now: it has reached its limit. Try again later.');
	}

	/** One fleet's hosted machines this month against its monthly spend cap. */
	async fleetSpend(orgId: string, now = this.now): Promise<FleetSpend> {
		const [rows, ent] = await Promise.all([this.store.listFleetHostedBilledSince(orgId, monthStart(now)), this.entitlements.of(orgId)]);
		return { spent: this.spentOn(rows, now), cap: spendCap(ent) };
	}

	/** What the machines launched for a fleet from Wheelhouse spent this month, in cents, whoever's they are. */
	async launchedSpend(orgId: string, now = this.now): Promise<number> {
		return this.spentOn(await this.store.listLaunchedForBilledSince(orgId, monthStart(now)), now);
	}

	private spentOn(rows: HostedMachine[], now: number): number {
		return cents(rows.reduce((sum, m) => sum + this.usage(m, now).cost, 0));
	}

	/** The fleet a machine is billed to. */
	private async fleetOf(m: HostedMachine): Promise<string> {
		return m.org_id ?? (await this.store.personalOrg(m.user_id)).id;
	}

	/**
	 * The fleet's monthly spend cap, after its other rules: refuses what `adding` cents more by the end
	 * of this month would take past the cap, counting every machine already there to the end of it too,
	 * or, with nothing given, a machine starting once the fleet is past it.
	 */
	private async spendLimit(orgId: string, user: string, action: 'create' | 'start' | 'resize' | 'plan', adding?: number): Promise<void> {
		if (adding !== undefined && adding <= 0) return;
		const now = this.now;
		const [rows, ent] = await Promise.all([this.store.listFleetHostedBilledSince(orgId, monthStart(now)), this.entitlements.of(orgId)]);
		const cap = spendCap(ent);
		if (cap === null) return;
		const spent = this.spentOn(rows, now);
		if (adding === undefined) {
			if (spent <= cap) return;
			await this.store.audit('hosted.spend_limit', { userId: user, detail: { action, spent, cap } });
			throw new HostedError(`This fleet has passed its monthly spend cap of ${centsWords(cap)}, so its machines stay stopped until next month or until the cap goes up.`);
		}
		const due = cents(rows.reduce((sum, m) => sum + this.cost(m, now, monthEnd(now)), 0));
		if (due + adding <= cap) return;
		await this.store.audit('hosted.spend_limit', { userId: user, detail: { action, spent, due, cap, adding } });
		throw new HostedError(
			`That would take this fleet past its monthly spend cap: its machines come to ${centsWords(due)} of ${centsWords(cap)} by the end of this month, and it adds ${centsWords(adding)}.`
		);
	}

	/** What a change to a machine would add to this month's cost by its end, in cents (less than zero for a saving). */
	private costChange(m: HostedMachine, change: { size?: Size; plan?: Plan }): number {
		const now = this.now;
		return cents(this.cost(m, now, monthEnd(now), change)) - cents(this.cost(m, now, monthEnd(now)));
	}

	/** Creates a machine for its owner: by default only one their own entitlements let them launch. */
	async create(user: User, m: NewMachine, requestId: string = crypto.randomUUID(), { id, by }: CreateOptions = {}): Promise<HostedMachine> {
		const provisioner = this.provisioner;
		if (!provisioner) throw new HostedError('Hosted machines are not available on this gateway.');
		if (!/^[0-9a-f-]{36}$/.test(requestId)) throw new HostedError('The launch request id is invalid.');
		const prior = await this.store.getHostedByCreateRequest(user.id, requestId);
		if (prior) {
			if (prior.name !== m.name || prior.size !== m.size || prior.region !== m.region || prior.plan !== m.plan || prior.crew !== m.crew || prior.agent !== m.answers.agent || prior.auth !== m.answers.auth || prior.provider !== m.answers.provider) {
				throw new HostedError('This launch id was already used for a different request.');
			}
			return prior;
		}
		await this.breaker(user.id, m);
		if (m.region !== this.region) throw new HostedError('Pick a region that is open.');
		// The owner's quotas, whether or not they could launch it themselves: an operator may make one for them.
		const { on, reason, limits } = (await this.entitlements.personal(user.id))[crewFeature(m.crew)];
		if (!on && !(reason === 'invite_only' && by === 'operator')) {
			throw new HostedError(reason && SOON_REASONS.includes(reason) ? HOSTED_SOON : 'That size, region or way of running isn’t included for this fleet.');
		}
		if (!allows(limits.sizes, m.size) || !allows(limits.regions, m.region) || !allows(limits.run_modes, m.plan)) {
			throw new HostedError('That size, region or way of running isn’t included for this fleet.');
		}
		if (!fits(limits.hosted_machines, await this.store.countHosted(user.id))) throw new HostedError(`You can have up to ${limits.hosted_machines} hosted machines. Delete one first.`);
		// A new machine counts what it would cost from now to the end of the month.
		await this.spendLimit((await this.store.personalOrg(user.id)).id, user.id, 'create', cents(newMachineCost(m, this.now)));
		const mine = await this.store.listHosted(user.id);
		if (mine.some((h) => h.name.toLowerCase() === m.name.toLowerCase())) {
			throw new HostedError(`You already have a machine called ${m.name}.`);
		}
		// Its SSH alias, fy-<slug>, has to name it alone (protocol.md §6.10).
		const twin = mine.find((h) => machineSlug(h.name) === machineSlug(m.name));
		if (twin) throw new HostedError(`${m.name} would share the SSH name fy-${machineSlug(m.name)} with ${twin.name}. Pick another name.`);
		// It trusts its owner's passkeys from first boot (protocol.md §6.6): a session only they signed.
		const pins = await this.ownerPins(user.id);
		if (!pins.length) throw new HostedError('Your account has no passkey a machine can check. Add one on Account first.');
		const slotLimit = this.entitlements.deploymentMode === 'managed'
			? Math.min(HOSTED_SLOTS, limits.hosted_machines ?? HOSTED_SLOTS)
			: limits.hosted_machines;
		if ((await this.store.reserveHostedSlot(user.id, requestId, slotLimit)) === undefined) {
			throw new HostedError(slotLimit === null ? 'Machine launches are busy. Try again.' : `You can have up to ${slotLimit} hosted machines. Delete one first.`);
		}
		const { answers, ...fields } = m;
		let row: HostedMachine;
		try {
			row = await this.store.createHosted({ ...(id ? { id } : {}), user_id: user.id, provisioner: provisioner.kind, create_request_id: requestId, ...fields, ...answers });
		} catch (error) {
			const duplicate = await this.store.getHostedByCreateRequest(user.id, requestId);
			if (duplicate) return duplicate;
			await this.store.releaseHostedReservation(user.id, requestId);
			throw error;
		}
		const token = await this.store.newProvisionToken(row.id);
		try {
			const instanceId = await provisioner.create({ machineId: row.id, userId: user.id, name: m.name, size: m.size, region: m.region, crew: m.crew, token, answers, pins }, requestId);
			return (await this.store.updateHosted(row.id, { instance_id: instanceId, pins: JSON.stringify(pins.map((p) => p.id)) }))!;
		} catch (err) {
			console.error(`hosted: creating machine ${row.id} failed:`, (err as Error).message);
			await this.store.updateHosted(row.id, { state: 'failed', state_at: this.now, stop_reason: 'it could not be created' });
			await this.store.audit('hosted.failed', { userId: user.id, detail: { machine: m.name, size: m.size } });
			throw new HostedError('The machine could not be created. Try again in a little while; if it keeps failing, tell an admin.');
		}
	}

	/** The passkeys a new machine of this user's pins (protocol.md §2.1): every one of theirs it can check. */
	/** Verifies an AWS instance identity before its token or passkey pins can be accepted. */
	async provision(token: string, k: { publicKey: string; platform: string; agentVersion: string }, proof?: AwsInstanceIdentityProof): Promise<{ machine: HostedMachine; device: Device } | { pendingTrust: string; trustMode: 'provider' | 'fingerprint-fallback'; instanceId: string } | undefined> {
		const machine = await this.store.getHostedByProvisionToken(token);
		if (!machine) return undefined;
		if (machine.provisioner === 'aws') {
			if (!machine.instance_id) return undefined;
			const provisioner = this.provisionerFor(machine);
			// A valid AWS identity plus this one-time token automatically trusts the device.
			// Unverifiable identities still require the explicit fingerprint ceremony.
			const providerVerified = !!(proof && provisioner?.verifyIdentity?.(proof, machine.instance_id));
			const staged = await this.store.stageHostedDeviceKey(machine.id, token, k.publicKey, providerVerified);
			if (!staged) return undefined;
			const keyFingerprint = fingerprint(k.publicKey);
			if (staged.trusted_device_fingerprint !== keyFingerprint || staged.pending_device_key !== k.publicKey || !staged.trusted_device_at) {
				return {
					pendingTrust: keyFingerprint,
					trustMode: staged.pending_trust_mode ?? 'fingerprint-fallback',
					instanceId: machine.instance_id
				};
			}
		}
		return this.store.provisionHostedMachine(token, k);
	}

	/** Confirms only the exact key fingerprint, requiring explicit fallback consent when AWS proof failed. */
	async confirmProvisioningKey(machine: HostedMachine, expectedFingerprint: string, adminId: string, fingerprintFallbackConfirmed = false): Promise<boolean> {
		if (!machine.pending_device_key || (!machine.provider_identity_at && machine.pending_trust_mode !== 'fingerprint-fallback')) return false;
		if (machine.pending_trust_mode === 'fingerprint-fallback' && !fingerprintFallbackConfirmed) return false;
		const actual = fingerprint(machine.pending_device_key);
		if (actual !== expectedFingerprint) return false;
		return !!(await this.store.confirmHostedDeviceKey(machine.id, machine.pending_device_key, actual, adminId));
	}

	async ownerPins(userId: string): Promise<PinnedPasskey[]> {
		return (await this.store.listPasskeys(userId)).map(pinnable).filter((p): p is PinnedPasskey => !!p);
	}

	/** The provisioner a machine was made with, if this gateway still has it. */
	private provisionerFor(m: HostedMachine): Provisioner | undefined {
		return this.provisioner?.kind === m.provisioner ? this.provisioner : undefined;
	}

	/** Starts a stopped machine, unless the gateway is at its limits or its fleet past its spend cap. */
	async start(m: HostedMachine): Promise<HostedMachine> {
		if (this.provisionerFor(m) && m.instance_id && m.state === 'stopped') {
			await this.breaker(m.user_id);
			await this.spendLimit(await this.fleetOf(m), m.user_id, 'start');
		}
		return this.boot(m);
	}

	private async boot(m: HostedMachine): Promise<HostedMachine> {
		const p = this.provisionerFor(m);
		if (!p || !m.instance_id || m.state !== 'stopped') return m;
		const claimed = await this.store.updateHosted(m.id, { state: 'starting', state_at: this.now, stop_reason: null, drain_verified_at: null }, m.state);
		if (!claimed) return (await this.store.getHosted(m.id)) ?? m;
		await p.start(m.instance_id);
		return claimed;
	}

	/**
	 * Stops a machine. An idle stop, or one at its fleet's spend cap, hibernates it when its instance
	 * can: its memory goes to its disk, so its tmux sessions, workers and their worktrees carry on when
	 * it wakes. Otherwise (Stop by hand, an instance launched without hibernation, or one EC2 wouldn't
	 * hibernate) it is a plain stop, which ends its processes and so first needs a clean drain.
	 */
	async stop(m: HostedMachine, reason: 'user' | 'idle' | 'cap'): Promise<HostedMachine> {
		const p = this.provisionerFor(m);
		const instanceId = m.instance_id;
		if (!p || !instanceId || !['running', 'starting', 'provisioning'].includes(m.state)) return m;
		if (pairing(m, this.now)) throw new HostedError('It can stop once it has paired: stopped before then, it never would. Delete it instead.');
		if (reason !== 'user' && m.state === 'running' && p.hibernate && (await p.canHibernate?.(instanceId))) {
			const hibernated = await this.hibernate(m, p, instanceId, reason);
			if (hibernated) return hibernated;
			m = (await this.store.getHosted(m.id)) ?? m;
		}
		await this.requireDrained(m);
		const claimed = await this.store.updateHosted(m.id, { state: 'stopping', state_at: this.now, stop_reason: reason, ...this.closeMeter(m) }, m.state);
		if (!claimed) return (await this.store.getHosted(m.id)) ?? m;
		await p.stop(instanceId);
		return claimed;
	}

	/**
	 * Hibernates a machine, or returns undefined, with its record put back as it was, when EC2 won't.
	 * Nothing is lost to a hibernation, so it needs no drain receipt. An idle one still waits while a
	 * mate reports work in flight or a worker endpoint is open, since a paused timer or socket can
	 * still fail a job that resumes; one at its fleet's spend cap doesn't, as the cap is a hard stop.
	 */
	private async hibernate(m: HostedMachine, p: Provisioner, instanceId: string, reason: 'idle' | 'cap'): Promise<HostedMachine | undefined> {
		const blocked = reason === 'idle' ? this.drainBlocker(m) : undefined;
		if (blocked) throw new HostedError(blocked);
		const claimed = await this.store.updateHosted(m.id, { state: 'stopping', state_at: this.now, stop_reason: reason, hibernated_at: this.now, ...this.closeMeter(m) }, m.state);
		if (!claimed) return (await this.store.getHosted(m.id)) ?? m;
		try {
			await p.hibernate!(instanceId);
			return claimed;
		} catch (err) {
			console.error(`hosted: hibernating machine ${m.id} failed, falling back to a plain stop:`, (err as Error).message);
			const { state, state_at, stop_reason, hibernated_at, running_since, meter_month, meter_ms } = m;
			const restored = await this.store.updateHosted(m.id, { state, state_at, stop_reason, hibernated_at, running_since, meter_month, meter_ms }, 'stopping');
			if (restored) return undefined;
			const fresh = await this.store.getHosted(m.id);
			return fresh?.state === 'running' ? undefined : (fresh ?? m);
		}
	}

	async remove(m: HostedMachine): Promise<HostedMachine> {
		if (m.state === 'deleting' || m.state === 'deleted') return m;
		await this.requireDrained(m);
		const p = this.provisionerFor(m);
		const fields = { state_at: this.now, ...this.closeMeter(m) };
		const claimed = await this.store.updateHosted(m.id, { state: 'deleting', ...fields }, m.state);
		if (!claimed) return (await this.store.getHosted(m.id)) ?? m;
		await this.forgetGithub(claimed);
		if (p && m.instance_id) {
			await p.destroy(m.instance_id);
			return claimed;
		}
		// Nothing was ever started, or its provisioner is gone: there is nothing left to delete.
		return this.deleteNow(claimed);
	}

	// ---- GitHub credentials (hosted.md, "GitHub on the machine") ----

	/** The owner's GitHub credentials as the gateway keeps them, if it has any it can read. */
	private async credentials(userId: string): Promise<{ token: string; login: string; id: number; name: string; sealed: string } | undefined> {
		if (!this.github) return undefined;
		const sealed = await this.store.githubToken(userId);
		const token = this.github.open(sealed);
		const user = await this.store.getUser(userId);
		if (!token || !sealed || !user?.github_id || !user.github_login) return undefined;
		return { token, sealed, login: user.github_login, id: user.github_id, name: user.name };
	}

	/**
	 * Hands a running machine its owner's current GitHub token over its connector's link, unless it
	 * already holds it, then any newer one the owner signed in with meanwhile. Called when its
	 * connector comes online (it was made, or woke) and when the owner signs in again with a new
	 * token. Never through user data, and the token is never logged.
	 */
	deliverGithub(m: HostedMachine): Promise<void> {
		const running = this.delivering.get(m.id);
		if (running) {
			running.again = true;
			return running.done;
		}
		const run = { again: false, done: Promise.resolve() };
		this.delivering.set(m.id, run);
		run.done = this.deliverUntilCurrent(m, run);
		return run.done;
	}

	/** Passes until no other was asked for; leaves the in-flight map with no await after the last check. */
	private async deliverUntilCurrent(m: HostedMachine, run: { again: boolean }): Promise<void> {
		try {
			for (;;) {
				await this.deliver(m, run);
				if (!run.again) return;
				run.again = false;
				const fresh = await this.store.getHosted(m.id);
				if (!fresh) return;
				m = fresh;
			}
		} finally {
			this.delivering.delete(m.id);
		}
	}

	/** One pass: sends the owner's current token unless the machine holds it, and records how it went. */
	private async deliver(m: HostedMachine, run: { again: boolean }): Promise<void> {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		if (!link?.features.includes('github') || m.state === 'deleting' || m.state === 'deleted') return;
		const creds = await this.credentials(m.user_id);
		if (!creds) return;
		const tag = tokenTag(creds.token);
		if (m.github_sent === tag) return;
		const reply = await link.request(
			{ t: 'github.token', ref: crypto.randomUUID(), token: creds.token, login: creds.login, id: creds.id, name: creds.name },
			'github.stored',
			GITHUB_STORE_MS
		);
		const detail = { machine: m.name, login: creds.login };
		if (reply?.ok === true) {
			this.githubFailed.delete(m.id);
			await this.store.updateHosted(m.id, { github_sent: tag });
			await this.store.audit('hosted.github_signed_in', { userId: m.user_id, deviceId: m.device_id, detail });
			return;
		}
		const current = await this.credentials(m.user_id);
		if (current && tokenTag(current.token) !== tag) {
			run.again = true;
			return;
		}
		const reason = typeof reply?.reason === 'string' && reply.reason ? reply.reason.slice(0, 200) : 'no answer';
		this.githubFailed.set(m.id, { at: this.now, reason });
		await this.store.audit('hosted.github_failed', { userId: m.user_id, deviceId: m.device_id, detail: { ...detail, reason } });
	}

	/** Whether the gateway holds a GitHub token for this user that it can hand to their machines. */
	async hasGithub(userId: string): Promise<boolean> {
		return !!(await this.credentials(userId));
	}

	/** A device's connector came online: if it is a hosted machine's, hand it its GitHub credentials and mate keys. */
	async deviceOnline(deviceId: string): Promise<void> {
		const m = await this.store.getHostedByDevice(deviceId);
		if (m) await Promise.all([this.deliverGithub(m), this.deliverSsh(m)]);
	}

	// ---- mate lists (protocol.md §6.8) ----

	/**
	 * Hands a running machine its owner's latest passkey-signed mate list over its connector's link
	 * (`mates.update`), with the computers removed since it was signed (`forget`), which is all the
	 * gateway can say on its own: the machine takes a list only when a passkey it pinned signed it, so
	 * the gateway can take computers away but never add one. Keeps the SSH host keys the connector
	 * answers with. Passes for one machine run one after another, each sending the list as it is then.
	 */
	deliverSsh(m: HostedMachine): Promise<void> {
		const next = (this.sshDelivering.get(m.id) ?? Promise.resolve()).then(() => this.sendSsh(m.id)).catch((err) => {
			console.error(`hosted: mate list for ${m.id}:`, (err as Error).message);
		});
		this.sshDelivering.set(m.id, next);
		void next.then(() => {
			if (this.sshDelivering.get(m.id) === next) this.sshDelivering.delete(m.id);
		});
		return next;
	}

	/** A machine's signed list, and the computers in it that may no longer come in: their key is no longer live. */
	async mateList(m: HostedMachine): Promise<{ signed: SignedMateList; list: MateList; forget: string[] } | undefined> {
		const signed = await this.store.getMateList(m.id);
		const list = signed && parseMateList(signed.content);
		if (!signed || !list) return undefined;
		const live = new Set((await this.store.listSshKeys(m.user_id)).map((k) => `${k.device_id} ${k.public_key}`));
		return { signed, list, forget: list.computers.filter((c) => !live.has(`${c.id} ${c.ssh}`)).map((c) => c.id) };
	}

	private async sendSsh(id: string): Promise<void> {
		const m = await this.store.getHosted(id);
		const link = m?.device_id ? this.hub.link(m.device_id) : undefined;
		if (!m || !link?.features.includes('ssh') || m.state === 'deleting' || m.state === 'deleted') return;
		const mates = await this.mateList(m);
		if (!mates) return;
		const reply = await link.request(
			{ t: 'mates.update', ref: crypto.randomUUID(), content: mates.signed.content, assertion: JSON.parse(mates.signed.assertion), forget: mates.forget },
			'mates.updated',
			SSH_STORE_MS
		);
		if (!reply) {
			this.sshReady.delete(link);
			return;
		}
		if (reply.ok !== true) {
			const reason = typeof reply.reason === 'string' && reply.reason ? reply.reason.slice(0, 200) : 'no reason given';
			this.sshReady.set(link, { version: mates.list.version, refused: reason });
			await this.store.audit('hosted.mates_refused', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name, version: mates.list.version, reason } });
			return;
		}
		const host = Array.isArray(reply.hostKeys) ? reply.hostKeys.slice(0, 8).map(parseSshKey).filter((k): k is string => !!k) : [];
		const json = JSON.stringify(host);
		// Kept only when the machine's own device key signed exactly these: what a computer checks before trusting them.
		const sig = typeof reply.hostKeysSig === 'string' && verify(link.device.public_key, hostKeysMessage(m.id, host), reply.hostKeysSig) ? reply.hostKeysSig : null;
		if (json !== (m.ssh_host_keys ?? '[]') || sig !== m.ssh_host_keys_sig) await this.store.updateHosted(m.id, { ssh_host_keys: json, ssh_host_keys_sig: sig });
		const forgotten = new Set(mates.forget);
		this.sshReady.set(link, { version: mates.list.version, computers: new Set(mates.list.computers.filter((c) => !forgotten.has(c.id)).map((c) => c.id)) });
	}

	/** Whether the machine's connector, as it is connected now, lets this computer in: it took the latest list, which names it. */
	sshKeysReady(m: HostedMachine, computerId: string, version: number | undefined): boolean {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		const ready = link && this.sshReady.get(link);
		return !!ready && 'computers' in ready && ready.version === version && ready.computers.has(computerId);
	}

	/** Why the machine's connector, as connected now, refused the owner's latest list (`version`), if it did. */
	sshRefusal(m: HostedMachine, version: number | undefined): string | undefined {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		const ready = link && this.sshReady.get(link);
		return ready && 'refused' in ready && ready.version === version ? ready.refused : undefined;
	}

	/**
	 * The credential ids of the passkeys a machine pinned: as its connector reports them now, or as
	 * it last did (or was made with) while it is offline; undefined when the gateway never knew.
	 */
	machinePins(m: HostedMachine): string[] | undefined {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		if (link) return link.pins;
		try {
			const v = JSON.parse(m.pins ?? 'null');
			return Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : undefined;
		} catch {
			return undefined;
		}
	}

	/** The owner's mate keys changed (one replaced, or a computer removed): hand each of their machines that is up its list again. */
	async sshKeysChanged(userId: string): Promise<void> {
		await Promise.all((await this.store.listHosted(userId)).map((m) => this.deliverSsh(m)));
	}

	/** The owner signed in with a new token: hand it to each of their machines that is up. */
	async githubChanged(userId: string): Promise<void> {
		for (const m of await this.store.listHosted(userId)) await this.deliverGithub(m);
	}

	/** Whether a machine holds its owner's GitHub credentials, and if not, why. */
	async githubOn(m: HostedMachine): Promise<{ state: GithubOnMachine; reason?: string }> {
		if (this.githubFailed.has(m.id)) return { state: 'failed', reason: this.githubFailed.get(m.id)!.reason };
		const creds = await this.credentials(m.user_id);
		if (!creds) return { state: 'none' };
		if (m.github_sent === tokenTag(creds.token)) return { state: 'signed-in' };
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		if (link && !link.features.includes('github')) return { state: 'unsupported' };
		return { state: 'waiting' };
	}

	/**
	 * A machine about to be deleted signs its tools out of GitHub, if it is up. Its disk goes with it
	 * either way. All of a user's machines share one token (GitHub gives one per sign-in), and a
	 * stopped one gets it when it wakes, so the token itself is revoked once the user has no other
	 * machine; their next launch asks GitHub for a new one.
	 */
	private async forgetGithub(m: HostedMachine) {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		if (link?.features.includes('github') && m.github_sent) {
			await link.request({ t: 'github.forget', ref: crypto.randomUUID() }, 'github.forgotten', GITHUB_FORGET_MS);
		}
		await this.releaseGithub(m);
	}

	/**
	 * The user's token is revoked at GitHub and forgotten once they have no other machine. Also when a
	 * machine is found gone without being deleted here (terminated at the provider), so no token is
	 * left behind for a machine that no longer exists.
	 */
	private async releaseGithub(m: HostedMachine) {
		this.githubFailed.delete(m.id);
		if (!this.github) return;
		const others = (await this.store.listHosted(m.user_id)).filter((h) => h.id !== m.id && !['deleting', 'failed'].includes(h.state));
		const creds = others.length ? undefined : await this.credentials(m.user_id);
		if (!creds) return;
		const revoked = await this.github.revoke(creds.token);
		await this.store.forgetGithubToken(m.user_id, creds.sealed);
		await this.store.audit(revoked ? 'account.github_token_revoked' : 'account.github_token_revoke_failed', { userId: m.user_id, detail: { machine: m.name, login: creds.login } });
	}

	/** The link of a reachable machine whose connector can sign a full drain receipt. */
	private lifecycleLink(m: HostedMachine) {
		const link = m.device_id && this.isReachable(m) ? this.hub.link(m.device_id) : undefined;
		return link?.features.includes('home-lifecycle') ? link : undefined;
	}

	/**
	 * Why a stop or delete must wait, if it must: a mate its connector reports working, or, on a
	 * reachable connector that can sign a drain receipt, a missing work report or an open worker endpoint.
	 */
	drainBlocker(m: HostedMachine): string | undefined {
		const activity = m.device_id && this.isReachable(m) ? this.hub.link(m.device_id)?.activity : undefined;
		if (activity && (activity.tasks > 0 || (activity.homes ?? []).some((home) => home.tasks > 0))) return 'Won’t stop while a mate has work in flight.';
		if (!this.lifecycleLink(m)) return undefined;
		if (!activity) return 'Firstmate has not reported its work state yet. Leave the machine running until its activity report arrives.';
		if ((this.hooks.openWorkerEndpoints?.(m.id) ?? 0) > 0) return 'The machine still has an open worker endpoint. Close it before stopping or deleting the machine.';
		return undefined;
	}

	/** Refuses a stop or delete while drainBlocker says so, or a lifecycle connector cannot sign a clean drain receipt. */
	private async requireDrained(m: HostedMachine): Promise<void> {
		const blocked = this.drainBlocker(m);
		if (blocked) throw new HostedError(blocked);
		const link = this.lifecycleLink(m);
		if (!link) return;
		const requestId = crypto.randomUUID();
		const reply = await link.request({ t: 'home.inspect', targetId: m.id, requestId }, 'home.drain.result', 10_000);
		const report = reply?.report;
		if (!reply || reply.targetId !== m.id || reply.requestId !== requestId || typeof reply.signature !== 'string' || !isSafeDrainReport(report)) {
			throw new HostedError('Firstmate could not prove that all homes, endpoints, replies and worktrees are drained. Leave the machine running and retry after it reports a clean drain.');
		}
		if (!verify(link.device.public_key, homeDrainReportMessage(m.id, requestId, report), reply.signature)) {
			throw new HostedError('The machine drain receipt signature did not match its verified device key. Leave the machine running.');
		}
		await this.store.markHostedDrained(m.id);
	}

	/** Someone wants it kept up: the idle clock starts again. */
	async keep(m: HostedMachine): Promise<HostedMachine> {
		return (await this.store.updateHosted(m.id, { active_at: this.now }))!;
	}

	/** Switching to always on counts its price for this month, within the fleet's spend cap. */
	async setPlan(m: HostedMachine, plan: Plan): Promise<HostedMachine> {
		if (plan === 'always') await this.spendLimit(await this.fleetOf(m), m.user_id, 'plan', this.costChange(m, { plan }));
		return (await this.store.updateHosted(m.id, { plan, active_at: this.now }))!;
	}

	/** A new size takes effect on the next start, so only a stopped machine changes size. */
	async resize(m: HostedMachine, size: Size): Promise<HostedMachine> {
		if (!resizable(m)) throw new HostedError('This machine cannot change size. Delete it and create a new one to change size.');
		if (m.state !== 'stopped') throw new HostedError('Stop the machine before changing its size.');
		const { limits } = (await this.entitlements.personal(m.user_id))[crewFeature(m.crew)];
		if (!allows(limits.sizes, size)) throw new HostedError('That size isn’t included for this fleet.');
		await this.spendLimit(await this.fleetOf(m), m.user_id, 'resize', this.costChange(m, { size }));
		return (await this.store.updateHosted(m.id, { size }))!;
	}

	/** One machine that still exists, brought in line with its instance. */
	async status(id: string): Promise<HostedMachine | undefined> {
		const m = await this.store.getHosted(id);
		if (!m || m.state === 'deleted') return undefined;
		return this.refresh(m);
	}

	/** Every machine that still exists (or one user's), oldest first, each brought in line with its instance. */
	async list(userId?: string): Promise<HostedMachine[]> {
		const rows = userId ? await this.store.listHosted(userId) : await this.store.listAllHosted();
		return (await Promise.all(rows.map((m) => this.refresh(m)))).filter((m) => m.state !== 'deleted');
	}

	/** Brings the record in line with its instance. */
	async refresh(m: HostedMachine): Promise<HostedMachine> {
		const p = this.provisionerFor(m);
		if (!p || !m.instance_id || m.state === 'deleted' || m.state === 'failed') return m;
		let instance: InstanceState | undefined;
		try {
			instance = await p.state(m.instance_id);
		} catch {
			return m;
		}
		const now = this.now;
		// EC2 reports a just-started instance as stopped, or a just-stopped one as running, for a few
		// seconds: wait for it to catch up rather than undo what was asked.
		const behind = (m.state === 'starting' && instance === 'stopped') || (m.state === 'stopping' && (instance === 'running' || instance === 'pending'));
		if (behind && now - m.state_at < CATCH_UP) return m;
		switch (instance) {
			case 'pending':
				if (m.state !== 'provisioning' && m.state !== 'starting') m = (await this.store.updateHosted(m.id, { state: 'starting', state_at: now }, m.state)) ?? m;
				break;
			case 'running':
				if (m.state !== 'running') {
					m = (await this.store.updateHosted(m.id, { state: 'running', state_at: now, running_since: now, active_at: now, stop_reason: null, hibernated_at: null }, m.state)) ?? m;
				}
				if (m.state === 'running') {
					await this.standIns?.start({ id: m.id, name: m.name, size: m.size as Size, answers: storedAnswers(m) });
					if (m.device_id && this.hub.isOnline(m.device_id)) await this.store.recordHostedReachability(m, true);
				}
				break;
			case 'stopping':
				if (m.state !== 'stopping') m = (await this.store.updateHosted(m.id, { state: 'stopping', state_at: now, ...this.closeMeter(m) }, m.state)) ?? m;
				await this.standIns?.stop(m.id);
				break;
			case 'stopped':
				// A delete the provider never saw through (a local instance after a restart): ask again.
				if (m.state === 'deleting') {
					await p.destroy(m.instance_id);
					break;
				}
				if (m.state !== 'stopped') m = (await this.store.updateHosted(m.id, { state: 'stopped', state_at: now, ...this.closeMeter(m) }, m.state)) ?? m;
				await this.standIns?.stop(m.id);
				break;
			case 'shutting-down':
				if (m.state !== 'deleting') m = (await this.store.updateHosted(m.id, { state: 'deleting', state_at: now, ...this.closeMeter(m) }, m.state)) ?? m;
				await this.standIns?.stop(m.id);
				break;
			case 'terminated':
				m = await this.finish(m, { state_at: now });
				break;
			default:
				// A provider may not list an instance for a while after launching it.
				if (m.state === 'deleting') m = await this.finish(m, { state_at: now });
				else if (now - m.created_at >= LAUNCH_GRACE) {
					m = (await this.store.updateHosted(m.id, { state: 'failed', state_at: now, stop_reason: 'its instance is gone', ...this.closeMeter(m) }, m.state)) ?? m;
				}
		}
		return m;
	}

	private async finish(m: HostedMachine, fields: Partial<HostedMachine>): Promise<HostedMachine> {
		const claimed = await this.store.updateHosted(m.id, { ...fields, state: 'deleting', running_since: null }, m.state);
		if (!claimed) return (await this.store.getHosted(m.id)) ?? m;
		return this.deleteNow(claimed);
	}

	/** Releases what a machine claimed for deletion held — its GitHub token, its device, its mates — then marks it deleted. */
	private async deleteNow(claimed: HostedMachine): Promise<HostedMachine> {
		await this.standIns?.stop(claimed.id);
		// Gone some other way than Delete here (terminated at the provider), nothing released its GitHub
		// token yet. After a Delete here it is a no-op, unless the user has no machine left again.
		await this.releaseGithub(claimed);
		if (claimed.device_id) {
			await this.store.revokeDevice(claimed.device_id);
			this.hub.revoke(claimed.device_id);
			await this.hooks.deviceGone?.(claimed.device_id).catch(() => {});
		}
		await this.store.retireMatesOf(claimed.user_id, `hosted:${claimed.id}`);
		return (await this.store.updateHosted(claimed.id, { state: 'deleted', deleted_at: this.now }))!;
	}

	/**
	 * Refreshes machines in motion; with `all`, running ones too, stopping auto-stop machines idle
	 * for IDLE_STOP. In motion changes by the second, a running one rarely, so `all` runs less often.
	 */
	async sweep(all = true): Promise<void> {
		if (!this.provisioner || this.sweeping) return;
		this.sweeping = true;
		try {
			for (let m of await this.store.listHostedToWatch()) {
				if (!all && !MOVING.includes(m.state)) continue;
				m = await this.refresh(m);
				// A machine that couldn't take its GitHub credentials is tried again now and then.
				const failed = this.githubFailed.get(m.id);
				if (all && failed && this.now - failed.at >= GITHUB_RETRY_MS && !this.delivering.has(m.id) && this.isReachable(m)) void this.deliverGithub(m).catch(() => {});
				if (m.state === 'running' && !m.device_id && m.token_expires_at && m.token_expires_at <= this.now) {
					await this.failToPair(m);
					continue;
				}
				if (m.state !== 'running' || m.plan !== 'auto' || pairing(m, this.now)) continue;
				// Kept, so work it reported still counts after the gateway restarts or the link drops.
				const worked = this.workedAt(m);
				if (worked && worked > (m.active_at ?? 0)) m = (await this.store.updateHosted(m.id, { active_at: worked }))!;
				if (this.now - (await this.lastActive(m)) >= IDLE_STOP) {
					// An ephemeral machine (src/cloud-policy.ts) is done once idle: deleted, after the same drain guard.
					if (m.ephemeral) {
						try {
							await this.remove(m);
						} catch (error) {
							if (!(error instanceof HostedError)) throw error;
							if (this.now - (this.idleRefusedAt.get(m.id) ?? 0) < IDLE_REFUSED_AUDIT_MS) continue;
							this.idleRefusedAt.set(m.id, this.now);
							await this.store.audit('hosted.idle_delete_refused', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name, reason: error.message } });
							continue;
						}
						await this.store.audit('hosted.ephemeral_deleted', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name } });
						continue;
					}
					let stopped: HostedMachine;
					try {
						stopped = await this.stop(m, 'idle');
					} catch (error) {
						if (!(error instanceof HostedError)) throw error;
						if (this.now - (this.idleRefusedAt.get(m.id) ?? 0) < IDLE_REFUSED_AUDIT_MS) continue;
						this.idleRefusedAt.set(m.id, this.now);
						await this.store.audit('hosted.idle_stop_refused', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name, reason: error.message } });
						continue;
					}
					await this.store.audit(stopped.hibernated_at ? 'hosted.idle_hibernated' : 'hosted.idle_stopped', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name } });
				}
			}
			if (all) {
				await this.enforceSpendCaps().catch((err) => console.error('hosted: checking spend caps failed:', (err as Error).message));
				await this.wakeLongHibernated();
			}
		} finally {
			this.sweeping = false;
		}
	}

	/**
	 * Each fleet's monthly spend cap (docs/hosted.md, "Monthly spend cap"): tells its billing contacts,
	 * once a month each, when its machines have spent 80% of it and when they pass it; past it, every
	 * running machine of the fleet hibernates (or stops), keeping its disk.
	 */
	private async enforceSpendCaps(): Promise<void> {
		const now = this.now;
		const month = monthOf(now);
		const fleets = new Map<string, HostedMachine[]>();
		for (const m of await this.store.listHostedBilledSince(monthStart(now))) {
			if (m.org_id) fleets.set(m.org_id, [...(fleets.get(m.org_id) ?? []), m]);
		}
		for (const [orgId, rows] of fleets) {
			const cap = spendCap(await this.entitlements.of(orgId));
			if (cap === null) continue;
			const spent = this.spentOn(rows, now);
			const level = spent > cap ? 100 : spent >= cap * 0.8 ? 80 : undefined;
			if (level && (await this.store.claimSpendNotice(orgId, month, level, spent, cap))) {
				const kind = level === 100 ? 'hosted.spend_capped' : 'hosted.spend_warning';
				for (const userId of await this.store.billingContacts(orgId)) await this.store.audit(kind, { userId, detail: { fleet: orgId, month, spent, cap } });
			}
			if (level !== 100) continue;
			for (const m of rows) if (m.state === 'running') await this.capStop(m);
		}		// The cap a fleet's own cloud policy puts on what was launched for it from Wheelhouse, whoever's it is.
		for (const { orgId, capCents } of (await this.policyCaps?.()) ?? []) {
			const rows = await this.store.listLaunchedForBilledSince(orgId, monthStart(now));
			if (this.spentOn(rows, now) <= capCents) continue;
			for (const m of rows) if (m.state === 'running') await this.capStop(m);
		}
	}

	/** Hibernates (or stops) a machine of a fleet past its spend cap; one that can't stop yet is tried again next sweep. */
	private async capStop(m: HostedMachine): Promise<void> {
		let stopped: HostedMachine;
		try {
			stopped = await this.stop(m, 'cap');
		} catch (error) {
			if (!(error instanceof HostedError)) throw error;
			if (this.now - (this.idleRefusedAt.get(m.id) ?? 0) < IDLE_REFUSED_AUDIT_MS) return;
			this.idleRefusedAt.set(m.id, this.now);
			await this.store.audit('hosted.cap_stop_refused', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name, reason: error.message } });
			return;
		}
		if (stopped.state === 'stopping') await this.store.audit('hosted.capped', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name, hibernated: !!stopped.hibernated_at } });
	}

	/** Wakes each machine hibernated for HIBERNATE_REFRESH, before EC2's 60-day limit; the idle sweep hibernates it again later. */
	private async wakeLongHibernated() {
		for (const m of await this.store.listHibernatedBefore(this.now - HIBERNATE_REFRESH)) {
			try {
				// Past the gateway's limits too: it hibernates again, rather than losing what it kept.
				const woken = await this.boot(m);
				if (woken.state === 'starting') await this.store.audit('hosted.hibernation_refreshed', { userId: m.user_id, deviceId: m.device_id, detail: { machine: m.name } });
			} catch (err) {
				// Still hibernated once EC2 catches up (refresh): the next sweep tries again.
				console.error(`hosted: waking long-hibernated machine ${m.id} failed:`, (err as Error).message);
			}
		}
	}

	/** Its token ran out before it paired, so it never can: stop its instance and mark it failed. */
	private async failToPair(m: HostedMachine) {
		const p = this.provisionerFor(m);
		if (p && m.instance_id) await p.stop(m.instance_id);
		const claimed = await this.store.updateHosted(m.id, { state: 'failed', state_at: this.now, stop_reason: NEVER_PAIRED, ...this.closeMeter(m) }, m.state);
		if (!claimed) return;
		await this.store.audit('hosted.failed', { userId: m.user_id, detail: { machine: m.name, size: m.size, reason: NEVER_PAIRED } });
	}

	/**
	 * The last sign it was in use: started, kept running by hand, relay traffic (someone in its
	 * Wheelhouse), or its connector reporting work with no one watching.
	 */
	async lastActive(m: HostedMachine): Promise<number> {
		const relay = m.device_id ? await this.store.lastRelayActivity(m.device_id) : null;
		return Math.max(m.running_since ?? 0, m.active_at ?? 0, relay ?? 0, this.workedAt(m) ?? 0);
	}

	/** When its connector last reported it working (protocol.md §4.3): a Firstmate task in flight, or a busy CPU. */
	private workedAt(m: HostedMachine): number | undefined {
		const a = m.device_id ? this.hub.link(m.device_id)?.activity : undefined;
		return a && (a.tasks > 0 || a.cpu >= IDLE_CPU) ? a.at : undefined;
	}

	/** Its connector has dialled in, so Open can go through. */
	isReachable(m: HostedMachine): boolean {
		return m.state === 'running' && !!m.device_id && this.hub.isOnline(m.device_id);
	}

	/** Records the connector's current reachability as an event-cursor transition. */
	async recordAvailability(deviceId: string, online: boolean): Promise<void> {
		const machine = await this.store.getHostedByDevice(deviceId);
		if (!machine || machine.state === 'deleted') return;
		await this.store.recordHostedReachability(machine, online && machine.state === 'running');
	}

	/** Links the device a machine's connector became (the provisioning token, or a local stand-in). */
	async linkDevice(machineId: string, deviceId: string): Promise<void> {
		const m = await this.store.getHosted(machineId);
		if (!m) return;
		if (m.device_id && m.device_id !== deviceId) {
			await this.store.revokeDevice(m.device_id);
			this.hub.revoke(m.device_id);
			await this.hooks.deviceGone?.(m.device_id).catch(() => {});
		}
		await this.store.updateHosted(machineId, { device_id: deviceId });
	}

	/** Running hours this month, and what the month has cost so far. */
	usage(m: HostedMachine, now = this.now): { hours: number; cost: number; included: number } {
		const plan = isPlan(m.plan) ? m.plan : 'auto';
		return { hours: runHours(m, now), cost: this.cost(m, now, now), included: plan === 'auto' ? INCLUDED_HOURS : 0 };
	}

	/**
	 * What a machine costs in `now`'s month through `until`, in dollars, at its size and plan or those
	 * `change` gives: its monthly price for the share of the month it exists, plus its extra hours so far.
	 */
	private cost(m: HostedMachine, now: number, until: number, change: { size?: Size; plan?: Plan } = {}): number {
		const size = change.size ?? (isSize(m.size) ? m.size : undefined);
		const plan = change.plan ?? (isPlan(m.plan) ? m.plan : 'auto');
		return size ? monthCost(size, plan, runHours(m, now), monthShare(m.created_at, goneAt(m), now, until)) : 0;
	}

	/** The meter fields that end the current run now. */
	private closeMeter(m: HostedMachine): Partial<HostedMachine> {
		if (!m.running_since) return {};
		const now = this.now;
		const month = monthOf(now);
		const before = m.meter_month === month ? m.meter_ms : 0;
		return { meter_month: month, meter_ms: before + Math.max(0, now - Math.max(m.running_since, monthStart(now))), running_since: null };
	}

	async close() {
		await this.standIns?.close();
		await this.provisioner?.close?.();
	}
}
