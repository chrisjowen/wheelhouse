import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommsLog } from '$lib/server/cloud/comms';

/**
 * /api/fleet/comms, as Fleet → Comms calls it, with the gateway's answers made up. Origin,
 * the session token and captain-only are hooks.server.ts's and agentauth.ts's, tested
 * with them.
 */

let dir: string;
let log: CommsLog;
let state: 'online' | 'connecting' | 'stopped';
let cloud: { ask: ReturnType<typeof vi.fn>; machines: ReturnType<typeof vi.fn> } | null;

vi.mock('$lib/server/runtime', () => ({
	fleetCloud: async () => cloud,
	commsCloud: async () => cloud
}));
vi.mock('$lib/server/cloud/local', () => ({
	localComms: () => ({ log }),
	cloudSettings: () => ({ readStatus: async () => ({ state }) })
}));

const { GET, POST } = await import('./+server');
type Event = Parameters<typeof POST>[0];
const ORIGIN = 'http://127.0.0.1:4310';

const get = (q: string) =>
	GET({ url: new URL(`${ORIGIN}/api/fleet/comms?${q}`) } as unknown as Event) as Promise<Response>;
const post = (body: object) =>
	POST({
		request: new Request(`${ORIGIN}/api/fleet/comms`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	} as unknown as Event) as Promise<Response>;

const event = (cursor: number) => ({
	cursor,
	topic: 'room-1',
	kind: 'post',
	at: cursor,
	actor: null,
	body: { text: 'hi' }
});

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-comms-route-'));
	log = new CommsLog(dir);
	state = 'online';
	cloud = {
		ask: vi.fn(async (method: string, p: string) => ({
			ok: true,
			value: p.endsWith('/snapshot')
				? { cursor: 7, people: [], topics: [], events: [] }
				: { events: [event(99)], cursor: 99, more: false, snapshotRequired: false, method }
		})),
		machines: vi.fn(async () => ({
			ok: true,
			value: {
				machines: [
					{ thisShip: false, owner: { id: 'u-2' } },
					{ thisShip: true, owner: { id: 'u-1' } }
				]
			}
		}))
	};
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('/api/fleet/comms', () => {
	it('is not there while Fleet is off', async () => {
		cloud = null;
		expect((await get('fleet=larkspur')).status).toBe(404);
		expect((await post({ fleet: 'larkspur', text: 'hi' })).status).toBe(404);
	});

	it('answers a snapshot with the captain’s own id and whether the fleet is live here', async () => {
		await log.append('larkspur', [
			{ t: 'reset', cursor: 5 },
			{ t: 'status', state: 'live' }
		]);
		const r = await get('fleet=larkspur');
		expect(await r.json()).toMatchObject({ cursor: 7, me: 'u-1', live: 'live' });
		expect(cloud!.ask).toHaveBeenCalledWith('GET', '/v1/fleets/larkspur/comms/snapshot');
		state = 'connecting';
		expect(await (await get('fleet=larkspur')).json()).toMatchObject({ live: 'retry' });
	});

	it('catches up from the connector’s log while it is live, and from the gateway otherwise', async () => {
		await log.append('larkspur', [
			{ t: 'reset', cursor: 5 },
			{ t: 'event', event: event(6) },
			{ t: 'status', state: 'live' }
		]);
		expect(await (await get('fleet=larkspur&after=5')).json()).toMatchObject({
			events: [event(6)],
			cursor: 6
		});
		expect(cloud!.ask).not.toHaveBeenCalled();
		// Before the log starts: the gateway.
		expect(await (await get('fleet=larkspur&after=2')).json()).toMatchObject({ cursor: 99 });
		expect(cloud!.ask).toHaveBeenLastCalledWith('GET', '/v1/fleets/larkspur/comms?after=2');
		// The connector isn't running: its log may be behind, so the gateway.
		state = 'stopped';
		expect(await (await get('fleet=larkspur&after=5')).json()).toMatchObject({ cursor: 99 });
		expect((await get('fleet=larkspur&after=x')).status).toBe(400);
		expect((await get('fleet=../x')).status).toBe(400);
	});

	it('posts only a message the gateway would take, and nothing else of the body', async () => {
		for (const bad of [
			{ fleet: 'larkspur', text: '  ' },
			{ fleet: 'larkspur', text: 'x'.repeat(4001) },
			{ fleet: 'larkspur', text: 'hi', topic: '../t' },
			{ fleet: 'larkspur', text: 'hi', clientId: 'short' },
			{ fleet: 'Not A Slug', text: 'hi' }
		]) {
			expect((await post(bad)).status, JSON.stringify(bad).slice(0, 60)).toBe(400);
		}
		expect(cloud!.ask).not.toHaveBeenCalled();
		const r = await post({
			fleet: 'larkspur',
			text: ' hello ',
			topic: 't-1',
			answer: true,
			clientId: 'abcdefgh12',
			actor: 'someone else'
		});
		expect(r.status).toBe(200);
		expect(cloud!.ask).toHaveBeenCalledWith('POST', '/v1/fleets/larkspur/comms', {
			text: 'hello',
			topic: 't-1',
			answer: true,
			clientId: 'abcdefgh12'
		});
	});
});
