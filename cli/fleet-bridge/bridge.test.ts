import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FleetsAnswer } from '../../src/lib/server/cloud/fleets';
import { newDeviceKey } from '../../src/lib/server/cloud/protocol';
import type { Axi } from './axi';
import { Bridge, gatewayOf } from './bridge';
import type { TaskEventRow } from './mapping';
import { BridgeStore, DEFAULT_SETTINGS } from './store';

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'fb-bridge-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const T0 = 1_797_000_000_000;
const ok = (value: unknown): FleetsAnswer => ({ ok: true, status: 200, value });

const row: TaskEventRow = {
	task_id: 't1',
	key: 'PERS-1',
	at: T0 + 1000,
	kind: 'dispatched',
	text: null,
	title: 'Add dark mode toggle',
	task_kind: 'work',
	project_key: 'PERS'
};

/** A paired bridge in acme-shipyard, its gateway and Infinitary stood in for. */
async function rig(share: boolean) {
	const store = new BridgeStore(dir);
	await store.keep(
		{
			gateway: 'http://cloud.localhost:8799',
			deviceId: 'dev-1',
			name: 'dana-mbp-infinitary',
			user: 'Dana',
			pins: null,
			pairedAt: ''
		},
		newDeviceKey()
	);
	await store.saveSettings({ ...DEFAULT_SETTINGS, fleet: 'acme-shipyard', share });
	await store.saveState({ eventsAt: T0, sentAtCursor: [], prs: {} });
	const calls: { method: string; path: string; body: unknown }[] = [];
	const axi = {
		viewsVersion: async () => ({ ok: true, value: { major: 1, minor: 3 } }),
		sql: async () => ({ ok: true, value: [row] })
	};
	const bridge = new Bridge({
		store,
		presence: null,
		now: () => T0 + 5000,
		axi: () => axi as unknown as Axi,
		call: async (_g, _d, _k, method, p, body) => {
			calls.push({ method, path: p, body });
			const events = (body as { events?: { id: string }[] } | undefined)?.events ?? [];
			return ok({ events: events.map((e) => ({ id: e.id, outcome: 'accepted' })) });
		}
	});
	await bridge.load();
	return { bridge, calls };
}

describe('the Fleet bridge', () => {
	it('shares what Infinitary’s first mate does, and reads nothing else from the fleet', async () => {
		const { bridge, calls } = await rig(true);
		await bridge.tick();
		expect(calls).toMatchObject([
			{
				method: 'POST',
				path: '/v1/fleets/acme-shipyard/comms/ships',
				body: { events: [{ kind: 'ship.task.dispatched', task: { id: 't1' } }] }
			}
		]);
		expect(bridge.status()).toMatchObject({
			fleet: { slug: 'acme-shipyard' },
			settings: { share: true },
			infinitary: { ok: true, views: '1.3' },
			lastSync: T0 + 5000,
			problems: []
		});
	});

	it('sends nothing while sharing is off', async () => {
		const { bridge, calls } = await rig(false);
		await bridge.tick();
		expect(calls).toEqual([]);
	});

	it('takes Fleetyard, a team gateway or a local one as the place to pair', () => {
		expect(gatewayOf('')).toBe('https://fleetyard.io');
		expect(gatewayOf('fleetyard')).toBe('https://fleetyard.io');
		expect(gatewayOf('gateway.example.com/pair')).toBe('https://gateway.example.com');
		expect(gatewayOf('http://cloud.localhost:8799')).toBe('http://cloud.localhost:8799');
		expect(() => gatewayOf('http://gateway.example.com')).toThrow('https');
	});
});
