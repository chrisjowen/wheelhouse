// Reviews between ships, for a ship (protocol.md §6.12, docs/teams.md "Reviews between ships"): the
// calls a member's Wheelhouse makes for its Reviews page, review slide-out and review page, and the
// one its crews make to ask the team for a review. PortalApi checks the signature and that the person
// reaches the team; everything here is for the team's members only, never a company Viewer:
//
//   GET  /v1/portal/teams/<slug>/reviews                      the board: for you first, yours, done
//   POST /v1/portal/teams/<slug>/reviews                      a crew asks for a review, or updates its PR
//   GET  /v1/portal/teams/<slug>/reviews/<id>                 one PR: why it's for you, its must-have steps
//   POST /v1/portal/teams/<slug>/reviews/<id>/take            { mode: "crew" | "myself" }
//   POST /v1/portal/teams/<slug>/reviews/<id>/release         stop reviewing
//   POST /v1/portal/teams/<slug>/reviews/<id>/state           { state: "first_pass" | "approved" | ... }
//   POST /v1/portal/teams/<slug>/reviews/<id>/suggest         { login, note? }: suggest someone else
//   GET  /v1/portal/teams/<slug>/passage                      must-have steps: the company's, then the team's own
//
// Nothing here posts to GitHub: a reviewer's crew drafts its first pass on their own ship, and they
// post it themselves (the recommended answer), then say where they are with `state`.
import type { Entitlements } from './entitlements/service.js';
import { Refused } from './ship-requests.js';
import type { Device, Store, User } from './store.js';
import { evidenceView } from './teams/basics.js';
import type { PersonRef, ReviewItem, Reviews } from './teams/review-board.js';
import { REVIEWS_SCHEMA, checkPr, isReviewMode, isReviewerState, stepScope, type PassageStep, type ReviewRequest } from './teams/reviews.js';
import type { Access, Team } from './teams/teams.js';
import { hrefOf } from './control/portal.js';

export interface ReviewCall {
	device: Device;
	user: User;
	team: Team;
	access: Access;
	method: string;
	/** `reviews` or `passage`, then the review's id and the action on it, when there are. */
	what: 'reviews' | 'passage';
	id?: string;
	action?: 'take' | 'release' | 'state' | 'suggest';
	raw: Buffer;
	ip: string;
}

const iso = (ms: number | null | undefined) => (ms ? new Date(ms).toISOString() : null);
const personJson = (p: PersonRef) => ({ login: p.login, name: p.name });

export const reviewPage = (team: Pick<Team, 'slug'>, id: string) => `/teams/${team.slug}/reviews/${id}`;

export const stepJson = (s: PassageStep) => ({ id: s.id, scope: stepScope(s), label: s.label, check: s.check_name, about: s.about, blocksMerge: s.blocks_merge, position: s.position });

export class ReviewsApi {
	constructor(
		private store: Store,
		private reviews: Reviews,
		private entitlements: Entitlements,
		private origin: string
	) {}

	async handle(c: ReviewCall): Promise<Record<string, unknown>> {
		if (c.access === 'viewer') throw new Refused(403, 'members_only', 'Reviews between ships are for the team’s members.');
		if (!(await this.entitlements.team(c.team, c.user.id)).reviews.on) throw new Refused(403, 'not_entitled', 'Reviews between ships are not switched on for this team.');
		if (c.what === 'passage') {
			if (c.method !== 'GET' || c.id) throw new Refused(405, 'method_not_allowed', 'GET /v1/portal/teams/<slug>/passage.');
			return { schema: REVIEWS_SCHEMA, steps: (await this.reviews.store.steps(c.team.id, c.team.org_id)).map(stepJson) };
		}
		if (!c.id) {
			if (c.method === 'GET') return this.board(c);
			return this.request(c);
		}
		const review = await this.reviews.store.get(c.team.id, c.id);
		if (!review) throw new Refused(404, 'not_found', 'This team has no such review request.');
		if (!c.action) {
			if (c.method !== 'GET') throw new Refused(405, 'method_not_allowed', 'Use GET, or POST to an action: take, release, state or suggest.');
			return this.one(c, review);
		}
		if (c.method !== 'POST') throw new Refused(405, 'method_not_allowed', `POST to …/reviews/<id>/${c.action}.`);
		const body = parse(c.raw);
		if (c.action === 'release') {
			if (!(await this.reviews.store.release(review.id, c.user.id))) throw new Refused(409, 'not_reviewing', 'You aren’t reviewing this PR.');
			await this.audit(c, 'team.review.released', review);
			return this.one(c, review);
		}
		if (review.state !== 'open') throw new Refused(409, 'closed', `This PR is ${review.state}.`);
		if (c.action === 'take') {
			if (review.author_id === c.user.id) throw new Refused(403, 'own_pr', 'This is your own PR: someone else reviews it.');
			const mode = body.mode ?? 'crew';
			if (!isReviewMode(mode)) throw new Refused(400, 'bad_request', 'mode: "crew" (your crew does a first pass and drafts; you post) or "myself".');
			await this.reviews.store.take(review.id, c.user.id, mode);
			await this.audit(c, 'team.review.taken', review, { mode });
			return this.one(c, review);
		}
		if (c.action === 'state') {
			if (!isReviewerState(body.state)) throw new Refused(400, 'bad_request', 'state: reviewing, first_pass, approved or changes_requested.');
			if (!(await this.reviews.store.setState(review.id, c.user.id, body.state))) throw new Refused(409, 'not_reviewing', 'Take the review first.');
			await this.audit(c, 'team.review.state', review, { state: body.state });
			return this.one(c, review);
		}
		// suggest
		const login = typeof body.login === 'string' ? body.login.trim().replace(/^@/, '').toLowerCase() : '';
		const note = typeof body.note === 'string' ? body.note.trim().replace(/\s+/g, ' ').slice(0, 280) : '';
		const result = await suggestReviewer(this.reviews, c.team, review, c.user, login, note);
		if (typeof result === 'object') throw new Refused(result.status, result.code, result.message);
		await this.audit(c, 'team.review.suggested', review, { suggested: result });
		return this.one(c, review);
	}

	private page = (team: Team) => (r: { id: string; type?: string }) => `${this.origin}${hrefOf(team, r)}`;

	private async board(c: ReviewCall) {
		const b = await this.reviews.board(c.team, c.user);
		const item = (i: ReviewItem) => this.itemJson(c, i);
		return {
			schema: REVIEWS_SCHEMA,
			team: { slug: c.team.slug, name: c.team.name },
			counts: { waiting: b.open.length, forYou: b.open.filter((i) => i.you.forYou && !i.you.reviewing).length, reviewing: b.open.filter((i) => i.you.reviewing).length, held: [...b.open, ...b.yours].filter((i) => i.held.length).length },
			open: b.open.map(item),
			yours: b.yours.map(item),
			done: b.done.map(item),
			steps: b.steps.map(stepJson),
			...(b.portal ? { portalUnavailable: b.portal } : {}),
			page: `${this.origin}/teams/${c.team.slug}/reviews`
		};
	}

	private async one(c: ReviewCall, review: ReviewRequest) {
		const fresh = (await this.reviews.store.get(c.team.id, review.id)) ?? review;
		const { item, portal } = await this.reviews.item(c.team, c.user, fresh);
		return { schema: REVIEWS_SCHEMA, review: this.itemJson(c, item), ...(portal ? { portalUnavailable: portal } : {}) };
	}

	/** One PR as the API gives it: everything Wheelhouse's slide-out and review page show. */
	private itemJson(c: ReviewCall, i: ReviewItem) {
		const r = i.review;
		const page = this.page(c.team);
		const rec = (x: { id: string; title: string; type: string }) => ({ ...x, fullPage: page(x) });
		return {
			id: r.id,
			pr: { repo: r.repo, number: r.number, url: r.url, title: r.title, summary: r.summary, state: r.state },
			author: personJson(i.author),
			askedBy: r.writer,
			openedAt: iso(r.opened_at),
			updatedAt: iso(r.updated_at),
			closedAt: iso(r.closed_at),
			touches: i.touched.map((t) => ({ ...t, fullPage: t.recorded ? page(t) : null })),
			forYou: i.you.forYou,
			why: i.you.why.map((w) => ({ kind: w.kind, record: rec(w.record), yours: rec(w.yours), ...(w.via ? { via: w.via } : {}), evidence: w.evidence.map(evidenceView) })),
			mustHave: i.steps.map((s) => ({ scope: s.scope, label: s.label, check: s.check, about: s.about, blocksMerge: s.blocksMerge, state: s.state, ...(s.url ? { url: s.url } : {}), ...(s.detail ? { detail: s.detail } : {}) })),
			held: i.held.length > 0,
			heldBy: i.held.map((s) => s.label),
			checks: r.checks,
			reviewers: i.reviewers.map((x) => ({ ...personJson(x.who), mode: x.mode, state: x.state, since: iso(x.takenAt), you: x.you })),
			suggested: i.suggested.map((s) => ({ ...personJson(s.to), by: personJson(s.by), note: s.note, at: iso(s.at), you: s.to.id === c.user.id })),
			you: {
				author: i.you.author,
				reviewing: i.you.reviewing ?? null,
				suggestedBy: i.you.suggestedBy ? { ...personJson(i.you.suggestedBy.by), note: i.you.suggestedBy.note, at: iso(i.you.suggestedBy.at) } : null
			},
			page: `${this.origin}${reviewPage(c.team, r.id)}`
		};
	}

	/** A crew asks the team to review its PR, or brings its request up to date. */
	private async request(c: ReviewCall) {
		if (c.method !== 'POST') throw new Refused(405, 'method_not_allowed', 'Use GET, or POST to ask for a review.');
		let v: unknown;
		try {
			v = JSON.parse(c.raw.toString('utf8'));
		} catch {
			throw new Refused(400, 'bad_request', 'Expected a JSON object: { writer, pr, touches, checks }.');
		}
		const checked = checkPr(v);
		if ('problems' in checked) throw new Refused(422, 'invalid_review', 'Nothing was asked: fix these and send it again.', { problems: checked.problems });
		const { pr } = checked;
		const before = await this.reviews.store.byPr(c.team.id, pr.repo, pr.number);
		const result = await this.reviews.store.upsert(c.team.id, c.user.id, c.device.id, pr);
		if (result === 'not_yours') throw new Refused(409, 'not_yours', 'Another ship already asked for a review of this PR.');
		if (result.opened) await this.audit(c, 'team.review.requested', result.review, { writer: pr.writer });
		else if (before && before.state !== pr.state) await this.audit(c, 'team.review.pr_state', result.review, { from: before.state, to: pr.state });
		return { ...(await this.one(c, result.review)), opened: result.opened };
	}

	private audit(c: ReviewCall, kind: string, review: ReviewRequest, detail: Record<string, unknown> = {}) {
		return this.store.audit(kind, { userId: c.user.id, deviceId: c.device.id, ip: c.ip, detail: { team: c.team.id, review: review.id, pr: `${review.repo}#${review.number}`, ...detail } });
	}
}

function parse(raw: Buffer): Record<string, unknown> {
	if (!raw.length) return {};
	try {
		const v = JSON.parse(raw.toString('utf8'));
		if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>;
	} catch {
		// refused below
	}
	throw new Refused(400, 'bad_request', 'Expected a JSON object.');
}

/**
 * Suggests a teammate review a PR, by GitHub login: the login of the person suggested, or why not.
 * Fleetyard's Reviews page and the API both come through here.
 */
export async function suggestReviewer(
	reviews: Reviews,
	team: Team,
	review: ReviewRequest,
	by: { id: string },
	login: string,
	note: string
): Promise<string | { status: number; code: string; message: string }> {
	if (review.state !== 'open') return { status: 409, code: 'closed', message: `This PR is ${review.state}.` };
	if (!login) return { status: 400, code: 'bad_request', message: 'Say who: login, their GitHub login.' };
	const member = (await reviews.teams.store.members(team.id)).find((m) => (m.github_login ?? '').toLowerCase() === login);
	if (!member) return { status: 404, code: 'not_a_member', message: `@${login} isn’t on this team.` };
	if (member.user_id === review.author_id) return { status: 409, code: 'own_pr', message: 'That’s the PR’s author: suggest someone else.' };
	if (member.user_id === by.id) return { status: 400, code: 'bad_request', message: 'To review it yourself, take it.' };
	await reviews.store.suggest(review.id, member.user_id, by.id, note);
	return member.github_login ?? login;
}
