// Mate links (protocol.md §6.8–§6.10) end to end: a hosted machine, its connector provisioned with
// its owner's passkeys pinned, carries SSH to a stand-in SSH server for a computer its owner
// approved with a passkey. The gateway alone can open no session on it and let no computer in.
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair, postJson, publicKeyB64u, type MateState } from '../src/connector/connector.js';
import { MateError, checkedHostKeys, dial, listMachines, machineCall, machinesCall, wake, type Computer } from '../src/connector/mate.js';
import { sshServer, withMateKeys } from '../src/connector/ssh.js';
import { Hosted } from '../src/hosted/hosted.js';
import { homeIntentMessage, sealLaunchEnvelope, sealToVerifiedTargetKey, targetEncryptionKeyMessage, targetEncryptionKeyPair, targetEncryptionPublicKey, verifyTargetEncryptionKey, type HomeLaunchCredentials } from '../src/hosted/lifecycle.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { dialMessage, fingerprint, machinesMessage, mateDialMessage, mateListChallenge, mateListContent, parseMateList, parseSshKey, pinsListChallenge, rawPublicKey, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, openMachine, pairMachine, stepupField, type Flow } from './flow.js';
import { Authenticator, fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

class FakeProvisioner implements Provisioner {
	readonly kind = 'fake';
	readonly expected = { createMs: 1000, startMs: 1000 };
	created: (InstanceSpec & { instanceId: string })[] = [];
	calls: string[] = [];
	instances = new Map<string, InstanceState>();
	async create(spec: InstanceSpec) {
		const instanceId = `i-${this.created.length.toString(16).padStart(17, '0')}`;
		this.created.push({ ...spec, instanceId });
		this.instances.set(instanceId, 'running');
		return instanceId;
	}
	async start(id: string) {
		this.calls.push(`start ${id}`);
		this.instances.set(id, 'running');
	}
	async stop(id: string) {
		this.calls.push(`stop ${id}`);
		this.instances.set(id, 'stopped');
	}
	async destroy(id: string) {
		this.calls.push(`destroy ${id}`);
		this.instances.set(id, 'terminated');
	}
	async state(id: string) {
		return this.instances.get(id);
	}
}

/** An OpenSSH ed25519 public key line for a fresh key. */
function sshKeyLine(): string {
	const raw = rawPublicKey(crypto.createPublicKey(newKeyPair().privateKey));
	const str = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
	return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]).toString('base64')}`;
}

let gw: Gateway;
let port: number;
let origin: string;
let provisioner: FakeProvisioner;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
let f: Flow;
let sshd: net.Server;
let sshdPort: number;
let connections = 0;
let home: string;
let hostKey: string;
let machineId: string;
let machineDevice: string;
let machineKey: crypto.KeyObject;
let machineEncryptionKey: crypto.KeyObject;
let machine: Connector;
let saved: MateState | undefined;
let computer: Computer;
let macSsh: string;
let keyId: string;
let homeLaunches = 0;
let launchedCredentials: HomeLaunchCredentials | undefined;
let launchFailure: string | undefined;
let launchGate: Promise<void> | undefined;
let homeStops = 0;
let homeDrainSafe = true;
let machineTasks = 0;
const drainReport = () => ({ safe: homeDrainSafe, checkedAt: Date.now(), inFlightWork: 0, openWorkerEndpoints: 0, pendingRemoteReplies: 0, uncommittedWorktrees: 0, unbackedUpWorktrees: 0 });
const homeReceipts = new Map<string, { hash: string; result: { ok: boolean; state: 'provisioning' | 'running' | 'connecting' | 'reachable' | 'draining' | 'stopped' | 'refused'; requestId: string; message?: string; drain?: ReturnType<typeof drainReport> } }>();

const authorizedKeys = () => {
	try {
		return fs.readFileSync(path.join(home, '.ssh', 'authorized_keys'), 'utf8');
	} catch {
		return '';
	}
};

/** Sends the machine a mate list as the gateway would, and returns its answer. */
const sendList = (msg: Record<string, unknown>) => gw.hub.link(machineDevice)!.request({ t: 'mates.update', ref: crypto.randomUUID(), ...msg }, 'mates.updated', 5000);

/** Has the owner's passkey sign a key's approval or removal for one machine on Account, as app.js does. */
async function signOnAccount(id: string, action: 'approve' | 'remove', machine = machineId, who = f) {
	const { ceremonyId, options } = await who.browser.postJson(`${origin}/account/mate-keys/${id}/machines/${machine}/${action}/options`, {});
	return who.browser.postJson(`${origin}/account/mate-keys/${id}/machines/${machine}/${action}/verify`, { ceremonyId, response: who.authenticator.get(options) });
}

/** Dials by hand, so a test can send what a real computer wouldn't; returns the gateway's first answer after hello. */
function rawDial(c: Computer, machine: string, machineAuth: unknown): Promise<Record<string, unknown>> {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(`ws://whc.test:${port}/v1/dial`, { lookup: loopbackLookup } as never);
		ws.on('message', (data) => {
			const m = JSON.parse(data.toString());
			if (m.t === 'hello') {
				ws.send(JSON.stringify({ t: 'dial', deviceId: c.deviceId, machine, sig: sign(c.privateKey, dialMessage(m.nonce, c.deviceId, machine)), machineAuth }));
				return;
			}
			resolve(m);
			ws.terminate();
		});
		ws.on('error', reject);
	});
}

const machineAuth = (c: Computer, ts = Date.now(), nonce = crypto.randomBytes(18).toString('base64url'), key = c.privateKey) => ({
	ts,
	nonce,
	sig: sign(key, mateDialMessage(machineId, c.deviceId, ts, nonce))
});

/** Dials and echoes `data` through the stand-in SSH server; resolves with what came back. */
async function echo(c: Computer, target: string, data: Buffer): Promise<Buffer> {
	const input = new PassThrough();
	const output = new PassThrough();
	const back: Buffer[] = [];
	output.on('data', (b: Buffer) => back.push(b));
	const done = dial(c, target, { input, output });
	for (let off = 0; off < data.length; off += 100_000) input.write(data.subarray(off, off + 100_000));
	input.end();
	await done;
	return Buffer.concat(back);
}

async function until<T>(what: () => Promise<T> | T, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const v = await what();
		if (ok(v)) return v;
		if (Date.now() > deadline) throw new Error(`timed out; last ${JSON.stringify(v)}`);
		await new Promise((r) => setTimeout(r, 50));
	}
}

beforeAll(async () => {
	port = await freePort();
	origin = `http://whc.test:${port}`;
	provisioner = new FakeProvisioner();
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), { provisioner });
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'owner' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');

	// A stand-in for sshd: it echoes, and half-closes when the other side does.
	sshd = net.createServer({ allowHalfOpen: true }, (s) => {
		connections++;
		s.on('data', (d) => s.write(d));
		s.on('end', () => s.end());
		s.on('error', () => s.destroy());
	});
	await new Promise<void>((r) => sshd.listen(0, '127.0.0.1', r));
	sshdPort = (sshd.address() as net.AddressInfo).port;
	home = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-mate-'));
	fs.mkdirSync(path.join(home, 'etc'));
	hostKey = sshKeyLine();
	fs.writeFileSync(path.join(home, 'etc', 'ssh_host_ed25519_key.pub'), `${hostKey} root@machine\n`);
	fs.mkdirSync(path.join(home, '.ssh'));
	fs.writeFileSync(path.join(home, '.ssh', 'authorized_keys'), 'ssh-ed25519 AAAAmine captain@laptop\n');

	// The owner launches a hosted machine; its connector provisions itself with what the user data carries.
	const owner = (await gw.store.listUsers())[0]!;
	const m = await gw.hosted.create(owner, Hosted.check({ name: 'Mate box', size: 'small', region: 'us-east-1', plan: 'auto' }) as never);
	machineId = m.id;
	const spec = provisioner.created[0]!;
	machineKey = newKeyPair().privateKey;
	machineEncryptionKey = targetEncryptionKeyPair().privateKey;
	machine = new Connector({
		gateway: origin,
		app: wh.url,
		privateKey: machineKey,
		lookup: loopbackLookup,
		protocol: 2,
		ssh: sshServer({ port: sshdPort, home, hostKeyDir: path.join(home, 'etc') }),
		machineId: spec.machineId,
		targetEncryptionKey: machineEncryptionKey,
		credentialHome: home,
		activity: () => ({ cpu: 0, tasks: machineTasks, homes: [{ name: 'firstmate', tasks: machineTasks }] }),
		homeLifecycle: {
			launch: async (intent, credentials) => { homeLaunches++; launchedCredentials = credentials; await launchGate; if (launchFailure) throw new Error(launchFailure); return { ok: true, state: 'reachable', requestId: intent.requestId }; },
			drain: async () => drainReport(),
			inspectDrain: async () => drainReport(),
			stop: async (intent, report) => { homeStops++; return { ok: true, state: 'stopped', requestId: intent.requestId, drain: report }; },
			loadResult: async (requestId) => homeReceipts.get(requestId),
			saveResult: async (requestId, hash, result) => { homeReceipts.set(requestId, { hash, result }); }
		},
		onMates: (s) => (saved = s)
	});
	machineDevice = await machine.provision(spec.token, spec.pins);
	const ready = new Promise<void>((r) => (machine.onReady = r));
	void machine.run();
	await ready;
	await gw.hosted.sweep();

	// The owner's Mac, paired with a code and a passkey as any computer is.
	const mac = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'MacBook' });
	mac.connector.stop();
	computer = { gateway: origin, deviceId: mac.deviceId, privateKey: mac.privateKey, lookup: loopbackLookup };
	macSsh = sshKeyLine();
}, 60_000);

afterAll(async () => {
	machine?.stop();
	await gw?.close();
	await wh?.close();
	sshd?.close();
	if (home) fs.rmSync(home, { recursive: true, force: true });
});

describe('a hosted machine trusts its owner from first boot', () => {
	it("pins the owner's passkeys that came with its provisioning token", async () => {
		const spec = provisioner.created[0]!;
		expect(spec.pins.length).toBe(1);
		expect(spec.pins[0]!.id).toBe(f.authenticator.get({ challenge: 'x' }).id);
		expect(machine.pins.map((p) => p.id)).toEqual(spec.pins.map((p) => p.id));
		expect(gw.hub.link(machineDevice)!.verifiesSessions).toBe(true);
	});

	it('refuses a session the gateway opens on its own, and serves one the owner signed', async () => {
		const link = gw.hub.link(machineDevice)!;
		const reset = await new Promise<Record<string, unknown>>((resolve) => {
			const id = link.open({ sessionId: 'gateway-only', onControl: (m) => m.t === 'reset' && resolve(m), onData() {}, onGone() {} })!;
			link.send({ t: 'req', id, target: { kind: 'app' }, method: 'GET', path: '/', headers: [], body: false, originChecked: true, relay: { sessionId: crypto.randomUUID(), user: { id: 'u', name: 'Mallory' }, origin: '', previewOrigin: '' } });
		});
		expect(reset.code).toBe('refused');
		// Through the control plane too: a plain step-up is not enough, the session has to be signed.
		const plain = await f.browser.request(`${origin}/machines/${machineDevice}/open`, { form: { stepup: '', view: '' } });
		expect(plain.status).toBe(401);
		const relay = await openMachine(f, machineDevice);
		const page = await f.browser.request(`${relay}/hello`);
		expect(page.status).toBe(200);
		expect(JSON.parse(page.text).path).toBe('/hello');
	});
});

describe('the computers a machine lets in over SSH', () => {
	it('lets no computer in until its owner approves it with a passkey', async () => {
		const r = await machinesCall(computer, 'ssh-key', { publicKey: `${macSsh} chris@mac` });
		const key = r.key as { id: string; approved: boolean };
		keyId = key.id;
		expect(key.approved).toBe(false);
		expect(r.approve).toBe(`${origin}/account/mate-keys/${key.id}`);
		const detail = await f.browser.request(`${origin}/hosted/${machineId}`);
		expect(detail.text).toContain("How it's reached");
		expect(detail.text).toContain('Linked computers');
		expect(detail.text).toContain("This machine's own");
		expect(detail.text).toContain('Approve with passkey');
		expect(detail.text).not.toMatch(/\b(?:ssh|proxy|dial)\b/i);
		const code = detail.text.match(/class="code-match">([^<]+)<\/span>/)?.[1];
		expect(code).toMatch(/^[A-Z2-7]{4} [A-Z2-7]{4}$/);
		const approval = await f.browser.request(`${origin}/account/mate-keys/${key.id}?machine=${machineId}`);
		expect(approval.text).toContain(`Let MacBook reach Mate box?`);
		expect(approval.text).toContain(code!);
		await gw.store.db.query('update devices set last_connected_at = null where id = $1', [computer.deviceId]);
		const machines = await f.browser.request(`${origin}/machines`);
		expect(machines.text).toContain(`data-linked-computer="${computer.deviceId}"`);
		expect(machines.text).not.toContain(`data-device="${computer.deviceId}"`);
		await expect(dial(computer, machineId, { input: new PassThrough(), output: new PassThrough() })).rejects.toMatchObject({ code: 'not_approved' });
		expect(machine.mateComputers).toEqual([]);
		expect(authorizedKeys()).not.toContain(macSsh);
	});

	it('takes no list the gateway sends on its own: unsigned, signed by a passkey it never pinned, signed for another list, or for another machine', async () => {
		const mac = { id: computer.deviceId, name: 'MacBook', key: publicKeyB64u(computer.privateKey), ssh: macSsh };
		const content = mateListContent({ machine: machineId, version: 1, computers: [mac] });
		const unsigned = await sendList({ content });
		expect(unsigned).toMatchObject({ ok: false });
		expect(String(unsigned!.reason)).toContain('not signed by a passkey it trusts');

		const rogue = new Authenticator(origin);
		rogue.create({ rp: { id: 'whc.test' }, user: { id: 'gateway' }, challenge: 'x' });
		const forged = await sendList({ content, assertion: rogue.get({ challenge: mateListChallenge(content) }) });
		expect(String(forged!.reason)).toContain('does not trust');

		const other = mateListContent({ machine: machineId, version: 1, computers: [] });
		const swapped = await sendList({ content, assertion: f.authenticator.get({ challenge: mateListChallenge(other) }) });
		expect(String(swapped!.reason)).toContain('signed another challenge');

		// Signed by the owner, but for another of their machines: it can't be handed to this one.
		const elsewhere = mateListContent({ machine: crypto.randomUUID(), version: 1, computers: [mac] });
		const moved = await sendList({ content: elsewhere, assertion: f.authenticator.get({ challenge: mateListChallenge(elsewhere) }) });
		expect(String(moved!.reason)).toContain('for another machine');

		expect(machine.mateComputers).toEqual([]);
		expect(authorizedKeys()).toBe('ssh-ed25519 AAAAmine captain@laptop\n');
	});

	it('takes the list its owner signs on Account, and hands back its SSH host keys', async () => {
		const account = await f.browser.request(`${origin}/account`);
		expect(account.text).toContain('data-mate-keys');
		expect(account.text).toContain('waiting for your approval');
		const page = await f.browser.request(`${origin}/account/mate-keys/${keyId}`);
		expect(page.text).toMatch(/class="code-match">[A-Z2-7]{4} [A-Z2-7]{4}<\/span>/);
		expect(page.text).toContain('data-sign-mates');
		expect((await signOnAccount(keyId, 'approve')).ok).toBe(true);
		const hostedPage = await f.browser.request(`${origin}/hosted/${machineId}`);
		expect(hostedPage.text).toContain('Approved');
		expect(hostedPage.text).toContain('Took your approval');
		expect(hostedPage.text).toContain('With your passkey “test key”');
		expect(hostedPage.text).not.toMatch(/\b(?:ssh|proxy|dial)\b/i);
		const owner = (await gw.store.listUsers())[0]!;
		const other = await gw.store.createHosted({ user_id: owner.id, name: 'Scope check', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'fake' });
		try {
			const scoped = await f.browser.request(`${origin}/account/mate-keys/${keyId}?machine=${machineId}`);
			expect(scoped.text).toContain(`data-mate-machine="${machineId}"`);
			expect(scoped.text).not.toContain(`data-mate-machine="${other.id}"`);
			const all = await f.browser.request(`${origin}/account/mate-keys/${keyId}`);
			expect(all.text).toContain(`data-mate-machine="${other.id}"`);
		} finally {
			await gw.store.updateHosted(other.id, { state: 'deleted', deleted_at: Date.now() });
		}

		const m = await until(() => machineCall(computer, 'status', machineId), (m) => m.keysReady);
		expect(m).toMatchObject({ name: 'Mate box', slug: 'mate-box', reachable: true, ssh: true, hostKeys: [hostKey] });
		expect(m.targetEncryptionKey).toBeTruthy();
		expect(verifyTargetEncryptionKey(machineId, m.targetEncryptionKey!, m.targetEncryptionKeySig!, m.deviceKey!)).toBe(true);
		expect(machine.mateComputers.map((c) => c.id)).toEqual([computer.deviceId]);
		expect(saved?.version).toBe(1);
		// Its own lines stay; the block only the connector writes holds the approved key.
		expect(authorizedKeys()).toMatch(new RegExp(`^ssh-ed25519 AAAAmine captain@laptop\\n# Fleetyard mate keys.*\\nno-agent-forwarding,no-X11-forwarding ${macSsh.replace(/[+/]/g, '\\$&')} fleetyard-mate-key-${computer.deviceId}\\n# end of Fleetyard mate keys\\n$`));
		expect((await gw.store.listAudit(null)).map((a) => a.kind)).toContain('account.mate_key_approved');
	});

	it('offers state snapshots and event deltas from an acknowledged cursor', async () => {
		const fresh = await machinesCall(computer, 'home.events');
		expect(fresh.snapshotRequired).toBe(true);
		const snapshot = (fresh.snapshot as { phase: string; reachable: boolean }[]).find((machine) => machine.phase === 'reachable');
		expect(snapshot).toMatchObject({ phase: 'reachable', reachable: true });
		const history = await machinesCall(computer, 'home.events', { after: 0 });
		const states = (history.events as { state: string }[]).map((event) => event.state);
		expect(states).toContain('provisioning');
		expect(states).toContain('reachable');
		const delta = await machinesCall(computer, 'home.events', { after: history.cursor });
		expect(delta.snapshotRequired).toBe(false);
		expect(delta.events).toEqual([]);
		const invalid = await machinesCall(computer, 'home.events', { after: Number.MAX_SAFE_INTEGER });
		expect(invalid.snapshotRequired).toBe(true);
	});

	it('relays exact client-signed home intents and reuses their idempotent receipts', async () => {
		const launch = {
			action: 'launch' as const,
			targetId: machineId,
			homeId: 'release-mate',
			allowedProjectRefs: ['wheelhouse'],
			runtime: { harness: 'pi', agent: 'pi', model: 'gpt-5', effort: 'high', provider: 'openai' },
			selectedSecretNames: [] as [],
			targetFingerprint: fingerprint(publicKeyB64u(machineKey)),
			expiresAt: Date.now() + 60_000,
			requestId: crypto.randomUUID()
		};
		const intentSignature = sign(computer.privateKey, homeIntentMessage(launch));
		const first = await machinesCall(computer, 'home.launch', { machine: machineId, intent: launch, intentSignature });
		expect(first).toMatchObject({ result: { ok: true, requestId: launch.requestId, state: 'reachable' } });
		const launchEvents = await machinesCall(computer, 'home.events', { after: 0 });
		expect(launchEvents.events).toContainEqual(expect.objectContaining({ machine_id: machineId, home_id: launch.homeId, state: 'reachable', reachable: true }));
		const retry = await machinesCall(computer, 'home.launch', { machine: machineId, intent: launch, intentSignature });
		expect(retry).toMatchObject({ replayed: true, result: { requestId: launch.requestId } });
		expect(homeLaunches).toBe(1);
		const changed = { ...launch, homeId: 'another-mate' };
		await expect(machinesCall(computer, 'home.launch', { machine: machineId, intent: changed, intentSignature: sign(computer.privateKey, homeIntentMessage(changed)) })).rejects.toThrow(/request id/);
	});

	it('relays encrypted credentials to the verified target without storing plaintext at the gateway', async () => {
		const secret = 'vault-token-never-at-the-gateway';
		const runtimeToken = 'runtime-token-never-at-the-gateway';
		const credentials: HomeLaunchCredentials = {
			version: 1,
			targetId: machineId,
			homeId: 'credential-mate',
			requestId: crypto.randomUUID(),
			selectedSecretNames: ['OPENAI_API_KEY'],
			runtimeAuth: { codex: { access_token: runtimeToken } },
			vaultEntries: { OPENAI_API_KEY: secret }
		};
		const encryptionPublicKey = targetEncryptionPublicKey(machineEncryptionKey);
		const encryptionKeySignature = sign(machineKey, targetEncryptionKeyMessage(machineId, encryptionPublicKey));
		const credentialEnvelope = sealToVerifiedTargetKey(
			machineId,
			publicKeyB64u(machineKey),
			encryptionPublicKey,
			encryptionKeySignature,
			Buffer.from(JSON.stringify(credentials))
		);
		const launch = {
			action: 'launch' as const,
			targetId: machineId,
			homeId: credentials.homeId,
			allowedProjectRefs: ['wheelhouse'],
			runtime: { harness: 'pi', agent: 'pi', model: 'gpt-5', effort: 'high', provider: 'openai' },
			selectedSecretNames: credentials.selectedSecretNames,
			credentialEnvelope,
			targetFingerprint: fingerprint(publicKeyB64u(machineKey)),
			expiresAt: Date.now() + 60_000,
			requestId: credentials.requestId
		};
		const intentSignature = sign(computer.privateKey, homeIntentMessage(launch));
		launchedCredentials = undefined;
		const response = await machinesCall(computer, 'home.launch', { machine: machineId, intent: launch, intentSignature });
		expect(response).toMatchObject({ result: { ok: true, requestId: launch.requestId } });
		expect(launchedCredentials).toEqual(credentials);
		expect(JSON.parse(fs.readFileSync(path.join(home, '.codex', 'auth.json'), 'utf8'))).toEqual(credentials.runtimeAuth.codex);
		expect(fs.statSync(path.join(home, '.codex', 'auth.json')).mode & 0o777).toBe(0o600);
		const rows = await gw.store.db.query<{ intent: string }>('select intent from home_commands where request_id = $1', [launch.requestId]);
		expect(rows).toHaveLength(1);
		expect(rows[0]!.intent).not.toContain(secret);
		expect(rows[0]!.intent).not.toContain(runtimeToken);
		expect(JSON.parse(rows[0]!.intent).credentialEnvelope).toEqual(credentialEnvelope);

		const untrustedTargetKey = targetEncryptionKeyPair();
		const untrustedEnvelope = sealLaunchEnvelope(machineId, untrustedTargetKey.publicKey, Buffer.from(JSON.stringify(credentials)));
		const forgedLaunch = { ...launch, requestId: crypto.randomUUID(), credentialEnvelope: untrustedEnvelope };
		await expect(machinesCall(computer, 'home.launch', {
			machine: machineId,
			intent: forgedLaunch,
			intentSignature: sign(computer.privateKey, homeIntentMessage(forgedLaunch))
		})).rejects.toThrow(/target encryption key/);
		const rejectedRows = await gw.store.db.query('select request_id from home_commands where request_id = $1', [forgedLaunch.requestId]);
		expect(rejectedRows).toHaveLength(0);

		const failedCredentials = { ...credentials, requestId: crypto.randomUUID() };
		const failedEnvelope = sealToVerifiedTargetKey(
			machineId,
			publicKeyB64u(machineKey),
			encryptionPublicKey,
			encryptionKeySignature,
			Buffer.from(JSON.stringify(failedCredentials))
		);
		const failedLaunch = { ...launch, requestId: failedCredentials.requestId, credentialEnvelope: failedEnvelope };
		launchFailure = secret;
		try {
			await expect(machinesCall(computer, 'home.launch', {
				machine: machineId,
				intent: failedLaunch,
				intentSignature: sign(computer.privateKey, homeIntentMessage(failedLaunch))
			})).rejects.toThrow();
		} finally {
			launchFailure = undefined;
		}
		const failedRows = await gw.store.db.query<{ result: string }>('select result from home_commands where request_id = $1', [failedLaunch.requestId]);
		expect(failedRows).toHaveLength(1);
		expect(failedRows[0]!.result).not.toContain(secret);
		expect(JSON.parse(failedRows[0]!.result).message).toBe('The target could not prepare the requested launch.');
	});

	it('runs a launch once when it is retried while the first attempt is still running', async () => {
		const launch = {
			action: 'launch' as const,
			targetId: machineId,
			homeId: 'slow-mate',
			allowedProjectRefs: ['wheelhouse'],
			runtime: { harness: 'pi', agent: 'pi', model: 'gpt-5', effort: 'high', provider: 'openai' },
			selectedSecretNames: [] as [],
			targetFingerprint: fingerprint(publicKeyB64u(machineKey)),
			expiresAt: Date.now() + 60_000,
			requestId: crypto.randomUUID()
		};
		const intentSignature = sign(computer.privateKey, homeIntentMessage(launch));
		let release!: () => void;
		launchGate = new Promise((r) => (release = r));
		const before = homeLaunches;
		try {
			const first = machinesCall(computer, 'home.launch', { machine: machineId, intent: launch, intentSignature }).catch((error: unknown) => error);
			const deadline = Date.now() + 3000;
			while (homeLaunches === before && Date.now() < deadline) await new Promise((r) => setTimeout(r, 10));
			const retry = machinesCall(computer, 'home.launch', { machine: machineId, intent: launch, intentSignature });
			await first;
			await new Promise((r) => setTimeout(r, 200));
			release();
			expect(await retry).toMatchObject({ result: { ok: true, requestId: launch.requestId, state: 'reachable' } });
			expect(homeLaunches).toBe(before + 1);
		} finally {
			release();
			launchGate = undefined;
		}
	});

	it('refuses a home stop until the target signs a fresh clean drain report', async () => {
		const stop = {
			action: 'stop' as const,
			targetId: machineId,
			homeId: 'release-mate',
			targetFingerprint: fingerprint(publicKeyB64u(machineKey)),
			expiresAt: Date.now() + 60_000,
			requestId: crypto.randomUUID()
		};
		const intentSignature = sign(computer.privateKey, homeIntentMessage(stop));
		homeDrainSafe = false;
		await expect(machinesCall(computer, 'home.stop', { machine: machineId, intent: stop, intentSignature })).rejects.toThrow();
		expect(homeStops).toBe(0);
		homeDrainSafe = true;
		try {
			const retry = { ...stop, requestId: crypto.randomUUID() };
			const retrySignature = sign(computer.privateKey, homeIntentMessage(retry));
			const result = await machinesCall(computer, 'home.stop', { machine: machineId, intent: retry, intentSignature: retrySignature });
			expect(result).toMatchObject({ result: { ok: true, state: 'stopped', requestId: retry.requestId, drain: { safe: true } } });
			expect(homeStops).toBe(1);
			const events = await machinesCall(computer, 'home.events', { after: 0 });
			expect(events.events).toContainEqual(expect.objectContaining({ machine_id: machineId, home_id: stop.homeId, state: 'stopped', reachable: false }));
		} finally {
			homeDrainSafe = true;
		}
	});

	it('carries SSH both ways, end to end, under flow control', async () => {
		const before = connections;
		const data = crypto.randomBytes(3 * 1024 * 1024 + 17);
		expect((await echo(computer, machineId, data)).equals(data)).toBe(true);
		// By name or alias too: the computer looks the machine's id up first.
		expect((await echo(computer, 'fy-mate-box', Buffer.from('hello'))).toString()).toBe('hello');
		expect(connections).toBe(before + 2);
		const dials = (await gw.store.listAudit(null)).filter((a) => a.kind === 'mate.dial').map((a) => JSON.parse(a.detail));
		expect(dials[dials.length - 1]).toMatchObject({ machine: 'Mate box', machineId, end: 'closed' });
		expect(dials.some((d) => d.bytesIn === data.length && d.bytesOut === data.length)).toBe(true);

		const input = new PassThrough();
		const output = new PassThrough();
		const open = dial(computer, machineId, { input, output });
		const received = new Promise<void>((resolve) => output.once('data', () => resolve()));
		input.write('active');
		await received;
		expect(gw.mateLink.liveDials(machineId, computer.deviceId)).toBe(1);
		input.end();
		await open;
		await until(async () => gw.mateLink.liveDials(machineId, computer.deviceId), (n) => n === 0);
		const userId = (await gw.store.listUsers())[0]!.id;
		await until(() => gw.store.lastMateDial(userId, computer.deviceId, machineId), (at) => at !== null);
	});

	it("refuses a dial the machine can't check: signed with another key, too old, or used before", async () => {
		const notMine = await rawDial(computer, machineId, machineAuth(computer, Date.now(), undefined, newKeyPair().privateKey));
		expect(notMine).toMatchObject({ t: 'refused', code: 'machine_refused' });
		expect(String(notMine.message)).toContain('a bad signature');
		const old = await rawDial(computer, machineId, machineAuth(computer, Date.now() - 10 * 60_000));
		expect(String(old.message)).toContain('too old');
		const once = machineAuth(computer);
		expect(await rawDial(computer, machineId, once)).toMatchObject({ t: 'open' });
		const again = await rawDial(computer, machineId, once);
		expect(String(again.message)).toContain('used before');
		expect(await rawDial(computer, machineId, undefined)).toMatchObject({ code: 'machine_refused' });
	});

	it('takes no list older than the one it has, however it is signed', async () => {
		const v1 = (await gw.store.getMateList(machineId))!;
		const input = new PassThrough();
		const output = new PassThrough();
		const open = dial(computer, machineId, { input, output });
		// Handled from the start: on a slower store the dial can end while the removal is still being answered.
		open.catch(() => {});
		input.write('ping');
		await new Promise((r) => output.once('data', r));
		// Remove and approve again: version 3, the same computer. Unlinking ends its open connection.
		expect((await signOnAccount(keyId, 'remove')).ok).toBe(true);
		await expect(open).rejects.toBeInstanceOf(MateError);
		await until(() => machine.mateComputers.length, (n) => n === 0);
		expect(authorizedKeys()).toBe('ssh-ed25519 AAAAmine captain@laptop\n');
		await expect(dial(computer, machineId, { input: new PassThrough(), output: new PassThrough() })).rejects.toMatchObject({ code: 'not_approved' });
		const r = await machinesCall(computer, 'ssh-key', { publicKey: macSsh });
		keyId = (r.key as { id: string }).id;
		expect((await signOnAccount(keyId, 'approve')).ok).toBe(true);
		await until(() => machine.mateComputers.length, (n) => n === 1);
		expect(saved?.version).toBe(3);
		const stale = await sendList({ content: v1.content, assertion: JSON.parse(v1.assertion) });
		expect(String(stale!.reason)).toContain('older');
		expect(saved?.version).toBe(3);
	});
});

describe('who may dial and call the machines API', () => {
	it("refuses another user's computer, a hosted machine's own key, and an unknown device", async () => {
		const g = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'other' });
		await acceptInvite(g, `${origin}/invite/${token}`, 'Other');
		const theirs = await pairMachine(g, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Their laptop' });
		theirs.connector.stop();
		const them: Computer = { gateway: origin, deviceId: theirs.deviceId, privateKey: theirs.privateKey, lookup: loopbackLookup };
		await expect(machineCall(them, 'status', machineId)).rejects.toMatchObject({ code: 'no_machine' });
		await expect(machineCall(them, 'start', 'Mate box')).rejects.toMatchObject({ code: 'no_machine' });
		await expect(dial(them, machineId, { input: new PassThrough(), output: new PassThrough() })).rejects.toMatchObject({ code: 'no_machine' });
		expect(await listMachines(them)).toEqual([]);

		const itself: Computer = { gateway: origin, deviceId: machineDevice, privateKey: machineKey, lookup: loopbackLookup };
		await expect(listMachines(itself)).rejects.toMatchObject({ code: 'not_allowed' });
		expect(await rawDial(itself, machineId, machineAuth(itself))).toMatchObject({ code: 'not_allowed' });

		const stranger: Computer = { gateway: origin, deviceId: crypto.randomUUID(), privateKey: newKeyPair().privateKey, lookup: loopbackLookup };
		await expect(listMachines(stranger)).rejects.toMatchObject({ code: 'unknown_device' });
		// Signed with another key than the device's own.
		await expect(listMachines({ ...computer, privateKey: newKeyPair().privateKey })).rejects.toMatchObject({ code: 'unknown_device' });
	});

	it('refuses a machines API request sent twice, or with a stale time', async () => {
		const request = JSON.stringify({ action: 'list', ts: Date.now(), nonce: crypto.randomBytes(18).toString('base64url') });
		const body = { deviceId: computer.deviceId, request, sig: sign(computer.privateKey, machinesMessage(request)) };
		expect((await postJson(origin, '/v1/machines', body, loopbackLookup)).status).toBe(200);
		expect((await postJson(origin, '/v1/machines', body, loopbackLookup)).status).toBe(400);
		const old = JSON.stringify({ action: 'list', ts: Date.now() - 10 * 60_000, nonce: crypto.randomBytes(18).toString('base64url') });
		expect((await postJson(origin, '/v1/machines', { deviceId: computer.deviceId, request: old, sig: sign(computer.privateKey, machinesMessage(old)) }, loopbackLookup)).status).toBe(400);
	});

	it('keeps the existing in-flight-work guard on the provider lifecycle API', async () => {
		machineTasks = 1;
		gw.hub.link(machineDevice)!.activity = { cpu: 0, tasks: 1, homes: [{ name: 'firstmate', tasks: 1 }], at: Date.now() };
		await expect(machineCall(computer, 'stop', machineId)).rejects.toMatchObject({ code: 'not_done' });
		machineTasks = 0;
		gw.hub.link(machineDevice)!.activity = { cpu: 0, tasks: 0, homes: [{ name: 'firstmate', tasks: 0 }], at: Date.now() };
	});

	it('lists, stops and wakes the machine for the computer, and a stopped one takes no dial', async () => {
		const [m] = await listMachines(computer);
		expect(m).toMatchObject({ id: machineId, slug: 'mate-box', state: 'running', reachable: true, ssh: true, keysReady: true });
		const instance = provisioner.created[0]!.instanceId;
		expect((await machineCall(computer, 'stop', machineId)).state).toBe('stopping');
		expect(provisioner.calls).toContain(`stop ${instance}`);
		expect((await machineCall(computer, 'status', machineId)).state).toBe('stopped');
		await expect(dial(computer, machineId, { input: new PassThrough(), output: new PassThrough() })).rejects.toMatchObject({ code: 'not_running', state: 'stopped' });
		const woken = await wake(computer, 'Mate box', { intervalMs: 50, timeoutMs: 10_000 });
		expect(woken).toMatchObject({ state: 'running', reachable: true, keysReady: true });
		expect(provisioner.calls).toContain(`start ${instance}`);
		expect((await echo(computer, machineId, Buffer.from('awake'))).toString()).toBe('awake');
		const audit = (await gw.store.listAudit(null)).filter((a) => a.kind === 'hosted.stopped' || a.kind === 'hosted.started').map((a) => JSON.parse(a.detail));
		expect(audit).toEqual(expect.arrayContaining([expect.objectContaining({ by: 'computer', computer: 'MacBook', machine: 'Mate box' })]));
	});

	it('forgets a removed computer at once: its dials end, and the machine stops letting it in', async () => {
		const input = new PassThrough();
		const output = new PassThrough();
		const open = dial(computer, machineId, { input, output });
		// Handled from the start: on a slower store the dial can end before the expectation below watches it.
		open.catch(() => {});
		input.write('ping');
		await new Promise((r) => output.once('data', r));
		// Watched from now: the dial can end before the removal's response arrives.
		const ended = expect(open).rejects.toBeInstanceOf(MateError);
		const removed = await f.browser.request(`${origin}/machines/${computer.deviceId}/remove`, { form: {} });
		expect(removed.status).toBe(303);
		await ended;
		// The gateway can take a computer away on its own, never add one: the machine forgets it.
		await until(() => machine.mateComputers.length, (n) => n === 0);
		expect(saved).toMatchObject({ version: 3, forgotten: [computer.deviceId] });
		expect(authorizedKeys()).toBe('ssh-ed25519 AAAAmine captain@laptop\n');
		expect(await rawDial(computer, machineId, machineAuth(computer))).toMatchObject({ code: 'not_allowed' });
		// Sent the signed list again (it still names the computer), the machine keeps it forgotten.
		await gw.hosted.sshKeysChanged((await gw.store.listUsers())[0]!.id);
		expect(machine.mateComputers).toEqual([]);
	});
});

describe("a machine's trust, as the owner and their computer see it", () => {
	let studio: Computer;
	let studioKey: string;
	let added = '';
	const owner = async () => (await gw.store.listUsers())[0]!;
	const credId = (i: number) => Buffer.from(f.authenticator.creds[i]!.id).toString('base64url');

	it('offers only a passkey the machines pinned to sign a list, after another is added', async () => {
		const p = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Studio' });
		p.connector.stop();
		studio = { gateway: origin, deviceId: p.deviceId, privateKey: p.privateKey, lookup: loopbackLookup };
		studioKey = ((await machinesCall(studio, 'ssh-key', { publicKey: sshKeyLine() })).key as { id: string }).id;

		await f.browser.postJson(`${origin}/auth/verify`, { purpose: 'stepup', ...JSON.parse(await stepupField(f)) });
		const { ceremonyId, options } = await f.browser.postJson(`${origin}/account/passkeys/options`, {});
		expect((await f.browser.postJson(`${origin}/account/passkeys/verify`, { ceremonyId, response: f.authenticator.create(options), passkeyName: 'phone' })).ok).toBe(true);
		added = credId(1);

		const o = await f.browser.postJson(`${origin}/account/mate-keys/${studioKey}/machines/${machineId}/approve/options`, {});
		expect(o.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([credId(0)]);
		// Signed with the new passkey anyway, the gateway keeps no list a machine would refuse.
		const forced = await f.browser.request(`${origin}/account/mate-keys/${studioKey}/machines/${machineId}/approve/verify`, {
			json: { ceremonyId: o.ceremonyId, response: f.authenticator.get({ ...o.options, allowCredentials: [{ id: added }] }) }
		});
		expect(forced.status).toBe(401);
		expect(parseMateList((await gw.store.getMateList(machineId))!.content)!.computers.map((c) => c.id)).not.toContain(studio.deviceId);

		expect((await signOnAccount(studioKey, 'approve')).ok).toBe(true);
		expect(await machineCall(studio, 'status', machineId)).toMatchObject({ keysReady: true, matesRefused: null });
	});

	it("hands over the machine's SSH host keys signed by its device key, which the computer checks", async () => {
		const m = await machineCall(studio, 'status', machineId);
		expect(m.deviceKey).toBe(publicKeyB64u(machineKey));
		expect(checkedHostKeys(m)).toEqual([hostKey]);
		expect(checkedHostKeys(m, m.deviceKey!)).toEqual([hostKey]);
		// Keys the gateway swapped, or a device key other than the one the computer saw before, are refused.
		expect(() => checkedHostKeys({ ...m, hostKeys: [sshKeyLine()] })).toThrow(expect.objectContaining({ code: 'bad_signature' }));
		const other = publicKeyB64u(newKeyPair().privateKey);
		expect(() => checkedHostKeys(m, other)).toThrow(expect.objectContaining({ code: 'key_changed' }));
		expect(() => checkedHostKeys({ ...m, deviceKey: other })).toThrow(expect.objectContaining({ code: 'bad_signature' }));
		expect(() => checkedHostKeys({ ...m, hostKeysSig: null })).toThrow(expect.objectContaining({ code: 'unsigned' }));
	});

	it('approves a computer machine by machine: a stopped machine takes it when started, one that trusts none of the passkeys is skipped', async () => {
		const user = await owner();
		const extra = async (name: string, pins: string[]) => {
			const m = await gw.store.createHosted({ user_id: user.id, name, size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'fake' });
			return (await gw.store.updateHosted(m.id, { state: 'stopped', pins: JSON.stringify(pins) }))!;
		};
		const spare = await extra('Spare box', [credId(0)]);
		const old = await extra('Old box', ['a-passkey-no-longer-on-the-account']);
		try {
			const before = (await gw.store.getMateList(machineId))!.version;
			const page = (await f.browser.request(`${origin}/account/mate-keys/${studioKey}`)).text;
			const row = (id: string) => page.slice(page.indexOf(`data-mate-machine="${id}"`)).split('</li>')[0]!;
			expect(row(spare.id)).toContain('Waiting for your approval when Spare box starts');
			expect(row(spare.id)).toContain('data-sign-mates');
			expect(row(old.id)).toContain('needs passkey update');
			expect(row(old.id)).not.toContain('data-sign-mates');
			expect(row(machineId)).toContain('Took your approval');

			const skipped = await f.browser.request(`${origin}/account/mate-keys/${studioKey}/machines/${old.id}/approve/options`, { json: {} });
			expect(skipped.status).toBe(409);
			expect(JSON.parse(skipped.text).error).toContain('needs passkey update');

			expect((await signOnAccount(studioKey, 'approve', spare.id)).ok).toBe(true);
			expect(parseMateList((await gw.store.getMateList(spare.id))!.content)).toMatchObject({ machine: spare.id, version: 1, computers: [{ id: studio.deviceId }] });
			expect((await gw.store.getMateList(old.id))).toBeUndefined();
			// The running machine's own list is untouched, and still lets the computer in.
			expect((await gw.store.getMateList(machineId))!.version).toBe(before);
			expect(await machineCall(studio, 'status', machineId)).toMatchObject({ keysReady: true });
			const after = (await f.browser.request(`${origin}/account/mate-keys/${studioKey}`)).text;
			expect(after.slice(after.indexOf(`data-mate-machine="${spare.id}"`)).split('</li>')[0]).toContain('Will take your approval when Spare box starts');
		} finally {
			await gw.store.updateHosted(spare.id, { state: 'deleted' });
			await gw.store.updateHosted(old.id, { state: 'deleted' });
		}
	});

	it("counts only machines that still exist, and says a computer is approved only while one of their lists names it", async () => {
		// Studio was approved for Spare box, since deleted: only Mate box counts.
		const row = () => f.browser.request(`${origin}/account`).then((r) => r.text.slice(r.text.indexOf('data-mate-keys')));
		expect(await row()).toContain('approved for 1 of 1 machine');
		const offer = async () => ((await machinesCall(studio, 'ssh-key', { publicKey: (await gw.store.getSshKey((await owner()).id, studioKey))!.public_key })).key as { approved: boolean }).approved;
		expect(await offer()).toBe(true);
		expect((await signOnAccount(studioKey, 'remove')).ok).toBe(true);
		expect(await offer()).toBe(false);
		expect(await row()).toContain('waiting for your approval');
		expect((await signOnAccount(studioKey, 'approve')).ok).toBe(true);
		expect(await offer()).toBe(true);
		expect(await machineCall(studio, 'status', machineId)).toMatchObject({ keysReady: true });
	});

	it('treats a machine that did not answer as not ready yet, not as refusing', async () => {
		const link = gw.hub.link(machineDevice)!;
		const request = link.request.bind(link);
		link.request = async () => undefined;
		try {
			await gw.hosted.sshKeysChanged((await owner()).id);
			const m = await machineCall(studio, 'status', machineId);
			expect(m).toMatchObject({ keysReady: false, matesRefused: null });
			await expect(wake(studio, machineId, { intervalMs: 50, timeoutMs: 300 })).rejects.toMatchObject({ code: 'timeout' });
			expect((await f.browser.request(`${origin}/account`)).text).not.toContain('data-mates-refused');
		} finally {
			link.request = request;
		}
		await gw.hosted.sshKeysChanged((await owner()).id);
		expect(await machineCall(studio, 'status', machineId)).toMatchObject({ keysReady: true });
	});

	it("shows plainly when a machine refuses the owner's list, on Account and to the computer", async () => {
		// A list signed by a passkey the machine never pinned: it refuses it.
		const user = await owner();
		const current = (await gw.store.getMateList(machineId))!;
		const content = mateListContent({ machine: machineId, version: current.version + 1, computers: [{ id: studio.deviceId, name: 'Studio', key: publicKeyB64u(studio.privateKey), ssh: (await gw.store.getSshKey(user.id, studioKey))!.public_key }] });
		const assertion = f.authenticator.get({ challenge: mateListChallenge(content), allowCredentials: [{ id: added }] });
		expect(await gw.store.putMateList(machineId, user.id, current.version + 1, content, JSON.stringify(assertion))).toBe(true);
		await gw.hosted.sshKeysChanged(user.id);

		const m = await machineCall(studio, 'status', machineId);
		expect(m.keysReady).toBe(false);
		expect(m.matesRefused).toContain('not signed by a passkey it trusts');
		await expect(wake(studio, machineId, { intervalMs: 50, timeoutMs: 10_000 })).rejects.toMatchObject({ code: 'mates_refused' });
		const account = (await f.browser.request(`${origin}/account`)).text;
		expect(account).toContain('data-mates-refused');
		expect(account).toContain('not signed by a passkey it trusts');
		expect((await f.browser.request(`${origin}/account/mate-keys/${studioKey}`)).text).toContain('data-mates-refused');
	});

	it('trusts a new passkey at once when one it pinned signs the list that adds it, then takes the list', async () => {
		const o = await f.browser.postJson(`${origin}/machines/${machineDevice}/pins/options`, {});
		expect(o.options.allowCredentials.map((c: { id: string }) => c.id)).toEqual([credId(0)]);
		const r = await f.browser.postJson(`${origin}/machines/${machineDevice}/pins/verify`, { ref: o.ref, response: f.authenticator.get(o.options) });
		expect(r).toMatchObject({ ok: true });
		expect(r.pending).toBeUndefined();
		expect(machine.pins.map((p) => p.id).sort()).toEqual([credId(0), added].sort());
		expect(machine.pendingPins).toBeUndefined();
		expect(gw.hub.link(machineDevice)!.pins.sort()).toEqual([credId(0), added].sort());
		expect(await machineCall(studio, 'status', machineId)).toMatchObject({ keysReady: true, matesRefused: null });
		expect((await f.browser.request(`${origin}/account`)).text).not.toContain('data-mates-refused');
	});

	it("never takes a pins change bound to a list the passkey didn't sign", async () => {
		const link = gw.hub.link(machineDevice)!;
		const ref = crypto.randomUUID();
		const c = await link.request({ t: 'pins.challenge', ref }, 'pins.challenge', 5000);
		const rogue = new Authenticator(origin);
		rogue.create({ rp: { id: 'whc.test' }, user: { id: 'gateway' }, challenge: 'x' });
		const signed = machine.pins;
		const swapped = [...signed, { id: 'rogue', publicKey: signed[0]!.publicKey, alg: signed[0]!.alg, name: 'rogue' }];
		const assertion = f.authenticator.get({ challenge: pinsListChallenge(String(c!.challenge), signed), allowCredentials: [{ id: credId(0) }] });
		const r = await link.request({ t: 'pins.update', ref, passkeys: swapped, assertion }, 'pins.updated', 5000);
		expect(r).toMatchObject({ ok: false });
		expect(machine.pins.map((p) => p.id)).not.toContain('rogue');
	});

	it('acts on no machine when an SSH name could mean two, and lets no new machine share one', async () => {
		const user = await owner();
		await expect(gw.hosted.create(user, Hosted.check({ name: 'Mate.box', size: 'small', region: 'us-east-1', plan: 'auto' }) as never)).rejects.toThrow(/share the SSH name fy-mate-box/);
		// One made before names were checked that way.
		const twin = await gw.store.createHosted({ user_id: user.id, name: 'Mate_box', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'fake' });
		try {
			await expect(machineCall(studio, 'stop', 'fy-mate-box')).rejects.toMatchObject({ code: 'no_machine', message: expect.stringContaining('share the SSH name fy-mate-box') });
			await expect(dial(studio, 'fy-mate-box', { input: new PassThrough(), output: new PassThrough() })).rejects.toMatchObject({ code: 'no_machine' });
			expect((await machineCall(studio, 'status', 'Mate box')).id).toBe(machineId);
			expect((await machineCall(studio, 'status', twin.id)).id).toBe(twin.id);
			expect(provisioner.calls.filter((c) => c.startsWith('stop')).length).toBe(1);
		} finally {
			await gw.store.updateHosted(twin.id, { state: 'deleted' });
		}
	});

	it('registers remote mates by the Mac, reports only home counts, and never manages the mate from Fleetyard', async () => {
		const register = (charter: string) => machinesCall(studio, 'mate.register', { machine: machineId, name: 'fleetyard-demo-mate', charter, home: '/home/captain/fm-home' });
		const first = await register('Takes the small demo tasks.');
		expect(first).toMatchObject({ ok: true, mate: { name: 'fleetyard-demo-mate', home: 'fm-home' } });
		const owner = (await gw.store.listUsers())[0]!;
		let registered = (await gw.store.listMates(owner.id)).filter((mate) => mate.home === 'fm-home');
		expect(registered).toMatchObject([{ name: 'fleetyard-demo-mate', charter: 'Takes the small demo tasks.', parent_ref: `device:${studio.deviceId}`, machine_ref: `hosted:${machineId}`, home: 'fm-home' }]);
		const second = await register('Updated charter.');
		expect(second).toMatchObject({ ok: true, mate: { id: (first.mate as { id: string }).id } });
		registered = (await gw.store.listMates(owner.id)).filter((mate) => mate.home === 'fm-home');
		expect(registered).toHaveLength(1);

		const link = gw.hub.link(machineDevice)!;
		link.activity = { cpu: 0.01, tasks: 2, homes: [{ name: 'firstmate', tasks: 0 }, { name: 'fm-home', tasks: 2 }], at: Date.now() };
		const idle = Date.now() - 4 * 60 * 60_000 - 60_000;
		await gw.store.db.query('update relay_sessions set last_seen_at = $1 where device_id = $2', [idle, machineDevice]);
		await gw.store.updateHosted(machineId, { plan: 'auto', running_since: idle, active_at: idle });
		await gw.hosted.sweep();
		expect((await gw.store.getHosted(machineId))?.state).toBe('running');
		expect((await gw.store.getHosted(machineId))?.active_at).toBeGreaterThan(idle);
		const machinePage = await f.browser.request(`${origin}/hosted/${machineId}`);
		expect(machinePage.text).toContain('fleetyard-demo-mate');
		expect(machinePage.text).toContain('Working · 2 tasks');
		expect(machinePage.text).toContain('for the Firstmate on Studio');
		expect(machinePage.text).toContain('Managed from Studio’s Wheelhouse');
		// The mates are in Wheelhouse now; their machine's page never manages them either.
		expect(machinePage.text).not.toContain(`/mates/${registered[0]!.id}/retire`);
		expect(machinePage.text).not.toContain(`/mates/${registered[0]!.id}/hand`);
		expect(new URL((await f.browser.request(`${origin}/mates`)).location!, origin).pathname).toBe('/moved');
		await gw.store.db.query('update devices set last_connected_at = null where id = $1', [studio.deviceId]);
		const machinesPage = await f.browser.request(`${origin}/machines`);
		expect(machinesPage.text).toContain(`data-linked-computer="${studio.deviceId}"`);
		expect(machinesPage.text).not.toContain(`data-device="${studio.deviceId}"`);
		link.activity = undefined;

		const retired = await machinesCall(studio, 'mate.retire', { machine: machineId, home: 'fm-home' });
		expect(retired).toMatchObject({ ok: true, retired: true });
		expect((await gw.store.listMates(owner.id)).filter((mate) => mate.home === 'fm-home')).toEqual([]);
		await register('Registered again.');
		expect((await signOnAccount(studioKey, 'remove')).ok).toBe(true);
		expect((await gw.store.listMates(owner.id)).filter((mate) => mate.home === 'fm-home')).toEqual([]);
	});
});

describe('pieces', () => {
	it('rewrites only its own block of authorized_keys', () => {
		const k = sshKeyLine();
		const once = withMateKeys('a\nb\n', [{ id: 'x', publicKey: k }]);
		expect(once).toBe(`a\nb\n# Fleetyard mate keys: whc-connector rewrites everything from here to the end line\nno-agent-forwarding,no-X11-forwarding ${k} fleetyard-mate-key-x\n# end of Fleetyard mate keys\n`);
		expect(withMateKeys(`${once}c\n`, [])).toBe('a\nb\nc\n');
		expect(withMateKeys('', [])).toBe('');
	});

	it('takes only OpenSSH public keys it can trust', () => {
		const k = sshKeyLine();
		expect(parseSshKey(`${k} me@host`)).toBe(k);
		expect(parseSshKey(k.replace('ssh-ed25519 ', 'ssh-rsa '))).toBeUndefined();
		expect(parseSshKey('ssh-ed25519 not-base64!')).toBeUndefined();
		expect(parseSshKey(`ssh-dss ${k.split(' ')[1]}`)).toBeUndefined();
		const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey.export({ format: 'jwk' }) as { n: string; e: string };
		const str = (b: Buffer) => {
			const len = Buffer.alloc(4);
			len.writeUInt32BE(b.length);
			return Buffer.concat([len, b]);
		};
		const mpint = (b64: string) => {
			const b = Buffer.from(b64, 'base64url');
			return str(b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b);
		};
		const short = `ssh-rsa ${Buffer.concat([str(Buffer.from('ssh-rsa')), mpint(rsa.e), mpint(rsa.n)]).toString('base64')}`;
		expect(parseSshKey(short)).toBeUndefined();
	});
});
