import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/fleet/comms/reviews and …/project, as the task page and the passage page call them.
 * Captain-only is agentauth.ts's, tested with it; here: only a fleet this Mac is in, only a
 * task or project Wheelhouse has, and the PR is always the task's own.
 */

let cloud: object | null;
const reviews = {
	ask: vi.fn(),
	askedFor: vi.fn(async () => []),
	optIn: vi.fn(async () => null),
	setOptIn: vi.fn(async (_p: string, fleet: string | null) =>
		fleet ? { fleet, since: 1, before: [] } : null
	)
};
const TASK = {
	id: 'fm-a',
	projectId: 'wheelhouse',
	pr: { url: 'https://github.com/o/r/pull/1', number: 1 }
};

vi.mock('$lib/server/runtime', () => ({
	fleetCloud: async () => cloud,
	commsCloud: async () => cloud,
	currentFleets: async () => ({
		list: {
			fleets: [
				{ slug: 'larkspur', name: 'Larkspur', thisShip: true },
				{ slug: 'elsewhere', name: 'Elsewhere', thisShip: false }
			]
		}
	}),
	currentFleet: async () => ({
		projects: [{ id: 'wheelhouse' }],
		tasks: [TASK, { id: 'fm-b', projectId: 'wheelhouse', pr: null }]
	})
}));
vi.mock('$lib/server/cloud/local', () => ({ localFleetReviews: () => reviews }));

const route = await import('./+server');
const project = await import('./project/+server');
const ORIGIN = 'http://127.0.0.1:4310';

const post = (fn: (e: never) => unknown, path: string, body: object) =>
	fn({
		request: new Request(`${ORIGIN}${path}`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		})
	} as never) as Promise<Response>;
const get = (q: string) =>
	route.GET({
		url: new URL(`${ORIGIN}/api/fleet/comms/reviews?${q}`)
	} as never) as Promise<Response>;

beforeEach(() => {
	cloud = {};
	vi.clearAllMocks();
	reviews.ask.mockResolvedValue({
		ok: true,
		asked: { fleet: 'larkspur', topic: 't-1' },
		opened: true
	});
});

describe('POST /api/fleet/comms/reviews', () => {
	it("puts the task's own PR to the fleet, whatever address the page sends", async () => {
		const r = await post(route.POST, '/api/fleet/comms/reviews', {
			fleet: 'larkspur',
			task: 'fm-a',
			url: 'https://github.com/someone/else/pull/9'
		});
		expect(r.status).toBe(200);
		expect(await r.json()).toMatchObject({ opened: true, asked: { topic: 't-1' } });
		expect(reviews.ask).toHaveBeenCalledWith('larkspur', TASK);
	});

	it('refuses a fleet this Mac is not in', async () => {
		const r = await post(route.POST, '/api/fleet/comms/reviews', {
			fleet: 'elsewhere',
			task: 'fm-a'
		});
		expect(r.status).toBe(400);
		expect(reviews.ask).not.toHaveBeenCalled();
	});

	it('refuses a task Wheelhouse does not have', async () => {
		const r = await post(route.POST, '/api/fleet/comms/reviews', {
			fleet: 'larkspur',
			task: 'nope'
		});
		expect(r.status).toBe(404);
		expect(reviews.ask).not.toHaveBeenCalled();
	});

	it("passes on the ask's refusal", async () => {
		reviews.ask.mockResolvedValueOnce({ ok: false, status: 409, message: 'Someone else asked.' });
		const r = await post(route.POST, '/api/fleet/comms/reviews', {
			fleet: 'larkspur',
			task: 'fm-a'
		});
		expect(r.status).toBe(409);
		expect((await r.json()).message).toBe('Someone else asked.');
	});

	it('is not there while Fleet is off', async () => {
		cloud = null;
		expect(
			(await post(route.POST, '/api/fleet/comms/reviews', { fleet: 'larkspur', task: 'fm-a' }))
				.status
		).toBe(404);
		expect((await get('task=fm-a')).status).toBe(404);
	});
});

describe('GET /api/fleet/comms/reviews', () => {
	it("gives this Mac's fleets, what the task's PR was put to and its project's setting", async () => {
		const r = await get('task=fm-a');
		expect(await r.json()).toEqual({
			fleets: [{ slug: 'larkspur', name: 'Larkspur' }],
			asked: [],
			optIn: null
		});
		expect(reviews.optIn).toHaveBeenCalledWith('wheelhouse');
	});

	it('refuses an unknown task and a bare ask', async () => {
		expect((await get('task=nope')).status).toBe(404);
		expect((await get('')).status).toBe(400);
	});
});

describe('POST /api/fleet/comms/reviews/project', () => {
	it("turns a project on for one of this Mac's fleets, keeping the PRs it has", async () => {
		const r = await post(project.POST, '/api/fleet/comms/reviews/project', {
			project: 'wheelhouse',
			fleet: 'larkspur'
		});
		expect(r.status).toBe(200);
		expect(reviews.setOptIn).toHaveBeenCalledWith('wheelhouse', 'larkspur', [TASK.pr.url]);
	});

	it('turns it off', async () => {
		const r = await post(project.POST, '/api/fleet/comms/reviews/project', {
			project: 'wheelhouse',
			fleet: null
		});
		expect(await r.json()).toEqual({ optIn: null });
	});

	it('refuses an unknown project and a fleet this Mac is not in', async () => {
		expect(
			(
				await post(project.POST, '/api/fleet/comms/reviews/project', {
					project: 'nope',
					fleet: 'larkspur'
				})
			).status
		).toBe(404);
		expect(
			(
				await post(project.POST, '/api/fleet/comms/reviews/project', {
					project: 'wheelhouse',
					fleet: 'elsewhere'
				})
			).status
		).toBe(400);
		expect(
			(await post(project.POST, '/api/fleet/comms/reviews/project', { project: 'wheelhouse' }))
				.status
		).toBe(400);
		expect(reviews.setOptIn).not.toHaveBeenCalled();
	});
});
