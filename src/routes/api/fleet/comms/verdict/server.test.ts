import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/fleet/comms/ask-review and /verdict, as Fleet → Comms and `wheelhouse fleet
 * verdict` call them. Captain-only and the one agent route are agentauth.ts's, tested
 * with it; here: the verdict is the agent's alone, never a page's, and is checked before
 * it goes; asking tells Firstmate through Messenger, or asks nothing when it can't.
 */

const TOPIC = '0b5c6a8e-1d2f-4a3b-9c8d-7e6f5a4b3c2d';
let cloud: object | null;
let messenger: { send: ReturnType<typeof vi.fn> } | null;
const mates = { ask: vi.fn(), verdict: vi.fn() };

vi.mock('$lib/server/runtime', () => ({
	fleetCloud: async () => cloud,
	commsCloud: async () => cloud,
	getRuntime: async () => ({ configured: true, messenger })
}));
vi.mock('$lib/server/cloud/local', () => ({ localMateReviews: () => mates }));

const verdict = await import('./+server');
const askReview = await import('../ask-review/+server');
const ORIGIN = 'http://127.0.0.1:4310';

const post = (
	fn: (e: never) => unknown,
	path: string,
	body: object,
	headers: Record<string, string> = {}
) =>
	fn({
		request: new Request(`${ORIGIN}${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body)
		})
	} as never) as Promise<Response>;
const AGENT = { authorization: `Bearer ${'a'.repeat(48)}` };
const said = { topic: TOPIC, verdict: 'approve', summary: 'Safe to ship.', notes: ['Tested.'] };

beforeEach(() => {
	cloud = {};
	messenger = {
		send: vi.fn(async () => ({ ok: true, created: true, message: { delivery: 'delivered' } }))
	};
	vi.clearAllMocks();
	mates.verdict.mockResolvedValue({
		ok: true,
		fleet: 'larkspur',
		topic: { id: TOPIC },
		event: { cursor: 50 },
		replay: false
	});
	mates.ask.mockResolvedValue({
		ok: true,
		topic: { id: TOPIC },
		event: { cursor: 41 },
		opened: true,
		noted: true
	});
});

describe('POST /api/fleet/comms/verdict', () => {
	it('posts the first mate’s verdict, checked, for the topic it names', async () => {
		const r = await post(verdict.POST, '/api/fleet/comms/verdict', said, AGENT);
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({
			fleet: 'larkspur',
			event: { cursor: 50 },
			replay: false
		});
		expect(mates.verdict).toHaveBeenCalledWith(TOPIC, {
			verdict: 'approve',
			summary: 'Safe to ship.',
			notes: ['Tested.']
		});
	});

	it('is the agent’s alone: a page, even the captain’s, or a relayed request is refused', async () => {
		for (const headers of [
			{},
			{ ...AGENT, origin: ORIGIN },
			{ ...AGENT, 'x-wheelhouse-remote': '1' }
		]) {
			const r = await post(verdict.POST, '/api/fleet/comms/verdict', said, headers);
			expect(r.status, JSON.stringify(headers)).toBe(403);
		}
		expect(mates.verdict).not.toHaveBeenCalled();
	});

	it('refuses a bad verdict or topic before anything goes, and says so while Fleet is off', async () => {
		for (const bad of [
			{ ...said, verdict: 'lgtm' },
			{ ...said, summary: '' },
			{ ...said, topic: 'room' }
		])
			expect((await post(verdict.POST, '/api/fleet/comms/verdict', bad, AGENT)).status).toBe(400);
		cloud = null;
		expect((await post(verdict.POST, '/api/fleet/comms/verdict', said, AGENT)).status).toBe(404);
		expect(mates.verdict).not.toHaveBeenCalled();
	});

	it('passes on why not: no open ask is a conflict', async () => {
		mates.verdict.mockResolvedValueOnce({ ok: false, status: 409, message: 'Not asked' });
		const r = await post(verdict.POST, '/api/fleet/comms/verdict', said, AGENT);
		expect(r.status).toBe(409);
		expect(await r.json()).toMatchObject({ message: 'Not asked' });
	});
});

describe('POST /api/fleet/comms/ask-review', () => {
	it('asks for the captain and tells Firstmate through Messenger', async () => {
		const r = await post(askReview.POST, '/api/fleet/comms/ask-review', {
			fleet: 'larkspur',
			topic: TOPIC
		});
		expect(r.status).toBe(200);
		expect(await r.json()).toEqual({ topic: { id: TOPIC }, event: { cursor: 41 }, opened: true });
		const [fleet, topic, note] = mates.ask.mock.calls[0];
		expect([fleet, topic]).toEqual(['larkspur', TOPIC]);
		expect(await note('fleet-review:x', 'Review it')).toEqual({ ok: true });
		expect(messenger!.send).toHaveBeenCalledWith({
			requestId: 'fleet-review:x',
			text: 'Review it',
			taskId: null
		});
	});

	it('has no way to tell Firstmate while messaging is off, and says a failed note failed', async () => {
		messenger = null;
		await post(askReview.POST, '/api/fleet/comms/ask-review', { fleet: 'larkspur', topic: TOPIC });
		expect(mates.ask.mock.calls[0][2]).toBeNull();
		messenger = {
			send: vi.fn(async () => ({
				ok: true,
				created: true,
				message: { delivery: 'failed', deliveryDetail: 'no inbox' }
			}))
		};
		await post(askReview.POST, '/api/fleet/comms/ask-review', { fleet: 'larkspur', topic: TOPIC });
		expect(await mates.ask.mock.calls[1][2]('id', 'text')).toEqual({
			ok: false,
			error: 'no inbox'
		});
	});

	it('refuses a topic that is no fleet topic id, and a fleet with no name', async () => {
		expect(
			(
				await post(askReview.POST, '/api/fleet/comms/ask-review', {
					fleet: 'larkspur',
					topic: '../x'
				})
			).status
		).toBe(400);
		expect(
			(await post(askReview.POST, '/api/fleet/comms/ask-review', { topic: TOPIC })).status
		).toBe(400);
		expect(mates.ask).not.toHaveBeenCalled();
	});
});
