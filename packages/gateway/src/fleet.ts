// A ship's fleet (protocol.md §6.11): `GET /v1/fleet`, signed with the ship's device key, answers which
// fleet the ship is in, the person's role there and what they may use (src/entitlements), so Wheelhouse
// shows and hides features from one document. A connector that says `fleet` hears `fleet.changed`
// whenever that document would read differently. The document is only for showing: every call that
// uses a feature is checked again here.
import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { json } from './api.js';
import { FEATURE_KEYS, FEATURES, type FeatureKey } from './entitlements/catalogue.js';
import type { Entitlement, Reason } from './entitlements/resolve.js';
import type { Entitlements } from './entitlements/service.js';
import { fleetMessage } from './protocol.js';
import type { DeviceLink, Hub } from './relay/hub.js';
import { Refused, ShipRequests } from './ship-requests.js';
import type { Device, OrgRole, Store } from './store.js';

export const FLEET_SCHEMA = 'fleetyard-fleet.v1';
/** How often a ship should fetch its document again without being told to. */
export const FLEET_REFRESH_S = 900;
/** Requests one ship may make in a window. */
const CALLS_PER_WINDOW = 120;
const CALL_WINDOW_MS = 10 * 60_000;

/** One feature as a ship sees it. */
export interface FleetFeature {
	on: boolean;
	/** Why it is off, from the first layer that said no. */
	reason?: Reason;
	/** The name of whoever switched it off, for an org or team setting. */
	by?: string | null;
	/** Their reason, or the operator's for taking it away. */
	why?: string;
	limits: Record<string, number | readonly string[] | null>;
	/** For a feature a team sets for itself: the person's teams in this fleet where it is on. */
	teams?: string[];
}

export interface FleetDocument {
	schema: typeof FLEET_SCHEMA;
	/** Opaque: it changes whenever anything below does, and only then. */
	version: string;
	issued_at: number;
	refresh_after_s: number;
	gateway: { url: string; modules: string[] };
	org: { id: string; slug: string; name: string; kind: 'personal' | 'company'; plan: string };
	me: { id: string; name: string; login: string | null; org_role: OrgRole | null; teams: { slug: string; name: string; role: string }[] };
	ship: { id: string; name: string; kind: 'computer' | 'hosted' };
	/**
	 * The organisation fleets this ship is connected to (docs/design.md, "Machines as grants"), with its
	 * person's role in each. A fleet that leaves the list removed the ship, or its person left it.
	 */
	fleets: { id: string; slug: string; name: string; role: OrgRole }[];
	features: Record<FeatureKey, FleetFeature>;
}

export class Fleet {
	private ships: ShipRequests;
	/** Recomputations run one at a time, so a ship is never told an older version after a newer one. */
	private queue: Promise<void> = Promise.resolve();

	constructor(
		private store: Store,
		private hub: Hub,
		private entitlements: Entitlements,
		private gateway: { url: string; modules: () => string[] }
	) {
		this.ships = new ShipRequests(store, { calls: CALLS_PER_WINDOW, windowMs: CALL_WINDOW_MS });
		hub.fleet = { linked: (link) => this.enqueue(() => this.tell(link, true)) };
		entitlements.onChange((orgId) => void this.changed(orgId));
		store.grants.onChange((deviceId) => void this.shipChanged(deviceId));
	}

	// ---- GET /v1/fleet ----

	async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
		if (req.method !== 'GET') return json(res, 405, { error: 'method_not_allowed', message: 'Use GET.' });
		try {
			const device = await this.ships.caller(req, fleetMessage);
			json(res, 200, await this.document(device));
		} catch (err) {
			if (!(err instanceof Refused)) throw err;
			json(res, err.status, { error: err.code, message: err.message });
		}
	}

	/** The fleet document for one ship, as of now. */
	async document(device: Device): Promise<FleetDocument> {
		const orgId = device.org_id ?? (await this.store.personalOrg(device.user_id)).id;
		const [org, user, role, teams, hosted, granted] = await Promise.all([
			this.store.getOrg(orgId),
			this.store.getUser(device.user_id),
			this.store.orgRole(orgId, device.user_id),
			this.store.listOrgTeams(orgId, device.user_id),
			this.store.getHostedByDevice(device.id),
			this.store.grants.fleetsOf(device.id)
		]);
		const [fleet, ...perTeam] = await Promise.all([
			this.entitlements.of(orgId, { userId: device.user_id }),
			...teams.map((t) => this.entitlements.team({ id: t.id, org_id: orgId }, device.user_id))
		]);
		const names = new Map<string, string | null>();
		for (const set of [fleet, ...perTeam]) for (const e of Object.values(set) as Entitlement[]) if (e.by) names.set(e.by, null);
		await Promise.all([...names.keys()].map(async (id) => names.set(id, (await this.store.getUser(id))?.name ?? null)));
		const features = Object.fromEntries(
			FEATURE_KEYS.map((key): [FeatureKey, FleetFeature] => {
				const { on, reason, by, why, limits } = fleet[key] as Entitlement;
				return [
					key,
					{
						on,
						...(reason ? { reason } : {}),
						...(by !== undefined ? { by: by && names.get(by) } : {}),
						...(why ? { why } : {}),
						limits,
						...(FEATURES[key].team ? { teams: teams.filter((_, i) => perTeam[i]![key].on).map((t) => t.slug) } : {})
					}
				];
			})
		) as Record<FeatureKey, FleetFeature>;
		const body = {
			gateway: { url: this.gateway.url, modules: this.gateway.modules() },
			org: org
				? { id: org.id, slug: org.slug, name: org.name, kind: org.kind, plan: this.entitlements.plan(org.plan) }
				: { id: orgId, slug: '', name: '', kind: 'personal' as const, plan: '' },
			me: {
				id: device.user_id,
				name: user?.name ?? '',
				login: user?.github_login ?? null,
				org_role: role ?? null,
				teams: teams.map(({ slug, name, role }) => ({ slug, name, role }))
			},
			ship: { id: device.id, name: device.name, kind: hosted ? ('hosted' as const) : ('computer' as const) },
			fleets: granted.map(({ id, slug, name, role }) => ({ id, slug, name, role })),
			features
		};
		const version = crypto.createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 22);
		return { schema: FLEET_SCHEMA, version, issued_at: Date.now(), refresh_after_s: FLEET_REFRESH_S, ...body };
	}

	// ---- fleet.changed ----

	/**
	 * Something one fleet may use, or everyone's when no fleet is named, may have changed: tells each
	 * connected ship there that asked for `fleet` whose document now reads differently.
	 */
	changed(orgId?: string): Promise<void> {
		return this.enqueue(async () => {
			for (const link of [...this.hub.links.values()]) {
				if (link.closed || !link.features.includes('fleet')) continue;
				const device = await this.store.getDevice(link.device.id);
				if (!device || device.revoked_at) continue;
				if (orgId && (device.org_id ?? (await this.store.personalOrg(device.user_id)).id) !== orgId) continue;
				await this.tell(link, false, device);
			}
		});
	}

	/** One ship's fleets changed (src/grants.ts): tells it at once, when it is connected and asked for `fleet`. */
	shipChanged(deviceId: string): Promise<void> {
		return this.enqueue(async () => {
			const link = this.hub.connected(deviceId);
			if (!link || link.closed || !link.features.includes('fleet')) return;
			const device = await this.store.getDevice(deviceId);
			if (device && !device.revoked_at) await this.tell(link, false, device);
		});
	}

	/** Sends `fleet.changed` when the ship's document version moved, or always on connect. */
	private async tell(link: DeviceLink, always: boolean, device = link.device): Promise<void> {
		const { version } = await this.document(device);
		if (!always && version === link.fleetVersion) return;
		link.fleetVersion = version;
		link.send({ t: 'fleet.changed', version });
	}

	private enqueue(work: () => Promise<void>): Promise<void> {
		const run = this.queue.then(work).catch((err) => console.error('fleet:', (err as Error).message));
		this.queue = run;
		return run;
	}

	/**
	 * Run about once a minute: rechecks every connected ship, for changes nothing here was told of (a
	 * person joining or leaving a team, say), and forgets nonces and rate-limit bookkeeping no request
	 * can still need.
	 */
	sweep(): void {
		this.ships.sweep();
		void this.changed();
	}
}
