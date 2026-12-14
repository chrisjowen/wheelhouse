// Teams and their Docket (docs/teams.md): making a team makes its Docket database, and the portal
// reads that database with the team's own read-only key. What crews file goes in with a second key,
// write-only, after Fleetyard has checked it (src/teams/facts.ts). Every method takes the team the
// caller already checked membership of; nothing here looks a team up by anything a request says.
import crypto from 'node:crypto';
import type { Db } from '../db.js';
import { CompanyStore, emailDomains } from './company.js';
import { DocketCloud, DocketError, type SearchMatch } from './docket.js';
import { rememberArgs, relayStamp, type Fact } from './facts.js';
import { ONTOLOGY_VERSION, SEED_ONTOLOGY, customVersion } from './ontology.js';
import { TeamRecord } from './record.js';
import { TeamStore, type Team } from './teams.js';

/** A key is replaced this long before it expires. */
const REKEY_BEFORE = 7 * 24 * 60 * 60 * 1000;
/** How long the portal reuses a team's record before reading it again. */
const RECORD_TTL = 20_000;

export class DocketUnavailable extends Error {}

type KeyKind = 'read' | 'write';
const KEY_COLUMNS = {
	read: { key: 'docket_key', id: 'docket_key_id', expires: 'docket_key_expires_at', scope: 'docket:read', label: 'Gateway dev portal' },
	write: { key: 'docket_write_key', id: 'docket_write_key_id', expires: 'docket_write_key_expires_at', scope: 'docket:write', label: 'Gateway dev portal, crews filing' }
} as const;

/**
 * What happened to a push: the facts written, in order, and the first one that stopped the push, if
 * any (nothing after it is written). `refused` is Docket's own refusal of that fact (its ontology or
 * evidence rules); `failed` is anything else going wrong writing it (a transient Docket error, say) -
 * either way, `filed` still lists what landed before it, so the caller can audit and report that.
 */
export interface Filed {
	filed: { id: string; warnings: string[] }[];
	refused?: { id: string; message: string };
	failed?: { id: string; message: string };
}
export class Teams {
	readonly store: TeamStore;
	readonly companies: CompanyStore;
	private sealKey: Buffer | undefined;
	private records = new Map<string, { at: number; record: Promise<TeamRecord> }>();
	/** A key being issued, per team and kind, so concurrent pages don't each issue one. */
	private issuing = new Map<string, Promise<string>>();

	constructor(
		db: Db,
		readonly docket?: DocketCloud,
		masterKey?: string,
		private now: () => number = Date.now
	) {
		this.store = new TeamStore(db, now);
		this.companies = new CompanyStore(db, now);
		if (masterKey) this.sealKey = Buffer.from(crypto.hkdfSync('sha256', masterKey, 'wheelhouse-cloud', 'docket key seal v1', 32));
	}

	/**
	 * A new team with its maker as owner, in the company for their verified email domain (the first
	 * team there makes it; a later one joins it), and its Docket database made; 'limit' when they have
	 * made `max` teams (null: no limit).
	 */
	async create(name: string, slug: string, user: { id: string; emails: string }, max: number | null, canProvision = (_team: Team): boolean | Promise<boolean> => true): Promise<Team | 'taken' | 'limit'> {
		const orgId = await this.companies.resolve(emailDomains(user.emails), user.id, name);
		const made = await this.store.create(name, slug, user.id, orgId, max);
		if (made === 'limit' || made === 'taken') return made;
		if (await canProvision(made)) await this.provision(made);
		else await this.store.setDocket(made.id, { docket_state: 'off', docket_error: null });
		return (await this.store.get(made.id))!;
	}

	/**
	 * Whether this person reads the team's portal as a company Viewer: not a member, but a verified
	 * email at one of the team's company's domains.
	 */
	viewerAccess(team: Team, user: { emails: string }): Promise<boolean> {
		const domains = emailDomains(user.emails);
		return domains.length && team.org_id ? this.companies.hasDomain(team.org_id, domains) : Promise.resolve(false);
	}

	/**
	 * Turns every company from before company fleets into one (CompanyStore.backfillOrgs), then repairs
	 * teams made before company_id existed (a database that ran an earlier migration of this same
	 * schema): resolves each one's company from its maker's verified email domain, exactly as a fresh
	 * team would get one. Companies go first so such a team finds the one already at its domain. A
	 * no-op once every team has a company fleet, which is every team made from here on, so it is safe
	 * to call every time the gateway starts. A public email provider's domain on a company is taken off
	 * first (CompanyStore.dropPublicDomains), and answered, so start-up can log it.
	 */
	async backfillCompanies(): Promise<{ companyId: string; domain: string }[]> {
		await this.companies.backfillOrgs();
		const dropped = await this.companies.dropPublicDomains();
		const legacy = await this.store.needingCompany();
		for (const t of legacy) {
			const orgId = await this.companies.resolve(emailDomains(t.emails ?? ''), t.created_by, t.name);
			await this.store.setCompany(t.id, orgId);
		}
		// Their members join the fleets they were just put in.
		if (legacy.length) await this.companies.backfillOrgs();
		return dropped;
	}

	/**
	 * Makes (or finds) the team's database with the seed ontology, then a read key for it. Safe to run
	 * again after a failure: Docket returns the database it already made for this team.
	 */
	async provision(team: Team): Promise<void> {
		if (!this.docket) return this.store.setDocket(team.id, { docket_state: 'off', docket_error: null });
		try {
			let slug: string;
			try {
				slug = (await this.docket.createDatabase({ name: team.name, ownerRef: `fleetyard:team:${team.id}`, ontologyYaml: SEED_ONTOLOGY })).slug;
			} catch (err) {
				// Made before, with an older seed: Docket refuses the same owner_ref with another ontology.
				if (!(err instanceof DocketError && err.status === 409 && team.docket_db)) throw err;
				slug = team.docket_db;
				await this.docket.publishOntology(slug, SEED_ONTOLOGY);
			}
			await this.store.setDocket(team.id, { docket_db: slug, docket_ontology: ONTOLOGY_VERSION });
			Object.assign(team, { docket_db: slug, docket_ontology: ONTOLOGY_VERSION });
			await this.key(team, 'read', true);
			await this.store.setDocket(team.id, { docket_state: 'ready', docket_error: null });
			team.docket_state = 'ready';
		} catch (err) {
			const why = err instanceof DocketError ? err.message : 'Something went wrong making its database.';
			if (!(err instanceof DocketError)) console.error('teams: provisioning failed:', (err as Error).message);
			await this.store.setDocket(team.id, { docket_state: 'failed', docket_error: why });
			team.docket_state = 'failed';
		}
	}

	/** The team's record, read from its Docket (shared for a few seconds between pages). */
	async record(team: Team, fresh = false): Promise<TeamRecord> {
		const cached = this.records.get(team.id);
		if (!fresh && cached && this.now() - cached.at < RECORD_TTL) return cached.record;
		const record = this.withKey(team, 'read', async (key) => new TeamRecord(await this.docket!.documents(team.docket_db!, key), this.now()));
		this.records.set(team.id, { at: this.now(), record });
		record.catch(() => this.records.delete(team.id));
		return record;
	}

	/** Asks the team's Docket, as `docket_search` on its MCP endpoint. */
	search(team: Team, query: string, limit = 8): Promise<SearchMatch[]> {
		return this.withKey(team, 'read', (key) => this.docket!.search(team.docket_db!, key, query, limit));
	}

	/**
	 * Files a crew's facts, already checked (facts.ts), into the team's Docket: one `docket_remember`
	 * per fact, in order, each observation stamped with who filed it. `person` is the ship's person,
	 * from its key; `writer` is how the crew named itself. Stops at the first fact Docket refuses.
	 */
	async file(team: Team, person: string, writer: string, facts: Fact[]): Promise<Filed> {
		await this.currentOntology(team);
		const stamp = relayStamp(person, writer);
		const out: Filed = { filed: [] };
		try {
			for (const fact of facts) {
				try {
					const { warnings } = await this.withKey(team, 'write', (key) => this.docket!.remember(team.docket_db!, key, rememberArgs(fact, stamp)));
					out.filed.push({ id: fact.id, warnings });
				} catch (err) {
					if (err instanceof DocketError && (err.code === 'tool_error' || err.status === 400 || err.status === 422)) {
						out.refused = { id: fact.id, message: err.message };
					} else {
						if (!(err instanceof DocketError || err instanceof DocketUnavailable)) console.error('teams: filing failed:', (err as Error).message);
						out.failed = { id: fact.id, message: err instanceof Error ? err.message : 'Something went wrong writing this fact.' };
					}
					break;
				}
			}
		} finally {
			if (out.filed.length) this.forget(team.id);
		}
		return out;
	}

	/**
	 * Gives a team made with an older seed ontology the current one, so its crews can file the new
	 * types. A team that published an ontology of its own keeps it.
	 */
	private async currentOntology(team: Team): Promise<void> {
		if (!this.docket) throw new DocketUnavailable('Docket isn’t connected to this gateway, so this team has no Docket.');
		if (team.docket_state !== 'ready' || !team.docket_db) throw new DocketUnavailable('This team has no Docket yet.');
		if (team.docket_ontology === ONTOLOGY_VERSION || team.docket_ontology_yaml) return;
		await this.docket.publishOntology(team.docket_db, SEED_ONTOLOGY);
		await this.store.setDocket(team.id, { docket_ontology: ONTOLOGY_VERSION });
		team.docket_ontology = ONTOLOGY_VERSION;
	}

	/**
	 * One read-only MCP tool call on the team's Docket (`docket_search`, `docket_get`, `docket_ontology`),
	 * with the team's read key, for a ship's knowledge access (src/knowledge.ts). Docket's answer, as it gave it.
	 */
	readTool(team: Team, name: string, args: Record<string, unknown>): Promise<any> {
		return this.withKey(team, 'read', (key) => this.docket!.tool(team.docket_db!, key, name, args));
	}

	/**
	 * Publishes an ontology of the team's own in place of the seed (an owner or admin, over the team's
	 * MCP endpoint): Docket checks it, and refuses a breaking or narrowing change. From then on the
	 * team's facts are checked against it (ontologyOf) and the seed is never put back over it.
	 */
	async publishOntology(team: Team, yaml: string): Promise<string> {
		if (!this.docket) throw new DocketUnavailable('Docket isn’t connected to this gateway, so this team has no Docket.');
		if (team.docket_state !== 'ready' || !team.docket_db) throw new DocketUnavailable('This team has no Docket yet.');
		await this.docket.publishOntology(team.docket_db, yaml);
		const fields = { docket_ontology: customVersion(yaml), docket_ontology_yaml: yaml };
		await this.store.setDocket(team.id, fields);
		Object.assign(team, fields);
		this.forget(team.id);
		return fields.docket_ontology;
	}

	/** Drops what is kept of a team: after it changes hands, or for tests. */
	forget(teamId: string) {
		this.records.delete(teamId);
	}

	/** Runs a call with the team's read or write key, re-keying once if Docket refuses the key (revoked or expired). */
	private async withKey<T>(team: Team, kind: KeyKind, call: (key: string) => Promise<T>): Promise<T> {
		if (!this.docket) throw new DocketUnavailable('Docket isn’t connected to this gateway, so this team has no Docket.');
		if (team.docket_state !== 'ready' || !team.docket_db) throw new DocketUnavailable('This team has no Docket yet.');
		try {
			return await call(await this.key(team, kind));
		} catch (err) {
			if (!(err instanceof DocketError && err.badKey)) throw err;
			return call(await this.key(team, kind, true));
		}
	}

	/** The team's read or write key: the sealed one while it has a week left, else a new one (and the old revoked). */
	private key(team: Team, kind: KeyKind, fresh = false): Promise<string> {
		const col = KEY_COLUMNS[kind];
		const sealedKey = team[col.key];
		if (!fresh && sealedKey && (team[col.expires] ?? 0) - this.now() > REKEY_BEFORE) {
			const key = this.open(sealedKey);
			if (key) return Promise.resolve(key);
		}
		const pending = this.issuing.get(`${team.id}:${kind}`);
		if (pending) return pending;
		const issue = (async () => {
			const old = team[col.id];
			const issued = await this.docket!.issueKey(team.docket_db!, `${col.label} (${team.slug})`, col.scope);
			const sealed = this.seal(issued.key);
			const fields = { [col.key]: sealed, [col.id]: issued.id, [col.expires]: issued.expiresAt };
			await this.store.setDocket(team.id, fields);
			Object.assign(team, fields);
			if (old && old !== issued.id) await this.docket!.revokeKey(team.docket_db!, old).catch((err) => console.error('teams: revoking an old key:', (err as Error).message));
			return issued.key;
		})().finally(() => this.issuing.delete(`${team.id}:${kind}`));
		this.issuing.set(`${team.id}:${kind}`, issue);
		return issue;
	}

	/** A key sealed for the database (AES-256-GCM, bound to nothing it could be swapped with). */
	private seal(key: string): string {
		if (!this.sealKey) throw new Error('no key to seal with');
		const iv = crypto.randomBytes(12);
		const cipher = crypto.createCipheriv('aes-256-gcm', this.sealKey, iv);
		const sealed = Buffer.concat([cipher.update(key, 'utf8'), cipher.final()]);
		return ['v1', iv, sealed, cipher.getAuthTag()].map((p) => (typeof p === 'string' ? p : p.toString('base64url'))).join('.');
	}

	private open(sealed: string): string | undefined {
		const [v, iv, data, tag] = sealed.split('.');
		if (v !== 'v1' || !iv || !data || !tag || !this.sealKey) return undefined;
		try {
			const decipher = crypto.createDecipheriv('aes-256-gcm', this.sealKey, Buffer.from(iv, 'base64url'));
			decipher.setAuthTag(Buffer.from(tag, 'base64url'));
			return Buffer.concat([decipher.update(Buffer.from(data, 'base64url')), decipher.final()]).toString('utf8');
		} catch {
			return undefined;
		}
	}
}
