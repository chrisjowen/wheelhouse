// A second mate on a new machine of its own, asked for by a paired computer's Wheelhouse through the
// machines API (docs/gateway-contracts.md, "New mate machine"): nothing is created until the owner's
// passkey approves it on Fleetyard, and that one approval launches a room with the computer already on
// its passkey-signed mate list. The same request id then reports how far it got.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import { MateError, machinesCall, type Computer } from '../src/connector/mate.js';
import { sshServer } from '../src/connector/ssh.js';
import { provisionUserData } from '../src/hosted/aws.js';
import { CloudPolicies } from '../src/cloud-policy.js';
import { mateLaunchPhase } from '../src/hosted/mate-launch.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { parseMateList, rawPublicKey } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { MateLaunch } from '../src/store.js';
import { acceptInvite, newFlow, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

class FakeProvisioner implements Provisioner {
	readonly kind = 'fake';
	readonly expected = { createMs: 1000, startMs: 1000 };
	created: (InstanceSpec & { instanceId: string })[] = [];
	instances = new Map<string, InstanceState>();
	async create(spec: InstanceSpec) {
		const instanceId = `i-${this.created.length.toString(16).padStart(17, '0')}`;
		this.created.push({ ...spec, instanceId });
		this.instances.set(instanceId, 'running');
		return instanceId;
	}
	async start(id: string) {
		this.instances.set(id, 'running');
	}
	async stop(id: string) {
		this.instances.set(id, 'stopped');
	}
	async destroy(id: string) {
		this.instances.set(id, 'terminated');
	}
	async state(id: string) {
		return this.instances.get(id);
	}
}

function sshKeyLine(): string {
	const raw = rawPublicKey(crypto.createPublicKey(newKeyPair().privateKey));
	const str = (b: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, b.length]), b]);
	return `ssh-ed25519 ${Buffer.concat([str(Buffer.from('ssh-ed25519')), str(raw)]).toString('base64')}`;
}

let gw: Gateway;
let origin: string;
let provisioner: FakeProvisioner;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
let f: Flow;
let computer: Computer;
let home: string;
let room: Connector | undefined;
const macSsh = sshKeyLine();
const ask = (fields: Record<string, unknown>) =>
	machinesCall(computer, 'mate.machine', { name: 'api-mate', charter: 'Own the API docs.', projects: ['wheelhouse-cloud'], size: 'small', region: 'us-east-1', publicKey: macSsh, ...fields });

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	provisioner = new FakeProvisioner();
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), { provisioner });
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'owner' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
	const mac = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'MacBook' });
	mac.connector.stop();
	computer = { gateway: origin, deviceId: mac.deviceId, privateKey: mac.privateKey, lookup: loopbackLookup };
	home = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-mate-launch-'));
	fs.mkdirSync(path.join(home, 'etc'));
	fs.writeFileSync(path.join(home, 'etc', 'ssh_host_ed25519_key.pub'), `${sshKeyLine()} root@room\n`);
	fs.mkdirSync(path.join(home, '.ssh'));
}, 60_000);

afterAll(async () => {
	room?.stop();
	await gw?.close();
	await wh?.close();
	if (home) fs.rmSync(home, { recursive: true, force: true });
});

describe('a second mate on a new machine of its own, from a paired computer', () => {
	const requestId = crypto.randomUUID();
	let launchId = '';
	let approvePath = '';

	it('records the ask and points at the passkey approval, creating nothing yet', async () => {
		const first = await ask({ requestId });
		const launch = first.launch as { id: string; phase: string; state: string };
		launchId = launch.id;
		expect(launch).toMatchObject({ state: 'pending', phase: 'approve' });
		expect(first).toMatchObject({ approve: `${origin}/mates/launch/${launch.id}`, machine: null, mate: null, ssh: null });
		approvePath = new URL(first.approve as string).pathname;
		expect(provisioner.created).toHaveLength(0);
		const owner = (await gw.store.listUsers())[0]!;
		expect(await gw.store.countHosted(owner.id)).toBe(0);
		expect(await gw.store.listMates(owner.id)).toEqual([]);
		// Its key is offered, but no machine lets it in until a passkey signs a list naming it.
		expect((await gw.store.listSshKeys(owner.id)).map((k) => k.public_key)).toEqual([macSsh]);
		expect((await gw.store.listAudit(owner.id)).map((a) => a.kind)).toContain('mate.launch_asked');
	});

	it('answers a retry with the same launch, and refuses the id for a different ask', async () => {
		const again = await ask({ requestId });
		expect((again.launch as { id: string }).id).toBe(launchId);
		await expect(ask({ requestId, size: 'large' })).rejects.toMatchObject({ code: 'not_done', message: 'This launch id was already used for a different request.' });
	});

	it('never puts a mate on a machine that exists, and checks what it is asked', async () => {
		await expect(ask({ requestId: crypto.randomUUID(), machine: 'anything' })).rejects.toMatchObject({ code: 'bad_request', message: 'A second mate always gets a new machine: send no machine.' });
		await expect(ask({ requestId: crypto.randomUUID(), name: 'Bad Name' })).rejects.toMatchObject({ code: 'bad_request' });
		await expect(ask({ requestId: crypto.randomUUID(), region: 'eu-west-1' })).rejects.toMatchObject({ code: 'bad_request', message: 'Pick a region that is open.' });
		await expect(ask({ requestId: crypto.randomUUID(), publicKey: 'not a key' })).rejects.toBeInstanceOf(MateError);
		await expect(ask({ requestId: 'not-a-uuid', name: 'other-mate' })).rejects.toMatchObject({ code: 'bad_request', message: 'requestId must be a lower-case UUID the computer keeps for retries.' });
	});

	it('shows the owner what they approve: the mate, its machine and the computer with its code', async () => {
		const page = await f.browser.request(`${origin}${approvePath}`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Launch <em>api-mate</em>?');
		expect(page.text).toContain('Own the API docs.');
		expect(page.text).toContain('MacBook');
		expect(page.text).toContain('Launch with passkey');
		// Someone else's account sees nothing of it.
		const other = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'other' });
		await acceptInvite(other, `${origin}/invite/${token}`, 'Other');
		expect((await other.browser.request(`${origin}${approvePath}`)).status).toBe(404);
		expect((await other.browser.request(`${origin}${approvePath}/options`, { json: {} })).status).toBe(404);
	});

	it('launches a room with one passkey, its first mate list naming the computer', async () => {
		const { ceremonyId, options } = await f.browser.postJson(`${origin}${approvePath}/options`, {});
		// A different passkey response than the one asked for launches nothing.
		expect((await f.browser.request(`${origin}${approvePath}/verify`, { json: { ceremonyId: 'nope', response: f.authenticator.get(options) } })).status).toBe(401);
		const again = await f.browser.postJson(`${origin}${approvePath}/options`, {});
		const done = await f.browser.postJson(`${origin}${approvePath}/verify`, { ceremonyId: again.ceremonyId, response: f.authenticator.get(again.options) });
		expect(ceremonyId).not.toBe(again.ceremonyId);
		const owner = (await gw.store.listUsers()).find((u) => u.name === 'Chris')!;
		const [machine] = await gw.store.listHosted(owner.id);
		const [mate] = await gw.store.listMates(owner.id);
		expect(done).toEqual({ ok: true, next: `/mates/${mate!.id}/hand` });
		expect(machine).toMatchObject({ name: 'api-mate', crew: 'room', size: 'small', plan: 'auto' });
		expect(provisioner.created).toHaveLength(1);
		expect(provisioner.created[0]).toMatchObject({ machineId: machine!.id, crew: 'room' });
		expect(mate).toMatchObject({ name: 'api-mate', parent_ref: `device:${computer.deviceId}`, machine_ref: `hosted:${machine!.id}`, home: 'api-mate', projects: 'wheelhouse-cloud' });
		const list = parseMateList((await gw.store.getMateList(machine!.id))?.content);
		expect(list).toMatchObject({ machine: machine!.id, version: 1, computers: [{ id: computer.deviceId, ssh: macSsh }] });
		// Approved once: it is never launched twice.
		expect((await f.browser.request(`${origin}${approvePath}/options`, { json: {} })).status).toBe(409);
		expect((await ask({ requestId })).launch).toMatchObject({ state: 'launched', phase: 'connecting' });
	});

	it('reports the machine coming up, ready for its Firstmate to seed over SSH, then the mate running', async () => {
		const spec = provisioner.created[0]!;
		let homes = [{ name: 'firstmate', tasks: 0 }];
		room = new Connector({
			gateway: origin,
			app: wh.url,
			privateKey: newKeyPair().privateKey,
			lookup: loopbackLookup,
			protocol: 2,
			ssh: sshServer({ port: 1, home, hostKeyDir: path.join(home, 'etc') }),
			machineId: spec.machineId,
			activity: () => ({ cpu: 0, tasks: 0, homes }),
			activityMs: 50
		});
		await room.provision(spec.token, spec.pins);
		const ready = new Promise<void>((r) => (room!.onReady = r));
		void room.run();
		await ready;
		await gw.hosted.sweep();
		const seeding = await until(() => ask({ requestId }), (r) => (r.launch as { phase: string }).phase === 'seed');
		expect(seeding.machine).toMatchObject({ name: 'api-mate', reachable: true, keysReady: true, ssh: true });
		expect(seeding.ssh).toEqual({ alias: 'fy-api-mate', user: 'captain' });
		expect(seeding.mate).toMatchObject({ name: 'api-mate', home: 'api-mate', projects: ['wheelhouse-cloud'] });
		expect(seeding.approve).toBeNull();
		expect(fs.readFileSync(path.join(home, '.ssh', 'authorized_keys'), 'utf8')).toContain(macSsh.split(' ')[1]!);
		homes = [...homes, { name: 'api-mate', tasks: 0 }];
		await until(() => ask({ requestId }), (r) => (r.launch as { phase: string }).phase === 'running');
		// Registering it as the remote mate it is keeps the one record.
		const registered = await machinesCall(computer, 'mate.register', { machine: 'api-mate', name: 'api-mate', home: '/home/captain/api-mate', charter: 'Own the API docs.' });
		expect(registered).toMatchObject({ ok: true, mate: { name: 'api-mate', home: 'api-mate' } });
		expect(await gw.store.listMates((await gw.store.listUsers()).find((u) => u.name === 'Chris')!.id)).toHaveLength(1);
	});

	it('refuses a second mate with a name it already has', async () => {
		await expect(ask({ requestId: crypto.randomUUID() })).rejects.toMatchObject({ code: 'not_done', message: 'You already have a mate called api-mate.' });
	});
});

describe('launched for a fleet from Wheelhouse', () => {
	const owner = async () => (await gw.store.listUsers()).find((u) => u.name === 'Chris')!;

	it('checks the fleet’s cloud policy, and starts ephemeral by its default', async () => {
		const fleet = await gw.store.personalOrg((await owner()).id);
		const policies = new CloudPolicies(gw.store.db);
		const fresh = () => ({ requestId: crypto.randomUUID(), name: 'fleet-mate', fleet: fleet.slug });
		await expect(ask({ ...fresh(), fleet: 'no-such-fleet' })).rejects.toMatchObject({ code: 'bad_request' });
		await policies.set(fleet.id, { enabled: false, who: 'everyone', capCents: null, ephemeralDefault: true }, (await owner()).id);
		await expect(ask(fresh())).rejects.toMatchObject({ code: 'not_allowed', message: expect.stringContaining('Cloud machines are off') });
		await policies.set(fleet.id, { enabled: true, who: 'everyone', capCents: 0, ephemeralDefault: true }, (await owner()).id);
		await expect(ask(fresh())).rejects.toMatchObject({ code: 'not_allowed', message: expect.stringContaining('monthly cloud cap') });
		await policies.set(fleet.id, { enabled: true, who: 'owners', capCents: null, ephemeralDefault: true }, (await owner()).id);
		const asked = fresh();
		await ask(asked);
		expect(await gw.store.getMateLaunchByRequest((await owner()).id, asked.requestId)).toMatchObject({ ephemeral: true, launched_for: fleet.id });
		// Asked not to be, it isn't; and the same request id with another answer is another request.
		const kept = { ...fresh(), name: 'kept-mate', ephemeral: false };
		await ask(kept);
		expect(await gw.store.getMateLaunchByRequest((await owner()).id, kept.requestId)).toMatchObject({ ephemeral: false, launched_for: fleet.id });
		await expect(ask({ ...kept, ephemeral: true })).rejects.toMatchObject({ code: 'not_done' });
		// Asked for no fleet, as before: not ephemeral, for no fleet.
		const before = { requestId: crypto.randomUUID(), name: 'plain-mate' };
		await ask(before);
		expect(await gw.store.getMateLaunchByRequest((await owner()).id, before.requestId)).toMatchObject({ ephemeral: false, launched_for: null });
	});
});

describe("one card per computer on Machines, whatever identities it paired", () => {
	it("shows a Mac's Firstmate link inside its card, each role with its own status and removal", async () => {
		const link = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'MacBook (Firstmate)' });
		// The hub records the connection without waiting (relay/hub.ts): once it has, clearing it below sticks.
		await until(() => gw.store.getDevice(link.deviceId), (d) => !!d?.last_connected_at);
		link.connector.stop();
		const firstmate: Computer = { gateway: origin, deviceId: link.deviceId, privateKey: link.privateKey, lookup: loopbackLookup };
		await gw.store.db.query('update devices set last_connected_at = null where id = $1', [link.deviceId]);
		await machinesCall(firstmate, 'ssh-key', { publicKey: sshKeyLine() });
		const page = (await f.browser.request(`${origin}/machines`)).text;
		const card = page.slice(page.indexOf(`data-device="${computer.deviceId}"`));
		expect(card.slice(0, card.indexOf('</article>'))).toContain(`data-linked-computer="${link.deviceId}"`);
		expect(page.match(/<h2>MacBook<\/h2>/g)).toHaveLength(1);
		expect(page).not.toContain('<h2>MacBook (Firstmate)</h2>');
		expect(page).not.toContain('class="surface machine linked-computer"');
		expect(page).toContain('Remove Wheelhouse access');
		expect(page).toContain(`action="/machines/${link.deviceId}/remove"`);
		expect(page).toContain('Unlink Firstmate on MacBook? Firstmate there stops reaching your cloud machines at once');
		// Unlinking is the same removal as ever: the link's identity is revoked, the Mac's stays.
		expect((await f.browser.request(`${origin}/machines/${link.deviceId}/remove`, { form: {} })).status).toBe(303);
		expect((await gw.store.getDevice(link.deviceId))?.revoked_at).toBeTruthy();
		expect((await gw.store.getDevice(computer.deviceId))?.revoked_at).toBeNull();
		expect((await f.browser.request(`${origin}/machines`)).text).not.toContain(`data-linked-computer="${link.deviceId}"`);
	});
});

describe('pieces', () => {
	const launch = (over: Partial<MateLaunch>): MateLaunch => ({
		id: 'l', user_id: 'u', request_id: 'r', device_id: 'd', parent_ref: 'device:d', name: 'm', charter: 'c', projects: '', size: 'small', region: 'us-east-1', plan: 'auto',
		agent: 'claude', auth: 'subscription', provider: 'claude', ssh_key_id: 'k', machine_id: 'x', mate_id: null, state: 'pending', message: null, created_at: 0, expires_at: 1000, decided_at: null, ...over
	});
	const up = { state: 'running', reachable: true, keysReady: true };

	it('names every phase a launch goes through', () => {
		expect(mateLaunchPhase(launch({}), undefined, false, 0)).toBe('approve');
		expect(mateLaunchPhase(launch({}), undefined, false, 2000)).toBe('expired');
		expect(mateLaunchPhase(launch({ state: 'failed' }), undefined, false)).toBe('failed');
		expect(mateLaunchPhase(launch({ state: 'launching' }), undefined, false)).toBe('provisioning');
		expect(mateLaunchPhase(launch({ state: 'launched' }), undefined, false)).toBe('gone');
		expect(mateLaunchPhase(launch({ state: 'launched' }), { ...up, state: 'provisioning' }, false)).toBe('provisioning');
		expect(mateLaunchPhase(launch({ state: 'launched' }), { ...up, reachable: false }, false)).toBe('connecting');
		expect(mateLaunchPhase(launch({ state: 'launched' }), { ...up, state: 'stopped', reachable: false }, false)).toBe('stopped');
		expect(mateLaunchPhase(launch({ state: 'launched' }), { ...up, keysReady: false }, false)).toBe('link');
		expect(mateLaunchPhase(launch({ state: 'launched', ssh_key_id: null }), { ...up, keysReady: false }, false)).toBe('seed');
		expect(mateLaunchPhase(launch({ state: 'launched' }), up, false)).toBe('seed');
		expect(mateLaunchPhase(launch({ state: 'launched' }), up, true)).toBe('running');
	});

	it("readies only a room's first boot for a remote second mate", () => {
		const base = { gateway: 'https://gateway.example.net', token: 't', name: 'n', machineId: 'm' };
		expect(provisionUserData({ ...base, crew: 'first' })).not.toContain('fm-install-herdr.sh');
		const room = provisionUserData({ ...base, crew: 'room' });
		expect(room).toContain('ln -sfn /home/captain/firstmate/bin/fm-remote-entrypoint.sh /usr/local/bin/fm-remote-entrypoint.sh');
		expect(room).toContain('bash ~/firstmate/bin/fm-install-herdr.sh ~/.local/bin');
		expect(room).toContain('ln -sfn ~/firstmate/bin/fm-remote-entrypoint.sh ~/.local/bin/fm-remote-entrypoint.sh');
		// Firstmate's own repair runs on the room at every boot, never as a child of a parent's SSH session.
		expect(room).toContain('ExecStart=-/bin/bash /home/captain/firstmate/bin/fm-remote-doctor.sh --fix --automatic');
		expect(room).toContain('KillMode=process');
		expect(room).toContain('systemctl enable --now fm-remote-ready.service');
		// After the connector starts, so pairing never waits on the download.
		expect(room.indexOf('fm-install-herdr.sh')).toBeGreaterThan(room.indexOf('systemctl enable --now whc-connector.service'));
	});
});

async function until<T>(what: () => Promise<T>, ok: (v: T) => boolean, ms = 10_000): Promise<T> {
	const deadline = Date.now() + ms;
	for (;;) {
		const v = await what();
		if (ok(v)) return v;
		if (Date.now() > deadline) throw new Error(`timed out; last ${JSON.stringify(v)}`);
		await new Promise((r) => setTimeout(r, 100));
	}
}
