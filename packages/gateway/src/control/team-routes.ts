// The old team pages (docs/teams.md): /teams, and each team's dev portal, reviews, members and settings,
// are gone; Fleetyard opens on your fleet's comms (docs/design.md, "Fleetyard opens on your fleet").
// Their addresses take whoever could open the team to its fleet's comms; to anyone else a team is
// still not there (404, the same as a slug nobody has). Saving what crews may do stays here, posted
// from a fleet's Permissions page.
import type { Entitlements } from '../entitlements/service.js';
import type { Store, User, Session } from '../store.js';
import type { Teams } from '../teams/service.js';
import { canManage, type Role, type Team } from '../teams/teams.js';
import type { Crumb, Html, V1Menu } from './html.js';
import { CREW_SWITCHES, crewLocked } from './teams.js';

export interface TeamCtx {
	url: URL;
	ip: string;
	auth?: { session: Session; user: User };
	/** Fleetyard v1's menu for the signed-in user, when the console is v1 (config.console). */
	v1?: V1Menu;
}

/** What the routes need from the control plane's own plumbing. */
export interface PageKit<C> {
	/** `formAction` adds one origin the page's forms may end up at (a hand-off's way back to Wheelhouse). */
	page(c: C, title: string, body: Html, opts?: { status?: number; active?: string; narrow?: boolean; formAction?: string; side?: Html; crumbs?: Crumb[] }): void;
	redirect(c: C, location: string): void;
	message(c: C, status: number, title: string, text: string | Html): void;
}

/** A fleet's Permissions page, which the crew switches' form goes back to. */
const PERMISSIONS = /^\/fleets\/[a-z0-9][a-z0-9._-]{0,62}\/permissions$/;

export class TeamRoutes<C extends TeamCtx> {
	constructor(
		private teams: Teams,
		private store: Store,
		private entitlements: Entitlements,
		private kit: PageKit<C>
	) {}

	/** Handles a signed-in request under /teams; false when the path isn't one of these. */
	async handle(c: C, method: string, p: string, body: Record<string, unknown>): Promise<boolean> {
		if (!p.startsWith('/teams')) return false;
		const user = c.auth!.user;
		const done = async (work: unknown) => {
			await work;
			return true;
		};
		if (method === 'GET' && (p === '/teams' || p === '/teams/' || p === '/teams/new')) return done(this.kit.redirect(c, '/'));
		// An invite link from before: the same invite, where fleets take them.
		let m = /^\/teams\/join\/([A-Za-z0-9_-]{20,64})$/.exec(p);
		if (m && method === 'GET') return done(this.kit.redirect(c, `/join/${m[1]}`));

		m = /^\/teams\/([a-z0-9-]{1,40})(\/.*)?$/.exec(p);
		if (!m) return false;
		const team = await this.teams.store.bySlug(m[1]!);
		const role = team ? await this.teams.store.roleOf(team.id, user.id) : undefined;
		// Not a member and not a company Viewer of it: as if the team weren't there.
		if (!team || !(role || (await this.teams.viewerAccess(team, user)))) return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
		if (method === 'GET') {
			const fleet = await this.fleetOf(team, user.id);
			return done(this.kit.redirect(c, fleet ? `/fleets/${fleet}` : '/'));
		}
		if (method === 'POST' && m[2] === '/settings/crews') {
			if (!role) return done(this.kit.message(c, 403, 'Members only', 'Only a member of this team can do that.'));
			if (!(await this.entitlements.team(team, user.id)).teams.on) return done(this.kit.message(c, 403, 'Teams unavailable', 'Teams are disabled for this fleet.'));
			return done(this.crewsSave(c, team, role, body));
		}
		return done(this.kit.message(c, 404, 'Not found', 'There is nothing here.'));
	}

	/** The address of the team's fleet, when they are in it (a company Viewer of the team may not be). */
	private async fleetOf(team: Team, userId: string): Promise<string | undefined> {
		const fleet = await this.store.getOrg(team.org_id);
		return fleet && (await this.store.orgRole(fleet.id, userId)) ? fleet.slug : undefined;
	}

	/**
	 * An owner or admin switches what the team's crews may do (docs/teams.md, "What crews may do"):
	 * each switch that changed becomes the team's own setting; one left as it was stays as the plan
	 * or the fleet has it. Each is judged after the ones before it are saved, since Propose and Publish
	 * follow File facts until they have their own setting. Saved from a fleet's Permissions page, and back there.
	 */
	private async crewsSave(c: C, team: Team, role: Role, body: Record<string, unknown>) {
		if (!canManage(role)) return this.kit.message(c, 403, 'Not allowed', 'Only owners and admins change what crews may do.');
		const user = c.auth!.user;
		let features = await this.entitlements.team(team);
		const changed: Record<string, boolean> = {};
		for (const s of CREW_SWITCHES) {
			const want = body[s.name] === '1' || body[s.name] === 'on';
			if (want === features[s.key].on || crewLocked(features[s.key])) continue;
			await this.entitlements.setTeamFeature(team, s.key, { enabled: want, limits: {}, why: '', by: user.id });
			changed[s.key] = want;
			features = await this.entitlements.team(team);
		}
		if (Object.keys(changed).length) await this.store.audit('team.crews.changed', { userId: user.id, ip: c.ip, detail: { team: team.id, ...changed } });
		const fleet = await this.fleetOf(team, user.id);
		const next = typeof body.next === 'string' && PERMISSIONS.test(body.next) ? body.next : fleet && `/fleets/${fleet}/permissions`;
		this.kit.redirect(c, next ? `${next}?saved=crews#knowledge` : '/');
	}
}
