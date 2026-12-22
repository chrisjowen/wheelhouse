import { describe, expect, it, vi } from 'vitest';
import type { CollectorEvent } from '$lib/server/collector/collector';

// Synthetic runtime: a collector whose subscribers the test drives.
const listeners = new Set<(e: CollectorEvent) => void>();
const noop = () => () => {};
vi.mock('$lib/server/runtime', () => ({
	getRuntime: async () => ({
		configured: true,
		collector: {
			getFleet: () => ({ tasks: [] }),
			health: () => ({}),
			subscribe: (fn: (e: CollectorEvent) => void) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			}
		},
		bell: { recent: () => [], subscribe: noop },
		crew: { subscribe: noop },
		soundings: { subscribe: noop, chat: async () => ({}) },
		events: null
	}),
	currentMessages: async () => [],
	currentCrew: async () => ({}),
	fleetLaterOn: async () => false,
	fleetChatOn: async () => false,
	fleetNotifyOn: async () => false,
	localNotify: () => ({ notify: null }),
	unconfiguredFleet: () => ({}),
	unconfiguredHealth: () => ({})
}));

const { GET } = await import('./+server');

describe('GET /api/events', () => {
	it('errors the stream of a client that stops reading, and unsubscribes it', async () => {
		const res = (await GET({
			request: new Request('http://localhost/api/events')
		} as Parameters<typeof GET>[0])) as Response;
		expect(listeners.size).toBe(1);
		// A fleet event the size the report measured (62 KB), pushed every collector round.
		for (let i = 0; i < 100; i++)
			for (const fn of [...listeners])
				fn({ type: 'fleet', data: { tasks: [], pad: 'x'.repeat(62 * 1024), i } } as never);
		expect(listeners.size).toBe(0);
		await expect(res.body!.getReader().read()).rejects.toThrow('stopped reading');
	});
});
