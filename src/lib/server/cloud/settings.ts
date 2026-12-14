import { createHash, randomBytes } from 'node:crypto';
import {
	chmod,
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	stat,
	writeFile
} from 'node:fs/promises';
import path from 'node:path';
import {
	DEFAULT_GATEWAY,
	type CloudDeviceView,
	type CloudPendingPinsView,
	type CloudState,
	type CloudView,
	type RelaySession
} from '../../cloud';
import type { Keychain } from '../keychain';
import { PENDING_PINS_MS, type PinsProposal } from './guard';
import { parsePasskeys, passkeyFingerprint, type PinnedPasskey } from './passkeys';
import { exportKey, fingerprint, importKey, type DeviceKey } from './protocol';

/**
 * The shared Gateway profile and remote-access settings, in the captain-owned config directory
 * (`<config-dir>/cloud/`, never the Firstmate home): `settings.json` says
 * whether the cloud may be used here at all (`enabled`, off until the captain
 * pairs or starts it), whether the captain started it on the Remotes page
 * (`started`: the only thing that makes `wheelhouse open` connect, and it
 * stays on across restarts until they stop it), which gateway it uses
 * (DEFAULT_GATEWAY unless the captain names another; the file keeps only a
 * gateway they named) and which device this machine is there, with the
 * passkeys it trusts to sign its sessions. The device's private key is kept in the macOS Keychain
 * (service `wheelhouse-cloud`); where that cannot be used, `device.key` holds
 * it, alone, readable by the captain's user only (0600 in a 0700 directory).
 *
 * The captain may save several gateways (Fleet → Remotes) and use one at a
 * time: the one in use is the file's own `gateway`, `profileName` and
 * `device`, as before, and `gateways` lists every saved one in order, the
 * others with the pairing each keeps while not in use. Each pairing's key has
 * its own place (its `keySlot`): the first gateway's is where it always was,
 * so a Wheelhouse with one gateway keeps exactly its old files.
 *
 * The connector that holds the gateway socket writes `status.json`: whether
 * it is online, since when, the last time it heard the gateway, and the relay
 * sessions it has seen. `wheelhouse remote status` and the Remotes page read it.
 */

export const CLOUD_SETTINGS_SCHEMA = 'wheelhouse-cloud-settings.v1';
export const CLOUD_STATUS_SCHEMA = 'wheelhouse-cloud-status.v1';
export const CLOUD_KEYCHAIN_SERVICE = 'wheelhouse-cloud';

export interface CloudDevice {
	id: string;
	name: string;
	/** The gateway origin it was paired with. */
	gateway: string;
	publicKey: string;
	/** Where its key is kept (keySlotFor): null, or none for one paired before, the first gateway's place. */
	keySlot?: string | null;
	user: string | null;
	pairedAt: string;
	/**
	 * The passkeys this machine trusts to sign its sessions, pinned at pairing
	 * and changed only by a signed update the captain approved here (§6.6);
	 * null when it was paired without, and empty when they could not be read
	 * (every session refused).
	 */
	pins: PinnedPasskey[] | null;
	pinnedAt: string | null;
	/**
	 * The one pending change of pins: a new list a trusted passkey signed,
	 * waiting for the captain to approve or reject it here. It changes nothing
	 * until then, and lapses after an hour.
	 */
	pending: PendingPins | null;
	/**
	 * The decisions on pending changes not yet handed to the connector, oldest
	 * first, for it to tell the gateway (`pins.decided`), whichever process
	 * made them.
	 */
	undelivered: PinsDecision[];
	/**
	 * This machine's sealed origin (§12 of the protocol): when it was turned
	 * on, here and never through the gateway; null or absent while it is off.
	 * While it is on the machine is the TLS endpoint for its own web origin and
	 * refuses the relay the gateway can read.
	 */
	sealedOrigin?: { since: string } | null;
}

/**
 * A pending change, with the id this machine gave it: approving or rejecting
 * names that id, so a change the gateway sends again under the same ref, with
 * other passkeys, is a new change the captain has not seen.
 */
export type PendingPins = PinsProposal & { id: string; requestedAt: string };

export interface PinsDecision {
	ref: string;
	approved: boolean;
	/** Why it was not approved. */
	reason: 'rejected' | 'expired' | 'replaced' | null;
	at: string;
}

/** A gateway the captain saved; the one in use takes its name, address and pairing from the settings themselves. */
export interface GatewayProfile {
	id: string;
	name: string;
	gateway: string;
	/** The pairing it keeps while another gateway is in use; always null for the one in use. */
	device: CloudDevice | null;
}

/** The first gateway, which every settings file has, keeps its key where a single gateway's always was. */
export const FIRST_GATEWAY_ID = 'default';
/** The most gateways kept. */
export const MAX_GATEWAYS = 20;
const GATEWAY_ID = /^[a-z0-9-]{1,40}$/;

/** Where a gateway's pairing keeps its key: the first gateway's in the old place, each other's in its own. */
export const keySlotFor = (gatewayId: string): string | null =>
	gatewayId === FIRST_GATEWAY_ID ? null : gatewayId;

/** A pending change past its hour counts as rejected (expired). */
export const lapsed = (p: PendingPins, now = Date.now()) =>
	!(now - Date.parse(p.requestedAt) <= PENDING_PINS_MS);

export interface CloudSettingsData {
	profileName: string;
	enabled: boolean;
	/** Started on the Remotes page; `wheelhouse open` connects only while it is (with `enabled`). */
	started: boolean;
	/** The gateway's origin: DEFAULT_GATEWAY unless the captain named another. */
	gateway: string;
	device: CloudDevice | null;
	/** When Start on the Remotes page last asked to reconnect; a running connector reconnects when it changes. */
	reconnectAt: string | null;
	/** Which saved gateway is in use. */
	activeId: string;
	/**
	 * Every saved gateway, in the captain's order. The entry for the one in use
	 * carries only its id: its name, address and pairing are the fields above.
	 */
	gateways: GatewayProfile[];
	/**
	 * The captain chose the gateway in use (Fleet → Membership). A fresh Wheelhouse has none
	 * chosen; one already paired, or naming its own gateway, counts as chosen.
	 */
	gatewayChosen: boolean;
}

/** What the running connector last wrote. */
export interface CloudStatus {
	pid: number;
	state: 'connecting' | 'online' | 'stopped';
	reason: string | null;
	gateway: string;
	deviceId: string;
	since: string | null;
	lastSeen: string | null;
	updatedAt: string;
	sessions: RelaySession[];
	/** Whether the gateway takes fleet notifications (its `notify` feature); null until it said. */
	notifies?: boolean | null;
}

/** The cloud directory inside a Wheelhouse config directory. */
export const cloudDir = (configDir: string) => path.join(configDir, 'cloud');

/** Where a device's origin certificate, its key and its machine label are kept (§12.2), in the cloud directory. */
export const originDir = (dir: string, deviceId: string) =>
	path.join(dir, 'origin', deviceId.replace(/[^A-Za-z0-9_-]/g, '_'));

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]']);

/**
 * This computer: a loopback address, or a name under `localhost`, which
 * browsers resolve to it themselves. The gateway `wheelhouse gateway start`
 * runs is `cloud.localhost`, so its relay hosts (`<label>.cloud.localhost`)
 * share one site with it.
 */
const isLoopback = (hostname: string) => LOOPBACK.has(hostname) || hostname.endsWith('.localhost');

/**
 * A gateway address as typed, as the origin it names, or null with why: https,
 * or plain http only to this computer (for testing), with no path, query or
 * credentials.
 */
export function gatewayOrigin(
	raw: string
): { ok: true; origin: string } | { ok: false; error: string } {
	const u = URL.parse(raw.trim());
	if (!u) return { ok: false, error: `${raw.trim() || 'That'} is not a URL.` };
	if (u.username || u.password)
		return { ok: false, error: 'The gateway URL may not carry credentials.' };
	const loopback = isLoopback(u.hostname.toLowerCase());
	if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
		return { ok: false, error: 'The gateway must be an https:// URL.' };
	}
	if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) {
		return {
			ok: false,
			error: 'Give the gateway as its address only, such as https://cloud.example.com.'
		};
	}
	return { ok: true, origin: u.origin };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : null);

function parseDevice(v: unknown): CloudDevice | null {
	if (!isObj(v)) return null;
	const id = str(v.id);
	const gateway = str(v.gateway);
	const publicKey = str(v.publicKey);
	if (!id || !gateway || !publicKey || !gatewayOrigin(gateway).ok) return null;
	const slot = str(v.keySlot);
	return {
		id,
		name: str(v.name) ?? id,
		gateway,
		publicKey,
		keySlot: slot && GATEWAY_ID.test(slot) ? slot : null,
		user: str(v.user),
		pairedAt: str(v.pairedAt) ?? new Date(0).toISOString(),
		// Pins that can't be read never mean none: no silent downgrade, every session is refused.
		pins: v.pins === undefined || v.pins === null ? null : (parsePasskeys(v.pins) ?? []),
		pinnedAt: str(v.pinnedAt),
		pending: parsePending(v.pending),
		undelivered: Array.isArray(v.undelivered)
			? v.undelivered
					.map(parseDecided)
					.filter((d): d is PinsDecision => d !== null)
					.slice(-MAX_UNDELIVERED)
			: [],
		...(isObj(v.sealedOrigin) && str(v.sealedOrigin.since)
			? { sealedOrigin: { since: str(v.sealedOrigin.since)! } }
			: {})
	};
}

function parsePending(v: unknown): PendingPins | null {
	if (!isObj(v)) return null;
	const id = str(v.id);
	const ref = str(v.ref);
	const passkeys = parsePasskeys(v.passkeys);
	const requestedAt = str(v.requestedAt);
	if (!id || !ref || !passkeys || !requestedAt) return null;
	return { id, ref, passkeys, signedBy: str(v.signedBy) ?? '', requestedAt };
}

/** The most decisions kept for the gateway; past that the oldest is dropped. */
const MAX_UNDELIVERED = 16;

function parseDecided(v: unknown): PinsDecision | null {
	if (!isObj(v) || !str(v.ref) || typeof v.approved !== 'boolean') return null;
	const reason = ['rejected', 'expired', 'replaced'].includes(v.reason as string)
		? (v.reason as PinsDecision['reason'])
		: null;
	return { ref: v.ref as string, approved: v.approved, reason, at: str(v.at) ?? '' };
}

/** The passkeys as the Remotes page and `wheelhouse remote status` show them. */
const shown = (pins: PinnedPasskey[]) =>
	pins.map((p) => ({ name: p.name, fingerprint: passkeyFingerprint(p) }));

/** The pending change as the captain decides on it: what it adds and removes, until it lapses. */
function pendingView(device: CloudDevice): CloudPendingPinsView | null {
	const p = device.pending;
	if (!p || lapsed(p)) return null;
	const now = new Set((device.pins ?? []).map((k) => k.id));
	const next = new Set(p.passkeys.map((k) => k.id));
	return {
		id: p.id,
		passkeys: p.passkeys.map((k) => ({ ...shown([k])[0], added: !now.has(k.id) })),
		removed: shown((device.pins ?? []).filter((k) => !next.has(k.id))),
		signedBy: p.signedBy,
		requestedAt: p.requestedAt,
		expiresAt: new Date(Date.parse(p.requestedAt) + PENDING_PINS_MS).toISOString()
	};
}

function parseSessions(v: unknown): RelaySession[] {
	if (!Array.isArray(v)) return [];
	return v.filter(isObj).flatMap((s) => {
		const id = str(s.id);
		if (!id) return [];
		return [
			{
				id,
				user: str(s.user) ?? '',
				firstAt: str(s.firstAt) ?? '',
				lastAt: str(s.lastAt) ?? '',
				requests: typeof s.requests === 'number' ? s.requests : 0
			}
		];
	});
}

/** Write a file in the cloud directory whole, readable by the captain's user only. */
export async function writeAtomic(file: string, text: string): Promise<void> {
	await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
	try {
		await writeFile(tmp, text, { mode: 0o600 });
		await rename(tmp, file);
	} catch (e) {
		await rm(tmp, { force: true });
		throw e;
	}
}

/**
 * The saved gateways, in order: each with a unique id and a usable address;
 * the one in use (`activeId`) takes its name and address from `active`, and
 * is added first when the file names none (one written before gateways were saved).
 */
function parseGateways(
	v: unknown,
	activeId: string,
	active: { profileName: string; gateway: string }
): GatewayProfile[] {
	const out: GatewayProfile[] = [];
	const seen = new Set<string>();
	for (const g of Array.isArray(v) ? v.filter(isObj) : []) {
		const id = str(g.id);
		if (!id || !GATEWAY_ID.test(id) || seen.has(id) || out.length >= MAX_GATEWAYS) continue;
		seen.add(id);
		if (id === activeId) {
			out.push({ id, name: active.profileName, gateway: active.gateway, device: null });
			continue;
		}
		const origin = gatewayOrigin(str(g.gateway) ?? '');
		if (!origin.ok) continue;
		const name = str(g.name)?.trim().slice(0, 60) || new URL(origin.origin).host;
		const device = parseDevice(g.device);
		out.push({
			id,
			name,
			gateway: origin.origin,
			device: device && device.gateway === origin.origin ? device : null
		});
	}
	if (!seen.has(activeId))
		out.unshift({ id: activeId, name: active.profileName, gateway: active.gateway, device: null });
	return out;
}

/** Whether a process is alive (a signal-0 probe; EPERM means it is, under another user). */
export function alive(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

type Settled = { ok: true } | { ok: false; error: string };

export class CloudSettings {
	constructor(
		readonly dir: string,
		readonly keychain: Keychain | null = null
	) {}

	get file(): string {
		return path.join(this.dir, 'settings.json');
	}
	/** The first gateway's key file, where a single gateway's always was. */
	get keyFile(): string {
		return this.keyFileFor(null);
	}

	/** A key slot's file: `device.key` for the first gateway's, `device-<id>.key` for another's. */
	keyFileFor(slot: string | null): string {
		return path.join(this.dir, slot ? `device-${slot}.key` : 'device.key');
	}
	get statusFile(): string {
		return path.join(this.dir, 'status.json');
	}

	/** The settings, with defaults (off, not started, the default gateway, no device) for anything missing or unreadable, with why. */
	async read(): Promise<{ settings: CloudSettingsData; error: string | null }> {
		const settings: CloudSettingsData = {
			profileName: 'Fleetyard',
			enabled: false,
			started: false,
			gateway: DEFAULT_GATEWAY,
			device: null,
			reconnectAt: null,
			activeId: FIRST_GATEWAY_ID,
			gateways: [
				{ id: FIRST_GATEWAY_ID, name: 'Fleetyard', gateway: DEFAULT_GATEWAY, device: null }
			],
			gatewayChosen: false
		};
		let text: string;
		try {
			text = await readFile(this.file, 'utf8');
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { settings, error: null };
			return { settings, error: `${this.file} could not be read: ${(e as Error).message}` };
		}
		let parsed: unknown;
		try {
			parsed = JSON.parse(text);
		} catch {
			return { settings, error: `${this.file} is not valid JSON.` };
		}
		if (!isObj(parsed) || parsed.schema !== CLOUD_SETTINGS_SCHEMA) {
			return { settings, error: `${this.file} is not a Wheelhouse Cloud settings file.` };
		}
		const device = parseDevice(parsed.device);
		// A paired device's gateway is authoritative for older files where the
		// default URL was implicit; changing DEFAULT_GATEWAY must not orphan it.
		const gateway = str(parsed.gateway) ?? device?.gateway ?? null;
		const origin = gateway ? gatewayOrigin(gateway) : null;
		const profileName =
			typeof parsed.profileName === 'string' && parsed.profileName.trim()
				? parsed.profileName.trim().slice(0, 60)
				: origin?.ok && origin.origin !== DEFAULT_GATEWAY
					? new URL(origin.origin).host
					: 'Fleetyard';
		const activeId =
			typeof parsed.activeGateway === 'string' && GATEWAY_ID.test(parsed.activeGateway)
				? parsed.activeGateway
				: FIRST_GATEWAY_ID;
		const active = {
			profileName,
			gateway: origin?.ok ? origin.origin : DEFAULT_GATEWAY
		};
		const gateways = parseGateways(parsed.gateways, activeId, active);
		return {
			settings: {
				...active,
				enabled: parsed.enabled === true,
				started: parsed.started === true,
				device,
				reconnectAt: str(parsed.reconnectAt) ?? null,
				activeId,
				gateways,
				gatewayChosen:
					parsed.gatewayChosen === true || !!device || !!gateway || gateways.some((g) => !!g.device)
			},
			error: null
		};
	}

	async update(change: (s: CloudSettingsData) => void): Promise<CloudSettingsData> {
		const { settings } = await this.read();
		change(settings);
		settings.profileName = (settings.profileName.trim() || 'Fleetyard').slice(0, 60);
		if (!settings.gateway) settings.gateway = DEFAULT_GATEWAY;
		if (!settings.gateways.some((g) => g.id === settings.activeId))
			settings.gateways.unshift({ id: settings.activeId, name: '', gateway: '', device: null });
		const { activeId, gateways, ...rest } = settings;
		// Only a gateway the captain named is kept, so the default stays the one constant.
		const gateway = settings.gateway === DEFAULT_GATEWAY ? '' : settings.gateway;
		const saved = gateways.slice(0, MAX_GATEWAYS).map((g) =>
			// The one in use is written as the file's own fields; its entry mirrors them for reading.
			g.id === activeId
				? { id: g.id, name: settings.profileName, gateway: settings.gateway, device: null }
				: g
		);
		await writeAtomic(
			this.file,
			JSON.stringify(
				{
					schema: CLOUD_SETTINGS_SCHEMA,
					...rest,
					gateway,
					activeGateway: activeId,
					gateways: saved
				},
				null,
				'\t'
			) + '\n'
		);
		return settings;
	}

	/**
	 * The Keychain account for this directory's device key, so each config
	 * directory has its own, and each key slot within it (keySlotFor).
	 */
	async keychainAccount(slot: string | null = null): Promise<string> {
		const real = await realpath(this.dir).catch(() => path.resolve(this.dir));
		const base = `device:${createHash('sha256').update(real).digest('hex').slice(0, 16)}`;
		return slot ? `${base}:${slot}` : base;
	}

	/**
	 * A device key and where it is kept: the Keychain first, then the file.
	 * By default the key of the gateway in use; `slot` names another's.
	 */
	async findKey(slot?: string | null): Promise<{ key: DeviceKey; where: string } | null> {
		if (slot === undefined) slot = (await this.read()).settings.device?.keySlot ?? null;
		const kept = this.keychain
			? await this.keychain.get(await this.keychainAccount(slot)).catch(() => null)
			: null;
		const fromKeychain = kept ? importKey(kept) : null;
		if (fromKeychain) return { key: fromKeychain, where: this.keychain!.where };
		const file = this.keyFileFor(slot);
		try {
			const s = await lstat(file);
			if (!s.isFile()) return null;
			if ((s.mode & 0o077) !== 0) await chmod(file, 0o600);
			const key = importKey(await readFile(file, 'utf8'));
			return key ? { key, where: file } : null;
		} catch {
			return null;
		}
	}

	/** Delete the key in a slot, wherever it is kept. */
	async removeKey(slot: string | null): Promise<void> {
		await this.keychain?.remove(await this.keychainAccount(slot)).catch(() => false);
		await rm(this.keyFileFor(slot), { force: true });
	}

	/** Keep a key (in `slot`, the first gateway's by default) in the Keychain, else in its file, replacing any before; returns where it went. */
	async setKey(key: DeviceKey, slot: string | null = null): Promise<string> {
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		const stored = exportKey(key);
		const account = await this.keychainAccount(slot);
		const keyFile = this.keyFileFor(slot);
		const kept = this.keychain
			? await this.keychain.set(account, stored).then(
					() => true,
					() => false
				)
			: false;
		if (kept) {
			await rm(keyFile, { force: true });
			return this.keychain!.where;
		}
		await this.keychain?.remove(account).catch(() => false);
		await writeAtomic(keyFile, `${stored}\n`);
		await chmod(this.dir, 0o700).catch(() => {});
		return keyFile;
	}

	/** Forget this machine's device: its key wherever it is kept, and its record, and stop remote access. */
	async forget(): Promise<void> {
		const { settings } = await this.read();
		await this.removeKey(settings.device?.keySlot ?? null);
		// Its origin certificate's key and its machine label go with it (§12.1): pairing again takes a new name.
		if (settings.device) {
			await rm(originDir(this.dir, settings.device.id), { recursive: true, force: true });
		}
		await this.update((s) => {
			s.device = null;
			s.started = false;
		});
	}

	/**
	 * The captain approved, here, the pending change `id` (§6.6): its passkeys
	 * become the ones this machine trusts. Only that change, and only within
	 * its hour: one the gateway has replaced since they looked (even under the
	 * same ref), or one that lapsed, is not approved.
	 */
	approvePins(id: string, now = Date.now()): Promise<Settled> {
		return this.settle(id, now, (device, pending) => {
			device.pins = pending.passkeys;
			device.pinnedAt = new Date(now).toISOString();
			return { approved: true, reason: null };
		});
	}

	/** The captain rejected the pending change `id`: the passkeys trusted stay as they are. */
	rejectPins(id: string, now = Date.now()): Promise<Settled> {
		return this.settle(id, now, () => ({ approved: false, reason: 'rejected' }));
	}

	/** The pending change `id` lapsed with nobody deciding: it counts as rejected. */
	expirePins(id: string, now = Date.now()): Promise<Settled> {
		return this.settle(id, now, () => ({ approved: false, reason: 'expired' }), true);
	}

	private async settle(
		id: string,
		now: number,
		take: (device: CloudDevice, pending: PendingPins) => Omit<PinsDecision, 'ref' | 'at'>,
		lapsing = false
	): Promise<Settled> {
		let error: string | null = null;
		try {
			await this.update((s) => {
				const pending = s.device?.pending;
				if (!s.device || !pending || pending.id !== id) {
					error = 'No such change of passkeys is waiting; look again.';
				} else if (lapsed(pending, now) !== lapsing) {
					error = 'That change of passkeys expired; ask for it again on the gateway.';
				}
				if (error) throw new Error(error);
				const decision = take(s.device!, pending!);
				s.device!.pending = null;
				const list = s.device!.undelivered;
				list.push({ ref: pending!.ref, ...decision, at: new Date(now).toISOString() });
				for (const dropped of list.splice(0, list.length - MAX_UNDELIVERED)) {
					console.warn(
						`Wheelhouse Cloud: dropped the decision on change ${dropped.ref} before the gateway was told; its next connection names the passkeys trusted.`
					);
				}
			});
		} catch (e) {
			if (error) return { ok: false, error };
			throw e;
		}
		return { ok: true };
	}

	async readStatus(): Promise<CloudStatus | null> {
		try {
			const v: unknown = JSON.parse(await readFile(this.statusFile, 'utf8'));
			if (!isObj(v) || v.schema !== CLOUD_STATUS_SCHEMA || typeof v.pid !== 'number') return null;
			const state = v.state === 'online' || v.state === 'stopped' ? v.state : 'connecting';
			return {
				pid: v.pid,
				state,
				reason: str(v.reason),
				gateway: str(v.gateway) ?? '',
				deviceId: str(v.deviceId) ?? '',
				since: str(v.since),
				lastSeen: str(v.lastSeen),
				updatedAt: str(v.updatedAt) ?? '',
				sessions: parseSessions(v.sessions),
				notifies: typeof v.notifies === 'boolean' ? v.notifies : null
			};
		} catch {
			return null;
		}
	}

	async writeStatus(s: CloudStatus): Promise<void> {
		await writeAtomic(
			this.statusFile,
			JSON.stringify({ schema: CLOUD_STATUS_SCHEMA, ...s }, null, '\t') + '\n'
		);
	}

	/** Changes whenever the settings or the key file are written, so a running connector notices. */
	async stamp(): Promise<string> {
		const one = async (f: string) => {
			try {
				const s = await stat(f);
				return `${s.mtimeMs}:${s.size}:${s.ino}`;
			} catch {
				return '-';
			}
		};
		return (await Promise.all([this.file, this.keyFile].map(one))).join('|');
	}

	/** What the Remotes page, Fleet → Remotes and `wheelhouse remote status` show. */
	async view(viaRelay = false): Promise<CloudView> {
		const { settings, error } = await this.read();
		const found = settings.device ? await this.findKey() : null;
		const status = await this.readStatus();
		const device: CloudDeviceView | null =
			settings.device && found
				? {
						id: settings.device.id,
						name: settings.device.name,
						user: settings.device.user,
						fingerprint: fingerprint(settings.device.publicKey),
						pairedAt: settings.device.pairedAt,
						passkeys: settings.device.pins ? shown(settings.device.pins) : null,
						pinnedAt: settings.device.pinnedAt,
						pending: pendingView(settings.device)
					}
				: null;
		// The status counts only when its connector is alive and about this device.
		const live =
			status && device && status.deviceId === device.id && alive(status.pid) ? status : null;
		let state: CloudState;
		let reason: string | null = error;
		if (!settings.enabled) state = 'off';
		else if (!device) {
			state = 'not-paired';
			if (settings.device && !found) {
				reason = 'This machine’s device key is missing, so it cannot connect. Pair it again.';
			} else if (status?.state === 'stopped' && status.reason) {
				// Why the last connector stopped, such as the machine being removed on the gateway.
				reason = status.reason;
			}
		} else if (!live) {
			// Not started here and nothing connected (such as `wheelhouse remote run`): remote access is off.
			if (!settings.started) state = 'off';
			else
				state =
					status && status.deviceId === device.id && status.state === 'stopped' && status.reason
						? 'stopped'
						: 'not-running';
			if (state === 'stopped') reason = status!.reason;
		} else {
			state =
				live.state === 'online' ? 'online' : live.state === 'stopped' ? 'stopped' : 'connecting';
			reason = live.reason ?? reason;
		}
		const recent = status && device && status.deviceId === device.id ? status : null;
		return {
			schema: 'wheelhouse-cloud.v1',
			profileName: settings.profileName,
			enabled: settings.enabled,
			started: settings.started,
			gateway: settings.gateway,
			device,
			keyStore: found?.where ?? null,
			state,
			reason,
			since: live?.state === 'online' ? live.since : null,
			lastSeen: recent?.lastSeen ?? null,
			sessions: recent?.sessions ?? [],
			viaRelay
		};
	}
}
