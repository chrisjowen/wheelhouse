import { json } from '@sveltejs/kit';
import { NO_STORE } from '../http';
import { fleetMembersCloud, getRuntime } from '../runtime';
import { localPreviewReviews } from './local';
import type { PreviewReviews, Result } from './preview-reviews';

/** What the `/api/fleet/preview-reviews*` routes share (Request feedback from fleet). */

export const reviewRefuse = (message: string, status: number) =>
	json({ message }, { status, headers: NO_STORE });

/** A route's answer from a store result. */
export const reviewAnswer = <T>(got: Result<T>) =>
	got.ok ? json(got.value, { headers: NO_STORE }) : reviewRefuse(got.message, got.status);

/**
 * The captain's requests for feedback, or why there are none: the Fleet plugin on
 * with its `cloud` capability, which this Mac's pairing gives it.
 */
export async function reviewsOn(): Promise<
	{ ok: true; reviews: PreviewReviews } | { ok: false; response: Response }
> {
	if (!(await fleetMembersCloud()))
		return {
			ok: false,
			response: reviewRefuse('Fleet is off. Turn it on in Settings → Plugins → Fleet.', 404)
		};
	return { ok: true, reviews: localPreviewReviews() };
}

/** Sends Firstmate one note for a task, once per request id. */
export async function noteFirstmate(
	requestId: string,
	text: string,
	taskId: string
): Promise<{ ok: true } | { ok: false; message: string }> {
	const runtime = await getRuntime();
	const messenger = runtime.configured ? runtime.messenger : null;
	if (!messenger) return { ok: false, message: 'Firstmate is not reachable from Wheelhouse yet.' };
	const r = await messenger.send({ requestId, text, taskId });
	if (!r.ok) return { ok: false, message: r.error };
	return r.message.delivery === 'failed'
		? { ok: false, message: r.message.deliveryDetail ?? 'Firstmate did not take the note.' }
		: { ok: true };
}
