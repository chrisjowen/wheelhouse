import { describe, expect, it, vi } from 'vitest';
import { MATE_LAUNCH_COMING_SOON } from '$lib/fleet';

/**
 * POST /api/second-mate-setup: a second mate on one of the captain's own hosts is coming soon
 * (lib/fleet.ts), refused before anything is asked of the SSH host or Firstmate; one on a new
 * Fleetyard machine of its own (Fleet → Firstmates & machines → New cloud machine) is asked of
 * the gateway, for the fleet named, only once what is asked checks.
 */

const requestMateMachine = vi.fn();
vi.mock('$lib/server/cloud/machines', () => ({ requestMateMachine }));
vi.mock('$lib/server/cloud/local', () => ({
	cloudSettings: () => ({
		read: async () => ({
			settings: { device: { id: 'device-1', gateway: 'https://fleetyard.test' } },
			error: null
		}),
		findKey: async () => ({ key: {} })
	})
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
	it.each(['test-ssh', 'launch-ssh'])(
		'refuses %s: second mates on your own hosts are coming soon',
		async (action) => {
			const response = await post({ action, name: 'night-shift', host: 'build-box' });
			expect(response.status).toBe(403);
			expect(await response.json()).toEqual({ message: MATE_LAUNCH_COMING_SOON });
			expect(requestMateMachine).not.toHaveBeenCalled();
		}
	);

	it.each([
		[{ fleet: 'Not A Fleet' }, 'Choose a fleet you are in.'],
		[{ fleet: 'larkspur', ephemeral: 'yes' }, 'Say whether the machine is ephemeral.']
	])(
		'checks the fleet and ephemeral of a cloud launch before asking the gateway',
		async (fields, message) => {
			const response = await post({ action: 'create-machine', name: 'night-shift', ...fields });
			expect(response.status).toBe(400);
			expect(await response.json()).toEqual({ message });
			expect(requestMateMachine).not.toHaveBeenCalled();
		}
	);
});
