import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ page: { data: {} as Record<string, unknown> } }));
vi.mock('$app/state', () => state);

const { default: AskFleetReview } = await import('./AskFleetReview.svelte');
const { resetFleetReviews } = await import('$lib/client/fleet-reviews');

let app: ReturnType<typeof mount> | null;
let fetchMock: ReturnType<typeof vi.fn>;

const show = () => {
	app = mount(AskFleetReview, {
		target: document.body,
		props: { taskId: 'fm-a', prUrl: 'https://github.com/o/r/pull/1', open: true }
	});
	flushSync();
};

beforeEach(() => {
	app = null;
	resetFleetReviews();
	fetchMock = vi.fn(
		async () =>
			new Response(
				JSON.stringify({
					fleets: [{ slug: 'larkspur', name: 'Larkspur' }],
					asked: [],
					optIn: null
				}),
				{ status: 200 }
			)
	);
	vi.stubGlobal('fetch', fetchMock);
	document.body.innerHTML = '';
});

afterEach(() => {
	if (app) unmount(app);
	vi.unstubAllGlobals();
});

describe('Ask the fleet to review, under a task’s PR', () => {
	it('asks nothing and shows nothing while Fleet’s comms are off', async () => {
		state.page.data = { fleetComms: false };
		show();
		await Promise.resolve();
		flushSync();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(document.querySelector('[data-testid="fleet-review"]')).toBeNull();
	});

	it('shows the ask while they are on', async () => {
		state.page.data = { fleetComms: true };
		show();
		await vi.waitFor(() =>
			expect(document.querySelector('[data-testid="fleet-review"]')).not.toBeNull()
		);
		expect(fetchMock).toHaveBeenCalledWith('/api/fleet/comms/reviews?task=fm-a', expect.anything());
	});
});
