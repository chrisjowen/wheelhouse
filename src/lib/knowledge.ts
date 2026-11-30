/**
 * Fleet → Knowledge, as the browser sees it: whether this ship may use its
 * teams' Docket (wheelhouse-cloud docs/protocol.md §6.13), which teams, what
 * its crews may do there, and the MCP server Firstmate and its crews reach
 * each through. Never a token: those stay in the connector's secret store.
 */

/**
 *   not-paired   this ship has not joined a fleet
 *   waiting      paired, but the connector has not heard from the gateway yet (remote access stopped, or still connecting)
 *   not-offered  the gateway gives ships no knowledge access (no Docket there, or an older gateway)
 *   connected    one team's Docket or more is registered for Firstmate and its crews
 *   not-in-team  the gateway gives knowledge access, but the captain is in no team that has it
 *   removed      access this ship had was taken away (the captain left the team, the team lost Knowledge, an owner took it back)
 */
export type KnowledgeState =
	'not-paired' | 'waiting' | 'not-offered' | 'connected' | 'not-in-team' | 'removed';

export type KnowledgeScope =
	'knowledge:read' | 'knowledge:write' | 'ontology:propose' | 'ontology:publish';

/** What each scope lets a crew do, in the order the page lists them (§6.13). */
export const KNOWLEDGE_SCOPES: readonly { scope: KnowledgeScope; label: string; tools: string }[] =
	[
		{
			scope: 'knowledge:read',
			label: 'Search and read the team’s knowledge',
			tools: 'docket_search, docket_get, docket_ontology'
		},
		{ scope: 'knowledge:write', label: 'File facts', tools: 'docket_remember' },
		{
			scope: 'ontology:propose',
			label: 'Propose ontology changes',
			tools: 'docket_propose_ontology_change, docket_ontology_proposals'
		},
		{
			scope: 'ontology:publish',
			label: 'Publish ontology changes',
			tools: 'docket_publish_ontology_change'
		}
	];

export interface KnowledgeTeamView {
	slug: string;
	name: string;
	/** The captain's role in the team: owner, admin or member. */
	role: string;
	scopes: string[];
	/** The MCP server name Firstmate and its crews see, such as `docket-payments`. */
	server: string;
	/** When the gateway replaces its token (ISO), and when that token stops working. */
	refreshAt: string;
	expiresAt: string;
	/** Its token has expired: the connector has not heard from the gateway since. */
	expired: boolean;
}

export interface KnowledgeView {
	state: KnowledgeState;
	gateway: string | null;
	/** The connector is online now. */
	online: boolean;
	teams: KnowledgeTeamView[];
	/** Teams whose access went, newest first. */
	withdrawn: { slug: string; name: string; at: string }[];
	/** When the gateway last said what this ship may use (ISO). */
	receivedAt: string | null;
	/** Registering the servers with Claude Code: which are registered, and any trouble. */
	registration: { at: string; servers: string[]; error: string | null } | null;
}

/** The MCP server name a team's Docket is registered under. */
export const knowledgeServer = (slug: string) => `docket-${slug}`;
