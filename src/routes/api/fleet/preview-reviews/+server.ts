import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { MAX_REVIEW_MINUTES } from '$lib/fleetreview';
import { reviewAnswer, reviewRefuse, reviewsOn } from '$lib/server/cloud/preview-reviews-route';
import { reviewContext } from '$lib/server/livereview/scribe';
import { fleetReviewProxy } from '$lib/server/livereview/proxy';
import { noteCopy } from '$lib/server/cloud/review-guard';
import { servedOrigin } from '$lib/server/session';
import { getRuntime } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

const SLUG = /^[a-z0-9][a-z0-9._-]{0,62}$/;

/**
 * Request feedback from fleet (lib/fleetreview.ts; cloud/preview-reviews.ts):
 *
 * - `GET ?task=<id>`: the captain's requests (for one task), newest first. One whose
 *   task has landed is closed on the way.
 * - `POST { fleet, task, reviewers: [user id] | "everyone", minutes, lookOnly, scribe, note }`:
 *   ask people in one of the captain's fleets to review the task's live preview. Fleetyard
 *   keeps it waiting for the captain's passkey: the answer's `confirm` is the page where they
 *   give it. Captain-only, from their own browser session (agentauth.ts; Origin and session
 *   token are checked in hooks.server.ts): a share opens a copy of this computer's preview
 *   to other people.
 */
export const GET: RequestHandler = async ({ url }) => {
	const on = await reviewsOn();
	if (!on.ok) return on.response;
	const task = url.searchParams.get('task');
	const runtime = await getRuntime();
	const tasks = runtime.configured ? runtime.collector.getFleet().tasks : [];
	let reviews = await on.reviews.list();
	for (const r of reviews) {
		if (r.state === 'closed') continue;
		if (tasks.find((t) => t.id === r.task.id)?.status === 'landed')
			await on.reviews.close(r.id, 'landed').catch(() => null);
	}
	reviews = await on.reviews.list();
	return json(
		{ reviews: task ? reviews.filter((r) => r.task.id === task) : reviews },
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async ({ request }) => {
	const on = await reviewsOn();
	if (!on.ok) return on.response;
	const read = await readJson(request, 16 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	if (typeof b.fleet !== 'string' || !SLUG.test(b.fleet))
		return reviewRefuse('Choose one of your fleets.', 400);
	if (typeof b.task !== 'string' || !b.task) return reviewRefuse('Name the task.', 400);
	const found = await reviewContext(b.task);
	if (!found.ok) return reviewRefuse(found.error, found.status);
	const { ctx } = found;
	const reviewers =
		b.reviewers === 'everyone'
			? 'everyone'
			: Array.isArray(b.reviewers)
				? b.reviewers
						.filter((x): x is string => typeof x === 'string' && x.length <= 128)
						.slice(0, 64)
				: [];
	const minutes =
		typeof b.minutes === 'number' && Number.isFinite(b.minutes)
			? Math.min(Math.max(b.minutes, 15), MAX_REVIEW_MINUTES)
			: 24 * 60;
	const back = `${servedOrigin(request)}/tasks/${encodeURIComponent(ctx.task.id)}?tab=preview`;
	// The task's recording copy for the fleet: the one port its reviewers reach.
	const copy = await fleetReviewProxy(ctx.url, ctx.task);
	noteCopy(ctx.task.id);
	if (!copy.ok) return reviewRefuse(copy.error, 409);
	return reviewAnswer(
		await on.reviews.ask({
			fleet: b.fleet,
			task: { id: ctx.task.id, title: ctx.task.title, project: ctx.task.project ?? null },
			preview: ctx.url,
			proxyPort: copy.port,
			note: typeof b.note === 'string' ? b.note.trim() : '',
			reviewers,
			minutes,
			lookOnly: b.lookOnly === true,
			scribe: b.scribe === true,
			back
		})
	);
};
