import { describe, expect, it, vi } from 'vitest';
import { MATE_LAUNCH_COMING_SOON } from '$lib/fleet';

/**
 * POST /api/second-mate-setup while launching second mates is coming soon (lib/fleet.ts):
 * every launch, on Fleetyard or the captain's own host, is refused before anything is asked
 * of the gateway, the SSH host or Firstmate.
 */

const requestMateMachine = vi.fn();
vi.mock('$lib/server/cloud/machines', () => ({ requestMateMachine }));
vi.mock('$lib/server/cloud/local', () => ({
	cloudSettings: () => {
		throw new Error('a refused launch reads no cloud settings');
	}
}));

const { POST } = await import('./+server');
type Event = Parameters<typeof POST>[0];

function post(body: object) {
	const request = new Request('http://127.0.0.1:4310/api/second-mate-setup', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(body)
	});
	return POST({ request } as unknown as Event) as Promise<Response>;
}

describe('POST /api/second-mate-setup', () => {
	it.each(['create-machine', 'test-ssh', 'launch-ssh'])(
		'refuses %s: launching second mates is coming soon',
		async (action) => {
			const response = await post({
				action,
				name: 'night-shift',
				host: 'build-box',
				size: 'standard',
				region: 'lhr'
			});
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ message: MATE_LAUNCH_COMING_SOON });
			expect(requestMateMachine).not.toHaveBeenCalled();
		}
	);
});
