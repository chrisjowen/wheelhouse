import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FleetsAnswer } from '../../src/lib/server/cloud/fleets';
import { newDeviceKey } from '../../src/lib/server/cloud/protocol';
import type { Axi } from './axi';
import { Bridge, gatewayOf, type BridgeDeps } from './bridge';
import { BridgeStore, DEFAULT_SETTINGS } from './store';

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'fb-bridge-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const T0 = 1_797_000_000_000;
const ok = (value: unknown): FleetsAnswer => ({ ok: true, status: 200, value });

const notification = (state = 'open') => ({
	id: 'ntf_review0001',
	seq: 9,
	kind: 'review',
	title: 'Chris asks for your review',
	body: 'feat(api): rate limits for /v2/orders',
	source: { type: 'ship', member: { id: 'u-chris', name: 'Chris', login: 'chris' } },
	about: { pr: { url: 'https://github.com/acme/api/pull/214', repo: 'acme/api', number: 214 } },
	actions: [{ kind: 'open', label: 'Open PR', href: 'https://github.com/acme/api/pull/214' }],
	at: T0,
	state
});

/** A paired bridge in acme-shipyard, its gateway and Infinitary stood in for. */
async function rig() {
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
	await store.saveSettings({ ...DEFAULT_SETTINGS, fleet: 'acme-shipyard', share: false });
	const calls: { method: string; path: string; body: unknown }[] = [];
	const notes: { words: string; requestId: string }[] = [];
	let handled = false;
	const axi = {
		viewsVersion: async () => ({ ok: true, value: { major: 1, minor: 3 } }),
		note: async (words: string, requestId: string) => {
			notes.push({ words, requestId });
			return { ok: true, value: { event: 'ev-1', recorded: true, listening: 1 } };
		},
		receipts: async () => ({
			ok: true,
			value: {
				receipts: handled ? [{ seq: 2, event: 'ev-1', state: 'handled' }] : [],
				cursor: 2,
				more: false
			}
		})
	};
	const bridge = new Bridge({
		store,
		presence: null,
		fleetDoc: (async () => ({
			outcome: 'ok',
			document: { me: { id: 'u-dana', name: 'Dana', login: 'dana' } }
		})) as unknown as BridgeDeps['fleetDoc'],
		now: () => T0,
		axi: () => axi as unknown as Axi,
		call: async (_g, _d, _k, method, p, body) => {
			calls.push({ method, path: p, body });
			if (p.endsWith('/comms/snapshot'))
				return ok({
					fleet: { id: 'f', slug: 'acme-shipyard', name: 'Acme Shipyard', role: 'member' },
					cursor: 10,
					me: 'u-dana',
					people: [{ id: 'u-dana', name: 'Dana', login: 'dana' }],
					topics: [{ id: 'crew', kind: 'crew_room', title: 'Crew room' }],
					events: []
				});
			if (p.includes('/comms?after=')) return ok({ events: [], cursor: 10, more: false });
			if (p.endsWith('/people'))
				return ok({
					fleet: { slug: 'acme-shipyard', name: 'Acme Shipyard' },
					people: [
						{ id: 'u-dana', name: 'Dana', login: 'dana', online: true },
						{ id: 'u-chris', name: 'Chris', login: 'chris', online: true }
					]
				});
			if (p.includes('/notifications') && method === 'GET')
				return ok({ notifications: [notification()], seq: 9 });
			if (p.endsWith('/state')) return ok({ notification: notification('handed_to_firstmate') });
			return ok({ event: {}, replay: false });
		}
	});
	await bridge.load();
	return { bridge, calls, notes, handle: () => (handled = true) };
}

describe('the Fleet bridge', () => {
	it('hands a notification to the first mate as a note, and marks it handed only once Infinitary says so', async () => {
		const { bridge, calls, notes, handle } = await rig();
		await bridge.tick();
		expect(bridge.notifications().open.map((n) => n.id)).toEqual(['ntf_review0001']);
		expect(bridge.reviews()).toMatchObject([
			{ pr: { number: 214 }, via: 'asked you', by: 'Chris' }
		]);

		const sent = await bridge.sendToFirstMate({ items: [{ notification: 'ntf_review0001' }] });
		expect(sent.results).toMatchObject([{ ok: true, recorded: true, listening: 1 }]);
		expect(notes[0]!.requestId).toBe('wh-notify-ntf_review0001');
		expect(notes[0]!.words).toContain('[fleet acme-shipyard · review] Chris asks for your review');
		expect(notes[0]!.words).toContain('Open PR: https://github.com/acme/api/pull/214');

		// Not handled yet: nothing is marked on the gateway.
		await bridge.tick();
		expect(calls.some((c) => c.path.endsWith('/state'))).toBe(false);

		handle();
		await bridge.tick();
		expect(calls.filter((c) => c.path.endsWith('/state'))).toEqual([
			{
				method: 'POST',
				path: '/v1/fleets/acme-shipyard/notifications/ntf_review0001/state',
				body: { state: 'handed_to_firstmate' }
			}
		]);
		expect(bridge.notifications().open).toHaveLength(0);
	});

	it('tells the fleet where the person meant: the crew room, a question, or some of its people', async () => {
		const { bridge, calls } = await rig();
		await bridge.tick();
		calls.length = 0;
		await bridge.tell({ text: 'Staging restarts at 2pm', clientId: 'c1' });
		await bridge.tell({ text: 'Who owns checkout?', kind: 'question', clientId: 'c2' });
		await bridge.tell({ text: 'Your PR is approved', to: ['chris'], clientId: 'c3' });
		await bridge.tick(); // the read each message starts
		const posts = calls.filter((c) => c.method === 'POST');
		expect(posts.map((c) => c.path)).toEqual([
			'/v1/fleets/acme-shipyard/comms',
			'/v1/fleets/acme-shipyard/comms/questions',
			'/v1/fleets/acme-shipyard/notifications'
		]);
		expect(posts[2]!.body).toMatchObject({
			kind: 'note',
			to: { people: ['chris'] },
			title: 'A note from Dana',
			source: { via: 'manual' }
		});
	});

	it('takes Fleetyard, a team gateway or a local one as the place to pair', () => {
		expect(gatewayOf('')).toBe('https://fleetyard.io');
		expect(gatewayOf('fleetyard')).toBe('https://fleetyard.io');
		expect(gatewayOf('gateway.example.com/pair')).toBe('https://gateway.example.com');
		expect(gatewayOf('http://cloud.localhost:8799')).toBe('http://cloud.localhost:8799');
		expect(() => gatewayOf('http://gateway.example.com')).toThrow('https');
	});
});
