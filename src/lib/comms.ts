/**
 * A fleet's comms (wheelhouse-cloud docs/design.md, "Fleet comms"; protocol.md §6.14 and
 * §6.15): its conversations (the crew room, PRs asked to be reviewed, questions), who is in
 * it and whether each is around, heads down or away, and the events that move them on. Fleet
 * → Comms draws them with Fleetyard's own `<fleet-comms>` element, vendored in the Fleet
 * plugin, so Wheelhouse and fleetyard.io show the same view. People carry no tasks,
 * machines or projects: nothing a member runs reaches comms unless they post it.
 */

export const COMMS_SCHEMA = 'fleetyard-comms.v1';

/** Who did something: a person, or a person's first mate. */
export interface CommsActor {
	id: string;
	name: string;
	login: string | null;
	mate: boolean;
}

/** One thing that happened in a fleet's comms, at its place in the fleet's one order. */
export interface CommsEvent {
	cursor: number;
	topic: string;
	/** `topic.opened`, `topic.state`, `post`, `review.requested`, `review.asked`, … */
	kind: string;
	at: number;
	actor: CommsActor | null;
	body: Record<string, unknown>;
	/** Only on the person's own: the id their post was sent with. */
	clientId?: string;
	/** A post a fleet owner or admin hid: it comes with an empty body. */
	hidden?: boolean;
	/** A post its author deleted: it keeps its place, with an empty body. */
	deleted?: boolean;
}

export type Presence = 'around' | 'heads_down' | 'away';

/** Someone in the fleet: whether they are around, never what they run. */
export interface CommsPerson {
	id: string;
	name: string;
	login: string | null;
	role: string;
	presence: Presence;
	/** One of their own computers is connected. */
	mateAboard: boolean;
}

export interface CommsTopic {
	id: string;
	/** `channel`: a named topic channel any member makes (the crew chat contract, §2). */
	kind: 'crew_room' | 'channel' | 'review' | 'question';
	/** A channel's name, without its `#`. */
	title: string;
	/** What a channel is for; `""` for the rest. */
	purpose: string;
	/** `open`, or `archived` for a channel nobody posts in any more; `merged`, `closed`, `answered`. */
	state: string;
	createdBy: string | null;
	createdAt: number;
	lastCursor: number;
	lastAt: number;
	/** How far the person has read it. */
	read: number;
	unread: boolean;
	/** Messages after `read` the person didn't write (their first mate's count), at most 999. */
	unreadCount: number;
	pr?: Record<string, unknown>;
}

/** Everything to draw a fleet's comms from scratch, and the cursor to carry on from. */
export interface CommsSnapshot {
	schema: string;
	fleet: { id: string; slug: string; name: string; role: string };
	cursor: number;
	people: CommsPerson[];
	topics: CommsTopic[];
	events: CommsEvent[];
	/** The person's own user id, which the element marks "You". */
	me?: string;
}

/** A page of a fleet's events after a cursor, or "start again from a snapshot". */
export interface CommsPage {
	events: CommsEvent[];
	cursor: number;
	more: boolean;
	snapshotRequired: boolean;
}

/**
 * One line of a fleet's comms log, which this Mac's connector keeps as it hears the
 * fleet (`<config>/cloud/comms/<slug>.jsonl`) and Wheelhouse's server passes on to its
 * pages on the `comms` event of `/api/events`:
 *
 * - `reset`: the log starts again here, after a snapshot at `cursor`; nothing before
 *   it can be read from the log.
 * - `event`: an event, in cursor order, each once.
 * - `read`: the person read further into a topic, here or on Fleetyard.
 * - `presence`: who is around, heads down or away now.
 * - `status`: whether the fleet is live on this Mac's connection.
 */
export type CommsRecord =
	| { t: 'reset'; cursor: number }
	| { t: 'event'; event: CommsEvent }
	| { t: 'read'; topic: string; cursor: number }
	| { t: 'presence'; people: CommsPerson[] }
	| { t: 'status'; state: CommsLive };

/** `live`: caught up and hearing each event; `retry`: the connection dropped; `off`: not followed. */
export type CommsLive = 'live' | 'retry' | 'off';

/**
 * A `comms` event on `/api/events`: one record of one fleet's log, or `stale` (the
 * stream may have missed some, after it dropped and came back: catch up from a cursor).
 */
export type CommsStreamEvent = ({ fleet: string } & CommsRecord) | { fleet: '*'; t: 'stale' };

/** A pull request's state on GitHub, as a review topic follows it. */
export type PrState = 'open' | 'merged' | 'closed';

/**
 * One of the captain's PRs put to a fleet for review (cloud/fleet-reviews.ts): by their
 * click on the task's page, or by a project of theirs opted in (`auto`). `topic` is its
 * review topic in the fleet's comms; `state` what Wheelhouse last told the fleet.
 */
export interface FleetReviewAsk {
	fleet: string;
	url: string;
	repo: string;
	number: number;
	title: string;
	topic: string;
	state: PrState;
	task: string | null;
	project: string | null;
	auto: boolean;
	askedAt: number;
}

/**
 * A project's *Ask the fleet to review PRs from this project*: the fleet its new PRs are
 * put to, since when, and the PRs its tasks already had then, which are left alone.
 */
export interface FleetReviewOptIn {
	fleet: string;
	since: number;
	before: string[];
}

/** A fleet the captain can put a PR to: one this Mac is in. */
export interface FleetReviewFleet {
	slug: string;
	name: string;
}

/** `GET /api/fleet/comms/reviews`: where a task's PR or a project stands with the fleets. */
export interface FleetReviewsView {
	/** The fleets this Mac is in (none: no button, no setting). */
	fleets: FleetReviewFleet[];
	/** With `?task=`: the fleets its PR was put to. */
	asked: FleetReviewAsk[];
	/** With `?project=` (or a task's project): the fleet its PRs are put to, or null. */
	optIn: FleetReviewOptIn | null;
}
