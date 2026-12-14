// Entitlements as the gateway reads them (docs/design.md, "Entitlements"): the resolver fed from the
// database. Every quota and the hosted-machine check ask here; nothing caches, so a change counts at
// once. Settings change here too, and whoever listens (src/fleet.ts) hears which fleet's changed.
import type { Store } from '../store.js';
import type { FeatureKey } from './catalogue.js';
import { resolve, type EntitlementSet, type Gateway, type Override, type Policy } from './resolve.js';

/**
 * What a gateway runs, from how it is set up: teams, fleet chat and the audit log always; remotes only
 * with its `remote-access` module on (every gateway has it unless its config leaves it out).
 */
export function gatewayOffers(o: { provisioner?: { kind: string }; docket: boolean; remoteAccess?: boolean; sealedRelay?: boolean; hooks?: boolean }): Gateway {
	// A fleet's people and their comms (docs/design.md, "Fleet comms") need nothing but the gateway's own database.
	const offers = new Set<FeatureKey>(['teams', 'fleet_chat', 'audit']);
	if (o.remoteAccess !== false) {
		offers.add('remotes');
		if (o.sealedRelay) offers.add('remotes.sealed');
	}
	const free = new Set<FeatureKey>();
	if (o.provisioner) {
		offers.add('cloud_firstmate').add('cloud_second_mates');
		// Only AWS machines cost anything, so a local stand-in has no spend to cap; it is still invite-only.
		if (o.provisioner.kind !== 'aws') free.add('cloud_firstmate').add('cloud_second_mates');
	}
	// A team's Docket, read in its dev portal, filed into and its ontology changed by its crews
	// (docs/teams.md), and reviews between its ships, which the dev portal routes.
	if (o.docket) offers.add('knowledge').add('knowledge.write').add('knowledge.propose').add('knowledge.publish').add('reviews');
	// Events, with a capture host to take them in on (WHC_HOOKS_HOST; docs/events.md).
	if (o.hooks) offers.add('events').add('events.send');
	return { offers, free };
}

export class Entitlements {
	private listeners: ((orgId: string) => void)[] = [];

	constructor(
		private store: Store,
		readonly gateway: Gateway,
		readonly deploymentMode: 'managed' | 'self-hosted' = 'managed'
	) {}

	/** Self-hosted instances apply their own plan without overwriting stored managed plans. */
	plan(stored: string): string {
		return this.deploymentMode === 'self-hosted' ? 'self_hosted' : stored;
	}

	/** Calls `listener` with a fleet's id whenever something here changes what it may use. */
	onChange(listener: (orgId: string) => void): void {
		this.listeners.push(listener);
	}

	private changed(orgId: string): void {
		for (const listener of this.listeners) listener(orgId);
	}

	/** The operator's say over one feature for one fleet. */
	async setOverride(orgId: string, feature: string, o: Omit<Override, 'feature'> & { by: string | null }): Promise<void> {
		await this.store.putOverride(orgId, feature, o);
		this.changed(orgId);
	}

	/** An org owner's or admin's setting for one feature, for the whole fleet. */
	async setOrgFeature(orgId: string, feature: string, p: Omit<Policy, 'feature'>): Promise<void> {
		await this.store.putOrgFeature(orgId, feature, p);
		this.changed(orgId);
	}

	/** A team owner's or admin's setting for one feature, for their team. */
	async setTeamFeature(team: { id: string; org_id: string }, feature: string, p: Omit<Policy, 'feature'>): Promise<void> {
		await this.store.putTeamFeature(team.id, feature, p);
		this.changed(team.org_id);
	}

	/**
	 * What one fleet may use; for one of its teams when given (a feature a team sets follows its own
	 * setting), and for one person in it when given (their org role). `ignoreSuspension` resolves what
	 * the fleet's plan, operator override and own settings would give it if it weren't suspended or
	 * paused by an operator `off` override: for a data lifecycle neither lifts, such as how long its
	 * event receipts are kept. An explicit operator limit override, and the org's or team's own
	 * narrowing, still apply.
	 */
	async of(orgId: string, opts: { teamId?: string; userId?: string; ignoreSuspension?: boolean } = {}): Promise<EntitlementSet> {
		const [org, overrides, orgPolicy, teamPolicy, role] = await Promise.all([
			this.store.getOrg(orgId),
			this.store.listOverrides(orgId),
			this.store.listOrgFeatures(orgId),
			opts.teamId ? this.store.listTeamFeatures(opts.teamId) : undefined,
			opts.userId ? this.store.orgRole(orgId, opts.userId) : undefined
		]);
		return resolve({
			gateway: this.gateway,
			// A fleet that isn't there gets nothing.
			org: { plan: org ? this.plan(org.plan) : '', suspended: !org || (!opts.ignoreSuspension && org.suspended_at !== null) },
			overrides,
			orgPolicy,
			teamPolicy,
			role,
			ignoreOffOverride: opts.ignoreSuspension
		});
	}

	/**
	 * What the plan and the operator allow one fleet, before its own settings narrow it: the most an
	 * owner or admin may set a limit to.
	 */
	async beyondOrg(orgId: string): Promise<EntitlementSet> {
		const [org, overrides] = await Promise.all([this.store.getOrg(orgId), this.store.listOverrides(orgId)]);
		return resolve({ gateway: this.gateway, org: { plan: org ? this.plan(org.plan) : '', suspended: !org || org.suspended_at !== null }, overrides, orgPolicy: [] });
	}

	/** What one person may use in their own fleet, their personal one: their ships, machines, mates and the teams they make. */
	async personal(userId: string): Promise<EntitlementSet> {
		return this.of((await this.store.personalOrg(userId)).id, { userId });
	}

	/** What one team may use, in its fleet. */
	team(team: { id: string; org_id: string }, userId?: string): Promise<EntitlementSet> {
		return this.of(team.org_id, { teamId: team.id, userId });
	}
}
