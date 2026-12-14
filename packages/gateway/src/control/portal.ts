// Where a team's records were on its dev portal (docs/teams.md, "The dev portal"). The portal's pages
// are gone, and their addresses take a member to the team's fleet's comms (src/control/team-routes.ts);
// the signed API still names them, as Wheelhouse links to them.
import type { Team } from '../teams/teams.js';

export const portalBase = (team: Pick<Team, 'slug'>) => `/teams/${team.slug}/portal`;

/** Where a resource opened in the portal: services, APIs and repositories had pages, the rest opened in Explore. */
export function hrefOf(team: Pick<Team, 'slug'>, r: { id: string; type?: string }): string {
	const id = encodeURIComponent(r.id);
	const type = r.type ?? r.id.split('.')[0];
	if (type === 'service') return `${portalBase(team)}/services/${id}`;
	if (type === 'api') return `${portalBase(team)}/apis/${id}`;
	if (type === 'repository') return `${portalBase(team)}/repos/${id}`;
	return `${portalBase(team)}/explore?focus=${id}`;
}
