import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventStream, MAX_QUEUED_BYTES } from './sse';
import { openStreams } from './soundings/counters';

const big = (n: number) => `event: fleet\ndata: ${'x'.repeat(n)}\n\n`;

function open() {
	const ac = new AbortController();
	let send: (chunk: string) => void = () => {};
	const stop = vi.fn();
	const res = eventStream(new Request('http://localhost/'), (s) => ((send = s), stop), {
		heartbeatMs: 1000
	});
	return { res, send: (c: string) => send(c), stop, ac };
}

describe('eventStream', () => {
	afterEach(() => vi.useRealTimers());

	it('streams what is sent to a client that reads', async () => {
		const { res, send, stop } = open();
		send('event: a\ndata: 1\n\n');
		const reader = res.body!.getReader();
		const text = new TextDecoder();
		let got = '';
		for (let i = 0; i < 2; i++) got += text.decode((await reader.read()).value);
		expect(got).toBe('retry: 3000\n\nevent: a\ndata: 1\n\n');
		expect(res.headers.get('content-type')).toContain('text/event-stream');
		await reader.cancel();
		expect(stop).toHaveBeenCalledOnce();
	});

	it('errors a client that stops reading, once it is far enough behind, and stops its subscriptions', async () => {
		const before = openStreams();
		const { res, send, stop } = open();
		expect(openStreams()).toBe(before + 1);
		const chunk = big(64 * 1024);
		for (let i = 0; i < 200; i++) send(chunk);
		expect(stop).toHaveBeenCalledOnce();
		expect(openStreams()).toBe(before);
		await expect(res.body!.getReader().read()).rejects.toThrow('stopped reading');
	});

	it('bounds what queues for a stalled client', () => {
		const { send, stop } = open();
		const chunk = big(16 * 1024);
		let sends = 0;
		while (!stop.mock.calls.length && sends < 10_000) {
			send(chunk);
			sends++;
		}
		// It errored as soon as more than the bound was queued, not after everything sent.
		expect(sends * chunk.length).toBeLessThanOrEqual(MAX_QUEUED_BYTES + 2 * chunk.length);
		expect(sends * chunk.length).toBeGreaterThan(MAX_QUEUED_BYTES);
	});

	it('sends the heartbeat through the same bound', () => {
		vi.useFakeTimers();
		const { send, stop } = open();
		const chunk = big(64 * 1024);
		// Just past the bound, with nothing more sent by the route.
		for (let queued = 0; queued <= MAX_QUEUED_BYTES; queued += chunk.length) send(chunk);
		expect(stop).not.toHaveBeenCalled();
		vi.advanceTimersByTime(1000);
		expect(stop).toHaveBeenCalledOnce();
	});

	it('stops its subscriptions once when the request aborts', () => {
		const ac = new AbortController();
		const stop = vi.fn();
		eventStream(new Request('http://localhost/', { signal: ac.signal }), () => stop);
		ac.abort();
		ac.abort();
		expect(stop).toHaveBeenCalledOnce();
	});
});
