// A ship's way into its teams' dev portals (protocol.md §6.12, docs/teams.md "Crews filing facts" and
// "Wheelhouse's API"). Every request is signed with the ship's device key, method, path and body
// included, and answers only for that ship's person:
//
//   GET  /v1/portal                              their teams' portals: member and company Viewer
//   GET  /v1/portal/teams/<slug>                 the basics: what they own, learned lately, not known yet
//   GET  /v1/portal/teams/<slug>/records/<id>    one record's basics and how it touches them
//   GET  /v1/portal/teams/<slug>/ask?q=          a question asked of the team's Docket
//   POST /v1/portal/teams/<slug>/facts           a crew files facts, with evidence (members only)
//   .../reviews, .../passage                     reviews between ships (members only: reviews-api.ts)
//
// Reads go to anyone who may read the team's portal on Fleetyard, the same as its pages; filing takes
// membership and the team's `knowledge.write`. A team the person can't read is not there (404).
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { json } from './api.js';
import { hrefOf, portalBase } from './control/portal.js';
import type { Entitlements } from './entitlements/service.js';
import { portalMessage } from './protocol.js';
import { ReviewsApi } from './reviews-api.js';
import { Refused, ShipRequests } from './ship-requests.js';
import type { Device, Store, User } from './store.js';
import { ownedBy, notKnownOf, personFor, recordBasics, summaryOf, evidenceView } from './teams/basics.js';
import { emailDomains } from './teams/company.js';
import { DocketError } from './teams/docket.js';
import { FACTS_SCHEMA, checkFacts, checkWriter } from './teams/facts.js';
import type { Reviews } from './teams/review-board.js';
import { ontologyOf, typeName } from './teams/ontology.js';
import type { TeamRecord } from './teams/record.js';
import { DocketUnavailable, type Teams } from './teams/service.js';
import type { Access, Team } from './teams/teams.js';

export const PORTAL_SCHEMA = 'fleetyard-portal.v1';
/** Requests one ship may make in a window, reads and filing together. */
const CALLS_PER_WINDOW = 300;
const CALL_WINDOW_MS = 10 * 60_000;
/** A push's body, at most. */
const MAX_BODY = 512 * 1024;

export class PortalApi {
	private ships: ShipRequests;
	private reviews: ReviewsApi;

	constructor(
		private store: Store,
		private teams: Teams,
		reviews: Reviews,
		private entitlements: Entitlements,
		private origin: string
	) {
		this.ships = new ShipRequests(store, { calls: CALLS_PER_WINDOW, windowMs: CALL_WINDOW_MS });
		this.reviews = new ReviewsApi(store, reviews, entitlements, origin);
	}

	sweep() {
		this.ships.sweep();
	}

	async handle(req: IncomingMessage, res: ServerResponse, ip: string): Promise<void> {
		try {
			const url = new URL(req.url ?? '/', 'http://x');
			const method = req.method ?? 'GET';
			if (method !== 'GET' && method !== 'POST') throw new Refused(405, 'method_not_allowed', 'Use GET, or POST to file facts.');
			const raw = method === 'POST' ? await body(req) : Buffer.alloc(0);
			const sha = crypto.createHash('sha256').update(raw).digest('base64url');
			const device = await this.ships.caller(req, (id, ts, nonce) => portalMessage(id, ts, nonce, method, url.pathname + url.search, sha));
			const user = (await this.store.getUser(device.user_id))!;
			const p = url.pathname;
			if (method === 'GET' && (p === '/v1/portal' || p === '/v1/portal/')) return json(res, 200, await this.list(device, user));
			const rv = /^\/v1\/portal\/teams\/([a-z0-9-]{1,40})\/(reviews|passage)(?:\/([0-9a-f-]{36})(?:\/(take|release|state|suggest))?)?\/?$/.exec(p);
			if (rv) {
				const { team, access } = await this.reach(device, user, rv[1]!);
				const call = { device, user, team, access, method, what: rv[2] as 'reviews' | 'passage', id: rv[3], action: rv[4] as 'take' | 'release' | 'state' | 'suggest' | undefined, raw, ip };
				return json(res, 200, await this.reviews.handle(call));
			}
			const m = /^\/v1\/portal\/teams\/([a-z0-9-]{1,40})(?:\/(records|ask|facts)(?:\/([^/]{1,200}))?)?\/?$/.exec(p);
			if (!m) throw new Refused(404, 'not_found', 'There is nothing here.');
			const { team, access } = await this.reach(device, user, m[1]!);
			const what = m[2];
			if (what === 'facts') {
				if (method !== 'POST' || m[3]) throw new Refused(405, 'method_not_allowed', 'POST facts to /v1/portal/teams/<slug>/facts.');
				return json(res, 200, await this.file(device, user, team, access, raw, ip));
			}
			if (method !== 'GET') throw new Refused(405, 'method_not_allowed', 'Use GET.');
			const record = await this.read(team);
			if (!what) return json(res, 200, this.overview(team, access, record, user));
			if (what === 'records' && m[3]) return json(res, 200, this.one(team, record, user, decodeURIComponent(m[3])));
			if (what === 'ask' && !m[3]) return json(res, 200, await this.ask(team, record, url.searchParams.get('q') ?? ''));
			throw new Refused(404, 'not_found', 'There is nothing here.');
		} catch (err) {
			if (err instanceof Refused) return json(res, err.status, { error: err.code, message: err.message, ...err.detail });
			throw err;
		}
	}

	// ---- reaching a team ----

	/**
	 * The team and how this person reaches it from this ship: a member's role, where the ship is
	 * connected to the team's fleet (docs/design.md, "Machines as grants"), or a company Viewer.
	 * Neither, or a member's ship the fleet doesn't have: not there.
	 */
	private async reach(device: Device, user: User, slug: string): Promise<{ team: Team; access: Access }> {
		const team = await this.teams.store.bySlug(slug);
		const role = team ? await this.teams.store.roleOf(team.id, user.id) : undefined;
		if (team && role && !(await this.store.grants.fleetIds(device.id)).has(team.org_id)) throw new Refused(404, 'not_found', 'There is nothing here.');
		const access: Access | undefined = role ?? (team && (await this.teams.viewerAccess(team, user)) ? 'viewer' : undefined);
		if (!team || !access) throw new Refused(404, 'not_found', 'There is nothing here.');
		return { team, access };
	}

	private async read(team: Team): Promise<TeamRecord> {
		try {
			return await this.teams.record(team);
		} catch (err) {
			throw this.docketRefusal(err);
		}
	}

	private docketRefusal(err: unknown): Refused {
		if (err instanceof DocketUnavailable) return new Refused(409, 'no_docket', err.message);
		if (err instanceof DocketError) return new Refused(502, 'docket_error', `Docket said: ${err.message}`);
		console.error('portal api: Docket:', (err as Error).message);
		return new Refused(502, 'docket_error', 'Something went wrong reaching the team’s Docket.');
	}

	private page = (team: Team) => (r: { id: string; type?: string }) => `${this.origin}${hrefOf(team, r)}`;

	// ---- reads ----

	private async list(device: Device, user: User) {
		const fleets = await this.store.grants.fleetIds(device.id);
		const mine = (await this.teams.store.teamsOf(user.id)).filter((t) => fleets.has(t.org_id));
		const viewing = await this.teams.store.viewable(emailDomains(user.emails ?? ''), user.id);
		const team = async (t: Team, access: Access) => {
			const features = await this.entitlements.team(t, user.id);
			return {
				slug: t.slug,
				name: t.name,
				access,
				docket: t.docket_state,
				mayFile: access !== 'viewer' && t.docket_state === 'ready' && features['knowledge.write'].on,
				reviews: access !== 'viewer' && features.reviews.on,
				portal: `${this.origin}${portalBase(t)}`
			};
		};
		return {
			schema: PORTAL_SCHEMA,
			teams: [...(await Promise.all(mine.map((t) => team(t, t.role)))), ...(await Promise.all(viewing.map((t) => team(t, 'viewer'))))]
		};
	}

	private overview(team: Team, access: Access, record: TeamRecord, user: User) {
		const person = personFor(record, user.github_login);
		const page = this.page(team);
		const counts: Record<string, number> = {};
		for (const r of record.resources.values()) counts[r.type] = (counts[r.type] ?? 0) + 1;
		return {
			schema: PORTAL_SCHEMA,
			team: { slug: team.slug, name: team.name, access, portal: `${this.origin}${portalBase(team)}` },
			you: { person: person?.id ?? null, owns: ownedBy(record, person).map((r) => ({ id: r.id, type: r.type, title: r.title, fullPage: page(r), notKnown: notKnownOf(record, r) })) },
			counts,
			latest: record.latest(10).map(({ resource, link, evidence }) => ({
				id: resource.id,
				type: resource.type,
				title: resource.title,
				...(link ? { rel: link.rel, target: link.target, targetTitle: record.title(link.target) } : {}),
				fullPage: page(resource),
				evidence: evidenceView(evidence)
			})),
			notKnown: [...record.resources.values()]
				.map((r) => ({ r, gaps: notKnownOf(record, r) }))
				.filter((x) => x.gaps.length)
				.slice(0, 25)
				.map(({ r, gaps }) => ({ id: r.id, type: r.type, title: r.title, notKnown: gaps, fullPage: page(r) })),
			readAt: new Date(record.readAt).toISOString()
		};
	}

	private one(team: Team, record: TeamRecord, user: User, id: string) {
		const r = record.get(id);
		if (!r) throw new Refused(404, 'not_recorded', `Not recorded in Docket: the team's record has no ${id.slice(0, 200)}.`);
		return { schema: PORTAL_SCHEMA, team: { slug: team.slug, name: team.name }, record: recordBasics(record, r, { person: personFor(record, user.github_login), fullPage: this.page(team) }), readAt: new Date(record.readAt).toISOString() };
	}

	private async ask(team: Team, record: TeamRecord, q: string) {
		const question = q.trim().slice(0, 300);
		if (!question) throw new Refused(400, 'bad_request', 'Ask something: ?q=');
		let matches;
		try {
			matches = await this.teams.search(team, question);
		} catch (err) {
			throw this.docketRefusal(err);
		}
		const page = this.page(team);
		const found = matches.map((m) => record.get(m.id)).filter((r) => !!r).slice(0, 5);
		return {
			schema: PORTAL_SCHEMA,
			q: question,
			// No model writes this: what the record holds for what Docket's search found, or that it holds nothing.
			notRecorded: found.length === 0,
			matches: found.map((r) => ({
				id: r.id,
				type: r.type,
				typeName: typeName(r.type),
				title: r.title,
				summary: summaryOf(r),
				fullPage: page(r),
				owners: record.out(r, 'owned_by').map(({ link, to }) => ({ id: link.target, title: to?.title ?? link.target, evidence: link.evidence.map(evidenceView) })),
				notKnown: notKnownOf(record, r)
			})),
			fullPortal: `${this.origin}${portalBase(team)}/chat?q=${encodeURIComponent(question)}`
		};
	}

	// ---- filing ----

	private async file(device: Device, user: User, team: Team, access: Access, raw: Buffer, ip: string) {
		if (access === 'viewer') throw new Refused(403, 'members_only', 'Only a member of this team can file into its dev portal.');
		if (!(await this.entitlements.team(team, user.id))['knowledge.write'].on) throw new Refused(403, 'not_entitled', 'Crews filing into the dev portal is not switched on for this team.');
		let push: Record<string, unknown>;
		try {
			const v = JSON.parse(raw.toString('utf8'));
			if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object');
			push = v as Record<string, unknown>;
		} catch {
			throw new Refused(400, 'bad_request', 'Expected a JSON object: { writer, facts }.');
		}
		if (push.schema !== undefined && push.schema !== FACTS_SCHEMA) throw new Refused(400, 'bad_request', `This gateway takes ${FACTS_SCHEMA}.`);
		const writer = checkWriter(push.writer);
		if (!writer) throw new Refused(400, 'bad_request', 'Say which crew is filing: writer, such as "firstmate (claude-code)".');
		const checked = checkFacts(push.facts, ontologyOf(team));
		if ('problems' in checked) throw new Refused(422, 'invalid_facts', 'Nothing was filed: fix these and push again.', { problems: checked.problems });
		let result;
		try {
			result = await this.teams.file(team, user.github_login ?? `user-${user.id.slice(0, 8)}`, writer, checked.facts);
		} catch (err) {
			throw this.docketRefusal(err);
		}
		await this.store.audit('team.facts.filed', {
			userId: user.id,
			deviceId: device.id,
			ip,
			detail: {
				team: team.id,
				writer,
				filed: result.filed.map((f) => f.id),
				...(result.refused ? { refused: result.refused.id } : {}),
				...(result.failed ? { failed: result.failed.id } : {})
			}
		});
		if (result.failed) throw new Refused(502, 'docket_error', `Docket said: ${result.failed.message}`, { filed: result.filed.map((f) => f.id), failed: result.failed });
		return { schema: FACTS_SCHEMA, ...result };
	}
}

async function body(req: IncomingMessage): Promise<Buffer> {
	const chunks: Buffer[] = [];
	let n = 0;
	for await (const chunk of req) {
		n += (chunk as Buffer).length;
		if (n > MAX_BODY) throw new Refused(413, 'too_large', `A push is at most ${MAX_BODY / 1024} KB.`);
		chunks.push(chunk as Buffer);
	}
	return Buffer.concat(chunks);
}
