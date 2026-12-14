// Fleet notifications (docs/notifications.md): turning what the fleet hears into cards addressed to its
// people. Three things make one: a fleet rule that matched an event (a source's delivery, or a member's
// ship event), the built-in rule that tells a PR's author of a first mate's verdict, and a member sending
// one themselves through the signed API (Tell the fleet, `/notify`, or their Wheelhouse's own rules).
// Each recipient has a copy with its own state, which follows them to every Wheelhouse they use: live on
// the connector socket, and caught up by `seq` after a reconnect.
import type { CommsEvent } from '../comms/store.js';
import type { Comms } from '../comms/comms.js';
import type { Db } from '../db.js';
import type { EventSource } from '../events/sources.js';
import { Refused } from '../ship-requests.js';
import type { Organization, OrgRole } from '../store.js';
import type { Fleets } from '../teams/fleets.js';
import {
	checkAbout,
	checkActions,
	defaultActions,
	expiresAt,
	guardSecrets,
	isNotifyKind,
	line,
	MAX_BODY,
	MAX_TITLE,
	newNotificationId,
	NOTIFICATION_ID,
	NOTIFY_SCHEMA,
	NotifyBad,
	text,
	VIAS,
	type NormalEvent,
	type NotifyKind,
	type Source,
	type Via
} from './model.js';
import { checkRoute, plan, RuleStore, type Plan, type PlannedSend, type Route, type RouteContext, type RoutePerson, type Rule } from './rules.js';
import { NotifyStore } from './store.js';

/** Notifications one member may send to a fleet in an hour, and of those, to everyone in it. */
export const SENDS_PER_HOUR = 30;
export const FLEET_SENDS_PER_HOUR = 5;
const HOUR = 3_600_000;
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
/** What a member may send by hand or by their own rules: a verdict comes from the built-in rule alone. */
const SENDABLE: readonly NotifyKind[] = ['review', 'question', 'waiting', 'alert', 'fyi', 'note'];
/** The built-in rule (docs/notifications.md, "Where rules live and run"): it can't be switched off, only dismissed. */
export const VERDICT_RULE = { id: 'builtin.verdict', name: 'First mate’s verdict → the PR’s author' };

type Fleet = Organization & { role: OrgRole };

/** What became of one delivery from a fleet source, as its receipt keeps it. */
export interface Routed {
	/** The rules that matched. */
	rules: string[];
	/** Each notification made, its kind and who it reached, by name. */
	sent: { id: string; kind: NotifyKind; to: string[] }[];
	/** GitHub logins it named that are no member's. */
	unmatched: string[];
	notified: number;
	/** A sample's card, delivered to the person testing alone. */
	test?: string;
}

const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

export class Notifications {
	readonly store: NotifyStore;
	readonly rules: RuleStore;

	constructor(
		readonly db: Db,
		private fleets: Fleets,
		private comms: Comms,
		readonly now: () => number = Date.now
	) {
		this.store = new NotifyStore(db, now);
		this.rules = new RuleStore(db, now);
		// Each change reaches its recipient's sockets on every replica, on the comms bus.
		this.store.onChange = (orgId, user, id) => comms.bus.publish(orgId, { t: 'notify', user, id });
	}

	// ---- who routing reaches ----

	private async org(orgId: string): Promise<Fleet | undefined> {
		const row = (await this.db.query<Organization>('select * from organizations where id = $1', [orgId]))[0];
		return row && { ...row, role: 'member' };
	}

	/** The fleet's people as routing reads them, its teams' people, and whether each has fleet chat. */
	async routeContext(fleet: Organization): Promise<RouteContext> {
		const asFleet = { ...fleet, role: 'member' as OrgRole };
		const people = await this.fleets.people(fleet.id);
		const reach: RoutePerson[] = [];
		for (const p of people) reach.push({ user_id: p.user_id, name: p.name, github_login: p.github_login, role: p.role, reachable: !(await this.comms.off(asFleet, p.user_id)) });
		const teams = new Map<string, Set<string>>();
		const rows = await this.db.query<{ slug: string; user_id: string }>('select t.slug, m.user_id from teams t join team_members m on m.team_id = t.id where t.org_id = $1', [fleet.id]);
		for (const r of rows) teams.set(r.slug, (teams.get(r.slug) ?? new Set()).add(r.user_id));
		return { people: reach, teams };
	}

	/**
	 * Whoever opened an event's PR when the event doesn't say (a workflow run names only its number): the
	 * member whose ship raised it, else the author an earlier delivery of the fleet's named.
	 */
	async prAuthor(orgId: string, e: NormalEvent): Promise<RouteContext['prAuthor']> {
		const repo = typeof e.body.repo === 'string' ? e.body.repo : undefined;
		const number = typeof obj(e.body.pr).number === 'number' ? (obj(e.body.pr).number as number) : Array.isArray(e.body.prs) ? (e.body.prs[0] as number | undefined) : undefined;
		if (!repo || !number || obj(e.body.pr).author) return undefined;
		const ship = (
			await this.db.query<{ actor_user: string }>(
				"select actor_user from fleet_comms where org_id = $1 and kind = 'ship.pr.raised' and body->'pr'->>'repo' = $2 and (body->'pr'->>'number')::int = $3 order by cursor desc limit 1",
				[orgId, repo, number]
			)
		)[0];
		if (ship) return { member: ship.actor_user };
		const seen = (
			await this.db.query<{ login: string }>(
				"select event->'body'->'pr'->>'author' as login from event_receipts where org_id = $1 and kind like 'github.pull_request.%' and event->'body'->>'repo' = $2 and (event->'body'->'pr'->>'number')::int = $3 and event->'body'->'pr'->>'author' is not null order by at desc limit 1",
				[orgId, repo, number]
			)
		)[0];
		return seen ? { login: seen.login } : undefined;
	}

	/** Plans an event against its source's rules (null: the members' ships), writing nothing. */
	async plan(fleet: Organization, e: NormalEvent, sourceId: string | null): Promise<Plan> {
		return this.planWith(fleet, e, await this.rules.of(fleet.id, sourceId));
	}

	/** Plans an event against these rules, writing nothing. */
	async planWith(fleet: Organization, e: NormalEvent, rules: Rule[]): Promise<Plan> {
		const [ctx, prAuthor] = await Promise.all([this.routeContext(fleet), this.prAuthor(fleet.id, e)]);
		const byLogin = e.actor.login ? ctx.people.find((p) => p.github_login?.toLowerCase() === e.actor.login!.toLowerCase()) : undefined;
		const event = byLogin && !e.actor.member ? { ...e, actor: { ...e.actor, member: byLogin.user_id } } : e;
		return plan(event, rules, { ...ctx, prAuthor });
	}

	/** A planned send's source: a fleet source's, or a member's ship's, through the rule. */
	private planSource(e: NormalEvent, send: PlannedSend): Source {
		const event = { id: e.id, kind: e.kind, ...(e.cursor ? { cursor: e.cursor } : {}) };
		const rule = { id: send.rule.id, name: send.rule.name };
		if (e.source) return { type: 'source', source: e.source, event, via: 'rule', rule };
		return { type: 'ship', member: { id: e.actor.member!, name: e.actor.name ?? 'Someone', login: e.actor.login ?? null }, ship: e.ship ?? null, event, via: 'rule', rule };
	}

	/** Sends what a plan says, each to its recipients; the rules that fired count it. */
	async deliver(fleet: Organization, p: Plan): Promise<Routed> {
		const routed: Routed = { rules: p.rules.filter((r) => r.matched).map((r) => r.rule.id), sent: [], unmatched: [], notified: 0 };
		const now = this.now();
		for (const s of p.sends) {
			for (const l of s.unmatched) if (!routed.unmatched.includes(l)) routed.unmatched.push(l);
			if (!s.recipients.length) continue;
			const id = newNotificationId();
			const done = await this.store.insert({
				id,
				orgId: fleet.id,
				kind: s.kind,
				title: s.title,
				body: s.body,
				source: this.planSource(p.event, s),
				about: s.about,
				to: s.to,
				actions: s.actions,
				at: now,
				expiresAt: expiresAt(s.kind, now),
				sender: null,
				recipients: s.recipients.map((r) => r.id)
			});
			routed.sent.push({ id, kind: s.kind, to: s.recipients.map((r) => r.name) });
			routed.notified += done.recipients.length + done.folded.length;
		}
		await this.rules.fired(p.sends.filter((s) => s.recipients.length).map((s) => s.rule.id));
		return routed;
	}

	/**
	 * A sample's card, delivered to the person testing alone, marked `test`, so they can try Hand to
	 * Firstmate end to end. The first card the plan makes; none when it makes none.
	 */
	async deliverTest(fleet: Organization, p: Plan, tester: string): Promise<string | undefined> {
		const s = p.sends.find((x) => x.recipients.length) ?? p.sends[0];
		if (!s) return undefined;
		const id = newNotificationId();
		const now = this.now();
		await this.store.insert({ id, orgId: fleet.id, kind: s.kind, title: s.title, body: s.body, source: this.planSource(p.event, s), about: s.about, to: { people: [tester] }, actions: s.actions, at: now, expiresAt: expiresAt(s.kind, now), sender: null, test: true, recipients: [tester] });
		return id;
	}

	// ---- from a fleet source (src/events/capture.ts) ----

	/**
	 * An accepted delivery's normalised event: its source's rules run, and each notification goes out. A
	 * test (Send a sample event) is planned only, and its card reaches the tester alone when they ask.
	 */
	async fromSource(s: EventSource, e: NormalEvent, opts: { test?: boolean; tester?: string } = {}): Promise<{ plan: Plan; routed: Routed }> {
		const fleet = await this.org(s.org_id);
		if (!fleet) throw new Error('no such fleet');
		const p = await this.plan(fleet, e, s.id);
		if (opts.test) {
			const routed: Routed = { rules: p.rules.filter((r) => r.matched).map((r) => r.rule.id), sent: [], unmatched: [...new Set(p.sends.flatMap((x) => x.unmatched))], notified: 0 };
			if (opts.tester) routed.test = await this.deliverTest(fleet, p, opts.tester);
			return { plan: p, routed };
		}
		if (e.kind === 'github.pull_request.closed' && typeof obj(e.body.pr).url === 'string') await this.store.settle(fleet.id, { prUrl: obj(e.body.pr).url as string });
		return { plan: p, routed: await this.deliver(fleet, p) };
	}

	// ---- from the fleet's comms ----

	/** A comms event committed: ship events run the fleet's rules, a verdict tells the PR's author, and what is done with expires. */
	async fromComms(e: CommsEvent): Promise<void> {
		try {
			if (e.kind.startsWith('ship.')) return await this.fromShip(e);
			if (e.kind === 'review.verdict') return await this.verdict(e);
			if (e.kind === 'topic.state') return await this.topicState(e);
		} catch (err) {
			console.error('notify: from comms:', (err as Error).message);
		}
	}

	/** A member's ship event, as rules read it. */
	shipEvent(e: CommsEvent): NormalEvent {
		const { ship, ...body } = e.body as Record<string, unknown> & { ship?: { id: string; name: string } };
		return {
			id: (e.client_id ?? '').replace(/^ship:/, '') || String(e.cursor),
			kind: e.kind,
			at: e.at,
			source: null,
			actor: { member: e.actor_user ?? undefined, name: e.actor_name ?? undefined, login: e.actor_login ?? undefined },
			ship: ship ?? null,
			cursor: e.cursor,
			body
		};
	}

	private async fromShip(e: CommsEvent): Promise<void> {
		const pr = obj(e.body.pr);
		if ((e.kind === 'ship.pr.merged' || e.kind === 'ship.pr.closed') && typeof pr.url === 'string') await this.store.settle(e.org_id, { prUrl: pr.url });
		const task = obj(e.body.task);
		if ((e.kind === 'ship.task.step' || e.kind === 'ship.task.waiting') && e.actor_user && typeof task.id === 'string') {
			await this.store.settle(e.org_id, { task: task.id, member: e.actor_user, before: this.now() });
		}
		if (!e.actor_user) return;
		// Most ship events no fleet rule reads: they show in Activity only.
		const rules = await this.rules.of(e.org_id, null);
		if (!rules.some((r) => r.on === e.kind && r.enabled)) return;
		const fleet = await this.org(e.org_id);
		if (!fleet) return;
		const p = await this.planWith(fleet, this.shipEvent(e), rules);
		if (p.sends.length) await this.deliver(fleet, p);
	}

	/** The built-in rule: a first mate's verdict goes to the PR's author, always, unless they gave it. */
	private async verdict(e: CommsEvent): Promise<void> {
		const row = (
			await this.db.query<{ author_id: string; url: string; repo: string; number: number; title: string }>(
				'select r.author_id, r.url, r.repo, r.number, r.title from fleet_topics t join team_reviews r on r.id = t.review_id where t.id = $1',
				[e.topic_id]
			)
		)[0];
		if (!row || !e.actor_user || row.author_id === e.actor_user) return;
		const words: Record<string, string> = { approve: 'approves', comments: 'has comments on', changes: 'asks for changes to' };
		const who = e.actor_name ?? 'Someone';
		const about = { pr: { url: row.url, repo: row.repo, number: row.number, title: row.title }, topic: e.topic_id };
		const now = this.now();
		await this.store.insert({
			id: newNotificationId(),
			orgId: e.org_id,
			kind: 'verdict',
			title: line(`${who}’s first mate ${words[String(e.body.verdict)] ?? 'reviewed'} ${row.repo}#${row.number}`, MAX_TITLE),
			body: text(e.body.summary, MAX_BODY),
			source: { type: 'ship', member: { id: e.actor_user, name: who, login: e.actor_login }, ship: null, event: { id: String(e.cursor), kind: e.kind, cursor: e.cursor }, via: 'rule', rule: VERDICT_RULE },
			about,
			to: { pr_author: true },
			actions: defaultActions('verdict', about),
			at: now,
			expiresAt: expiresAt('verdict', now),
			sender: null,
			recipients: [row.author_id]
		});
	}

	/** A review topic merged or closed, or a question answered: its notifications expire. */
	private async topicState(e: CommsEvent): Promise<void> {
		const state = e.body.state;
		if (state === 'answered') await this.store.settle(e.org_id, { topic: e.topic_id });
		if (state !== 'merged' && state !== 'closed') return;
		const row = (await this.db.query<{ url: string }>('select r.url from fleet_topics t join team_reviews r on r.id = t.review_id where t.id = $1', [e.topic_id]))[0];
		if (row) await this.store.settle(e.org_id, { prUrl: row.url });
	}

	// ---- the signed API (protocol.md §6.14) ----

	/**
	 * A member sends one: by hand (Tell the fleet, `/notify`), or by their own Wheelhouse's rules, defaults
	 * or passage steps for their own ship's events. Fleetyard sets who, from which ship, and when it
	 * expires; an event it names must be one of their own ship's. The same client id again answers the first.
	 */
	async send(fleet: Fleet, user: { id: string; name: string; github_login: string | null }, ship: { id: string; name: string }, b: Record<string, unknown>) {
		try {
			return await this.sending(fleet, user, ship, b);
		} catch (err) {
			if (err instanceof NotifyBad) throw new Refused(err.code === 'looks_secret' ? 422 : 400, err.code, err.message);
			throw err;
		}
	}

	private async sending(fleet: Fleet, user: { id: string; name: string; github_login: string | null }, ship: { id: string; name: string }, b: Record<string, unknown>) {
		if (b.clientId !== undefined && (typeof b.clientId !== 'string' || !CLIENT_ID.test(b.clientId))) throw new NotifyBad('bad_request', 'clientId is 8 to 64 letters, digits, dashes or underscores.');
		if (!isNotifyKind(b.kind) || !SENDABLE.includes(b.kind)) throw new NotifyBad('bad_request', `kind is ${SENDABLE.join(', ')}.`);
		const kind = b.kind;
		const title = line(b.title, MAX_TITLE + 1);
		if (!title || title.length > MAX_TITLE) throw new NotifyBad('bad_request', `title is 1 to ${MAX_TITLE} characters.`);
		if (b.body !== undefined && typeof b.body !== 'string') throw new NotifyBad('bad_request', 'body is plain text.');
		const body = text(b.body, MAX_BODY + 1);
		if (body.length > MAX_BODY) throw new NotifyBad('bad_request', `body is at most ${MAX_BODY} characters.`);
		guardSecrets(title, body);
		const src = obj(b.source);
		const via = src.via as Via;
		if (!(VIAS as readonly unknown[]).includes(via)) throw new NotifyBad('bad_request', `source.via is ${VIAS.join(', ')}.`);
		const to = checkRoute(b.to);
		if (!to || !('fleet' in to || 'people' in to || 'team' in to)) throw new NotifyBad('bad_request', 'to is { fleet: true }, { people: [<login>] } or { team: <slug> }.');
		const about = checkAbout(b.about);
		const actions = checkActions(b.actions, kind, defaultActions(kind, about, { replyTo: user.name.split(/\s+/)[0] }));
		const rawEvent = src.event === undefined || src.event === null ? undefined : obj(src.event);
		if (src.event !== undefined && src.event !== null && (typeof rawEvent?.id !== 'string' || typeof rawEvent.kind !== 'string')) throw new NotifyBad('bad_request', 'source.event is { id, kind }.');
		const rawRule = src.rule === undefined ? undefined : obj(src.rule);
		const rule = rawRule && line(rawRule.id, 64) && line(rawRule.name, 120) ? { id: line(rawRule.id, 64), name: line(rawRule.name, 120) } : undefined;
		if (src.rule !== undefined && !rule) throw new NotifyBad('bad_request', 'source.rule is { id, name }.');
		if (b.re !== undefined && (typeof b.re !== 'string' || !NOTIFICATION_ID.test(b.re) || !(await this.store.get(fleet.id, user.id, b.re)))) {
			throw new Refused(404, 'not_found', 're is one of your notifications in this fleet.');
		}

		// Replays answer the first before any limit is counted.
		const clientId = b.clientId as string | undefined;
		if (clientId) {
			const prior = (await this.db.query<{ id: string }>('select id from fleet_notifications where org_id = $1 and sender = $2 and client_id = $3', [fleet.id, user.id, clientId]))[0];
			if (prior) {
				const recipients = await this.db.query<{ user_id: string }>('select user_id from fleet_notification_to where notification_id = $1', [prior.id]);
				return { schema: NOTIFY_SCHEMA, notification: await this.senderView(fleet.id, prior.id), recipients: recipients.length, replay: true };
			}
		}

		// An event named is one of their own ship's, in the ships topic.
		let event: Source['event'] = null;
		if (rawEvent) {
			const found = (
				await this.db.query<{ cursor: number }>("select cursor from fleet_comms where org_id = $1 and actor_user = $2 and client_id = $3 and kind like 'ship.%'", [fleet.id, user.id, `ship:${rawEvent.id}`])
			)[0];
			if (!found) throw new Refused(404, 'not_found', 'source.event is none of your own ship’s events in this fleet.');
			event = { id: rawEvent.id as string, kind: rawEvent.kind as string, cursor: found.cursor };
		}

		const recipients = await this.recipients(fleet, user.id, to);
		const now = this.now();
		const [hour, fleetHour] = await Promise.all([
			this.sentSince(fleet.id, user.id, now - HOUR, false),
			'fleet' in to ? this.sentSince(fleet.id, user.id, now - HOUR, true) : Promise.resolve(0)
		]);
		if (hour >= SENDS_PER_HOUR || ('fleet' in to && fleetHour >= FLEET_SENDS_PER_HOUR)) {
			throw new Refused(429, 'limited', 'fleet' in to && fleetHour >= FLEET_SENDS_PER_HOUR ? `At most ${FLEET_SENDS_PER_HOUR} an hour to everyone in the fleet.` : `At most ${SENDS_PER_HOUR} notifications an hour.`);
		}
		const id = newNotificationId();
		const source: Source = {
			type: via === 'manual' || via === 'slash' ? 'member' : 'ship',
			member: { id: user.id, name: user.name, login: user.github_login },
			ship,
			event,
			via,
			...(rule ? { rule } : {})
		};
		const done = await this.store.insert({
			id,
			orgId: fleet.id,
			kind,
			title,
			body,
			source,
			about,
			to,
			actions,
			at: now,
			expiresAt: expiresAt(kind, now),
			sender: user.id,
			clientId,
			re: b.re as string | undefined,
			recipients
		});
		return { schema: NOTIFY_SCHEMA, notification: await this.senderView(fleet.id, done.id), recipients: done.recipients.length + done.folded.length, replay: done.replay };
	}

	/** A send as its sender sees it: no recipient's state. */
	private async senderView(orgId: string, id: string) {
		const n = (await this.db.query<Record<string, unknown>>('select id, kind, title, body, source, about, to_sent, actions, at, expires_at, re from fleet_notifications where org_id = $1 and id = $2', [orgId, id]))[0]!;
		return { id: n.id, kind: n.kind, title: n.title, body: n.body, source: n.source, about: n.about, to: n.to_sent, actions: n.actions, at: n.at, expiresAt: n.expires_at, ...(n.re ? { re: n.re } : {}) };
	}

	private async sentSince(orgId: string, userId: string, since: number, fleetOnly: boolean): Promise<number> {
		const rows = await this.db.query<{ n: number }>(
			`select count(*)::int as n from fleet_notifications where org_id = $1 and sender = $2 and at >= $3 and not test and ($4::boolean is false or (to_sent->>'fleet') = 'true')`,
			[orgId, userId, since, fleetOnly]
		);
		return rows[0]!.n;
	}

	/**
	 * Who a member's send reaches: the fleet's people with fleet chat, never the sender. People or a team
	 * not in the fleet refuse the whole send (422 `bad_recipients`), naming each.
	 */
	private async recipients(fleet: Fleet, sender: string, to: Route): Promise<string[]> {
		const ctx = await this.routeContext(fleet);
		const reachable = (p: RoutePerson) => p.reachable && p.user_id !== sender;
		const problems: { to: string; message: string }[] = [];
		let found: RoutePerson[] = [];
		if ('fleet' in to) found = ctx.people;
		else if ('team' in to) {
			const team = ctx.teams.get(to.team);
			if (!team) problems.push({ to: to.team, message: 'There is no such team in this fleet.' });
			else found = ctx.people.filter((p) => team.has(p.user_id));
		} else if ('people' in to) {
			for (const who of to.people) {
				const p = ctx.people.find((x) => x.user_id === who || x.github_login?.toLowerCase() === who.toLowerCase());
				if (!p) problems.push({ to: who, message: 'They are not in this fleet.' });
				else found.push(p);
			}
		}
		if (problems.length) throw new Refused(422, 'bad_recipients', 'Nothing was sent: fix these and send it again.', { problems });
		return found.filter(reachable).map((p) => p.user_id);
	}

	/** This person's notifications in the fleet changed after `after`, or from scratch. */
	async since(fleet: Fleet, userId: string, after: number | undefined) {
		if (after !== undefined && (!Number.isSafeInteger(after) || after < 0)) throw new Refused(400, 'bad_request', 'after is the last seq kept, or left out.');
		const r = await this.store.since(fleet.id, userId, after);
		return { schema: NOTIFY_SCHEMA, ...r };
	}

	async sent(fleet: Fleet, userId: string) {
		return { schema: NOTIFY_SCHEMA, sent: await this.store.sent(fleet.id, userId) };
	}

	/** The person's own copy: open, dismissed, or handed to their Firstmate with the task it started. */
	async setState(fleet: Fleet, userId: string, id: string, b: Record<string, unknown>) {
		const state = b.state;
		if (state !== 'open' && state !== 'dismissed' && state !== 'handed_to_firstmate') throw new Refused(400, 'bad_request', 'state is open, dismissed or handed_to_firstmate.');
		let task: { id: string; title: string } | null = null;
		if (b.task !== undefined && b.task !== null) {
			const t = obj(b.task);
			const tid = line(t.id, 128);
			const title = line(t.title, 200);
			if (!tid || !title || state !== 'handed_to_firstmate') throw new Refused(400, 'bad_request', 'task is { id, title }, once handed to Firstmate.');
			task = { id: tid, title };
		}
		const done = await this.store.setState(fleet.id, userId, id, state, task);
		if (!done) throw new Refused(404, 'not_found', 'There is no such notification of yours in this fleet.');
		if (done === 'expired') throw new Refused(409, 'expired', 'That notification has expired.');
		return { schema: NOTIFY_SCHEMA, notification: done };
	}

	/** Clear: dismisses the person's open notifications up to the highest `seq` their thread shows. */
	async clear(fleet: Fleet, userId: string, b: Record<string, unknown>) {
		if (typeof b.upTo !== 'number' || !Number.isSafeInteger(b.upTo) || b.upTo < 0) throw new Refused(400, 'bad_request', 'upTo is the highest seq the thread shows.');
		return { schema: NOTIFY_SCHEMA, cleared: await this.store.clear(fleet.id, userId, b.upTo) };
	}

	/** Runs about once a minute: expires, and drops what the fleet's retention lets go. */
	sweep(): Promise<void> {
		return this.store.sweep((orgId) => this.comms.retention.kept(orgId));
	}
}
