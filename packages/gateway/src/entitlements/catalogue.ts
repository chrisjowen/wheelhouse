// The entitlement catalogue (docs/design.md, "Entitlements"): every feature a fleet may be let use,
// by a key that never changes, with the limits it can carry. A key nothing here names is ignored
// wherever it turns up (a policy row from a later gateway, say), never an error.
import type { OrgRole } from '../store.js';

/**
 * How a limit narrows: a count (at most this many), a list (only these), or cents (at most this many
 * US cents, a count of what something may cost: none on a gateway that runs it at no cost to it).
 */
export type LimitKind = 'count' | 'list' | 'cents';

export interface FeatureSpec {
	label: string;
	limits: Readonly<Record<string, LimitKind>>;
	/** Whether a team's own setting decides it for that team; otherwise only the org's does. */
	team: boolean;
	/** The org roles that may use it; anyone in the fleet when absent. */
	roles?: readonly OrgRole[];
}

const ADMINS: readonly OrgRole[] = ['owner', 'admin'];
/** `monthly_spend` is what the fleet's hosted machines may cost together in a month (docs/hosted.md, "Monthly spend cap"). */
const MACHINES = { hosted_machines: 'count', sizes: 'list', regions: 'list', run_modes: 'list', monthly_spend: 'cents' } as const;

export const FEATURES = {
	/** Relaying a paired ship through the gateway. */
	remotes: { label: 'Remotes', limits: { devices: 'count', relay_sessions: 'count' }, team: false },
	/** The end-to-end sealed relay (protocol v3). */
	'remotes.sealed': { label: 'Sealed remotes', limits: {}, team: false },
	/** Launching a hosted machine running its own Firstmate. */
	cloud_firstmate: { label: 'Cloud Firstmate', limits: MACHINES, team: false },
	/** A hosted machine for second mates, the mates themselves, and the SSH keys computers reach them with. */
	cloud_second_mates: { label: 'Cloud second mates', limits: { ...MACHINES, mates: 'count', mate_keys: 'count' }, team: false },
	/** Reaching your own SSH host through the gateway. */
	ssh_second_mates: { label: 'Second mates on your own SSH host', limits: {}, team: false },
	/** Machines in the org's own cloud account. */
	own_cloud_machines: { label: 'Machines in your own cloud account', limits: {}, team: false },
	/** Making and joining teams: `teams` is how many one person may make, `invites` how many a team may have waiting. */
	teams: { label: 'Teams', limits: { teams: 'count', members: 'count', invites: 'count' }, team: true },
	/** A team's Docket and its dev portal. */
	knowledge: { label: 'Team knowledge and dev portal', limits: { documents: 'count', ask_ai_cap: 'count' }, team: true },
	/** Crews filing facts into their team's Docket. */
	'knowledge.write': { label: 'Crews write team knowledge', limits: {}, team: true },
	/** Crews proposing changes to their team's ontology, for an owner or admin to publish. */
	'knowledge.propose': { label: 'Crews propose ontology changes', limits: {}, team: true },
	/** Owners' and admins' crews publishing changes to their team's ontology. */
	'knowledge.publish': { label: 'Crews publish ontology changes', limits: {}, team: true },
	reviews: { label: 'Reviews between ships', limits: {}, team: true },
	/**
	 * Events and hails Fleetyard delivers (docs/events.md): `sources` is how many event sources the
	 * fleet may set up, `events_per_day` how many it may take in a UTC day, `retention_days` how long
	 * an event waits for a ship, `queue_per_ship` how many wait for one ship at most.
	 */
	events: { label: 'Events', limits: { sources: 'count', events_per_day: 'count', retention_days: 'count', queue_per_ship: 'count' }, team: true },
	/** Ships sending `ship.*` events to their fleet: `kinds` are the ones they may send. */
	'events.send': { label: 'Ships send events', limits: { kinds: 'list' }, team: true },
	fleet_chat: { label: 'Fleet chat', limits: {}, team: true },
	/** The team's MCP tools through the gateway. */
	gateway_tools: { label: 'Gateway tools', limits: { tools: 'count', calls_per_min: 'count' }, team: true },
	audit: { label: 'Audit log', limits: { retention_days: 'count' }, team: false, roles: ADMINS },
	'audit.export': { label: 'Audit export', limits: {}, team: false, roles: ADMINS },
	sso: { label: 'Single sign-on', limits: {}, team: false, roles: ADMINS }
} as const satisfies Record<string, FeatureSpec>;

export type FeatureKey = keyof typeof FEATURES;
export const FEATURE_KEYS = Object.keys(FEATURES) as FeatureKey[];
export const isFeature = (v: unknown): v is FeatureKey => typeof v === 'string' && Object.hasOwn(FEATURES, v);

/** The limit names one feature carries. */
export type LimitName<K extends FeatureKey> = keyof (typeof FEATURES)[K]['limits'] & string;
