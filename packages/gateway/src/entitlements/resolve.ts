// The entitlement resolver (docs/design.md, "Entitlements"): what one fleet, team or person may use,
// worked out from what the gateway runs, the fleet's plan, the operator's overrides and the org's and
// team's own settings. Pure: everything it needs comes in, so every layer is tested on its own.
import type { OrgRole } from '../store.js';
import { FEATURE_KEYS, FEATURES, type FeatureKey, type FeatureSpec, type LimitKind } from './catalogue.js';
import { planOf } from './plans.js';

/** What this gateway runs (layer 1): a feature it doesn't offer is off for everyone on it. */
export interface Gateway {
	offers: ReadonlySet<FeatureKey>;
	hostedRegion?: string;
	/**
	 * What it runs at no cost to it, such as machines a local provisioner stands in on this computer:
	 * those have no spend to cap. It never lifts an invite: only the operator does that.
	 */
	free: ReadonlySet<FeatureKey>;
}

/** The operator's say over one feature for one fleet (operator_overrides). */
export interface Override {
	feature: string;
	/** `on` lets the fleet use it even beyond its plan, `off` takes it away; null changes only limits. */
	state: 'on' | 'off' | null;
	/** Replace the plan's, name by name: a custom quota can go above the plan. Malformed ones are ignored. */
	limits: Readonly<Record<string, unknown>>;
	reason: string;
}

/** An org's or a team's own setting for one feature (org_features, team_features). */
export interface Policy {
	feature: string;
	enabled: boolean;
	/** Only ever narrow what the plan and the operator allow. Malformed ones are ignored. */
	limits: Readonly<Record<string, unknown>>;
	why: string;
	/** The user who set it. */
	by: string | null;
}

export interface Subject {
	gateway: Gateway;
	/** A plan this gateway doesn't know includes nothing. */
	org: { plan: string; suspended: boolean };
	overrides: readonly Override[];
	orgPolicy: readonly Policy[];
	/**
	 * The team's own settings, when resolving for one team. Where a team has one for a feature it can
	 * set (FeatureSpec.team), it replaces the org's for that team, on or off, within the plan.
	 */
	teamPolicy?: readonly Policy[];
	/** The person's org role; none for someone who isn't a member, such as a Viewer. */
	role?: OrgRole;
	/**
	 * Limits as if an operator's `off` override didn't take the feature away, for a data lifecycle
	 * switching a feature off doesn't lift, such as how long its event receipts are kept. An explicit
	 * operator limit override, and the org's or team's own narrowing, still apply.
	 */
	ignoreOffOverride?: boolean;
}

/** Why a feature is off, from the first layer that said no. */
export type Reason = 'not_on_this_gateway' | 'suspended' | 'not_in_plan' | 'invite_only' | 'off_by_org' | 'off_by_team' | 'not_switched_on' | 'needs_role';

type LimitValue<T> = T extends 'list' ? readonly string[] | null : number | null;
/** A feature's limits: a count (or cents), or the values allowed; null for no limit. */
export type Limits<K extends FeatureKey> = { -readonly [L in keyof (typeof FEATURES)[K]['limits']]: LimitValue<(typeof FEATURES)[K]['limits'][L]> };

export interface Entitlement<K extends FeatureKey = FeatureKey> {
	on: boolean;
	reason?: Reason;
	/** Who switched it off, for an org or team setting. */
	by?: string | null;
	/** The org's or team's reason for switching it off, or the operator's for taking it away. */
	why?: string;
	/**
	 * What the plan, the operator and the org's or team's settings allow, whether or not it is on: an
	 * invite-only feature keeps the plan's quotas for a machine the operator makes for someone. Every
	 * limit is zero (or nothing allowed) when the plan doesn't include it or the operator took it away.
	 */
	limits: Limits<K>;
}

export type EntitlementSet = { [K in FeatureKey]: Entitlement<K> };

/** One more fits under a count limit, with `used` already taken. */
export const fits = (limit: number | null, used: number) => limit === null || used < limit;
/** A list limit lets this value through. */
export const allows = (limit: readonly string[] | null, value: string) => limit === null || limit.includes(value);

type Value = number | string[];

function clean(kind: LimitKind, v: unknown): Value | undefined {
	if (kind !== 'list') return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : undefined;
	return Array.isArray(v) && v.every((s) => typeof s === 'string') ? [...(v as string[])] : undefined;
}

function narrow(limit: Value | null, by: Value | undefined): Value | null {
	if (by === undefined) return limit;
	if (limit === null) return by;
	if (typeof limit === 'number') return typeof by === 'number' ? Math.min(limit, by) : limit;
	return Array.isArray(by) ? limit.filter((v) => by.includes(v)) : limit;
}

/**
 * `knowledge.propose` and `knowledge.publish` split off `knowledge.write`: a team with no team_features
 * row of its own for one of them yet follows its own `knowledge.write` row, so a team that had already
 * locked crew writes down stays locked down after the split, with no migration to backfill the new rows.
 */
const SPLIT_FROM: Partial<Record<FeatureKey, FeatureKey>> = { 'knowledge.propose': 'knowledge.write', 'knowledge.publish': 'knowledge.write' };

function feature(key: FeatureKey, s: Subject): Entitlement {
	const spec: FeatureSpec = FEATURES[key];
	const grant = planOf(s.org.plan)?.features[key];
	const override = s.overrides.find((o) => o.feature === key);
	const splitFrom = SPLIT_FROM[key];
	const own = spec.team ? (s.teamPolicy?.find((p) => p.feature === key) ?? (splitFrom ? s.teamPolicy?.find((p) => p.feature === splitFrom) : undefined)) : undefined;
	const policy = own ?? s.orgPolicy.find((p) => p.feature === key);
	const granted = !s.org.suspended && (s.ignoreOffOverride || override?.state !== 'off') && (!!grant || override?.state === 'on');

	const limits: Record<string, Value | null> = {};
	for (const [name, kind] of Object.entries(spec.limits)) {
		if (!granted) {
			limits[name] = kind === 'list' ? [] : 0;
			continue;
		}
		if (kind === 'cents' && s.gateway.free.has(key)) {
			limits[name] = null;
			continue;
		}
		const planLimit = grant?.limits?.[name];
		const defaultLimit = name === 'regions' && planLimit && s.gateway.hostedRegion ? [s.gateway.hostedRegion] : planLimit;
		const ceiling = clean(kind, override?.limits[name]) ?? clean(kind, defaultLimit) ?? null;
		// Where the plan starts a fleet the operator has said nothing about, until its own setting says otherwise.
		const start = override ? undefined : clean(kind, grant?.starts?.[name]);
		limits[name] = narrow(ceiling, clean(kind, policy?.limits[name]) ?? start);
	}
	const off = (reason: Reason, more: Partial<Entitlement> = {}): Entitlement => ({ on: false, reason, ...more, limits: limits as Entitlement['limits'] });

	if (!s.gateway.offers.has(key)) return off('not_on_this_gateway');
	if (s.org.suspended) return off('suspended');
	if (override?.state === 'off') return off('suspended', { why: override.reason });
	if (!grant && override?.state !== 'on') return off('not_in_plan');
	if (grant?.on === 'invite' && override?.state !== 'on') return off('invite_only');
	if (policy && !policy.enabled) return off(policy === own ? 'off_by_team' : 'off_by_org', { by: policy.by, why: policy.why });
	if (grant?.on === 'opt_in' && override?.state !== 'on' && !policy?.enabled) return off('not_switched_on');
	if (spec.roles && !(s.role && spec.roles.includes(s.role))) return off('needs_role');
	return { on: true, limits: limits as Entitlement['limits'] };
}

/** Every feature in the catalogue, resolved for one subject. */
export function resolve(s: Subject): EntitlementSet {
	return Object.fromEntries(FEATURE_KEYS.map((k) => [k, feature(k, s)])) as EntitlementSet;
}
