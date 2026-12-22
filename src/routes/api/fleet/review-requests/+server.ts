import { json } from '@sveltejs/kit';
import { commsRefuse, me } from '$lib/server/cloud/comms-route';
import { localReviewRequests } from '$lib/server/cloud/local';
import { loopFleets, prOf, samePr } from '$lib/server/cloud/review-loop-route';
import { NO_STORE, readJson } from '$lib/server/http';
import { currentFleet } from '$lib/server/runtime';
import {
	clientIdFor,
	isOpen,
	LIMITS,
	REVIEW_LOOP_VIEW_SCHEMA,
	type FleetLoop,
	type PrLoopView,
	type ReviewLoopView,
	type ReviewRequest,
	type Teammate
} from '$lib/reviewrequests';
import type { RequestHandler } from './$types';

/**
 * The fleet review loop (lib/reviewrequests.ts; Fleetyard's `…/review-requests`). Not there
 * while Settings → Experimental → Fleet review loop is off (hooks.server.ts), nor while Fleet is.
 *
 * - `GET`: every fleet the loop is on in, with what Fleetyard lists for the captain there (for
 *   them, reviewing, theirs, done, and the counts), and this computer's first-pass drafts.
 * - `GET ?task=<id>`: the task's PR, the teammates the captain can ask in each fleet, and the
 *   requests made for that PR.
 * - `POST { fleet, task, to: "anyone" | <login>, note? }`: *Ask the fleet to review* on the
 *   task's PR, the captain's click. The PR is the task's own, never an address the page sends.
 *   Captain-only (agentauth.ts).
 */
export const GET: RequestHandler = async ({ url }) => {
	const f = await loopFleets();
	if (!f.ok) return f.response;
	const loop = localReviewRequests();
	const local = await loop.local();
	const taskId = url.searchParams.get('task');
	if (taskId) {
		const task = (await currentFleet()).tasks.find((t) => t.id === taskId);
		if (!task) return commsRefuse('There is no such task here.', 404);
		const prUrl = task.pr?.url ?? null;
		const fleets: PrLoopView['fleets'] = [];
		const found: ReviewRequest[] = [];
		for (const fl of f.fleets) {
			const [people, lists, self] = await Promise.all([
				f.cloud.people(fl.slug),
				prUrl ? loop.lists(fl.slug) : null,
				me(f.cloud, fl.slug)
			]);
			const teammates: Teammate[] = people.ok
				? people.value.people
						.filter((p) => p.id !== self)
						.map((p) => ({ id: p.id, name: p.name, login: p.login, online: p.online }))
				: [];
			fleets.push({ ...fl, teammates });
			if (prUrl && lists?.ok)
				for (const r of [...lists.value.yours, ...lists.value.done])
					if (r.yours && samePr(r.pr.url, prUrl) && !found.some((x) => x.id === r.id))
						found.push(r);
		}
		found.sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.updatedAt - a.updatedAt);
		return json(
			{
				schema: REVIEW_LOOP_VIEW_SCHEMA,
				pr: task.pr,
				fleets,
				requests: found,
				asks: local.asks.filter((a) => found.some((r) => r.id === a.request))
			} satisfies PrLoopView,
			{ headers: NO_STORE }
		);
	}
	const fleets: FleetLoop[] = await Promise.all(
		f.fleets.map(async (fl) => {
			const got = await loop.lists(fl.slug);
			return got.ok
				? { ...fl, lists: got.value, problem: null }
				: { ...fl, lists: null, problem: got.message };
		})
	);
	return json({ schema: REVIEW_LOOP_VIEW_SCHEMA, fleets, ...local } satisfies ReviewLoopView, {
		headers: NO_STORE
	});
};

const LOGIN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, 4096);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await loopFleets();
	if (!f.ok) return f.response;
	if (typeof b.fleet !== 'string' || !f.fleets.some((x) => x.slug === b.fleet))
		return commsRefuse('Name one of your fleets the review loop is on in.', 400);
	if (typeof b.task !== 'string') return commsRefuse('Name the task whose PR to ask about.', 400);
	const to =
		b.to === 'anyone'
			? ({ anyone: true } as const)
			: typeof b.to === 'string' && LOGIN.test(b.to)
				? { person: b.to }
				: null;
	if (!to) return commsRefuse('Ask a teammate by name, or anyone in the fleet.', 400);
	const note = typeof b.note === 'string' ? b.note.trim() : '';
	if (note.length > LIMITS.note)
		return commsRefuse(`A note is at most ${LIMITS.note} characters.`, 400);
	const task = (await currentFleet()).tasks.find((t) => t.id === b.task);
	if (!task) return commsRefuse('There is no such task here.', 404);
	const pr = await prOf(task);
	if (!pr.ok) return commsRefuse(pr.message, 422);
	const got = await localReviewRequests().ask(b.fleet, {
		pr: pr.pr,
		to,
		note: note || null,
		clientId: clientIdFor('rrq', `${task.id.slice(0, 32)}-${Date.now().toString(36)}`)
	});
	return got.ok
		? json({ request: got.value.request, replay: got.value.replay }, { headers: NO_STORE })
		: json(got, { status: got.status || 502, headers: NO_STORE });
};
