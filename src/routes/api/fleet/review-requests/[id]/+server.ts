import { json } from '@sveltejs/kit';
import { commsRefuse } from '$lib/server/cloud/comms-route';
import { localReviewRequests } from '$lib/server/cloud/local';
import { firstmateNote, loopFleets } from '$lib/server/cloud/review-loop-route';
import { NO_STORE, readJson } from '$lib/server/http';
import { checkNotes, checkVerdictInput, isRequestId, isVerdict, LIMITS } from '$lib/reviewrequests';
import type { RequestHandler } from './$types';

/**
 * One review request, the captain's clicks (lib/reviewrequests.ts):
 * `{ fleet, action, … }` with `action`
 *
 * - `accept`: take a request asked of you, or of anyone; your first mate gets one note to make
 *   its first pass on the diff. `first-pass`: send that note again.
 * - `decline` (`reason?`): one asked of you by name is closed; one asked of anyone leaves your cards.
 * - `draft` (`verdict?`, `summary`, `notes`): your edits to the first pass, kept on this computer.
 * - `verdict` (`verdict`, `summary`, `notes`, `github?`): send it; posted to GitHub as your PR
 *   review when `github` is true.
 * - `apply` (`task?`): send your first mate to apply a teammate's verdict on your PR.
 * - `applied` (`note?`): the verdict is dealt with, without your first mate.
 * - `close` (`reason?`: `withdrawn`, `merged`, `pr_closed`): withdraw one of yours.
 *
 * Captain-only (agentauth.ts): the first mate answers through `first-pass` and `applied` below.
 */
export const POST: RequestHandler = async ({ params, request }) => {
	if (!isRequestId(params.id)) return commsRefuse('That is not a review request.', 404);
	const id = params.id;
	const read = await readJson(request, 64 * 1024);
	if (!read.ok) return read.response;
	const b = read.body;
	const f = await loopFleets();
	if (!f.ok) return f.response;
	if (typeof b.fleet !== 'string' || !f.fleets.some((x) => x.slug === b.fleet))
		return commsRefuse('Name one of your fleets the review loop is on in.', 400);
	const fleet = b.fleet;
	const loop = localReviewRequests();
	const send = <T extends object>(got: ({ ok: true } & T) | { ok: false; status: number }) => {
		if (!got.ok) return json(got, { status: got.status || 502, headers: NO_STORE });
		return json({ ...got, ok: undefined }, { headers: NO_STORE });
	};

	switch (b.action) {
		case 'accept':
			return send(await loop.accept(fleet, id, await firstmateNote()));
		case 'first-pass': {
			const note = await firstmateNote();
			if (!note) return commsRefuse('Messages to Firstmate are off, so it can’t be asked.', 503);
			const got = await loop.one(fleet, id);
			if (!got.ok) return send(got);
			const r = got.value.request;
			if (!r.reviewing || (r.state !== 'accepted' && r.state !== 'first_pass'))
				return commsRefuse('Only a request you are reviewing gets a first pass.', 409);
			return send({ ok: true, request: r, ...(await loop.sendFirstPass(r, note)) });
		}
		case 'decline': {
			const reason =
				typeof b.reason === 'string' ? b.reason.trim().slice(0, LIMITS.declineReason) : '';
			return send(await loop.decline(fleet, id, reason || null));
		}
		case 'draft': {
			const notes = checkNotes(b.notes);
			if (!notes.ok) return commsRefuse(notes.message, 400);
			const summary = typeof b.summary === 'string' ? b.summary.slice(0, LIMITS.summary) : '';
			const draft = await loop.saveDraft(fleet, id, {
				summary,
				verdict: isVerdict(b.verdict) ? b.verdict : null,
				notes: notes.notes
			});
			return json({ draft }, { headers: NO_STORE });
		}
		case 'verdict': {
			const v = checkVerdictInput(b);
			if (!v.ok) return commsRefuse(v.message, 400);
			return send(await loop.verdict(fleet, id, v.input));
		}
		case 'apply': {
			const task = typeof b.task === 'string' ? b.task.slice(0, 128) : null;
			return send(await loop.apply(fleet, id, task, await firstmateNote()));
		}
		case 'applied': {
			const note = typeof b.note === 'string' ? b.note.trim().slice(0, LIMITS.appliedNote) : '';
			return send(
				await loop.applied(id, { commit: null, note: note || null }, { agent: false, fleet })
			);
		}
		case 'close': {
			const reason =
				b.reason === 'merged' || b.reason === 'pr_closed' ? b.reason : ('withdrawn' as const);
			return send(await loop.close(fleet, id, reason));
		}
		default:
			return commsRefuse(
				'Say accept, first-pass, decline, draft, verdict, apply, applied or close.',
				400
			);
	}
};
