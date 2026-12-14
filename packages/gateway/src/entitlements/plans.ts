// Plans as code (docs/design.md, "Entitlements"): what each plan includes, with its limits.
// Managed organizations default to beta. Self-hosted gateways resolve against self_hosted.
import { REGIONS, SIZES } from '../hosted/catalog.js';
import type { FeatureKey } from './catalogue.js';

/**
 * A feature a plan includes: `true`; `'invite'` when it is only for fleets the operator has invited
 * (an operator override), on every gateway, even one that runs it at no cost to it; or `'opt_in'`
 * when it is off until an owner or admin switches it on for the fleet or a team (or the operator
 * does). A limit a grant leaves out is unlimited.
 */
export interface Grant {
	on: true | 'invite' | 'opt_in';
	limits?: Readonly<Record<string, number | readonly string[]>>;
	/**
	 * Where a fleet starts within those limits until its own setting says otherwise, for a fleet the
	 * operator has said nothing about: a new fleet's own monthly spend cap.
	 */
	starts?: Readonly<Record<string, number | readonly string[]>>;
}

export interface Plan {
	label: string;
	features: Readonly<Partial<Record<FeatureKey, Grant>>>;
}

/** The most a fleet may set its monthly spend cap to, in cents, until the operator raises it. */
export const SPEND_CEILING = 50_000;
/** The monthly spend cap a new fleet starts with, in cents. */
export const SPEND_START = 2_500;

const MACHINES = { hosted_machines: 5, sizes: Object.keys(SIZES), regions: Object.keys(REGIONS), run_modes: ['auto', 'always'], monthly_spend: SPEND_CEILING };
const SPENDING = { monthly_spend: SPEND_START };
const on = (limits?: Grant['limits']): Grant => ({ on: true, ...(limits ? { limits } : {}) });
/** The `ship.*` kinds a ship may send its fleet (docs/events.md, "Ships sending events"). */
export const SHIP_KINDS = ['ship.task.landed', 'ship.waiting', 'ship.pr.checks'];

const free = {
	remotes: on({ devices: 10, relay_sessions: 10 }),
	'remotes.sealed': on(),
	ssh_second_mates: on(),
	events: on({ sources: 3, events_per_day: 1_000, retention_days: 3, queue_per_ship: 1_000 })
} satisfies Plan['features'];

const team = {
	...free,
	teams: on({ teams: 10, invites: 50 }),
	knowledge: on(),
	'knowledge.write': on(),
	'knowledge.propose': on(),
	'knowledge.publish': on(),
	reviews: on(),
	events: on({ sources: 25, events_per_day: 20_000, retention_days: 7, queue_per_ship: 1_000 }),
	'events.send': on({ kinds: SHIP_KINDS }),
	fleet_chat: on(),
	gateway_tools: on(),
	audit: on({ retention_days: 90 })
} satisfies Plan['features'];

export const PLANS = {
	/**
	 * Everyone, until billing: remotes with the quotas from before plans. Hosted machines (a cloud
	 * Firstmate, cloud second mates) are coming soon: only for fleets the operator switches them on for
	 * (today's admins), with a monthly spend cap. Crews file into their team's Docket and propose
	 * ontology changes; publishing one waits until a team's owner or admin switches it on.
	 */
	beta: {
		label: 'Beta',
		features: {
			remotes: on({ devices: 10, relay_sessions: 10 }),
			'remotes.sealed': on(),
			cloud_firstmate: { on: 'invite', limits: MACHINES, starts: SPENDING },
			cloud_second_mates: { on: 'invite', limits: { ...MACHINES, mates: 30, mate_keys: 10 }, starts: SPENDING },
			teams: on({ teams: 10, invites: 50 }),
			knowledge: on(),
			'knowledge.write': on(),
			'knowledge.propose': on(),
			'knowledge.publish': { on: 'opt_in' },
			audit: on()
		}
	},
	/** A fleet of one. Hosted machines come pay-as-you-go once billing exists. */
	free: { label: 'Free', features: free },
	team: { label: 'Team', features: team },
	enterprise: {
		label: 'Enterprise',
		features: { ...team, own_cloud_machines: on(), 'audit.export': on(), audit: on({ retention_days: 365 }), sso: on(), events: on({ sources: 100, events_per_day: 100_000, retention_days: 30, queue_per_ship: 5_000 }) }
	},
	/** Your own gateway: everything, so what it runs (its Gateway) is all that decides; its operator caps spend (WHC_HOSTED_MONTHLY_BUDGET). */
	self_hosted: {
		label: 'Self-hosted',
		features: {
			remotes: on(),
			'remotes.sealed': on(),
			cloud_firstmate: on(),
			cloud_second_mates: on(),
			ssh_second_mates: on(),
			own_cloud_machines: on(),
			teams: on(),
			knowledge: on(),
			'knowledge.write': on(),
			'knowledge.propose': on(),
			'knowledge.publish': on(),
			reviews: on(),
			events: on({ retention_days: 7, queue_per_ship: 1_000 }),
			'events.send': on({ kinds: SHIP_KINDS }),
			fleet_chat: on(),
			gateway_tools: on(),
			audit: on(),
			'audit.export': on(),
			sso: on()
		}
	}
} as const satisfies Record<string, Plan>;

export type PlanKey = keyof typeof PLANS;

/** A plan by the key an org row holds; undefined for one this gateway doesn't know. */
export const planOf = (key: string): Plan | undefined => (Object.hasOwn(PLANS, key) ? PLANS[key as PlanKey] : undefined);
