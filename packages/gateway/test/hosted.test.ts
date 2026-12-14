// Hosted machines end to end, on the local provisioner: create one, watch it come up, open it
// through the relay, stop and wake it, let it stop when idle, plan mates on it, delete it.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { INCLUDED_HOURS, monthCost, monthStart } from '../src/hosted/catalog.js';
import { HIBERNATE_REFRESH, Hosted } from '../src/hosted/hosted.js';
import { hostedStatus } from '../src/control/fleet.js';
import { LocalProvisioner, type StandIns } from '../src/hosted/local.js';
import type { Provisioner } from '../src/hosted/provisioner.js';
import { createGateway, type Gateway } from '../src/server.js';
import { PLANS } from '../src/entitlements/plans.js';
import { HOUR, type HostedMachine, type Store } from '../src/store.js';
import { acceptInvite, launchMate, newFlow, openMachine, pairMachine, requestOpen, signIn, stepupField, type Flow } from './flow.js';
import { github, freePort, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let f: Flow;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 200, haltMs: 100 }),
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

const MAX_DEVICES = PLANS.beta.features.remotes.limits.devices;
const page = async (path: string) => (await f.browser.request(`${origin}${path}`)).text;
const machine = async (id: string) => (await gw.store.getHosted(id))!;

/** Sweeps until the machine reaches a state (and, for running, its connector is in). */
async function until(id: string, state: HostedMachine['state'], reachable = state === 'running') {
	await vi.waitFor(
		async () => {
			await gw.hosted.sweep();
			const m = await machine(id);
			expect(m.state).toBe(state);
			if (reachable) expect(gw.hosted.isReachable(m)).toBe(true);
		},
		{ timeout: 10_000, interval: 50 }
	);
	return machine(id);
}

async function create(form: Record<string, string>): Promise<string> {
	const r = await f.browser.request(`${origin}/hosted`, { form: { size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', ...form, stepup: await stepupField(f) } });
	expect(r.status).toBe(303);
	// With no GitHub token held (the last machine's delete revoked it), it goes by GitHub for one first.
	const to = new URL(r.location!);
	if (to.pathname === '/auth/github') await f.browser.follow(to.href);
	const id = /\/hosted\/([0-9a-f-]{36})$/.exec(to.searchParams.get('next') ?? to.pathname)?.[1];
	expect(id).toBeTruthy();
	return id!;
}

describe('hosted machines', () => {
	let id: string;

	it('sends adding a cloud machine or a second mate to Wheelhouse, where it moved', async () => {
		for (const path of ['/machines/new', '/launch', '/hosted/new', '/mates', '/mates/new']) {
			const r = await f.browser.request(`${origin}${path}`);
			expect(r.status, path).toBe(303);
			const to = new URL(r.location!, origin);
			expect(`${to.pathname}${to.search}`, path).toMatch(/^\/moved\?from=(cloud|mates)$/);
		}
		const moved = await page('/moved?from=cloud');
		expect(moved).toContain('data-moved-row="cloud"');
		expect(moved).toContain('http://localhost:4310/fleet/machines/new');
	});

	it('refuses a machine without a usable name, size or region', async () => {
		const stepup = await stepupField(f);
		const bad = await f.browser.request(`${origin}/hosted`, { form: { name: '../x', size: 'small', region: 'us-east-1', plan: 'auto', stepup } });
		expect(bad.status).toBe(400);
		expect(bad.text).toContain('Give the machine a name');
		const closed = await f.browser.request(`${origin}/hosted`, { form: { name: 'eu', size: 'small', region: 'eu-west-1', plan: 'auto', stepup } });
		expect(closed.text).toContain('Pick a region that is open');
		expect(await gw.store.countHosted((await gw.store.listUsers())[0]!.id)).toBe(0);
	});

	it('needs a passkey step-up to create one', async () => {
		const other = newFlow(origin, loopbackLookup);
		other.authenticator = f.authenticator;
		other.login = f.login;
		// Signing in with GitHub is no step-up: the passkey still has to confirm.
		await signIn(other);
		const asked = await other.browser.request(`${origin}/hosted`, { form: { name: 'nope', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' } });
		expect(asked.status).toBe(401);
		expect(asked.text).toContain('Confirm it is you');
		expect(await gw.store.countHosted((await gw.store.listUsers())[0]!.id)).toBe(0);
	});

	it('creates one, shows it setting up, then running with its connector dialled in', async () => {
		id = await create({ name: 'cloud-1', size: 'medium' });
		const m = await machine(id);
		expect(m).toMatchObject({ name: 'cloud-1', size: 'medium', plan: 'auto', crew: 'first', provisioner: 'local' });
		expect(m.instance_id).toMatch(/^local-/);
		const setting = await page(`/hosted/${id}`);
		expect(setting).toContain('Provisioning');
		expect(setting).toContain('data-progress');
		const running = await until(id, 'running');
		expect(running.device_id).toBeTruthy();
		const shown = await page(`/hosted/${id}`);
		expect(shown).toContain('>Reachable<');
		expect(shown).toContain(`action="/machines/${running.device_id}/open"`);
		const status = JSON.parse(await page('/hosted/status.json'));
		expect(status.machines).toEqual([{ id, state: 'running', phase: 'reachable', reachable: true, moving: false }]);
		const kinds = (await gw.store.listAudit(null)).map((a) => a.kind);
		expect(kinds).toContain('hosted.created');
	});

	it('lists it under hosted machines, not as a machine of your own', async () => {
		const machines = await page('/machines');
		expect(machines).toContain(`data-hosted="${id}"`);
		expect(machines).not.toContain('data-device=');
		expect(machines).toContain('Hosted by Wheelhouse Gateway');
	});

	it('opens it through the relay', async () => {
		const m = await machine(id);
		const relay = await openMachine(f, m.device_id!);
		const r = await f.browser.request(`${relay}/`);
		expect(r.status).toBe(200);
		expect(r.text).toContain('cloud-1');
		expect(r.text).toContain('local stand-in');
	});

	it('only changes size while stopped', async () => {
		const r = await f.browser.request(`${origin}/hosted/${id}/resize`, { form: { size: 'large' } });
		expect(r.status).toBe(409);
		expect((await machine(id)).size).toBe('medium');
	});

	it('stops, meters the run, and wakes again with a fresh connector', async () => {
		const before = await machine(id);
		// Likewise EC2 still says running for a moment after a stop: it stays stopping, its meter closed.
		const lagging = vi.spyOn(gw.hosted.provisioner!, 'state').mockResolvedValue('running');
		expect((await f.browser.request(`${origin}/hosted/${id}/stop`, { form: {} })).status).toBe(303);
		await gw.hosted.sweep();
		expect(await machine(id)).toMatchObject({ state: 'stopping', running_since: null });
		lagging.mockRestore();
		const stopped = await until(id, 'stopped');
		expect(stopped.stop_reason).toBe('user');
		expect(stopped.running_since).toBeNull();
		expect(stopped.meter_ms).toBeGreaterThan(0);
		expect(gw.hub.isOnline(before.device_id!)).toBe(false);
		// Open on a stopped machine wakes it; Start only starts it.
		for (const where of ['/machines', `/hosted/${id}`]) {
			expect(await page(where)).toMatch(new RegExp(`action="/hosted/${id}/wake"[^>]*>.*?<button class="primary">Open</button>`));
		}

		expect((await f.browser.request(`${origin}/hosted/${id}/resize`, { form: { size: 'large' } })).status).toBe(303);
		expect((await machine(id)).size).toBe('large');

		// Open asks for the passkey while someone is at the button, so the open once it is back doesn't.
		await gw.store.db.query('update sessions set stepup_at = 0');
		expect((await f.browser.request(`${origin}/hosted/${id}/wake`, { form: {} })).status).toBe(401);
		expect((await machine(id)).state).toBe('stopped');
		// EC2 still says stopped for a few seconds after a start: the machine stays waking meanwhile.
		const state = vi.spyOn(gw.hosted.provisioner!, 'state').mockResolvedValue('stopped');
		const wake = await f.browser.request(`${origin}/hosted/${id}/wake`, { form: { stepup: await stepupField(f) } });
		expect(wake.location).toBe(`${origin}/hosted/${id}?open=1`);
		await gw.hosted.sweep();
		expect((await machine(id)).state).toBe('starting');
		state.mockRestore();
		const waking = await page(`/hosted/${id}?open=1`);
		expect(waking).toContain('opens by itself once it is back');
		expect(waking).not.toContain('data-auto-open');
		const awake = await until(id, 'running');
		expect(awake.device_id).not.toBe(before.device_id);
		expect((await gw.store.getDevice(before.device_id!))!.revoked_at).not.toBeNull();
		// Back and reachable. It trusts its owner's passkeys from first boot, so each session is signed,
		// which needs a press (browsers ask for a passkey only on one): it shows Ready, not opening by itself.
		const back = await page(`/hosted/${id}?open=1`);
		expect(back).toMatch(new RegExp(`<form method="post" action="/machines/${awake.device_id}/open" data-sign-session><span class="pill tone-good" data-ready>Ready</span> <input`));
		expect(back).not.toContain('data-auto-open');
		expect(await page(`/hosted/${id}`)).not.toContain('data-ready');
		const link = gw.hub.link(awake.device_id!)!;
		expect(link.verifiesSessions).toBe(true);
		// A machine without pinned passkeys (made before they were pinned) opens by itself, with no second prompt.
		const pins = link.pins;
		link.pins = [];
		try {
			const plain = await page(`/hosted/${id}?open=1`);
			expect(plain).toMatch(new RegExp(`<form method="post" action="/machines/${awake.device_id}/open" data-stepup-form="" data-auto-open>`));
			expect(plain).not.toContain('data-ready');
		} finally {
			link.pins = pins;
		}
		// A plain step-up isn't enough: the machine itself has to see the owner's passkey sign the session.
		const plainOpen = await f.browser.request(`${origin}/machines/${awake.device_id}/open`, { form: { stepup: await stepupField(f), view: '' } });
		expect(plainOpen.status).toBe(401);
		expect(plainOpen.text).toContain('data-sign-session');
		const open = await requestOpen(f, awake.device_id!);
		expect(new URL(open).hostname).not.toBe(new URL(origin).hostname);
	});

	it('changes plan only with a step-up', async () => {
		await gw.store.db.query('update sessions set stepup_at = 0');
		const asked = await f.browser.request(`${origin}/hosted/${id}/plan`, { form: { plan: 'always' } });
		expect(asked.status).toBe(401);
		expect((await machine(id)).plan).toBe('auto');
		const done = await f.browser.request(`${origin}/hosted/${id}/plan`, { form: { plan: 'always', stepup: await stepupField(f) } });
		expect(done.status).toBe(303);
		expect((await machine(id)).plan).toBe('always');
		await f.browser.request(`${origin}/hosted/${id}/plan`, { form: { plan: 'auto' } });
		expect((await machine(id)).plan).toBe('auto');
	});

	it('warns before an idle stop, and keeps it running when asked', async () => {
		const m = await machine(id);
		const idle = Date.now() - 4 * HOUR + 5 * 60_000;
		await gw.store.updateHosted(id, { running_since: idle, active_at: idle });
		await gw.store.db.query('update relay_sessions set last_seen_at = $1', [idle]);
		expect(await page('/machines')).toContain('data-idle-warning');
		await f.browser.request(`${origin}/hosted/${id}/keep`, { form: {} });
		expect(await page('/machines')).not.toContain('data-idle-warning');
		expect((await machine(id)).active_at).toBeGreaterThan(idle);
		expect(m.state).toBe('running');
	});

	it('stays up while its connector reports work in flight or a busy CPU, with no one watching', async () => {
		const long = Date.now() - 4 * HOUR - 60_000;
		const link = gw.hub.link((await machine(id)).device_id!)!;
		const idleFor = async (activity: { cpu: number; tasks: number; homes?: { name: string; tasks: number }[] }) => {
			await gw.store.db.query('update relay_sessions set last_seen_at = $1', [long]);
			await gw.store.updateHosted(id, { plan: 'auto', running_since: long, active_at: long });
			link.activity = { ...activity, at: Date.now() };
			await gw.hosted.sweep();
		};
		await idleFor({ cpu: 0.01, tasks: 2, homes: [{ name: 'fm-home', tasks: 2 }] });
		expect((await machine(id)).state).toBe('running');
		// Work in a home whose name the gateway drops still counts.
		await idleFor({ cpu: 0.01, tasks: 2, homes: [{ name: 'my home', tasks: 2 }] });
		expect((await machine(id)).state).toBe('running');
		expect(await page('/machines')).not.toContain('data-idle-warning');
		// Kept: the work still counts once the report is gone, as after the gateway restarts.
		link.activity = undefined;
		expect((await machine(id)).active_at).toBeGreaterThan(Date.now() - 60_000);
		await gw.hosted.sweep();
		expect((await machine(id)).state).toBe('running');
		await idleFor({ cpu: 0.5, tasks: 0 });
		expect((await machine(id)).state).toBe('running');
		// A quiet report holds nothing up: the next test stops it with this one in place.
		link.activity = { cpu: 0.02, tasks: 0, at: long };
	});

	it('stops an auto-stop machine nothing has used for 4 hours, but not an always-on one', async () => {
		const long = Date.now() - 4 * HOUR - 60_000;
		await gw.store.db.query('update relay_sessions set last_seen_at = $1', [long]);
		await gw.store.updateHosted(id, { plan: 'always', running_since: long, active_at: long });
		await gw.hosted.sweep();
		expect((await machine(id)).state).toBe('running');
		await gw.store.updateHosted(id, { plan: 'auto' });
		await gw.hosted.sweep();
		const stopped = await until(id, 'stopped');
		expect(stopped.stop_reason).toBe('idle');
		expect((await gw.store.listAudit(null)).map((a) => a.kind)).toContain('hosted.idle_stopped');
	});

	it('launches each second mate on a new machine of its own, never on one that exists', async () => {
		// Its form moved to Wheelhouse; the launch itself, and its approval with a passkey, stay.
		const bad = await f.browser.request(`${origin}/mates`, { form: { parent: `hosted:${id}`, name: 'Bad Name', charter: 'x', size: 'small', region: 'us-east-1' } });
		expect(bad.status).toBe(400);
		expect(bad.text).toContain('lower-case');
		const closed = await f.browser.request(`${origin}/mates`, { form: { parent: `hosted:${id}`, name: 'eu-mate', charter: 'x', size: 'small', region: 'eu-west-1' } });
		expect(closed.text).toContain('Pick a region that is open');
		const before = await gw.store.countHosted((await machine(id)).user_id);
		const asked = await f.browser.request(`${origin}/mates`, {
			form: { parent: `hosted:${id}`, name: 'docs-mate', charter: 'Keep the docs in step.', projects: 'wheelhouse, wheelhouse-cloud', size: 'small', region: 'us-east-1' }
		});
		expect(asked.status).toBe(303);
		const launchPath = new URL(asked.location!).pathname;
		expect(launchPath).toMatch(/^\/mates\/launch\/[0-9a-f-]{36}$/);
		// Nothing exists until the passkey approves it.
		expect(await gw.store.countHosted((await machine(id)).user_id)).toBe(before);
		expect((await gw.store.listMates((await machine(id)).user_id)).map((m) => m.name)).not.toContain('docs-mate');
		const approve = await page(launchPath);
		expect(approve).toContain('Launch <em>docs-mate</em>?');
		expect(approve).toContain('Launch with passkey');
		const { ceremonyId, options } = await f.browser.postJson(`${origin}${launchPath}/options`, {});
		const done = await f.browser.postJson(`${origin}${launchPath}/verify`, { ceremonyId, response: f.authenticator.get(options) });
		const mates = await gw.store.listMates((await machine(id)).user_id);
		const mate = mates.find((m) => m.name === 'docs-mate')!;
		expect(done).toEqual({ ok: true, next: `/mates/${mate.id}/hand` });
		const own = (await gw.store.listHosted(mate.user_id)).find((h) => h.name === 'docs-mate')!;
		expect(own).toMatchObject({ crew: 'room', size: 'small', region: 'us-east-1', plan: 'auto' });
		expect(own.id).not.toBe(id);
		expect(mate).toMatchObject({ projects: 'wheelhouse, wheelhouse-cloud', parent_ref: `hosted:${id}`, machine_ref: `hosted:${own.id}`, home: 'docs-mate' });
		// Approved once: the page goes on to the hand-off, and a second approval launches nothing more.
		expect(new URL((await f.browser.request(`${origin}${launchPath}`)).location!).pathname).toBe(`/mates/${mate.id}/hand`);
		expect((await f.browser.request(`${origin}${launchPath}/options`, { json: {} })).status).toBe(409);
		expect(await gw.store.countHosted(mate.user_id)).toBe(before + 1);
		// Then it is handed to its Firstmate, whose machine is stopped now: wake it first.
		const hand = await page(`/mates/${mate.id}/hand`);
		expect(hand).toContain('Please set up a remote secondmate, working for you, on the new Wheelhouse Gateway machine docs-mate that was launched for it.');
		expect(hand).toContain('Projects: wheelhouse, wheelhouse-cloud');
		expect(hand).toContain('fy-docs-mate');
		expect(hand).toContain('WHC_CONNECTOR_DIR=~/.config/whc-mates');
		expect(hand).toContain('cloud-1 is stopped');
		const again = await f.browser.request(`${origin}/mates`, { form: { parent: `hosted:${id}`, name: 'docs-mate', charter: 'again', size: 'small', region: 'us-east-1' } });
		expect(again.text).toContain('already have a mate called docs-mate');
		const twin = await f.browser.request(`${origin}/mates`, { form: { parent: `hosted:${id}`, name: 'cloud-1', charter: 'again', size: 'small', region: 'us-east-1' } });
		expect(twin.text).toContain('cloud-1 already has that name');
		// Its own machine is among their paired machines; the mates themselves are in Wheelhouse now.
		expect(await page('/machines')).toContain('docs-mate');
		await until(own.id, 'running');
	});

	it('bills it: running hours, the plan, and the month so far', async () => {
		const billing = await page('/billing');
		expect(billing).toContain('cloud-1');
		expect(billing).toContain('$119 a month');
		expect(billing).toContain('display-only');
	});

	it('deletes it only when its name is typed, with a step-up, and retires its mates', async () => {
		const wrong = await f.browser.request(`${origin}/hosted/${id}/delete`, { form: { confirm: 'cloud', stepup: await stepupField(f) } });
		expect(wrong.status).toBe(400);
		expect((await machine(id)).state).toBe('stopped');
		const device = (await machine(id)).device_id!;
		const done = await f.browser.request(`${origin}/hosted/${id}/delete`, { form: { confirm: 'cloud-1', stepup: await stepupField(f) } });
		expect(done.status).toBe(303);
		const gone = await until(id, 'deleted', false);
		expect(gone.deleted_at).not.toBeNull();
		expect((await gw.store.getDevice(device))!.revoked_at).not.toBeNull();
		expect(await gw.store.listMates(gone.user_id)).toEqual([]);
		expect(await page('/machines')).not.toContain(`data-hosted="${id}"`);
		expect((await f.browser.request(`${origin}/hosted/${id}`)).status).toBe(404);
	});

	it('wakes a machine when Open is pressed on a stopped one', async () => {
		const wid = await create({ name: 'waker', crew: 'room' });
		await until(wid, 'running');
		await f.browser.request(`${origin}/hosted/${wid}/stop`, { form: {} });
		await until(wid, 'stopped');
		expect((await f.browser.request(`${origin}/hosted/${wid}/wake`, { form: { stepup: await stepupField(f) } })).status).toBe(303);
		await until(wid, 'running');
		// No Firstmate of its own: second mates can run here, but none can report to it.
		expect(await page('/mates/new')).not.toContain(`<option value="hosted:${wid}"`);
	});

	it('takes the activity a connector reports, clamped to what makes sense', async () => {
		const reports = [
			{ cpu: 7, tasks: -2, homes: [{ name: 'firstmate', tasks: -2 }, { name: 'fm-home', tasks: 2 }] },
			{ cpu: 0.25, tasks: 3, homes: [{ name: 'firstmate', tasks: 1 }, { name: 'fm-home', tasks: 2 }] }
		];
		let n = 0;
		const busy = await pairMachine(f, {
			app: 'http://127.0.0.1:9',
			name: 'busy',
			lookup: loopbackLookup,
			pollSleepMs: 50,
			checkWrongPick: false,
			activity: () => reports[Math.min(n++, reports.length - 1)]!,
			activityMs: 30
		});
		try {
			const seen: unknown[] = [];
			await vi.waitFor(
				() => {
					const a = gw.hub.link(busy.deviceId)?.activity;
					if (a) seen.push({ cpu: a.cpu, tasks: a.tasks, homes: a.homes });
					expect(a).toMatchObject({ cpu: 0.25, tasks: 3, homes: [{ name: 'firstmate', tasks: 1 }, { name: 'fm-home', tasks: 2 }] });
				},
				{ timeout: 5000, interval: 5 }
			);
			expect(seen[0]).toEqual({ cpu: 1, tasks: 2, homes: [{ name: 'firstmate', tasks: 0 }, { name: 'fm-home', tasks: 2 }] });
		} finally {
			busy.connector.stop();
			await f.browser.request(`${origin}/machines/${busy.deviceId}/remove`, { form: {} });
		}
	});

	it('leaves hosted machines out of the pairing limit, and retires the mates of a removed machine', async () => {
		const userId = (await gw.store.listUsers())[0]!.id;
		expect((await gw.store.listHosted(userId)).some((m) => m.device_id && m.state === 'running')).toBe(true);
		for (let i = 1; i < MAX_DEVICES; i++) {
			await gw.store.db.query('insert into devices (id, user_id, public_key, fingerprint, name, paired_at) values ($1, $2, $3, $3, $4, $5)', [
				crypto.randomUUID(),
				userId,
				`own-key-${i}`,
				`own-${i}`,
				Date.now()
			]);
		}
		const laptop = await pairMachine(f, { app: 'http://127.0.0.1:9', name: 'laptop', lookup: loopbackLookup, pollSleepMs: 50, checkWrongPick: false });
		try {
			expect(await gw.store.countDevices(userId)).toBe(MAX_DEVICES);
			const ref = `device:${laptop.deviceId}`;
			const launched = await launchMate(f, { parent: ref, name: 'laptop-mate', charter: 'Look after the laptop.' });
			expect(launched.done?.ok).toBe(true);
			expect((await gw.store.listMates(userId)).map((m) => m.name)).toContain('laptop-mate');
			expect((await f.browser.request(`${origin}/machines/${laptop.deviceId}/remove`, { form: {} })).status).toBe(303);
			expect((await gw.store.listMates(userId)).map((m) => m.name)).not.toContain('laptop-mate');
			expect(await page('/mates')).not.toContain('laptop-mate');
		} finally {
			laptop.connector.stop();
		}
	});

	it('lets only one of a concurrent stop and remove on the same stale snapshot act on the provisioner', async () => {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name: 'racer', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'race-stub' });
		// A snapshot as both a Stop click and an idle-stop sweep (or a quick Stop-then-Delete) would
		// each hold it, before either calls requireDrained and the provisioner.
		const snapshot = (await gw.store.updateHosted(created.id, { state: 'running', instance_id: 'race-instance' }))!;

		const calls = { stop: 0, destroy: 0 };
		const stub: Provisioner = {
			kind: 'race-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {},
			stop: async () => {
				calls.stop++;
			},
			destroy: async () => {
				calls.destroy++;
			},
			state: async () => 'running'
		};
		// Its own Hosted, with a provisioner kind the gateway's background sweep never matches, so
		// nothing else touches this machine while the race runs.
		const racing = new Hosted(gw.store, gw.hub, stub, gw.entitlements);

		const [stopped, removed] = await Promise.all([racing.stop(snapshot, 'user'), racing.remove(snapshot)]);

		expect(calls.stop + calls.destroy).toBe(1);
		const final = (await gw.store.getHosted(created.id))!;
		const winner = calls.stop === 1 ? 'stopping' : 'deleting';
		expect(final.state).toBe(winner);
		expect(stopped.state).toBe(winner);
		expect(removed.state).toBe(winner);
	});

	it('loses cleanly to a remove that claimed deletion while its own instance-state lookup was still in flight', async () => {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name: 'stale-refresh', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'race-stub' });
		const snapshot = (await gw.store.updateHosted(created.id, { state: 'stopping', instance_id: 'race-instance' }))!;

		let resolveState!: (state: 'stopped') => void;
		const statePromise = new Promise<'stopped'>((resolve) => { resolveState = resolve; });
		const stub: Provisioner = {
			kind: 'race-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {},
			stop: async () => {},
			destroy: async () => {},
			// EC2 reports a just-terminated instance as 'stopped' for a while before it is gone; this
			// mirrors refresh() awaiting that answer while a concurrent remove() runs to completion.
			state: async () => statePromise
		};
		const racing = new Hosted(gw.store, gw.hub, stub, gw.entitlements);

		const refreshing = racing.refresh(snapshot);
		const removed = await racing.remove(snapshot);
		expect(removed.state).toBe('deleting');

		resolveState('stopped');
		await refreshing;

		const final = (await gw.store.getHosted(created.id))!;
		expect(final.state).toBe('deleting');
	});

	it('skips the running-only side effects when a concurrent remove already claimed the row', async () => {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name: 'stale-running-refresh', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'race-stub' });
		const snapshot = (await gw.store.updateHosted(created.id, { state: 'starting', instance_id: 'race-instance' }))!;

		let resolveState!: (state: 'running') => void;
		const statePromise = new Promise<'running'>((resolve) => { resolveState = resolve; });
		const stub: Provisioner = {
			kind: 'race-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {},
			stop: async () => {},
			destroy: async () => {},
			// Mirrors the 'stopped' race above: the provider answers this refresh()'s in-flight lookup
			// only after a concurrent remove() already claimed the row for deletion.
			state: async () => statePromise
		};
		const calls = { start: 0 };
		const standIns = { start: async () => { calls.start++; }, stop: async () => {} } as unknown as StandIns;
		const racing = new Hosted(gw.store, gw.hub, stub, gw.entitlements, standIns);

		const refreshing = racing.refresh(snapshot);
		const removed = await racing.remove(snapshot);
		expect(removed.state).toBe('deleting');

		resolveState('running');
		await refreshing;

		expect(calls.start).toBe(0);
		const final = (await gw.store.getHosted(created.id))!;
		expect(final.state).toBe('deleting');
	});

	it("doesn't resurrect a machine a concurrent remove already claimed when its token expires unpaired", async () => {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name: 'stale-never-paired', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'race-stub' });
		const snapshot = (await gw.store.updateHosted(created.id, { state: 'running', instance_id: 'race-instance', token_expires_at: Date.now() - 1000 }))!;

		let resolveState!: (state: 'running') => void;
		const statePromise = new Promise<'running'>((resolve) => { resolveState = resolve; });
		const calls = { stop: 0, destroy: 0 };
		const stub: Provisioner = {
			kind: 'race-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {},
			stop: async () => {
				calls.stop++;
			},
			destroy: async () => {
				calls.destroy++;
			},
			// Mirrors the other races: the provider answers sweep()'s in-flight refresh only after a
			// concurrent remove() already claimed the row for deletion, so failToPair's own CAS write
			// must lose cleanly instead of resurrecting the row, even though its stop() call (fired
			// before the write, as it always has been) still goes out regardless of who wins.
			state: async () => statePromise
		};
		const racing = new Hosted(gw.store, gw.hub, stub, gw.entitlements);

		const sweeping = racing.sweep(true);
		const removed = await racing.remove(snapshot);
		expect(removed.state).toBe('deleting');

		resolveState('running');
		await sweeping;

		expect(calls.stop).toBe(1);
		expect(calls.destroy).toBe(1);
		const final = (await gw.store.getHosted(created.id))!;
		expect(final.state).toBe('deleting');
	});

	it('leaves a machine short of deleted when teardown fails, instead of marking it deleted anyway', async () => {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name: 'teardown-fails', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'no-provisioner-stub' });

		const boom = new Error('retireMatesOf unavailable');
		const failing = new Proxy<Store>(gw.store, {
			get(target, prop, receiver) {
				if (prop === 'retireMatesOf') return async () => { throw boom; };
				return Reflect.get(target, prop, receiver);
			}
		});
		// No provisioner configured for this machine's kind: remove() takes the straight-to-deleted path.
		const hosted = new Hosted(failing, gw.hub, undefined, gw.entitlements);

		await expect(hosted.remove(created)).rejects.toThrow(boom.message);

		const final = (await gw.store.getHosted(created.id))!;
		expect(final.state).toBe('deleting');
		expect(final.deleted_at).toBeNull();
	});
});

describe('hibernating an idle machine', () => {
	/** A provisioner whose instance can hibernate (or not), recording what it was asked. */
	function hibernating(o: { can: boolean; refuse?: boolean }) {
		const calls: string[] = [];
		let state: 'running' | 'stopped' = 'running';
		const p: Provisioner = {
			kind: 'hibernate-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {
				calls.push('start');
				state = 'running';
			},
			stop: async () => {
				calls.push('stop');
				state = 'stopped';
			},
			canHibernate: async () => o.can,
			hibernate: async () => {
				calls.push('hibernate');
				if (o.refuse) throw new Error('UnsupportedHibernationConfiguration');
				state = 'stopped';
			},
			destroy: async () => {},
			state: async () => state
		};
		// Its own Hosted, with a provisioner kind the gateway's background sweep never matches.
		return { calls, hosted: new Hosted(gw.store, gw.hub, p, gw.entitlements) };
	}

	/** A running auto-stop machine of that provisioner nothing has used for over IDLE_STOP. */
	async function idleMachine(name: string): Promise<HostedMachine> {
		const user = (await gw.store.listUsers())[0]!;
		const created = await gw.store.createHosted({ user_id: user.id, name, size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'hibernate-stub' });
		const long = Date.now() - 4 * HOUR - 60_000;
		return (await gw.store.updateHosted(created.id, { state: 'running', state_at: long, instance_id: `i-${name}`, running_since: long, active_at: long }))!;
	}

	const auditsOf = async (machineName: string) =>
		(await gw.store.listAudit(null)).filter((a) => JSON.stringify(a).includes(machineName)).map((a) => a.kind);

	it('hibernates instead of stopping, shows it as hibernated, and forgets it once it runs again', async () => {
		const { calls, hosted } = hibernating({ can: true });
		const m = await idleMachine('hib-idle');
		await hosted.sweep();
		expect(calls).toEqual(['hibernate']);
		let row = await machine(m.id);
		expect(row).toMatchObject({ state: 'stopping', stop_reason: 'idle', running_since: null });
		expect(row.hibernated_at).toBeGreaterThan(Date.now() - 60_000);
		// Its running time up to the hibernation is metered, as for a stop.
		expect(row.meter_ms).toBeGreaterThan(4 * HOUR);
		expect(await auditsOf('hib-idle')).toContain('hosted.idle_hibernated');
		row = await hosted.refresh(row);
		expect(row.state).toBe('stopped');
		expect(row.hibernated_at).not.toBeNull();
		expect(hostedStatus(row, false).word).toBe('Hibernated');
		row = await hosted.refresh(await hosted.start(row));
		expect(calls).toEqual(['hibernate', 'start']);
		expect(row).toMatchObject({ state: 'running', hibernated_at: null });
		expect(hostedStatus(row, false).word).not.toBe('Hibernated');
	});

	it('stops plainly where the instance was launched without hibernation', async () => {
		const { calls, hosted } = hibernating({ can: false });
		const m = await idleMachine('hib-cannot');
		await hosted.sweep();
		expect(calls).toEqual(['stop']);
		expect(await machine(m.id)).toMatchObject({ state: 'stopping', stop_reason: 'idle', hibernated_at: null });
		expect(await auditsOf('hib-cannot')).toContain('hosted.idle_stopped');
	});

	it('deletes an ephemeral machine once idle, rather than stopping it, and leaves one that isn’t', async () => {
		const { calls, hosted } = hibernating({ can: true });
		const gone = await gw.store.updateHosted((await idleMachine('eph-idle')).id, { ephemeral: true });
		const kept = await idleMachine('eph-kept');
		await hosted.sweep();
		expect((await machine(gone!.id)).state).toMatch(/^(deleting|deleted)$/);
		expect(await auditsOf('eph-idle')).toContain('hosted.ephemeral_deleted');
		expect((await machine(kept.id)).state).toBe('stopping');
		expect(calls).toEqual(['hibernate']);
	});

	it('falls back to a plain stop when EC2 refuses to hibernate, metering the run once', async () => {
		const { calls, hosted } = hibernating({ can: true, refuse: true });
		const m = await idleMachine('hib-refused');
		await hosted.stop(m, 'idle');
		expect(calls).toEqual(['hibernate', 'stop']);
		const row = await machine(m.id);
		expect(row).toMatchObject({ state: 'stopping', stop_reason: 'idle', hibernated_at: null, running_since: null });
		const ran = row.meter_ms;
		expect(ran).toBeGreaterThan(4 * HOUR);
		expect(ran).toBeLessThan(4 * HOUR + 5 * 60_000);
	});

	it('falls back to a plain stop with fresh data when a refresh wins the race back to running', async () => {
		const calls: string[] = [];
		const m = await idleMachine('hib-race');
		const freshRunningSince = Date.now() - 60_000;
		const p: Provisioner = {
			kind: 'hibernate-stub',
			expected: { createMs: 0, startMs: 0 },
			create: async () => {
				throw new Error('unused');
			},
			start: async () => {
				calls.push('start');
			},
			stop: async () => {
				calls.push('stop');
			},
			canHibernate: async () => true,
			hibernate: async () => {
				calls.push('hibernate');
				// A refresh() elsewhere sees the instance running again and claims the row back to
				// 'running' before this attempt's restore runs, so its restore CAS (on 'stopping') misses.
				await gw.store.updateHosted(m.id, { state: 'running', state_at: Date.now(), running_since: freshRunningSince, active_at: Date.now(), stop_reason: null, hibernated_at: null }, 'stopping');
				throw new Error('UnsupportedHibernationConfiguration');
			},
			destroy: async () => {},
			state: async () => 'running'
		};
		const hosted = new Hosted(gw.store, gw.hub, p, gw.entitlements);
		await hosted.stop(m, 'idle');
		// The plain-stop fallback ran (not skipped as already "handled"), so the instance actually stopped.
		expect(calls).toEqual(['hibernate', 'stop']);
		const row = await machine(m.id);
		expect(row).toMatchObject({ state: 'stopping', stop_reason: 'idle', hibernated_at: null, running_since: null });
		expect(row.meter_ms).toBeGreaterThan(4 * HOUR + 60_000);
	});

	it('never hibernates on Stop by hand: that is a plain stop', async () => {
		const { calls, hosted } = hibernating({ can: true });
		const m = await idleMachine('hib-by-hand');
		await hosted.stop(m, 'user');
		expect(calls).toEqual(['stop']);
		expect((await machine(m.id)).hibernated_at).toBeNull();
	});

	it('wakes a machine before EC2’s 60-day hibernation limit, and leaves a recent one asleep', async () => {
		const { calls, hosted } = hibernating({ can: true });
		const old = await idleMachine('hib-old');
		const recent = await idleMachine('hib-recent');
		await gw.store.updateHosted(old.id, { state: 'stopped', running_since: null, hibernated_at: Date.now() - HIBERNATE_REFRESH - 60_000 });
		await gw.store.updateHosted(recent.id, { state: 'stopped', running_since: null, hibernated_at: Date.now() - 24 * HOUR });
		await hosted.sweep();
		expect(calls).toEqual(['start']);
		expect((await machine(old.id)).state).toBe('starting');
		expect((await machine(recent.id)).state).toBe('stopped');
		expect(await auditsOf('hib-old')).toContain('hosted.hibernation_refreshed');
	});
});

describe('hosted machines off', () => {
	it('hides them when the gateway has no provisioner', async () => {
		const port = await freePort();
		const off = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: `http://whc.test:${port}`, PORT: String(port) }));
		await off.listen(port, '127.0.0.1');
		try {
			const g = newFlow(`http://whc.test:${port}`, loopbackLookup);
			const { token } = await off.store.createInvite({ kind: 'signup', isAdmin: false, note: 'test' });
			await acceptInvite(g, `http://whc.test:${port}/invite/${token}`, 'Ada');
			expect((await g.browser.request(`http://whc.test:${port}/machines`)).text).not.toContain('Hosted by');
		} finally {
			await off.close();
		}
	});
});

describe('the catalogue and the meter', () => {
	it('prices auto-stop with included hours, and always-on flat', () => {
		expect(monthCost('small', 'auto', 10)).toBe(19);
		expect(monthCost('small', 'auto', INCLUDED_HOURS + 10)).toBeCloseTo(19 + 10 * 0.08);
		expect(monthCost('large', 'always', 730)).toBe(249);
	});

	it('meters only this month, counting a run across the month boundary from the 1st', () => {
		const hosted = new Hosted(gw.store, gw.hub, undefined, gw.entitlements);
		const now = Date.UTC(2026, 10, 3, 12);
		const row = { plan: 'auto', size: 'small', meter_month: '2026-10', meter_ms: 50 * HOUR, running_since: monthStart(now) - 5 * HOUR } as HostedMachine;
		expect(hosted.usage(row, now).hours).toBeCloseTo(2 * 24 + 12);
		expect(hosted.usage({ ...row, meter_month: '2026-11', meter_ms: 3 * HOUR, running_since: null }, now).hours).toBeCloseTo(3);
	});

	it('checks a new machine request', () => {
		expect(Hosted.check({ name: 'ok', size: 'small', region: 'us-east-1', plan: 'always', crew: 'room' })).toEqual({ name: 'ok', size: 'small', region: 'us-east-1', plan: 'always', crew: 'room', answers: { agent: 'claude', auth: 'subscription', provider: 'claude' } });
		// From the launch page: the agent and who pays, only ways that are ready.
		const launch = { name: 'ok', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' };
		expect(Hosted.check({ ...launch, agent: 'codex', pay: 'apikey:openai' })).toMatchObject({ answers: { agent: 'codex', auth: 'apikey', provider: 'openai' } });
		expect(Hosted.check({ ...launch, agent: 'pi', pay: 'subscription:chatgpt' })).toMatchObject({ answers: { agent: 'pi', auth: 'subscription', provider: 'chatgpt' } });
		expect(Hosted.check({ ...launch, agent: 'claude', pay: 'ours' })).toContain('coming soon');
		expect(Hosted.check({ ...launch, agent: 'pi', pay: 'subscription:claude' })).toContain('coming soon');
		expect(Hosted.check({ ...launch, agent: 'claude', pay: 'apikey:openai' })).toBe('Pick how the agent is paid for.');
		expect(Hosted.check({ ...launch, agent: 'gpt', pay: 'subscription:claude' })).toBe('Pick the agent your Firstmate runs in.');
		expect(Hosted.check({ name: 'ok', size: 'huge', region: 'us-east-1', plan: 'auto' })).toBe('Pick a size.');
		expect(Hosted.check({ name: 'ok', size: 'small', region: 'us-east-1', plan: 'sometimes' })).toBe('Pick how it keeps running.');
	});
});

describe('the Wheelhouse look', () => {
	it('serves its fonts and allows only its own', async () => {
		const r = await f.browser.request(`${origin}/static/dm-sans.woff2`);
		expect(r.status).toBe(200);
		expect(r.headers['content-type']).toBe('font/woff2');
		const csp = String((await f.browser.request(`${origin}/machines`)).headers['content-security-policy']);
		expect(csp).toContain("font-src 'self'");
	});
});
