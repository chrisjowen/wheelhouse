// Data access. Every token is 32 random bytes handed out once; only its SHA-256 is stored.
import crypto from 'node:crypto';
import type { Db } from './db.js';
import { FleetGrants } from './grants.js';
import { NO_PASSWORD } from './password.js';
import { b64u, fingerprint } from './protocol.js';
import type { Override, Policy } from './entitlements/resolve.js';

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;
/** Sessions slide (design.md, "Sessions"): use keeps them alive up to their absolute end. */
export const CONTROL_ABSOLUTE = 30 * DAY;
export const CONTROL_IDLE = 7 * DAY;
export const STEPUP_FRESH = 15 * MIN;
export const RELAY_ABSOLUTE = 30 * DAY;
export const RELAY_IDLE = 12 * HOUR;
/** A session or relay cookie in use gets a new token this often; the one it replaces works on briefly. */
export const ROTATE_AFTER = HOUR;
export const ROTATE_GRACE = MIN;
export const INVITE_TTL = 72 * HOUR;
export const PAIRING_TTL = 10 * MIN;
/** A one-time pairing key (protocol.md §3.7) is good this long after it is made. */
export const PAIRING_KEY_TTL = 10 * MIN;
/** How long a GitHub (or OpenID Connect) sign-in may take, and then how long an account not made yet has to be made. */
export const GITHUB_SIGNIN_TTL = 10 * MIN;
export const GITHUB_PENDING_TTL = 15 * MIN;

export const newToken = () => crypto.randomBytes(32).toString('base64url');
export const hashToken = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

const RELAY_LABEL_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
export function newLabel(): string {
	const bytes = crypto.randomBytes(20);
	let out = '';
	for (const b of bytes) out += RELAY_LABEL_ALPHABET[b & 31];
	return out;
}

/**
 * A token that rotates (control sessions, relay entries): `token_hash` is the current one and
 * `prev_token_hash` the one it replaced. The old one keeps working until the new one is first used,
 * and ROTATE_GRACE after that for requests already on their way, so a new cookie that never reached
 * the browser doesn't sign it out.
 */
export interface Rotating {
	token_hash: string;
	prev_token_hash: string | null;
	prev_until: number | null;
	rotated_at: number | null;
	created_at: number;
}

/** Whether `hash` (presented by a browser) still opens a row it matched; false for a spent old token. */
export function tokenUsable(row: Rotating, hash: string, now: number): boolean {
	if (row.token_hash === hash) return true;
	return row.prev_token_hash === hash && (row.prev_until === null || row.prev_until > now);
}

const USER_CODE_ALPHABET = '23456789BCDFGHJKLMNPQRSTVWXZ';
export function newUserCode(): string {
	let out = '';
	while (out.length < 8) {
		const b = crypto.randomBytes(1)[0]!;
		// 28 symbols: reject the top of the byte range so every symbol is equally likely.
		if (b < 252) out += USER_CODE_ALPHABET[b % 28];
	}
	return out;
}
export const formatUserCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;

export interface User {
	id: string;
	name: string;
	is_admin: boolean;
	webauthn_user_id: string;
	created_at: number;
	disabled_at: number | null;
	/** The GitHub account it signs in with; null until one is linked. */
	github_id: number | null;
	github_login: string | null;
	/** The OpenID Connect identity it signs in with (src/oidc.ts); null until one is linked. */
	oidc_issuer: string | null;
	oidc_subject: string | null;
	/** The OpenID Connect identity's own verified email addresses, comma-separated and lower-case. */
	oidc_emails: string;
	/** The email address it signs in with a password as (password_identities); null until one is linked. */
	password_email: string | null;
	/**
	 * Every verified email address the user has: what GitHub and the OpenID Connect provider each
	 * reported at their last sign-in, and the one it signs in with a password as, comma-separated and lower-case.
	 */
	emails: string;
}
/** An OpenID Connect sign-in under way (db.ts oidc_signins); the oidc_ fields are set once the provider sent the browser back. */
export interface OidcSignin {
	id: string;
	state: string;
	verifier: string;
	nonce: string;
	next: string;
	created_at: number;
	expires_at: number;
	oidc_issuer: string | null;
	oidc_subject: string | null;
	oidc_name: string | null;
	/** Its verified emails, comma-separated and lower-case. */
	oidc_emails: string;
	/** Which provider it was started with: `google`, or `oidc` for the gateway's own. */
	provider: string;
}
/** What a link mailed to an email identity does (db.ts password_tokens): confirm it, set a new password, or sign in. */
export type PasswordTokenKind = 'verify' | 'reset' | 'signin';
/** An email and password identity (db.ts password_identities). */
export interface PasswordIdentity {
	id: string;
	email: string;
	hash: string;
	user_id: string | null;
	created_at: number;
	updated_at: number;
	verified_at: number | null;
}
/** A confirmed email sign-in with no account yet (db.ts password_signins), with its address. */
export interface PasswordSignin {
	id: string;
	identity_id: string;
	email: string;
	next: string;
	created_at: number;
	expires_at: number;
}
/** A GitHub sign-in under way (db.ts github_signins); the github_ fields are set once GitHub sent the browser back. */
export interface GithubSignin {
	id: string;
	state: string;
	verifier: string;
	next: string;
	created_at: number;
	expires_at: number;
	github_id: number | null;
	github_login: string | null;
	github_name: string | null;
	github_token: string | null;
	/** The scopes GitHub granted its token, space-separated. */
	github_scopes: string;
}
export interface Passkey {
	id: string;
	user_id: string;
	public_key: string;
	counter: number;
	transports: string;
	name: string;
	created_at: number;
	last_used_at: number | null;
}
export interface Invite {
	id: string;
	kind: 'signup' | 'recovery';
	is_admin: boolean;
	user_id: string | null;
	github_login: string | null;
	note: string;
	created_by: string | null;
	created_at: number;
	expires_at: number;
	used_at: number | null;
	used_by: string | null;
	revoked_at: number | null;
}
/** A message from the Contact us form (db.ts access_requests). */
export interface AccessRequest {
	id: string;
	kind: 'github' | 'email';
	/** A GitHub login or an email address, as kind says. */
	contact: string;
	note: string;
	ip: string;
	created_at: number;
	invited_at: number | null;
	invite_id: string | null;
	dismissed_at: number | null;
	handled_by: string | null;
}
export interface Session {
	id: string;
	user_id: string;
	created_at: number;
	last_seen_at: number;
	expires_at: number;
	stepup_at: number;
	ended_at: number | null;
	ip: string;
	user_agent: string;
	/** Made by signing in (GitHub, Google, the OpenID Connect provider or email and password), not a passkey-only session from before. */
	github: boolean;
	/** Token rotation (Rotating); absent on a Session built in memory. */
	token_hash?: string;
	prev_token_hash?: string | null;
	prev_until?: number | null;
	rotated_at?: number | null;
}
export interface Device {
	id: string;
	user_id: string;
	public_key: string;
	fingerprint: string;
	name: string;
	platform: string;
	agent_version: string;
	paired_at: number;
	last_connected_at: number | null;
	last_seen_at: number | null;
	revoked_at: number | null;
	/** The fleet it belongs to: its owner's personal one. Null only until start-up backfills it. */
	org_id: string | null;
	/** When it first proved a signed protocol-v3 connect (protocol.md §4); null if it never has. */
	signed_v3_at: number | null;
	/** When it first connected with a sealed origin (protocol.md §12.7); null if it never has. */
	sealed_origin_at: number | null;
	/** Its machine label (protocol.md §12.1), drawn the first time it takes `sealed-origin`; never reused. */
	machine_label: string | null;
	/** When its fleet grants were decided (src/grants.ts); null until start-up decides them for one from before. */
	grants_at: number | null;
}
export interface Pairing {
	id: string;
	public_key: string;
	fingerprint: string;
	user_code: string;
	name: string;
	platform: string;
	agent_name: string;
	agent_version: string;
	ip: string;
	/** The real fingerprint and three decoys, comma-separated, in the order the page shows them. */
	choices: string;
	created_at: number;
	expires_at: number;
	status: 'pending' | 'approved' | 'denied' | 'expired';
	user_id: string | null;
	device_id: string | null;
	decided_at: number | null;
	/** Protocol 2: the challenge the connector wants the approval to sign (b64u), if any. */
	pin_challenge: string | null;
	/** Once approved: JSON of the passkeys to pin and the signed challenge (protocol.md §3.2). */
	pin_result: string | null;
}
/** A one-time pairing key (protocol.md §3.7), as kept: only its hash, never the key. */
export interface PairingKey {
	id: string;
	user_id: string;
	key_hash: string;
	/** Where it was made from. */
	ip: string;
	/** JSON of the passkeys a computer redeeming it pins and the passkey's signature over its challenge. */
	pins: string | null;
	created_at: number;
	expires_at: number;
	used_at: number | null;
	/** The pairing redeeming it made: an approved one, its computer as its device. */
	pairing_id: string | null;
	cancelled_at: number | null;
}
export interface RelaySession {
	id: string;
	label: string;
	user_id: string;
	device_id: string;
	control_session_id: string;
	created_at: number;
	expires_at: number;
	last_seen_at: number;
	ended_at: number | null;
	end_reason: string | null;
	ip: string;
	user_agent: string;
	requests: number;
	sockets: number;
	bytes_in: number;
	bytes_out: number;
}
/** A live relay session, as Admin > Connected now lists it: who, on which machine, and when it was last used. */
export interface LiveSession {
	user_id: string;
	user_name: string;
	user_disabled: boolean;
	device_id: string;
	device_name: string;
	last_seen_at: number;
}

/** A hosted machine's state, as the gateway keeps it (docs/hosted.md). */
export type HostedState = 'provisioning' | 'starting' | 'running' | 'stopping' | 'stopped' | 'deleting' | 'deleted' | 'failed';

export interface HostedMachine {
	id: string;
	user_id: string;
	name: string;
	size: string;
	region: string;
	plan: string;
	crew: string;
	state: HostedState;
	state_at: number;
	/** Why it last stopped: 'user', 'idle', or a failure. */
	stop_reason: string | null;
	provisioner: string;
	instance_id: string | null;
	device_id: string | null;
	created_at: number;
	deleted_at: number | null;
	/** When this run started, while it runs. */
	running_since: number | null;
	/** The last time someone kept it running by hand. */
	active_at: number | null;
	/** Running time metered in meter_month ('YYYY-MM'), not counting the current run. */
	meter_month: string;
	meter_ms: number;
	/** Until when its one-time provisioning token pairs it, and when it was used (docs/hosted.md). */
	token_expires_at: number | null;
	token_used_at: number | null;
	/** The setup answers it was launched with (src/hosted/agents.ts); null when it has none. */
	agent: string | null;
	auth: string | null;
	provider: string | null;
	/** When it was first opened: until then Open goes to its setup. */
	opened_at: number | null;
	/** Which of its owner's GitHub tokens it holds (src/github.ts tokenTag); null for none. */
	github_sent: string | null;
	/** Its SSH host keys, a JSON list of '<type> <base64>' its connector last reported (protocol.md §6.8). */
	ssh_host_keys: string | null;
	/** Its device key's signature over those host keys (protocol.md §6.8); null when it gave none that checks. */
	ssh_host_keys_sig: string | null;
	/** The credential ids of the passkeys it pinned, a JSON list: given at creation, then as its connector last reported them. */
	pins: string | null;
	/** The fleet it belongs to: its owner's personal one. Null only until start-up backfills it. */
	org_id: string | null;
	/** Stable launch idempotency key for the provider create request, when one was supplied. */
	create_request_id: string | null;
	/** A new AWS connector key awaiting explicit fingerprint confirmation. */
	pending_device_key: string | null;
	/** `provider` when AWS attestation verifies; otherwise the explicit fingerprint fallback is required. */
	pending_trust_mode: 'provider' | 'fingerprint-fallback' | null;
	/** When the target's provider-signed AWS identity was last verified. */
	provider_identity_at: number | null;
	/** The fingerprint independently checked by an administrator before provisioning is accepted. */
	trusted_device_fingerprint: string | null;
	trusted_device_at: number | null;
	trust_confirmed_by: string | null;
	/** When Firstmate most recently reported a safe drain before the provider could stop this home. */
	drain_verified_at: number | null;
	/** When it last hibernated (an idle stop that kept its memory), until it runs again; null after a plain stop. */
	hibernated_at: number | null;	/** Deleted, rather than stopped, once it goes idle (src/cloud-policy.ts). False for one from before. */
	ephemeral: boolean;
	/** The fleet it was launched for from Wheelhouse, whose cloud policy it was checked against; null for one from before. */
	launched_for: string | null;
}

/** A mate key (protocol.md §6.8): a paired computer's SSH public key, handed to its owner's hosted machines. */
export interface SshKey {
	id: string;
	user_id: string;
	device_id: string;
	/** '<type> <base64>', no comment. */
	public_key: string;
	/** SHA256:…, as ssh-keygen shows it. */
	fingerprint: string;
	created_at: number;
	revoked_at: number | null;
}

/** The latest mate list its owner's passkey signed for one hosted machine (protocol.md §6.8). */
export interface SignedMateList {
	machine_id: string;
	user_id: string;
	version: number;
	/** The exact JSON signed. */
	content: string;
	/** The passkey assertion, as JSON. */
	assertion: string;
	signed_at: number;
}

export interface Mate {
	id: string;
	user_id: string;
	name: string;
	charter: string;
	/** The Firstmate it reports to, and the machine it runs on: 'device:<id>' or 'hosted:<id>'. */
	parent_ref: string;
	machine_ref: string;
	/** Comma-separated. */
	projects: string;
	/** A reported Firstmate home for a signed remote-mate registration; empty for planned mates. */
	home: string;
	created_at: number;
	retired_at: number | null;
	/** The fleet it belongs to: its owner's personal one. Null only until start-up backfills it. */
	org_id: string | null;
}

/**
 * A fleet (docs/design.md, "Fleets"): who ships, hosted machines and mates belong to. Every user owns a
 * personal one (personal_of them), and every company is one of kind 'company' (src/teams/company.ts).
 */
export interface Organization {
	id: string;
	/** The user's GitHub login for a personal fleet once they link one, until then personalSlug(user). */
	slug: string;
	name: string;
	kind: 'personal' | 'company';
	/** Every fleet is on 'beta' for now: exactly what everyone could do before fleets. */
	plan: string;
	personal_of: string | null;
	created_by: string | null;
	created_at: number;
	suspended_at: number | null;
	docket_binding: 'shared' | 'dedicated';
	/**
	 * When it was made or chosen (fleets first): null for a personal fleet its owner hasn't picked
	 * "Just me" for, which nothing shows; 0 for a fleet from before this column.
	 */
	set_up_at: number | null;
}
/** The roles an org member holds, one each. A Viewer is not stored: it comes from an org domain. */
export type OrgRole = 'owner' | 'admin' | 'billing' | 'member';
export interface OrgMember {
	org_id: string;
	user_id: string;
	role: OrgRole;
	joined_at: number;
}
/** A fleet's billing contacts were told its hosted machines spent 80% of its monthly cap, or passed it (100). */
export interface SpendNotice {
	org_id: string;
	/** 'YYYY-MM' (UTC), as catalog.monthOf. */
	month: string;
	level: 80 | 100;
	/** Cents, when it went out. */
	spent: number;
	cap: number;
	at: number;
}
/**
 * A personal fleet's slug until it can take its owner's GitHub login. The underscore keeps it clear
 * of every GitHub login and team slug, so it never takes a name someone could want.
 */
export const personalSlug = (userId: string) => `user_${userId.replaceAll('-', '')}`;

/** Where a mate launch is (docs/gateway-contracts.md, "New mate machine"). */
export type MateLaunchState = 'pending' | 'launching' | 'launched' | 'failed';

/** A second mate asked for on a new machine of its own, waiting for or past its owner's passkey. */
export interface MateLaunch {
	id: string;
	user_id: string;
	/** The asker's idempotency key: the same id always names this launch. */
	request_id: string;
	/** The paired computer that asked through the machines API; null when asked on Fleetyard's page. */
	device_id: string | null;
	/** The Firstmate it reports to: 'device:<id>' or 'hosted:<id>'. */
	parent_ref: string;
	name: string;
	charter: string;
	/** Comma-separated. */
	projects: string;
	size: string;
	region: string;
	plan: string;
	agent: string;
	auth: string;
	provider: string | null;
	/** The mate key its first mate list names, if any. */
	ssh_key_id: string | null;
	/** Its machine is ephemeral (src/cloud-policy.ts). */
	ephemeral: boolean;
	/** The fleet it is launched for, from Wheelhouse; null when asked for none. */
	launched_for: string | null;
	/** The id its machine gets, reserved so the passkey can sign the machine's first mate list. */
	machine_id: string;
	mate_id: string | null;
	state: MateLaunchState;
	/** Why it failed, when it did. */
	message: string | null;
	created_at: number;
	/** A pending launch its owner did not approve by then is never launched. */
	expires_at: number;
	decided_at: number | null;
}

/**
 * Managed installations retain the existing per-account safety ceiling.
 */
export const HOSTED_SLOTS = 5;
/** How long a hosted machine has to boot and pair itself with its provisioning token. */
export const PROVISION_TTL = 60 * MIN;
/** How long a mate launch waits for its owner's passkey. */
export const MATE_LAUNCH_TTL = 30 * MIN;

export interface AuditRow {
	id: number;
	at: number;
	user_id: string | null;
	device_id: string | null;
	kind: string;
	ip: string;
	detail: string;
}

/** Limits as an entitlement row holds them (JSON, by limit name); anything else is no limits. */
function parseLimits(json: string): Record<string, unknown> {
	try {
		const v: unknown = JSON.parse(json);
		return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
	} catch {
		return {};
	}
}

/** A user's columns, leaving out their GitHub token: that is read only through githubToken. */
const USER_COLUMNS =
	'id, name, is_admin, webauthn_user_id, created_at, disabled_at, github_id, github_login, oidc_issuer, oidc_subject, oidc_emails, emails, (select p.email from password_identities p where p.user_id = users.id) as password_email';

export interface UsageSnapshot {
	usersTotal: number;
	signupsLast24Hours: number;
	activeUsersDaily: number;
	activeUsersWeekly: number;
	pairedRemotes: number;
	activeRelaySessions: number;
}

export class Store {
	/** Which organisation fleets each machine serves (src/grants.ts). */
	readonly grants: FleetGrants;

	constructor(
		readonly db: Db,
		readonly now: () => number = Date.now,
		private onUserCreated?: () => void
	) {
		this.grants = new FleetGrants(db, () => this.now());
	}

	private async one<T>(sql: string, params: unknown[]): Promise<T | undefined> {
		return (await this.db.query<T>(sql, params))[0];
	}

	// ---- users and passkeys ----

	async createUser(name: string, isAdmin: boolean): Promise<User> {
		const id = crypto.randomUUID();
		const user: User = {
			id,
			name,
			is_admin: isAdmin,
			webauthn_user_id: crypto.randomBytes(16).toString('base64url'),
			created_at: this.now(),
			disabled_at: null,
			github_id: null,
			github_login: null,
			oidc_issuer: null,
			oidc_subject: null,
			oidc_emails: '',
			password_email: null,
			emails: ''
		};
		await this.db.query(
			'insert into users (id, name, is_admin, webauthn_user_id, created_at) values ($1,$2,$3,$4,$5)',
			[user.id, user.name, user.is_admin, user.webauthn_user_id, user.created_at]
		);
		await this.makePersonalOrgs(user.id);
		if (isAdmin) await this.backfillAdminMachines(user.id);
		this.onUserCreated?.();
		return user;
	}

	getUser(id: string) {
		return this.one<User>(`select ${USER_COLUMNS} from users where id = $1`, [id]);
	}

	getUserByWebauthnId(wid: string) {
		return this.one<User>(`select ${USER_COLUMNS} from users where webauthn_user_id = $1`, [wid]);
	}

	listUsers() {
		return this.db.query<User>(`select ${USER_COLUMNS} from users order by created_at`);
	}

	getUserByGithubId(githubId: number) {
		return this.one<User>(`select ${USER_COLUMNS} from users where github_id = $1`, [githubId]);
	}

	/**
	 * The GitHub account a user signs in with, and, when given, its latest token (sealed); without
	 * one the token kept for their hosted machines stays. False when that GitHub account already
	 * belongs to another user, or the user already signs in with another one.
	 */
	async linkGithub(userId: string, g: { id: number; login: string }, sealedToken?: string): Promise<boolean> {
		const taken = await this.getUserByGithubId(g.id);
		if (taken && taken.id !== userId) return false;
		try {
			const linked = await this.db.query(
				`update users set github_id = $2, github_login = $3, github_token = coalesce($4::text, github_token),
				 github_token_at = case when $4::text is null then github_token_at else $5 end
				 where id = $1 and (github_id is null or github_id = $2) returning id`,
				[userId, g.id, g.login, sealedToken ?? null, this.now()]
			);
			if (linked.length) await this.claimLoginSlug(userId, g.login);
			return linked.length > 0;
		} catch (err) {
			if ((err as { code?: string }).code === '23505') return false;
			throw err;
		}
	}

	getUserByOidc(issuer: string, subject: string) {
		return this.one<User>(`select ${USER_COLUMNS} from users where oidc_issuer = $1 and oidc_subject = $2`, [issuer, subject]);
	}

	/**
	 * The OpenID Connect identity a user signs in with. False when it already belongs to another
	 * user, or the user already signs in with another one.
	 */
	async linkOidc(userId: string, o: { issuer: string; subject: string }): Promise<boolean> {
		const taken = await this.getUserByOidc(o.issuer, o.subject);
		if (taken && taken.id !== userId) return false;
		try {
			const linked = await this.db.query(
				`update users set oidc_issuer = $2, oidc_subject = $3
				 where id = $1 and (oidc_subject is null or (oidc_issuer = $2 and oidc_subject = $3)) returning id`,
				[userId, o.issuer, o.subject]
			);
			return linked.length > 0;
		} catch (err) {
			if ((err as { code?: string }).code === '23505') return false;
			throw err;
		}
	}

	/**
	 * Replaces the verified emails one sign-in identity reported for this user (docs/teams.md, the
	 * Viewer role), keeping the others': `emails` becomes GitHub's, the provider's and the email sign-in's together.
	 */
	async setEmails(userId: string, emails: string[], from: 'github' | 'oidc' | 'password' = 'github'): Promise<void> {
		const own = [...new Set(emails.map((e) => e.toLowerCase()))].join(',');
		// One statement, so two sign-ins at once each keep the other's list. SQLite's driver has the merge as a
		// function of its own (sqlite.ts); Postgres does it with arrays.
		const merged =
			this.db.dialect === 'sqlite'
				? `merge_emails(case when $3 = 'github' then $2 else github_emails end, case when $3 = 'oidc' then $2 else oidc_emails end,
					case when $3 = 'password' then $2 else password_emails end)`
				: `coalesce((
					select string_agg(e, ',' order by min_ord)
					from (
						select e, min(ord) as min_ord
						from unnest(
							coalesce(string_to_array(case when $3 = 'github' then $2 else github_emails end, ','), '{}'::text[]) ||
							coalesce(string_to_array(case when $3 = 'oidc' then $2 else oidc_emails end, ','), '{}'::text[]) ||
							coalesce(string_to_array(case when $3 = 'password' then $2 else password_emails end, ','), '{}'::text[])
						) with ordinality as t(e, ord)
						where e <> ''
						group by e
					) s
				), '')`;
		await this.db.query(
			`update users set
				github_emails = case when $3 = 'github' then $2 else github_emails end,
				oidc_emails = case when $3 = 'oidc' then $2 else oidc_emails end,
				password_emails = case when $3 = 'password' then $2 else password_emails end,
				emails = ${merged}
			where id = $1`,
			[userId, own, from]
		);
	}

	// ---- fleets (organizations) ----

	/**
	 * The personal fleet, owned by them alone, of one user, or with none given of every user without
	 * one yet. Safe to re-run and to race: nobody gets two. The slug is personalSlug's.
	 */
	private async makePersonalOrgs(userId?: string): Promise<void> {
		const make = `insert into organizations (id, slug, name, kind, personal_of, created_by, created_at)
				select gen_random_uuid(), 'user_' || replace(u.id::text, '-', ''), u.name, 'personal', u.id, u.id, $1
				from users u where ($2::uuid is null or u.id = $2) and not exists (select 1 from organizations o where o.personal_of = u.id)
				on conflict do nothing returning id, personal_of, created_at`;
		if (this.db.dialect !== 'sqlite') {
			await this.db.query(
				`with made as (${make})
				insert into org_members (org_id, user_id, role, joined_at) select id, personal_of, 'owner', created_at from made`,
				[this.now(), userId ?? null]
			);
			return;
		}
		// SQLite has no insert inside a with: each fleet just made gets its owner in a statement of its own.
		const made = await this.db.query<{ id: string; personal_of: string; created_at: number }>(make, [this.now(), userId ?? null]);
		for (const o of made) {
			await this.db.query(`insert into org_members (org_id, user_id, role, joined_at) values ($1, $2, 'owner', $3)`, [o.id, o.personal_of, o.created_at]);
		}
	}

	/** A user's personal fleet, made now for one from before fleets. */
	async personalOrg(userId: string): Promise<Organization> {
		const sql = 'select * from organizations where personal_of = $1';
		const found = await this.one<Organization>(sql, [userId]);
		if (found) return found;
		await this.makePersonalOrgs(userId);
		return (await this.one<Organization>(sql, [userId]))!;
	}

	/** Names a user's personal fleet after their GitHub login, while it has its stand-in slug and the login is free. */
	private async claimLoginSlug(userId: string, login: string): Promise<void> {
		try {
			await this.db.query(
				'update organizations set slug = $2 where personal_of = $1 and slug = $3 and not exists (select 1 from organizations where slug = $2)',
				[userId, login.toLowerCase(), personalSlug(userId)]
			);
		} catch (err) {
			// Taken in the same instant: keep the stand-in.
			if ((err as { code?: string }).code !== '23505') throw err;
		}
	}

	/**
	 * Fleets for everything from before them (docs/design.md, "Fleets"), run at gateway start-up: a
	 * personal fleet for each user, named after their GitHub login where it is free (the earliest
	 * account wins), owning their ships, hosted machines and mates. Safe to re-run.
	 */
	async backfillOrgs(): Promise<void> {
		await this.makePersonalOrgs();
		const unnamed = await this.db.query<{ id: string; github_login: string }>(
			`select u.id, u.github_login from users u join organizations o on o.personal_of = u.id
			 where u.github_login is not null and o.slug = 'user_' || replace(u.id::text, '-', '') order by u.created_at, u.id`
		);
		for (const u of unnamed) await this.claimLoginSlug(u.id, u.github_login);
		for (const table of ['devices', 'hosted_machines', 'mates']) {
			await this.db.query(`update ${table} t set org_id = o.id from organizations o where t.org_id is null and o.personal_of = t.user_id`);
		}
	}

	getOrg(id: string) {
		return this.one<Organization>('select * from organizations where id = $1', [id]);
	}

	/** Someone's role in a fleet; undefined when they aren't a member of it (a Viewer isn't). */
	async orgRole(orgId: string, userId: string): Promise<OrgRole | undefined> {
		return (await this.one<{ role: OrgRole }>('select role from org_members where org_id = $1 and user_id = $2', [orgId, userId]))?.role;
	}

	/** The fleets someone is a member of, with their role in each: their personal one first. */
	orgsOf(userId: string): Promise<(Organization & { role: OrgRole })[]> {
		return this.db.query(
			"select o.*, m.role from org_members m join organizations o on o.id = m.org_id where m.user_id = $1 order by o.kind = 'personal' desc, o.name, o.id",
			[userId]
		);
	}

	/** The fleet with this slug. */
	orgBySlug(slug: string) {
		return this.one<Organization>('select * from organizations where slug = $1', [slug]);
	}

	/** A fleet's owners and admins, who set it up: the people a member asks. */
	orgAdmins(orgId: string): Promise<{ user_id: string; name: string; role: OrgRole }[]> {
		return this.db.query(
			"select m.user_id, u.name, m.role from org_members m join users u on u.id = m.user_id where m.org_id = $1 and m.role in ('owner', 'admin') order by m.role desc, u.name",
			[orgId]
		);
	}

	// ---- entitlements (src/entitlements) ----

	/** The operator's overrides for one fleet. */
	async listOverrides(orgId: string): Promise<Override[]> {
		const rows = await this.db.query<Omit<Override, 'limits'> & { limits: string }>('select feature, state, limits, reason from operator_overrides where org_id = $1', [orgId]);
		return rows.map((r) => ({ ...r, limits: parseLimits(r.limits) }));
	}

	/** An org's own feature settings. */
	listOrgFeatures(orgId: string): Promise<Policy[]> {
		return this.policies('select feature, enabled, limits, why, set_by from org_features where org_id = $1', orgId);
	}

	/** A team's own feature settings. */
	listTeamFeatures(teamId: string): Promise<Policy[]> {
		return this.policies('select feature, enabled, limits, why, set_by from team_features where team_id = $1', teamId);
	}

	/** Sets the operator's say over one feature for one fleet (operator_overrides). */
	async putOverride(orgId: string, feature: string, o: Omit<Override, 'feature'> & { by: string | null }): Promise<void> {
		await this.db.query(
			`insert into operator_overrides (org_id, feature, state, limits, reason, set_by, set_at) values ($1,$2,$3,$4,$5,$6,$7)
			 on conflict (org_id, feature) do update set state = excluded.state, limits = excluded.limits, reason = excluded.reason, set_by = excluded.set_by, set_at = excluded.set_at`,
			[orgId, feature, o.state, JSON.stringify(o.limits), o.reason, o.by, this.now()]
		);
	}

	/** Sets an org's own setting for one feature (org_features). */
	async putOrgFeature(orgId: string, feature: string, p: Omit<Policy, 'feature'>): Promise<void> {
		await this.putPolicy('org_features', 'org_id', orgId, feature, p);
	}

	/** Sets a team's own setting for one feature (team_features). */
	async putTeamFeature(teamId: string, feature: string, p: Omit<Policy, 'feature'>): Promise<void> {
		await this.putPolicy('team_features', 'team_id', teamId, feature, p);
	}

	private async putPolicy(table: 'org_features' | 'team_features', key: 'org_id' | 'team_id', id: string, feature: string, p: Omit<Policy, 'feature'>): Promise<void> {
		await this.db.query(
			`insert into ${table} (${key}, feature, enabled, limits, why, set_by, set_at) values ($1,$2,$3,$4,$5,$6,$7)
			 on conflict (${key}, feature) do update set enabled = excluded.enabled, limits = excluded.limits, why = excluded.why, set_by = excluded.set_by, set_at = excluded.set_at`,
			[id, feature, p.enabled, JSON.stringify(p.limits), p.why, p.by, this.now()]
		);
	}

	/** The teams of one fleet a person is on, with their role on each. */
	listOrgTeams(orgId: string, userId: string): Promise<{ id: string; slug: string; name: string; role: string }[]> {
		return this.db.query(
			'select t.id, t.slug, t.name, m.role from teams t join team_members m on m.team_id = t.id where t.org_id = $1 and m.user_id = $2 order by t.slug',
			[orgId, userId]
		);
	}

	private async policies(sql: string, id: string): Promise<Policy[]> {
		const rows = await this.db.query<{ feature: string; enabled: boolean; limits: string; why: string; set_by: string | null }>(sql, [id]);
		return rows.map(({ set_by, ...r }) => ({ ...r, limits: parseLimits(r.limits), by: set_by }));
	}

	/**
	 * Admins could always make hosted machines on AWS, which the beta plan has by invite only: an
	 * operator override that switches both hosted-machine features on for the personal fleet of one
	 * admin, or with none given of every admin. Run at gateway start-up and when an admin's account
	 * is made. It keeps any override already there, so one the operator later sets stands.
	 */
	async backfillAdminMachines(userId?: string): Promise<void> {
		await this.db.query(
			`insert into operator_overrides (org_id, feature, state, reason, set_at)
			 select o.id, f.feature, 'on', 'An admin before plans', $1
			 from users u join organizations o on o.personal_of = u.id
			 cross join (select 'cloud_firstmate' as feature union all select 'cloud_second_mates') f
			 where u.is_admin and ($2::uuid is null or u.id = $2)
			 on conflict do nothing`,
			[this.now(), userId ?? null]
		);
	}

	/** A user's GitHub token, sealed, if the gateway still keeps one. */
	async githubToken(userId: string): Promise<string | undefined> {
		return (await this.one<{ t: string | null }>('select github_token as t from users where id = $1', [userId]))?.t ?? undefined;
	}

	/** Forgets a user's GitHub token, unless a newer one has replaced it. */
	async forgetGithubToken(userId: string, sealedToken: string) {
		await this.db.query('update users set github_token = null, github_token_at = $3 where id = $1 and github_token = $2', [userId, sealedToken, this.now()]);
	}

	// ---- GitHub sign-ins under way ----

	/** Starts one; the returned token is the browser's cookie. */
	/**
	 * A GitHub sign-in for this browser. `current` is the one its cookie names: while that one is still
	 * waiting for GitHub, it is used again (going where this one goes), so signing in from a second
	 * tab, or again after going back, doesn't strand the first: both send GitHub the same state.
	 */
	async startGithubSignin(next: string, current?: string): Promise<{ token: string; state: string; verifier: string }> {
		if (current) {
			const live = await this.one<{ state: string; verifier: string }>(
				"update github_signins set next = $2 where token_hash = $1 and state <> '' and github_id is null and expires_at > $3 returning state, verifier",
				[hashToken(current), next, this.now()]
			);
			if (live) return { token: current, ...live };
		}
		const token = newToken();
		const state = newToken();
		const verifier = crypto.randomBytes(32).toString('base64url');
		const now = this.now();
		await this.db.query('delete from github_signins where expires_at < $1', [now]);
		await this.db.query(
			'insert into github_signins (id, token_hash, state, verifier, next, created_at, expires_at) values ($1,$2,$3,$4,$5,$6,$7)',
			[crypto.randomUUID(), hashToken(token), state, verifier, next, now, now + GITHUB_SIGNIN_TTL]
		);
		return { token, state, verifier };
	}

	async getGithubSignin(token: string): Promise<GithubSignin | undefined> {
		const row = await this.one<GithubSignin>('select * from github_signins where token_hash = $1', [hashToken(token)]);
		return row && row.expires_at > this.now() ? row : undefined;
	}

	/**
	 * Takes the sign-in's state, once: true only for the first callback that names it, so a replayed
	 * callback is refused.
	 */
	async claimGithubState(id: string, state: string): Promise<boolean> {
		const rows = await this.db.query("update github_signins set state = '' where id = $1 and state = $2 and state <> '' and expires_at > $3 returning id", [
			id,
			state,
			this.now()
		]);
		return rows.length === 1;
	}

	/** Who signed in, kept for a few minutes while they make or link their account. */
	async holdGithubSignin(id: string, g: { id: number; login: string; name: string }, sealedToken: string, scopes: readonly string[]) {
		await this.db.query(
			'update github_signins set github_id = $2, github_login = $3, github_name = $4, github_token = $5, github_scopes = $6, expires_at = $7 where id = $1',
			[id, g.id, g.login, g.name, sealedToken, scopes.join(' '), this.now() + GITHUB_PENDING_TTL]
		);
	}

	async endGithubSignin(id: string) {
		await this.db.query('delete from github_signins where id = $1', [id]);
	}

	// ---- OpenID Connect sign-ins under way (as GitHub's, with a nonce for the ID token) ----

	/** Starts one with `provider` (`google`, or `oidc` for the gateway's own); the returned token is the browser's cookie. */
	async startOidcSignin(next: string, provider = 'oidc'): Promise<{ token: string; state: string; verifier: string; nonce: string }> {
		const token = newToken();
		const state = newToken();
		const nonce = newToken();
		const verifier = crypto.randomBytes(32).toString('base64url');
		const now = this.now();
		await this.db.query('delete from oidc_signins where expires_at < $1', [now]);
		await this.db.query(
			'insert into oidc_signins (id, token_hash, state, verifier, nonce, next, created_at, expires_at, provider) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)',
			[crypto.randomUUID(), hashToken(token), state, verifier, nonce, next, now, now + GITHUB_SIGNIN_TTL, provider]
		);
		return { token, state, verifier, nonce };
	}

	async getOidcSignin(token: string): Promise<OidcSignin | undefined> {
		const row = await this.one<OidcSignin>('select * from oidc_signins where token_hash = $1', [hashToken(token)]);
		return row && row.expires_at > this.now() ? row : undefined;
	}

	/** Takes the sign-in's state, once (claimGithubState). */
	async claimOidcState(id: string, state: string): Promise<boolean> {
		const rows = await this.db.query("update oidc_signins set state = '' where id = $1 and state = $2 and state <> '' and expires_at > $3 returning id", [
			id,
			state,
			this.now()
		]);
		return rows.length === 1;
	}

	/** Who signed in, kept for a few minutes while they make or link their account. */
	async holdOidcSignin(id: string, o: { issuer: string; subject: string; name: string; emails: string[] }) {
		await this.db.query(
			'update oidc_signins set oidc_issuer = $2, oidc_subject = $3, oidc_name = $4, oidc_emails = $5, expires_at = $6 where id = $1',
			[id, o.issuer, o.subject, o.name, o.emails.join(','), this.now() + GITHUB_PENDING_TTL]
		);
	}

	async endOidcSignin(id: string) {
		await this.db.query('delete from oidc_signins where id = $1', [id]);
	}

	// ---- email and password (src/password.ts) ----

	getPasswordIdentity(email: string) {
		return this.one<PasswordIdentity>('select * from password_identities where email = $1', [email]);
	}

	getPasswordIdentityById(id: string) {
		return this.one<PasswordIdentity>('select * from password_identities where id = $1', [id]);
	}

	/**
	 * Keeps `hash` for `email`: a new identity, or a new password for one never confirmed (whoever
	 * registered it first may not own the address). Undefined when the address is already confirmed.
	 */
	async registerPassword(email: string, hash: string): Promise<PasswordIdentity | undefined> {
		const now = this.now();
		return this.one<PasswordIdentity>(
			`insert into password_identities (id, email, hash, created_at, updated_at) values ($1,$2,$3,$4,$4)
			 on conflict (email) do update set hash = excluded.hash, updated_at = excluded.updated_at
			 where password_identities.verified_at is null
			 returning *`,
			[crypto.randomUUID(), email, hash, now]
		);
	}

	/** A new link of `kind` for the identity, good for `ttl`; any earlier one of that kind stops working. */
	async newPasswordToken(identityId: string, kind: PasswordTokenKind, ttl: number, next = '/'): Promise<string> {
		const token = newToken();
		const now = this.now();
		await this.db.query('delete from password_tokens where (identity_id = $1 and kind = $2) or expires_at < $3', [identityId, kind, now]);
		await this.db.query('insert into password_tokens (id, identity_id, kind, token_hash, next, created_at, expires_at) values ($1,$2,$3,$4,$5,$6,$7)', [
			crypto.randomUUID(),
			identityId,
			kind,
			hashToken(token),
			next,
			now,
			now + ttl
		]);
		return token;
	}

	/** The identity a link of `kind` is for, while it is unused and in time; it stays usable (takePasswordToken spends it). */
	async peekPasswordToken(token: string, kind: PasswordTokenKind): Promise<{ id: string; identity: PasswordIdentity; next: string } | undefined> {
		const row = await this.one<{ id: string; identity_id: string; next: string }>(
			'select id, identity_id, next from password_tokens where token_hash = $1 and kind = $2 and used_at is null and expires_at > $3',
			[hashToken(token), kind, this.now()]
		);
		const identity = row && (await this.getPasswordIdentityById(row.identity_id));
		return row && identity ? { id: row.id, identity, next: row.next } : undefined;
	}

	/** Spends a link, once: false when another request already did. */
	async takePasswordToken(id: string): Promise<boolean> {
		const rows = await this.db.query('update password_tokens set used_at = $2 where id = $1 and used_at is null and expires_at > $2 returning id', [id, this.now()]);
		return rows.length === 1;
	}

	/**
	 * The email identity for `email`, made with no password if there is none yet, for a sign-in link
	 * to be mailed to (control/email-link-routes.ts).
	 */
	async emailIdentity(email: string): Promise<PasswordIdentity> {
		const now = this.now();
		await this.db.query('insert into password_identities (id, email, hash, created_at, updated_at) values ($1,$2,$3,$4,$4) on conflict (email) do nothing', [
			crypto.randomUUID(),
			email,
			NO_PASSWORD,
			now
		]);
		return (await this.getPasswordIdentity(email))!;
	}

	/**
	 * A sign-in link proved the address is its owner's: it is confirmed. A password set before it was
	 * confirmed is dropped, with the links still out to confirm it, since whoever chose it may not own the address.
	 */
	async confirmEmailBySignin(identityId: string) {
		const rows = await this.db.query<{ id: string }>(
			`update password_identities set hash = $3, updated_at = $2, verified_at = $2
			 where id = $1 and verified_at is null returning id`,
			[identityId, this.now(), NO_PASSWORD]
		);
		if (rows.length) await this.db.query("delete from password_tokens where identity_id = $1 and kind = 'verify'", [identityId]);
	}

	async confirmPasswordEmail(identityId: string) {
		await this.db.query('update password_identities set verified_at = coalesce(verified_at, $2) where id = $1', [identityId, this.now()]);
	}

	/** A new password; every link still out for the identity stops working. */
	async setPassword(identityId: string, hash: string) {
		await this.db.query('update password_identities set hash = $2, updated_at = $3 where id = $1', [identityId, hash, this.now()]);
		await this.db.query('delete from password_tokens where identity_id = $1', [identityId]);
	}

	/**
	 * The confirmed email identity a user signs in with a password as. False when it is another
	 * user's, or the user already signs in with another one.
	 */
	async linkPassword(userId: string, identityId: string): Promise<boolean> {
		try {
			const linked = await this.db.query(
				'update password_identities set user_id = $1 where id = $2 and verified_at is not null and (user_id is null or user_id = $1) returning id',
				[userId, identityId]
			);
			return linked.length > 0;
		} catch (err) {
			if ((err as { code?: string }).code === '23505') return false;
			throw err;
		}
	}

	/** Holds a confirmed email sign-in with no account yet; the returned token is the browser's cookie. */
	async startPasswordSignin(identityId: string, next: string): Promise<string> {
		const token = newToken();
		const now = this.now();
		await this.db.query('delete from password_signins where expires_at < $1', [now]);
		await this.db.query('insert into password_signins (id, token_hash, identity_id, next, created_at, expires_at) values ($1,$2,$3,$4,$5,$6)', [
			crypto.randomUUID(),
			hashToken(token),
			identityId,
			next,
			now,
			now + GITHUB_PENDING_TTL
		]);
		return token;
	}

	async getPasswordSignin(token: string): Promise<PasswordSignin | undefined> {
		return this.one<PasswordSignin>(
			`select s.id, s.identity_id, p.email, s.next, s.created_at, s.expires_at
			 from password_signins s join password_identities p on p.id = s.identity_id
			 where s.token_hash = $1 and s.expires_at > $2 and p.verified_at is not null`,
			[hashToken(token), this.now()]
		);
	}

	async endPasswordSignin(id: string) {
		await this.db.query('delete from password_signins where id = $1', [id]);
	}

	/** The name someone goes by here, as they set it on their Account page. */
	async setUserName(id: string, name: string) {
		await this.db.query('update users set name = $2 where id = $1', [id, name]);
	}

	async setUserDisabled(id: string, disabled: boolean) {
		await this.db.query('update users set disabled_at = $2 where id = $1', [
			id,
			disabled ? this.now() : null
		]);
	}

	async countUsers(): Promise<number> {
		const r = await this.one<{ n: number }>('select count(*)::int as n from users', []);
		return r?.n ?? 0;
	}

	/** Aggregate-only product usage for low-cardinality telemetry; never selects identity or payload fields. */
	async usageSnapshot(): Promise<UsageSnapshot> {
		const now = this.now();
		const row = await this.one<UsageSnapshot>(
			`select
				(select count(*)::int from users) as "usersTotal",
				(select count(*)::int from users where created_at >= $1) as "signupsLast24Hours",
				(select count(distinct s.user_id)::int from sessions s join users u on u.id = s.user_id
				 where s.ended_at is null and s.expires_at > $3 and s.last_seen_at >= $1 and u.disabled_at is null) as "activeUsersDaily",
				(select count(distinct s.user_id)::int from sessions s join users u on u.id = s.user_id
				 where s.ended_at is null and s.expires_at > $3 and s.last_seen_at >= $2 and u.disabled_at is null) as "activeUsersWeekly",
				(select count(*)::int from devices where revoked_at is null) as "pairedRemotes",
				(select count(*)::int from relay_sessions r join users u on u.id = r.user_id
				 where r.ended_at is null and r.expires_at > $3 and r.last_seen_at >= $4 and u.disabled_at is null) as "activeRelaySessions"`,
			[now - DAY, now - 7 * DAY, now, now - RELAY_IDLE]
		);
		return row ?? { usersTotal: 0, signupsLast24Hours: 0, activeUsersDaily: 0, activeUsersWeekly: 0, pairedRemotes: 0, activeRelaySessions: 0 };
	}

	async addPasskey(p: Omit<Passkey, 'created_at' | 'last_used_at'>): Promise<void> {
		await this.db.query(
			'insert into passkeys (id, user_id, public_key, counter, transports, name, created_at) values ($1,$2,$3,$4,$5,$6,$7)',
			[p.id, p.user_id, p.public_key, p.counter, p.transports, p.name, this.now()]
		);
	}

	getPasskey(id: string) {
		return this.one<Passkey>('select * from passkeys where id = $1', [id]);
	}

	listPasskeys(userId: string) {
		return this.db.query<Passkey>('select * from passkeys where user_id = $1 order by created_at', [
			userId
		]);
	}

	async usePasskey(id: string, counter: number) {
		await this.db.query('update passkeys set counter = $2, last_used_at = $3 where id = $1', [
			id,
			counter,
			this.now()
		]);
	}

	async renamePasskey(userId: string, id: string, name: string) {
		await this.db.query('update passkeys set name = $3 where id = $2 and user_id = $1', [
			userId,
			id,
			name
		]);
	}

	/** Removes a passkey unless it is the user's last one. */
	async removePasskey(userId: string, id: string): Promise<boolean> {
		const rows = await this.db.query(
			`delete from passkeys where user_id = $1 and id = $2
			 and (select count(*) from passkeys where user_id = $1) > 1 returning id`,
			[userId, id]
		);
		return rows.length > 0;
	}

	// ---- invites ----

	async createInvite(opts: {
		kind: 'signup' | 'recovery';
		isAdmin?: boolean;
		userId?: string | null;
		githubLogin?: string;
		note?: string;
		createdBy?: string | null;
	}): Promise<{ invite: Invite; token: string }> {
		const token = newToken();
		const now = this.now();
		const invite: Invite = {
			id: crypto.randomUUID(),
			kind: opts.kind,
			is_admin: opts.isAdmin ?? false,
			user_id: opts.userId ?? null,
			github_login: opts.githubLogin?.toLowerCase() ?? null,
			note: opts.note ?? '',
			created_by: opts.createdBy ?? null,
			created_at: now,
			expires_at: now + INVITE_TTL,
			used_at: null,
			used_by: null,
			revoked_at: null
		};
		await this.db.query(
			`insert into invites (id, token_hash, kind, is_admin, user_id, note, created_by, created_at, expires_at, github_login)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			[
				invite.id,
				hashToken(token),
				invite.kind,
				invite.is_admin,
				invite.user_id,
				invite.note,
				invite.created_by,
				invite.created_at,
				invite.expires_at,
				invite.github_login
			]
		);
		return { invite, token };
	}

	/** An invite that can still be used. */
	findUsableInvite(token: string) {
		return this.one<Invite>(
			`select * from invites where token_hash = $1 and used_at is null and revoked_at is null and expires_at > $2`,
			[hashToken(token), this.now()]
		);
	}

	/** Marks the invite used; false when someone else used it first. */
	async consumeInvite(id: string, userId: string): Promise<boolean> {
		const rows = await this.db.query(
			`update invites set used_at = $3, used_by = $2 where id = $1 and used_at is null and revoked_at is null and expires_at > $3 returning id`,
			[id, userId, this.now()]
		);
		return rows.length > 0;
	}

	listInvites() {
		return this.db.query<Invite>('select * from invites order by created_at desc limit 100');
	}

	async revokeInvite(id: string) {
		await this.db.query('update invites set revoked_at = $2 where id = $1 and used_at is null', [
			id,
			this.now()
		]);
	}

	// ---- requests for an invite ----

	/** Keeps every message as its own row, even from a contact who already has one waiting. */
	async addAccessRequest(r: { kind: AccessRequest['kind']; contact: string; note: string; ip: string }) {
		await this.db.query(
			`insert into access_requests (id, kind, contact, note, ip, created_at) values ($1, $2, $3, $4, $5, $6)`,
			[crypto.randomUUID(), r.kind, r.contact, r.note, r.ip, this.now()]
		);
	}

	/** Waiting requests first, oldest first, then the latest handled ones. */
	listAccessRequests() {
		return this.db.query<AccessRequest>(
			`select * from access_requests
			 order by (invited_at is null and dismissed_at is null) desc, case when invited_at is null and dismissed_at is null then created_at else -greatest(invited_at, dismissed_at) end
			 limit 100`
		);
	}

	/** Marks a waiting request handled by an admin; undefined when it was handled already. */
	handleAccessRequest(id: string, how: 'invited' | 'dismissed', by: string) {
		return this.one<AccessRequest>(
			`update access_requests set ${how === 'invited' ? 'invited_at' : 'dismissed_at'} = $2, handled_by = $3
			 where id = $1 and invited_at is null and dismissed_at is null returning *`,
			[id, this.now(), by]
		);
	}

	/** Links the invite to the request and to the same contact's other waiting ones, marking them invited too. */
	async linkAccessInvite(r: AccessRequest, inviteId: string) {
		await this.db.query(
			`update access_requests set invite_id = $2, invited_at = $3, handled_by = $4
			 where id = $1 or (kind = $5 and lower(contact) = lower($6) and invited_at is null and dismissed_at is null)`,
			[r.id, inviteId, r.invited_at, r.handled_by, r.kind, r.contact]
		);
	}

	/** Puts a request marked invited back to waiting when its invite could not be made. */
	async reopenAccessRequest(id: string) {
		await this.db.query('update access_requests set invited_at = null, handled_by = null where id = $1 and invite_id is null', [id]);
	}

	// ---- control sessions ----

	/**
	 * `passkey`: the user just used a passkey, which counts as a step-up for STEPUP_FRESH. Signing
	 * in alone doesn't: what needs a passkey still asks for it.
	 */
	async createSession(userId: string, ip: string, ua: string, opts: { passkey: boolean }): Promise<{ session: Session; token: string }> {
		const token = newToken();
		const now = this.now();
		const stepupAt = opts.passkey ? now : 0;
		const session: Session = {
			id: crypto.randomUUID(),
			user_id: userId,
			created_at: now,
			last_seen_at: now,
			expires_at: now + CONTROL_ABSOLUTE,
			stepup_at: stepupAt,
			ended_at: null,
			ip,
			user_agent: ua.slice(0, 300),
			github: true
		};
		await this.db.query(
			`insert into sessions (id, token_hash, user_id, created_at, last_seen_at, expires_at, stepup_at, ip, user_agent, github, rotated_at)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,true,$4)`,
			[
				session.id,
				hashToken(token),
				userId,
				now,
				now,
				session.expires_at,
				stepupAt,
				ip,
				session.user_agent
			]
		);
		return { session, token };
	}

	/**
	 * A live control session and its (enabled) user, refreshing its idle clock. A session from before
	 * GitHub sign-in (passkey only) no longer counts: sign in with GitHub, or the gateway's OpenID
	 * Connect provider, which the user must have linked. `token` is the cookie's new
	 * value when this request rotated it (design.md, "Sessions"), for the caller to set.
	 */
	async getLiveSession(token: string): Promise<{ session: Session; user: User; token?: string } | undefined> {
		const now = this.now();
		const hash = hashToken(token);
		const row = await this.one<
			Session & {
				u_name: string;
				u_is_admin: boolean;
				u_wid: string;
				u_created: number;
				u_disabled: number | null;
				u_gid: number | null;
				u_glogin: string | null;
				u_oiss: string | null;
				u_osub: string | null;
				u_oemails: string;
				u_pw: string | null;
				u_emails: string;
			}
		>(
			`select s.*, u.name as u_name, u.is_admin as u_is_admin, u.webauthn_user_id as u_wid,
			        u.created_at as u_created, u.disabled_at as u_disabled, u.github_id as u_gid, u.github_login as u_glogin,
			        u.oidc_issuer as u_oiss, u.oidc_subject as u_osub, u.oidc_emails as u_oemails, u.emails as u_emails,
			        (select p.email from password_identities p where p.user_id = u.id) as u_pw
			 from sessions s join users u on u.id = s.user_id
			 where s.token_hash = $1 or s.prev_token_hash = $1`,
			[hash]
		);
		if (!row || !tokenUsable(row as Rotating, hash, now)) return undefined;
		if (!row.github || (!row.u_gid && !row.u_osub && !row.u_pw) || !this.sessionAlive(row) || row.u_disabled) return undefined;
		if (now - row.last_seen_at > MIN) {
			await this.db.query('update sessions set last_seen_at = $2 where id = $1', [row.id, now]);
			row.last_seen_at = now;
		}
		const rotated = await this.rotate('sessions', row as Rotating, hash);
		const { u_name, u_is_admin, u_wid, u_created, u_disabled, u_gid, u_glogin, u_oiss, u_osub, u_oemails, u_pw, u_emails, ...session } = row;
		return {
			token: rotated,
			session,
			user: {
				id: row.user_id,
				name: u_name,
				is_admin: u_is_admin,
				webauthn_user_id: u_wid,
				created_at: u_created,
				disabled_at: u_disabled,
				github_id: u_gid,
				github_login: u_glogin,
				oidc_issuer: u_oiss,
				oidc_subject: u_osub,
				oidc_emails: u_oemails,
				password_email: u_pw,
				emails: u_emails
			}
		};
	}

	/**
	 * Rotation for a row the browser just used with `hash` (Rotating): the first use of a new token
	 * starts the old one's grace, and a token older than ROTATE_AFTER is replaced. Returns the new
	 * token when this request replaced it. Only one of several requests racing on the same token
	 * wins; the others carry on with the old one.
	 */
	private async rotate(table: 'sessions' | 'relay_entries', row: Rotating, hash: string): Promise<string | undefined> {
		const now = this.now();
		const viaPrev = row.token_hash !== hash;
		if (!viaPrev && row.prev_token_hash && row.prev_until === null) {
			await this.db.query(`update ${table} set prev_until = $2 where token_hash = $1 and prev_until is null`, [hash, now + ROTATE_GRACE]);
			row.prev_until = now + ROTATE_GRACE;
		}
		// The old token, once the new one has been used, is only a request already on its way.
		if (viaPrev && row.prev_until !== null) return undefined;
		if (now - (row.rotated_at ?? row.created_at) < ROTATE_AFTER) return undefined;
		const token = newToken();
		const due = now - ROTATE_AFTER;
		const rows = viaPrev
			? // The new token never came back: the browser may not have it, so replace it and keep the old.
				await this.db.query(
					`update ${table} set token_hash = $3, rotated_at = $4
					 where prev_token_hash = $1 and token_hash = $2 and prev_until is null and coalesce(rotated_at, created_at) <= $5 returning token_hash`,
					[hash, row.token_hash, hashToken(token), now, due]
				)
			: await this.db.query(
					`update ${table} set prev_token_hash = token_hash, prev_until = null, token_hash = $2, rotated_at = $3
					 where token_hash = $1 and coalesce(rotated_at, created_at) <= $4 returning token_hash`,
					[hash, hashToken(token), now, due]
				);
		if (!rows.length) return undefined;
		row.rotated_at = now;
		return token;
	}

	sessionAlive(s: Pick<Session, 'ended_at' | 'expires_at' | 'last_seen_at'>): boolean {
		const now = this.now();
		return !s.ended_at && s.expires_at > now && now - s.last_seen_at < CONTROL_IDLE;
	}

	getSession(id: string) {
		return this.one<Session>('select * from sessions where id = $1', [id]);
	}

	async markStepup(sessionId: string) {
		await this.db.query('update sessions set stepup_at = $2 where id = $1', [sessionId, this.now()]);
	}

	stepupFresh(s: Session): boolean {
		return this.now() - s.stepup_at < STEPUP_FRESH;
	}

	async endSession(id: string) {
		await this.db.query('update sessions set ended_at = $2 where id = $1 and ended_at is null', [
			id,
			this.now()
		]);
	}

	async endAllSessions(userId: string): Promise<string[]> {
		const rows = await this.db.query<{ id: string }>(
			'update sessions set ended_at = $2 where user_id = $1 and ended_at is null returning id',
			[userId, this.now()]
		);
		return rows.map((r) => r.id);
	}

	// ---- devices and pairing ----

	async createPairing(p: {
		publicKey: string;
		fingerprint: string;
		name: string;
		platform: string;
		agentName: string;
		agentVersion: string;
		ip: string;
		pinChallenge?: string | null;
	}): Promise<Pairing> {
		const now = this.now();
		const choices = [p.fingerprint, ...[0, 1, 2].map(() => fingerprint(b64u(crypto.randomBytes(32))))];
		for (let i = choices.length - 1; i > 0; i--) {
			const j = crypto.randomInt(i + 1);
			[choices[i], choices[j]] = [choices[j]!, choices[i]!];
		}
		// Codes are only unique among pending pairings; retry on the rare clash.
		for (;;) {
			const code = newUserCode();
			const clash = await this.one(
				`select id from pairings where user_code = $1 and status = 'pending' and expires_at > $2`,
				[code, now]
			);
			if (clash) continue;
			const pairing: Pairing = {
				id: crypto.randomUUID(),
				public_key: p.publicKey,
				fingerprint: p.fingerprint,
				user_code: code,
				name: p.name,
				platform: p.platform,
				agent_name: p.agentName,
				agent_version: p.agentVersion,
				ip: p.ip,
				choices: choices.join(','),
				created_at: now,
				expires_at: now + PAIRING_TTL,
				status: 'pending',
				user_id: null,
				device_id: null,
				decided_at: null,
				pin_challenge: p.pinChallenge ?? null,
				pin_result: null
			};
			await this.db.query(
				`insert into pairings (id, public_key, fingerprint, user_code, name, platform, agent_name, agent_version, ip, choices, created_at, expires_at, pin_challenge)
				 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
				[
					pairing.id,
					pairing.public_key,
					pairing.fingerprint,
					code,
					pairing.name,
					pairing.platform,
					pairing.agent_name,
					pairing.agent_version,
					pairing.ip,
					pairing.choices,
					now,
					pairing.expires_at,
					pairing.pin_challenge
				]
			);
			return pairing;
		}
	}

	async countPendingPairings(publicKey: string): Promise<number> {
		const r = await this.one<{ n: number }>(
			`select count(*)::int as n from pairings where public_key = $1 and status = 'pending' and expires_at > $2`,
			[publicKey, this.now()]
		);
		return r?.n ?? 0;
	}

	getPairing(id: string) {
		return this.one<Pairing>('select * from pairings where id = $1', [id]);
	}

	findPendingPairingByCode(code: string) {
		return this.one<Pairing>(
			`select * from pairings where user_code = $1 and status = 'pending' and expires_at > $2`,
			[code, this.now()]
		);
	}

	/**
	 * Approves a pending pairing into a new device, keeping what the connector is to pin (protocol.md
	 * §3.2). Undefined if it is no longer pending.
	 */
	/**
	 * `fleets` are the organisation fleets the approver connected it to (docs/design.md, "Machines as
	 * grants"); with none named, every one they are in, as an approval that offered no choice.
	 */
	async approvePairing(pairingId: string, userId: string, name: string, pinResult: string | null = null, fleets?: string[]): Promise<Device | undefined> {
		const now = this.now();
		const claimed = await this.db.query<Pairing>(
			`update pairings set status = 'approved', user_id = $2, decided_at = $3, pin_result = $4
			 where id = $1 and status = 'pending' and expires_at > $3 returning *`,
			[pairingId, userId, now, pinResult]
		);
		const p = claimed[0];
		if (!p) return undefined;
		const device = await this.addDevice(userId, { publicKey: p.public_key, name, platform: p.platform, agentVersion: p.agent_version }, now, fleets);
		await this.db.query('update pairings set device_id = $2, name = $3 where id = $1', [
			pairingId,
			device.id,
			name
		]);
		return device;
	}

	/**
	 * A new device for this key; a key that is already an active device can't become a second one. It is
	 * granted to `fleets`, or with none named to every organisation fleet its owner is in.
	 */
	private async addDevice(
		userId: string,
		k: { publicKey: string; name: string; platform: string; agentVersion: string },
		now: number,
		fleets?: string[]
	): Promise<Device> {
		await this.db.query(
			'update devices set revoked_at = $2 where public_key = $1 and revoked_at is null',
			[k.publicKey, now]
		);
		const device: Device = {
			id: crypto.randomUUID(),
			user_id: userId,
			public_key: k.publicKey,
			fingerprint: fingerprint(k.publicKey),
			name: k.name,
			platform: k.platform,
			agent_version: k.agentVersion,
			paired_at: now,
			last_connected_at: null,
			last_seen_at: null,
			revoked_at: null,
			org_id: (await this.personalOrg(userId)).id,
			signed_v3_at: null,
			sealed_origin_at: null,
			machine_label: null,
			grants_at: now
		};
		await this.db.query(
			`insert into devices (id, user_id, public_key, fingerprint, name, platform, agent_version, paired_at, org_id)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
			[device.id, userId, device.public_key, device.fingerprint, device.name, device.platform, device.agent_version, now, device.org_id]
		);
		await this.grants.decide(device.id, userId, fleets, now);
		return device;
	}

	// ---- one-time pairing keys (protocol.md §3.7) ----

	/** A new pairing key for this user; any of theirs not used yet stops working, so only the newest does. */
	async createPairingKey(userId: string, keyHash: string, pins: string | null, ip: string): Promise<PairingKey> {
		const now = this.now();
		await this.db.query(
			'update pairing_keys set cancelled_at = $2 where user_id = $1 and used_at is null and cancelled_at is null and expires_at > $2',
			[userId, now]
		);
		const key: PairingKey = {
			id: crypto.randomUUID(),
			user_id: userId,
			key_hash: keyHash,
			ip,
			pins,
			created_at: now,
			expires_at: now + PAIRING_KEY_TTL,
			used_at: null,
			pairing_id: null,
			cancelled_at: null
		};
		await this.db.query(
			`insert into pairing_keys (id, user_id, key_hash, ip, pins, created_at, expires_at) values ($1,$2,$3,$4,$5,$6,$7)`,
			[key.id, userId, keyHash, ip, pins, now, key.expires_at]
		);
		return key;
	}

	getPairingKey(id: string) {
		return this.one<PairingKey>('select * from pairing_keys where id = $1', [id]);
	}

	pairingKeyByHash(keyHash: string) {
		return this.one<PairingKey>('select * from pairing_keys where key_hash = $1', [keyHash]);
	}

	/** Cancels a key of this user's that is not used yet; false when there is none. */
	async cancelPairingKey(id: string, userId: string): Promise<boolean> {
		const rows = await this.db.query(
			'update pairing_keys set cancelled_at = $3 where id = $1 and user_id = $2 and used_at is null and cancelled_at is null returning id',
			[id, userId, this.now()]
		);
		return rows.length > 0;
	}

	/**
	 * Redeems a pairing key for the computer holding `publicKey`: uses the key up, once, and makes that
	 * computer a device of the key's owner through an approved pairing, as approving one would.
	 * Undefined when the key is unknown, used, cancelled or expired.
	 */
	async redeemPairingKey(
		keyHash: string,
		k: { publicKey: string; name: string; platform: string; agentName: string; agentVersion: string; ip: string }
	): Promise<{ key: PairingKey; pairing: Pairing; device: Device } | undefined> {
		const now = this.now();
		const used = await this.db.query<PairingKey>(
			`update pairing_keys set used_at = $2 where key_hash = $1 and used_at is null and cancelled_at is null and expires_at > $2 returning *`,
			[keyHash, now]
		);
		const key = used[0];
		if (!key) return undefined;
		const pairing: Pairing = {
			id: crypto.randomUUID(),
			public_key: k.publicKey,
			fingerprint: fingerprint(k.publicKey),
			// No code: nobody types one.
			user_code: '',
			name: k.name,
			platform: k.platform,
			agent_name: k.agentName,
			agent_version: k.agentVersion,
			ip: k.ip,
			choices: '',
			created_at: now,
			// An approved result stays readable until the key would have run out, as a poll's does.
			expires_at: key.expires_at,
			status: 'approved',
			user_id: key.user_id,
			device_id: null,
			decided_at: now,
			pin_challenge: null,
			pin_result: key.pins
		};
		await this.db.query(
			`insert into pairings (id, public_key, fingerprint, user_code, name, platform, agent_name, agent_version, ip, choices, created_at, expires_at, status, user_id, decided_at, pin_result)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
			[pairing.id, pairing.public_key, pairing.fingerprint, '', pairing.name, pairing.platform, pairing.agent_name, pairing.agent_version, pairing.ip, '', now, pairing.expires_at, 'approved', key.user_id, now, key.pins]
		);
		const device = await this.addDevice(key.user_id, { publicKey: k.publicKey, name: k.name, platform: k.platform, agentVersion: k.agentVersion }, now);
		pairing.device_id = device.id;
		await this.db.query('update pairings set device_id = $2 where id = $1', [pairing.id, device.id]);
		await this.db.query('update pairing_keys set pairing_id = $2 where id = $1', [key.id, pairing.id]);
		return { key: { ...key, pairing_id: pairing.id }, pairing, device };
	}

	/** Marks pending pairings past their expiry as expired; returns those it changed. */
	expirePairings(id?: string) {
		return this.db.query<Pairing>(
			`update pairings set status = 'expired' where status = 'pending' and expires_at <= $1${id ? ' and id = $2' : ''} returning *`,
			id ? [this.now(), id] : [this.now()]
		);
	}

	async denyPairing(pairingId: string, userId: string): Promise<boolean> {
		const rows = await this.db.query(
			`update pairings set status = 'denied', user_id = $2, decided_at = $3
			 where id = $1 and status = 'pending' and expires_at > $3 returning id`,
			[pairingId, userId, this.now()]
		);
		return rows.length > 0;
	}

	getDevice(id: string) {
		return this.one<Device>('select * from devices where id = $1', [id]);
	}

	listDevices(userId: string) {
		return this.db.query<Device>(
			'select * from devices where user_id = $1 and revoked_at is null order by paired_at',
			[userId]
		);
	}

	/** Every device a user ever had, removed ones too, by name. */
	deviceNames(userId: string) {
		return this.db.query<{ id: string; name: string }>('select id, name from devices where user_id = $1', [userId]);
	}

	/** The user's own paired machines; hosted ones count toward the hosted_machines limit instead (src/entitlements). */
	async countDevices(userId: string): Promise<number> {
		const r = await this.one<{ n: number }>(
			`select count(*)::int as n from devices d where d.user_id = $1 and d.revoked_at is null
			 and not exists (select 1 from hosted_machines h where h.device_id = d.id)`,
			[userId]
		);
		return r?.n ?? 0;
	}

	async renameDevice(userId: string, id: string, name: string) {
		await this.db.query(
			'update devices set name = $3 where id = $2 and user_id = $1 and revoked_at is null',
			[userId, id, name]
		);
	}

	async revokeDevice(id: string): Promise<boolean> {
		const rows = await this.db.query(
			'update devices set revoked_at = $2 where id = $1 and revoked_at is null returning id',
			[id, this.now()]
		);
		return rows.length > 0;
	}

	async deviceConnected(id: string, agentVersion: string) {
		const now = this.now();
		await this.db.query(
			'update devices set last_connected_at = $2, last_seen_at = $2, agent_version = $3 where id = $1',
			[id, now, agentVersion.slice(0, 40)]
		);
	}

	async deviceSeen(id: string) {
		await this.db.query('update devices set last_seen_at = $2 where id = $1', [id, this.now()]);
	}

	/** Records that a device has now proven a signed protocol-v3 connect, once. */
	async markDeviceSignedV3(id: string): Promise<void> {
		await this.db.query('update devices set signed_v3_at = coalesce(signed_v3_at, $2) where id = $1', [id, this.now()]);
	}

	/**
	 * Records that a device connected with a sealed origin (protocol.md §12.7), once, and returns its
	 * machine label (§12.1), drawn the first time and kept for as long as it is paired.
	 */
	async sealOrigin(id: string): Promise<string> {
		const row = await this.one<{ machine_label: string }>(
			'update devices set sealed_origin_at = coalesce(sealed_origin_at, $2), machine_label = coalesce(machine_label, $3) where id = $1 returning machine_label',
			[id, this.now(), newLabel()]
		);
		if (!row) throw new Error('no such device');
		return row.machine_label;
	}

	// ---- machine-terminated origin certificates (protocol.md §12.2) ----

	/** The device's machine label, drawn the first time it is asked for and kept from then on. */
	async machineLabel(deviceId: string): Promise<string> {
		const row = await this.one<{ machine_label: string }>(
			'update devices set machine_label = coalesce(machine_label, $2) where id = $1 returning machine_label',
			[deviceId, newLabel()]
		);
		if (!row) throw new Error('unknown device');
		return row.machine_label;
	}

	/** How many certificates the device has asked for since `since` (protocol.md §12.10). */
	async countCertRequests(deviceId: string, since: number): Promise<number> {
		const row = await this.one<{ n: number }>('select count(*)::int as n from machine_certificates where device_id = $1 and requested_at > $2', [deviceId, since]);
		return row?.n ?? 0;
	}

	/** Records a certificate request the gateway is about to order; returns its row id. */
	async recordCertRequest(deviceId: string): Promise<string> {
		const id = crypto.randomUUID();
		await this.db.query('insert into machine_certificates (id, device_id, requested_at) values ($1, $2, $3)', [id, deviceId, this.now()]);
		return id;
	}

	/** What was issued for a request (protocol.md §12.9): never the key, only its SubjectPublicKeyInfo's hash. */
	async certIssued(id: string, c: { serial: string; names: string[]; notBefore: number; notAfter: number; spkiSha256: string }): Promise<void> {
		await this.db.query(
			'update machine_certificates set issued_at = $2, serial = $3, names = $4, not_before = $5, not_after = $6, spki_sha256 = $7 where id = $1',
			[id, this.now(), c.serial, c.names.join(' '), c.notBefore, c.notAfter, c.spkiSha256]
		);
	}

	/** The certificates issued for a device, newest first. */
	listMachineCertificates(deviceId: string) {
		return this.db.query<{ id: string; requested_at: number; issued_at: number | null; serial: string | null; names: string | null; not_before: number | null; not_after: number | null; spki_sha256: string | null }>(
			'select id, requested_at, issued_at, serial, names, not_before, not_after, spki_sha256 from machine_certificates where device_id = $1 order by requested_at desc',
			[deviceId]
		);
	}


	// ---- relay sessions ----

	async createRelaySession(r: {
		/** The id the connector verified the session under (protocol.md §6.6). */
		id?: string;
		userId: string;
		deviceId: string;
		controlSession: Session;
		ip: string;
		userAgent: string;
	}): Promise<RelaySession> {
		const now = this.now();
		const session: RelaySession = {
			id: r.id ?? crypto.randomUUID(),
			label: newLabel(),
			user_id: r.userId,
			device_id: r.deviceId,
			control_session_id: r.controlSession.id,
			created_at: now,
			expires_at: Math.min(now + RELAY_ABSOLUTE, r.controlSession.expires_at),
			last_seen_at: now,
			ended_at: null,
			end_reason: null,
			ip: r.ip,
			user_agent: r.userAgent.slice(0, 300),
			requests: 0,
			sockets: 0,
			bytes_in: 0,
			bytes_out: 0
		};
		await this.db.query(
			`insert into relay_sessions (id, label, user_id, device_id, control_session_id, created_at, expires_at, last_seen_at, ip, user_agent)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			[
				session.id,
				session.label,
				session.user_id,
				session.device_id,
				session.control_session_id,
				now,
				session.expires_at,
				now,
				session.ip,
				session.user_agent
			]
		);
		return session;
	}

	getRelaySession(id: string) {
		return this.one<RelaySession>('select * from relay_sessions where id = $1', [id]);
	}

	getRelaySessionByLabel(label: string) {
		return this.one<RelaySession>('select * from relay_sessions where label = $1', [label]);
	}

	async countLiveRelaySessions(userId: string): Promise<number> {
		const r = await this.one<{ n: number }>(
			`select count(*)::int as n from relay_sessions where user_id = $1 and ended_at is null and expires_at > $2 and last_seen_at > $3`,
			[userId, this.now(), this.now() - RELAY_IDLE]
		);
		return r?.n ?? 0;
	}

	listLiveRelaySessions(userId: string) {
		return this.db.query<RelaySession>(
			`select * from relay_sessions where user_id = $1 and ended_at is null and expires_at > $2 and last_seen_at > $3 order by created_at`,
			[userId, this.now(), this.now() - RELAY_IDLE]
		);
	}

	/** Every account's live relay sessions, with whose they are and which machine they are on (Admin > Connected now). */
	listAllLiveRelaySessions() {
		return this.db.query<LiveSession>(
			`select r.user_id, u.name as user_name, u.disabled_at is not null as user_disabled, r.device_id, d.name as device_name, r.last_seen_at
			 from relay_sessions r join users u on u.id = r.user_id join devices d on d.id = r.device_id
			 where r.ended_at is null and r.expires_at > $1 and r.last_seen_at > $2 order by r.created_at`,
			[this.now(), this.now() - RELAY_IDLE]
		);
	}

	/** These machines, by id, with the name of the account each is paired to. */
	listDevicesWithOwners(ids: string[]) {
		if (!ids.length) return Promise.resolve([]);
		return this.db.query<Device & { owner_name: string }>(
			'select d.*, u.name as owner_name from devices d join users u on u.id = d.user_id where d.id = any($1) and d.revoked_at is null',
			[ids]
		);
	}

	/** Ends relay sessions matching the condition and returns them. */
	async endRelaySessions(
		where: { id?: string; deviceId?: string; userId?: string; controlSessionId?: string },
		reason: string
	): Promise<RelaySession[]> {
		const conds: string[] = ['ended_at is null'];
		const params: unknown[] = [this.now(), reason];
		const add = (col: string, v: string | undefined) => {
			if (v === undefined) return;
			params.push(v);
			conds.push(`${col} = $${params.length}`);
		};
		add('id', where.id);
		add('device_id', where.deviceId);
		add('user_id', where.userId);
		add('control_session_id', where.controlSessionId);
		if (conds.length === 1) throw new Error('endRelaySessions needs a condition');
		return this.db.query<RelaySession>(
			`update relay_sessions set ended_at = $1, end_reason = $2 where ${conds.join(' and ')} returning *`,
			params
		);
	}

	async addRelayEntry(sessionId: string, port: number): Promise<string> {
		const token = newToken();
		await this.db.query(
			'insert into relay_entries (token_hash, session_id, port, created_at, rotated_at) values ($1,$2,$3,$4,$4)',
			[hashToken(token), sessionId, port, this.now()]
		);
		return token;
	}

	/**
	 * The relay session a host cookie belongs to, with its control session's state, or undefined for
	 * an unknown or spent token. `entry` is the cookie's row, for rotating it.
	 */
	async lookupRelayEntry(token: string) {
		const hash = hashToken(token);
		const row = await this.one<
			RelaySession & {
				e_token_hash: string;
				e_prev_token_hash: string | null;
				e_prev_until: number | null;
				e_rotated_at: number | null;
				e_created_at: number;
				entry_port: number;
				cs_ended_at: number | null;
				cs_expires_at: number;
				cs_last_seen_at: number;
				u_name: string;
				u_disabled: number | null;
				d_revoked_at: number | null;
			}
		>(
			`select r.*, e.token_hash as e_token_hash, e.prev_token_hash as e_prev_token_hash, e.prev_until as e_prev_until,
			        e.rotated_at as e_rotated_at, e.created_at as e_created_at,
			        e.port as entry_port, s.ended_at as cs_ended_at, s.expires_at as cs_expires_at,
			        s.last_seen_at as cs_last_seen_at, u.name as u_name, u.disabled_at as u_disabled,
			        d.revoked_at as d_revoked_at
			 from relay_entries e
			 join relay_sessions r on r.id = e.session_id
			 join sessions s on s.id = r.control_session_id
			 join users u on u.id = r.user_id
			 join devices d on d.id = r.device_id
			 where (e.token_hash = $1 or e.prev_token_hash = $1) and s.github`,
			[hash]
		);
		if (!row) return undefined;
		const { e_token_hash, e_prev_token_hash, e_prev_until, e_rotated_at, e_created_at, ...rest } = row;
		const entry: Rotating = {
			token_hash: e_token_hash,
			prev_token_hash: e_prev_token_hash,
			prev_until: e_prev_until,
			rotated_at: e_rotated_at,
			created_at: e_created_at
		};
		return tokenUsable(entry, hash, this.now()) ? { ...rest, entry } : undefined;
	}

	/** Rotates a relay cookie in use (Rotating); returns its new value when this request replaced it. */
	rotateRelayEntry(entry: Rotating, token: string): Promise<string | undefined> {
		return this.rotate('relay_entries', entry, hashToken(token));
	}

	/** Records a relay session's traffic. Using it keeps its control session alive too (design.md, "Sessions"). */
	async touchRelaySession(id: string, delta: { requests: number; sockets: number; bytesIn: number; bytesOut: number }) {
		const now = this.now();
		const [r] = await this.db.query<{ control_session_id: string; ended_at: number | null }>(
			`update relay_sessions set last_seen_at = $2, requests = requests + $3, sockets = sockets + $4,
			 bytes_in = bytes_in + $5, bytes_out = bytes_out + $6 where id = $1 returning control_session_id, ended_at`,
			[id, now, delta.requests, delta.sockets, delta.bytesIn, delta.bytesOut]
		);
		// Never revives one that has already ended or gone idle.
		if (r && !r.ended_at) {
			await this.db.query('update sessions set last_seen_at = $2 where id = $1 and ended_at is null and last_seen_at < $2 and last_seen_at > $3', [
				r.control_session_id,
				now,
				now - CONTROL_IDLE
			]);
		}
	}

	// ---- hosted machines ----

	/** Atomically reserves a hosted-machine slot, counting in-flight launches against the ceiling. */
	async reserveHostedSlot(userId: string, requestId: string, limit: number | null = HOSTED_SLOTS): Promise<number | undefined> {
		// The slots 1 to one past the highest taken, as candidates: SQLite has no generate_series.
		const slots =
			this.db.dialect === 'sqlite'
				? `with recursive reserved as (select slot from hosted_reservations where user_id = $1),
				 candidate(slot) as (select 1 union all select slot + 1 from candidate where slot <= (select coalesce(max(slot), 0) from reserved))`
				: `with reserved as (select slot from hosted_reservations where user_id = $1)`;
		const candidates = this.db.dialect === 'sqlite' ? 'candidate' : 'generate_series(1, (select coalesce(max(slot), 0) + 1 from reserved)) as candidate(slot)';
		for (let attempt = 0; attempt < 6; attempt++) {
			const prior = await this.one<{ slot: number }>('select slot from hosted_reservations where user_id = $1 and request_id = $2', [userId, requestId]);
			if (prior) return prior.slot;
			const inserted = await this.db.query<{ slot: number }>(
				`${slots}
				 insert into hosted_reservations (user_id, slot, request_id, created_at)
				 select $1, candidate.slot, $2, $3
				 from ${candidates}
				 where ($4::bigint is null or (select count(*) from reserved) < $4)
				   and not exists (select 1 from reserved where slot = candidate.slot)
				 order by candidate.slot limit 1 on conflict do nothing returning slot`,
				[userId, requestId, this.now(), limit]
			);
			if (inserted[0]) return inserted[0].slot;
		}
		return undefined;
	}

	async releaseHostedReservation(userId: string, requestId: string): Promise<void> {
		await this.db.query('delete from hosted_reservations where user_id = $1 and request_id = $2 and machine_id is null', [userId, requestId]);
	}

	async createHosted(
		m: Pick<HostedMachine, 'user_id' | 'name' | 'size' | 'region' | 'plan' | 'crew' | 'provisioner'> & Partial<Pick<HostedMachine, 'id' | 'agent' | 'auth' | 'provider' | 'create_request_id'>>
	): Promise<HostedMachine> {
		const now = this.now();
		const row: HostedMachine = {
			...m,
			agent: m.agent ?? null,
			auth: m.auth ?? null,
			provider: m.provider ?? null,
			opened_at: null,
			github_sent: null,
			ssh_host_keys: null,
			ssh_host_keys_sig: null,
			pins: null,
			org_id: (await this.personalOrg(m.user_id)).id,
			create_request_id: m.create_request_id ?? null,
			pending_device_key: null,
			pending_trust_mode: null,
			provider_identity_at: null,
			trusted_device_fingerprint: null,
			trusted_device_at: null,
			trust_confirmed_by: null,
			drain_verified_at: null,
			hibernated_at: null,
			ephemeral: false,
			launched_for: null,
			id: m.id ?? crypto.randomUUID(),
			token_expires_at: null,
			token_used_at: null,
			state: 'provisioning',
			state_at: now,
			stop_reason: null,
			instance_id: null,
			device_id: null,
			created_at: now,
			deleted_at: null,
			running_since: null,
			active_at: null,
			meter_month: '',
			meter_ms: 0
		};
		await this.db.query(
			`insert into hosted_machines (id, user_id, name, size, region, plan, crew, state, state_at, provisioner, created_at, agent, auth, provider, org_id, create_request_id)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
			[row.id, row.user_id, row.name, row.size, row.region, row.plan, row.crew, row.state, row.state_at, row.provisioner, row.created_at, row.agent, row.auth, row.provider, row.org_id, row.create_request_id]
		);
		if (row.create_request_id) await this.db.query('update hosted_reservations set machine_id = $3 where user_id = $1 and request_id = $2', [row.user_id, row.create_request_id, row.id]);
		await this.appendHostedEvent(row, 'provisioning', false);
		return row;
	}

	getHosted(id: string) {
		return this.one<HostedMachine>('select * from hosted_machines where id = $1', [id]);
	}

	/** Claims a client request id once; identical retries reuse it, changed payloads are rejected. */
	async claimHomeCommand(command: { requestId: string; userId: string; machineId: string; intentHash: string; intent: string; signature: string; signerDeviceId: string }): Promise<{ status: 'created' | 'existing' | 'conflict'; result?: string; commandStatus?: string }> {
		const now = this.now();
		const inserted = await this.db.query<{ request_id: string }>(
			`insert into home_commands (request_id, user_id, machine_id, intent_hash, intent, intent_signature, signer_device_id, status, created_at, updated_at)
			 values ($1,$2,$3,$4,$5,$6,$7,'pending',$8,$8) on conflict (request_id) do nothing returning request_id`,
			[command.requestId, command.userId, command.machineId, command.intentHash, command.intent, command.signature, command.signerDeviceId, now]
		);
		if (inserted.length) return { status: 'created', commandStatus: 'pending' };
		const prior = await this.one<{ user_id: string; machine_id: string; intent_hash: string; status: string; result: string | null }>(
			'select user_id, machine_id, intent_hash, status, result from home_commands where request_id = $1', [command.requestId]
		);
		if (!prior || prior.user_id !== command.userId || prior.machine_id !== command.machineId || prior.intent_hash !== command.intentHash) return { status: 'conflict' };
		return { status: 'existing', commandStatus: prior.status, ...(prior.result ? { result: prior.result } : {}) };
	}

	async finishHomeCommand(requestId: string, result: string): Promise<void> {
		await this.db.query("update home_commands set status = 'complete', result = $2, updated_at = $3 where request_id = $1", [requestId, result, this.now()]);
	}

	getHostedByCreateRequest(userId: string, requestId: string) {
		return this.one<HostedMachine>('select * from hosted_machines where user_id = $1 and create_request_id = $2', [userId, requestId]);
	}

	/** A live machine named by its one-time provisioning token, before the token is consumed. */
	getHostedByProvisionToken(token: string) {
		return this.one<HostedMachine>(
			"select * from hosted_machines where token_hash = $1 and token_used_at is null and token_expires_at > $2 and state not in ('deleting', 'deleted')",
			[hashToken(token), this.now()]
		);
	}

	/** Saves the one provider-attested device key that may be fingerprint-confirmed for this machine. */
	async stageHostedDeviceKey(machineId: string, token: string, publicKey: string, providerVerified: boolean): Promise<HostedMachine | undefined> {
		const now = this.now();
		const rows = await this.db.query<HostedMachine>(
			`update hosted_machines set pending_device_key = $3,
			   provider_identity_at = case when $5 then $4 else provider_identity_at end,
			   trusted_device_fingerprint = case when $5 then $6 else trusted_device_fingerprint end,
			   trusted_device_at = case when $5 then $4 else trusted_device_at end,
			   pending_trust_mode = case when $5 or provider_identity_at is not null then 'provider' else 'fingerprint-fallback' end
			 where id = $1 and token_hash = $2 and token_used_at is null and token_expires_at > $4
			   and state not in ('deleting', 'deleted') and (pending_device_key is null or pending_device_key = $3)
			 returning *`,
			[machineId, hashToken(token), publicKey, now, providerVerified, fingerprint(publicKey)]
		);
		return rows[0];
	}

	/** Records the local fingerprint ceremony after an administrator checks the key outside the gateway. */
	async confirmHostedDeviceKey(machineId: string, publicKey: string, fingerprint: string, adminId: string): Promise<HostedMachine | undefined> {
		const rows = await this.db.query<HostedMachine>(
			`update hosted_machines set trusted_device_fingerprint = $3, trusted_device_at = $4, trust_confirmed_by = $5
			 where id = $1 and pending_device_key = $2 and token_hash is not null and token_expires_at > $4
			   and (pending_trust_mode = 'fingerprint-fallback' or provider_identity_at is not null)
			   and state not in ('deleting', 'deleted') returning *`,
			[machineId, publicKey, fingerprint, this.now(), adminId]
		);
		return rows[0];
	}

	/** The machine that still exists whose connector became this device. */
	getHostedByDevice(deviceId: string) {
		return this.one<HostedMachine>("select * from hosted_machines where device_id = $1 and state <> 'deleted'", [deviceId]);
	}

	/** A user's machines that still exist, oldest first. */
	listHosted(userId: string) {
		return this.db.query<HostedMachine>(
			"select * from hosted_machines where user_id = $1 and state <> 'deleted' order by created_at",
			[userId]
		);
	}

	/** Everyone's machines that still exist, oldest first. */
	listAllHosted() {
		return this.db.query<HostedMachine>("select * from hosted_machines where state <> 'deleted' order by created_at");
	}

	/** Everyone's machines that still exist or were deleted since this time: what this month is billed for. */
	listHostedBilledSince(at: number) {
		return this.db.query<HostedMachine>("select * from hosted_machines where state <> 'deleted' or deleted_at >= $1", [at]);
	}

	/** The machines launched for a fleet from Wheelhouse that count towards this month, whoever's they are. */
	listLaunchedForBilledSince(orgId: string, at: number) {
		return this.db.query<HostedMachine>("select * from hosted_machines where launched_for = $1 and (state <> 'deleted' or deleted_at >= $2)", [orgId, at]);
	}

	/** The same for one fleet's machines. */
	listFleetHostedBilledSince(orgId: string, at: number) {
		return this.db.query<HostedMachine>("select * from hosted_machines where org_id = $1 and (state <> 'deleted' or deleted_at >= $2)", [orgId, at]);
	}

	/** Records a fleet's spend notice for a month; false when it already went out (docs/hosted.md, "Monthly spend cap"). */
	async claimSpendNotice(orgId: string, month: string, level: SpendNotice['level'], spent: number, cap: number): Promise<boolean> {
		const rows = await this.db.query(
			'insert into spend_notices (org_id, month, level, spent, cap, at) values ($1,$2,$3,$4,$5,$6) on conflict do nothing returning level',
			[orgId, month, level, spent, cap, this.now()]
		);
		return rows.length > 0;
	}

	/** The spend notices a fleet's billing contacts were sent in a month. */
	listSpendNotices(orgId: string, month: string) {
		return this.db.query<SpendNotice>('select * from spend_notices where org_id = $1 and month = $2 order by level', [orgId, month]);
	}

	/** Who a fleet's bills concern: its owners and its Billing members. */
	async billingContacts(orgId: string): Promise<string[]> {
		const rows = await this.db.query<{ user_id: string }>("select user_id from org_members where org_id = $1 and role in ('owner', 'billing') order by joined_at", [orgId]);
		return rows.map((r) => r.user_id);
	}

	/** Every machine in a state the provisioner moves on its own, or that may need stopping. */
	listHostedToWatch() {
		return this.db.query<HostedMachine>(
			"select * from hosted_machines where state in ('provisioning', 'starting', 'running', 'stopping', 'deleting')"
		);
	}

	/** Machines hibernated since before this time: EC2 doesn't support keeping one hibernated for longer than 60 days. */
	listHibernatedBefore(at: number) {
		return this.db.query<HostedMachine>("select * from hosted_machines where state = 'stopped' and hibernated_at < $1", [at]);
	}

	async countHosted(userId: string): Promise<number> {
		const r = await this.one<{ n: number }>(
			"select count(*)::int as n from hosted_machines where user_id = $1 and state <> 'deleted'",
			[userId]
		);
		return r?.n ?? 0;
	}

	/**
	 * Writes the fields given, and returns the row as it now is. With `expectedState`, claims the
	 * write atomically (as claimMateLaunch does): it takes effect only while the row is still in that
	 * state, so a caller acting on a snapshot taken before an earlier await loses cleanly to whoever
	 * else already moved the row, instead of overwriting their write.
	 */
	async updateHosted(id: string, fields: Partial<Omit<HostedMachine, 'id' | 'user_id' | 'created_at'>>, expectedState?: HostedState): Promise<HostedMachine | undefined> {
		const keys = Object.keys(fields) as (keyof typeof fields)[];
		if (!keys.length) return expectedState === undefined ? this.getHosted(id) : undefined;
		const before = fields.state === undefined ? undefined : await this.getHosted(id);
		const sets = keys.map((k, i) => `${k} = $${i + 2}`).join(', ');
		const params: unknown[] = [id, ...keys.map((k) => fields[k])];
		let where = 'id = $1';
		if (expectedState !== undefined) {
			params.push(expectedState);
			where += ` and state = $${params.length}`;
		}
		const rows = await this.db.query<HostedMachine>(`update hosted_machines set ${sets} where ${where} returning *`, params);
		const updated = rows[0];
		if (updated && before && fields.state !== undefined && before.state !== updated.state) {
			await this.appendHostedEvent(updated, updated.state, false);
			if (updated.state === 'deleted') await this.db.query('delete from hosted_reservations where machine_id = $1', [id]);
		}
		return updated;
	}

	private async appendHostedEvent(machine: HostedMachine, state: string, reachable: boolean, homeId: string | null = null) {
		await this.db.query('insert into hosted_events (machine_id, home_id, user_id, state, reachable, at) values ($1,$2,$3,$4,$5,$6)', [machine.id, homeId, machine.user_id, state, reachable, this.now()]);
	}

	async appendHostedHomeEvent(machine: HostedMachine, homeId: string, state: string, reachable: boolean): Promise<void> {
		await this.appendHostedEvent(machine, state, reachable, homeId);
	}

	async recordHostedReachability(machine: HostedMachine, reachable: boolean): Promise<void> {
		const state = reachable ? 'reachable' : machine.state === 'running' ? 'connecting' : machine.state;
		const last = await this.one<{ state: string; reachable: boolean }>('select state, reachable from hosted_events where machine_id = $1 and home_id is null order by cursor desc limit 1', [machine.id]);
		if (last?.state === state && last.reachable === reachable) return;
		await this.appendHostedEvent(machine, state, reachable);
	}

	async hostedEventCursor(userId: string): Promise<number> {
		const row = await this.one<{ cursor: number | null }>('select max(cursor) as cursor from hosted_events where user_id = $1', [userId]);
		return row?.cursor ?? 0;
	}

	listHostedEvents(userId: string, after: number, limit = 100) {
		return this.db.query<{ cursor: number; machine_id: string; home_id: string | null; state: string; reachable: boolean; at: number }>(
			'select cursor, machine_id, home_id, state, reachable, at from hosted_events where user_id = $1 and cursor > $2 order by cursor limit $3',
			[userId, after, limit]
		);
	}

	/** Keeps the passkeys a hosted machine's connector reports it pinned; other devices are left alone. */
	async markHostedDrained(machineId: string): Promise<void> {
		await this.db.query('update hosted_machines set drain_verified_at = $2 where id = $1', [machineId, this.now()]);
	}

	async setHostedPins(deviceId: string, pins: string[]): Promise<void> {
		await this.db.query("update hosted_machines set pins = $2 where device_id = $1 and state <> 'deleted' and pins is distinct from $2", [deviceId, JSON.stringify(pins)]);
	}

	/** A device for a hosted machine's own key, made by the gateway that made the machine. */
	addHostedDevice(userId: string, name: string, publicKey: string, platform: string, agentVersion = ''): Promise<Device> {
		return this.addDevice(userId, { publicKey, name, platform, agentVersion }, this.now());
	}

	/** A new one-time provisioning token for a machine (any earlier one stops working). */
	async newProvisionToken(machineId: string): Promise<string> {
		const token = newToken();
		await this.db.query('update hosted_machines set token_hash = $2, token_expires_at = $3, token_used_at = null where id = $1', [
			machineId,
			hashToken(token),
			this.now() + PROVISION_TTL
		]);
		return token;
	}

	/**
	 * Uses a provisioning token: the machine's own key becomes a device of the machine's owner.
	 * Undefined when the token is unknown, used, expired, or its machine is being deleted.
	 */
	async provisionHostedMachine(
		token: string,
		k: { publicKey: string; platform: string; agentVersion: string }
	): Promise<{ machine: HostedMachine; device: Device } | undefined> {
		const now = this.now();
		const claimed = await this.db.query<HostedMachine>(
			`update hosted_machines set token_used_at = $2, token_hash = null
			 where token_hash = $1 and token_used_at is null and token_expires_at > $2 and state not in ('deleting', 'deleted') returning *`,
			[hashToken(token), now]
		);
		const machine = claimed[0];
		if (!machine) return undefined;
		const device = await this.addDevice(machine.user_id, { publicKey: k.publicKey, name: machine.name, platform: k.platform, agentVersion: k.agentVersion }, now);
		await this.db.query('update hosted_machines set device_id = $2 where id = $1', [machine.id, device.id]);
		return { machine: { ...machine, device_id: device.id }, device };
	}

	/** The last time a relay session to this device saw traffic. */
	async lastRelayActivity(deviceId: string): Promise<number | null> {
		const r = await this.one<{ at: number | null }>('select max(last_seen_at) as at from relay_sessions where device_id = $1', [deviceId]);
		return r?.at ?? null;
	}

	/** The last completed connection from one paired computer to one hosted machine. */
	async lastMateDial(userId: string, deviceId: string, machineId: string): Promise<number | null> {
		const r = await this.one<{ at: number | null }>(
			`select max(at) as at from audit where user_id = $1 and device_id = $2 and kind = 'mate.dial' and detail::jsonb ->> 'machineId' = $3`,
			[userId, deviceId, machineId]
		);
		return r?.at ?? null;
	}

	// ---- mate keys (protocol.md §6.8) ----

	/**
	 * Makes `publicKey` the device's mate key, waiting for its owner's approval, and revokes any other
	 * it had. `changed` is false when it already was.
	 */
	async setSshKey(userId: string, deviceId: string, publicKey: string, fingerprint: string): Promise<{ key: SshKey; changed: boolean }> {
		const live = await this.db.query<SshKey>('select * from ssh_keys where device_id = $1 and revoked_at is null', [deviceId]);
		const same = live.find((k) => k.public_key === publicKey);
		if (same && live.length === 1) return { key: same, changed: false };
		const now = this.now();
		await this.db.query('update ssh_keys set revoked_at = $2 where device_id = $1 and revoked_at is null', [deviceId, now]);
		const key: SshKey = { id: crypto.randomUUID(), user_id: userId, device_id: deviceId, public_key: publicKey, fingerprint, created_at: now, revoked_at: null };
		await this.db.query(
			'insert into ssh_keys (id, user_id, device_id, public_key, fingerprint, created_at) values ($1,$2,$3,$4,$5,$6)',
			[key.id, userId, deviceId, publicKey, fingerprint, now]
		);
		return { key, changed: true };
	}

	/** A user's live mate keys, oldest first. */
	listSshKeys(userId: string) {
		return this.db.query<SshKey>('select * from ssh_keys where user_id = $1 and revoked_at is null order by created_at', [userId]);
	}

	getSshKey(userId: string, id: string) {
		return this.one<SshKey>('select * from ssh_keys where user_id = $1 and id = $2', [userId, id]);
	}

	/** The latest mate list its owner's passkey signed for a machine, if any. */
	getMateList(machineId: string) {
		return this.one<SignedMateList>('select * from machine_mate_lists where machine_id = $1', [machineId]);
	}

	/** The latest mate lists signed for each of a user's machines that still exist. */
	listMateLists(userId: string) {
		return this.db.query<SignedMateList>(
			"select l.* from machine_mate_lists l join hosted_machines h on h.id = l.machine_id where l.user_id = $1 and h.state <> 'deleted'",
			[userId]
		);
	}

	/**
	 * Keeps a newly signed mate list for a machine, if it follows the one kept (version one more).
	 * False when another list was signed meanwhile.
	 */
	async putMateList(machineId: string, userId: string, version: number, content: string, assertion: string): Promise<boolean> {
		const now = this.now();
		const rows =
			version === 1
				? await this.db.query('insert into machine_mate_lists (machine_id, user_id, version, content, assertion, signed_at) values ($1, $2, 1, $3, $4, $5) on conflict (machine_id) do nothing returning machine_id', [machineId, userId, content, assertion, now])
				: await this.db.query('update machine_mate_lists set version = $3, content = $4, assertion = $5, signed_at = $6 where machine_id = $1 and user_id = $2 and version = $3 - 1 returning machine_id', [machineId, userId, version, content, assertion, now]);
		return rows.length > 0;
	}

	/** Counts a user's live mate keys, leaving out the one this device would replace. */
	async countOtherSshKeys(userId: string, deviceId: string): Promise<number> {
		const r = await this.one<{ n: number }>('select count(*)::int as n from ssh_keys where user_id = $1 and device_id <> $2 and revoked_at is null', [userId, deviceId]);
		return r?.n ?? 0;
	}

	/** Revokes a device's mate keys, or one key of a user's; returns those it revoked. */
	revokeSshKeys(which: { deviceId: string } | { userId: string; id: string }) {
		const now = this.now();
		return 'deviceId' in which
			? this.db.query<SshKey>('update ssh_keys set revoked_at = $2 where device_id = $1 and revoked_at is null returning *', [which.deviceId, now])
			: this.db.query<SshKey>('update ssh_keys set revoked_at = $3 where user_id = $1 and id = $2 and revoked_at is null returning *', [which.userId, which.id, now]);
	}

	// ---- mates ----

	async createMate(m: Pick<Mate, 'user_id' | 'name' | 'charter' | 'parent_ref' | 'machine_ref' | 'projects'> & Partial<Pick<Mate, 'home'>>): Promise<Mate> {
		const orgId = (await this.personalOrg(m.user_id)).id;
		const row: Mate = { ...m, home: m.home ?? '', id: crypto.randomUUID(), created_at: this.now(), retired_at: null, org_id: orgId };
		await this.db.query(
			`insert into mates (id, user_id, name, charter, parent_ref, machine_ref, projects, home, created_at, org_id)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
			[row.id, row.user_id, row.name, row.charter, row.parent_ref, row.machine_ref, row.projects, row.home, row.created_at, row.org_id]
		);
		return row;
	}

	/** Keeps one live remote-mate registration for each parent, machine and home. */
	async registerMate(m: Pick<Mate, 'user_id' | 'name' | 'charter' | 'parent_ref' | 'machine_ref' | 'home'>): Promise<Mate> {
		const now = this.now();
		const orgId = (await this.personalOrg(m.user_id)).id;
		const rows = await this.db.query<Mate>(
			`insert into mates (id, user_id, name, charter, parent_ref, machine_ref, projects, home, created_at, org_id)
			 values ($1,$2,$3,$4,$5,$6,'',$7,$8,$9)
			 on conflict (user_id, parent_ref, machine_ref, home) where home <> '' and retired_at is null
			 do update set name = excluded.name, charter = excluded.charter, org_id = coalesce(mates.org_id, excluded.org_id) returning *`,
			[crypto.randomUUID(), m.user_id, m.name, m.charter, m.parent_ref, m.machine_ref, m.home, now, orgId]
		);
		return rows[0]!;
	}

	/** Retires every registered mate owned by a computer when it removes its link key. */
	async retireRegisteredMatesOf(userId: string, parentRef: string): Promise<Mate[]> {
		return this.db.query<Mate>(
			`update mates set retired_at = $3 where user_id = $1 and parent_ref = $2 and home <> '' and retired_at is null returning *`,
			[userId, parentRef, this.now()]
		);
	}

	/** Retires every registered mate that computer had on one machine when the link is removed. */
	async retireRegisteredMatesOnMachine(userId: string, parentRef: string, machineRef: string): Promise<Mate[]> {
		return this.db.query<Mate>(
			`update mates set retired_at = $4 where user_id = $1 and parent_ref = $2 and machine_ref = $3 and home <> '' and retired_at is null returning *`,
			[userId, parentRef, machineRef, this.now()]
		);
	}

	/** Retires only the signed registration owned by this computer for this machine and home. */
	async retireRegisteredMate(userId: string, parentRef: string, machineRef: string, home: string): Promise<Mate | undefined> {
		const rows = await this.db.query<Mate>(
			`update mates set retired_at = $5 where user_id = $1 and parent_ref = $2 and machine_ref = $3 and home = $4 and home <> '' and retired_at is null returning *`,
			[userId, parentRef, machineRef, home, this.now()]
		);
		return rows[0];
	}

	listMates(userId: string) {
		return this.db.query<Mate>('select * from mates where user_id = $1 and retired_at is null order by created_at', [userId]);
	}

	async retireMate(userId: string, id: string): Promise<Mate | undefined> {
		const rows = await this.db.query<Mate>(
			'update mates set retired_at = $3 where id = $2 and user_id = $1 and retired_at is null returning *',
			[userId, id, this.now()]
		);
		return rows[0];
	}

	/** Retires every mate on a machine, or reporting to its Firstmate, when the machine goes. */
	async retireMatesOf(userId: string, ref: string): Promise<Mate[]> {
		return this.db.query<Mate>(
			'update mates set retired_at = $3 where user_id = $1 and retired_at is null and (machine_ref = $2 or parent_ref = $2) returning *',
			[userId, ref, this.now()]
		);
	}

	// ---- mate launches ----

	/** Records a mate launch, or returns the one this request id already names. */
	async createMateLaunch(
		m: Omit<MateLaunch, 'id' | 'machine_id' | 'mate_id' | 'state' | 'message' | 'created_at' | 'expires_at' | 'decided_at' | 'ephemeral' | 'launched_for'> & Partial<Pick<MateLaunch, 'ephemeral' | 'launched_for'>>
	): Promise<MateLaunch> {
		const now = this.now();
		await this.db.query(
			`insert into mate_launches (id, user_id, request_id, device_id, parent_ref, name, charter, projects, size, region, plan, agent, auth, provider, ssh_key_id, machine_id, state, created_at, expires_at, ephemeral, launched_for)
			 values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'pending',$17,$18,$19,$20)
			 on conflict (user_id, request_id) do nothing`,
			[crypto.randomUUID(), m.user_id, m.request_id, m.device_id, m.parent_ref, m.name, m.charter, m.projects, m.size, m.region, m.plan, m.agent, m.auth, m.provider, m.ssh_key_id, crypto.randomUUID(), now, now + MATE_LAUNCH_TTL, m.ephemeral ?? false, m.launched_for ?? null]
		);
		return (await this.getMateLaunchByRequest(m.user_id, m.request_id))!;
	}

	getMateLaunch(id: string, userId: string) {
		return this.one<MateLaunch>('select * from mate_launches where id = $1 and user_id = $2', [id, userId]);
	}

	getMateLaunchByRequest(userId: string, requestId: string) {
		return this.one<MateLaunch>('select * from mate_launches where user_id = $1 and request_id = $2', [userId, requestId]);
	}

	/** Takes a pending, unexpired launch for its owner's approval once; undefined when it isn't one. */
	claimMateLaunch(id: string, userId: string) {
		return this.one<MateLaunch>(
			"update mate_launches set state = 'launching', decided_at = $3 where id = $1 and user_id = $2 and state = 'pending' and expires_at > $3 returning *",
			[id, userId, this.now()]
		);
	}

	/** Records how an approved launch ended. */
	finishMateLaunch(id: string, userId: string, f: { state: 'launched'; mate_id: string } | { state: 'failed'; message: string }) {
		return this.one<MateLaunch>(
			'update mate_launches set state = $3, mate_id = $4, message = $5 where id = $1 and user_id = $2 returning *',
			[id, userId, f.state, 'mate_id' in f ? f.mate_id : null, 'message' in f ? f.message : null]
		);
	}

	// ---- audit ----

	async audit(
		kind: string,
		e: { userId?: string | null; deviceId?: string | null; ip?: string; detail?: Record<string, unknown> } = {}
	) {
		await this.db.query(
			'insert into audit (at, user_id, device_id, kind, ip, detail) values ($1,$2,$3,$4,$5,$6)',
			[this.now(), e.userId ?? null, e.deviceId ?? null, kind, e.ip ?? '', JSON.stringify(e.detail ?? {})]
		);
	}

	listAudit(userId: string | null, limit = 200, since = 0) {
		return userId
			? this.db.query<AuditRow>('select * from audit where user_id = $1 order by id desc limit $2', [
					userId,
					limit
				])
			: this.db.query<AuditRow>('select * from audit where at >= $2 order by id desc limit $1', [limit, since]);
	}
}
