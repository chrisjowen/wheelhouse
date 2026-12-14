// Machines as grants (docs/design.md, "Machines as grants"): a machine is paired once, to its owner, and
// each organisation fleet it serves holds a grant on it (fleet_devices). A grant shows the machine's
// Firstmate in the fleet and lets the ship reach the fleet's knowledge and events; it never shares remote
// access, which stays with the owner whatever fleets the machine is in. A personal fleet needs no
// grant: it is its owner's own, so every machine of theirs is in it.
//
// A grant is live while it isn't removed, the machine is still paired and its owner is still in the
// fleet. Removing one keeps the row, so start-up never grants it again; connecting the machine again
// brings it back. Whatever acts on a fleet's ships hears of each change (onChange), so a removal cuts
// the ship off at once.
import type { Db } from './db.js';
import type { OrgRole } from './store.js';

/** A fleet a ship is in, as its fleet document and pairing poll name it. */
export interface GrantedFleet {
	id: string;
	slug: string;
	name: string;
	/** Its owner's role there. */
	role: OrgRole;
	granted_at: number;
}

/** A ship in a fleet, as the fleet's Firstmates page lists it. */
export interface FleetShip {
	device_id: string;
	name: string;
	platform: string;
	agent_version: string;
	paired_at: number;
	last_connected_at: number | null;
	last_seen_at: number | null;
	user_id: string;
	person: string;
	github_login: string | null;
	granted_at: number;
	/** Whether a hosted machine of the gateway's is this ship. */
	hosted: boolean;
}

/** Live: not removed, the machine still paired, its owner still in the fleet. */
const LIVE = `g.removed_at is null and d.revoked_at is null
	and exists (select 1 from org_members m where m.org_id = g.org_id and m.user_id = d.user_id)`;

export class FleetGrants {
	private listeners: ((deviceId: string, orgId: string) => void)[] = [];

	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	/** Called with each ship whose grant on a fleet just changed, so it can be told at once. */
	onChange(listener: (deviceId: string, orgId: string) => void): void {
		this.listeners.push(listener);
	}

	private changed(deviceIds: string[], orgId: string): void {
		for (const id of deviceIds) for (const l of this.listeners) l(id, orgId);
	}

	/** The organisation fleets this ship is in now, by name. */
	fleetsOf(deviceId: string): Promise<GrantedFleet[]> {
		return this.db.query<GrantedFleet>(
			`select o.id, o.slug, o.name, m.role, g.granted_at
			 from fleet_devices g join devices d on d.id = g.device_id join organizations o on o.id = g.org_id
			 join org_members m on m.org_id = g.org_id and m.user_id = d.user_id
			 where g.device_id = $1 and g.removed_at is null and d.revoked_at is null and o.kind = 'company'
			 order by lower(o.name), o.id`,
			[deviceId]
		);
	}

	/** The ids of the organisation fleets this ship is in now. */
	async fleetIds(deviceId: string): Promise<Set<string>> {
		return new Set((await this.fleetsOf(deviceId)).map((f) => f.id));
	}

	/** The ships in an organisation fleet now, each with its owner, by owner then name. */
	ships(orgId: string): Promise<FleetShip[]> {
		return this.db.query<FleetShip>(
			`select d.id as device_id, d.name, d.platform, d.agent_version, d.paired_at, d.last_connected_at, d.last_seen_at,
				d.user_id, u.name as person, u.github_login, g.granted_at,
				exists (select 1 from hosted_machines h where h.device_id = d.id and h.state <> 'deleted') as hosted
			 from fleet_devices g join devices d on d.id = g.device_id join users u on u.id = d.user_id
			 where g.org_id = $1 and ${LIVE}
			 order by lower(u.name), u.id, lower(d.name), d.id`,
			[orgId]
		);
	}

	/**
	 * The ships a fleet's events reach (docs/events.md): an organisation fleet's ships, or every machine
	 * of a personal fleet's owner, which is theirs alone.
	 */
	async reach(org: { id: string; kind: 'personal' | 'company'; personal_of: string | null }): Promise<string[]> {
		const ships = org.kind === 'company' ? await this.ships(org.id) : org.personal_of ? await this.machinesOf(org.personal_of) : [];
		return ships.map((s) => s.device_id);
	}

	/** Every machine one person has paired, as `ships` lists them (granted_at is when it was paired). */
	machinesOf(userId: string): Promise<FleetShip[]> {
		return this.db.query<FleetShip>(
			`select d.id as device_id, d.name, d.platform, d.agent_version, d.paired_at, d.last_connected_at, d.last_seen_at,
				d.user_id, u.name as person, u.github_login, d.paired_at as granted_at,
				exists (select 1 from hosted_machines h where h.device_id = d.id and h.state <> 'deleted') as hosted
			 from devices d join users u on u.id = d.user_id
			 where d.user_id = $1 and d.revoked_at is null order by lower(d.name), d.paired_at, d.id`,
			[userId]
		);
	}

	/** One person's live grants, as `<org id> <device id>` pairs. */
	async grantsOf(userId: string): Promise<Set<string>> {
		const rows = await this.db.query<{ org_id: string; device_id: string }>(
			`select g.org_id, g.device_id from fleet_devices g join devices d on d.id = g.device_id where d.user_id = $1 and ${LIVE}`,
			[userId]
		);
		return new Set(rows.map((r) => `${r.org_id} ${r.device_id}`));
	}

	/**
	 * Grants a fleet these ships, which must be its owner's and the owner one of its members: on
	 * pairing, or connecting one again. Answers the ones whose grant it made live.
	 */
	async connect(orgId: string, deviceIds: string[], by: string | null): Promise<string[]> {
		if (!deviceIds.length) return [];
		const rows = await this.db.query<{ device_id: string }>(
			`insert into fleet_devices (org_id, device_id, granted_by, granted_at)
			 select $1, d.id, $3, $4 from devices d join organizations o on o.id = $1 and o.kind = 'company'
			 where d.id = any($2::uuid[]) and d.revoked_at is null
			   and exists (select 1 from org_members m where m.org_id = $1 and m.user_id = d.user_id)
			 on conflict (org_id, device_id) do update set granted_by = excluded.granted_by, granted_at = excluded.granted_at, removed_at = null, removed_by = null
			 where fleet_devices.removed_at is not null
			 returning device_id`,
			[orgId, deviceIds, by, this.now()]
		);
		const changed = rows.map((r) => r.device_id);
		this.changed(changed, orgId);
		return changed;
	}

	/** Ends a fleet's grant on these ships; the pairing stays. Answers the ones it ended. */
	async remove(orgId: string, deviceIds: string[], by: string | null): Promise<string[]> {
		if (!deviceIds.length) return [];
		const rows = await this.db.query<{ device_id: string }>(
			'update fleet_devices set removed_at = $3, removed_by = $4 where org_id = $1 and device_id = any($2::uuid[]) and removed_at is null returning device_id',
			[orgId, deviceIds, this.now(), by]
		);
		const changed = rows.map((r) => r.device_id);
		this.changed(changed, orgId);
		return changed;
	}

	/** Ends a fleet's grants on every ship of one person's: when they leave it, or are removed from it. */
	async removePerson(orgId: string, userId: string, by: string | null): Promise<string[]> {
		const ids = (await this.db.query<{ id: string }>('select id from devices where user_id = $1', [userId])).map((r) => r.id);
		return this.remove(orgId, ids, by);
	}

	/**
	 * Decides a new device's grants, once: the fleets named, or with none named every organisation fleet
	 * its owner is in (a hosted machine, or one paired where nobody chose). Only fleets its owner is in
	 * are granted.
	 */
	async decide(deviceId: string, userId: string, orgIds: string[] | undefined, at: number): Promise<void> {
		await this.db.query(
			`insert into fleet_devices (org_id, device_id, granted_by, granted_at)
			 select m.org_id, $1, $2, $4 from org_members m join organizations o on o.id = m.org_id and o.kind = 'company'
			 where m.user_id = $2 and ($3::uuid[] is null or m.org_id = any($3::uuid[]))
			 on conflict do nothing`,
			[deviceId, userId, orgIds ?? null, at]
		);
		await this.db.query('update devices set grants_at = $2 where id = $1', [deviceId, at]);
	}

	/**
	 * Grants for every paired machine from before grants, or one a gateway from before them paired
	 * meanwhile (grants_at null): each organisation fleet its owner is in, which is every fleet it
	 * served until now. Run at gateway start-up; safe to re-run, since a device's grants are decided once.
	 */
	async backfill(): Promise<number> {
		const at = this.now();
		const undecided = (await this.db.query<{ id: string }>('select id from devices where grants_at is null and revoked_at is null')).map((d) => d.id);
		if (!undecided.length) return 0;
		await this.db.query(
			`insert into fleet_devices (org_id, device_id, granted_at)
			 select m.org_id, d.id, $1 from devices d join org_members m on m.user_id = d.user_id join organizations o on o.id = m.org_id and o.kind = 'company'
			 where d.id = any($2)
			 on conflict do nothing`,
			[at, undecided]
		);
		const rows = await this.db.query<{ id: string }>('update devices set grants_at = $1 where id = any($2) and grants_at is null returning id', [at, undecided]);
		return rows.length;
	}
}
