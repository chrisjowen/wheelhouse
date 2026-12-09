import { describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/server/runtime', () => ({
	fleetOn: async () => runtime.on,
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
const call = (q = '') =>
	load({
		request: new Request(`http://127.0.0.1:4310/fleet${q}`),
		url: new URL(`http://127.0.0.1:4310/fleet${q}`),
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

	it('is not there while the captain has it off, and says where to turn it on', async () => {
		runtime.on = false;
		await expect(call()).rejects.toMatchObject({
			status: 404,
			body: { message: expect.stringContaining('Settings → Plugins → Fleet') }
		});
	});
});
