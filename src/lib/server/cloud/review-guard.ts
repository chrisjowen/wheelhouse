import { createHmac, timingSafeEqual } from 'node:crypto';
import {
	grantRefusal,
	PROOF_HEADER,
	REVIEW_HEADER,
	REVIEW_ID,
	REVIEWER_HEADER,
	REVIEWER_NAME_HEADER,
	reviewPath,
	type ReviewGrant
} from '../../fleetreview';
import {
	closeFleetReviewProxy,
	fleetReviewProxy,
	reviewProxyPorts,
	setFleetAway
} from '../livereview/proxy';
import { SESSION_HEADER, sessionToken } from '../session';
import { localPreviewReviews } from './preview-reviews-route';
import { viaRelay } from './remote';

/**
 * Wheelhouse's own check on a fleet member's review relay session
 * (lib/fleetreview.ts), behind the connector's: a request that came through the
 * relay with the review and the reviewer the connector stamped is one of theirs,
 * never the captain's. It reaches only what `reviewPath` allows for an open
 * review that names that reviewer; its writes carry the Origin Wheelhouse served
 * and a token of its own for that review and reviewer, never the captain's
 * session token; and the pages it loads get none of the captain's data.
 */

export interface FleetReviewer {
	review: string;
	reviewer: { id: string; name: string };
	/** The gateway's proof that this reviewer was here, which Fleetyard wants with their verdict. */
	proof: string;
}

/** The review and reviewer a relayed request carries, as the connector stamped them. */
export function reviewRequest(request: Request): FleetReviewer | null {
	const review = request.headers.get(REVIEW_HEADER);
	if (review === null) return null;
	const id = request.headers.get(REVIEWER_HEADER) ?? '';
	let name = request.headers.get(REVIEWER_NAME_HEADER) ?? '';
	try {
		name = decodeURIComponent(name);
	} catch {
		// kept as it came
	}
	return {
		review,
		reviewer: { id, name: name.replace(/\s+/g, ' ').trim().slice(0, 80) },
		proof: (request.headers.get(PROOF_HEADER) ?? '').slice(0, 200)
	};
}

/** The token a reviewer's panel echoes on its writes: one for each review and reviewer. */
export function reviewToken(r: FleetReviewer): string {
	return createHmac('sha256', sessionToken())
		.update(`wheelhouse-fleet-review\n${r.review}\n${r.reviewer.id}`)
		.digest('base64url');
}

function tokenMatches(given: string | null, want: string): boolean {
	if (!given) return false;
	const a = Buffer.from(given);
	const b = Buffer.from(want);
	return a.length === b.length && timingSafeEqual(a, b);
}

/** Where each open review's reviewers go back to (the review on Fleetyard), for the recorder. */
const away = new Map<string, string | null>();
setFleetAway((id) => away.get(id) ?? null);
/** The tasks whose fleet copy this process started. */
const copies = new Set<string>();
/** A fleet copy was started for a task (asking the fleet): closed with its last review. */
export const noteCopy = (task: string) => void copies.add(task);

/**
 * The open reviews' grants, with their recording copies' ports. Each open review's
 * task has its copy running (back on the port Fleetyard's grant names, after a
 * restart), and a copy no open or waiting review needs is closed: the connector asks
 * for this every second or so, so a stop or an end closes the copy at once.
 */
export async function reviewGrants(): Promise<ReviewGrant[]> {
	const reviews = await localPreviewReviews().list();
	const now = Date.now();
	const wanted = new Set<string>();
	away.clear();
	for (const r of reviews) {
		const live = r.state === 'pending' || (r.state === 'open' && Date.parse(r.expiresAt) > now);
		if (!live) continue;
		away.set(r.id, r.url);
		wanted.add(r.task.id);
		if (!reviewProxyPorts(r.task.id).length) {
			copies.add(r.task.id);
			await fleetReviewProxy(r.preview, r.task, r.proxyPort);
		}
	}
	for (const task of [...copies]) {
		if (wanted.has(task)) continue;
		copies.delete(task);
		await closeFleetReviewProxy(task);
	}
	return localPreviewReviews().grants((r) => reviewProxyPorts(r.task.id));
}

/**
 * Why a review relay session's request is refused, or null when it may go on.
 * A review header on a request that did not come through the relay is refused
 * too: nothing but the connector sets it.
 */
export async function refuseReview(
	request: Request,
	url: URL,
	r: FleetReviewer,
	served: string
): Promise<string | null> {
	if (!viaRelay(request)) return 'That header is the connector’s.';
	if (!REVIEW_ID.test(r.review) || !r.reviewer.id) return 'This is not a review.';
	const grant = (await reviewGrants()).find((g) => g.id === r.review);
	const refused = grantRefusal(grant, r.reviewer.id);
	if (refused || !grant) return refused;
	const method = request.method.toUpperCase();
	const path = reviewPath(grant, { kind: 'app' }, method, url.pathname + url.search);
	if (path) return path;
	if (method !== 'GET' && method !== 'HEAD') {
		if (request.headers.get('origin') !== served)
			return 'Requests that change anything must come from this review’s own page.';
		if (!tokenMatches(request.headers.get(SESSION_HEADER), reviewToken(r)))
			return 'This request lacks the review’s token. Reload the page and try again.';
	}
	return null;
}
