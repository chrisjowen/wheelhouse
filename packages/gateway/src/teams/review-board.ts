// A team's reviews as one person sees them (docs/teams.md, "Reviews between ships"): the PRs other
// ships want reviewed, the ones for this person first and why, their own ships' PRs and who is on
// them, and each PR's must-have steps. Fleetyard's Reviews page and the API a member's Wheelhouse
// reads both build from here, so the two never disagree about who a PR is for.
import { personFor } from './basics.js';
import type { TeamRecord } from './record.js';
import {
	ReviewStore,
	doneState,
	heldBy,
	mustHaves,
	whyFor,
	type PassageStep,
	type ReviewMode,
	type ReviewRequest,
	type ReviewerState,
	type StepResult,
	type Why
} from './reviews.js';
import { DocketUnavailable, type Teams } from './service.js';
import type { Member, Team } from './teams.js';

export interface PersonRef {
	id: string;
	login: string | null;
	name: string;
}

export interface ReviewItem {
	review: ReviewRequest;
	author: PersonRef;
	/** What the change touches, by the records the crew named: their titles, or not recorded. */
	touched: { id: string; title: string; type: string; recorded: boolean }[];
	reviewers: { who: PersonRef; you: boolean; mode: ReviewMode; state: ReviewerState; takenAt: number; updatedAt: number }[];
	suggested: { to: PersonRef; by: PersonRef; note: string; at: number }[];
	steps: StepResult[];
	/** Must-have steps that block merges and haven't passed. */
	held: StepResult[];
	/** The person asking. */
	you: {
		author: boolean;
		why: Why[];
		reviewing?: { mode: ReviewMode; state: ReviewerState };
		suggestedBy?: { by: PersonRef; note: string; at: number };
		/** The dev portal says it reaches them, or a teammate asked them, and it's someone else's PR. */
		forYou: boolean;
	};
}

export interface Board {
	/** Other ships' open PRs that still want a review from this person: the ones for them first. */
	open: ReviewItem[];
	/** Their own ships' open PRs. */
	yours: ReviewItem[];
	/** Merged or closed lately, and open ones they have finished reviewing. */
	done: ReviewItem[];
	steps: PassageStep[];
	/** Why "for you" couldn't be worked out, when the team's dev portal couldn't be read. */
	portal?: string;
}

const gone = (id: string): PersonRef => ({ id, login: null, name: 'Someone no longer on the team' });

export class Reviews {
	readonly store: ReviewStore;

	constructor(
		db: ConstructorParameters<typeof ReviewStore>[0],
		readonly teams: Teams,
		now: () => number = Date.now
	) {
		this.store = new ReviewStore(db, now);
	}

	/** The team's dev portal record, or why it can't be read: the board still shows, without "for you". */
	private async record(team: Team): Promise<{ record?: TeamRecord; portal?: string }> {
		try {
			return { record: await this.teams.record(team) };
		} catch (err) {
			if (!(err instanceof DocketUnavailable)) console.error('reviews: reading the dev portal:', (err as Error).message);
			return { portal: err instanceof DocketUnavailable ? err.message : 'The team’s dev portal couldn’t be read, so who each PR is for isn’t known right now.' };
		}
	}

	private async items(team: Team, user: { id: string; github_login: string | null }, reviews: ReviewRequest[]) {
		const [{ record, portal }, members, steps, reviewers, suggestions] = await Promise.all([
			this.record(team),
			this.teams.store.members(team.id),
			this.store.steps(team.id, team.org_id),
			this.store.reviewers(reviews.map((r) => r.id)),
			this.store.suggestions(reviews.map((r) => r.id))
		]);
		const byId = new Map<string, Member>(members.map((m) => [m.user_id, m]));
		const ref = (id: string): PersonRef => {
			const m = byId.get(id);
			return m ? { id, login: m.github_login, name: m.name } : gone(id);
		};
		const person = record ? personFor(record, user.github_login) : undefined;
		const items = reviews.map((review): ReviewItem => {
			const results = mustHaves(steps, review.checks);
			const mine = reviewers.find((r) => r.review_id === review.id && r.user_id === user.id);
			const asked = suggestions.find((s) => s.review_id === review.id && s.user_id === user.id);
			const author = review.author_id === user.id;
			const why = record && !author ? whyFor(record, review, person) : [];
			return {
				review,
				author: ref(review.author_id),
				touched: review.touches.map((id) => {
					const r = record?.get(id);
					return { id, title: r?.title ?? id, type: r?.type ?? id.split('.')[0]!, recorded: !!r };
				}),
				reviewers: reviewers.filter((r) => r.review_id === review.id).map((r) => ({ who: ref(r.user_id), you: r.user_id === user.id, mode: r.mode, state: r.state, takenAt: r.taken_at, updatedAt: r.updated_at })),
				suggested: suggestions.filter((s) => s.review_id === review.id).map((s) => ({ to: ref(s.user_id), by: ref(s.by_id), note: s.note, at: s.at })),
				steps: results,
				held: heldBy(results),
				you: {
					author,
					why,
					...(mine ? { reviewing: { mode: mine.mode, state: mine.state } } : {}),
					...(asked ? { suggestedBy: { by: ref(asked.by_id), note: asked.note, at: asked.at } } : {}),
					forYou: !author && (why.length > 0 || !!asked)
				}
			};
		});
		return { items, steps, portal };
	}

	/** The board for one member: who each PR is for comes from the dev portal, read as this person. */
	async board(team: Team, user: { id: string; github_login: string | null }): Promise<Board> {
		const { items, steps, portal } = await this.items(team, user, await this.store.live(team.id));
		const open = items.filter((i) => i.review.state === 'open');
		const finished = (i: ReviewItem) => !!i.you.reviewing && doneState(i.you.reviewing.state);
		// Reviewing it now, then for you, then everything else; the longest waiting first within each.
		const rank = (i: ReviewItem) => (i.you.reviewing ? 0 : i.you.forYou ? 1 : 2);
		return {
			open: open.filter((i) => !i.you.author && !finished(i)).sort((a, b) => rank(a) - rank(b) || a.review.opened_at - b.review.opened_at),
			yours: open.filter((i) => i.you.author),
			done: items.filter((i) => i.review.state !== 'open' || (!i.you.author && finished(i))).sort((a, b) => (b.review.closed_at ?? b.review.updated_at) - (a.review.closed_at ?? a.review.updated_at)),
			steps,
			...(portal ? { portal } : {})
		};
	}

	/** One PR, as the board shows it to this person. */
	async item(team: Team, user: { id: string; github_login: string | null }, review: ReviewRequest): Promise<{ item: ReviewItem; portal?: string }> {
		const { items, portal } = await this.items(team, user, [review]);
		return { item: items[0]!, ...(portal ? { portal } : {}) };
	}
}
