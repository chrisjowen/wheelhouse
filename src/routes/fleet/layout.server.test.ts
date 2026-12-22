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
const call = (q = '', path = '/fleet') =>
	load({
		request: new Request(`http://127.0.0.1:4310${path}${q}`),
		url: new URL(`http://127.0.0.1:4310${path}${q}`),
		cookies: { get: (name: string) => (name === 'wh-fleet' ? 'larkspur' : undefined) }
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

	it('shows the fleet a link names over the cookie (a review topic opened from a task)', async () => {
		runtime.on = true;
		await expect(call('?fleet=elsewhere')).resolves.toMatchObject({
			fleets: { wanted: 'elsewhere' }
		});
	});

	it('opens the old Membership, Members and Remote control addresses on Fleet, where each part is', async () => {
		runtime.on = true;
		for (const [path, q, to] of [
			['/fleet/remotes', '', '/fleet?tab=remote'],
			['/fleet/remotes', '?tab=share', '/fleet?tab=share'],
			['/fleet/members', '?fleet=larkspur', '/fleet?fleet=larkspur'],
			// Fleetyard's way back from an older hand-off still says what it did.
			[
				'/fleet/members',
				'?fleet=larkspur&fleetyard=done&action=invite',
				'/fleet?fleet=larkspur&fleetyard=done&action=invite'
			],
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
