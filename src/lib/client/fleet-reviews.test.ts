import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fleetReviews, resetFleetReviews } from './fleet-reviews';

/**
 * The reader behind *Ask the fleet to review*: it asks nothing while Fleet's comms are not
 * there, and a failure is "no fleet reviews" with a back-off, never a stream of retries.
 */

const answer = (body: unknown, status = 200) =>
	vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch &
		ReturnType<typeof vi.fn>;
const VIEW = { fleets: [{ slug: 'larkspur', name: 'Larkspur' }], asked: [], optIn: null };

beforeEach(() => {
	resetFleetReviews();
	vi.useFakeTimers();
});
afterEach(() => vi.useRealTimers());

describe('fleetReviews', () => {
	it('asks nothing while Fleet’s comms are not there', async () => {
		const f = answer(VIEW);
		expect(await fleetReviews({ task: 'fm-a' }, false, f)).toBeNull();
		expect(await fleetReviews({ project: 'wheelhouse' }, false, f)).toBeNull();
		expect(f).not.toHaveBeenCalled();
	});

	it('reads the fleets while they are', async () => {
		const f = answer(VIEW);
		expect(await fleetReviews({ task: 'fm-a' }, true, f)).toEqual(VIEW);
		expect(f).toHaveBeenCalledWith('/api/fleet/comms/reviews?task=fm-a', expect.anything());
	});

	it('takes an answer without its lists as no fleet reviews', async () => {
		expect(await fleetReviews({ task: 'fm-a' }, true, answer({}))).toBeNull();
		expect(await fleetReviews({ task: 'fm-a' }, true, answer({ fleets: VIEW.fleets }))).toEqual({
			fleets: VIEW.fleets,
			asked: [],
			optIn: null
		});
	});

	it('backs off after the route is not there, longer each time', async () => {
		const f = answer({ message: 'Fleet is off.' }, 404);
		expect(await fleetReviews({ task: 'fm-a' }, true, f)).toBeNull();
		for (let i = 0; i < 20; i++) await fleetReviews({ task: 'fm-a' }, true, f);
		expect(f).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(5 * 60_000 + 1);
		await fleetReviews({ task: 'fm-a' }, true, f);
		expect(f).toHaveBeenCalledTimes(2);
		vi.advanceTimersByTime(5 * 60_000 + 1);
		await fleetReviews({ task: 'fm-a' }, true, f);
		expect(f).toHaveBeenCalledTimes(2);
	});

	it('backs off when Wheelhouse is not reached', async () => {
		const f = vi.fn(async () => {
			throw new TypeError('offline');
		}) as unknown as typeof fetch;
		expect(await fleetReviews({ task: 'fm-a' }, true, f)).toBeNull();
		await fleetReviews({ task: 'fm-a' }, true, f);
		expect(f).toHaveBeenCalledTimes(1);
	});

	it('keeps asking for other tasks after one Wheelhouse does not have', async () => {
		const f = answer({ message: 'There is no such task here.' }, 404);
		await fleetReviews({ task: 'gone' }, true, f);
		await fleetReviews({ task: 'fm-a' }, true, f);
		expect(f).toHaveBeenCalledTimes(2);
	});
});
