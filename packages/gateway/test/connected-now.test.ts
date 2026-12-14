// Admin > Connected now: how many people are using remotes right now, across the gateway's machines,
// counted from its live relay sessions and its machines' sockets, and for the gateway's admins only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { connectedNow } from '../src/control/connected.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, openMachine, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

describe('the counts', () => {
	const session = (user: string, device: string, last_seen_at = 1000, user_disabled = false, deviceName = device) => ({
		user_id: user,
		user_name: user,
		user_disabled,
		device_id: device,
		device_name: deviceName,
		last_seen_at
	});
	const machine = (device: string, owner = 'Ada') => ({ device_id: device, device_name: device, owner_name: owner, online_since: 500 });

	it('counts each person once, however many sessions and machines they have open', () => {
		const v = connectedNow(
			[session('Ada', 'studio', 1000), session('Ada', 'studio', 3000), session('Ada', 'laptop', 2000), session('Ben', 'studio', 1500)],
			[machine('studio'), machine('laptop'), machine('spare', 'Ben')]
		);
		expect(v.people.map((p) => [p.name, p.sessions, p.machines, p.lastActivity])).toEqual([
			['Ada', 3, ['studio', 'laptop'], 3000],
			['Ben', 1, ['studio'], 1500]
		]);
		expect(v.sessions).toBe(4);
		expect(v.machines.map((m) => [m.name, m.sessions, m.lastActivity])).toEqual([
			['studio', 3, 3000],
			['laptop', 1, 2000],
			['spare', 0, null]
		]);
	});

	it('counts a session on a machine that has dropped off, but not the machine', () => {
		const v = connectedNow([session('Ada', 'asleep')], [machine('studio')]);
		expect([v.people.length, v.machines.length, v.sessions]).toEqual([1, 1, 1]);
		expect(v.machines[0]).toMatchObject({ name: 'studio', sessions: 0 });
	});

	it('lists two distinct machines separately even when they share a display name', () => {
		const v = connectedNow(
			[session('Ada', 'laptop-1', 1000, false, 'Laptop'), session('Ada', 'laptop-2', 2000, false, 'Laptop')],
			[machine('laptop-1'), machine('laptop-2')]
		);
		expect(v.people).toHaveLength(1);
		expect(v.people[0].machines).toEqual(['Laptop', 'Laptop']);
		expect(v.people[0].sessions).toBe(2);
	});

	it('still counts a disabled account\'s open session, flagged as disabled', () => {
		const v = connectedNow([session('Ada', 'studio', 1000, true)], [machine('studio')]);
		expect(v.people).toEqual([{ userId: 'Ada', name: 'Ada', disabled: true, machines: ['studio'], sessions: 1, lastActivity: 1000 }]);
		expect(v.sessions).toBe(1);
		expect(v.machines[0]).toMatchObject({ name: 'studio', sessions: 1, lastActivity: 1000 });
	});

	it('is all zeros on a quiet gateway', () => {
		expect(connectedNow([], [])).toEqual({ people: [], machines: [], sessions: 0 });
	});
});

describe('the page', () => {
	let gw: Gateway;
	let at: string;
	let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
	let admin: Flow;
	let member: Flow;
	let paired: Awaited<ReturnType<typeof pairMachine>>;
	let idle: Awaited<ReturnType<typeof pairMachine>>;

	beforeAll(async () => {
		const port = await freePort();
		at = `http://whc.test:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: at, PORT: String(port) }));
		await gw.listen(port, '127.0.0.1');
		wh = await fakeWheelhouse();
		admin = newFlow(at, loopbackLookup);
		await acceptInvite(admin, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'admin' })).token}`, 'Grace Admin');
		member = newFlow(at, loopbackLookup);
		await acceptInvite(member, `${at}/invite/${(await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'member' })).token}`, 'Ada Member');
		paired = await pairMachine(member, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Ada studio', pollSleepMs: 100 });
		idle = await pairMachine(member, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Ada spare', pollSleepMs: 100 });
		await openMachine(member, paired.deviceId);
	}, 60_000);

	afterAll(async () => {
		paired?.connector.stop();
		idle?.connector.stop();
		await gw?.close();
		await wh?.close();
	});

	it('shows an admin who is connected now, on which machines', async () => {
		const page = await admin.browser.request(`${at}/admin/connected`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('1 person connected now</strong> across 2 machines online');
		expect(page.text).toMatch(/data-stat="sessions"><div class="k">Sessions open<\/div><div class="v">1</);
		expect(page.text).toContain('<td data-label="Account">Ada Member</td><td data-label="On">Ada studio</td>');
		expect(page.text).toContain('<td data-label="Machine">Ada spare</td><td data-label="Account">Ada Member</td>');
		// What the sessions carry, and where from, stays out of it.
		expect(page.text).not.toContain('127.0.0.1');
		const overview = await admin.browser.request(`${at}/admin`);
		expect(overview.text).toContain('href="/admin/connected"');
	});

	it('still counts a disabled account\'s live session and machine, flagged as disabled', async () => {
		const ada = (await gw.store.listUsers()).find((u) => u.name === 'Ada Member')!;
		await gw.store.setUserDisabled(ada.id, true);
		try {
			const page = await admin.browser.request(`${at}/admin/connected`);
			expect(page.status).toBe(200);
			expect(page.text).toContain('1 person connected now</strong> across 2 machines online');
			expect(page.text).toMatch(/data-stat="sessions"><div class="k">Sessions open<\/div><div class="v">1</);
			expect(page.text).toContain('<td data-label="Account">Ada Member (disabled)</td><td data-label="On">Ada studio</td>');
			expect(page.text).toContain('<td data-label="Machine">Ada studio</td><td data-label="Account">Ada Member</td>');
		} finally {
			await gw.store.setUserDisabled(ada.id, false);
		}
	});

	it('is for admins only', async () => {
		const page = await member.browser.request(`${at}/admin/connected`);
		expect(page.status).toBe(403);
		expect(page.text).not.toContain('connected now');
		expect(page.text).not.toContain('Ada studio');
		const signedOut = await newFlow(at, loopbackLookup).browser.request(`${at}/admin/connected`);
		expect(signedOut.status).not.toBe(200);
		expect(signedOut.text).not.toContain('connected now');
	});
});
