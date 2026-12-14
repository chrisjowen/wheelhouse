// Fleetyard v1's feature switches (docs/design.md, "Fleetyard v1"): an admin turns a feature on for
// everyone, or for named accounts besides. A feature with no switch saved has its default. These are
// the operator's say over what someone sees on Fleetyard, beside a fleet's entitlements, not instead.
import type { Db } from '../db.js';

/** The features Admin switches, in the order it shows them. */
export const FEATURES = [
	{ key: 'fleets', name: 'Fleets', what: 'Create fleets, invite people, accept invites.', on: true },
	{ key: 'cloud', name: 'Wheelhouse Cloud', what: 'Run a Wheelhouse in the cloud, reachable through the Gateway.', on: false },
	{ key: 'comms', name: 'Comms', what: 'Fleet chat between people and their Firstmates. Later.', on: false },
	{
		key: 'knowledge',
		name: 'Fleet knowledge',
		what: 'A knowledge store (Docket) for each fleet, made when this is on for the fleet’s owner, or for everyone. Off: new fleets get none.',
		on: false
	}
] as const;
export type Feature = (typeof FEATURES)[number]['key'];
export const isFeature = (v: unknown): v is Feature => FEATURES.some((f) => f.key === v);

/** One feature's switch: on for everyone or not, and the accounts it is on for besides. */
export interface Switch {
	key: Feature;
	name: string;
	what: string;
	everyone: boolean;
	accounts: { user_id: string; name: string; github_login: string | null }[];
}

/** Whether a feature is on for one account: on for everyone, or for them by name. */
export function switchedOn(s: Pick<Switch, 'everyone' | 'accounts'>, userId: string): boolean {
	return s.everyone || s.accounts.some((a) => a.user_id === userId);
}

export class FeatureSwitches {
	constructor(
		private db: Db,
		private now: () => number = Date.now
	) {}

	/** Every feature's switch, with its default where none was saved. */
	async list(): Promise<Switch[]> {
		const saved = new Map((await this.db.query<{ feature: string; everyone: boolean }>('select feature, everyone from feature_switches')).map((r) => [r.feature, r.everyone]));
		const accounts = await this.db.query<{ feature: string; user_id: string; name: string; github_login: string | null }>(
			'select a.feature, a.user_id, u.name, u.github_login from feature_accounts a join users u on u.id = a.user_id order by lower(u.name), u.id'
		);
		return FEATURES.map((f) => ({
			key: f.key,
			name: f.name,
			what: f.what,
			everyone: saved.get(f.key) ?? f.on,
			accounts: accounts.filter((a) => a.feature === f.key).map(({ feature: _, ...a }) => a)
		}));
	}

	/** What is on for one account, by feature. */
	async for(userId: string): Promise<Record<Feature, boolean>> {
		const all = await this.list();
		return Object.fromEntries(all.map((s) => [s.key, switchedOn(s, userId)])) as Record<Feature, boolean>;
	}

	async setEveryone(feature: Feature, on: boolean, by: string): Promise<void> {
		await this.db.query(
			'insert into feature_switches (feature, everyone, set_by, set_at) values ($1,$2,$3,$4) on conflict (feature) do update set everyone = $2, set_by = $3, set_at = $4',
			[feature, on, by, this.now()]
		);
	}

	/** Turns a feature on for one account besides everyone it is on for. */
	async addAccount(feature: Feature, userId: string, by: string): Promise<void> {
		await this.db.query('insert into feature_accounts (feature, user_id, set_by, set_at) values ($1,$2,$3,$4) on conflict do nothing', [feature, userId, by, this.now()]);
	}

	/** False when it wasn't on for them by name. */
	async removeAccount(feature: Feature, userId: string): Promise<boolean> {
		return (await this.db.query('delete from feature_accounts where feature = $1 and user_id = $2 returning user_id', [feature, userId])).length > 0;
	}

	/** The account an admin typed: an @GitHub login or a verified email address. */
	async findAccount(typed: string): Promise<{ id: string; name: string } | undefined> {
		const v = typed.trim().toLowerCase();
		if (!v) return undefined;
		const rows = v.includes('@') && !v.startsWith('@')
			? (await this.db.query<{ id: string; name: string; emails: string }>("select id, name, emails from users where emails like '%' || $1 || '%' order by created_at", [v]))
					.filter((u) => u.emails.split(',').includes(v))
					.slice(0, 1)
			: await this.db.query<{ id: string; name: string }>('select id, name from users where lower(github_login) = $1 limit 1', [v.replace(/^@/, '')]);
		return rows[0];
	}
}
