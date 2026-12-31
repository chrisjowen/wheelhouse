import { describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ on: true, chat: false }));
vi.mock('$lib/server/runtime', () => ({
	fleetOn: async () => runtime.on,
	fleetChatOn: async () => runtime.chat,
	currentFleets: async (wanted: string | null) => ({
		paired: false,
		list: null,
		error: null,
		current: null,
		wanted
	})
}));
vi.mock('$lib/server/cloud/page', () => ({
	fleetPage: async () => ({ view: { state: 'not-joined' }, gateway: null })
}));

const { load } = await import('./+layout.server');
let set: [string, string][] = [];
const call = (q = '', path = '/fleet') =>
	load({
		request: new Request(`http://127.0.0.1:4310${path}${q}`),
		url: new URL(`http://127.0.0.1:4310${path}${q}`),
		cookies: {
			get: (name: string) => (name === 'wh-fleet' ? 'larkspur' : undefined),
			set: (name: string, value: string) => set.push([name, value])
		}
	} as never);

describe('the Fleet area, the Fleet plugin’s', () => {
	it('opens while the plugin is on', async () => {
		runtime.on = true;
		await expect(call()).resolves.toMatchObject({ membership: { state: 'not-joined' } });
	});

	it('shows the fleet the captain chose last, from the fleet cookie', async () => {
		runtime.on = true;
		await expect(call()).resolves.toMatchObject({ fleets: { wanted: 'larkspur' } });
	});

	it('selects the fleet a link names for every page, as the header switcher would, and drops it', async () => {
		runtime.on = true;
		set = [];
		await expect(call('?fleet=elsewhere&topic=t1', '/fleet/chat')).rejects.toMatchObject({
			status: 307,
			location: '/fleet/chat?topic=t1'
		});
		expect(set).toEqual([['wh-fleet', 'elsewhere']]);
		set = [];
		await expect(call('?fleet=-')).rejects.toMatchObject({ status: 307, location: '/fleet' });
		expect(set).toEqual([['wh-fleet', '-']]);
		// Not a fleet's address: dropped, and nothing selected.
		set = [];
		await expect(call('?fleet=%3Cscript%3E')).rejects.toMatchObject({ location: '/fleet' });
		expect(set).toEqual([]);
	});

	it('opens the old Membership, Members and Remote control addresses on Fleet, where each part is', async () => {
		runtime.on = true;
		for (const [path, q, to] of [
			['/fleet/remotes', '', '/fleet?tab=remote'],
			['/fleet/remotes', '?tab=share', '/fleet?tab=share'],
			// A link naming a fleet selects it first (above), then opens the page without it.
			['/fleet/members', '?fleet=larkspur', '/fleet/members'],
			['/fleet/members', '', '/fleet'],
			// Fleetyard's way back from an older hand-off still says what it did.
			['/fleet/members', '?fleetyard=done&action=invite', '/fleet?fleetyard=done&action=invite'],
			['/fleet/people', '', '/fleet']
		])
			await expect(call(q, path), path + q).rejects.toMatchObject({ status: 307, location: to });
	});

	it('opens Chat and People while Crew chat is on, and sends them to Fleet while it is off', async () => {
		runtime.on = true;
		for (const path of ['/fleet/chat', '/fleet/people']) {
			runtime.chat = false;
			await expect(call('', path), path).rejects.toMatchObject({ status: 307, location: '/fleet' });
			runtime.chat = true;
			await expect(call('', path), path).resolves.toMatchObject({
				membership: { state: 'not-joined' }
			});
		}
		runtime.chat = false;
	});

	it('is not there while the captain has it off, and says where to turn it on', async () => {
		runtime.on = false;
		await expect(call()).rejects.toMatchObject({
			status: 404,
			body: { message: expect.stringContaining('Settings → Plugins → Fleet') }
		});
	});
});
