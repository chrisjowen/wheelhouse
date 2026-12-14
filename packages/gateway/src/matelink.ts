// Mate links (protocol.md §6.8–§6.10): a computer its owner paired with a passkey reaches the SSH
// server on their hosted machines through the gateway (`/v1/dial`), and lists, wakes and stops
// those machines and offers its SSH key (`/v1/machines`), signing each with its device key. The
// machine itself lets in only computers its owner's passkey approved, each dial signed by the
// computer, and SSH runs end to end inside the stream: the gateway carries only ciphertext and
// can't let anyone in on its own.
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import { json, readJson } from './api.js';
import { CloudPolicies, mayLaunch, whoWords } from './cloud-policy.js';
import { fits } from './entitlements/resolve.js';
import type { Entitlements } from './entitlements/service.js';
import { centsWords, Hosted, HOSTED_SOON, HostedError, hostKeys } from './hosted/hosted.js';
import { LAUNCH_REQUEST_ID, MateLaunches, checkMateAsk, mateLaunchPhase } from './hosted/mate-launch.js';
import { homeIntentMessage, homeIntentSignerAllowed, validHomeIntent, verifyHomeIntent, homeLifecycleResultMessage, deviceKeyFingerprint, targetEncryptionKeyFingerprint, verifyTargetEncryptionKey, validHomeLifecycleResult, type HomeIntent, type HomeLifecycleResult } from './hosted/lifecycle.js';
import { LIMITS, b64u, dialMessage, machineSlug, machinesMessage, parseMateList, parseSshKey, sshFingerprint, verify } from './protocol.js';
import { parseControl, toBuffer, type Hub } from './relay/hub.js';
import { openTcp, type TcpStream } from './relay/tcp.js';
import { type Device, type HostedMachine, type MateLaunch, type Store, type User } from './store.js';

export const DIAL_AUTH_TIMEOUT_MS = 10_000;
/** Dials one computer may start in a window, and how many it may hold open at once. */
export const DIALS_PER_WINDOW = 120;
const DIAL_WINDOW_MS = 10 * 60_000;
export const MAX_OPEN_DIALS = 32;
/** Machines API requests one computer may make in a window. */
const CALLS_PER_WINDOW = 300;
/** A signed request's `ts` may be this far from the gateway's clock; its nonce is kept that long. */
const REQUEST_SKEW_MS = 5 * 60_000;
/** Signed launch envelopes fit in one bounded connector control message. */
const MAX_HOME_REQUEST_BYTES = 240 * 1024;
/** The gateway pings each dial socket this often and drops one that missed a pong. */
const DIAL_PING_MS = 30_000;

/** Why a dial or a request is refused, and the close code a dial socket gets for it (protocol.md §6.9). */
const REFUSALS = {
	bad_request: 4400,
	unknown_device: 4401,
	not_allowed: 4403,
	no_machine: 4404,
	not_approved: 4407,
	not_running: 4409,
	no_ssh: 4412,
	rate_limited: 4429,
	machine_refused: 4502
} as const;
type RefusalCode = keyof typeof REFUSALS;

class Refused extends Error {
	constructor(
		readonly code: RefusalCode,
		message: string,
		readonly state?: string
	) {
		super(message);
	}
}

/** One dial in flight. */
interface Dial {
	id: string;
	caller: Device;
	machine: HostedMachine;
	ws: WebSocket;
	ip: string;
	at: number;
	bytesIn: number;
	bytesOut: number;
	alive: boolean;
}

/** A hosted machine as a paired computer sees it through the machines API. */
export interface MachineInfo {
	id: string;
	name: string;
	/** The tail of its SSH alias, `fy-<slug>`. */
	slug: string;
	state: string;
	/** Normalized lifecycle phase for reconnecting clients: provisioning, connecting or reachable. */
	phase: string;
	/** Running with its connector online, so a dial can go through. */
	reachable: boolean;
	/** Whether its connector carries SSH (§6.8); null while it is offline. */
	ssh: boolean | null;
	/** Its connector, as connected now, lets the asking computer in: it took the latest list, which names it. */
	keysReady: boolean;
	/** Why its connector, as connected now, refused the owner's latest list; null unless it did. */
	matesRefused: string | null;
	/** Its SSH host keys, '<type> <base64>', as its connector last reported them. */
	hostKeys: string[];
	/** Its device key's signature over `hostKeys` (protocol.md §6.8); null when it gave none that checks. */
	hostKeysSig: string | null;
	/** Its device key, b64u raw Ed25519, which signed `hostKeys`; null before it first paired. */
	deviceKey: string | null;
	/** Target-bound X25519 key, signed by `deviceKey`; available only while the connector is online. */
	targetEncryptionKey: string | null;
	targetEncryptionKeySig: string | null;
	targetEncryptionKeyFingerprint: string | null;
	plan: string;
	size: string;
	region: string;
}

export class MateLink {
	private wss = new WebSocketServer({ noServer: true, perMessageDeflate: false, maxPayload: LIMITS.maxWsMessage });
	readonly dials = new Map<string, Dial>();
	private dialStarts = new Map<string, number[]>();
	private calls = new Map<string, number[]>();
	private nonces = new Map<string, number>();
	private pinger: NodeJS.Timeout;
	private launches: MateLaunches;
	/** Each fleet's cloud policy, for a launch Wheelhouse asks for a fleet (src/cloud-policy.ts). */
	private policies: CloudPolicies;

	constructor(
		private store: Store,
		private hub: Hub,
		private hosted: Hosted,
		private entitlements: Entitlements,
		/** The gateway's own origin, for the page that approves a computer. */
		private origin: string
	) {
		this.pinger = setInterval(() => this.ping(), DIAL_PING_MS);
		this.pinger.unref();
		this.launches = new MateLaunches(store, hosted, entitlements);
		this.policies = new CloudPolicies(store.db, () => store.now());
	}

	// ---- who may ask ----

	/**
	 * The paired computer a signature says is asking, and its owner. Only a computer its owner paired
	 * with a passkey: never a hosted machine's own connector, so a machine's crew can't use its key to
	 * reach the owner's other machines.
	 */
	private async caller(deviceId: unknown, message: (id: string) => string, sig: unknown): Promise<{ device: Device; user: User }> {
		const device = typeof deviceId === 'string' && /^[0-9a-f-]{36}$/.test(deviceId) ? await this.store.getDevice(deviceId) : undefined;
		if (!device || typeof sig !== 'string' || !verify(device.public_key, message(device.id), sig)) throw new Refused('unknown_device', 'This computer is not paired.');
		if (device.revoked_at) throw new Refused('not_allowed', 'This computer was removed from your account. Pair it again.');
		const user = await this.store.getUser(device.user_id);
		if (!user || user.disabled_at) throw new Refused('not_allowed', 'This account is disabled.');
		if (await this.store.getHostedByDevice(device.id)) throw new Refused('not_allowed', 'A hosted machine cannot reach other machines.');
		return { device, user };
	}

	/** Counts one more in a per-computer window; false once over `limit`. */
	private allow(map: Map<string, number[]>, key: string, limit: number, windowMs: number): boolean {
		const now = Date.now();
		const recent = (map.get(key) ?? []).filter((t) => now - t < windowMs);
		recent.push(now);
		map.set(key, recent);
		return recent.length <= limit;
	}

	/** One of the user's hosted machines by id, name or alias tail; never a guess between two. */
	private async machine(userId: string, ref: unknown): Promise<HostedMachine> {
		const want = typeof ref === 'string' ? ref.trim().toLowerCase() : '';
		const rows = want ? await this.store.listHosted(userId) : [];
		const bySlug = rows.filter((h) => machineSlug(h.name) === want.replace(/^fy-/, ''));
		const m = rows.find((h) => h.id === want) ?? rows.find((h) => h.name.toLowerCase() === want) ?? (bySlug.length === 1 ? bySlug[0] : undefined);
		if (!m && bySlug.length > 1) throw new Refused('no_machine', `${bySlug.map((h) => h.name).join(' and ')} share the SSH name fy-${machineSlug(bySlug[0]!.name)}; use the machine's id or its full name.`);
		if (!m) throw new Refused('no_machine', `You have no hosted machine called ${typeof ref === 'string' ? ref.slice(0, 60) : '?'}.`);
		return m;
	}

	/** How a machine looks to one computer; `version` is its latest signed mate list's, `deviceKeys` the owner's devices' keys. */
	info(m: HostedMachine, computerId: string, version: number | undefined, deviceKeys: Map<string, string>): MachineInfo {
		const link = m.device_id ? this.hub.link(m.device_id) : undefined;
		const reachable = this.hosted.isReachable(m);
		const phase = m.state === 'provisioning' ? 'provisioning' : reachable ? 'reachable' : ['running', 'starting'].includes(m.state) ? 'connecting' : m.state;
		return {
			id: m.id,
			name: m.name,
			slug: machineSlug(m.name),
			state: m.state,
			phase,
			reachable,
			ssh: link ? link.features.includes('ssh') : null,
			keysReady: this.hosted.sshKeysReady(m, computerId, version),
			matesRefused: this.hosted.sshRefusal(m, version) ?? null,
			hostKeys: hostKeys(m),
			hostKeysSig: m.ssh_host_keys_sig,
			deviceKey: (m.device_id && deviceKeys.get(m.device_id)) || null,
			targetEncryptionKey: link?.targetEncryptionKey ?? null,
			targetEncryptionKeySig: link?.targetEncryptionKeySig ?? null,
			targetEncryptionKeyFingerprint: link?.targetEncryptionKey ? targetEncryptionKeyFingerprint(link.targetEncryptionKey) : null,
			plan: m.plan,
			size: m.size,
			region: m.region
		};
	}

	// ---- /v1/dial (§6.9) ----

	handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, ip: string): void {
		this.wss.handleUpgrade(req, socket, head, (ws) => this.accept(ws, ip));
	}

	private accept(ws: WebSocket, ip: string): void {
		const nonce = b64u(crypto.randomBytes(32));
		ws.send(JSON.stringify({ t: 'hello', nonce }));
		let asked = false;
		const authTimer = setTimeout(() => ws.close(4408, 'dial timeout'), DIAL_AUTH_TIMEOUT_MS);
		ws.on('error', () => ws.terminate());
		ws.once('close', () => clearTimeout(authTimer));
		ws.once('message', async (data: RawData, isBinary: boolean) => {
			if (asked) return;
			asked = true;
			const msg = isBinary ? undefined : parseControl(toBuffer(data));
			let who: { device: Device; user: User } | undefined;
			try {
				if (!msg || msg.t !== 'dial' || typeof msg.machine !== 'string' || msg.machine.length > 100) throw new Refused('bad_request', 'Expected a dial.');
				const machineRef = msg.machine;
				who = await this.caller(msg.deviceId, (id) => dialMessage(nonce, id, machineRef), msg.sig);
				if (!this.allow(this.dialStarts, who.device.id, DIALS_PER_WINDOW, DIAL_WINDOW_MS)) throw new Refused('rate_limited', 'Too many connections from this computer; wait a few minutes.');
				const open = [...this.dials.values()].filter((d) => d.caller.id === who!.device.id).length;
				if (open >= MAX_OPEN_DIALS) throw new Refused('rate_limited', `This computer already has ${open} connections open.`);
				const machine = await this.machine(who.user.id, machineRef);
				const link = machine.device_id ? this.hub.link(machine.device_id) : undefined;
				if (machine.state !== 'running' || !link) {
					const what = machine.state === 'running' ? 'connecting' : machine.state;
					throw new Refused('not_running', `${machine.name} is ${what === 'stopped' ? 'stopped; start it first' : what === 'connecting' ? 'running but its connector is not online yet' : what}.`, what);
				}
				if (!link.features.includes('ssh')) throw new Refused('no_ssh', `${machine.name} does not carry SSH: its connector needs updating.`);
				// The machine checks this itself (§6.8); refusing here only says why sooner.
				const mates = await this.hosted.mateList(machine);
				const approved = !!mates?.list.computers.some((c) => c.id === who!.device.id) && !mates.forget.includes(who.device.id);
				if (!approved) throw new Refused('not_approved', `This computer is not approved for ${machine.name}. Run whc-connector ssh-setup, then approve it at ${this.origin}/account.`);
				clearTimeout(authTimer);
				if (ws.readyState !== WebSocket.OPEN) return;
				this.splice(ws, ip, who.device, machine, msg.machineAuth);
			} catch (err) {
				clearTimeout(authTimer);
				const r = err instanceof Refused ? err : new Refused('bad_request', 'The dial could not be read.');
				if (!(err instanceof Refused)) console.error('dial failed:', (err as Error).message);
				// A refused flood is audited once per window, not once per try.
				if (r.code !== 'rate_limited' || (this.dialStarts.get(who?.device.id ?? '')?.length ?? 0) === DIALS_PER_WINDOW + 1) {
					void this.store
						.audit('mate.dial_refused', { userId: who?.user.id ?? null, deviceId: who?.device.id ?? null, ip, detail: { reason: r.code, machine: String(msg?.machine ?? '').slice(0, 60) } })
						.catch(() => {});
				}
				refuse(ws, r);
			}
		});
	}

	/** Opens the `tcp` stream on the machine's link and joins it to the dial socket. */
	private splice(ws: WebSocket, ip: string, caller: Device, machine: HostedMachine, machineAuth: unknown): void {
		const link = this.hub.link(machine.device_id!)!;
		const d: Dial = { id: crypto.randomUUID(), caller, machine, ws, ip, at: Date.now(), bytesIn: 0, bytesOut: 0, alive: true };
		let opened = false;
		let callerEnded = false;
		let machineEnded = false;
		let ending = '';
		const end = (code: number, reason: string, why: string) => {
			ending ||= why;
			if (ws.readyState === WebSocket.OPEN) ws.close(code, reason);
		};
		const bothEnded = () => {
			if (callerEnded && machineEnded) end(1000, '', 'closed');
		};
		const stream: TcpStream | undefined = openTcp(link, {
			sessionId: d.id,
			target: { kind: 'ssh' },
			auth: machineAuth && typeof machineAuth === 'object' ? { ...(machineAuth as Record<string, unknown>), deviceId: caller.id } : null,
			events: {
				accepted: () => {
					opened = true;
					ws.send(JSON.stringify({ t: 'open', machine: { id: machine.id, name: machine.name } }));
				},
				data: (payload, passed) => {
					d.bytesOut += payload.length;
					if (ws.readyState !== WebSocket.OPEN) return passed();
					ws.send(payload, { binary: true }, () => passed());
				},
				end: () => {
					machineEnded = true;
					if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'end' }));
					bothEnded();
				},
				gone: (why, message) => {
					if (!opened && (why === 'refused' || why === 'unreachable' || why === 'timeout')) {
						ending ||= `machine_${why}`;
						return refuse(ws, new Refused('machine_refused', `${machine.name} could not reach its SSH server (${why})${message ? `: ${message}` : ''}.`));
					}
					if (why === 'link_closed') return end(1012, 'machine offline', 'machine_offline');
					end(1011, 'stream ended', why);
				},
				drain: () => ws.resume()
			}
		});
		if (!stream) return refuse(ws, new Refused('rate_limited', `${machine.name} is busy; try again.`));
		this.dials.set(d.id, d);
		ws.on('pong', () => (d.alive = true));
		ws.on('message', (data: RawData, isBinary: boolean) => {
			const buf = toBuffer(data);
			if (!isBinary) {
				const m = parseControl(buf);
				if (m?.t === 'end' && opened && !callerEnded) {
					callerEnded = true;
					stream.end();
					return bothEnded();
				}
				return end(4400, 'unexpected message', 'protocol');
			}
			if (!opened || callerEnded) return end(4400, 'bytes before open or after end', 'protocol');
			d.bytesIn += buf.length;
			if (!stream.write(buf)) ws.pause();
		});
		ws.on('close', () => {
			this.dials.delete(d.id);
			if (!(callerEnded && machineEnded)) stream.reset('cancelled');
			void this.store
				.audit('mate.dial', {
					userId: caller.user_id,
					deviceId: caller.id,
					ip,
					detail: {
						machine: machine.name,
						machineId: machine.id,
						bytesIn: d.bytesIn,
						bytesOut: d.bytesOut,
						seconds: Math.round((Date.now() - d.at) / 1000),
						end: ending || 'caller_closed'
					}
				})
				.catch(() => {});
		});
	}

	/** The number of live connections from a computer to a hosted machine, or from all computers. */
	liveDials(machineId: string, deviceId?: string): number {
		return [...this.dials.values()].filter((d) => d.machine.id === machineId && (!deviceId || d.caller.id === deviceId)).length;
	}

	/** Drops the dials of a computer that was removed, or unlinked from one machine. */
	endCaller(deviceId: string, machineId?: string): void {
		for (const d of this.dials.values()) if (d.caller.id === deviceId && (!machineId || d.machine.id === machineId)) d.ws.close(4403, 'computer removed');
	}

	/** Drops every dial of a user's, as their account is disabled. */
	endUser(userId: string): void {
		for (const d of this.dials.values()) if (d.caller.user_id === userId) d.ws.close(4403, 'account disabled');
	}

	private ping(): void {
		for (const d of this.dials.values()) {
			if (!d.alive) {
				d.ws.terminate();
				continue;
			}
			d.alive = false;
			d.ws.ping();
		}
	}

	// ---- POST /v1/machines (§6.10) ----

	async handle(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
		if (req.method !== 'POST') return json(res, 405, { error: 'method_not_allowed' });
		let who: { device: Device; user: User } | undefined;
		try {
			let body: Record<string, unknown>;
			try {
				body = (await readJson(req, 256 * 1024)) as Record<string, unknown>;
				if (!body || typeof body !== 'object' || typeof body.request !== 'string' || body.request.length > MAX_HOME_REQUEST_BYTES) throw new Error();
			} catch {
				throw new Refused('bad_request', 'Expected {deviceId, request, sig}.');
			}
			const raw = body.request as string;
			who = await this.caller(body.deviceId, () => machinesMessage(raw), body.sig);
			const r = JSON.parse(raw) as Record<string, unknown>;
			const now = Date.now();
			if (!r || typeof r !== 'object' || typeof r.ts !== 'number' || Math.abs(now - r.ts) > REQUEST_SKEW_MS) {
				throw new Refused('bad_request', "The request's time is too far from the gateway's; check this computer's clock.");
			}
			if (typeof r.nonce !== 'string' || !/^[A-Za-z0-9_-]{16,64}$/.test(r.nonce) || this.nonces.has(r.nonce)) throw new Refused('bad_request', 'A request may be sent only once.');
			this.nonces.set(r.nonce, r.ts + REQUEST_SKEW_MS);
			if (!this.allow(this.calls, who.device.id, CALLS_PER_WINDOW, DIAL_WINDOW_MS)) throw new Refused('rate_limited', 'Too many requests from this computer; wait a few minutes.');
			return await this.act(res, who, String(r.action ?? ''), r, ip);
		} catch (err) {
			if (err instanceof SyntaxError) return json(res, 400, { error: 'bad_request', message: 'The request is not JSON.' });
			if (err instanceof HostedError) return json(res, 409, { error: 'not_done', message: err.message });
			if (!(err instanceof Refused)) throw err;
			const status = { bad_request: 400, unknown_device: 401, not_allowed: 403, no_machine: 404, not_approved: 403, not_running: 409, no_ssh: 409, rate_limited: 429, machine_refused: 502 }[err.code];
			json(res, status, { error: err.code, message: err.message, ...(err.state ? { state: err.state } : {}) });
		}
	}

	private async act(res: ServerResponse, who: { device: Device; user: User }, action: string, r: Record<string, unknown>, ip: string) {
		const { device, user } = who;
		const audit = (kind: string, m: HostedMachine | undefined, detail: Record<string, unknown> = {}) =>
			this.store.audit(kind, { userId: user.id, deviceId: m?.device_id ?? device.id, ip, detail: { ...(m ? { machine: m.name } : {}), by: 'computer', computer: device.name, ...detail } });
		const versions = new Map((await this.store.listMateLists(user.id)).map((l) => [l.machine_id, l.version]));
		const deviceKeys = new Map((await this.store.listDevices(user.id)).map((d) => [d.id, d.public_key]));
		const info = (m: HostedMachine) => this.info(m, device.id, versions.get(m.id), deviceKeys);
		switch (action) {
			case 'list':
				return json(res, 200, { machines: (await this.hosted.list(user.id)).map(info) });
			case 'status':
				return json(res, 200, { machine: info(await this.fresh(user.id, r.machine)) });
			case 'home.events':
				return this.homeEvents(res, user.id, r, info);
			case 'home.launch':
			case 'home.drain':
			case 'home.stop':
				return this.homeCommand(res, who, r, action, ip);
			case 'start': {
				let m = await this.fresh(user.id, r.machine);
				if (m.state === 'stopping') throw new Refused('not_running', `${m.name} is still stopping; start it once it has stopped.`, m.state);
				if (m.state === 'stopped') {
					m = await this.hosted.start(m);
					await audit('hosted.started', m);
				}
				return json(res, 200, { machine: info(m) });
			}
			case 'stop': {
				let m = await this.fresh(user.id, r.machine);
				if (['running', 'starting', 'provisioning'].includes(m.state)) {
					m = await this.hosted.stop(m, 'user');
					await audit('hosted.stopped', m);
				}
				return json(res, 200, { machine: info(m) });
			}
			case 'ssh-key': {
				const { row, changed } = await this.offerSshKey(who, r.publicKey, audit);
				// Only the owner's passkey can let it in (§6.8): on the page this names.
				const approved = (await this.store.listMateLists(user.id)).some((l) => parseMateList(l.content)?.computers.some((c) => c.id === device.id && c.ssh === row.public_key));
				return json(res, 200, { key: { id: row.id, fingerprint: row.fingerprint, approved }, changed, approve: `${this.origin}/account/mate-keys/${row.id}` });
			}
			case 'ssh-key.remove': {
				const gone = await this.store.revokeSshKeys({ deviceId: device.id });
				await this.store.retireRegisteredMatesOf(user.id, `device:${device.id}`);
				if (gone.length) {
					await audit('account.mate_key_removed', undefined, { fingerprints: gone.map((k) => k.fingerprint) });
					await this.hosted.sshKeysChanged(user.id);
				}
				return json(res, 200, { removed: gone.length });
			}
			case 'mate.register': {
				const name = typeof r.name === 'string' ? r.name : '';
				const homeValue = typeof r.home === 'string' ? r.home : '';
				const home = homeValue.replaceAll('\\', '/').split('/').filter(Boolean).pop() ?? '';
				const charter = r.charter === undefined ? '' : typeof r.charter === 'string' ? r.charter : undefined;
				if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name) || homeValue.length > 512 || !/^[A-Za-z0-9._-]{1,100}$/.test(home) || home === '.' || home === '..' || charter === undefined || charter.length > 1000) {
					throw new Refused('bad_request', 'A mate needs a valid name, home and optional charter.');
				}
				const machine = await this.fresh(user.id, r.machine);
				const parentRef = `device:${device.id}`;
				const machineRef = `hosted:${machine.id}`;
				const mates = await this.store.listMates(user.id);
				const existing = mates.find((mate) => mate.parent_ref === parentRef && mate.machine_ref === machineRef && mate.home === home);
				// A mate launched on its own machine for a cloud Firstmate is registered by that Firstmate's own
				// client identity: it is the same mate, kept as Fleetyard recorded it.
				const launched = existing ? undefined : mates.find((mate) => mate.machine_ref === machineRef && mate.home === home && mate.name === name);
				if (launched) return json(res, 200, { ok: true, mate: { id: launched.id, name: launched.name, home: launched.home } });
				const max = (await this.entitlements.personal(user.id)).cloud_second_mates.limits.mates;
				if (!existing && !fits(max, mates.length)) throw new Refused('rate_limited', `You can have up to ${max} second mates.`);
				if (mates.some((mate) => mate.name === name && mate.id !== existing?.id)) throw new Refused('bad_request', `You already have a mate called ${name}.`);
				const mate = await this.store.registerMate({ user_id: user.id, name, charter, parent_ref: parentRef, machine_ref: machineRef, home });
				await audit('mate.registered', undefined, { machine: machine.name, name, home });
				return json(res, 200, { ok: true, mate: { id: mate.id, name: mate.name, home: mate.home } });
			}
			case 'mate.machine':
				return this.mateMachine(res, who, r, info, audit);
			case 'mate.retire': {
				const homeValue = typeof r.home === 'string' ? r.home : '';
				const home = homeValue.replaceAll('\\', '/').split('/').filter(Boolean).pop() ?? '';
				if (homeValue.length > 512 || !/^[A-Za-z0-9._-]{1,100}$/.test(home) || home === '.' || home === '..') throw new Refused('bad_request', 'A mate home is required.');
				const machine = await this.fresh(user.id, r.machine);
				const retired = await this.store.retireRegisteredMate(user.id, `device:${device.id}`, `hosted:${machine.id}`, home);
				if (retired) await audit('mate.retired', undefined, { machine: machine.name, name: retired.name, home });
				return json(res, 200, { ok: true, retired: !!retired });
			}
		}
		throw new Refused('bad_request', 'Unknown action: list, status, start, stop, home.launch, home.drain, home.stop, ssh-key, ssh-key.remove, mate.machine, mate.register or mate.retire.');
	}

	/** Registers or replaces the asking computer's SSH key; letting it into a machine still takes its owner's passkey. */
	private async offerSshKey(who: { device: Device; user: User }, publicKey: unknown, audit: (kind: string, m: HostedMachine | undefined, detail?: Record<string, unknown>) => Promise<void>) {
		const { device, user } = who;
		const key = parseSshKey(publicKey);
		if (!key) throw new Refused('bad_request', 'publicKey must be an OpenSSH public key: ed25519, ECDSA, a security key, or RSA of 3072 bits or more.');
		const max = (await this.entitlements.personal(user.id)).cloud_second_mates.limits.mate_keys;
		if (!fits(max, await this.store.countOtherSshKeys(user.id, device.id))) throw new Refused('rate_limited', `You can have up to ${max} mate keys. Remove a computer first.`);
		const { key: row, changed } = await this.store.setSshKey(user.id, device.id, key, sshFingerprint(key));
		if (changed) {
			await audit('account.mate_key_added', undefined, { fingerprint: row.fingerprint });
			// A key it replaced may be on the machines' list: they forget this computer until the new one is approved.
			await this.hosted.sshKeysChanged(user.id);
		}
		return { row, changed };
	}

	/**
	 * A new second mate on a new machine of its own, for this computer's Firstmate (docs/gateway-contracts.md,
	 * "New mate machine"). The first request records it and returns the Fleetyard page where the owner's passkey
	 * launches it; the same `requestId` again reports how far it got. It never names a machine that exists.
	 */
	private async mateMachine(
		res: ServerResponse,
		who: { device: Device; user: User },
		r: Record<string, unknown>,
		info: (m: HostedMachine) => MachineInfo,
		audit: (kind: string, m: HostedMachine | undefined, detail?: Record<string, unknown>) => Promise<void>
	) {
		const { device, user } = who;
		if ('machine' in r) throw new Refused('bad_request', 'A second mate always gets a new machine: send no machine.');
		const ask = checkMateAsk(r, this.hosted.region);
		if (typeof ask === 'string') throw new Refused('bad_request', ask);
		if (!(await this.hosted.canCreate(user, 'room'))) throw new Refused('not_allowed', this.hosted.enabled ? HOSTED_SOON : 'Hosted machines are not available on this gateway.');
		const requestId = typeof r.requestId === 'string' ? r.requestId : '';
		if (!LAUNCH_REQUEST_ID.test(requestId)) throw new Refused('bad_request', 'requestId must be a lower-case UUID the computer keeps for retries.');
		if (r.ephemeral !== undefined && typeof r.ephemeral !== 'boolean') throw new Refused('bad_request', 'ephemeral is true or false.');
		const before = await this.store.getMateLaunchByRequest(user.id, requestId);
		// Launched for a fleet from Wheelhouse (protocol.md §6.10): only as that fleet's cloud policy allows,
		// ephemeral unless asked otherwise. Asked for none, as before: not ephemeral unless asked.
		let launchedFor: string | null = null;
		let ephemeral = r.ephemeral === true;
		if (r.fleet !== undefined) {
			const slug = typeof r.fleet === 'string' ? r.fleet : '';
			const org = /^[a-z0-9][a-z0-9._-]{0,62}$/.test(slug) ? await this.store.orgBySlug(slug) : undefined;
			const role = org ? await this.store.orgRole(org.id, user.id) : undefined;
			if (!org || !role) throw new Refused('bad_request', 'There is no such fleet, or you are not in it.');
			const policy = await this.policies.of(org);
			// A launch already asked for is reported as it is, whatever the policy says now.
			if (!before) {
				if (!policy.enabled) throw new Refused('not_allowed', `Cloud machines are off for ${org.name}. An owner or admin turns them on in its Permissions on Fleetyard.`);
				if (!mayLaunch(policy, role)) throw new Refused('not_allowed', `In ${org.name}, ${whoWords(policy.who).toLowerCase()} may launch cloud machines.`);
				if (policy.capCents !== null && (await this.hosted.launchedSpend(org.id)) >= policy.capCents)
					throw new Refused('not_allowed', `${org.name} has reached its monthly cloud cap of ${centsWords(policy.capCents)}.`);
			}
			launchedFor = org.id;
			ephemeral = typeof r.ephemeral === 'boolean' ? r.ephemeral : policy.ephemeralDefault;
		}
		const { row: key } = await this.offerSshKey(who, r.publicKey, audit);
		// A HostedError (a name taken, no room left, a reused request id) answers 409 with its words.
		const launch = await this.launches.ask(user, { ...ask, parentRef: `device:${device.id}`, deviceId: device.id, sshKeyId: key.id, ephemeral, launchedFor }, requestId);
		if (!before) await audit('mate.launch_asked', undefined, { name: launch.name, size: launch.size, region: launch.region, ephemeral, ...(launchedFor ? { fleet: launchedFor } : {}) });
		return json(res, 200, await this.launchView(launch, info));
	}

	/** How a mate launch looks to the computer that asked for it. */
	private async launchView(l: MateLaunch, info: (m: HostedMachine) => MachineInfo) {
		const row = l.state === 'launched' || l.state === 'launching' ? await this.hosted.status(l.machine_id) : undefined;
		const machine = row && row.state !== 'deleted' ? info(row) : undefined;
		const mate = l.mate_id ? (await this.store.listMates(l.user_id)).find((m) => m.id === l.mate_id) : undefined;
		const homes = row?.device_id && machine?.reachable ? this.hub.link(row.device_id)?.activity?.homes ?? [] : [];
		const phase = mateLaunchPhase(l, machine, !!mate && homes.some((h) => h.name === mate.home));
		return {
			launch: { id: l.id, requestId: l.request_id, state: l.state, phase, expiresAt: l.expires_at, message: l.message },
			approve: phase === 'approve' ? `${this.origin}/mates/launch/${l.id}` : null,
			machine: machine ?? null,
			mate: mate ? { id: mate.id, name: mate.name, home: mate.home, charter: mate.charter, projects: mate.projects ? mate.projects.split(', ') : [] } : null,
			ssh: machine ? { alias: `fy-${machine.slug}`, user: 'captain' } : null
		};
	}

	/** Returns cursor deltas and a fresh machine snapshot whenever the caller has no usable cursor. */
	private async homeEvents(res: ServerResponse, userId: string, request: Record<string, unknown>, info: (m: HostedMachine) => MachineInfo) {
		const current = await this.store.hostedEventCursor(userId);
		const after = request.after;
		const reset = typeof after !== 'number' || !Number.isSafeInteger(after) || after < 0 || after > current;
		const rows = reset ? [] : await this.store.listHostedEvents(userId, after as number);
		const cursor = rows.at(-1)?.cursor ?? current;
		const snapshot = reset ? (await this.hosted.list(userId)).map((machine) => info(machine)) : undefined;
		return json(res, 200, { ...(snapshot ? { snapshot } : {}), events: rows, cursor, snapshotRequired: reset });
	}

	/** A signed, idempotent command is verified by both the gateway and the target connector. */
	private async homeCommand(res: ServerResponse, who: { device: Device; user: User }, request: Record<string, unknown>, action: string, ip: string) {
		const intent = request.intent as HomeIntent | undefined;
		const signature = request.intentSignature;
		if (!intent || !validHomeIntent(intent) || intent.action !== action.slice('home.'.length) || typeof signature !== 'string') {
			throw new Refused('bad_request', 'Expected a valid client-signed home intent.');
		}
		if (intent.targetId !== request.machine) throw new Refused('bad_request', 'The signed target does not match the request target.');
		if (!verifyHomeIntent(intent, who.device.public_key, signature)) throw new Refused('not_allowed', 'The home intent signature is invalid or expired.');
		const machine = await this.fresh(who.user.id, intent.targetId);
		if (!machine.device_id || !this.hosted.isReachable(machine)) throw new Refused('not_running', `${machine.name} must be reachable before a home command can run.`, machine.state);
		const link = this.hub.link(machine.device_id);
		const targetDevice = await this.store.getDevice(machine.device_id);
		if (!link || !targetDevice || intent.targetFingerprint !== deviceKeyFingerprint(targetDevice.public_key)) throw new Refused('not_approved', 'Check the target device fingerprint locally before signing this command.');
		if (!link.features.includes('home-lifecycle')) throw new Refused('not_running', 'This target connector does not provide whole-home lifecycle commands.');
		if (intent.action === 'launch' && intent.credentialEnvelope) {
			if (
				!link.features.includes('launch-envelope') || !link.targetEncryptionKey || !link.targetEncryptionKeySig ||
				!verifyTargetEncryptionKey(machine.id, link.targetEncryptionKey, link.targetEncryptionKeySig, targetDevice.public_key) ||
				intent.credentialEnvelope.targetKeyFingerprint !== targetEncryptionKeyFingerprint(link.targetEncryptionKey)
			) throw new Refused('not_approved', 'The target encryption key is not currently verified for this machine.');
		}
		const signedMates = await this.store.getMateList(machine.id);
		const mates = signedMates && parseMateList(signedMates.content);
		if (!homeIntentSignerAllowed(intent, who.device.id, who.device.public_key, mates)) throw new Refused('not_approved', 'This computer is not on the machine\'s latest passkey-approved mate list.');
		const intentJson = JSON.stringify(intent);
		const hash = crypto.createHash('sha256').update(`${homeIntentMessage(intent)}\n${who.device.id}\n${who.device.public_key}\n${signature}`).digest('hex');
		const claimed = await this.store.claimHomeCommand({ requestId: intent.requestId, userId: who.user.id, machineId: machine.id, intentHash: hash, intent: intentJson, signature, signerDeviceId: who.device.id });
		if (claimed.status === 'conflict') throw new Refused('bad_request', 'This request id was already used for a different home intent.');
		if (claimed.result) {
			const previous = JSON.parse(claimed.result) as HomeLifecycleResult;
			return json(res, previous.ok ? 200 : 409, { result: previous, replayed: true });
		}
		const reply = await link.request(
			{ t: 'home.command', requestId: intent.requestId, intent, signature, signer: { deviceId: who.device.id, key: who.device.public_key } },
			'home.result',
			30_000
		);
		if (!reply) return json(res, 202, { status: 'pending', requestId: intent.requestId });
		const result = reply.result as HomeLifecycleResult | undefined;
		if (
			reply.targetId !== machine.id || reply.requestId !== intent.requestId || typeof reply.signature !== 'string' ||
			!result || !validHomeLifecycleResult(result, machine.id, intent.requestId) ||
			!verify(targetDevice.public_key, homeLifecycleResultMessage(machine.id, intent.requestId, result), reply.signature)
		) throw new Refused('machine_refused', 'The target returned an invalid or unsigned home lifecycle receipt.');
		await this.store.finishHomeCommand(intent.requestId, JSON.stringify(result));
		await this.store.appendHostedHomeEvent(machine, intent.homeId, result.state, result.state === 'reachable');
		await this.store.audit(`home.${intent.action}`, { userId: who.user.id, deviceId: machine.device_id, ip, detail: { machine: machine.name, home: intent.homeId, requestId: intent.requestId, ok: result.ok, state: result.state } });
		return json(res, result.ok ? 200 : 409, { result });
	}

	/** One of the user's machines, brought in line with its instance. */
	private async fresh(userId: string, ref: unknown): Promise<HostedMachine> {
		const m = await this.machine(userId, ref);
		const now = await this.hosted.status(m.id);
		if (!now) throw new Refused('no_machine', `${m.name} has been deleted.`);
		return now;
	}

	// ---- revocation ----

	/**
	 * A paired computer was removed: its mate key goes from every machine of its owner's, and its
	 * dials end now.
	 */
	async deviceRevoked(deviceId: string, userId: string): Promise<void> {
		this.endCaller(deviceId);
		const gone = await this.store.revokeSshKeys({ deviceId });
		await this.store.retireMatesOf(userId, `device:${deviceId}`);
		if (gone.length) await this.hosted.sshKeysChanged(userId);
	}

	/** Forgets nonces and rate-limit bookkeeping no request can still need; run periodically. */
	sweep(): void {
		const now = Date.now();
		for (const [n, until] of this.nonces) if (until < now) this.nonces.delete(n);
		for (const map of [this.dialStarts, this.calls]) for (const [k, ts] of map) if (now - ts.at(-1)! >= DIAL_WINDOW_MS) map.delete(k);
	}

	close(): void {
		clearInterval(this.pinger);
		for (const d of this.dials.values()) d.ws.close(1001, 'gateway shutting down');
		this.wss.close();
	}
}

/** Tells the dialling computer why, then closes. */
function refuse(ws: WebSocket, r: Refused): void {
	if (ws.readyState !== WebSocket.OPEN) return;
	ws.send(JSON.stringify({ t: 'refused', code: r.code, message: r.message, ...(r.state ? { state: r.state } : {}) }));
	ws.close(REFUSALS[r.code], r.code);
}
