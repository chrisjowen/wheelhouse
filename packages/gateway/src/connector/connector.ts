// Reference connector (protocol.md): pairs a machine, keeps the outbound socket up and replays
// relayed requests against a local Wheelhouse. The real connector lives in Wheelhouse; this one
// backs the tests and works as a stand-alone connector until that ships.
import crypto from 'node:crypto';
import type { AwsInstanceIdentityProof } from '../hosted/aws-identity.js';
import { installHomeLaunchCredentials } from './home-credentials.js';
import type { OriginCertificate } from './origin-cert.js';
import { OriginServer, type MachineSession } from './origin-server.js';
import {
	deviceKeyFingerprint,
	homeIntentMessage,
	homeLifecycleResultMessage,
	homeDrainReportMessage,
	targetEncryptionKeyMessage,
	targetEncryptionPublicKey,
	homeIntentSignerAllowed,
	isSafeDrainReport,
	validHomeIntent,
	validHomeLifecycleResult,
	openLaunchEnvelope,
	parseHomeLaunchCredentials,
	verifyHomeIntent,
	type DrainReport,
	type HomeDrainIntent,
	type HomeIntent,
	type HomeLaunchCredentials,
	type HomeLaunchIntent,
	type HomeLifecycleResult,
	type HomeStopIntent
} from '../hosted/lifecycle.js';
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import { Duplex } from 'node:stream';
import { WebSocket, type RawData } from 'ws';
import { E2E_MAX_HTTP_BODY, E2E_MAX_WS_MESSAGE, E2EReplayGuard, createE2EIdentity, isE2EClientKey, isE2EEnvelope, openAtTarget, sealAtTarget, type E2EEnvelope, type E2EIdentity } from '../e2e.js';
import {
	ACTIVITY_MS,
	CREDIT_BATCH,
	FRAME_E2E,
	FRAME_HTTP,
	FRAME_WS_BINARY,
	FRAME_WS_TEXT,
	HOP_BY_HOP,
	CHALLENGE_TTL_MS,
	LIMITS,
	MACHINE_LABEL,
	MATE_DIAL_SKEW_MS,
	PENDING_PINS_MS,
	PROTOCOL_VERSION,
	TLS_WINDOW,
	VERIFIED_IDLE_MS,
	VERIFIED_SESSION_MS,
	assertionProblem,
	b64u,
	fromB64u,
	isValidHeaderList,
	backoffMs,
	connectMessage,
	connectProtocolMessage,
	decodeFrame,
	encodeFrame,
	fingerprint,
	mateDialMessage,
	mateListChallenge,
	hostKeysMessage,
	newChallenge,
	headerPairs,
	machineHost,
	pairPollMessage,
	pairRedeemMessage,
	pairingKeyChallenge,
	provisionMessage,
	parseMateList,
	parsePasskeys,
	passkeyFingerprint,
	pinsListChallenge,
	sessionBindingChallenge,
	rawPublicKey,
	sign,
	truncateReason,
	unpairMessage,
	verify,
	wireCloseCode,
	type HeaderList,
	type Activity,
	type MateComputer,
	type ChallengePurpose,
	type Limits,
	type PinnedPasskey,
	type RelayContext,
	type ResetCode,
	type Target,
	type TcpTarget
} from '../protocol.js';

export interface ConnectorOptions {
	/** Gateway origin, e.g. https://gateway.example.net. */
	gateway: string;
	/** Optional separate native mTLS HTTPS origin used only for the connector WSS transport. */
	nativeGateway?: string;
	/** Client certificate/key issued for this enrolled device; private key stays local. */
	mtls?: { cert: string | Buffer; key: string | Buffer; ca?: string | Buffer };
	/** The local Wheelhouse, e.g. http://127.0.0.1:4310. */
	app: string;
	privateKey: crypto.KeyObject;
	deviceId?: string;
	/** Local ports that may be reached as previews. */
	allowedPorts?: () => Iterable<number>;
	name?: string;
	platform?: string;
	agent?: { name: string; version: string };
	log?: (line: string) => void;
	/** Overrides for tests: DNS lookup for every outbound connection to the gateway. */
	lookup?: http.RequestOptions['lookup'];
	/**
	 * The passkeys this machine trusts to sign its sessions (protocol.md §2.1). With any, it serves
	 * only sessions one of them signed; with none it is paired as in protocol version 1.
	 */
	pins?: PinnedPasskey[];
	/** The pins changed (pairing, or a signed update approved here): keep them. */
	onPins?: (pins: PinnedPasskey[]) => void;
	/** A signed pins change still waiting for the user here, kept across a restart. */
	pendingPins?: PendingPins;
	/** A signed pins change now waits for the user to approve it here, or (undefined) no longer does. */
	onPinsPending?: (pending: PendingPins | undefined) => void;
	/** The highest version to speak; tests set 1 or 2 to act as legacy connectors. */
	protocol?: number;
	/** Explicitly permit plaintext relay to a v1/v2 gateway; false by default for v3 connectors. */
	allowLegacyRelay?: boolean;
	/** Reports the machine's activity every `activityMs` while connected (protocol.md §4.3). */
	activity?: () => Activity | Promise<Activity>;
	activityMs?: number;
	/**
	 * Takes its owner's GitHub credentials from the gateway (protocol.md §6.7). Only a hosted machine
	 * has this: a machine of your own keeps the GitHub sign-in you gave it.
	 */
	github?: GithubHandler;
	/**
	 * Carries SSH (protocol.md §6.8): byte streams to this machine's SSH server, for the computers its
	 * owner approved with a passkey this machine pinned, each dial signed by the computer itself. Off
	 * unless given.
	 */
	ssh?: SshHandler;
	/** This machine's id at the gateway (a hosted machine's): what a computer signs its dials for (§6.8). */
	machineId?: string;
	/** Dedicated X25519 key used only for launch-envelope sealing; the public key is signed by this device key. */
	targetEncryptionKey?: crypto.KeyObject;
	/** The mate list it last took, kept across restarts. */
	mates?: MateState;
	/** It took a new mate list, or forgot a computer: keep it. */
	onMates?: (mates: MateState) => void;
	/** Machine user home where target bootstrap installs native runtime auth files. Required for credential envelopes. */
	credentialHome?: string;
	/** Typed whole-home lifecycle operations; must provide durable idempotency for production targets. */
	homeLifecycle?: HomeLifecycleHandler;
	/**
	 * Turns this machine's sealed origin on (protocol.md §12): it is the TLS endpoint for its own web
	 * origin, and refuses the relay the gateway can read. Off unless given; only a local setting turns it
	 * on. With an `OriginCertificate`, which keeps this machine's label and certificate (§12.2), the
	 * connector is the origin server itself (§12.4–§12.6); a `SealedOriginHandler` serves the TLS
	 * stream its own way (§12.3).
	 */
	sealedOrigin?: SealedOriginHandler | OriginCertificate;
}

/** A machine that serves its own origin (protocol.md §12), as the connector reaches it. */
export interface SealedOriginHandler {
	/** The machine label it was first handed (§12.1), kept with its device record; it serves no other. */
	label?: string;
	/** The gateway handed it its label for the first time: keep it. */
	onLabel?(label: string): void;
	/** It holds a valid certificate for its names (§12.2); until it does, it serves nothing under §12. */
	hasCertificate(): boolean;
	/**
	 * Terminates TLS for one `tls` stream (§12.4): `stream` carries the browser's TLS records both
	 * ways, `host` is the SNI, one of this machine's names, and `ip` is only for its own limits and log.
	 */
	serve(stream: Duplex, info: { host: string; ip?: string }): void;
}

/** `sealedOrigin` manages its own certificate (§12.2), and the connector terminates TLS with it (§12.4). */
function managesCertificate(handler: SealedOriginHandler | OriginCertificate): handler is OriginCertificate {
	return typeof (handler as OriginCertificate).ready === 'function';
}

export interface HomeLifecycleHandler {
	/** Credentials are decrypted only on this target and are present only when the signed intent carries an envelope. */
	launch?(intent: HomeLaunchIntent, credentials?: HomeLaunchCredentials): Promise<HomeLifecycleResult>;
	drain?(intent: HomeDrainIntent | HomeStopIntent): Promise<DrainReport>;
	stop?(intent: HomeStopIntent, report: DrainReport): Promise<HomeLifecycleResult>;
	inspectDrain?(targetId: string, requestId: string): Promise<DrainReport>;
	loadResult(requestId: string): Promise<{ hash: string; result: HomeLifecycleResult } | undefined>;
	saveResult(requestId: string, hash: string, result: HomeLifecycleResult): Promise<void>;
}

/**
 * The computers this machine lets reach its SSH server (§6.8): the last mate list an owner's
 * passkey signed (`content`, its exact bytes), less the computers the gateway since said were removed.
 */
export interface MateState {
	content: string;
	version: number;
	forgotten: string[];
}

/** A machine's SSH server, as the connector reaches and configures it (protocol.md §6.8). */
export interface SshHandler {
	/** Where it listens: 127.0.0.1 on this port. */
	port: number;
	/** Makes exactly these the SSH keys that may log in through the gateway; answers with the server's host keys. */
	authorize(keys: { id: string; publicKey: string }[]): Promise<string[]>;
}

const NO_CHALLENGE = 'no live challenge for it: never issued, already used, or expired';

/** How long the local SSH server has to accept a connection. */
const TCP_CONNECT_MS = 10_000;
/** Why a machine with its sealed origin on refuses the relay the gateway can read (§12.7). */
const SEALED = 'this machine serves only its own origin';
const E2E_HTTP_TIMEOUT_MS = 60_000;

/** The GitHub credentials a hosted machine is handed (protocol.md §6.7). */
export interface GithubGrant {
	token: string;
	login: string;
	id: number;
	name: string;
}

export interface GithubHandler {
	/** Signs the machine's tools in with these credentials (gh, and git through it). */
	store(grant: GithubGrant): Promise<void>;
	/** Signs them out again, as the machine is deleted. */
	forget(): Promise<void>;
}

export type StopReason = 'revoked' | 'unknown_device' | 'replaced' | 'unsupported' | 'stopped';

/** A signed change of pins that takes effect only once the user approves it on this machine (§6.6). */
export interface PendingPins {
	ref: string;
	passkeys: PinnedPasskey[];
	requestedAt: number;
}

export interface PairStart {
	pairingId: string;
	userCode: string;
	verificationUri: string;
	fingerprint: string;
	expiresIn: number;
	interval: number;
}

// RFC 6761: `localhost` and every `*.localhost` name is loopback. Browsers resolve these
// themselves, but Node asks the OS, and macOS does not know `cloud.localhost` (the dev gateway).
/** At most this many challenges wait for a signature, and this many verified sessions are kept. */
const MAX_CHALLENGES = 16;
const MAX_VERIFIED = 64;
/** Why a pinned machine refuses a stream of a session it doesn't serve (§6.6). */
const UNSIGNED = 'a session no trusted passkey signed';

export const localhostLookup = ((host: string, opts: any, cb: any) => {
	if (typeof opts === 'function') [cb, opts] = [opts, {}];
	const name = host.toLowerCase().replace(/\.$/, '');
	if (name !== 'localhost' && !name.endsWith('.localhost')) return dns.lookup(host, opts, cb);
	const v6 = opts.family === 6 || opts.family === 'IPv6';
	const address = v6 ? '::1' : '127.0.0.1';
	const family = v6 ? 6 : 4;
	if (opts.all) cb(null, [{ address, family }]);
	else cb(null, address, family);
}) as NonNullable<http.RequestOptions['lookup']>;

/** POSTs JSON to the gateway and reads JSON back, whatever the status. */
export async function postJson(gateway: string, path: string, body: unknown, lookup?: http.RequestOptions['lookup']): Promise<{ status: number; data: Record<string, unknown> }> {
	const url = new URL(path, gateway);
	const mod = url.protocol === 'https:' ? await import('node:https') : http;
	const payload = Buffer.from(JSON.stringify(body));
	return new Promise((resolve, reject) => {
		const req = mod.request(
			url,
			{ method: 'POST', headers: { 'content-type': 'application/json', 'content-length': payload.length }, lookup: lookup ?? localhostLookup },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () => {
					const text = Buffer.concat(chunks).toString('utf8');
					let data: Record<string, unknown> = {};
					try {
						data = text ? JSON.parse(text) : {};
					} catch {
						data = {};
					}
					resolve({ status: res.statusCode ?? 0, data });
				});
			}
		);
		req.on('error', reject);
		req.end(payload);
	});
}

/** The gateway refused a provisioning token; trying it again can't help. */
export class ProvisionRefused extends Error {}

export class ProvisionPendingTrust extends Error {
	constructor(readonly fingerprint: string, readonly trustMode: 'provider' | 'fingerprint-fallback') {
		super(`the target device fingerprint ${fingerprint} needs local confirmation`);
	}
}

/** A `github.token` message's credentials, if well formed (protocol.md §6.7). */
function githubGrant(msg: Record<string, unknown>): GithubGrant | undefined {
	const { token, login, id, name } = msg;
	if (typeof token !== 'string' || !/^[A-Za-z0-9_]{20,255}$/.test(token)) return undefined;
	if (typeof login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(login)) return undefined;
	if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) return undefined;
	return { token, login, id, name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 100) : login };
}

export function newKeyPair() {
	return crypto.generateKeyPairSync('ed25519');
}

export function publicKeyB64u(privateKey: crypto.KeyObject): string {
	return b64u(rawPublicKey(crypto.createPublicKey(privateKey)));
}

interface LocalStream {
	onControl(msg: Record<string, unknown>): void;
	onData(kind: number, payload: Buffer): void;
	abort(): void;
}

export class Connector {
	private ws?: WebSocket;
	private streams = new Map<number, LocalStream>();
	private stopped = false;
	private limits: Limits = { ...LIMITS };
	private heartbeatMs = 20_000;
	private lastFrameAt = 0;
	private deadTimer?: NodeJS.Timeout;
	private activityTimer?: NodeJS.Timeout;
	readonly sessions = new Map<string, { user: string; first: number; last: number; requests: number }>();
	onReady?: () => void;
	/** The version agreed in `ready`. */
	protocol = 0;
	/** Challenges this machine issued and not yet seen signed, by `session:<id>` or `pins:<ref>`. */
	private challenges = new Map<string, { challenge: string; purpose: ChallengePurpose; expires: number }>();
	/**
	 * Relay sessions a trusted passkey signed, when, when last used (protocol.md §6.6), and at v3 the
	 * client key the signature bound, the only one that may seal into the session (§11.2). Kept across reconnects.
	 */
	readonly verified = new Map<string, { signedAt: number; usedAt: number; clientKey?: string }>();
	/** Sessions this machine has told the gateway it no longer serves (`session.expired`). */
	private expired = new Set<string>();
	/** The challenge this machine's pairing asks the approval to sign (§3.1). */
	private pairChallenge = newChallenge('pair');
	/** The signed pins change waiting for the user here, if any. */
	private pending?: PendingPins;
	private pendingTimer?: NodeJS.Timeout;
	/** The socket has had `ready`, so messages other than `auth` may go out. */
	private isReady = false;
	/** `pins.decided` messages for the gateway, held while the socket isn't ready. */
	private undelivered: Record<string, unknown>[] = [];
	/** The computers that may reach the SSH server (§6.8). */
	private mates?: MateState;
	/** Mate dial nonces already used, until their `ts` is too old to pass anyway. */
	private dialNonces = new Map<string, number>();
	/** Recent home command receipts; the lifecycle handler persists these across process restarts. */
	private homeResults = new Map<string, { hash: string; result: HomeLifecycleResult }>();
	private homeRunning = new Map<string, Promise<{ hash: string; result: HomeLifecycleResult }>>();
	private e2ePrivateKey: crypto.KeyObject;
	private e2eIdentity?: E2EIdentity;
	private readonly e2eReplay = new E2EReplayGuard();
	private readonly e2eHttpActive = new Set<number>();
	/** Its own origin (§12.1), once a gateway that took `sealed-origin` handed over the label it keeps. */
	private machineOrigin?: { label: string; domain: string };
	/** Its origin server (§12.4), when it keeps its own certificate. */
	private readonly originServer?: OriginServer;

	constructor(private o: ConnectorOptions) {
		if (o.nativeGateway) {
			const native = new URL(o.nativeGateway);
			if (native.protocol !== 'https:' || native.username || native.password || native.pathname !== '/' || native.search || native.hash) throw new Error('nativeGateway must be an HTTPS origin');
			if (!o.mtls) throw new Error('nativeGateway requires an mTLS client certificate');
		}
		this.e2ePrivateKey = crypto.generateKeyPairSync('x25519').privateKey;
		if (o.sealedOrigin && managesCertificate(o.sealedOrigin)) {
			this.originServer = new OriginServer({ app: o.app, allowedPorts: o.allowedPorts, pins: () => this.pins, gateway: this.origin, log: (line) => this.log(line) });
		}
		const kept = o.pendingPins;
		if (kept && Date.now() - kept.requestedAt < PENDING_PINS_MS) this.hold(kept);
		if (o.mates && parseMateList(o.mates.content)?.version === o.mates.version) this.mates = o.mates;
	}

	get deviceId() {
		return this.o.deviceId;
	}

	get encryptionKeyBinding(): E2EIdentity['binding'] | undefined {
		return this.e2eIdentity?.binding;
	}

	get name() {
		return this.o.name;
	}

	get pins(): PinnedPasskey[] {
		return this.o.pins ?? [];
	}

	/** Its app origin (§12.1), while it serves one: `https://<label>.m.<GATEWAY host>`. */
	get appOrigin(): string | undefined {
		return this.machineOrigin && `https://${this.machineOrigin.label}.${this.machineOrigin.domain}`;
	}

	/** Its machine sessions (§12.5): who signed in on its own origin, with which passkey. */
	get machineSessions(): MachineSession[] {
		return this.originServer?.list() ?? [];
	}

	/** Ends one machine session here. */
	endMachineSession(id: string): boolean {
		return this.originServer?.end(id) ?? false;
	}

	/** Its sealed origin is on (§12.7): it refuses the plaintext relay whatever the gateway says. */
	private get sealed(): boolean {
		return !!this.o.sealedOrigin && this.speaks >= 3;
	}

	private get origin(): string {
		return new URL(this.o.gateway).origin;
	}

	private get speaks(): number {
		return this.o.protocol ?? PROTOCOL_VERSION;
	}

	private log(line: string) {
		this.o.log?.(line);
	}

	private postJson(path: string, body: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
		return postJson(this.o.gateway, path, body, this.o.lookup);
	}

	// ---- pairing (§3) ----

	async startPairing(): Promise<PairStart> {
		const publicKey = publicKeyB64u(this.o.privateKey);
		const r = await this.postJson('/v1/pair/start', {
			protocol: this.speaks,
			...(this.speaks >= 2 ? { pin: { challenge: this.pairChallenge } } : {}),
			publicKey,
			name: (this.o.name ?? 'My machine').slice(0, 60),
			platform: (this.o.platform ?? `${process.platform}-${process.arch}`).slice(0, 40),
			agent: this.o.agent ?? { name: 'whc-connector', version: '0.1.0' }
		});
		if (r.status !== 201) throw new Error(`pair/start failed: ${r.status} ${JSON.stringify(r.data)}`);
		const start = r.data as unknown as PairStart;
		if (start.fingerprint !== fingerprint(publicKey)) throw new Error('the gateway reported a different key fingerprint');
		return start;
	}

	/** Polls until approved; returns the device id, or throws on denial or expiry. */
	async waitForApproval(start: PairStart, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))): Promise<string> {
		let interval = start.interval * 1000;
		const deadline = Date.now() + start.expiresIn * 1000;
		while (!this.stopped && Date.now() < deadline + 5000) {
			await sleep(interval);
			const r = await this.postJson('/v1/pair/poll', {
				pairingId: start.pairingId,
				sig: sign(this.o.privateKey, pairPollMessage(start.pairingId))
			});
			if (r.status === 200 && r.data.status === 'approved') {
				this.o.deviceId = String(r.data.deviceId);
				this.pin(r.data.pins, this.pairChallenge, 'pair');
				return this.o.deviceId;
			}
			if (r.status === 200 && r.data.status === 'pending') continue;
			if (r.status === 200 && r.data.status === 'denied') throw new Error('pairing denied');
			if (r.status === 410) throw new Error('pairing expired');
			if (r.status === 429) {
				interval += 5000;
				continue;
			}
			throw new Error(`pair/poll failed: ${r.status}`);
		}
		throw new Error('pairing expired');
	}

	/**
	 * §3.7: pairs with a one-time pairing key its owner made on the gateway and pasted here, and pins
	 * the passkeys that came with it once the signature over the key's challenge checks out. Returns the
	 * device id; throws when the gateway refuses the key (unknown, used, cancelled or run out).
	 */
	async redeemKey(key: string): Promise<string> {
		key = key.trim();
		const r = await this.postJson('/v1/pair/redeem', {
			protocol: this.speaks,
			key,
			publicKey: publicKeyB64u(this.o.privateKey),
			sig: sign(this.o.privateKey, pairRedeemMessage(key)),
			name: (this.o.name ?? 'My machine').slice(0, 60),
			platform: (this.o.platform ?? `${process.platform}-${process.arch}`).slice(0, 40),
			agent: this.o.agent ?? { name: 'whc-connector', version: '0.1.0' }
		});
		if ((r.status === 201 || r.status === 200) && r.data.status === 'approved') {
			this.o.deviceId = String(r.data.deviceId);
			this.pin(r.data.pins, pairingKeyChallenge(key), 'pairKey');
			return this.o.deviceId;
		}
		throw new Error(`pair/redeem failed: ${r.status} ${String(r.data.error ?? '')}`);
	}

	/**
	 * §3.6: a hosted machine pairs itself with the one-time token from its user data, and pins the
	 * owner's passkeys that came with it. Returns the device id; throws `ProvisionRefused` when the
	 * gateway refuses the token (used, expired, or unknown), and an ordinary error when the gateway
	 * can't be reached, so the caller can retry.
	 */
	async provision(token: string, pins: PinnedPasskey[] = [], providerIdentity?: AwsInstanceIdentityProof): Promise<string> {
		const r = await this.postJson('/v1/pair/provision', {
			protocol: this.speaks,
			token,
			publicKey: publicKeyB64u(this.o.privateKey),
			sig: sign(this.o.privateKey, provisionMessage(token)),
			platform: (this.o.platform ?? `${process.platform}-${process.arch}`).slice(0, 40),
			agent: this.o.agent ?? { name: 'whc-connector', version: '0.1.0' },
			...(providerIdentity ? { providerIdentity } : {})
		});
		if (r.status === 202 && r.data.status === 'pending-trust' && typeof r.data.fingerprint === 'string') {
			const trustMode = r.data.trustMode === 'provider' ? 'provider' : 'fingerprint-fallback';
			throw new ProvisionPendingTrust(r.data.fingerprint, trustMode);
		}
		if (r.status === 201 && r.data.status === 'approved') {
			this.o.deviceId = String(r.data.deviceId);
			this.o.name = String(r.data.name ?? this.o.name ?? '');
			// The owner's passkeys came with the token, in the machine's user data (hosted.md, "Who can reach a hosted machine").
			if (pins.length) this.setPins(pins);
			else this.o.pins = [];
			return this.o.deviceId;
		}
		if (r.status === 401 || r.status === 400 || r.status === 426) throw new ProvisionRefused(`provisioning refused: ${r.status} ${JSON.stringify(r.data)}`);
		throw new Error(`pair/provision failed: ${r.status}`);
	}

	/**
	 * §3.2: pin the passkeys an approval names, once the approval's signature over this pairing's
	 * challenge (or the pairing key's, §3.7) checks out. A gateway that names none leaves the machine
	 * unpinned (version 1).
	 */
	private pin(pins: unknown, challenge: string, purpose: 'pair' | 'pairKey') {
		if (pins === undefined) {
			this.o.pins = [];
			if (this.speaks >= 2) this.log('connector: the gateway pinned no passkeys, so this machine does not check sessions itself');
			return;
		}
		const p = pins && typeof pins === 'object' ? (pins as Record<string, unknown>) : {};
		const passkeys = parsePasskeys(p.passkeys);
		const problem = passkeys ? assertionProblem(p.assertion, { challenge, purpose, origin: this.origin, passkeys }) : 'malformed passkeys';
		if (problem || !passkeys) {
			void this.unpair().catch(() => {});
			throw new Error(`the approval could not be checked (${problem}); nothing was paired`);
		}
		this.setPins(passkeys);
	}

	private setPins(passkeys: PinnedPasskey[]) {
		this.o.pins = passkeys;
		this.o.onPins?.(passkeys);
		for (const p of passkeys) this.log(`connector: trusts passkey ${p.name || p.id.slice(0, 8)} ${passkeyFingerprint(p.publicKey)}`);
	}

	async unpair(): Promise<number> {
		if (!this.o.deviceId) return 0;
		const ts = Date.now();
		const r = await this.postJson('/v1/device/unpair', {
			deviceId: this.o.deviceId,
			ts,
			sig: sign(this.o.privateKey, unpairMessage(this.o.deviceId, ts))
		});
		this.stop();
		return r.status;
	}

	// ---- the connection (§4) ----

	/** Connects and reconnects until a stop condition; resolves with why it stopped. */
	async run(): Promise<StopReason> {
		let attempt = 0;
		while (!this.stopped) {
			const started = Date.now();
			const result = await this.connectOnce();
			if (result.stop) {
				// Revoked, unknown, replaced or too old: its machine sessions end with it (§12.5).
				this.originServer?.close();
				return result.stop;
			}
			if (this.stopped) break;
			if (result.readyFor > 60_000) attempt = 0;
			let delay = backoffMs(attempt++);
			if (result.code === 4429) delay = Math.max(delay, 60_000);
			this.log(`connector: disconnected (${result.code}); retrying in ${Math.round(delay / 1000)} s`);
			await new Promise((r) => setTimeout(r, delay));
			void started;
		}
		return 'stopped';
	}

	private connectOnce(): Promise<{ code: number; readyFor: number; stop?: StopReason }> {
		return new Promise((resolve) => {
			const connectOrigin = this.o.nativeGateway ?? this.o.gateway;
			const url = new URL('/v1/connect', connectOrigin);
			url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
			const ws = new WebSocket(url, undefined, {
				headers: { 'x-whc-protocol': String(this.speaks) },
				perMessageDeflate: false,
				maxPayload: LIMITS.maxWsMessage + 5,
				lookup: this.o.lookup ?? localhostLookup,
				...(this.o.mtls ? { cert: this.o.mtls.cert, key: this.o.mtls.key, ca: this.o.mtls.ca } : {})
			} as unknown as ConstructorParameters<typeof WebSocket>[2]);
			this.ws = ws;
			let readyAt = 0;
			let settled = false;
			const done = (code: number) => {
				if (settled) return;
				settled = true;
				this.isReady = false;
				clearInterval(this.deadTimer);
				clearInterval(this.activityTimer);
				const origin = this.o.sealedOrigin;
				if (origin && managesCertificate(origin)) origin.disconnected();
				this.abortAll();
				const stop: StopReason | undefined =
					code === 4403 ? 'revoked' : code === 4401 ? 'unknown_device' : code === 4409 ? 'replaced' : code === 4426 ? 'unsupported' : undefined;
				resolve({ code, readyFor: readyAt ? Date.now() - readyAt : 0, stop });
			};
			ws.on('message', (data: RawData, isBinary: boolean) => {
				this.lastFrameAt = Date.now();
				const buf = Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer);
				if (isBinary) return this.onBinary(buf);
				let msg: Record<string, unknown>;
				try {
					msg = JSON.parse(buf.toString('utf8'));
				} catch {
					return ws.close(4400);
				}
				if (msg.t === 'hello') {
					// New online key per connector connection; a reconnect invalidates old E2E envelopes.
					this.e2ePrivateKey = crypto.generateKeyPairSync('x25519').privateKey;
					this.e2eIdentity = this.o.deviceId ? createE2EIdentity(this.o.deviceId, this.o.privateKey, this.e2ePrivateKey) : undefined;
					this.machineOrigin = undefined;
					ws.send(
						JSON.stringify({
							t: 'auth',
							protocol: this.speaks,
							deviceId: this.o.deviceId,
							sig: sign(this.o.privateKey, connectMessage(String(msg.nonce), this.o.deviceId ?? '')),
							...(this.speaks >= 3 ? { protocolSig: sign(this.o.privateKey, connectProtocolMessage(String(msg.nonce), this.o.deviceId ?? '', this.speaks)) } : {}),
							agent: this.o.agent ?? { name: 'whc-connector', version: '0.1.0' },
							features: [...(this.o.github ? ['github'] : []), ...(this.o.ssh ? ['ssh'] : []), ...(this.o.machineId ? ['pins-add'] : []), ...(this.o.homeLifecycle ? ['home-lifecycle'] : []), ...(this.o.machineId && this.o.targetEncryptionKey ? ['launch-envelope'] : []), ...(this.speaks >= 3 ? ['e2e', 'session-bind'] : []), ...(this.sealed ? ['sealed-origin'] : [])],
							...(this.o.machineId && this.o.targetEncryptionKey
								? {
									targetId: this.o.machineId,
									targetEncryptionKey: targetEncryptionPublicKey(this.o.targetEncryptionKey),
									targetEncryptionKeySig: sign(this.o.privateKey, targetEncryptionKeyMessage(this.o.machineId, targetEncryptionPublicKey(this.o.targetEncryptionKey)))
								}
								: {}),
							...(this.speaks >= 2 ? { pins: this.pins.map((p) => p.id) } : {}),
							...(this.speaks >= 3 && this.e2eIdentity ? { e2eKey: this.e2eIdentity.binding } : {})
						})
					);
					return;
				}
				if (msg.t === 'ready') {
					readyAt = Date.now();
					this.isReady = true;
					this.protocol = Math.min(Number(msg.protocol) || 1, this.speaks);
					// No silent downgrade: pinned, it refuses every session such a gateway relays.
					if (this.pins.length && this.protocol < 2) this.log('connector: the gateway cannot have sessions signed, so this machine refuses them');
					if (this.speaks >= 3 && this.protocol < 3 && !this.o.allowLegacyRelay) this.log('connector: this gateway lacks protocol-v3 E2E; plaintext application relay is refused');
					this.heartbeatMs = Number(msg.heartbeatMs) || 20_000;
					this.limits = { ...this.limits, ...(msg.limits as Partial<Limits>) };
					if (this.sealed) this.takeOrigin(msg);
					this.deadTimer = setInterval(() => {
						if (Date.now() - this.lastFrameAt > 3 * this.heartbeatMs) ws.terminate();
					}, this.heartbeatMs);
					if (this.o.activity) {
						void this.reportActivity();
						this.activityTimer = setInterval(() => void this.reportActivity(), this.o.activityMs ?? ACTIVITY_MS);
					}
					this.log('connector: online');
					this.originReady(msg);
					for (const m of this.undelivered.splice(0)) this.send(m);
					this.onReady?.();
					return;
				}
				this.onControl(msg);
			});
			ws.on('close', (code) => done(code));
			ws.on('error', (err) => {
				this.log(`connector: ${err.message}`);
				done(1006);
			});
		});
	}

	stop() {
		this.stopped = true;
		const origin = this.o.sealedOrigin;
		if (origin && managesCertificate(origin)) origin.stop();
		this.originServer?.close();
		this.ws?.close(1000);
	}

	/**
	 * §12.1, §12.7: the label a gateway that took `sealed-origin` hands over. The first is kept; any
	 * other needs pairing again. Without one the machine stays sealed and serves nothing. Only a
	 * `SealedOriginHandler` keeps its label this way; an `OriginCertificate` tracks its own (§12.2) via
	 * `originReady` below.
	 */
	private takeOrigin(msg: Record<string, unknown>) {
		const handler = this.o.sealedOrigin!;
		if (managesCertificate(handler)) return;
		const origin = msg.origin as { label?: unknown; domain?: unknown } | undefined;
		const domain = `m.${new URL(this.o.gateway).hostname}`;
		if (!Array.isArray(msg.features) || !msg.features.includes('sealed-origin') || !origin || typeof origin.label !== 'string' || !MACHINE_LABEL.test(origin.label) || origin.domain !== domain) {
			return this.log('connector: this gateway does not support sealed origins, so this machine serves nothing through it');
		}
		if (handler.label && handler.label !== origin.label) {
			return this.log(`connector: the gateway named this machine ${origin.label}, not ${handler.label}; pair it again to take a new name`);
		}
		if (!handler.label) {
			handler.label = origin.label;
			handler.onLabel?.(origin.label);
		}
		this.machineOrigin = { label: origin.label, domain };
		this.log(`connector: serves its own origin ${this.appOrigin}`);
	}

	/** §12.2, §12.7: a gateway that took `sealed-origin` names this machine's origin in `ready`. */
	private originReady(msg: Record<string, unknown>) {
		const origin = this.o.sealedOrigin;
		if (!origin || !managesCertificate(origin) || !this.o.deviceId) return;
		const given = msg.origin as { label?: unknown; domain?: unknown } | undefined;
		if (this.protocol < 3 || !Array.isArray(msg.features) || !msg.features.includes('sealed-origin') || typeof given?.label !== 'string' || typeof given.domain !== 'string') {
			return this.log('connector: this gateway does not support sealed origins');
		}
		const deviceId = this.o.deviceId;
		origin.ready({ label: given.label, domain: given.domain }, new URL(this.o.gateway).hostname, {
			deviceId,
			sign: (message) => sign(this.o.privateKey, message),
			send: (m) => this.send(m)
		});
		const serving = origin.serving();
		if (serving?.label !== given.label) return;
		this.machineOrigin = serving;
		this.log(`connector: serves its own origin ${this.appOrigin}`);
	}

	private async reportActivity() {
		try {
			const a = await this.o.activity!();
			this.send({ t: 'activity', cpu: a.cpu, tasks: a.tasks, ...(a.homes ? { homes: a.homes } : {}) });
		} catch (err) {
			this.log(`connector: could not read this machine's activity: ${(err as Error).message}`);
		}
	}

	private send(msg: Record<string, unknown>) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
	}

	private sendData(kind: number, id: number, payload: Uint8Array) {
		if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(encodeFrame(kind, id, payload));
	}

	private reset(id: number, code: ResetCode, extra: Record<string, unknown> = {}) {
		this.streams.delete(id);
		this.e2eHttpActive.delete(id);
		this.send({ t: 'reset', id, code, ...extra });
	}

	private abortAll() {
		const all = [...this.streams.values()];
		this.streams.clear();
		for (const s of all) s.abort();
	}

	private onControl(msg: Record<string, unknown>) {
		if (msg.t === 'ping') return this.send({ t: 'pong', ts: msg.ts });
		if (msg.t === 'pong') return;
		if (typeof msg.t === 'string' && (msg.t.startsWith('session.') || msg.t.startsWith('pins.'))) return this.onSigned(msg);
		if (msg.t === 'github.token' || msg.t === 'github.forget') return void this.onGithub(msg);
		if (msg.t === 'mates.update') return void this.onMates(msg);
		if (msg.t === 'home.command') return void this.homeCommand(msg);
		if (msg.t === 'home.inspect') return void this.inspectDrain(msg);
		if (msg.t === 'e2e.req') return void this.beginE2eHttp(msg);
		if (msg.t === 'e2e.ws') return void this.openE2eWebSocket(msg);
		if ((msg.t === 'req' || msg.t === 'ws') && this.sealed) {
			if (typeof msg.id === 'number') this.reset(msg.id, 'refused', { message: SEALED });
			return;
		}
		if (msg.t === 'cert.issued') {
			const origin = this.o.sealedOrigin;
			if (origin && managesCertificate(origin)) origin.answer(msg);
			return;
		}
		if ((msg.t === 'req' || msg.t === 'ws') && this.speaks >= 3 && !this.o.allowLegacyRelay) {
			if (typeof msg.id === 'number') this.reset(msg.id, 'refused', { message: 'protocol-v3 connector refuses plaintext application relay' });
			return;
		}
		const id = msg.id;
		if (typeof id !== 'number') return;
		if (msg.t === 'tcp') {
			if (this.streams.has(id)) return this.reset(id, 'protocol');
			if (this.streams.size >= this.limits.maxStreams) return this.reset(id, 'limit');
			const target = msg.target as TcpTarget | undefined;
			if (target?.kind === 'tls') {
				const refused = this.tlsRefusal(target);
				if (refused) {
					this.log(`connector: refused a TLS connection: ${refused}`);
					return this.reset(id, 'refused', { message: refused });
				}
				const client = msg.client as { ip?: unknown } | undefined;
				return this.openTls(id, target.host, typeof client?.ip === 'string' ? client.ip.slice(0, 64) : undefined);
			}
			// §6.8: only to this machine's own SSH server, and only when it carries SSH at all.
			if (!this.o.ssh || target?.kind !== 'ssh') {
				this.log('connector: refused a byte stream: this machine does not carry SSH');
				return this.reset(id, 'refused');
			}
			const refused = this.dialRefusal(msg.auth);
			if (refused) {
				this.log(`connector: refused an SSH connection: ${refused}`);
				return this.reset(id, 'refused', { message: refused });
			}
			return this.openTcp(id);
		}
		if (msg.t === 'req' || msg.t === 'ws') {
			if (this.streams.has(id)) return this.reset(id, 'protocol');
			if (this.streams.size >= this.limits.maxStreams) return this.reset(id, 'limit');
			const refused = this.refusal(msg);
			if (refused) {
				this.log(`connector: refused ${refused}`);
				this.reset(id, 'refused');
				// After the reset, so the stream is answered as refused before the gateway ends its session.
				const sessionId = (msg.relay as RelayContext | undefined)?.sessionId;
				if (refused === UNSIGNED && typeof sessionId === 'string') this.expire(sessionId);
				return;
			}
			this.note(msg.relay as RelayContext);
			return msg.t === 'req' ? this.openHttp(id, msg) : this.openWs(id, msg);
		}
		const s = this.streams.get(id);
		if (!s) return;
		if (msg.t === 'reset') {
			this.streams.delete(id);
			return s.abort();
		}
		s.onControl(msg);
	}

	/** §6.6: issue challenges, check signatures, forget ended sessions, and change pins. */
	private async inspectDrain(msg: Record<string, unknown>) {
		const targetId = msg.targetId;
		const requestId = msg.requestId;
		if (typeof targetId !== 'string' || targetId !== this.o.machineId || typeof requestId !== 'string' || !/^[0-9a-f-]{36}$/.test(requestId)) return;
		let report: DrainReport;
		try {
			report = this.o.homeLifecycle?.inspectDrain
				? await this.o.homeLifecycle.inspectDrain(targetId, requestId)
				: { safe: false, checkedAt: Date.now(), inFlightWork: 0, openWorkerEndpoints: 0, pendingRemoteReplies: 0, uncommittedWorktrees: 0, unbackedUpWorktrees: 0 };
		} catch {
			report = { safe: false, checkedAt: Date.now(), inFlightWork: 0, openWorkerEndpoints: 0, pendingRemoteReplies: 0, uncommittedWorktrees: 0, unbackedUpWorktrees: 0 };
		}
		this.send({ t: 'home.drain.result', targetId, requestId, report, signature: sign(this.o.privateKey, homeDrainReportMessage(targetId, requestId, report)) });
	}

	private sendHomeResult(requestId: string, result: HomeLifecycleResult) {
		const targetId = this.o.machineId ?? '';
		this.send({ t: 'home.result', targetId, requestId, result, signature: sign(this.o.privateKey, homeLifecycleResultMessage(targetId, requestId, result)) });
	}

	private async homeCommand(msg: Record<string, unknown>) {
		const intent = msg.intent as HomeIntent | undefined;
		if (!intent || typeof msg.requestId !== 'string' || msg.requestId !== intent.requestId) return;
		const refused = (message: string): HomeLifecycleResult => ({ ok: false, state: 'refused', requestId: intent.requestId, message });
		if (!validHomeIntent(intent) || intent.targetId !== this.o.machineId) return this.sendHomeResult(intent.requestId, refused('The target or intent is invalid or expired.'));
		const signer = msg.signer && typeof msg.signer === 'object' ? msg.signer as Record<string, unknown> : {};
		if (typeof signer.deviceId !== 'string' || typeof signer.key !== 'string' || typeof msg.signature !== 'string') return this.sendHomeResult(intent.requestId, refused('A client signature is required.'));
		const mates = this.mates && parseMateList(this.mates.content);
		if (
			!homeIntentSignerAllowed(intent, signer.deviceId, signer.key, mates) ||
			!verifyHomeIntent(intent, signer.key, msg.signature) ||
			intent.targetFingerprint !== deviceKeyFingerprint(publicKeyB64u(this.o.privateKey))
		) return this.sendHomeResult(intent.requestId, refused('The client, target key or signature is not trusted here.'));
		const hash = crypto.createHash('sha256').update(`${homeIntentMessage(intent)}\n${signer.deviceId}\n${signer.key}\n${msg.signature}`).digest('hex');
		const handler = this.o.homeLifecycle;
		if (!handler || !handler.loadResult || !handler.saveResult) return this.sendHomeResult(intent.requestId, refused('Durable target-side idempotency is not configured.'));
		let running = this.homeRunning.get(intent.requestId);
		if (!running) {
			running = this.runHomeCommand(intent, hash, handler, refused).finally(() => this.homeRunning.delete(intent.requestId));
			this.homeRunning.set(intent.requestId, running);
		}
		const receipt = await running;
		const result = receipt.hash === hash && validHomeLifecycleResult(receipt.result, intent.targetId, intent.requestId)
			? receipt.result
			: refused('This request id was already used for a different or invalid receipt.');
		this.sendHomeResult(intent.requestId, result);
	}

	private async runHomeCommand(intent: HomeIntent, hash: string, handler: HomeLifecycleHandler, refused: (message: string) => HomeLifecycleResult) {
		const saved = this.homeResults.get(intent.requestId) ?? await handler.loadResult(intent.requestId);
		if (saved) {
			this.homeResults.set(intent.requestId, saved);
			return saved;
		}
		let result: HomeLifecycleResult;
		try {
			if (intent.action === 'launch') {
				let credentials: HomeLaunchCredentials | undefined;
				let credentialsProblem: string | undefined;
				if (intent.credentialEnvelope) {
					if (!this.o.targetEncryptionKey || !this.o.credentialHome) {
						credentialsProblem = 'This target cannot open or install the launch credential envelope.';
					} else {
						let plaintext: Buffer | undefined;
						try {
							plaintext = openLaunchEnvelope(this.o.targetEncryptionKey, intent.credentialEnvelope);
							credentials = parseHomeLaunchCredentials(plaintext, intent);
							installHomeLaunchCredentials(this.o.credentialHome, credentials);
						} catch {
							credentialsProblem = 'The launch credential envelope is invalid or does not match this request.';
						} finally {
							plaintext?.fill(0);
						}
					}
				}
				result = credentialsProblem ? refused(credentialsProblem) : handler.launch ? await handler.launch(intent, credentials) : refused('The connector cannot launch homes.');
			} else {
				const report = handler.drain ? await handler.drain(intent) : undefined;
				if (!report || !isSafeDrainReport(report)) {
					result = { ...refused('The target cannot prove that the home is drained.'), ...(report ? { drain: report } : {}) };
				} else if (intent.action === 'drain') {
					result = { ok: true, state: 'draining', requestId: intent.requestId, drain: report };
				} else {
					result = handler.stop ? await handler.stop(intent, report) : refused('The connector cannot stop homes.');
					result = { ...result, drain: report };
				}
			}
			if (intent.action === 'launch' && intent.credentialEnvelope && result.message) result = { ...result, message: 'The target could not prepare the requested launch.' };
		} catch (error) {
			result = intent.action === 'launch' && intent.credentialEnvelope
				? refused('The target could not prepare the requested launch.')
				: refused(`The target lifecycle handler failed: ${(error as Error).message.slice(0, 160)}`);
		}
		result = { ...result, requestId: intent.requestId };
		if (!validHomeLifecycleResult(result, intent.targetId, intent.requestId)) result = refused('The target lifecycle handler returned an invalid result.');
		const receipt = { hash, result };
		this.homeResults.set(intent.requestId, receipt);
		if (this.homeResults.size > 1000) this.homeResults.delete(this.homeResults.keys().next().value!);
		await handler.saveResult(intent.requestId, hash, result);
		return receipt;
	}

	/** §6.6: issue challenges, check signatures, forget ended sessions, and change pins. */
	private onSigned(msg: Record<string, unknown>) {
		const sessionId = typeof msg.sessionId === 'string' && msg.sessionId.length <= 64 ? msg.sessionId : undefined;
		const ref = typeof msg.ref === 'string' && msg.ref.length <= 64 ? msg.ref : undefined;
		switch (msg.t) {
			case 'session.challenge':
				if (!sessionId) return;
				// §12.7: sealed, it signs nobody into the gateway's relay; the user signs in on its own origin.
				if (this.sealed) return this.send({ t: 'session.challenge', sessionId, challenge: null, error: `${SEALED}${this.appOrigin ? `, ${this.appOrigin}` : ''}` });
				return this.send({ t: 'session.challenge', sessionId, ...this.issue(`session:${sessionId}`, 'session') });
			case 'pins.challenge':
				if (!ref) return;
				return this.send({ t: 'pins.challenge', ref, ...this.issue(`pins:${ref}`, 'pins') });
			case 'session.verify': {
				if (!sessionId) return;
				// §11.2: at v3 the passkey signs the session over the client key that alone may seal into it.
				const clientKey = this.protocol >= 3 ? msg.clientKey : undefined;
				const problem = this.check(`session:${sessionId}`, 'session', msg.assertion, this.protocol >= 3 ? { clientKey } : undefined);
				if (problem) {
					this.log(`connector: refused to open session ${sessionId.slice(0, 8)}: ${problem}`);
					return this.send({ t: 'session.verified', sessionId, ok: false, reason: problem });
				}
				this.verified.delete(sessionId);
				this.verified.set(sessionId, { signedAt: Date.now(), usedAt: Date.now(), ...(typeof clientKey === 'string' ? { clientKey } : {}) });
				while (this.verified.size > MAX_VERIFIED) this.verified.delete(this.verified.keys().next().value!);
				this.log(`connector: session ${sessionId.slice(0, 8)} signed with a trusted passkey`);
				return this.send({ t: 'session.verified', sessionId, ok: true });
			}
			case 'session.end':
				if (sessionId) {
					this.verified.delete(sessionId);
					this.e2eReplay.endSession(this.o.deviceId ?? '', sessionId);
				}
				return;
			case 'pins.update': {
				if (!ref) return;
				const passkeys = parsePasskeys(msg.passkeys);
				const issued = this.spend(`pins:${ref}`, 'pins');
				const expect = (challenge: string) => assertionProblem(msg.assertion, { challenge, purpose: 'pins', origin: this.origin, passkeys: this.pins });
				// Only a passkey this machine already trusts may ask to change what it trusts: signed over
				// the challenge alone, or on a hosted machine (`pins-add`) over the new list itself.
				const bound = !!this.o.machineId && !!issued && !!passkeys && this.pins.length > 0 && !expect(pinsListChallenge(issued, passkeys));
				const problem = bound ? undefined : !issued ? NO_CHALLENGE : !this.pins.length ? 'this machine has no pinned passkeys' : (expect(issued) ?? (passkeys ? undefined : 'malformed passkeys'));
				if (problem || !passkeys) {
					this.log(`connector: kept its trusted passkeys: ${problem}`);
					return this.send({ t: 'pins.updated', ref, ok: false, reason: problem });
				}
				// A passkey it trusts signed exactly this list, and the list only adds to what it trusts:
				// nothing the signer couldn't already do, so it takes effect now. A hosted machine has no
				// one at it to approve a change there.
				if (bound && this.pins.every((p) => passkeys.some((q) => q.id === p.id && q.publicKey === p.publicKey && q.alg === p.alg))) {
					if (this.pending) this.decide(false, 'replaced');
					this.setPins(passkeys);
					return this.send({ t: 'pins.updated', ref, ok: true, pending: false, pins: this.pins.map((k) => k.id) });
				}
				// Even then it changes nothing until the user approves it here, so a signature the
				// gateway borrowed from another prompt can't change what this machine trusts on its own.
				if (this.pending) this.decide(false, 'replaced');
				this.hold({ ref, passkeys, requestedAt: Date.now() });
				this.log(`connector: a change of trusted passkeys waits for your approval here (whc-connector pins approve):`);
				for (const p of passkeys) this.log(`connector:   would trust ${p.name || p.id.slice(0, 8)} ${passkeyFingerprint(p.publicKey)}`);
				return this.send({ t: 'pins.updated', ref, ok: true, pending: true });
			}
		}
	}

	/** §6.7: the owner's GitHub credentials, to sign the machine's tools in with, or out again. */
	private async onGithub(msg: Record<string, unknown>) {
		const ref = typeof msg.ref === 'string' && msg.ref.length <= 64 ? msg.ref : undefined;
		if (!ref) return;
		const github = this.o.github;
		if (msg.t === 'github.forget') {
			if (github) {
				await github.forget().catch((err) => this.log(`connector: could not sign GitHub out: ${(err as Error).message}`));
				this.log('connector: signed GitHub out');
			}
			return this.send({ t: 'github.forgotten', ref });
		}
		const grant = githubGrant(msg);
		if (!github) return this.send({ t: 'github.stored', ref, ok: false, reason: 'this machine does not take GitHub credentials' });
		if (!grant) return this.send({ t: 'github.stored', ref, ok: false, reason: 'malformed credentials' });
		try {
			await github.store(grant);
		} catch (err) {
			const reason = truncateReason((err as Error).message);
			this.log(`connector: could not sign GitHub in as ${grant.login}: ${reason}`);
			return this.send({ t: 'github.stored', ref, ok: false, reason });
		}
		this.log(`connector: signed GitHub in as ${grant.login}`);
		this.send({ t: 'github.stored', ref, ok: true });
	}

	/** The computers that may reach the SSH server now (§6.8). */
	get mateComputers(): MateComputer[] {
		if (!this.mates) return [];
		const forgotten = new Set(this.mates.forgotten);
		return (parseMateList(this.mates.content)?.computers ?? []).filter((c) => !forgotten.has(c.id));
	}

	/**
	 * §6.8: a mate list takes effect only when a passkey this machine pinned signed exactly that list,
	 * and only if it is newer than the one it has. What the gateway says on its own (`forget`) can only
	 * take computers away. Then their SSH keys are the only ones that may log in through the gateway.
	 */
	private async onMates(msg: Record<string, unknown>) {
		const ref = typeof msg.ref === 'string' && msg.ref.length <= 64 ? msg.ref : undefined;
		if (!ref) return;
		const no = (reason: string) => {
			this.log(`connector: kept the computers it lets in over SSH: ${reason}`);
			this.send({ t: 'mates.updated', ref, ok: false, reason, version: this.mates?.version ?? 0 });
		};
		const ssh = this.o.ssh;
		if (!ssh) return no('this machine does not carry SSH');
		let next = this.mates;
		if (msg.content !== undefined) {
			const content = msg.content;
			const list = parseMateList(content);
			if (!list || typeof content !== 'string') return no('a malformed list');
			if (!this.o.machineId || list.machine !== this.o.machineId) return no('the list is for another machine');
			if (next && list.version < next.version) return no(`the list is older than the one it has (${list.version} < ${next.version})`);
			if (!next || list.version > next.version) {
				if (!this.pins.length) return no('this machine has no pinned passkeys, so it cannot check who approved the list');
				const problem = assertionProblem(msg.assertion, { challenge: mateListChallenge(content), purpose: 'mates', origin: this.origin, passkeys: this.pins });
				if (problem) return no(`the list is not signed by a passkey it trusts (${problem})`);
				next = { content, version: list.version, forgotten: [] };
			}
		}
		if (!next) return no('it has no list yet');
		const ids = new Set(parseMateList(next.content)!.computers.map((c) => c.id));
		const forget = Array.isArray(msg.forget) ? msg.forget.filter((id): id is string => typeof id === 'string' && ids.has(id)) : [];
		next = { ...next, forgotten: [...new Set([...next.forgotten, ...forget])] };
		const before = this.mates;
		this.mates = next;
		const computers = this.mateComputers;
		try {
			const hostKeys = (await ssh.authorize(computers.map((c) => ({ id: c.id, publicKey: c.ssh })))).slice(0, 8);
			if (before?.version !== next.version || before.forgotten.length !== next.forgotten.length) {
				this.o.onMates?.(next);
				this.log(`connector: ${computers.length} computer${computers.length === 1 ? '' : 's'} may reach this machine over SSH${computers.length ? `: ${computers.map((c) => c.name || c.id.slice(0, 8)).join(', ')}` : ''}`);
			}
			// Signed with this machine's device key, so a computer can check them whatever relays them.
			this.send({ t: 'mates.updated', ref, ok: true, version: next.version, hostKeys, hostKeysSig: sign(this.o.privateKey, hostKeysMessage(this.o.machineId ?? '', hostKeys)) });
		} catch (err) {
			this.mates = before;
			no(`could not write its SSH keys: ${truncateReason((err as Error).message)}`);
		}
	}

	/** §6.8: why a dial is refused, if it is: it must be signed, freshly and once, by a computer on the list. */
	private dialRefusal(auth: unknown): string | undefined {
		const a = auth && typeof auth === 'object' ? (auth as Record<string, unknown>) : {};
		if (!this.o.machineId) return 'this machine does not know its own id';
		const computer = this.mateComputers.find((c) => c.id === a.deviceId);
		if (!computer) return 'not from a computer its owner approved';
		const now = Date.now();
		if (typeof a.ts !== 'number' || Math.abs(now - a.ts) > MATE_DIAL_SKEW_MS) return 'the dial is too old or from a computer whose clock is wrong';
		if (typeof a.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(a.nonce) || typeof a.sig !== 'string') return 'a malformed dial';
		for (const [n, until] of this.dialNonces) if (until < now) this.dialNonces.delete(n);
		if (this.dialNonces.has(a.nonce)) return 'the dial was used before';
		if (!verify(computer.key, mateDialMessage(this.o.machineId, computer.id, a.ts, a.nonce), a.sig)) return 'a bad signature';
		this.dialNonces.set(a.nonce, a.ts + MATE_DIAL_SKEW_MS);
		return undefined;
	}

	/** The signed pins change waiting for the user's approval on this machine, if any. */
	get pendingPins(): PendingPins | undefined {
		return this.pending;
	}

	/** The user approved the waiting pins change here: trust its passkeys from now on. */
	approvePins(ref?: string): boolean {
		const p = this.pending;
		if (!p || (ref !== undefined && ref !== p.ref)) return false;
		this.setPins(p.passkeys);
		this.decide(true);
		return true;
	}

	/** The user rejected the waiting pins change here: keep the passkeys trusted now. */
	rejectPins(ref?: string): boolean {
		if (!this.pending || (ref !== undefined && ref !== this.pending.ref)) return false;
		this.decide(false, 'rejected');
		return true;
	}

	private hold(p: PendingPins) {
		this.pending = p;
		clearTimeout(this.pendingTimer);
		this.pendingTimer = setTimeout(() => this.decide(false, 'expired'), Math.max(0, p.requestedAt + PENDING_PINS_MS - Date.now()));
		this.pendingTimer.unref();
		this.o.onPinsPending?.(p);
	}

	/** Ends the waiting pins change and tells the gateway, now or once the socket is ready (§6.6). */
	private decide(approved: boolean, reason?: 'rejected' | 'expired' | 'replaced') {
		const p = this.pending;
		if (!p) return;
		this.pending = undefined;
		clearTimeout(this.pendingTimer);
		this.o.onPinsPending?.(undefined);
		if (!approved) this.log(`connector: the change of trusted passkeys was ${reason}; it still trusts the same ones`);
		const msg = { t: 'pins.decided', ref: p.ref, approved, ...(approved ? {} : { reason }), pins: this.pins.map((k) => k.id) };
		if (this.isReady && this.ws?.readyState === WebSocket.OPEN) this.send(msg);
		else this.undelivered.push(msg);
	}

	/** A fresh challenge for one session or pins update, and the passkeys that may sign it. */
	private issue(key: string, purpose: ChallengePurpose): Record<string, unknown> {
		if (!this.pins.length) return { challenge: null, error: 'this machine has no pinned passkeys' };
		const now = Date.now();
		for (const [k, c] of this.challenges) if (c.expires < now) this.challenges.delete(k);
		const challenge = newChallenge(purpose);
		this.challenges.delete(key);
		this.challenges.set(key, { challenge, purpose, expires: now + CHALLENGE_TTL_MS });
		while (this.challenges.size > MAX_CHALLENGES) this.challenges.delete(this.challenges.keys().next().value!);
		return { challenge, credentials: this.pins.map((p) => p.id) };
	}

	/** Spends the challenge issued under `key`: it, if it is still live and for `purpose`. */
	private spend(key: string, purpose: ChallengePurpose): string | undefined {
		const issued = this.challenges.get(key);
		this.challenges.delete(key);
		return issued && issued.expires >= Date.now() && issued.purpose === purpose ? issued.challenge : undefined;
	}

	/**
	 * Spends the challenge issued under `key` and checks the assertion against it and the current pins
	 * (§2.1). With `bind`, the assertion must sign the session over that client key instead (§11.2).
	 */
	private check(key: string, purpose: ChallengePurpose, assertion: unknown, bind?: { clientKey: unknown }): string | undefined {
		const issued = this.spend(key, purpose);
		if (!issued) return NO_CHALLENGE;
		if (!this.pins.length) return 'this machine has no pinned passkeys';
		if (!bind) return assertionProblem(assertion, { challenge: issued, purpose, origin: this.origin, passkeys: this.pins });
		if (!isE2EClientKey(bind.clientKey)) return 'the session is not bound to a client key';
		return assertionProblem(assertion, { challenge: sessionBindingChallenge(issued, bind.clientKey), purpose: 'boundSession', origin: this.origin, passkeys: this.pins });
	}

	/**
	 * §11.2: whether a pinned machine refuses a sealed stream because it doesn't come from the client
	 * key its session's passkey signature bound. A party that has only what the gateway holds can't
	 * seal with that key.
	 */
	private unbound(msg: Record<string, unknown>, envelope: E2EEnvelope): boolean {
		if (!this.pins.length) return false;
		const sessionId = (msg.relay as RelayContext | undefined)?.sessionId;
		return sessionId !== msg.sessionId || this.verified.get(sessionId as string)?.clientKey !== envelope.clientKey;
	}

	private beginE2eHttp(msg: Record<string, unknown>) {
		const id = msg.id;
		const fail = (code: ResetCode) => {
			if (typeof id === 'number') this.reset(id, code);
		};
		if (this.protocol < 3 || !this.e2eIdentity || typeof id !== 'number' || typeof msg.sessionId !== 'string' ||
			typeof msg.streamId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(msg.streamId) || this.e2eHttpActive.size >= 8) return fail('limit');
		const chunks: Buffer[] = [];
		let size = 0;
		let finished = false;
		const cleanup = () => {
			finished = true;
			this.streams.delete(id);
			this.e2eHttpActive.delete(id);
		};
		this.e2eHttpActive.add(id);
		this.streams.set(id, {
			onControl: (control) => {
				if (finished) return;
				if (control.t === 'reset') return cleanup();
				if (control.t !== 'e2e.req.end' || control.streamId !== msg.streamId) return fail('protocol');
				let envelope: unknown;
				try {
					envelope = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
				} catch {
					return fail('protocol');
				}
				if (!isE2EEnvelope(envelope)) return fail('protocol');
				this.streams.delete(id);
				finished = true;
				void this.openE2eHttp(msg, envelope);
			},
			onData: (kind, payload) => {
				if (finished || kind !== FRAME_E2E || size + payload.length > 45 * 1024 * 1024) return fail('too_large');
				chunks.push(payload);
				size += payload.length;
				this.send({ t: 'credit', id, bytes: payload.length });
			},
			abort: cleanup
		});
	}

	private async openE2eHttp(msg: Record<string, unknown>, envelope: E2EEnvelope) {
		const id = msg.id;
		let localReq: http.ClientRequest | undefined;
		let cancelled = false;
		const cleanup = () => {
			cancelled = true;
			localReq?.destroy();
			this.streams.delete(id as number);
			this.e2eHttpActive.delete(id as number);
		};
		const fail = (code: ResetCode) => {
			if (typeof id === 'number') {
				cleanup();
				this.reset(id, code);
			}
		};
		if (this.protocol < 3 || !this.e2eIdentity || typeof id !== 'number' || typeof msg.sessionId !== 'string' || !isE2EEnvelope(envelope)) return fail('protocol');
		if (this.unbound(msg, envelope)) return fail('refused');
		const context = { deviceId: this.o.deviceId ?? '', sessionId: msg.sessionId, streamId: String(msg.streamId), direction: 'client-to-target' as const };
		let request: Record<string, unknown>;
		try {
			const plaintext = openAtTarget(this.e2eIdentity, context, envelope);
			if (!this.e2eReplay.accept(context, envelope.sequence)) return fail('protocol');
			const parsed: unknown = JSON.parse(plaintext.toString('utf8'));
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fail('protocol');
			request = parsed as Record<string, unknown>;
		} catch {
			return fail('refused');
		}
		const target = msg.target as Target | undefined;
		const relay = msg.relay as RelayContext | undefined;
		const path = request.path;
		const headers = request.headers;
		const body = request.body;
		if ((request.originChecked !== undefined && typeof request.originChecked !== 'boolean') || typeof request.method !== 'string' || !/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(request.method) ||
			typeof path !== 'string' || path.length > LIMITS.maxPath || !path.startsWith('/') || path.startsWith('//') || /[\\\\\x00-\x1f\x7f]/.test(path) ||
			!isValidHeaderList(headers) || typeof body !== 'string' || !/^(?:[A-Za-z0-9_-]{0,})$/.test(body)) return fail('protocol');
		let bodyBytes: Buffer;
		try {
			bodyBytes = fromB64u(body);
		} catch {
			return fail('protocol');
		}
		if (bodyBytes.length > E2E_MAX_HTTP_BODY) return fail('too_large');
		const synthetic = { target, path, relay, originChecked: request.originChecked === true } as Record<string, unknown>;
		const refused = this.refusal(synthetic);
		if (refused) return fail('refused');
		const local = this.local(target!);
		const requestHeaders = this.localHeaders({ ...synthetic, headers }, local.host);
		this.note(relay);
		this.streams.set(id, { onControl: (control) => { if (control.t === 'reset') cleanup(); }, onData: () => fail('protocol'), abort: cleanup });
		const req = http.request({ hostname: local.hostname, port: local.port, method: request.method, path, headers: requestHeaders, setHost: false }, (res) => {
			if (cancelled) return res.destroy();
			const chunks: Buffer[] = [];
			let size = 0;
			res.on('data', (chunk: Buffer) => {
				if (cancelled) return;
				size += chunk.length;
				if (size > E2E_MAX_HTTP_BODY) return res.destroy(new Error('response too large'));
				chunks.push(chunk);
			});
			res.on('end', () => {
				if (cancelled) return;
				try {
					const responseHeaders: HeaderList = [];
					const own = `http://${local.host}`;
					for (const [name, original] of headerPairs(res.rawHeaders)) {
						if (HOP_BY_HOP.has(name)) continue;
						if (name === 'set-cookie' && original.split('=', 1)[0]!.trim().startsWith('__Host-whc_')) continue;
						let value = name === 'set-cookie' ? original.replace(/;\s*domain=[^;]*/gi, '') : original;
						if (name === 'location' && (value.startsWith(`${own}/`) || value === own)) value = value.slice(own.length) || '/';
						responseHeaders.push([name, value]);
					}
					const response = Buffer.from(JSON.stringify({ status: res.statusCode ?? 502, headers: responseHeaders, body: b64u(Buffer.concat(chunks)) }));
					const responseContext = { ...context, direction: 'target-to-client' as const };
					const sealed = sealAtTarget(this.e2eIdentity!, responseContext, envelope, 0, response);
					const transfer = Buffer.from(JSON.stringify(sealed));
					this.send({ t: 'e2e.res.start', id, streamId: msg.streamId, keyId: sealed.keyId, clientKey: sealed.clientKey, sequence: sealed.sequence, length: transfer.length });
					let offset = 0;
					let uncredited = 0;
					let ended = false;
					const finish = () => {
						this.streams.delete(id);
						this.e2eHttpActive.delete(id);
					};
					const pump = () => {
						while (offset < transfer.length && uncredited < this.limits.window) {
							const end = Math.min(transfer.length, offset + this.limits.maxFrame, offset + this.limits.window - uncredited);
							const part = transfer.subarray(offset, end);
							this.sendData(FRAME_E2E, id, part);
							offset = end;
							uncredited += part.length;
						}
						if (offset === transfer.length && !ended) {
							ended = true;
							this.send({ t: 'e2e.res.end', id, streamId: msg.streamId });
							finish();
						}
					};
					this.streams.set(id, {
						onControl: (control) => {
							if (control.t === 'reset') return finish();
							if (control.t === 'credit') {
							uncredited = Math.max(0, uncredited - (Number(control.bytes) || 0));
							pump();
						}
						},
						onData: () => fail('protocol'),
						abort: finish
					});
					pump();
				} catch {
					fail('internal');
				}
			});
			res.on('error', () => fail('unreachable'));
		});
		localReq = req;
		req.setTimeout(E2E_HTTP_TIMEOUT_MS, () => fail('timeout'));
		req.on('error', () => { if (!cancelled) fail('unreachable'); });
		req.end(bodyBytes);
	}

	private async openE2eWebSocket(msg: Record<string, unknown>) {
		const id = msg.id;
		const fail = (code: ResetCode, extra: Record<string, unknown> = {}) => {
			if (typeof id === 'number') this.reset(id, code, extra);
		};
		if (this.protocol < 3 || !this.e2eIdentity || typeof id !== 'number' || typeof msg.sessionId !== 'string' ||
			typeof msg.streamId !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(msg.streamId) || !isE2EEnvelope(msg.envelope)) return fail('protocol');
		const requestEnvelope = msg.envelope;
		if (this.unbound(msg, requestEnvelope)) return fail('refused');
		const context = { deviceId: this.o.deviceId ?? '', sessionId: msg.sessionId, streamId: msg.streamId, direction: 'client-to-target' as const };
		let init: Record<string, unknown>;
		try {
			const plaintext = openAtTarget(this.e2eIdentity, context, requestEnvelope);
			if (requestEnvelope.sequence !== 0 || !this.e2eReplay.accept(context, requestEnvelope.sequence)) return fail('protocol');
			init = JSON.parse(plaintext.toString('utf8'));
		} catch {
			return fail('refused');
		}
		const target = msg.target as Target | undefined;
		const relay = msg.relay as RelayContext | undefined;
		if (typeof init.path !== 'string' || init.path.length > LIMITS.maxPath || !init.path.startsWith('/') || init.path.startsWith('//') || /[\\\\\x00-\x1f\x7f]/.test(init.path) ||
			!isValidHeaderList(init.headers) || !Array.isArray(init.protocols) || init.protocols.length > 32 ||
			!init.protocols.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 128 && /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(p))) return fail('protocol');
		const refusal = this.refusal({ target, path: init.path, relay });
		if (refusal) return fail('refused');
		const localTarget = this.local(target!);
		const headers = this.localHeaders({ headers: init.headers, relay, originChecked: init.originChecked === true }, localTarget.host, { websocket: true });
		delete headers.origin;
		const local = new WebSocket(`ws://${localTarget.hostname}:${localTarget.port}${init.path}`, init.protocols as string[], {
			headers,
			origin: init.originChecked === true ? `http://${localTarget.host}` : undefined,
			perMessageDeflate: false,
			maxPayload: this.limits.maxWsMessage
		});
		this.note(relay);
		const window = this.limits.window;
		let open = false;
		let finished = false;
		let sentUncredited = 0;
		let pendingCredit = 0;
		let responseSequence = 0;
		const contextOut = { ...context, direction: 'target-to-client' as const };
		this.streams.set(id, {
			onControl: (m) => {
				if (m.t === 'ws.close') {
					finished = true;
					this.streams.delete(id);
					local.close(wireCloseCode(Number(m.code) || 1000));
				} else if (m.t === 'credit') {
					sentUncredited = Math.max(0, sentUncredited - (Number(m.bytes) || 0));
					if (sentUncredited < window && local.isPaused) local.resume();
				}
			},
			onData: (kind, payload) => {
				if (!open || kind !== FRAME_E2E || payload.length > this.limits.maxWsMessage) return fail('protocol');
				let envelope;
				let message: Record<string, unknown>;
				try {
					envelope = JSON.parse(payload.toString('utf8'));
					if (!isE2EEnvelope(envelope) || envelope.clientKey !== requestEnvelope.clientKey) return fail('protocol');
					const inputContext = { ...context, direction: 'client-to-target' as const };
					const plaintext = openAtTarget(this.e2eIdentity!, inputContext, envelope);
					if (!this.e2eReplay.accept(inputContext, envelope.sequence)) return fail('protocol');
					message = JSON.parse(plaintext.toString('utf8'));
				} catch {
					return fail('refused');
				}
				if (typeof message.binary !== 'boolean' || typeof message.data !== 'string' || !/^(?:[A-Za-z0-9_-]{0,})$/.test(message.data)) return fail('protocol');
				const data = fromB64u(message.data);
				if (data.length > E2E_MAX_WS_MESSAGE) return fail('too_large');
				local.send(data, { binary: message.binary }, () => {
					pendingCredit += payload.length;
					if (pendingCredit >= CREDIT_BATCH || local.bufferedAmount === 0) {
						this.send({ t: 'credit', id, bytes: pendingCredit });
						pendingCredit = 0;
					}
				});
			},
			abort: () => {
				finished = true;
				local.terminate();
			}
		});
		local.on('open', () => {
			open = true;
			this.send({ t: 'ws.accept', id, protocol: null });
		});
		local.on('unexpected-response', (_request, res) => {
			finished = true;
			this.reset(id, 'refused', { status: res.statusCode });
			local.terminate();
		});
		local.on('message', (data: RawData, binary: boolean) => {
			if (finished) return;
			const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
			if (bytes.length > E2E_MAX_WS_MESSAGE) {
				this.reset(id, 'too_large');
				local.terminate();
				return;
			}
			try {
				const plaintext = Buffer.from(JSON.stringify({ binary, data: b64u(bytes) }));
				const envelope = sealAtTarget(this.e2eIdentity!, contextOut, requestEnvelope, responseSequence++, plaintext);
				const payload = Buffer.from(JSON.stringify(envelope));
				this.sendData(FRAME_E2E, id, payload);
				sentUncredited += payload.length;
				if (sentUncredited >= window) local.pause();
			} catch {
				this.reset(id, 'internal');
				local.terminate();
			}
		});
		local.on('close', (code) => {
			if (finished) return;
			finished = true;
			this.streams.delete(id);
			this.send({ t: 'ws.close', id, code: wireCloseCode(code), reason: '' });
		});
		local.on('error', () => {
			if (finished) return;
			finished = true;
			this.reset(id, open ? 'internal' : 'unreachable');
		});
	}

	private onBinary(buf: Buffer) {
		const f = decodeFrame(buf);
		if (!f) return;
		const s = this.streams.get(f.id);
		if (!s) return;
		if (f.kind < 1 || f.kind > (this.protocol >= 3 ? FRAME_E2E : FRAME_WS_BINARY)) {
			this.reset(f.id, 'protocol');
			return s.abort();
		}
		s.onData(f.kind, f.payload);
	}

	private note(relay: RelayContext | undefined) {
		if (!relay?.sessionId) return;
		const now = Date.now();
		const s = this.sessions.get(relay.sessionId) ?? { user: relay.user?.name ?? '', first: now, last: now, requests: 0 };
		s.last = now;
		s.requests++;
		if (!this.sessions.has(relay.sessionId)) this.log(`connector: relay session ${relay.sessionId.slice(0, 8)} opened by ${s.user}`);
		this.sessions.set(relay.sessionId, s);
	}

	/** Stops serving a session and tells the gateway once, so it ends there too and the user can sign in again (§6.6). */
	private expire(sessionId: string) {
		this.verified.delete(sessionId);
		if (this.expired.has(sessionId) || this.protocol < 2) return;
		this.expired.add(sessionId);
		while (this.expired.size > MAX_VERIFIED) this.expired.delete(this.expired.values().next().value!);
		this.send({ t: 'session.expired', sessionId });
	}

	/** §6.4: what the connector refuses. */
	private refusal(msg: Record<string, unknown>): string | undefined {
		if (this.pins.length) {
			// §6.6: pinned, it serves only sessions a trusted passkey signed, while they are in use, for
			// at most 30 days.
			const sessionId = (msg.relay as RelayContext | undefined)?.sessionId;
			const v = typeof sessionId === 'string' ? this.verified.get(sessionId) : undefined;
			const now = Date.now();
			if (!v || now - v.signedAt > VERIFIED_SESSION_MS || now - v.usedAt > VERIFIED_IDLE_MS) return UNSIGNED;
			v.usedAt = now;
		}
		const target = msg.target as Target | undefined;
		if (!target || (target.kind !== 'app' && target.kind !== 'port')) return 'bad target';
		const appPort = Number(new URL(this.o.app).port || 80);
		if (target.kind === 'port') {
			const allowed = new Set(this.o.allowedPorts?.() ?? []);
			if (!Number.isInteger(target.port) || target.port === appPort || !allowed.has(target.port)) return `port ${target.port}`;
		}
		let path = String(msg.path ?? '');
		try {
			path = decodeURIComponent(path);
		} catch {
			// keep it raw
		}
		if (!path.startsWith('/')) return 'bad path';
		if (path.toLowerCase().startsWith('/api/wheelhouse/restart')) return 'restart';
		return undefined;
	}

	private local(target: Target): { host: string; hostname: string; port: number } {
		if (target.kind === 'app') {
			const u = new URL(this.o.app);
			const port = Number(u.port || 80);
			return { host: `${u.hostname}:${port}`, hostname: u.hostname, port };
		}
		return { host: `localhost:${target.port}`, hostname: 'localhost', port: target.port };
	}

	/** §6.3 steps 1–3. */
	private localHeaders(msg: Record<string, unknown>, host: string, opts: { websocket?: boolean } = {}): Record<string, string | string[]> {
		const headers: Record<string, string | string[]> = {};
		const relay = msg.relay as RelayContext;
		for (const [k, v] of (msg.headers as HeaderList) ?? []) {
			if (HOP_BY_HOP.has(k) || k === 'host' || k === 'origin' || k.startsWith('x-wheelhouse-remote')) continue;
			if (opts.websocket && k.startsWith('sec-websocket-')) continue;
			const prev = headers[k];
			headers[k] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : k === 'cookie' ? `${prev}; ${v}` : [prev, v];
		}
		headers.host = host;
		if (msg.originChecked === true) headers.origin = `http://${host}`;
		headers['x-wheelhouse-remote'] = '1';
		headers['x-wheelhouse-remote-user'] = relay?.user?.id ?? '';
		headers['x-wheelhouse-remote-session'] = relay?.sessionId ?? '';
		headers['x-wheelhouse-remote-origin'] = relay?.origin ?? '';
		headers['x-wheelhouse-remote-preview'] = relay?.previewOrigin ?? '';
		return headers;
	}

	private openHttp(id: number, msg: Record<string, unknown>) {
		const target = this.local(msg.target as Target);
		const window = this.limits.window;
		let sentUncredited = 0;
		let pendingCredit = 0;
		let finished = false;
		let localRes: http.IncomingMessage | undefined;

		const req = http.request({
			hostname: target.hostname,
			port: target.port,
			method: String(msg.method ?? 'GET'),
			path: String(msg.path ?? '/'),
			headers: this.localHeaders(msg, target.host),
			setHost: false
		});
		const stream: LocalStream = {
			onControl: (m) => {
				if (m.t === 'req.end') req.end();
				else if (m.t === 'credit') {
					sentUncredited = Math.max(0, sentUncredited - (Number(m.bytes) || 0));
					if (localRes && sentUncredited < window && localRes.isPaused()) localRes.resume();
				}
			},
			onData: (kind, payload) => {
				if (kind !== FRAME_HTTP) return this.reset(id, 'protocol');
				req.write(payload, () => {
					pendingCredit += payload.length;
					if (pendingCredit >= CREDIT_BATCH || req.writableLength === 0) {
						this.send({ t: 'credit', id, bytes: pendingCredit });
						pendingCredit = 0;
					}
				});
			},
			abort: () => {
				finished = true;
				req.destroy();
			}
		};
		this.streams.set(id, stream);
		if (msg.body !== true) req.end();

		req.on('response', (res) => {
			localRes = res;
			const headers = headerPairs(res.rawHeaders).filter(([k]) => !HOP_BY_HOP.has(k));
			const own = `http://${target.host}`;
			for (const h of headers) {
				if (h[0] === 'location' && (h[1].startsWith(`${own}/`) || h[1] === own)) h[1] = h[1].slice(own.length) || '/';
			}
			this.send({ t: 'res', id, status: res.statusCode ?? 502, headers });
			res.on('data', (chunk: Buffer) => {
				if (finished) return;
				for (let off = 0; off < chunk.length; off += this.limits.maxFrame) {
					const part = chunk.subarray(off, off + this.limits.maxFrame);
					this.sendData(FRAME_HTTP, id, part);
					sentUncredited += part.length;
				}
				if (sentUncredited >= window) res.pause();
			});
			res.on('end', () => {
				if (finished) return;
				finished = true;
				this.streams.delete(id);
				this.send({ t: 'res.end', id });
			});
			res.on('error', () => {
				if (finished) return;
				finished = true;
				this.reset(id, 'unreachable');
			});
		});
		req.on('error', () => {
			if (finished) return;
			finished = true;
			this.reset(id, localRes ? 'cancelled' : 'unreachable');
		});
	}

	/**
	 * §6.8: a byte stream to the SSH server on 127.0.0.1. Each side half-closes with `tcp.end`; the
	 * stream is done once both have.
	 */
	private openTcp(id: number) {
		const window = this.limits.window;
		let sentUncredited = 0;
		let pendingCredit = 0;
		let open = false;
		let finished = false;
		let localEnded = false;
		let peerEnded = false;
		const sock = net.connect({ host: '127.0.0.1', port: this.o.ssh!.port, allowHalfOpen: true });
		const timer = setTimeout(() => fail('unreachable'), TCP_CONNECT_MS);
		const fail = (code: ResetCode) => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			this.reset(id, code);
			sock.destroy();
		};
		const maybeDone = () => {
			if (!localEnded || !peerEnded || finished) return;
			finished = true;
			this.streams.delete(id);
		};
		this.streams.set(id, {
			onControl: (m) => {
				if (m.t === 'tcp.end') {
					if (!open || peerEnded) return fail('protocol');
					peerEnded = true;
					sock.end();
					maybeDone();
				} else if (m.t === 'credit') {
					sentUncredited = Math.max(0, sentUncredited - (Number(m.bytes) || 0));
					if (sentUncredited < window && sock.isPaused()) sock.resume();
				}
			},
			onData: (kind, payload) => {
				if (!open || peerEnded || kind !== FRAME_HTTP) return fail('protocol');
				sock.write(payload, () => {
					pendingCredit += payload.length;
					if (pendingCredit >= CREDIT_BATCH || sock.writableLength === 0) {
						this.send({ t: 'credit', id, bytes: pendingCredit });
						pendingCredit = 0;
					}
				});
			},
			abort: () => {
				finished = true;
				clearTimeout(timer);
				sock.destroy();
			}
		});
		sock.on('connect', () => {
			if (finished) return;
			open = true;
			clearTimeout(timer);
			this.send({ t: 'tcp.accept', id });
		});
		sock.on('data', (chunk: Buffer) => {
			if (finished) return;
			for (let off = 0; off < chunk.length; off += this.limits.maxFrame) {
				const part = chunk.subarray(off, off + this.limits.maxFrame);
				this.sendData(FRAME_HTTP, id, part);
				sentUncredited += part.length;
			}
			if (sentUncredited >= window) sock.pause();
		});
		sock.on('end', () => {
			if (finished || localEnded) return;
			localEnded = true;
			this.send({ t: 'tcp.end', id });
			maybeDone();
		});
		sock.on('error', () => fail(open ? 'internal' : 'unreachable'));
		sock.on('close', () => {
			if (!finished) fail('cancelled');
		});
	}

	/** §12.3: why this machine won't take a `tls` stream for `target`, or undefined when it will. */
	private tlsRefusal(target: { host?: unknown }): string | undefined {
		if (!this.sealed) return 'this machine does not serve its own origin';
		if (!this.machineOrigin) return 'this machine has no name from this gateway';
		const name = typeof target.host === 'string' ? machineHost(target.host, this.machineOrigin.domain) : undefined;
		if (name?.label !== this.machineOrigin.label) return 'not one of this machine\'s names';
		const handler = this.o.sealedOrigin!;
		if (managesCertificate(handler) ? !handler.current() : !handler.hasCertificate()) return 'this machine has no valid certificate yet';
		return undefined;
	}

	/**
	 * §12.3: a browser's TLS connection to this machine, handed to its TLS server as a duplex. The
	 * stream's window is `limits.tlsWindow`; it is done once both sides have sent `tcp.end`.
	 */
	private openTls(id: number, host: string, ip: string | undefined) {
		const window = this.limits.tlsWindow ?? TLS_WINDOW;
		let sentUncredited = 0;
		let recvUncredited = 0;
		let pendingCredit = 0;
		/** Bytes pushed while the reader was full, credited once it reads again. */
		let heldCredit = 0;
		let finished = false;
		let localEnded = false;
		let peerEnded = false;
		/** What is left of a write, sent as the gateway's credit allows. */
		let waiting: { chunk: Buffer; callback: () => void } | undefined;
		const pump = () => {
			while (waiting && sentUncredited < window && !finished) {
				const part = waiting.chunk.subarray(0, this.limits.maxFrame);
				waiting.chunk = waiting.chunk.subarray(part.length);
				this.sendData(FRAME_HTTP, id, part);
				sentUncredited += part.length;
				if (!waiting.chunk.length) {
					const { callback } = waiting;
					waiting = undefined;
					callback();
				}
			}
		};
		const credit = (n: number) => {
			recvUncredited -= n;
			pendingCredit += n;
			if (finished || (pendingCredit < CREDIT_BATCH && recvUncredited > 0)) return;
			this.send({ t: 'credit', id, bytes: pendingCredit });
			pendingCredit = 0;
		};
		const fail = (code: ResetCode) => {
			if (finished) return;
			finished = true;
			this.reset(id, code);
			stream.destroy();
		};
		const maybeDone = () => {
			if (!localEnded || !peerEnded || finished) return;
			finished = true;
			this.streams.delete(id);
		};
		const stream = new Duplex({
			allowHalfOpen: true,
			read: () => {
				const n = heldCredit;
				heldCredit = 0;
				if (n) credit(n);
			},
			write: (chunk: Buffer, _encoding, callback) => {
				if (finished) return callback(new Error('stream closed'));
				waiting = { chunk, callback };
				pump();
			},
			final: (callback) => {
				if (!finished && !localEnded) {
					localEnded = true;
					this.send({ t: 'tcp.end', id });
					maybeDone();
				}
				callback();
			},
			destroy: (err, callback) => {
				if (!finished && !(localEnded && peerEnded)) fail(err ? 'internal' : 'cancelled');
				waiting = undefined;
				callback(err);
			}
		});
		this.streams.set(id, {
			onControl: (m) => {
				if (m.t === 'tcp.end') {
					if (peerEnded) return fail('protocol');
					peerEnded = true;
					stream.push(null);
					maybeDone();
				} else if (m.t === 'credit') {
					sentUncredited = Math.max(0, sentUncredited - (Number(m.bytes) || 0));
					pump();
				}
			},
			onData: (kind, payload) => {
				if (peerEnded || kind !== FRAME_HTTP) return fail('protocol');
				recvUncredited += payload.length;
				// §12.10: data past the window is a protocol error for the stream.
				if (recvUncredited > window + this.limits.maxFrame) return fail('protocol');
				if (stream.push(payload)) credit(payload.length);
				else heldCredit += payload.length;
			},
			abort: () => {
				finished = true;
				stream.destroy();
			}
		});
		this.send({ t: 'tcp.accept', id });
		const handler = this.o.sealedOrigin!;
		try {
			if (managesCertificate(handler)) {
				const certificate = handler.current();
				if (!certificate || !this.machineOrigin || !this.originServer) return fail('internal');
				this.originServer.serve(stream, { host, ...(ip ? { ip } : {}) }, { ...this.machineOrigin, key: certificate.key, chain: certificate.chain });
			} else handler.serve(stream, { host, ...(ip ? { ip } : {}) });
		} catch (err) {
			this.log(`connector: could not serve a TLS connection: ${(err as Error).message}`);
			fail('internal');
		}
	}

	private openWs(id: number, msg: Record<string, unknown>) {
		const target = this.local(msg.target as Target);
		const protocols = Array.isArray(msg.protocols) ? (msg.protocols as string[]) : [];
		const headers = this.localHeaders(msg, target.host, { websocket: true });
		const origin = headers.origin as string | undefined;
		delete headers.origin;
		const local = new WebSocket(`ws://${target.hostname}:${target.port}${String(msg.path ?? '/')}`, protocols, {
			headers,
			origin,
			perMessageDeflate: false,
			maxPayload: this.limits.maxWsMessage
		});
		const window = this.limits.window;
		let sentUncredited = 0;
		let pendingCredit = 0;
		let open = false;
		let finished = false;

		this.streams.set(id, {
			onControl: (m) => {
				if (m.t === 'ws.close') {
					finished = true;
					this.streams.delete(id);
					local.close(wireCloseCode(Number(m.code) || 1000), truncateReason(String(m.reason ?? '')));
				} else if (m.t === 'credit') {
					sentUncredited = Math.max(0, sentUncredited - (Number(m.bytes) || 0));
					if (sentUncredited < window && local.isPaused) local.resume();
				}
			},
			onData: (kind, payload) => {
				if (!open || kind === FRAME_HTTP) return this.reset(id, 'protocol');
				local.send(payload, { binary: kind === FRAME_WS_BINARY }, () => {
					pendingCredit += payload.length;
					if (pendingCredit >= CREDIT_BATCH || local.bufferedAmount === 0) {
						this.send({ t: 'credit', id, bytes: pendingCredit });
						pendingCredit = 0;
					}
				});
			},
			abort: () => {
				finished = true;
				local.terminate();
			}
		});

		local.on('open', () => {
			open = true;
			this.send({ t: 'ws.accept', id, protocol: local.protocol || null });
		});
		local.on('unexpected-response', (_req, res) => {
			finished = true;
			this.reset(id, 'refused', { status: res.statusCode });
			local.terminate();
		});
		local.on('message', (data: RawData, isBinary: boolean) => {
			if (finished) return;
			const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
			this.sendData(isBinary ? FRAME_WS_BINARY : FRAME_WS_TEXT, id, buf);
			sentUncredited += buf.length;
			if (sentUncredited >= window) local.pause();
		});
		local.on('close', (code, reason) => {
			if (finished) return;
			finished = true;
			this.streams.delete(id);
			this.send({ t: 'ws.close', id, code: wireCloseCode(code), reason: truncateReason(reason.toString('utf8')) });
		});
		local.on('error', () => {
			if (finished) return;
			finished = true;
			this.reset(id, open ? 'internal' : 'unreachable');
		});
	}
}
