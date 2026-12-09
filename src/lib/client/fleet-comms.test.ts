import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CommsEvent, CommsStreamEvent } from '$lib/comms';
import { wheelhouseTransport, type CommsMessage } from './fleet-comms';

const event = (cursor: number): CommsEvent => ({
	cursor,
	topic: 'room-1',
	kind: 'post',
	at: cursor,
	actor: { id: 'u-2', name: 'Maya', login: 'maya', mate: false },
	body: { text: `hi ${cursor}` }
});

function setup(answers: Record<string, { status: number; body: unknown }> = {}) {
	const asked: { url: string; init?: RequestInit }[] = [];
	let push: (e: CommsStreamEvent) => void = () => {};
	const notices: string[] = [];
	const stopped = vi.fn();
	const t = wheelhouseTransport({
		slug: 'larkspur',
		token: () => 'tok',
		listen: (fn) => {
			push = fn;
			return stopped;
		},
		notice: (text) => notices.push(text),
		pollMs: 20,
		fetch: (async (url: string, init?: RequestInit) => {
			asked.push({ url, init });
			const a = answers[url.split('?')[0] + (url.includes('after=') ? '?after' : '')] ?? {
				status: 200,
				body: {}
			};
			return new Response(JSON.stringify(a.body), { status: a.status });
		}) as typeof fetch
	});
	return { t, asked, push: (e: CommsStreamEvent) => push(e), notices, stopped };
}

afterEach(() => vi.useRealTimers());

describe('Wheelhouse’s transport for <fleet-comms>', () => {
	it('learns who the captain is from the snapshot, and whether the fleet is live here', async () => {
		const { t, asked } = setup({
			'/api/fleet/comms': { status: 200, body: { cursor: 5, me: 'u-1', live: 'live' } }
		});
		expect(t.me).toBe('');
		await t.snapshot();
		expect(t.me).toBe('u-1');
		expect(asked[0].url).toBe('/api/fleet/comms?fleet=larkspur');
		const heard: CommsMessage[] = [];
		t.subscribe(5, (m) => heard.push(m)).call(null);
		expect(heard).toEqual([{ t: 'status', state: 'live', text: 'Live' }, { t: 'stale' }]);
	});

	it('passes on its own fleet’s comms from the event stream, each event after the cursor once', () => {
		const { t, push, stopped } = setup();
		const heard: CommsMessage[] = [];
		const stop = t.subscribe(10, (m) => heard.push(m));
		heard.length = 0;
		push({ fleet: 'larkspur', t: 'event', event: event(9) });
		push({ fleet: 'larkspur', t: 'event', event: event(11) });
		push({ fleet: 'larkspur', t: 'event', event: event(11) });
		push({ fleet: 'harbour', t: 'event', event: event(12) });
		push({ fleet: 'larkspur', t: 'read', topic: 'room-1', cursor: 11 });
		push({ fleet: 'larkspur', t: 'presence', people: [] });
		push({ fleet: 'larkspur', t: 'reset', cursor: 40 });
		push({ fleet: '*', t: 'stale' });
		expect(heard).toEqual([
			{ t: 'event', event: event(11) },
			{ t: 'read', topic: 'room-1', cursor: 11 },
			{ t: 'presence', people: [] },
			{ t: 'stale' },
			{ t: 'stale' }
		]);
		stop();
		expect(stopped).toHaveBeenCalled();
	});

	it('catches up now and then while the fleet isn’t live here, and stops once it is', async () => {
		const { t, push } = setup();
		const heard: CommsMessage[] = [];
		const stop = t.subscribe(0, (m) => heard.push(m));
		expect(heard[0]).toMatchObject({ t: 'status', state: 'off' });
		await new Promise((r) => setTimeout(r, 70));
		const stale = heard.filter((m) => m.t === 'stale').length;
		expect(stale).toBeGreaterThan(1);
		push({ fleet: 'larkspur', t: 'status', state: 'live' });
		const at = heard.length;
		await new Promise((r) => setTimeout(r, 70));
		expect(heard.slice(at)).toEqual([]);
		stop();
	});

	it('posts as the captain, with the session token, and says why a change did not happen', async () => {
		const { t, asked, notices } = setup({
			'/api/fleet/comms': { status: 200, body: { event: event(3) } },
			'/api/fleet/comms/heads-down': {
				status: 404,
				body: { message: 'Set it on fleetyard.io.' }
			},
			'/api/fleet/comms/read': { status: 409, body: { message: 'That topic is closed.' } }
		});
		expect(await t.post({ text: 'hello', clientId: 'abcdefgh1' })).toEqual({ event: event(3) });
		expect(asked[0].init).toMatchObject({
			method: 'POST',
			headers: { 'x-wheelhouse-session': 'tok' }
		});
		expect(JSON.parse(asked[0].init!.body as string)).toEqual({
			fleet: 'larkspur',
			text: 'hello',
			clientId: 'abcdefgh1'
		});
		expect(await t.headsDown(true)).toBeNull();
		expect(notices).toEqual(['Set it on fleetyard.io.']);
		await expect(t.markRead('room-1', 3)).rejects.toThrow('That topic is closed.');
	});

	it('asks the captain’s first mate to review a PR topic, and says why not', async () => {
		const asked = { ...event(4), kind: 'review.asked' };
		const ok = setup({
			'/api/fleet/comms/ask-review': { status: 200, body: { event: asked, opened: true } }
		});
		expect(await ok.t.askMate('pr-1')).toEqual({ event: asked, opened: true });
		expect(ok.asked[0].init).toMatchObject({ headers: { 'x-wheelhouse-session': 'tok' } });
		expect(JSON.parse(ok.asked[0].init!.body as string)).toEqual({
			fleet: 'larkspur',
			topic: 'pr-1'
		});
		const off = setup({
			'/api/fleet/comms/ask-review': {
				status: 503,
				body: { message: 'Messages to Firstmate are off, so it can’t be asked.' }
			}
		});
		await expect(off.t.askMate('pr-1')).rejects.toThrow('Messages to Firstmate are off');
	});
});
