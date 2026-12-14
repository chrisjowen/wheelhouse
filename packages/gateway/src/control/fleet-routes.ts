// The fleet routes (docs/design.md, "Fleets"): /fleets and making one, a fleet's home (its comms, where
// the fleet has them: docs/design.md, "Fleet comms") and getting started, its people, and /join, where
// invites wait. A fleet's pages answer only its members: to anyone else it is not
// there (404, the same as an address nobody has).
import { CloudPolicies, isLaunchWho } from '../cloud-policy.js';
import { KNOWLEDGE_WRITER, type Comms } from '../comms/comms.js';
import { fits } from '../entitlements/resolve.js';
import type { Entitlements } from '../entitlements/service.js';
import type { EventStore } from '../events/sources.js';
import { spendCap, type Hosted } from '../hosted/hosted.js';
import type { Mailer } from '../mail.js';
import type { Organization, OrgRole, Store, User } from '../store.js';
import { checkDomains } from '../teams/company.js';
import type { KnowledgeAccess } from '../teams/knowledge.js';
import type { Reviews } from '../teams/review-board.js';
import { checkStep } from '../teams/reviews.js';
import { checkFleetSlug, FLEET_ROLES, Fleets, managesPeople } from '../teams/fleets.js';
import type { Teams } from '../teams/service.js';
import { canInviteAs, canManage, checkAddress, inviteLogin, isRole, type Role, type Team, type TeamInvite } from '../teams/teams.js';
import { commsPage } from './comms-page.js';
import { firstmatesPage, groupMachines, machineStatus, mayRemove, yourMachinesPage, type MachineGroup, type ShipStatus } from './firstmates.js';
import { fleetHomePage, fleetInvitePage, joinListPage, newFleetPage, noFleetsPage, peoplePage, ROLE_LABEL } from './fleets.js';
import { html } from './html.js';
import { Flashes, OnceForms } from './once.js';
import { Refused } from '../ship-requests.js';
import { capCents, permissionsPage, type SourcesView } from './permissions.js';
import { CREW_SWITCHES } from './teams.js';
import type { PageKit, TeamCtx } from './team-routes.js';

/** The page kit, and JSON for the comms page's script. */
export interface FleetKit<C> extends PageKit<C> {
	json(c: C, status: number, body: unknown): void;
	/** Whether the request was sent as JSON (by a page's script) rather than by a plain form. */
	sentJson(c: C): boolean;
}

/** What a must-have step can have done to it from a fleet's Permissions page. */
type StepAction = 'up' | 'down' | 'block' | 'unblock' | 'remove';

/** What the Permissions page says once something on it is saved, by `?saved=`. */
const SAVED: Record<string, string> = {
	cloud: 'Saved. It applies to the next cloud machine anyone launches.',
	crews: 'Saved. Ships connected now get their new access at once.',
	knowledge: 'Saved. Ships connected now get their new access at once.',
	docket: 'Tried again: the team’s knowledge store is as it says below.',
	steps: 'Saved. Every PR shows its must-have steps as they are now.',
	company: 'Saved. Viewers are looked up by these domains from now on.'
};

/** How many people one fleet's form invites at once. */
export const MAX_EMAILS = 20;
export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const slugFrom = (name: string) =>
	name
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/, '');

/** The token in a pasted invite link (…/join/<token> or …/teams/join/<token>), or the token itself. */
export function inviteToken(raw: string): string | undefined {
	const v = raw.trim();
	const m = /(?:^|\/join\/)([A-Za-z0-9_-]{20,64})\/?(?:[?#].*)?$/.exec(v);
	return m?.[1];
}

/** What making and mailing an invite to a fleet needs. */
export interface InviteKit {
	teams: Teams;
	store: Store;
	origin: string;
	brandName: string;
	mailer?: Mailer;
}

/**
 * Makes an invite on a fleet's home team and, for an email address, mails its link: from the fleet's
 * People page, or as a fleet is made, there or from Wheelhouse (src/fleets-api.ts). Answers the link.
 */
export async function inviteToFleet(
	kit: InviteKit,
	by: Pick<User, 'id' | 'name'>,
	ip: string,
	fleet: Organization,
	teamId: string,
	address: string,
	role: Role
): Promise<{ link: string; mailed: boolean; invite: TeamInvite }> {
	const { invite, token } = await kit.teams.store.createInvite(teamId, { role, kind: address ? 'person' : 'link', address, createdBy: by.id });
	await kit.store.audit('fleet.invite.created', { userId: by.id, ip, detail: { fleet: fleet.id, team: teamId, invite: invite.id, kind: invite.kind, role } });
	const link = `${kit.origin}/join/${token}`;
	let mailed = false;
	if (address && !inviteLogin(address) && kit.mailer) {
		try {
			await kit.mailer.send({
				to: address,
				subject: `${by.name} invited you to ${fleet.name} on ${kit.brandName}`,
				text: `${by.name} invited you to join ${fleet.name} on ${kit.brandName}, as ${ROLE_LABEL[role].toLowerCase()}.\n\nOpen this link to join:\n${link}\n\nIt works once and lasts 7 days. If you weren't expecting it, ignore this email.\n`
			});
			mailed = true;
		} catch (err) {
			console.error('fleets: mailing an invite:', (err as Error).message);
		}
	}
	return { link, mailed, invite };
}

/**
 * The invite behind a token, its team and fleet, and whether this person may use it, or why not:
 * the link is the secret, as a team's is, and one named for a GitHub login is that account's alone.
 * Undefined when it expired, was cancelled or used.
 */
export async function usableInvite(
	teams: Teams,
	store: Store,
	entitlements: Entitlements,
	token: string,
	user: Pick<User, 'github_login'>
): Promise<{ invite: TeamInvite; team: Team; fleet: Organization; refused?: string } | undefined> {
	const invite = await teams.store.usableInvite(token);
	const team = invite && (await teams.store.get(invite.team_id));
	const fleet = team && (await store.getOrg(team.org_id));
	if (!invite || !team || !fleet) return undefined;
	if (!(await entitlements.team(team)).teams.on) return { invite, team, fleet, refused: 'Teams are disabled for this fleet.' };
	const login = invite.kind === 'person' ? inviteLogin(invite.address) : undefined;
	if (login && login !== (user.github_login ?? '').toLowerCase()) {
		return { invite, team, fleet, refused: `This invite is for the GitHub account @${login}. Sign in with that account to use it.` };
	}
	return { invite, team, fleet };
}

export class FleetRoutes<C extends TeamCtx> {
	readonly fleets: Fleets;
	private forms = new OnceForms<string>();
	private created = new Flashes<{ link: string; address: string; role: Role; mailed: boolean }>();
	private saved = new Flashes<string>();
	private policies: CloudPolicies;
	/** The gateway's cloud machines, for what was launched for a fleet this month. */
	hosted?: Hosted;
	/** The fleets' event sources, on a gateway with a capture host (docs/events.md). */
	events?: EventStore;
	/** The fleets' comms, each fleet's default page where it has them (docs/design.md, "Fleet comms"). */
	comms?: Comms;
	/** Reviews between ships, for the must-have steps on a fleet's Permissions page. */
	reviews?: Reviews;
	/** Ships' knowledge access, for taking one's away from a team, with Docket connected. */
	knowledge?: KnowledgeAccess;

	constructor(
		private teams: Teams,
		private store: Store,
		private entitlements: Entitlements,
		private kit: FleetKit<C>,
		private origin: string,
		private brandName: string,
		/** Whether this gateway takes events, so a fleet's list offers them. */
		private eventsOn: boolean,
		private mailer?: Mailer,
		/** A ship's status now, from its socket; offline for every ship without one. */
		private shipStatus: (deviceId: string) => ShipStatus = () => ({ word: 'Offline', tone: 'off' })
	) {
		this.fleets = new Fleets(store.db, teams);
		this.policies = new CloudPolicies(store.db, () => store.now());
	}

	/** /start for someone in no fleet yet; undefined when they are in one (the machines start page then). */
	async start(c: C): Promise<boolean> {
		const user = c.auth!.user;
		if ((await this.fleets.visible(user.id)).length) return false;
		this.kit.page(c, 'Get started', noFleetsPage({ name: user.name, waiting: (await this.fleets.waitingFor(user)).length }), { active: 'fleet' });
		return true;
	}

	/**
	 * Where Fleetyard opens for them (docs/design.md, "Fleetyard opens on your fleet"): the fleet they last
	 * opened, else their first organisation fleet with comms, else their first fleet, as /fleets does, or
	 * with none, /start to make or join one.
	 */
	async landing(userId: string, last?: string): Promise<string> {
		const fleets = await this.fleets.visible(userId);
		if (last && fleets.some((f) => f.slug === last)) return `/fleets/${last}`;
		for (const f of fleets) {
			const fleet = f.kind === 'company' ? await this.fleets.of(f.slug, userId) : undefined;
			if (fleet && this.comms && !(await this.comms.off(fleet, userId))) return `/fleets/${fleet.slug}`;
		}
		return fleets[0] ? `/fleets/${fleets[0].slug}` : '/start';
	}

	/** Handles a signed-in request under /fleets, /join or /account/machines; false when the path isn't one of these. */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		if (!(p === '/fleets' || p.startsWith('/fleets/') || p === '/join' || p.startsWith('/join/') || p === '/account/machines' || p.startsWith('/account/machines/'))) return false;
		const user = c.auth!.user;
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		if (method === 'GET' && p === '/account/machines') return done(this.yourMachines(c));
		const g = /^\/account\/machines\/([0-9a-f-]{36})\/fleets\/([a-z0-9][a-z0-9._-]{0,62})$/.exec(p);
		if (g && method === 'POST') return done(this.switchGrant(c, g[1]!, g[2]!, body.on === '1'));
		if (p.startsWith('/account/machines')) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		if (method === 'GET' && (p === '/fleets' || p === '/fleets/')) return done(this.index(c));
		if (method === 'GET' && p === '/fleets/new') return done(this.newForm(c));
		if (method === 'POST' && p === '/fleets') return done(this.create(c, body));

		if (method === 'GET' && p === '/join') return done(this.joinList(c));
		if (method === 'POST' && p === '/join') return done(this.joinLink(c, body));
		let m = /^\/join\/invites\/([0-9a-f-]{36})\/(accept|decline)$/.exec(p);
		if (m && method === 'POST') return done(this.answer(c, m[1]!, m[2] as 'accept' | 'decline'));
		m = /^\/join\/([A-Za-z0-9_-]{20,64})$/.exec(p);
		if (m && method === 'GET') return done(this.joinShow(c, m[1]!));
		if (m && method === 'POST') return done(this.joinAccept(c, m[1]!));

		m = /^\/fleets\/([a-z0-9][a-z0-9._-]{0,62})(\/.*)?$/.exec(p);
		if (!m) return false;
		const fleet = await this.fleets.of(m[1]!, user.id);
		if (!fleet) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		const rest = m[2] ?? '';
		const org = fleet.kind === 'company';
		if (method === 'GET' && (rest === '' || rest === '/')) return done(this.home(c, fleet));
		if (method === 'GET' && rest === '/start') return done(this.gettingStarted(c, fleet));
		const k = /^\/comms(?:\/(read|heads-down|snapshot|questions|hide))?$/.exec(rest);
		if (k && method === 'POST' && k[1] !== 'snapshot') return done(this.commsPost(c, fleet, k[1] as 'read' | 'heads-down' | 'questions' | 'hide' | undefined, body));
		const kn = /^\/comms\/([0-9a-f-]{36})\/knowledge$/.exec(rest);
		if (kn && method === 'POST') return done(this.commsKnowledge(c, fleet, kn[1]!, body));
		if (k && method === 'GET' && (k[1] === undefined || k[1] === 'snapshot')) return done(this.commsGet(c, fleet, k[1] === 'snapshot'));
		if (method === 'GET' && rest === '/firstmates') return done(this.firstmates(c, fleet));
		if (method === 'GET' && rest === '/permissions') return done(this.permissions(c, fleet));
		if (method === 'POST' && rest === '/permissions/cloud') return done(this.saveCloud(c, fleet, body));
		if (!org) return done(this.kit.message(c, 404, 'Not found', 'A personal fleet has no people to manage.'));
		if (method === 'POST' && rest === '/company') return done(this.saveCompany(c, fleet, body));
		const st = /^(?:\/teams\/([a-z0-9-]{1,40}))?\/steps(?:\/([0-9a-f-]{36})\/(up|down|block|unblock|remove))?$/.exec(rest);
		if (st && method === 'POST') return done(this.saveSteps(c, fleet, st[1], st[2] ? { id: st[2], action: st[3] as StepAction } : undefined, body));
		const tk = /^\/teams\/([a-z0-9-]{1,40})\/(?:knowledge\/([0-9a-f-]{36})\/(block|allow)|docket\/retry)$/.exec(rest);
		if (tk && method === 'POST') return done(this.teamKnowledge(c, fleet, tk[1]!, tk[2] ? { deviceId: tk[2], action: tk[3] as 'block' | 'allow' } : undefined));
		const f = /^\/firstmates\/([0-9a-f-]{36})\/(remove|connect)$/.exec(rest);
		if (f && method === 'POST') return done(f[2] === 'remove' ? this.removeMachine(c, fleet, f[1]!) : this.connectMachine(c, fleet, f[1]!));
		if (method === 'GET' && rest === '/people') return done(this.people(c, fleet));
		if (method === 'POST' && rest === '/invites') return done(this.invite(c, fleet, body));
		let r = /^\/invites\/([0-9a-f-]{36})\/revoke$/.exec(rest);
		if (r && method === 'POST') return done(this.revoke(c, fleet, r[1]!));
		r = /^\/people\/([0-9a-f-]{36})\/(role|remove)$/.exec(rest);
		if (r && method === 'POST') return done(r[2] === 'role' ? this.setRole(c, fleet, r[1]!, body) : this.remove(c, fleet, r[1]!));
		if (method === 'POST' && rest === '/leave') return done(this.leave(c, fleet));
		return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
	}

	// ---- your fleets, and making one ----

	/** /fleets: your first fleet's home, or /start with none. */
	private async index(c: C) {
		const first = (await this.fleets.visible(c.auth!.user.id))[0];
		this.kit.redirect(c, first ? `/fleets/${first.slug}` : '/start');
	}

	private async newForm(c: C, form?: { values?: Record<string, string>; error?: string; status?: number }) {
		const user = c.auth!.user;
		const { teams, knowledge } = await this.entitlements.personal(user.id);
		const canMake = teams.on && fits(teams.limits.teams, await this.teams.store.countMadeBy(user.id));
		const body = newFleetPage({
			once: this.forms.issue(c.auth!.session.id),
			personalOpen: await this.fleets.canChoosePersonal(user.id),
			canMake,
			docketOn: knowledge.on,
			values: form?.values,
			error: form?.error
		});
		this.kit.page(c, 'New fleet', body, { active: 'fleet', status: form?.status, narrow: true });
	}

	private async create(c: C, body: Record<string, unknown>) {
		const user = c.auth!.user;
		const kind = body.kind === 'personal' ? 'personal' : 'team';
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60);
		const slug = (String(body.slug ?? '').trim().toLowerCase() || slugFrom(name)).slice(0, 40);
		const rawEmails = String(body.emails ?? '').slice(0, 2000);
		const values = { kind, name, slug, emails: rawEmails };
		const again = (error: string, status = 400) => this.newForm(c, { values, error, status });

		if (kind === 'personal') {
			const made = this.forms.run(body.once, c.auth!.session.id, async () => {
				if (!(await this.fleets.canChoosePersonal(user.id))) return '';
				const fleet = await this.fleets.choosePersonal(user.id);
				await this.store.audit('fleet.created', { userId: user.id, ip: c.ip, detail: { fleet: fleet!.id, kind: 'personal' } });
				return `/fleets/${fleet!.slug}`;
			});
			if (!made) return this.kit.message(c, 409, 'Not made', html`This form is out of date. <a href="/fleets/new">Open it again</a> and try again.`);
			const to = await made;
			if (!to) return again('You have a personal fleet already.', 409);
			return this.kit.redirect(c, to);
		}

		if (!name) return again('Give the fleet a name.');
		const bad = checkFleetSlug(slug);
		if (bad) return again(bad, bad === 'That address is taken.' ? 409 : 400);
		const emails = [...new Set(rawEmails.split(/[\s,;]+/).map((e) => e.trim().toLowerCase()).filter(Boolean))];
		const notEmail = emails.find((e) => !EMAIL.test(e) || e.length > 200);
		if (notEmail) return again(`"${notEmail}" is not an email address.`);
		if (emails.length > MAX_EMAILS) return again(`Invite up to ${MAX_EMAILS} people here; invite more from People.`);
		const made = this.forms.run(body.once, c.auth!.session.id, async () => {
			const { teams } = await this.entitlements.personal(user.id);
			if (!teams.on) return 'disabled';
			const result = await this.fleets.create(name, slug, user, teams.limits.teams, async (team) => (await this.entitlements.team(team)).knowledge.on);
			if (typeof result === 'string') return result;
			await this.store.audit('fleet.created', { userId: user.id, ip: c.ip, detail: { fleet: result.fleet.id, kind: 'team', slug, team: result.team.id, docket: result.team.docket_state } });
			for (const address of emails) await this.sendInvite(c, result.fleet, result.team.id, address, 'member');
			return `/fleets/${result.fleet.slug}`;
		});
		if (!made) return this.kit.message(c, 409, 'Not made', html`This form is out of date. <a href="/fleets/new">Open it again</a> and try again.`);
		const result = await made;
		if (result === 'taken') return again('That address is taken.', 409);
		if (result === 'limit') return again('You have made as many team fleets as one person can.', 403);
		if (result === 'disabled') return this.kit.message(c, 403, 'Fleets unavailable', 'Making team fleets is turned off for your account.');
		this.kit.redirect(c, result);
	}

	// ---- a fleet's home and people ----

	/** A fleet's home: its comms, where it has them, otherwise getting started. */
	private async home(c: C, fleet: Organization & { role: OrgRole }) {
		const user = c.auth!.user;
		if (this.comms && !(await this.comms.off(fleet, user.id))) {
			const snapshot = await this.comms.snapshot(fleet, user.id);
			const asked = c.url.searchParams.get('topic');
			const topic = snapshot.topics.find((t) => t.id === asked) ?? snapshot.topics.find((t) => t.kind === 'crew_room')!;
			// Opening a topic reads it.
			if (topic.unread) {
				await this.comms.store.markRead(fleet.id, user.id, topic.id, topic.lastCursor);
				Object.assign(topic, { read: topic.lastCursor, unread: false });
			}
			// Fleetyard v1 has no getting-started page: its fleet page is where a fleet starts.
			const start = c.v1 ? undefined : `/fleets/${fleet.slug}/start`;
			const body = commsPage({ snapshot, topic: topic.id, picked: !!asked && topic.id === asked, base: `/fleets/${fleet.slug}`, me: user.id, now: this.store.now(), start });
			return this.kit.page(c, fleet.name, body, { active: 'fleet' });
		}
		return this.gettingStarted(c, fleet);
	}

	/**
	 * The fleet's comms as JSON, for the page's <fleet-comms> (static/fleet-comms.js): from scratch, or after
	 * a cursor (`?after=`), as the signed API answers them (protocol.md §6.14).
	 */
	private async commsGet(c: C, fleet: Organization & { role: OrgRole }, snapshot: boolean) {
		const user = c.auth!.user;
		try {
			if (!this.comms) throw new Refused(404, 'not_found', 'There is nothing here.');
			await this.comms.gate(fleet, user.id);
			if (snapshot) return this.kit.json(c, 200, { ...(await this.comms.snapshot(fleet, user.id)), me: user.id });
			const after = c.url.searchParams.get('after');
			return this.kit.json(c, 200, await this.comms.since(fleet, user.id, after === null || after === '' ? undefined : Number(after)));
		} catch (err) {
			if (!(err instanceof Refused)) throw err;
			return this.kit.json(c, err.status, { error: err.message, code: err.code });
		}
	}

	/**
	 * A message from Fleetyard's page (on a question, an answer where it says so), a question, how far its
	 * person has read a topic, their Heads down switch, or, for an owner or admin, a post hidden: as JSON
	 * for the page's script, or from the plain form, back to the topic. Everyone with the fleet open sees it
	 * through their socket.
	 */
	private async commsPost(c: C, fleet: Organization & { role: OrgRole }, what: 'read' | 'heads-down' | 'questions' | 'hide' | undefined, body: Record<string, unknown>) {
		const user = c.auth!.user;
		const asJson = this.kit.sentJson(c);
		const base = `/fleets/${fleet.slug}`;
		try {
			if (!this.comms) throw new Refused(404, 'not_found', 'There is nothing here.');
			await this.comms.gate(fleet, user.id);
			if (what === 'heads-down') {
				const on = typeof body.on === 'string' ? body.on === '1' : body.on;
				const r = await this.comms.headsDown(fleet, user.id, { on });
				return asJson ? this.kit.json(c, 200, r) : this.kit.redirect(c, typeof body.topic === 'string' && body.topic ? `${base}?topic=${encodeURIComponent(body.topic)}` : base);
			}
			if (what === 'read') return this.kit.json(c, 200, await this.comms.read(fleet, user.id, body));
			if (what === 'hide') {
				const r = await this.comms.hide(fleet, user.id, { cursor: typeof body.cursor === 'string' ? Number(body.cursor) : body.cursor });
				if (!r.replay) await this.store.audit('fleet.comms.post_hidden', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, topic: r.post.topic, post: r.post.cursor, author: r.post.actor?.id ?? null, via: 'fleetyard' } });
				return asJson ? this.kit.json(c, 200, r) : this.kit.redirect(c, `${base}?topic=${encodeURIComponent(r.post.topic)}`);
			}
			if (what === 'questions') {
				const r = await this.comms.askQuestion(fleet, user.id, { title: body.title, text: body.text || undefined, clientId: body.clientId || undefined });
				return asJson ? this.kit.json(c, 201, r) : this.kit.redirect(c, `${base}?topic=${encodeURIComponent(r.topic.id)}`);
			}
			const topic = typeof body.topic === 'string' && body.topic ? body.topic : undefined;
			// The plain form's checkbox says "1"; the script says true.
			const answer = body.answer === '1' || body.answer === true ? true : undefined;
			const r = await this.comms.post(fleet, user.id, { text: body.text, topic, answer, clientId: body.clientId || undefined });
			return asJson ? this.kit.json(c, 201, r) : this.kit.redirect(c, topic ? `${base}?topic=${encodeURIComponent(topic)}` : base);
		} catch (err) {
			if (!(err instanceof Refused)) throw err;
			if (asJson) return this.kit.json(c, err.status, { error: err.message, code: err.code });
			return this.kit.message(c, err.status, 'Not posted', err.message);
		}
	}

	/**
	 * Saves an answer in one of the fleet's questions to its Docket (Comms.saveKnowledge), from Fleetyard's
	 * page: as JSON for the page's script, or from the plain form, back to the question.
	 */
	private async commsKnowledge(c: C, fleet: Organization & { role: OrgRole }, topicId: string, body: Record<string, unknown>) {
		const user = c.auth!.user;
		const asJson = this.kit.sentJson(c);
		const back = `/fleets/${fleet.slug}?topic=${encodeURIComponent(topicId)}`;
		try {
			if (!this.comms) throw new Refused(404, 'not_found', 'There is nothing here.');
			await this.comms.gate(fleet, user.id);
			const answer = typeof body.answer === 'string' ? Number(body.answer) : body.answer;
			const r = await this.comms.saveKnowledge(fleet, user.id, topicId, { answer });
			await this.store.audit('team.facts.filed', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, team: r.team.id, writer: KNOWLEDGE_WRITER, filed: [r.fact], topic: topicId, via: 'fleetyard' } });
			return asJson ? this.kit.json(c, 201, r) : this.kit.redirect(c, back);
		} catch (err) {
			if (!(err instanceof Refused)) throw err;
			if (asJson) return this.kit.json(c, err.status, { error: err.message, code: err.code });
			return this.kit.message(c, err.status, 'Not saved', err.message);
		}
	}

	/** A fleet's getting-started list: what it is, your role, and what to do next. */
	private async gettingStarted(c: C, fleet: Organization & { role: OrgRole }) {
		const body = fleetHomePage({ fleet, progress: await this.fleets.progress(fleet), eventsOn: this.eventsOn, cloudSet: (await this.policies.of(fleet)).saved });
		this.kit.page(c, fleet.name, body, { active: 'fleet' });
	}

	// ---- a fleet's permissions ----

	/** What the fleet's crews may do with its knowledge, its cloud policy and cap, and its event sources. */
	private async permissions(c: C, fleet: Organization & { role: OrgRole }, error?: string, status = 200) {
		const user = c.auth!.user;
		const teams: Parameters<typeof permissionsPage>[0]['teams'] = [];
		for (const team of await this.fleets.teamsOf(fleet.id)) {
			const role = await this.teams.store.roleOf(team.id, user.id);
			if (!role) continue;
			const features = await this.entitlements.team(team);
			const crews = Object.fromEntries(CREW_SWITCHES.map((s) => [s.key, features[s.key]])) as Parameters<typeof permissionsPage>[0]['teams'][number]['crews'];
			const manage = canManage(role)
				? {
						ships: this.knowledge ? await this.knowledge.ships(team.id) : [],
						blocked: this.knowledge ? await this.knowledge.blocked(team.id) : [],
						steps: this.reviews ? await this.reviews.store.teamSteps(team.id) : [],
						retry: !!this.teams.docket && team.docket_state !== 'ready' && team.docket_state !== 'pending'
					}
				: undefined;
			teams.push({ team, role, crews, manage });
		}
		const company =
			fleet.kind === 'company' && (await this.teams.companies.mayChange(fleet.id, user.id))
				? { domains: await this.teams.companies.domainsOf(fleet.id), steps: this.reviews ? await this.reviews.store.companySteps(fleet.id) : [] }
				: undefined;
		const ents = await this.entitlements.of(fleet.id, { userId: user.id });
		const events: SourcesView = !this.events
			? { on: false, why: 'This gateway takes no events.', sources: [] }
			: !ents.events.on
				? { on: false, why: `Events are off for ${fleet.name}.`, sources: [] }
				: { on: true, sources: await this.events.list(fleet.id) };
		const saved = c.url.searchParams.get('saved');
		const body = permissionsPage({
			fleet,
			manage: managesPeople(fleet.role),
			teams,
			company,
			policy: await this.policies.of(fleet),
			spentCents: this.hosted ? await this.hosted.launchedSpend(fleet.id) : 0,
			planCap: spendCap(await this.entitlements.personal(user.id)),
			events,
			saved: error || !saved ? undefined : SAVED[saved],
			error
		});
		this.kit.page(c, `${fleet.name} permissions`, body, { active: 'permissions', status });
	}

	/** A team of this fleet that this person is an owner or admin of, for changing it from the fleet's Permissions page. */
	private async managedTeam(c: C, fleet: Organization & { role: OrgRole }, slug: string): Promise<Team | string> {
		const team = await this.teams.store.bySlug(slug);
		if (!team || team.org_id !== fleet.id) return 'There is no such team in this fleet.';
		const role = await this.teams.store.roleOf(team.id, c.auth!.user.id);
		return role && canManage(role) ? team : 'Only the team’s owners and admins change that.';
	}

	/** The company fleet's name and email domains: anyone with a verified email at one reads its knowledge as a Viewer (docs/teams.md). */
	private async saveCompany(c: C, fleet: Organization & { role: OrgRole }, body: Record<string, unknown>) {
		if (!(await this.teams.companies.mayChange(fleet.id, c.auth!.user.id))) return this.permissions(c, fleet, 'Only an owner or admin of the fleet changes its name and domains.', 403);
		const name = String(body.name ?? '').trim().replace(/\s+/g, ' ').slice(0, 60) || fleet.name;
		const domains = checkDomains(String(body.domains ?? ''));
		if (!Array.isArray(domains)) return this.permissions(c, fleet, domains.error, 400);
		if ((await this.teams.companies.setDomains(fleet.id, name, domains)) === 'taken') return this.permissions(c, fleet, 'Another fleet already uses one of those domains.', 409);
		await this.store.audit('company.domains.changed', { userId: c.auth!.user.id, ip: c.ip, detail: { company: fleet.id, name, domains } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/permissions?saved=company#company`);
	}

	/**
	 * Must-have steps (docs/teams.md, "Reviews between ships"): the company fleet's for every team, which
	 * only its owners and admins change, or one team's own, which only that team's owners and admins change.
	 * Adds one, or moves, blocks merges on, stops blocking or removes one.
	 */
	private async saveSteps(c: C, fleet: Organization & { role: OrgRole }, teamSlug: string | undefined, change: { id: string; action: StepAction } | undefined, body: Record<string, unknown>) {
		const user = c.auth!.user;
		if (!this.reviews) return this.permissions(c, fleet, 'Reviews between ships aren’t on this gateway.', 404);
		const store = this.reviews.store;
		let team: Team | undefined;
		if (teamSlug) {
			const t = await this.managedTeam(c, fleet, teamSlug);
			if (typeof t === 'string') return this.permissions(c, fleet, t, 403);
			team = t;
		} else if (!(await this.teams.companies.mayChange(fleet.id, user.id))) {
			return this.permissions(c, fleet, 'Only an owner or admin of the fleet changes the steps every team gets.', 403);
		}
		const detail = { fleet: fleet.id, team: team?.id ?? null, scope: team ? 'team' : 'company' };
		if (change) {
			const { id, action } = change;
			const changed =
				action === 'remove'
					? !!(team ? await store.removeStep(team.id, id) : await store.removeCompanyStep(fleet.id, id))
					: action === 'block' || action === 'unblock'
						? team
							? await store.setBlocks(team.id, id, action === 'block')
							: await store.setCompanyBlocks(fleet.id, id, action === 'block')
						: team
							? await store.moveStep(team.id, id, action)
							: await store.moveCompanyStep(fleet.id, id, action);
			if (changed) await this.store.audit('team.passage.changed', { userId: user.id, ip: c.ip, detail: { ...detail, step: id, [action === 'remove' ? 'removed' : 'changed']: action } });
		} else {
			const step = checkStep({ label: body.label, check: body.check, about: body.about });
			if ('error' in step) return this.permissions(c, fleet, step.error, 400);
			const s = { ...step, blocksMerge: body.blocks === '1' || body.blocks === 'on' };
			const added = team ? await store.addStep(team.id, s, user.id) : await store.addCompanyStep(fleet.id, s, user.id);
			if (added === 'full') return this.permissions(c, fleet, 'That list has as many must-have steps as it can.', 409);
			if (added === 'taken') return this.permissions(c, fleet, 'Another step already reads that check.', 409);
			await this.store.audit('team.passage.changed', { userId: user.id, ip: c.ip, detail: { ...detail, added: added.id, label: added.label, check: added.check_name, blocksMerge: added.blocks_merge } });
		}
		this.kit.redirect(c, `/fleets/${fleet.slug}/permissions?saved=steps#steps`);
	}

	/** A team's owner or admin takes a ship's knowledge access away or gives it back, or makes the team's knowledge store again. */
	private async teamKnowledge(c: C, fleet: Organization & { role: OrgRole }, teamSlug: string, ship?: { deviceId: string; action: 'block' | 'allow' }) {
		const user = c.auth!.user;
		const team = await this.managedTeam(c, fleet, teamSlug);
		if (typeof team === 'string') return this.permissions(c, fleet, team, 403);
		if (!ship) {
			if (!this.teams.docket) return this.permissions(c, fleet, 'Docket isn’t connected to this gateway, so there is nothing to try again.', 409);
			if (!(await this.entitlements.team(team)).knowledge.on) return this.permissions(c, fleet, 'Team knowledge is off for this team.', 403);
			if (team.docket_state !== 'ready') {
				await this.teams.provision(team);
				await this.store.audit('team.docket.retried', { userId: user.id, ip: c.ip, detail: { team: team.id, state: team.docket_state } });
			}
			return this.kit.redirect(c, `/fleets/${fleet.slug}/permissions?saved=docket#knowledge`);
		}
		if (!this.knowledge?.on) return this.permissions(c, fleet, 'Docket isn’t connected to this gateway, so no ship has knowledge access.', 409);
		const changed = ship.action === 'block' ? await this.knowledge.block(team, ship.deviceId, user.id) : await this.knowledge.unblock(team, ship.deviceId);
		if (ship.action === 'block' && !changed) return this.permissions(c, fleet, 'That ship isn’t one of this team’s members’.', 404);
		if (changed) await this.store.audit(ship.action === 'block' ? 'team.knowledge.blocked' : 'team.knowledge.allowed', { userId: user.id, deviceId: ship.deviceId, ip: c.ip, detail: { team: team.id } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/permissions?saved=knowledge#knowledge`);
	}

	/** An owner or admin sets the fleet's cloud policy: on or off, who may launch, its monthly cap, ephemeral by default. */
	private async saveCloud(c: C, fleet: Organization & { role: OrgRole }, body: Record<string, unknown>) {
		if (!managesPeople(fleet.role)) return this.permissions(c, fleet, 'Only an owner or admin changes the cloud policy.', 403);
		if (!isLaunchWho(body.who)) return this.permissions(c, fleet, 'Choose who may launch.', 400);
		const cap = capCents(body.cap);
		if (cap === undefined) return this.permissions(c, fleet, 'The cap is a whole number of dollars, up to $10,000, or empty for none.', 400);
		const policy = { enabled: body.enabled === '1', who: body.who, capCents: cap, ephemeralDefault: body.ephemeral === '1' };
		await this.policies.set(fleet.id, policy, c.auth!.user.id);
		await this.store.audit('fleet.cloud_policy.changed', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, ...policy } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/permissions?saved=cloud#cloud`);
	}

	private async people(c: C, fleet: Organization & { role: OrgRole }, error?: string, status = 200) {
		const body = peoplePage({
			fleet,
			me: c.auth!.user.id,
			people: await this.fleets.people(fleet.id),
			invites: managesPeople(fleet.role) ? await this.fleets.liveInvites(fleet.id) : [],
			once: this.forms.issue(c.auth!.session.id),
			created: this.created.take(c.url.searchParams.get('created'), c.auth!.session.id),
			error
		});
		this.kit.page(c, `${fleet.name} people`, body, { active: 'people', status });
	}

	/** Makes an invite on the fleet's home team and, for an email address, mails its link. Answers the link. */
	private sendInvite(c: C, fleet: Organization, teamId: string, address: string, role: Role): Promise<{ link: string; mailed: boolean; invite: TeamInvite }> {
		const kit = { teams: this.teams, store: this.store, origin: this.origin, brandName: this.brandName, mailer: this.mailer };
		return inviteToFleet(kit, c.auth!.user, c.ip, fleet, teamId, address, role);
	}

	private async invite(c: C, fleet: Organization & { role: OrgRole }, body: Record<string, unknown>) {
		const user = c.auth!.user;
		const actor = fleet.role === 'billing' ? 'member' : fleet.role;
		const role = isRole(body.role) ? body.role : 'member';
		if (!managesPeople(fleet.role) || !canInviteAs(actor, role)) return this.people(c, fleet, 'You can’t make that invite.', 403);
		const rawAddress = String(body.address ?? '').trim();
		const address = rawAddress ? checkAddress(rawAddress) : '';
		if (typeof address !== 'string') return this.people(c, fleet, address.error, 400);
		const home = await this.fleets.homeTeam(fleet.id);
		if (!home) return this.people(c, fleet, 'This fleet has no team to invite to.', 409);
		const max = (await this.entitlements.team(home, user.id)).teams.limits.invites;
		const made = this.forms.run(body.once, c.auth!.session.id, async () => {
			if (!fits(max, (await this.fleets.liveInvites(fleet.id)).length)) return 'full';
			const sent = await this.sendInvite(c, fleet, home.id, address, role);
			const flash = this.created.put(c.auth!.session.id, { link: sent.link, address, role, mailed: sent.mailed });
			return `/fleets/${fleet.slug}/people?created=${flash}`;
		});
		if (!made) return this.people(c, fleet, 'This form is out of date: try again.', 409);
		const result = await made;
		if (result === 'full') return this.people(c, fleet, `A fleet can have ${max} invites waiting at once. Cancel some first.`, 409);
		this.kit.redirect(c, result);
	}

	private async revoke(c: C, fleet: Organization & { role: OrgRole }, inviteId: string) {
		if (!managesPeople(fleet.role)) return this.people(c, fleet, 'Only owners and admins cancel invites.', 403);
		// Scoped to this fleet's teams: an invite id from another fleet cancels nothing.
		if (await this.fleets.revokeInvite(fleet.id, inviteId)) {
			await this.store.audit('fleet.invite.revoked', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, invite: inviteId } });
		}
		this.kit.redirect(c, `/fleets/${fleet.slug}/people`);
	}

	private async setRole(c: C, fleet: Organization & { role: OrgRole }, userId: string, body: Record<string, unknown>) {
		if (fleet.role !== 'owner') return this.people(c, fleet, 'Only owners change roles.', 403);
		const role = body.role;
		if (!(FLEET_ROLES as readonly unknown[]).includes(role)) return this.people(c, fleet, 'Pick a role.', 400);
		if (userId === c.auth!.user.id) return this.people(c, fleet, 'Ask another owner to change your own role.', 400);
		const before = await this.store.orgRole(fleet.id, userId);
		const r = await this.fleets.setRole(fleet.id, userId, role as Role);
		if (r === 'missing') return this.people(c, fleet, 'They are not in this fleet.', 404);
		if (r === 'last-owner') return this.people(c, fleet, 'A fleet needs an owner: make someone else owner first.', 409);
		if (typeof r === 'object') return this.people(c, fleet, `They are the only owner of ${r.teamOwner}: make someone else its owner first.`, 409);
		await this.store.audit('fleet.role.changed', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, member: userId, from: before, to: role } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/people`);
	}

	private async remove(c: C, fleet: Organization & { role: OrgRole }, userId: string) {
		const target = await this.store.orgRole(fleet.id, userId);
		if (!target) return this.people(c, fleet, 'They are not in this fleet.', 404);
		const may = fleet.role === 'owner' || (fleet.role === 'admin' && (target === 'member' || target === 'billing'));
		if (!may || userId === c.auth!.user.id) return this.people(c, fleet, 'You can’t remove them.', 403);
		const r = await this.fleets.remove(fleet.id, userId, c.auth!.user.id);
		if (r === 'last-owner') return this.people(c, fleet, 'A fleet needs an owner: make someone else owner first.', 409);
		if (typeof r === 'object') return this.people(c, fleet, `They are the only owner of ${r.teamOwner}: make someone else its owner first.`, 409);
		if (r === 'removed') {
			// Their machines leave with them: the fleet's grants on them end (docs/design.md, "Machines as grants").
			await this.store.grants.removePerson(fleet.id, userId, c.auth!.user.id);
			await this.store.audit('fleet.member.removed', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id, member: userId, role: target } });
		}
		this.kit.redirect(c, `/fleets/${fleet.slug}/people`);
	}

	private async leave(c: C, fleet: Organization & { role: OrgRole }) {
		const r = await this.fleets.remove(fleet.id, c.auth!.user.id);
		if (r === 'last-owner') return this.people(c, fleet, 'You are the only owner: make someone else owner before you leave.', 409);
		if (typeof r === 'object') return this.people(c, fleet, `You are the only owner of ${r.teamOwner}: make someone else its owner first.`, 409);
		await this.store.grants.removePerson(fleet.id, c.auth!.user.id, c.auth!.user.id);
		await this.store.audit('fleet.left', { userId: c.auth!.user.id, ip: c.ip, detail: { fleet: fleet.id } });
		this.kit.redirect(c, '/fleets');
	}

	// ---- machines as grants (docs/design.md, "Machines as grants") ----

	/** A machine's status: the best of its identities', with their tasks together. */
	private status(m: MachineGroup): ShipStatus {
		return machineStatus(m, this.shipStatus);
	}

	/** The machines of yours, grouped, and which of them each fleet has. */
	private async mine(userId: string) {
		const [machines, grants] = await Promise.all([this.store.grants.machinesOf(userId), this.store.grants.grantsOf(userId)]);
		return { machines: groupMachines(machines), on: (m: MachineGroup, orgId: string) => m.ids.some((id) => grants.has(`${orgId} ${id}`)) };
	}

	private async firstmates(c: C, fleet: Organization & { role: OrgRole }, error?: string, status = 200) {
		const me = c.auth!.user.id;
		const org = fleet.kind === 'company';
		// A personal fleet is its owner's own: every machine of theirs is in it, with no grant to take back.
		const mine = await this.mine(me);
		const machines = org ? groupMachines(await this.store.grants.ships(fleet.id)) : mine.machines;
		const yours = org ? mine.machines.filter((m) => !mine.on(m, fleet.id)) : [];
		const body = firstmatesPage({ fleet, me, machines, status: (m) => this.status(m), yours, error });
		this.kit.page(c, `${fleet.name} Firstmates`, body, { active: 'fleet', status });
	}

	/** Takes a machine out of a fleet: its owner, or the fleet's owners and admins. The pairing stays. */
	private async removeMachine(c: C, fleet: Organization & { role: OrgRole }, deviceId: string) {
		const user = c.auth!.user;
		const machine = groupMachines(await this.store.grants.ships(fleet.id)).find((m) => m.ids.includes(deviceId));
		if (!machine) return this.firstmates(c, fleet, 'That machine is not in this fleet.', 404);
		if (!mayRemove(fleet.role, user.id, machine.user_id)) return this.firstmates(c, fleet, 'Only its owner, or an owner or admin of the fleet, can remove a machine.', 403);
		const removed = await this.store.grants.remove(fleet.id, machine.ids, user.id);
		for (const id of removed) await this.store.audit('fleet.machine.removed', { userId: user.id, deviceId: id, ip: c.ip, detail: { fleet: fleet.id, owner: machine.user_id } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/firstmates`);
	}

	/** Connects a machine of yours to a fleet you are in, again or for the first time. */
	private async connectMachine(c: C, fleet: Organization & { role: OrgRole }, deviceId: string) {
		const user = c.auth!.user;
		const machine = (await this.mine(user.id)).machines.find((m) => m.ids.includes(deviceId));
		if (!machine) return this.firstmates(c, fleet, 'That machine is not one of yours.', 404);
		const connected = await this.store.grants.connect(fleet.id, machine.ids, user.id);
		for (const id of connected) await this.store.audit('fleet.machine.connected', { userId: user.id, deviceId: id, ip: c.ip, detail: { fleet: fleet.id } });
		this.kit.redirect(c, `/fleets/${fleet.slug}/firstmates`);
	}

	private async yourMachines(c: C, saved?: string) {
		const user = c.auth!.user;
		const { machines, on } = await this.mine(user.id);
		const body = yourMachinesPage({ machines, fleets: await this.fleets.visible(user.id), on, status: (m) => this.status(m), saved: saved ?? this.saved.take(c.url.searchParams.get('saved'), c.auth!.session.id) });
		this.kit.page(c, 'Your machines', body, { active: 'machines' });
	}

	/** Your machines' switch: one machine of yours in one fleet of yours, on or off. */
	private async switchGrant(c: C, deviceId: string, slug: string, on: boolean) {
		const user = c.auth!.user;
		const fleet = await this.fleets.of(slug, user.id);
		const machine = (await this.mine(user.id)).machines.find((m) => m.ids.includes(deviceId));
		if (!fleet || fleet.kind !== 'company' || !machine) return this.kit.message(c, 404, 'Not found', 'There is nothing here.');
		const changed = on ? await this.store.grants.connect(fleet.id, machine.ids, user.id) : await this.store.grants.remove(fleet.id, machine.ids, user.id);
		for (const id of changed) await this.store.audit(on ? 'fleet.machine.connected' : 'fleet.machine.removed', { userId: user.id, deviceId: id, ip: c.ip, detail: { fleet: fleet.id, owner: user.id } });
		const flash = this.saved.put(c.auth!.session.id, `${machine.name} is ${on ? 'in' : 'out of'} ${fleet.name}.`);
		this.kit.redirect(c, `/account/machines?saved=${flash}`);
	}

	// ---- joining ----

	private async joinList(c: C, error?: string, status = 200) {
		this.kit.page(c, 'Join a fleet', joinListPage({ waiting: await this.fleets.waitingFor(c.auth!.user), error }), { active: 'fleet', narrow: true, status });
	}

	private async joinLink(c: C, body: Record<string, unknown>) {
		const token = inviteToken(String(body.link ?? '').slice(0, 400));
		if (!token) return this.joinList(c, 'That isn’t an invite link. It looks like …/join/ followed by a long code.', 400);
		this.kit.redirect(c, `/join/${token}`);
	}

	/** The invite behind a token, its fleet, and whether this person may use it, or why not. */
	private usable(c: C, token: string) {
		return usableInvite(this.teams, this.store, this.entitlements, token, c.auth!.user);
	}

	private async joinShow(c: C, token: string) {
		const found = await this.usable(c, token);
		if (!found) return this.kit.message(c, 410, 'Invite not valid', 'This invite has expired, was cancelled, or was already used. Ask the fleet for a new one.');
		if (found.refused) return this.kit.message(c, 403, 'Not your invite', found.refused);
		const already = !!(await this.store.orgRole(found.fleet.id, c.auth!.user.id)) && !!(await this.teams.store.roleOf(found.team.id, c.auth!.user.id));
		const inviter = found.invite.created_by ? (await this.store.getUser(found.invite.created_by))?.name : undefined;
		this.kit.page(c, `Join ${found.fleet.name}`, fleetInvitePage({ name: c.auth!.user.name, fleet: found.fleet, role: found.invite.role, inviter, token, already }), { narrow: true, active: 'fleet' });
	}

	private async joinAccept(c: C, token: string) {
		const user = c.auth!.user;
		const found = await this.usable(c, token);
		if (!found) return this.kit.message(c, 410, 'Invite not valid', 'This invite has expired, was cancelled, or was already used. Ask the fleet for a new one.');
		if (found.refused) return this.kit.message(c, 403, 'Not your invite', found.refused);
		const { invite, team, fleet } = found;
		if (await this.teams.store.roleOf(team.id, user.id)) return this.kit.redirect(c, `/fleets/${fleet.slug}`);
		// Used first, then joined: a single-use invite raced by two people lets only one in.
		if (!(await this.fleets.accept(invite, user.id))) return this.kit.message(c, 410, 'Invite not valid', 'This invite was just used, cancelled or expired.');
		await this.store.audit('fleet.joined', { userId: user.id, ip: c.ip, detail: { fleet: fleet.id, team: team.id, invite: invite.id, role: invite.role } });
		this.kit.redirect(c, `/fleets/${fleet.slug}`);
	}

	/** Accepts or declines an invite waiting for this person by name, from /join. */
	private async answer(c: C, inviteId: string, answer: 'accept' | 'decline') {
		const user = c.auth!.user;
		const found = (await this.fleets.waitingFor(user)).find((w) => w.invite.id === inviteId);
		if (!found) return this.joinList(c, 'That invite isn’t waiting for you any more.', 410);
		if (answer === 'decline') {
			await this.fleets.decline(found.invite);
			await this.store.audit('fleet.invite.declined', { userId: user.id, ip: c.ip, detail: { fleet: found.fleet.id, invite: inviteId } });
			return this.kit.redirect(c, '/join');
		}
		const team = await this.teams.store.get(found.invite.team_id);
		if (!team || !(await this.entitlements.team(team)).teams.on) return this.joinList(c, 'Teams are disabled for this fleet.', 403);
		if (!(await this.fleets.accept(found.invite, user.id))) return this.joinList(c, 'That invite was just used, cancelled or expired.', 410);
		await this.store.audit('fleet.joined', { userId: user.id, ip: c.ip, detail: { fleet: found.fleet.id, team: team.id, invite: inviteId, role: found.invite.role } });
		this.kit.redirect(c, `/fleets/${found.fleet.slug}`);
	}
}
