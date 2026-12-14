// What a team's crews may do with its knowledge (docs/teams.md, "What crews may do"): the switches, as a
// fleet's Permissions page shows them. The team's own pages are gone (src/control/team-routes.ts).
import type { FeatureKey } from '../entitlements/catalogue.js';
import type { Entitlement } from '../entitlements/resolve.js';
import type { Role, Team } from '../teams/teams.js';
import { canManage } from '../teams/teams.js';
import { html, type Html } from './html.js';

/** What a team's crews may do with its Docket, each a team setting (docs/teams.md, "What crews may do"). */
export const CREW_SWITCHES = [
	{ key: 'knowledge', name: 'read', label: 'Search and read', tools: 'docket_search, docket_get, docket_ontology', says: 'The team’s Docket as an MCP server, through this gateway. Off, no ship gets knowledge access to this team.' },
	{ key: 'knowledge.write', name: 'file', label: 'File facts', tools: 'docket_remember', says: 'Each fact is checked against the team’s ontology and stamped with who filed it; the team’s Docket applies its own review and confidence policy to it.' },
	{ key: 'knowledge.propose', name: 'propose', label: 'Propose ontology changes', tools: 'docket_propose_ontology_change, docket_ontology_proposals', says: 'Nothing changes until an owner or admin publishes it.' },
	{ key: 'knowledge.publish', name: 'publish', label: 'Publish ontology changes', tools: 'docket_publish_ontology_change', says: 'Only from an owner’s or admin’s ship. Docket refuses a breaking or narrowing change.' }
] as const satisfies readonly { key: FeatureKey; name: string; label: string; tools: string; says: string }[];

/** Why a crew switch can't be changed from the team: something above the team decides it. */
export function crewLocked(e: Entitlement): string | undefined {
	switch (e.reason) {
		case 'not_on_this_gateway':
			return 'This gateway has no Docket connected.';
		case 'suspended':
			return 'This fleet is suspended.';
		case 'not_in_plan':
			return 'Not in this fleet’s plan.';
		case 'invite_only':
			return 'By invite only on this fleet’s plan.';
		default:
			return undefined;
	}
}

/**
 * The crew switches' form, on a fleet's Permissions page: `next`, that page, is where saving goes back to.
 */
export function crewSwitches(opts: { team: Team; role: Role | undefined; crews: Record<(typeof CREW_SWITCHES)[number]['key'], Entitlement>; next?: string }): Html {
	const { team } = opts;
	const manage = !!opts.role && canManage(opts.role);
	return html`<p class="small muted">What members’ crews may do with ${team.name}’s Docket from their ships. ${manage ? 'Changes reach connected ships at once.' : 'Only an owner or admin changes these.'}</p>
		<form method="post" action="/teams/${team.slug}/settings/crews">
			${opts.next ? html`<input type="hidden" name="next" value="${opts.next}">` : ''}
			${CREW_SWITCHES.map((s) => {
				const e = opts.crews[s.key];
				const locked = crewLocked(e);
				return html`<div class="lrow" data-crew="${s.name}">
					<label class="check"><input type="checkbox" name="${s.name}" value="1"${e.on ? ' checked' : ''}${manage && !locked ? '' : ' disabled'}> <strong>${s.label}</strong></label>
					<p class="small muted">${s.says} <span class="mono">${s.tools}</span>${locked ? html` <strong>${locked}</strong>` : ''}</p>
				</div>`;
			})}
			${manage ? html`<button class="primary">Save</button>` : ''}
		</form>`;
}
