// A fleet's cloud policy (docs/design.md, "Fleets from Wheelhouse"): whether its people may launch
// cloud machines for it from Wheelhouse, who may, the monthly cap on what is launched for it, and
// whether a new one starts ephemeral (deleted, not stopped, once it goes idle). Its owners and admins
// set it on the fleet's Permissions page, behind Fleetyard's passkey session; Wheelhouse only reads it
// (protocol.md §6.14). A fleet with no policy saved has the defaults: a personal fleet is open to its
// owner, an organisation fleet's cloud machines are off until an owner or admin turns them on, and
// every new machine is ephemeral.
import type { Db } from './db.js';
import type { Organization, OrgRole } from './store.js';

/** Who may launch a cloud machine for the fleet. */
export type LaunchWho = 'everyone' | 'admins' | 'owners';
export const LAUNCH_WHO: readonly LaunchWho[] = ['everyone', 'admins', 'owners'];
export const isLaunchWho = (v: unknown): v is LaunchWho => typeof v === 'string' && (LAUNCH_WHO as readonly string[]).includes(v);

/** The highest monthly cap a fleet may set here, in cents: $10,000. */
export const MAX_CAP_CENTS = 1_000_000;

export interface CloudPolicy {
	enabled: boolean;
	who: LaunchWho;
	/** The monthly cap on machines launched for the fleet, in cents; null for none beyond the plan's. */
	capCents: number | null;
	ephemeralDefault: boolean;
	/** Whether it is the defaults, never saved. */
	saved: boolean;
	updatedAt: number | null;
	updatedBy: string | null;
}

interface Row {
	enabled: boolean;
	who: string;
	cap_cents: number | null;
	ephemeral_default: boolean;
	updated_by: string | null;
	updated_at: number;
}

/** The policy a fleet has until someone saves one. */
export function defaultPolicy(fleet: Pick<Organization, 'kind'>): CloudPolicy {
	const personal = fleet.kind === 'personal';
	return { enabled: personal, who: personal ? 'everyone' : 'admins', capCents: null, ephemeralDefault: true, saved: false, updatedAt: null, updatedBy: null };
}

/** Whether someone with `role` in the fleet may launch a cloud machine for it under `policy`. */
export function mayLaunch(policy: CloudPolicy, role: OrgRole | undefined): boolean {
	if (!policy.enabled || !role) return false;
	if (policy.who === 'everyone') return true;
	if (policy.who === 'admins') return role === 'owner' || role === 'admin';
	return role === 'owner';
}

/** Who may launch, in words. */
export const whoWords = (who: LaunchWho) => (who === 'everyone' ? 'Everyone in the fleet' : who === 'admins' ? 'Owners and admins' : 'Owners only');

export class CloudPolicies {
	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	async of(fleet: Pick<Organization, 'id' | 'kind'>): Promise<CloudPolicy> {
		const row = (await this.db.query<Row>('select * from cloud_policies where org_id = $1', [fleet.id]))[0];
		if (!row) return defaultPolicy(fleet);
		return {
			enabled: row.enabled,
			who: isLaunchWho(row.who) ? row.who : 'admins',
			capCents: row.cap_cents === null ? null : Number(row.cap_cents),
			ephemeralDefault: row.ephemeral_default,
			saved: true,
			updatedAt: Number(row.updated_at),
			updatedBy: row.updated_by
		};
	}

	/** Every fleet's saved cap, for the spend sweep. */
	async caps(): Promise<{ orgId: string; capCents: number }[]> {
		const rows = await this.db.query<{ org_id: string; cap_cents: number }>('select org_id, cap_cents from cloud_policies where cap_cents is not null');
		return rows.map((r) => ({ orgId: r.org_id, capCents: Number(r.cap_cents) }));
	}

	async set(orgId: string, p: Pick<CloudPolicy, 'enabled' | 'who' | 'capCents' | 'ephemeralDefault'>, by: string): Promise<void> {
		await this.db.query(
			`insert into cloud_policies (org_id, enabled, who, cap_cents, ephemeral_default, updated_by, updated_at) values ($1,$2,$3,$4,$5,$6,$7)
			 on conflict (org_id) do update set enabled = $2, who = $3, cap_cents = $4, ephemeral_default = $5, updated_by = $6, updated_at = $7`,
			[orgId, p.enabled, p.who, p.capCents, p.ephemeralDefault, by, this.now()]
		);
	}
}
