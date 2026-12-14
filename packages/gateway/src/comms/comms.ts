// Fleet comms (docs/design.md, "Fleet comms"): who is in a fleet and what happens between them, read and
// posted by its people from Wheelhouse (protocol.md §6.14) or on Fleetyard. Only a fleet's members, on a
// plan with `fleet_chat`, read it; nothing a member runs reaches it unless they post it. This is what
// both the signed API and Fleetyard's page answer from, so they say the same thing.
import type { Entitlements } from '../entitlements/service.js';
import type { Organization, OrgRole } from '../store.js';
import { Refused } from '../ship-requests.js';
import type { Fleets, Person } from '../teams/fleets.js';
import { DocketError } from '../teams/docket.js';
import { checkFacts, looksSecret, type Fact } from '../teams/facts.js';
import { ontologyOf } from '../teams/ontology.js';
import { DocketUnavailable, type Filed } from '../teams/service.js';
import type { Team } from '../teams/teams.js';
import { checkPr, PR_STATES, ReviewStore, type PrState, type ReviewerState, type ReviewRequest } from '../teams/reviews.js';
import { CommsBus, PgCommsBus } from './bus.js';
import { Presence, type PresenceWord } from './presence.js';
import { CommsRetention } from './retention.js';
import { Bad, checkShipEvent, currentTasks, MAX_SHIP_EVENTS, ShipEventLimit, type CurrentTask } from './ship-events.js';
import { CommsStore, TooLarge, type CommsEvent, type Topic } from './store.js';

export const COMMS_SCHEMA = 'fleetyard-comms.v1';
/** A catch-up's events, by default and at most. */
export const SINCE_LIMIT = 200;
/** A snapshot's latest events: of each topic, and of the crew room. */
export const PER_TOPIC = 50;
export const CREW_ROOM = 100;
/** A snapshot's latest ships' events. */
export const SHIPS = 100;
/** The ships' events members' current tasks are folded from, at most. */
const TASK_EVENTS = 2000;
/** A message's text, at most. */
export const MAX_TEXT = 4000;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const UUID = /^[0-9a-f-]{36}$/;
/** Who a review request made from comms says asked for it (team_reviews.writer). */
export const REVIEW_WRITER = 'wheelhouse (fleet comms)';
/** A PR's added and removed lines and changed files, at most, as a request gives them. */
const MAX_COUNT = 10_000_000;
/** What a first mate makes of a PR it was asked to review. */
export const VERDICTS = ['approve', 'comments', 'changes'] as const;
export type Verdict = (typeof VERDICTS)[number];
/** Where a verdict leaves its member on the PR's review request (team_reviewers). */
const REVIEWER_STATE: Record<Verdict, ReviewerState> = { approve: 'approved', comments: 'first_pass', changes: 'changes_requested' };
/** A verdict's summary, its notes, and each note, at most. */
const MAX_SUMMARY = 300;
const MAX_NOTES = 5;
const MAX_NOTE = 400;
/** A question, at most: it is the title of the fact its answer is saved as. */
export const MAX_QUESTION = 200;
/** Who Fleetyard says filed an answer saved from comms (facts.ts, relayStamp), beside the person who saved it. */
export const KNOWLEDGE_WRITER = 'fleetyard (fleet comms)';
/** The Docket types an answer is saved as: the seed ontology's `faq`, or a `doc` in a team's own ontology without one. */
const KNOWLEDGE_TYPES = ['faq', 'doc'] as const;

type Fleet = Organization & { role: OrgRole };

/**
 * Someone in the fleet as comms shows them: who, and whether they are around, never what they or their
 * machines run. `mateAboard` is whether their first mate's computer is connected.
 */
export interface CommsPerson {
	id: string;
	name: string;
	login: string | null;
	role: OrgRole;
	presence: PresenceWord;
	mateAboard: boolean;
}

export class Comms {
	readonly store: CommsStore;
	/** How long each fleet's comms are kept, which the sweep follows. */
	readonly retention: CommsRetention;
	/** What each fleet's open sockets hear (src/comms/live.ts, wire.ts): between replicas on Postgres, in memory on PGlite. */
	readonly bus: CommsBus;
	readonly presence: Presence;
	/** The review requests a fleet's review topics are backed by, in its home team (docs/teams.md, "Reviews between ships"). */
	readonly reviews: ReviewStore;
	/** Files checked facts into a team's Docket (Teams.file); without it, nothing is saved as knowledge. */
	docket?: { file(team: Team, person: string, writer: string, facts: Fact[]): Promise<Filed> };
	/** Fleetyard's own address, for the link back to a question its saved answer carries as evidence. */
	origin = '';
	/** How many events each ship has sent lately (docs/events.md, "Ships sending events"). */
	readonly shipLimit = new ShipEventLimit();
	/** Told of each event once it has committed, after the live bus: fleet notifications (src/notify/notifications.ts). */
	onEvent?: (e: CommsEvent) => void;

	constructor(
		db: CommsStore['db'],
		private fleets: Fleets,
		private entitlements: Entitlements,
		now: () => number = Date.now,
		/** Whether a device is connected to the gateway now; none is, without one. */
		connected: (deviceId: string) => boolean = () => false
	) {
		this.store = new CommsStore(db, now);
		this.retention = new CommsRetention(db, now);
		this.bus = db.listen ? new PgCommsBus(db as typeof db & Required<Pick<typeof db, 'listen'>>, this.store) : new CommsBus();
		this.reviews = new ReviewStore(db, now);
		this.reviews.onPr = (review) => this.mirror(review);
		this.store.onEvent = (event) => {
			this.bus.publish(event.org_id, { t: 'event', event });
			this.onEvent?.(event);
		};
		this.store.onRead = (orgId, user, topic, cursor) => this.bus.publish(orgId, { t: 'read', user, topic, cursor });
		this.presence = new Presence(async (orgId) => {
			// Their own computers only: a cloud machine of theirs being up doesn't make them around.
			const rows = await db.query<{ id: string; user_id: string }>(
				`select d.id, d.user_id from devices d join org_members m on m.user_id = d.user_id and m.org_id = $1
				 where d.revoked_at is null and not exists (select 1 from hosted_machines h where h.device_id = d.id)`,
				[orgId]
			);
			return new Set(rows.filter((r) => connected(r.id)).map((r) => r.user_id));
		}, now);
		this.presence.onChange = (userId) => void this.presenceChanged(userId);
	}

	/** Tells each fleet of this person's that anyone is listening to that their presence may have changed. */
	async presenceChanged(userId: string): Promise<void> {
		try {
			const orgs = await this.store.db.query<{ org_id: string }>('select org_id from org_members where user_id = $1', [userId]);
			for (const { org_id } of orgs) if (this.bus.heard(org_id)) this.bus.publish(org_id, { t: 'presence' });
		} catch (err) {
			console.error('comms: presence:', (err as Error).message);
		}
	}

	/** A device came online or went offline: its owner may be around or away now. */
	async deviceStatus(deviceId: string): Promise<void> {
		const row = (await this.store.db.query<{ user_id: string }>('select user_id from devices where id = $1', [deviceId]))[0];
		if (row) await this.presenceChanged(row.user_id);
	}

	/** The fleet's people, as comms shows them. */
	async people(fleet: Fleet): Promise<CommsPerson[]> {
		const people = await this.fleets.people(fleet.id);
		const presence = await this.presence.of(fleet.id, people.map((p) => p.user_id));
		return people.map((p) => ({ ...this.personView(p), ...presence.get(p.user_id)! }));
	}

	/** Turns Heads down on or off for this person, everywhere: the fleet sees them as busy. */
	async headsDown(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		if (typeof b.on !== 'boolean') throw new Refused(400, 'bad_request', 'on is true or false.');
		this.presence.setHeadsDown(userId, b.on);
		return { schema: COMMS_SCHEMA, headsDown: this.presence.isHeadsDown(userId), people: await this.people(fleet) };
	}

	/**
	 * Why this person can't use the fleet's comms, or null when they can: only an organisation fleet's
	 * people talk to each other, on a plan with `fleet_chat` (its home team's setting, where it has one).
	 */
	async off(fleet: Fleet, userId: string): Promise<string | null> {
		if (fleet.kind !== 'company') return 'A personal fleet has nobody else to talk to.';
		const home = await this.fleets.homeTeam(fleet.id);
		const ents = home ? await this.entitlements.team(home, userId) : await this.entitlements.of(fleet.id, { userId });
		return ents.fleet_chat.on ? null : `Fleet chat is off for ${fleet.name}.`;
	}

	/** Refuses with 403 `not_entitled` unless this person can use the fleet's comms. */
	async gate(fleet: Fleet, userId: string): Promise<void> {
		const why = await this.off(fleet, userId);
		if (why) throw new Refused(403, 'not_entitled', why);
	}

	private personView = (p: Person) => ({ id: p.user_id, name: p.name, login: p.github_login, role: p.role });

	/** An event as readers see it; its client id only to the person who sent it; a hidden post without its text. */
	eventView(e: CommsEvent, me: string) {
		return {
			cursor: e.cursor,
			topic: e.topic_id,
			kind: e.kind,
			at: e.at,
			actor: e.actor_user ? { id: e.actor_user, name: e.actor_name ?? 'Someone', login: e.actor_login, mate: e.actor_mate } : null,
			body: e.hidden_at ? {} : e.body,
			...(e.hidden_at ? { hidden: true } : {}),
			...(e.actor_user === me && e.client_id ? { clientId: e.client_id } : {})
		};
	}

	topicView(t: Topic, read: number, pr?: Record<string, unknown>) {
		return {
			id: t.id,
			kind: t.kind,
			title: t.title,
			state: t.state,
			createdBy: t.created_by,
			createdAt: t.created_at,
			lastCursor: t.last_cursor,
			lastAt: t.last_at,
			read,
			unread: t.last_cursor > read,
			...(pr ? { pr } : {})
		};
	}

	/**
	 * Everything to draw the fleet's comms from scratch: its people and whether each is around, its topics (the crew room first,
	 * then the latest active) with how far this person has read each, each topic's latest events and the
	 * crew room's, and the cursor to catch up from. The ships topic is kept apart, as `ships`, its latest
	 * events, so a reader that knows nothing of them draws comms as before.
	 */
	async snapshot(fleet: Fleet, userId: string) {
		const room = await this.store.crewRoom(fleet.id);
		const cursor = await this.store.cursor(fleet.id);
		const [people, topics, events, reads, prs, ships] = await Promise.all([
			this.people(fleet),
			this.store.topics(fleet.id),
			this.store.latest(fleet.id, PER_TOPIC, CREW_ROOM),
			this.store.reads(fleet.id, userId),
			this.store.prs(fleet.id),
			this.store.shipEvents(fleet.id, SHIPS)
		]);
		const ordered = [room, ...topics.filter((t) => t.id !== room.id && t.kind !== 'ships')];
		return {
			schema: COMMS_SCHEMA,
			fleet: { id: fleet.id, slug: fleet.slug, name: fleet.name, role: fleet.role },
			cursor,
			people,
			topics: ordered.map((t) => this.topicView(t, reads.get(t.id) ?? 0, prs.get(t.id))),
			events: events.map((e) => this.eventView(e, userId)),
			ships: ships.map((e) => this.eventView(e, userId))
		};
	}

	/**
	 * The fleet's events after `after`, oldest first: `{ events, cursor, snapshotRequired }`. A reader with
	 * no cursor, one from the future, or one behind what the retention sweep dropped starts again from a
	 * snapshot instead.
	 */
	async since(fleet: Fleet, userId: string, after: number | undefined, limit = SINCE_LIMIT) {
		await this.store.crewRoom(fleet.id);
		const [current, swept] = await Promise.all([this.store.cursor(fleet.id), this.store.swept(fleet.id)]);
		const reset = after === undefined || !Number.isSafeInteger(after) || after < 0 || after > current || after < swept;
		const rows = reset ? [] : await this.store.since(fleet.id, after, Math.min(Math.max(1, limit), SINCE_LIMIT));
		return {
			schema: COMMS_SCHEMA,
			events: rows.map((e) => this.eventView(e, userId)),
			cursor: rows.at(-1)?.cursor ?? (reset ? current : after),
			more: rows.length > 0 && rows.at(-1)!.cursor < current,
			snapshotRequired: reset
		};
	}

	/**
	 * A message from this person: in the crew room, or in another open topic of the fleet's (on a
	 * question, `answer` marks it an answer). Their topic is read up to it. A retry with the same
	 * `clientId` answers the first, posting nothing.
	 */
	async post(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		const text = typeof b.text === 'string' ? b.text.trim() : '';
		if (!text) throw new Refused(400, 'bad_request', 'Write something to post.');
		if (text.length > MAX_TEXT) throw new Refused(400, 'bad_request', `A message is at most ${MAX_TEXT} characters.`);
		if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId))) throw new Refused(400, 'bad_request', 'clientId is 8 to 64 letters, digits, dashes or underscores.');
		if (b.answer !== undefined && typeof b.answer !== 'boolean') throw new Refused(400, 'bad_request', 'answer is true or false.');
		let topic: Topic | undefined;
		if (b.topic === undefined || b.topic === null) topic = await this.store.crewRoom(fleet.id);
		else if (typeof b.topic === 'string' && UUID.test(b.topic)) topic = await this.store.topic(fleet.id, b.topic);
		if (!topic) throw new Refused(404, 'not_found', 'There is no such topic in this fleet.');
		if (topic.state !== 'open') throw new Refused(409, 'closed', 'That topic is closed: post in the crew room instead.');
		if (b.answer && topic.kind !== 'question') throw new Refused(400, 'bad_request', 'Only a question has answers.');
		let done;
		try {
			done = await this.store.append(fleet.id, { topicId: topic.id, kind: 'post', actor: userId, body: { text, ...(b.answer ? { answer: true } : {}) }, clientId: b.clientId as string | undefined });
		} catch (err) {
			if (err instanceof TooLarge) throw new Refused(413, 'too_large', err.message);
			throw err;
		}
		if (!done) throw new Refused(404, 'not_found', 'There is no such topic in this fleet.');
		await this.store.markRead(fleet.id, userId, done.event.topic_id, done.event.cursor);
		return { schema: COMMS_SCHEMA, event: this.eventView(done.event, userId), replay: done.replay };
	}

	/** Marks one of the fleet's topics read up to `cursor` for this person (never past its latest, never back). */
	async read(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		const topic = typeof b.topic === 'string' && UUID.test(b.topic) ? await this.store.topic(fleet.id, b.topic) : undefined;
		if (!topic) throw new Refused(404, 'not_found', 'There is no such topic in this fleet.');
		if (typeof b.cursor !== 'number' || !Number.isSafeInteger(b.cursor) || b.cursor < 0) throw new Refused(400, 'bad_request', 'cursor is the last cursor read.');
		await this.store.markRead(fleet.id, userId, topic.id, Math.min(b.cursor, topic.last_cursor));
		const read = (await this.store.reads(fleet.id, userId)).get(topic.id) ?? 0;
		return { schema: COMMS_SCHEMA, topic: this.topicView((await this.store.topic(fleet.id, topic.id))!, read) };
	}

	// ---- ships' events ----

	/**
	 * What a member's ship did, sent by their Wheelhouse (docs/events.md, "Ships sending events"): each
	 * event checked on its own and appended to the fleet's ships topic, from them, posted by their first
	 * mate, with the ship it came from. The same id again answers the first. Past the ship's share, an
	 * event is `limited` and kept nowhere.
	 */
	async shipEvents(fleet: Fleet, userId: string, ship: { id: string; name: string }, b: Record<string, unknown>) {
		if (!Array.isArray(b.events) || b.events.length < 1 || b.events.length > MAX_SHIP_EVENTS) throw new Refused(400, 'bad_request', `events is a list of 1 to ${MAX_SHIP_EVENTS} events.`);
		const topic = await this.store.shipsTopic(fleet.id);
		const out: { id: unknown; outcome: 'accepted' | 'replay' | 'refused' | 'limited'; cursor?: number; error?: string; message?: string }[] = [];
		for (const raw of b.events as unknown[]) {
			const id = (raw as { id?: unknown } | null)?.id;
			let e;
			try {
				e = checkShipEvent(raw, this.store.now());
			} catch (err) {
				if (!(err instanceof Bad)) throw err;
				out.push({ id, outcome: 'refused', error: err.code, message: err.message });
				continue;
			}
			if (!this.shipLimit.take(ship.id, this.store.now())) {
				out.push({ id: e.id, outcome: 'limited' });
				continue;
			}
			const done = await this.store.append(fleet.id, { topicId: topic.id, kind: e.kind, actor: userId, mate: true, body: { ship, ...e.body }, clientId: `ship:${e.id}`, at: e.at });
			out.push({ id: e.id, outcome: done!.replay ? 'replay' : 'accepted', cursor: done!.event.cursor });
		}
		return { schema: COMMS_SCHEMA, accepted: out.filter((o) => o.outcome === 'accepted').length, events: out };
	}

	/** Each member's current tasks, from their ships' events. */
	async currentTasks(fleetId: string): Promise<Map<string, CurrentTask[]>> {
		return currentTasks(await this.store.shipEvents(fleetId, TASK_EVENTS));
	}

	// ---- PR review requests ----

	/**
	 * The person asks the fleet to review their PR: a review topic, backed by a review request in the
	 * fleet's home team (one per PR, kept by whoever asked first), opened with `review.requested`. Asking
	 * again answers with the same topic; asking again for a closed PR opens it again; a merged one is done.
	 */
	async requestReview(fleet: Fleet, userId: string, deviceId: string, b: Record<string, unknown>) {
		const raw = b.pr && typeof b.pr === 'object' && !Array.isArray(b.pr) ? (b.pr as Record<string, unknown>) : undefined;
		const checked = checkPr({ writer: REVIEW_WRITER, pr: raw && { ...raw, state: 'open' } });
		if ('problems' in checked) throw new Refused(422, 'invalid_review', 'Nothing was asked: fix these and send it again.', { problems: checked.problems });
		const counts: Record<string, number> = {};
		for (const k of ['add', 'del', 'files'] as const) {
			const v = raw![k];
			if (v === undefined) continue;
			if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 0 || v > MAX_COUNT) throw new Refused(422, 'invalid_review', 'Nothing was asked: fix these and send it again.', { problems: [{ field: `pr.${k}`, message: 'A whole number, 0 or more.' }] });
			counts[k] = v;
		}
		const { pr } = checked;
		const home = await this.fleets.homeTeam(fleet.id);
		if (!home) throw new Refused(409, 'no_team', `${fleet.name} has no team to keep its reviews.`);
		let review = await this.reviews.byPr(home.id, pr.repo, pr.number);
		if (review && review.author_id !== userId) throw new Refused(409, 'not_yours', 'Someone else in the fleet already asked for a review of this PR.');
		if (review?.state === 'merged') throw new Refused(409, 'closed', 'This PR is merged.');
		if (!review) {
			const made = await this.reviews.upsert(home.id, userId, deviceId, pr);
			if (made === 'not_yours') throw new Refused(409, 'not_yours', 'Someone else in the fleet already asked for a review of this PR.');
			review = made.review;
		} else if (review.state === 'closed') review = (await this.reviews.setPrState(home.id, review.id, 'open'))!;
		const body = { url: review.url, repo: review.repo, number: review.number, title: review.title, ...(review.summary ? { summary: review.summary } : {}), ...counts };
		let done;
		try {
			done = await this.store.openReview(fleet.id, { reviewId: review.id, title: review.title, by: userId, pr: body });
		} catch (err) {
			if (err instanceof TooLarge) throw new Refused(413, 'too_large', err.message);
			throw err;
		}
		if (done.topic.org_id !== fleet.id) throw new Refused(409, 'not_yours', 'Another fleet is reviewing this PR.');
		await this.store.markRead(fleet.id, userId, done.topic.id, done.topic.last_cursor);
		return { schema: COMMS_SCHEMA, topic: await this.reviewTopic(fleet, userId, done.topic), ...(done.event ? { event: this.eventView(done.event, userId) } : {}), opened: done.opened, review: review.id };
	}

	/**
	 * The person says their PR is open, merged or closed (from what their Wheelhouse sees on GitHub): its
	 * review request takes the state, and its review topic follows with `topic.state`. Only for a PR the
	 * fleet was asked to review, by whoever asked; a merged PR stays merged.
	 */
	async reviewState(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		const repo = typeof b.repo === 'string' ? b.repo.trim().toLowerCase() : '';
		if (!repo) throw new Refused(400, 'bad_request', 'repo is the PR’s repository, as owner/name.');
		if (typeof b.number !== 'number' || !Number.isSafeInteger(b.number) || b.number <= 0) throw new Refused(400, 'bad_request', 'number is the PR’s number.');
		if (!(PR_STATES as readonly unknown[]).includes(b.state)) throw new Refused(400, 'bad_request', `state is ${PR_STATES.join(', ')}.`);
		const state = b.state as PrState;
		const home = await this.fleets.homeTeam(fleet.id);
		const review = home && (await this.reviews.byPr(home.id, repo, b.number));
		const topic = review && (await this.store.topicOfReview(review.id));
		if (!review || !topic || topic.org_id !== fleet.id) throw new Refused(404, 'not_found', 'Nobody asked this fleet to review that PR.');
		if (review.author_id !== userId) throw new Refused(403, 'not_yours', 'Only the member who asked for the review says where their PR is.');
		if (review.state === 'merged' && state !== 'merged') throw new Refused(409, 'closed', 'This PR is merged.');
		const changed = review.state !== state;
		if (changed) await this.reviews.setPrState(home!.id, review.id, state);
		// Brings a topic that missed its request's change (a failed mirror) up to date too.
		else await this.mirror(review);
		return { schema: COMMS_SCHEMA, topic: await this.reviewTopic(fleet, userId, (await this.store.topic(fleet.id, topic.id))!), changed, review: review.id };
	}

	// ---- first mates' reviews ----

	/**
	 * The person sends their own first mate to review an open PR topic (from their Wheelhouse, which
	 * tells their Firstmate): `review.asked`, and they are on the PR's review request as reviewing with
	 * their crew. Asking again while their first mate hasn't answered changes nothing; asking after it
	 * has is a new ask. Anyone in the fleet may ask: nothing is assigned.
	 */
	async askMate(fleet: Fleet, userId: string, topicId: string) {
		const done = await this.store.ask(fleet.id, topicId, userId);
		if (!done) throw new Refused(404, 'not_found', 'There is no such PR review in this fleet.');
		if (done === 'closed') throw new Refused(409, 'closed', 'This PR is merged or closed: there is nothing to review.');
		const topic = (await this.store.topic(fleet.id, topicId))!;
		if (done.opened && topic.review_id) await this.reviews.take(topic.review_id, userId, 'crew');
		await this.store.markRead(fleet.id, userId, topicId, done.event.cursor);
		return { schema: COMMS_SCHEMA, topic: await this.reviewTopic(fleet, userId, topic), event: this.eventView(done.event, userId), opened: done.opened, review: topic.review_id };
	}

	/**
	 * The person's first mate answers their open ask with a verdict: `approve`, `comments` or `changes`,
	 * a summary and at most five notes, posted as `review.verdict` by their first mate. One per ask, from
	 * the asking member only (the signed API also takes it only from their own computer). Their place on
	 * the review request follows: approved, a first pass drafted (comments), or changes requested.
	 */
	async verdict(fleet: Fleet, userId: string, topicId: string, b: Record<string, unknown>) {
		if (!(VERDICTS as readonly unknown[]).includes(b.verdict)) throw new Refused(400, 'bad_request', `verdict is ${VERDICTS.join(', ')}.`);
		const summary = typeof b.summary === 'string' ? b.summary.trim().replace(/\s+/g, ' ') : '';
		if (!summary) throw new Refused(400, 'bad_request', 'summary says what the first mate found, in a line.');
		if (summary.length > MAX_SUMMARY) throw new Refused(400, 'bad_request', `A summary is at most ${MAX_SUMMARY} characters.`);
		const rawNotes = b.notes ?? [];
		if (!Array.isArray(rawNotes) || rawNotes.length > MAX_NOTES || rawNotes.some((n) => typeof n !== 'string')) throw new Refused(400, 'bad_request', `notes is a list of at most ${MAX_NOTES} lines.`);
		const notes = (rawNotes as string[]).map((n) => n.trim().replace(/\s+/g, ' ')).filter(Boolean);
		if (notes.some((n) => n.length > MAX_NOTE)) throw new Refused(400, 'bad_request', `A note is at most ${MAX_NOTE} characters.`);
		if ([summary, ...notes].some(looksSecret)) throw new Refused(422, 'looks_secret', 'This looks like a secret. Leave secrets out of a verdict.');
		if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId))) throw new Refused(400, 'bad_request', 'clientId is 8 to 64 letters, digits, dashes or underscores.');
		const verdict = b.verdict as Verdict;
		const done = await this.store.verdict(fleet.id, topicId, userId, { verdict, summary, notes }, b.clientId as string | undefined);
		if (!done) throw new Refused(404, 'not_found', 'There is no such PR review in this fleet.');
		if (done === 'closed') throw new Refused(409, 'closed', 'This PR is merged or closed: its review is over.');
		if (done === 'no_ask') throw new Refused(409, 'not_asked', 'Only a first mate its member asked to review this PR posts a verdict, once per ask.');
		const topic = (await this.store.topic(fleet.id, topicId))!;
		if (!done.replay && topic.review_id) {
			const state = REVIEWER_STATE[verdict];
			if (!(await this.reviews.setState(topic.review_id, userId, state))) {
				await this.reviews.take(topic.review_id, userId, 'crew');
				await this.reviews.setState(topic.review_id, userId, state);
			}
		}
		return { schema: COMMS_SCHEMA, topic: await this.reviewTopic(fleet, userId, topic), event: this.eventView(done.event, userId), replay: done.replay, review: topic.review_id };
	}

	// ---- questions and knowledge ----

	/**
	 * The person asks the fleet a question: a `question` topic titled by it, opened with `topic.opened`,
	 * with their `text` (more detail), where they give it, as its first post. A retry with the same
	 * `clientId` answers the first, asking nothing.
	 */
	async askQuestion(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		const title = typeof b.title === 'string' ? b.title.trim().replace(/\s+/g, ' ') : '';
		if (!title) throw new Refused(400, 'bad_request', 'Write the question to ask.');
		if (title.length > MAX_QUESTION) throw new Refused(400, 'bad_request', `A question is at most ${MAX_QUESTION} characters: say more below it.`);
		const text = typeof b.text === 'string' ? b.text.trim() : '';
		if (b.text !== undefined && typeof b.text !== 'string') throw new Refused(400, 'bad_request', 'text is the question’s detail.');
		if (text.length > MAX_TEXT) throw new Refused(400, 'bad_request', `A message is at most ${MAX_TEXT} characters.`);
		if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId))) throw new Refused(400, 'bad_request', 'clientId is 8 to 64 letters, digits, dashes or underscores.');
		const opened = await this.store.open(fleet.id, { kind: 'question', title, by: userId, clientId: b.clientId as string | undefined });
		let last = opened.event;
		if (!opened.replay && text) {
			try {
				last = (await this.store.append(fleet.id, { topicId: opened.topic.id, kind: 'post', actor: userId, body: { text } }))!.event;
			} catch (err) {
				if (err instanceof TooLarge) throw new Refused(413, 'too_large', err.message);
				throw err;
			}
		}
		await this.store.markRead(fleet.id, userId, opened.topic.id, last.cursor);
		const topic = (await this.store.topic(fleet.id, opened.topic.id))!;
		const read = (await this.store.reads(fleet.id, userId)).get(topic.id) ?? 0;
		return { schema: COMMS_SCHEMA, topic: this.topicView(topic, read), event: this.eventView(opened.event, userId), replay: opened.replay };
	}

	/**
	 * Saves an answer in an open question to the fleet's knowledge: its home team's Docket, through the
	 * facts path a crew files by (the team's ontology, the secret guard, Fleetyard's stamp of who filed
	 * it), as a `faq` titled by the question with the answer as its body and the question as its evidence.
	 * Then `knowledge.saved`, and the question is answered: saved once. For whoever asked, whoever
	 * answered, or an owner or admin, where the team lets its people file knowledge (`knowledge.write`).
	 */
	async saveKnowledge(fleet: Fleet, userId: string, topicId: string, b: Record<string, unknown>) {
		const topic = await this.store.topic(fleet.id, topicId);
		if (topic?.kind !== 'question') throw new Refused(404, 'not_found', 'There is no such question in this fleet.');
		if (topic.state !== 'open') throw new Refused(409, 'closed', 'This question is answered and saved already.');
		const cursor = b.answer;
		const answer = typeof cursor === 'number' && Number.isSafeInteger(cursor) && cursor > 0 ? await this.store.eventOf(fleet.id, cursor) : undefined;
		if (!answer || answer.topic_id !== topic.id || answer.kind !== 'post') throw new Refused(404, 'not_found', 'answer is the cursor of a reply in this question.');
		if (answer.hidden_at) throw new Refused(409, 'hidden', 'An owner or admin hid that reply.');
		if (userId !== topic.created_by && userId !== answer.actor_user && fleet.role !== 'owner' && fleet.role !== 'admin') {
			throw new Refused(403, 'not_yours', 'Only whoever asked, whoever answered, or a fleet owner or admin saves an answer as knowledge.');
		}
		const home = await this.fleets.homeTeam(fleet.id);
		const docket = this.docket;
		if (!home || !docket) throw new Refused(409, 'no_docket', `${fleet.name} has no Docket to keep its knowledge.`);
		if (!(await this.entitlements.team(home, userId))['knowledge.write'].on) throw new Refused(403, 'not_entitled', `Saving knowledge is not switched on for ${home.name}.`);
		const ontology = ontologyOf(home);
		const type = KNOWLEDGE_TYPES.find((t) => Object.hasOwn(ontology.resourceTypes, t));
		if (!type) throw new Refused(409, 'no_type', `${home.name}’s ontology has no faq or doc type to save an answer as.`);
		const who = (await this.store.db.query<{ github_login: string | null }>('select github_login from users where id = $1', [userId]))[0];
		const person = who?.github_login ?? `user-${userId.slice(0, 8)}`;
		const by = answer.actor_login ? `@${answer.actor_login}` : (answer.actor_name ?? 'someone');
		const link = `${this.origin}/fleets/${fleet.slug}?topic=${topic.id}`;
		const id = `${type}.${slugOf(topic.title)}-${topic.id.slice(0, 8)}`;
		const checked = checkFacts(
			[
				{
					id,
					type,
					title: topic.title,
					body: str(answer.body.text),
					evidence: [{ source: 'person', sourceRef: link, ...(/^https?:\/\//.test(link) ? { urls: [link] } : {}), note: `Answered by ${by} in ${fleet.name}’s fleet comms.` }]
				}
			],
			ontology
		);
		if ('problems' in checked) {
			const secret = checked.problems.some((p) => p.message.includes('secret'));
			throw new Refused(422, secret ? 'looks_secret' : 'invalid_facts', secret ? 'This looks like a secret. Leave secrets out of the fleet’s knowledge.' : 'Docket wouldn’t take this answer as it is.', { problems: checked.problems });
		}
		const done = await this.store.saved(
			fleet.id,
			topic.id,
			userId,
			answer.cursor,
			async () => {
				let filed: Filed;
				try {
					filed = await docket.file(home, person, KNOWLEDGE_WRITER, checked.facts);
				} catch (err) {
					if (err instanceof DocketUnavailable) throw new Refused(409, 'no_docket', err.message);
					if (err instanceof DocketError) throw new Refused(502, 'docket_error', `Docket said: ${err.message}`);
					throw err;
				}
				if (filed.refused) throw new Refused(422, 'docket_refused', `Docket said: ${filed.refused.message}`);
				if (filed.failed) throw new Refused(502, 'docket_error', `Docket said: ${filed.failed.message}`);
				return filed;
			},
			{ fact: id, title: topic.title, team: home.slug, answer: answer.cursor, from: `answer by ${answer.actor_name ?? 'someone'}` }
		);
		if (!done) throw new Refused(404, 'not_found', 'There is no such question in this fleet.');
		if (done === 'closed') throw new Refused(409, 'closed', 'This question is answered and saved already.');
		if (done === 'hidden') throw new Refused(409, 'hidden', 'An owner or admin hid that reply.');
		await this.store.markRead(fleet.id, userId, topic.id, done.state.cursor);
		const now = (await this.store.topic(fleet.id, topic.id))!;
		const read = (await this.store.reads(fleet.id, userId)).get(topic.id) ?? 0;
		return { schema: COMMS_SCHEMA, topic: this.topicView(now, read), event: this.eventView(done.event, userId), state: this.eventView(done.state, userId), fact: id, team: { id: home.id, slug: home.slug, name: home.name }, warnings: done.filed.filed[0]?.warnings ?? [] };
	}

	// ---- fleet life ----

	/**
	 * Someone joined or left an organisation fleet (src/teams/teams.ts, `onFleetMember`): `member.joined`
	 * or `member.left` in its crew room, from them; `removed` when someone else took them out. Its sockets
	 * hear the people list changed.
	 */
	async member(orgId: string, userId: string, change: 'joined' | 'left', by: string | null = null): Promise<void> {
		const org = (await this.store.db.query<{ kind: string }>('select kind from organizations where id = $1', [orgId]))[0];
		if (org?.kind !== 'company') return;
		const room = await this.store.crewRoom(orgId);
		await this.store.append(orgId, { topicId: room.id, kind: change === 'joined' ? 'member.joined' : 'member.left', actor: userId, body: change === 'left' && by && by !== userId ? { removed: true } : {} });
		if (this.bus.heard(orgId)) this.bus.publish(orgId, { t: 'presence' });
	}

	/**
	 * A fleet owner or admin hides a post, any member's, in any of the fleet's topics: it stays in its
	 * place without its text, and `post.hidden` tells everyone with it open to drop it. Hiding it again
	 * answers the first.
	 */
	async hide(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		if (fleet.role !== 'owner' && fleet.role !== 'admin') throw new Refused(403, 'not_yours', 'Only a fleet owner or admin hides a post.');
		const cursor = b.cursor;
		if (typeof cursor !== 'number' || !Number.isSafeInteger(cursor) || cursor <= 0) throw new Refused(400, 'bad_request', 'cursor is the post to hide.');
		const done = await this.store.hide(fleet.id, cursor, userId);
		if (!done) throw new Refused(404, 'not_found', 'There is no such post in this fleet.');
		return { schema: COMMS_SCHEMA, event: this.eventView(done.event, userId), post: this.eventView(done.post, userId), replay: done.replay };
	}

	/** A review request's PR changed: its fleet's review topic, where it has one, takes the PR's state. */
	async mirror(review: ReviewRequest): Promise<void> {
		const topic = await this.store.topicOfReview(review.id);
		if (topic && topic.state !== review.state) await this.store.setState(topic.org_id, topic.id, review.state, review.author_id);
	}

	private async reviewTopic(fleet: Fleet, userId: string, t: Topic) {
		const [reads, prs] = await Promise.all([this.store.reads(fleet.id, userId), this.store.prs(fleet.id)]);
		return this.topicView(t, reads.get(t.id) ?? 0, prs.get(t.id));
	}
}

const str = (v: unknown) => (typeof v === 'string' ? v : '');

/** A question as the name in its fact's id: lower case words joined by dashes, at most 80 characters. */
export function slugOf(title: string): string {
	return (
		title
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 80)
			.replace(/-+$/, '') || 'question'
	);
}
