import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setAgentToken } from '$lib/server/agentauth';

/**
 * Fleet → Chat's routes (the crew chat contract, §5), with the gateway's answers made up:
 * scrolling back, channels made, renamed and archived, a message edited or deleted, and the
 * captain's first mate posting. Origin, the session token and captain-only are
 * hooks.server.ts's and agentauth.ts's, tested with them.
 */

let cloud: { ask: ReturnType<typeof vi.fn> } | null;

vi.mock('$lib/server/runtime', () => ({
	fleetCloud: async () => cloud,
	commsCloud: async () => cloud
}));

const history = await import('./history/+server');
const channels = await import('./channels/+server');
const rename = await import('./channels/rename/+server');
const archive = await import('./channels/archive/+server');
const edit = await import('./edit/+server');
const del = await import('./delete/+server');
const mate = await import('./mate/+server');
const ORIGIN = 'http://127.0.0.1:4310';
const TOKEN = 'agent-token-for-tests';

type Handler = (e: never) => unknown;
const post = (fn: Handler, body: object, headers: Record<string, string> = {}) =>
	fn({
		request: new Request(`${ORIGIN}/api/fleet/comms/x`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body)
		})
	} as never) as Promise<Response>;
const sent = () => cloud!.ask.mock.calls.map((c) => [c[0], c[1], c[2]]);

const SNAPSHOT = {
	cursor: 9,
	people: [],
	topics: [
		{ id: 'room-1', kind: 'crew_room', title: 'Crew room', state: 'open' },
		{ id: 'ch-ledger', kind: 'channel', title: 'ledger', state: 'open' },
		{ id: 'ch-old', kind: 'channel', title: 'incidents', state: 'archived' }
	],
	events: []
};

beforeEach(() => {
	setAgentToken(null);
	cloud = {
		ask: vi.fn(async (_method: string, p: string) => ({
			ok: true,
			value: p.endsWith('/snapshot') ? SNAPSHOT : { event: { cursor: 10 }, replay: false }
		}))
	};
});

describe('GET /api/fleet/comms/history', () => {
	const get = (q: string) =>
		history.GET({
			url: new URL(`${ORIGIN}/api/fleet/comms/history?${q}`)
		} as never) as Promise<Response>;

	it('reads back one topic before a cursor, 50 at a time unless asked for fewer', async () => {
		expect((await get('fleet=larkspur&topic=ch-ledger&before=40')).status).toBe(200);
		expect((await get('fleet=larkspur&topic=room-1&limit=500')).status).toBe(200);
		expect(sent()).toEqual([
			['GET', '/v1/fleets/larkspur/comms/history?topic=ch-ledger&before=40&limit=50', undefined],
			['GET', '/v1/fleets/larkspur/comms/history?topic=room-1&limit=100', undefined]
		]);
	});

	it('refuses a topic or cursor the gateway would not take, and is not there while chat is off', async () => {
		expect((await get('fleet=larkspur&topic=../x')).status).toBe(400);
		expect((await get('fleet=larkspur&topic=room-1&before=-1')).status).toBe(400);
		cloud = null;
		expect((await get('fleet=larkspur&topic=room-1')).status).toBe(404);
	});
});

describe('channels', () => {
	it('makes a channel with its name, purpose and client id, and nothing else of the body', async () => {
		const r = await post(channels.POST, {
			fleet: 'larkspur',
			name: ' Fraud ',
			purpose: ' Chargebacks ',
			clientId: 'client-0001',
			by: 'someone-else'
		});
		expect(r.status).toBe(200);
		expect(sent()).toEqual([
			[
				'POST',
				'/v1/fleets/larkspur/comms/channels',
				{ name: 'Fraud', purpose: 'Chargebacks', clientId: 'client-0001' }
			]
		]);
	});

	it('renames and archives a channel, and refuses an empty change', async () => {
		expect((await post(rename.POST, { fleet: 'larkspur', topic: 'ch-ledger' })).status).toBe(400);
		await post(rename.POST, { fleet: 'larkspur', topic: 'ch-ledger', purpose: 'Money in' });
		expect((await post(archive.POST, { fleet: 'larkspur', topic: 'ch-ledger' })).status).toBe(400);
		await post(archive.POST, { fleet: 'larkspur', topic: 'ch-ledger', archived: true });
		expect(sent()).toEqual([
			['POST', '/v1/fleets/larkspur/comms/ch-ledger/rename', { purpose: 'Money in' }],
			['POST', '/v1/fleets/larkspur/comms/ch-ledger/archive', { archived: true }]
		]);
	});

	it('says why the gateway refused, as it said it', async () => {
		cloud!.ask.mockResolvedValueOnce({
			ok: false,
			status: 409,
			code: 'name_taken',
			message: 'An open channel is already called #fraud.',
			manage: null
		});
		const r = await post(channels.POST, { fleet: 'larkspur', name: 'fraud' });
		expect(r.status).toBe(409);
		expect(await r.json()).toMatchObject({ code: 'name_taken' });
	});
});

describe('a message edited or deleted', () => {
	it('sends the cursor and the new text, and never a mate flag from the page', async () => {
		await post(edit.POST, { fleet: 'larkspur', cursor: 12, text: ' fixed ', mate: true });
		await post(del.POST, { fleet: 'larkspur', cursor: 12, mate: true });
		expect(sent()).toEqual([
			['POST', '/v1/fleets/larkspur/comms/edit', { cursor: 12, text: 'fixed' }],
			['POST', '/v1/fleets/larkspur/comms/delete', { cursor: 12 }]
		]);
	});

	it('refuses no cursor, and empty or overlong text', async () => {
		expect((await post(edit.POST, { fleet: 'larkspur', cursor: 'x', text: 'a' })).status).toBe(400);
		expect((await post(edit.POST, { fleet: 'larkspur', cursor: 1, text: ' ' })).status).toBe(400);
		expect(
			(await post(edit.POST, { fleet: 'larkspur', cursor: 1, text: 'a'.repeat(4001) })).status
		).toBe(400);
		expect((await post(del.POST, { fleet: 'larkspur' })).status).toBe(400);
		expect(cloud!.ask).not.toHaveBeenCalled();
	});
});

describe('POST /api/fleet/comms/mate', () => {
	const asAgent = { authorization: `Bearer ${TOKEN}` };

	it('is the agent’s alone: a page never posts as the captain’s first mate', async () => {
		expect((await post(mate.POST, { fleet: 'larkspur', text: 'hi' })).status).toBe(403);
		expect(cloud!.ask).not.toHaveBeenCalled();
	});

	it('posts as the first mate in the Crew room by default, or a channel by name or id', async () => {
		setAgentToken(TOKEN);
		const r = await post(mate.POST, { fleet: 'larkspur', text: 'On it.' }, asAgent);
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({
			fleet: 'larkspur',
			topic: { id: 'room-1', kind: 'crew_room' },
			event: { cursor: 10 }
		});
		await post(mate.POST, { fleet: 'larkspur', channel: '#Ledger', text: 'a' }, asAgent);
		await post(mate.POST, { fleet: 'larkspur', channel: 'ch-ledger', text: 'b' }, asAgent);
		expect(sent().filter(([m]) => m === 'POST')).toEqual([
			['POST', '/v1/fleets/larkspur/comms', { text: 'On it.', mate: true }],
			['POST', '/v1/fleets/larkspur/comms', { text: 'a', mate: true, topic: 'ch-ledger' }],
			['POST', '/v1/fleets/larkspur/comms', { text: 'b', mate: true, topic: 'ch-ledger' }]
		]);
	});

	it('refuses a channel the fleet has no open one of', async () => {
		setAgentToken(TOKEN);
		const r = await post(
			mate.POST,
			{ fleet: 'larkspur', channel: 'incidents', text: 'a' },
			asAgent
		);
		expect(r.status).toBe(404);
		expect(sent().filter(([m]) => m === 'POST')).toEqual([]);
	});
});
