// Real hosted machines (docs/hosted.md) against a fake provisioner: an admin creates one, its
// connector pairs itself with the provisioning token the provisioner was handed, and stop, start
// and delete reach the provisioner.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { Connector, ProvisionPendingTrust, ProvisionRefused, newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { provisionUserData } from '../src/hosted/aws.js';
import { type AwsInstanceIdentity, type AwsInstanceIdentityProof } from '../src/hosted/aws-identity.js';
import { Hosted } from '../src/hosted/hosted.js';
import type { InstanceSpec, InstanceState, Provisioner } from '../src/hosted/provisioner.js';
import { fingerprint, provisionMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, stepupField, type Flow } from './flow.js';
import { github, Browser, fakeWheelhouse, freePort, loopbackLookup } from './helpers.js';

class FakeProvisioner implements Provisioner {
	constructor(readonly kind = 'fake') {}
	readonly expected = { createMs: 1000, startMs: 1000 };
	created: (InstanceSpec & { instanceId: string })[] = [];
	calls: string[] = [];
	instances = new Map<string, InstanceState>();
	failNext?: string;

	async create(spec: InstanceSpec) {
		if (this.failNext) {
			const why = this.failNext;
			this.failNext = undefined;
			throw new Error(why);
		}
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
	verifyIdentity(proof: AwsInstanceIdentityProof, instanceId: string): AwsInstanceIdentity | undefined {
		if (this.kind !== 'aws' || proof.signature !== 'test-provider-signature') return undefined;
		try {
			const document = JSON.parse(proof.document) as AwsInstanceIdentity;
			return document.instanceId === instanceId ? document : undefined;
		} catch {
			return undefined;
		}
	}
}

let gw: Gateway;
let origin: string;
let provisioner: FakeProvisioner;
let admin: Flow;
let adminId: string;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;

const connectorFor = () => new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, lookup: loopbackLookup, activity: () => ({ cpu: 0, tasks: 0, homes: [] }) });
const byName = async (name: string) => (await gw.hosted.list()).find((m) => m.name === name)!;

async function waitForActivity(deviceId: string) {
	const deadline = Date.now() + 3000;
	while (!gw.hub.link(deviceId)?.activity) {
		if (Date.now() >= deadline) throw new Error('connector did not report its activity');
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
}

async function createMachine(form: Record<string, string>) {
	return admin.browser.request(`${origin}/admin/hosted`, { form: { stepup: await stepupField(admin), ...form } });
}

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	provisioner = new FakeProvisioner();
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), { provisioner });
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	admin = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'test' });
	await acceptInvite(admin, `${origin}/invite/${token}`, 'Chris');
	adminId = (await gw.store.listUsers())[0]!.id;
}, 30_000);

afterAll(async () => {
	await gw?.close();
	await wh?.close();
});

describe('an admin creating a hosted machine', () => {
	it('shows the form on the admin page', async () => {
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Hosted machines');
		expect(page.text).toContain('Create hosted machine');
	});

	it('reserves one hosted-machine record for an idempotent create request', async () => {
		const requestId = '7cd66b46-17c3-4f08-8f4d-700c3d353ea6';
		const before = provisioner.created.length;
		const form = { userId: adminId, size: 'small', name: 'Idempotent box', requestId };
		expect((await createMachine(form)).status).toBe(303);
		const made = await byName('Idempotent box');
		expect((await createMachine(form)).status).toBe(303);
		expect((await byName('Idempotent box')).id).toBe(made.id);
		expect(provisioner.created).toHaveLength(before + 1);
		await gw.hosted.remove(made);
		await gw.hosted.sweep();
		provisioner.created.splice(before, 1);
	});

	it('sets the machine up for the agent the admin picked', async () => {
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.text).toContain('<option value="codex subscription:chatgpt">Codex, with my ChatGPT subscription</option>');
		const before = provisioner.created.length;
		expect((await createMachine({ userId: adminId, size: 'small', name: 'Codex box', choice: 'codex subscription:chatgpt' })).status).toBe(303);
		expect(provisioner.created[before]!.answers).toEqual({ agent: 'codex', auth: 'subscription', provider: 'chatgpt' });
		const made = await byName('Codex box');
		await gw.hosted.remove(made);
		await gw.hosted.sweep();
		provisioner.created.splice(before, 1);
	});

	it('launches an instance for the user it picked, with a one-time token stored only hashed', async () => {
		const r = await createMachine({ userId: adminId, size: 'small', name: 'Hosted test' });
		expect(r.status).toBe(303);
		expect(provisioner.created).toHaveLength(1);
		const vm = provisioner.created[0]!;
		expect(vm).toMatchObject({ size: 'small', userId: adminId, name: 'Hosted test', region: 'us-east-1' });
		// Without a choice it is still a cloud machine: its Wheelhouse gets setup answers (Claude Code).
		expect(vm.answers).toEqual({ agent: 'claude', auth: 'subscription', provider: 'claude' });
		expect(vm.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
		const rows = await gw.store.db.query<{ token_hash: string }>('select token_hash from hosted_machines');
		expect(rows[0]!.token_hash).not.toBe(vm.token);
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.text).toContain('Hosted test');
		expect(page.text).toContain('not paired yet');
	});

	it('refuses a size it does not offer and a user that does not exist', async () => {
		expect((await createMachine({ userId: adminId, size: 'huge', name: 'x' })).status).toBe(400);
		expect((await createMachine({ userId: '00000000-0000-4000-8000-000000000000', size: 'small', name: 'x' })).status).toBe(400);
		expect(provisioner.created).toHaveLength(1);
	});

	it("records a launch the provider refused as failed, without showing what the provider said", async () => {
		provisioner.failNext = 'InstanceLimitExceeded for arn:aws:iam::123456789012:role/wheelhouse-provisioner';
		const r = await createMachine({ userId: adminId, size: 'small', name: 'Doomed' });
		expect(r.status).toBe(502);
		expect(r.text).toContain('could not be created');
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.text).toMatch(/Doomed[\s\S]*failed[\s\S]*it could not be created/);
		for (const text of [r.text, page.text, (await admin.browser.request(`${origin}/activity`)).text]) {
			expect(text).not.toContain('InstanceLimitExceeded');
			expect(text).not.toContain('123456789012');
		}
		expect((await gw.store.listAudit(adminId)).map((a) => a.kind)).toContain('hosted.failed');
	});

	it('is for admins only', async () => {
		const user = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'user' });
		await acceptInvite(user, `${origin}/invite/${token}`, 'Someone');
		const r = await user.browser.request(`${origin}/admin/hosted`, { form: { stepup: await stepupField(user), userId: adminId, size: 'small', name: 'x' } });
		expect(r.status).toBe(403);
		expect(provisioner.created).toHaveLength(1);
	});
});

describe('the machine pairs itself', () => {
	let token: string;
	let connector: Connector;
	let deviceId: string;
	let running: Promise<string>;

	beforeAll(() => {
		token = provisioner.created[0]!.token;
	});

	it('refuses a signature from another key', async () => {
		const key = newKeyPair().privateKey;
		const r = await new Browser(loopbackLookup).request(`${origin}/v1/pair/provision`, {
			json: { protocol: 2, token, publicKey: publicKeyB64u(newKeyPair().privateKey), sig: sign(key, provisionMessage(token)) }
		});
		expect(r.status).toBe(401);
	});

	it('refuses a token it never issued', async () => {
		await expect(connectorFor().provision('x'.repeat(43))).rejects.toBeInstanceOf(ProvisionRefused);
	});

	it("pairs with the token, as a device of the machine's owner", async () => {
		connector = connectorFor();
		deviceId = await connector.provision(token);
		const device = await gw.store.getDevice(deviceId);
		expect(device?.user_id).toBe(adminId);
		expect(device?.name).toBe('Hosted test');
		expect(connector.name).toBe('Hosted test');
		expect((await byName('Hosted test')).device_id).toBe(deviceId);
		const ready = new Promise<void>((r) => (connector.onReady = r));
		running = connector.run();
		await ready;
		const machine = await byName('Hosted test');
		expect(gw.hosted.isReachable(machine)).toBe(true);
		const machines = await admin.browser.request(`${origin}/machines`);
		expect(machines.text).toContain(`data-hosted="${machine.id}"`);
		expect(machines.text).toContain('>Reachable<');
		expect((await admin.browser.request(`${origin}/admin`)).text).toContain('paired, online');
	});

	it('works only once', async () => {
		await expect(connectorFor().provision(token)).rejects.toBeInstanceOf(ProvisionRefused);
	});

	it('refuses an expired token', async () => {
		const late = await gw.store.createHosted({ user_id: adminId, name: 'Late', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'fake' });
		const t = await gw.store.newProvisionToken(late.id);
		await gw.store.db.query('update hosted_machines set token_expires_at = 1 where id = $1', [late.id]);
		await expect(connectorFor().provision(t)).rejects.toBeInstanceOf(ProvisionRefused);
	});

	it("reports one machine, or one owner's machines, with the state the provider gives", async () => {
		const machine = await byName('Hosted test');
		expect((await gw.hosted.status(machine.id))?.state).toBe('running');
		expect((await gw.hosted.list(adminId)).map((m) => m.name)).toContain('Hosted test');
		expect(await gw.hosted.list('00000000-0000-4000-8000-000000000000')).toEqual([]);
		expect(await gw.hosted.status('00000000-0000-4000-8000-000000000000')).toBeUndefined();
	});

	it('stops and starts the instance', async () => {
		const machine = await byName('Hosted test');
		await waitForActivity(machine.device_id!);
		expect((await admin.browser.request(`${origin}/admin/hosted/${machine.id}/stop`, { form: {} })).status).toBe(303);
		expect(provisioner.calls).toContain(`stop ${machine.instance_id}`);
		expect((await admin.browser.request(`${origin}/admin`)).text).toMatch(/Hosted test[\s\S]*?stopped/);
		expect((await admin.browser.request(`${origin}/admin/hosted/${machine.id}/start`, { form: {} })).status).toBe(303);
		expect(provisioner.calls).toContain(`start ${machine.instance_id}`);
		const audit = (await gw.store.listAudit(adminId)).map((a) => a.kind);
		expect(audit).toEqual(expect.arrayContaining(['hosted.created', 'hosted.provisioned', 'hosted.stopped', 'hosted.started']));
	});

	it('deletes the instance and removes the machine, disconnecting its connector', async () => {
		const machine = await byName('Hosted test');
		const r = await admin.browser.request(`${origin}/admin/hosted/${machine.id}/delete`, { form: { stepup: await stepupField(admin) } });
		expect(r.status).toBe(303);
		expect(provisioner.calls).toContain(`destroy ${machine.instance_id}`);
		await gw.hosted.sweep();
		expect(await running).toBe('revoked');
		expect((await gw.store.getDevice(deviceId))?.revoked_at).not.toBeNull();
		expect((await gw.hosted.list()).map((m) => m.name)).not.toContain('Hosted test');
		expect((await gw.store.listAudit(adminId)).map((a) => a.kind)).toContain('hosted.deleted');
	});

	it('keeps a just-launched machine the provider does not list yet', async () => {
		await createMachine({ userId: adminId, size: 'small', name: 'Appearing' });
		const vm = provisioner.created.at(-1)!;
		provisioner.instances.delete(vm.instanceId);
		expect((await gw.hosted.status(vm.machineId))?.state).toBe('provisioning');
		provisioner.instances.set(vm.instanceId, 'running');
		expect((await gw.hosted.status(vm.machineId))?.state).toBe('running');
	});

	it('offers no Stop, and refuses one, until the machine has paired', async () => {
		const m = await byName('Appearing');
		expect(m.device_id).toBeNull();
		const row = (await admin.browser.request(`${origin}/admin`)).text.split(`data-hosted-machine="${m.id}"`)[1]!.split('</tr>')[0]!;
		expect(row).not.toContain(`/admin/hosted/${m.id}/stop`);
		expect(row).toContain(`/admin/hosted/${m.id}/delete`);
		expect((await admin.browser.request(`${origin}/hosted/${m.id}`)).text).not.toContain(`action="/hosted/${m.id}/stop"`);
		const byAdmin = await admin.browser.request(`${origin}/admin/hosted/${m.id}/stop`, { form: {} });
		expect(byAdmin.status).toBe(409);
		expect(byAdmin.text).toContain('Delete it instead');
		expect((await admin.browser.request(`${origin}/hosted/${m.id}/stop`, { form: {} })).status).toBe(409);
		await gw.store.updateHosted(m.id, { running_since: 1, active_at: 1 });
		await gw.hosted.sweep();
		expect(provisioner.calls).not.toContain(`stop ${m.instance_id}`);
		expect((await byName('Appearing')).state).toBe('running');
	});

	it('stops a machine whose token ran out before it paired, marks it failed to pair, and offers Delete', async () => {
		await createMachine({ userId: adminId, size: 'small', name: 'Stranded' });
		const vm = provisioner.created.at(-1)!;
		await gw.store.db.query('update hosted_machines set token_expires_at = $1 where id = $2', [Date.now() - 1000, vm.machineId]);
		await gw.hosted.sweep();
		expect(provisioner.calls).toContain(`stop ${vm.instanceId}`);
		const m = (await gw.store.getHosted(vm.machineId))!;
		expect(m).toMatchObject({ state: 'failed', stop_reason: 'failed to pair', running_since: null });
		const page = (await admin.browser.request(`${origin}/hosted/${m.id}`)).text;
		expect(page).toContain('data-never-paired');
		expect(page).toContain(`action="/hosted/${m.id}/delete"`);
		expect((await admin.browser.request(`${origin}/machines`)).text).toContain(`href="/hosted/${m.id}#delete"`);
		const r = await admin.browser.request(`${origin}/hosted/${m.id}/delete`, { form: { confirm: 'Stranded', stepup: await stepupField(admin) } });
		expect(r.status).toBe(303);
		expect(provisioner.calls).toContain(`destroy ${vm.instanceId}`);
	});

	it('marks a machine whose instance vanished from the provider as failed', async () => {
		await createMachine({ userId: adminId, size: 'small', name: 'Vanishing' });
		const vm = provisioner.created.at(-1)!;
		provisioner.instances.delete(vm.instanceId);
		await gw.store.db.query('update hosted_machines set created_at = $1 where id = $2', [Date.now() - 11 * 60_000, vm.machineId]);
		const page = await admin.browser.request(`${origin}/admin`);
		expect(page.text).toMatch(/Vanishing[\s\S]*failed[\s\S]*its instance is gone/);
	});
});

describe('the aws provisioner', () => {
	let aws: Gateway;
	let at: string;
	let owner: Flow;
	let user: Flow;
	const p = new FakeProvisioner('aws');

	beforeAll(async () => {
		const port = await freePort();
		at = `http://whc.test:${port}`;
		aws = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'managed', WHC_PUBLIC_URL: at, PORT: String(port) }), { provisioner: p });
		await aws.listen(port, '127.0.0.1');
		owner = newFlow(at, loopbackLookup);
		await acceptInvite(owner, `${at}/invite/${(await aws.store.createInvite({ kind: 'signup', isAdmin: true })).token}`, 'Admin');
		user = newFlow(at, loopbackLookup);
		await acceptInvite(user, `${at}/invite/${(await aws.store.createInvite({ kind: 'signup' })).token}`, 'Someone');
	}, 30_000);

	afterAll(async () => {
		await aws?.close();
	});

	const form = { name: 'cloud-1', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' };

	it('lets only admins create a hosted machine', async () => {
		// Launching moved to Wheelhouse, for admins too; creating one here stays for admins only.
		for (const who of [user, owner]) expect(new URL((await who.browser.request(`${at}/machines/new`)).location!, at).pathname).toBe('/moved');
		// A new account still gets both choices, the cloud one marked coming soon, once it has a fleet
		// (fleets first: /start asks for one before that).
		await aws.fleets.choosePersonal((await aws.store.getUserByGithubId((await github()).users.get(user.login)!.id))!.id);
		const start = (await user.browser.request(`${at}/start`)).text;
		expect(start).toContain('Coming soon');
		expect(start).toContain('href="/local"');
		expect((await user.browser.request(`${at}/hosted`, { form: { ...form, stepup: await stepupField(user) } })).status).toBe(403);
		expect(p.created).toHaveLength(0);
		expect((await owner.browser.request(`${at}/hosted`, { form: { ...form, stepup: await stepupField(owner) } })).status).toBe(303);
		expect(p.created).toHaveLength(1);
	});

	it('automatically accepts a provider-attested AWS instance with its provisioning token', async () => {
		const user = (await aws.store.listUsers())[0]!;
		const input = Hosted.check({ name: 'Trust ceremony', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		if (typeof input === 'string') throw new Error(input);
		const machine = await aws.hosted.create(user, input, 'b9853d04-7062-4203-a08d-7987fe6b35c8');
		const spec = p.created.at(-1)!;
		const privateKey = newKeyPair().privateKey;
		const connector = new Connector({ gateway: at, app: 'http://127.0.0.1:4310', privateKey, lookup: loopbackLookup });
		const providerIdentity = {
			document: JSON.stringify({ accountId: '123456789012', instanceId: spec.instanceId, region: 'us-east-1', imageId: 'ami-test' }),
			signature: 'test-provider-signature'
		};
		const deviceId = await connector.provision(spec.token, spec.pins, providerIdentity);
		expect((await aws.store.getDevice(deviceId))?.user_id).toBe(user.id);
		expect(connector.pins.map((pin) => pin.id)).toEqual(spec.pins.map((pin) => pin.id));
	});

	it('requires explicit instance-id and fingerprint confirmation when AWS attestation is unavailable', async () => {
		const user = (await aws.store.listUsers())[0]!;
		const input = Hosted.check({ name: 'Fallback ceremony', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		if (typeof input === 'string') throw new Error(input);
		const machine = await aws.hosted.create(user, input, '53a421bb-caf0-45bb-9360-80d5572edaf2');
		const spec = p.created.at(-1)!;
		const privateKey = newKeyPair().privateKey;
		const connector = new Connector({ gateway: at, app: 'http://127.0.0.1:4310', privateKey, lookup: loopbackLookup });
		await expect(connector.provision(spec.token, spec.pins)).rejects.toMatchObject({ trustMode: 'fingerprint-fallback' });
		expect(connector.pins).toEqual([]);
		const deviceFingerprint = fingerprint(publicKeyB64u(privateKey));
		const noFallback = await owner.browser.request(`${at}/admin/hosted/${machine.id}/trust`, {
			form: { fingerprint: deviceFingerprint, stepup: await stepupField(owner) }
		});
		expect(noFallback.status).toBe(409);
		const confirmed = await owner.browser.request(`${at}/admin/hosted/${machine.id}/trust`, {
			form: { fingerprint: deviceFingerprint, fingerprintFallback: '1', stepup: await stepupField(owner) }
		});
		expect(confirmed.status).toBe(303);
		const deviceId = await connector.provision(spec.token, spec.pins);
		expect((await aws.store.getDevice(deviceId))?.user_id).toBe(user.id);
		expect(connector.pins.map((pin) => pin.id)).toEqual(spec.pins.map((pin) => pin.id));
	});

	it('keeps answering a connector that waits for its fingerprint ceremony, past the hourly start limit', async () => {
		const user = (await aws.store.listUsers())[0]!;
		const input = Hosted.check({ name: 'Patient ceremony', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		if (typeof input === 'string') throw new Error(input);
		const machine = await aws.hosted.create(user, input, 'f2d1c1a4-34b8-4f1f-9d0c-2b8a4f6f0c11');
		const spec = p.created.at(-1)!;
		const privateKey = newKeyPair().privateKey;
		const connector = new Connector({ gateway: at, app: 'http://127.0.0.1:4310', privateKey, lookup: loopbackLookup });
		for (let i = 0; i < 12; i++) await expect(connector.provision(spec.token, spec.pins)).rejects.toBeInstanceOf(ProvisionPendingTrust);
		const confirmed = await owner.browser.request(`${at}/admin/hosted/${machine.id}/trust`, {
			form: { fingerprint: fingerprint(publicKeyB64u(privateKey)), fingerprintFallback: '1', stepup: await stepupField(owner) }
		});
		expect(confirmed.status).toBe(303);
		expect(await connector.provision(spec.token, spec.pins)).toBeTruthy();
	});

	it('keeps no slot for a launch refused because its owner has no passkey', async () => {
		const bare = await aws.store.createUser('No passkey', false);
		const input = Hosted.check({ name: 'Unpinned', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		if (typeof input === 'string') throw new Error(input);
		for (let i = 0; i < 6; i++) await expect(aws.hosted.create(bare, input, crypto.randomUUID(), { by: 'operator' })).rejects.toThrow(/no passkey/);
		const requestId = crypto.randomUUID();
		expect(await aws.store.reserveHostedSlot(bare.id, requestId)).toBeDefined();
		await aws.store.releaseHostedReservation(bare.id, requestId);
	});

	async function reachableMachine(name: string, o: Partial<ConstructorParameters<typeof Connector>[0]>) {
		const user = (await aws.store.listUsers())[0]!;
		const input = Hosted.check({ name, size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		if (typeof input === 'string') throw new Error(input);
		const machine = await aws.hosted.create(user, input, crypto.randomUUID());
		const spec = p.created.at(-1)!;
		const privateKey = newKeyPair().privateKey;
		const connector = new Connector({ gateway: at, app: 'http://127.0.0.1:4310', privateKey, lookup: loopbackLookup, machineId: spec.machineId, activityMs: 50, ...o });
		await expect(connector.provision(spec.token, spec.pins)).rejects.toBeInstanceOf(ProvisionPendingTrust);
		const confirmed = await owner.browser.request(`${at}/admin/hosted/${machine.id}/trust`, {
			form: { fingerprint: fingerprint(publicKeyB64u(privateKey)), fingerprintFallback: '1', stepup: await stepupField(owner) }
		});
		expect(confirmed.status).toBe(303);
		const deviceId = await connector.provision(spec.token, spec.pins);
		const ready = new Promise<void>((r) => (connector.onReady = r));
		void connector.run();
		await ready;
		const deadline = Date.now() + 3000;
		while (!aws.hub.link(deviceId)?.activity) {
			if (Date.now() >= deadline) throw new Error('connector did not report its activity');
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return { user, connector, machine: (await aws.hosted.status(machine.id))! };
	}

	async function forget(...ids: string[]) {
		for (const id of ids) {
			const m = (await aws.store.getHosted(id))!;
			while (m.device_id && aws.hub.isOnline(m.device_id)) await new Promise((resolve) => setTimeout(resolve, 20));
			await aws.hosted.remove(m);
			await aws.hosted.status(id);
		}
	}

	it('stops a reachable AWS machine whose connector cannot sign a drain receipt, unless a mate reports work in flight', async () => {
		let tasks = 1;
		const { connector, machine } = await reachableMachine('Plain connector', { activity: () => ({ cpu: 0, tasks, homes: [] }) });
		try {
			expect(aws.hosted.isReachable(machine)).toBe(true);
			await expect(aws.hosted.stop(machine, 'user')).rejects.toThrow(/work in flight/);
			expect(p.calls).not.toContain(`stop ${machine.instance_id}`);
			tasks = 0;
			const deadline = Date.now() + 3000;
			while (aws.hub.link(machine.device_id!)?.activity?.tasks) {
				if (Date.now() >= deadline) throw new Error('connector did not report its activity');
				await new Promise((resolve) => setTimeout(resolve, 20));
			}
			expect((await aws.hosted.stop(machine, 'user')).state).toBe('stopping');
			expect(p.calls).toContain(`stop ${machine.instance_id}`);
		} finally {
			connector.stop();
			await forget(machine.id);
		}
	});

	it('goes on sweeping the other machines when an idle one cannot prove it is drained', async () => {
		await forget((await aws.hosted.list()).find((m) => m.name === 'Patient ceremony')!.id);
		const unsafe = { safe: false, checkedAt: Date.now(), inFlightWork: 0, openWorkerEndpoints: 0, pendingRemoteReplies: 1, uncommittedWorktrees: 0, unbackedUpWorktrees: 0 };
		const { user, connector, machine: idle } = await reachableMachine('Undrained', {
			activity: () => ({ cpu: 0, tasks: 0, homes: [] }),
			homeLifecycle: { inspectDrain: async () => ({ ...unsafe, checkedAt: Date.now() }), loadResult: async () => undefined, saveResult: async () => {} }
		});
		let stranded: Awaited<ReturnType<typeof aws.hosted.create>> | undefined;
		try {
			await aws.store.updateHosted(idle.id, { running_since: 1, active_at: 1 });
			const input = Hosted.check({ name: 'Stranded after', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
			if (typeof input === 'string') throw new Error(input);
			stranded = await aws.hosted.create(user, input, crypto.randomUUID());
			await aws.store.db.query('update hosted_machines set token_expires_at = $1 where id = $2', [Date.now() - 1000, stranded.id]);
			await aws.hosted.sweep();
			expect(p.calls).not.toContain(`stop ${idle.instance_id}`);
			expect((await aws.store.getHosted(stranded.id))?.state).toBe('failed');
			await aws.hosted.sweep();
			const refusals = async () => (await aws.store.listAudit(user.id)).filter((a) => a.kind === 'hosted.idle_stop_refused');
			expect(await refusals()).toHaveLength(1);
			(aws.hosted as unknown as { idleRefusedAt: Map<string, number> }).idleRefusedAt.set(idle.id, Date.now() - 61 * 60_000);
			await aws.hosted.sweep();
			expect(await refusals()).toHaveLength(2);
			await expect(aws.hosted.remove((await aws.store.getHosted(idle.id))!)).rejects.toThrow(/could not prove/);
		} finally {
			connector.stop();
			await forget(idle.id, ...(stranded ? [stranded.id] : []));
		}
	});

	it('deletes a paired machine it cannot reach, or one stopped without a drain receipt', async () => {
		const machines = await aws.hosted.list();
		const unreachable = machines.find((m) => m.name === 'Trust ceremony')!;
		const stopped = machines.find((m) => m.name === 'Fallback ceremony')!;
		expect(unreachable.device_id).toBeTruthy();
		await aws.store.updateHosted(stopped.id, { state: 'stopped', drain_verified_at: null });
		p.instances.set(stopped.instance_id!, 'stopped');
		expect((await aws.hosted.remove(unreachable)).state).toBe('deleting');
		expect((await aws.hosted.remove((await aws.store.getHosted(stopped.id))!)).state).toBe('deleting');
		expect(p.calls).toEqual(expect.arrayContaining([`destroy ${unreachable.instance_id}`, `destroy ${stopped.instance_id}`]));
	});

	it('never changes the size of a machine, so no page shows one it does not have', async () => {
		const { machineId, instanceId } = p.created[0]!;
		p.instances.set(instanceId, 'stopped');
		expect((await aws.hosted.status(machineId))?.state).toBe('stopped');
		const page = (await owner.browser.request(`${at}/hosted/${machineId}`)).text;
		expect(page).not.toContain(`action="/hosted/${machineId}/resize"`);
		expect(page).toContain('delete it and create a new one');
		const r = await owner.browser.request(`${at}/hosted/${machineId}/resize`, { form: { size: 'large' } });
		expect(r.status).toBe(409);
		expect(r.text).toContain('Delete it and create a new one');
		expect((await aws.store.getHosted(machineId))?.size).toBe('small');
	});
});

it('lets a self-hosted non-admin provision through the real launch route with a legacy managed plan', async () => {
	const port = await freePort();
	const at = `http://whc.test:${port}`;
	const provider = new FakeProvisioner('aws');
	const gateway = await createGateway(loadConfig({ ...(await github()).env, WHC_DEPLOYMENT_MODE: 'self-hosted', WHC_PUBLIC_URL: at }), { provisioner: provider });
	try {
		await gateway.listen(port, '127.0.0.1');
		const user = newFlow(at, loopbackLookup);
		await acceptInvite(user, `${at}/invite/${(await gateway.store.createInvite({ kind: 'signup' })).token}`, 'Operator');
		const [account] = await gateway.store.listUsers();
		const org = await gateway.store.personalOrg(account!.id);
		await gateway.store.db.query("update organizations set plan = 'free' where id = $1", [org.id]);
		const launch = async (name: string) => user.browser.request(`${at}/hosted`, {
			form: { name, size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(user) }
		});
		for (let i = 1; i <= 6; i++) expect((await launch(`Machine ${i}`)).status).toBe(303);
		expect(provider.created).toHaveLength(6);
		expect((await gateway.store.getOrg(org.id))?.plan).toBe('free');

		await gateway.entitlements.setOrgFeature(org.id, 'cloud_firstmate', { enabled: false, limits: {}, why: 'paused', by: account!.id });
		expect((await launch('Blocked')).status).toBe(403);
		expect(provider.created).toHaveLength(6);
	} finally {
		await gateway.close();
	}
}, 30_000);

describe('a gateway without hosted machines', () => {
	it('says so, and creates nothing', async () => {
		const port = await freePort();
		const plain = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: `http://whc.test:${port}`, PORT: String(port) }));
		await plain.listen(port, '127.0.0.1');
		try {
			const f = newFlow(`http://whc.test:${port}`, loopbackLookup);
			const { token } = await plain.store.createInvite({ kind: 'signup', isAdmin: true });
			await acceptInvite(f, `http://whc.test:${port}/invite/${token}`, 'Admin');
			expect((await f.browser.request(`http://whc.test:${port}/admin`)).text).toContain('Not set up on this gateway');
			const r = await f.browser.request(`http://whc.test:${port}/admin/hosted`, { form: { userId: 'x', size: 'small' } });
			expect(r.status).toBe(404);
		} finally {
			await plain.close();
		}
	}, 30_000);
});

describe('the AWS settings', () => {
	const base = { WHC_PUBLIC_URL: 'https://gateway.example.net' };
	const aws = { ...base, WHC_PROVISIONER: 'aws' };

	it('requires an explicit origin and a production deployment mode', () => {
		expect(() => loadConfig({})).toThrow('WHC_PUBLIC_URL');
		expect(() => loadConfig({ ...base, NODE_ENV: 'production' })).toThrow('WHC_DEPLOYMENT_MODE');
		expect(() => loadConfig({ WHC_PUBLIC_URL: 'https://example.net/gateway' })).toThrow('WHC_PUBLIC_URL');
		expect(() => loadConfig({ NODE_ENV: 'production', WHC_DEPLOYMENT_MODE: 'self-hosted', WHC_PUBLIC_URL: 'http://example.net' })).toThrow('HTTPS');
	});

	it('accepts an operator role and network in a different AWS region', () => {
		const config = loadConfig({
			...aws,
			NODE_ENV: 'production',
			WHC_DEPLOYMENT_MODE: 'self-hosted',
			WHC_HOSTED_ROLE_ARN: 'arn:aws:iam::123456789012:role/services/gateway',
			WHC_HOSTED_IMAGE: 'ami-0123456789abcdef0',
			WHC_HOSTED_REGION: 'eu-west-1',
			WHC_HOSTED_SUBNET: 'subnet-01',
			WHC_HOSTED_SECURITY_GROUP: 'sg-02'
		});
		expect(config.hosted).toMatchObject({
			roleArn: 'arn:aws:iam::123456789012:role/services/gateway',
			region: 'eu-west-1',
			network: { subnetId: 'subnet-01', securityGroupId: 'sg-02' }
		});
	});

	it('assumes the provisioner role of the account it is given', () => {
		const dev = loadConfig({ ...aws, WHC_HOSTED_ACCOUNT: '123456789012', WHC_HOSTED_PROFILE: 'fixture-provisioner', WHC_HOSTED_IMAGE: 'ami-1' }).hosted;
		expect(dev?.roleArn).toBe('arn:aws:iam::123456789012:role/wheelhouse-provisioner');
		expect(dev?.profile).toBe('fixture-provisioner');
		expect(() => loadConfig({ ...aws, WHC_HOSTED_ACCOUNT: 'dev', WHC_HOSTED_IMAGE: 'ami-1' })).toThrow('12-digit');
	});

	it('needs both the account and the image, and only for the aws provisioner', () => {
		expect(loadConfig({ ...base, WHC_HOSTED_ACCOUNT: '111111111111', WHC_HOSTED_IMAGE: 'ami-1' }).hosted).toBeUndefined();
		expect(() => loadConfig({ ...aws, WHC_HOSTED_ACCOUNT: '111111111111' })).toThrow('WHC_HOSTED_IMAGE');
		expect(() => loadConfig({ ...aws, WHC_HOSTED_IMAGE: 'ami-1' })).toThrow('WHC_HOSTED_ACCOUNT');
		const c = loadConfig({ ...aws, WHC_HOSTED_ACCOUNT: '111111111111', WHC_HOSTED_IMAGE: 'ami-1' });
		expect(c.provisioner).toBe('aws');
		expect(c.hosted).toEqual({
			roleArn: 'arn:aws:iam::111111111111:role/wheelhouse-provisioner',
			region: 'us-east-1',
			imageId: 'ami-1',
			profile: undefined,
			sshKeyName: undefined
		});
	});
});

describe('provisioning user data', () => {
	it("hands the connector the gateway, token, machine id and the owner's passkeys to pin, and turns it on", () => {
		const pins = [{ id: 'cred', publicKey: 'spki', alg: -7, name: 'test key' }];
		const ud = provisionUserData({ gateway: 'https://g', token: 't', name: 'n', machineId: 'm', pins });
		const file = JSON.parse(ud.split('\n').find((l) => l.startsWith('{'))!);
		expect(file).toEqual({ gateway: 'https://g', token: 't', name: 'n', machineId: 'm', pins });
		expect(ud).toContain('systemctl enable --now whc-connector.service');
	});

	it("writes the setup answers for the machine's Wheelhouse, and restarts it to read them", () => {
		const ud = provisionUserData({ gateway: 'https://g', token: 't', name: 'n', machineId: 'm', answers: { agent: 'codex', auth: 'apikey', provider: 'openai' } });
		const lines = ud.split('\n');
		const start = lines.indexOf("cat > /home/captain/.config/wheelhouse/setup-answers.json <<'JSON'");
		expect(start).toBeGreaterThan(0);
		// fleetyardUrl: where the machine's Wheelhouse links back to (its "Back to Fleetyard").
		expect(JSON.parse(lines[start + 1]!)).toEqual({ schema: 'wheelhouse-setup-answers.v1', agent: 'codex', auth: 'apikey', provider: 'openai', fleetyardUrl: 'https://g/' });
		expect(lines[start + 2]).toBe('JSON');
		// An older image fixed the agent to Claude Code, which would win over the answers.
		expect(ud).toContain('rm -f /etc/systemd/system/wheelhouse.service.d/harness.conf');
		expect(lines.indexOf('systemctl restart wheelhouse.service')).toBeGreaterThan(start);
		expect(lines.at(-2)).toBe('systemctl enable --now whc-connector.service');
		// Without answers the wizard is left to ask everything.
		expect(provisionUserData({ gateway: 'https://g', token: 't', name: 'n', machineId: 'm' })).not.toContain('setup-answers');
	});

	it('quotes the JSON so a machine name cannot reach the shell', () => {
		const ud = provisionUserData({ gateway: 'https://g', token: 't', name: "$(rm -rf /)'\nJSON\n`x`", machineId: 'm' });
		const lines = ud.split('\n');
		const start = lines.indexOf("cat > /var/lib/whc-hosted/provision.json <<'JSON'");
		expect(lines[start + 2]).toBe('JSON');
		expect(JSON.parse(lines[start + 1]!).name).toBe("$(rm -rf /)'\nJSON\n`x`");
	});
});
