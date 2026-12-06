import { describe, expect, it, vi } from 'vitest';

const runtime = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/server/runtime', () => ({ fleetOn: async () => runtime.on }));
vi.mock('$lib/server/cloud/page', () => ({
	fleetPage: async () => ({ view: { state: 'not-joined' }, gateway: null })
}));

const { load } = await import('./+layout.server');
const call = () => load({ request: new Request('http://127.0.0.1:4310/fleet') } as never);

describe('the Fleet area, the Fleet plugin’s', () => {
	it('opens while the plugin is on', async () => {
		runtime.on = true;
		await expect(call()).resolves.toMatchObject({ membership: { state: 'not-joined' } });
	});

	it('is not there while the captain has it off, and says where to turn it on', async () => {
		runtime.on = false;
		await expect(call()).rejects.toMatchObject({
			status: 404,
			body: { message: expect.stringContaining('Settings → Plugins → Fleet') }
		});
	});
});
