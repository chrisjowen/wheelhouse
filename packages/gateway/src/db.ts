// Postgres through `pg` in production, SQLite (node:sqlite, sqlite.ts) or PGlite (in-process) on one
// computer and in tests. The SQL is Postgres's; the SQLite driver translates it.
// Times are Unix milliseconds in bigint columns, parsed back to numbers.

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Config } from './config.js';
import type { StoragePort } from './gateway/spi.js';

export interface Db extends StoragePort {
	/** 'sqlite' for the SQLite driver, whose SQL is translated (sqlite.ts); Postgres and PGlite leave it out. */
	dialect?: 'sqlite';
	/**
	 * Postgres only: runs `fn` in one transaction holding a lock on `key` (an advisory lock), so whatever
	 * else takes the same key, on any gateway replica, waits for it to commit. Everything `fn` does goes
	 * through the `tx` it is given. Without it there is one process, and a queue in it is enough.
	 */
	locked?<T>(key: string, fn: (tx: Db) => Promise<T>): Promise<T>;
	/**
	 * Postgres only: hears `NOTIFY` on `channel` on a connection of its own until the returned function is
	 * called. That connection is opened again when it drops; `onReconnect` is told, since whatever was
	 * notified meanwhile was missed.
	 */
	listen?(channel: string, fn: (payload: string) => void, onReconnect?: () => void): Promise<() => Promise<void>>;
}

const SCHEMA = `
create table if not exists users (
	id uuid primary key,
	name text not null,
	is_admin boolean not null default false,
	webauthn_user_id text not null unique,
	created_at bigint not null,
	disabled_at bigint
);

create table if not exists passkeys (
	id text primary key,
	user_id uuid not null references users(id) on delete cascade,
	public_key text not null,
	counter bigint not null default 0,
	transports text not null default '',
	name text not null,
	created_at bigint not null,
	last_used_at bigint
);
create index if not exists passkeys_user on passkeys(user_id);

create table if not exists invites (
	id uuid primary key,
	token_hash text not null unique,
	kind text not null,
	is_admin boolean not null default false,
	user_id uuid references users(id) on delete cascade,
	note text not null default '',
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	expires_at bigint not null,
	used_at bigint,
	used_by uuid references users(id) on delete set null,
	revoked_at bigint
);
alter table invites add column if not exists github_login text;

create table if not exists sessions (
	id uuid primary key,
	token_hash text not null unique,
	user_id uuid not null references users(id) on delete cascade,
	created_at bigint not null,
	last_seen_at bigint not null,
	expires_at bigint not null,
	stepup_at bigint not null,
	ended_at bigint,
	ip text not null default '',
	user_agent text not null default ''
);
create index if not exists sessions_user on sessions(user_id);

create table if not exists devices (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	public_key text not null,
	fingerprint text not null,
	name text not null,
	platform text not null default '',
	agent_version text not null default '',
	paired_at bigint not null,
	last_connected_at bigint,
	last_seen_at bigint,
	revoked_at bigint
);
create index if not exists devices_user on devices(user_id);

create table if not exists pairings (
	id uuid primary key,
	public_key text not null,
	fingerprint text not null,
	user_code text not null,
	name text not null,
	platform text not null default '',
	agent_name text not null default '',
	agent_version text not null default '',
	ip text not null default '',
	choices text not null default '',
	created_at bigint not null,
	expires_at bigint not null,
	status text not null default 'pending',
	user_id uuid references users(id) on delete cascade,
	device_id uuid references devices(id) on delete set null,
	decided_at bigint
);
create index if not exists pairings_code on pairings(user_code);
-- Protocol 2 (connector-verified sessions): the connector's pin challenge, and what approval pinned.
alter table pairings add column if not exists pin_challenge text;
alter table pairings add column if not exists pin_result text;
-- One-time pairing keys (protocol.md §3.7): made on Fleetyard with a passkey, redeemed once by the
-- computer they are pasted into. Only the key's SHA-256 is kept; pins is what the pairing hands it to pin.
create table if not exists pairing_keys (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	key_hash text not null unique,
	ip text not null default '',
	pins text,
	created_at bigint not null,
	expires_at bigint not null,
	used_at bigint,
	pairing_id uuid references pairings(id) on delete set null,
	cancelled_at bigint
);
create index if not exists pairing_keys_user on pairing_keys(user_id);

create table if not exists relay_sessions (
	id uuid primary key,
	label text not null unique,
	user_id uuid not null references users(id) on delete cascade,
	device_id uuid not null references devices(id) on delete cascade,
	control_session_id uuid not null references sessions(id) on delete cascade,
	created_at bigint not null,
	expires_at bigint not null,
	last_seen_at bigint not null,
	ended_at bigint,
	end_reason text,
	ip text not null default '',
	user_agent text not null default '',
	requests bigint not null default 0,
	sockets bigint not null default 0,
	bytes_in bigint not null default 0,
	bytes_out bigint not null default 0
);
create index if not exists relay_sessions_device on relay_sessions(device_id);

create table if not exists relay_entries (
	token_hash text primary key,
	session_id uuid not null references relay_sessions(id) on delete cascade,
	port integer not null default 0,
	created_at bigint not null
);

create table if not exists audit (
	id bigserial primary key,
	at bigint not null,
	user_id uuid,
	device_id uuid,
	kind text not null,
	ip text not null default '',
	detail text not null default '{}'
);
create index if not exists audit_user on audit(user_id, at);
create index if not exists audit_mate_dial on audit(device_id, (detail::jsonb ->> 'machineId'), at) where kind = 'mate.dial';

-- Hosted machines (docs/hosted.md): a machine the gateway runs for a user through a provisioner.
-- device_id is the device its connector became once it dialled in. A real VM's connector pairs
-- itself once with the provisioning token, which is single use and stored hashed.
create table if not exists hosted_machines (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	name text not null,
	size text not null,
	region text not null,
	plan text not null,
	crew text not null,
	state text not null,
	state_at bigint not null,
	stop_reason text,
	provisioner text not null,
	instance_id text,
	device_id uuid references devices(id) on delete set null,
	created_at bigint not null,
	deleted_at bigint,
	running_since bigint,
	active_at bigint,
	meter_month text not null default '',
	meter_ms bigint not null default 0,
	token_hash text unique,
	token_expires_at bigint,
	token_used_at bigint
);
create index if not exists hosted_machines_user on hosted_machines(user_id);
-- Tables made before provisioning tokens.
alter table hosted_machines add column if not exists token_hash text unique;
alter table hosted_machines add column if not exists token_expires_at bigint;
alter table hosted_machines add column if not exists token_used_at bigint;
-- The setup answers it was launched with (src/hosted/agents.ts), and when it was first opened.
alter table hosted_machines add column if not exists agent text;
alter table hosted_machines add column if not exists auth text;
alter table hosted_machines add column if not exists provider text;
alter table hosted_machines add column if not exists opened_at bigint;

-- Second mates the user has planned: which Firstmate they report to and where they run, as
-- 'device:<id>' or 'hosted:<id>'.
create table if not exists mates (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	name text not null,
	charter text not null,
	parent_ref text not null,
	machine_ref text not null,
	projects text not null default '',
	home text not null default '',
	created_at bigint not null,
	retired_at bigint
);
alter table mates add column if not exists home text not null default '';
create index if not exists mates_user on mates(user_id);
create unique index if not exists mates_registered_home on mates(user_id, parent_ref, machine_ref, home) where home <> '' and retired_at is null;

-- Signing in with GitHub (design.md, "Sign-in"): the GitHub account a user signs in with, and the
-- token their hosted machines get (sealed, src/github.ts).
alter table users add column if not exists github_id bigint unique;
alter table users add column if not exists github_login text;
alter table users add column if not exists github_token text;
alter table users add column if not exists github_token_at bigint;
-- Verified email addresses GitHub reported at the last sign-in (docs/teams.md, "Companies and the
-- Viewer role"), comma-separated and lower-case, and how many teams this account has made.
alter table users add column if not exists emails text not null default '';
alter table users add column if not exists teams_made integer not null default 0;
-- A GitHub sign-in under way, keyed by a cookie: its OAuth state and PKCE verifier until GitHub
-- sends the browser back, then, for an account not made yet, who signed in, for a few minutes.
create table if not exists github_signins (
	id uuid primary key,
	token_hash text not null unique,
	state text not null,
	verifier text not null,
	next text not null default '/',
	created_at bigint not null,
	expires_at bigint not null,
	github_id bigint,
	github_login text,
	github_name text,
	github_token text
);
-- The scopes GitHub granted that sign-in's token, space-separated: a plain sign-in's token reads who
-- you are and goes; only one a hosted machine can use is kept (src/github.ts, MACHINE_SCOPES).
alter table github_signins add column if not exists github_scopes text not null default '';
-- Which of its owner's GitHub tokens a hosted machine holds (src/github.ts tokenTag), if any.
alter table hosted_machines add column if not exists github_sent text;
-- A control session made by a GitHub sign-in (or a passkey sign-in that linked GitHub then), or since
-- single sign-on an OpenID Connect one. One from before GitHub sign-in stays out, even once its user
-- links GitHub elsewhere.
alter table sessions add column if not exists github boolean not null default false;

-- A message from the Contact us form (design.md, "The homepage"), each its own row: a GitHub login or an email
-- address, until an admin invites or dismisses it.
create table if not exists access_requests (
	id uuid primary key,
	kind text not null,
	contact text not null,
	note text not null default '',
	ip text not null default '',
	created_at bigint not null,
	invited_at bigint,
	invite_id uuid references invites(id) on delete set null,
	dismissed_at bigint,
	handled_by uuid references users(id) on delete set null
);
create index if not exists access_requests_created on access_requests(created_at);

-- Mate keys (protocol.md §6.8): the SSH public key a paired computer of the user's reaches their hosted
-- machines with. One live key per computer; it counts for a machine only once a mate list the user signed for it names it,
-- and removing the computer revokes it.
create table if not exists ssh_keys (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	device_id uuid not null references devices(id) on delete cascade,
	public_key text not null,
	fingerprint text not null,
	created_at bigint not null,
	revoked_at bigint
);
create index if not exists ssh_keys_user on ssh_keys(user_id);
-- The latest mate list its owner's passkey signed for each hosted machine (protocol.md §6.8): exactly
-- the bytes signed, and the signature, which the machine checks for itself.
create table if not exists machine_mate_lists (
	machine_id uuid primary key references hosted_machines(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	version integer not null,
	content text not null,
	assertion text not null,
	signed_at bigint not null
);
-- Signed whole-home commands are idempotent across lost gateway replies and reconnects.
create table if not exists home_commands (
	request_id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	machine_id uuid not null references hosted_machines(id) on delete cascade,
	intent_hash text not null,
	intent text not null,
	intent_signature text not null,
	signer_device_id uuid not null references devices(id) on delete cascade,
	status text not null,
	result text,
	created_at bigint not null,
	updated_at bigint not null
);
create index if not exists home_commands_machine on home_commands(machine_id, created_at);
-- Cursor-based machine state and reachability events; clients reconcile with a snapshot when a cursor is absent or invalid.
create table if not exists hosted_events (
	cursor bigserial primary key,
	machine_id uuid not null references hosted_machines(id) on delete cascade,
	home_id text,
	user_id uuid not null references users(id) on delete cascade,
	state text not null,
	reachable boolean not null,
	at bigint not null
);
alter table hosted_events add column if not exists home_id text;
create index if not exists hosted_events_user_cursor on hosted_events(user_id, cursor);
-- A hosted machine's SSH host keys (JSON list of '<type> <base64>'), as its connector last reported them.
alter table hosted_machines add column if not exists ssh_host_keys text;
-- Its device key's signature over them, so a computer can check them whatever relays them.
alter table hosted_machines add column if not exists ssh_host_keys_sig text;
-- The credential ids of the passkeys it pinned (JSON list), so a mate list is signed with one it trusts.
alter table hosted_machines add column if not exists pins text;

-- Companies (docs/teams.md, "Companies and the Viewer role"): the organisation a team belongs to.
-- Anyone with a verified email at one of its domains reads every one of its teams' dev portals as
-- a Viewer. Domains live in their own table so two companies can never claim the same one.
create table if not exists companies (
	id uuid primary key,
	name text not null,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null
);
create table if not exists company_domains (
	domain text primary key,
	company_id uuid not null references companies(id) on delete cascade
);

-- Teams (docs/teams.md): people who share a dev portal, each team with its own Docket database. The
-- Docket key is read-only, scoped to the team's database, and sealed (src/teams/teams.ts).
create table if not exists teams (
	id uuid primary key,
	slug text not null unique,
	name text not null,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	docket_state text not null default 'pending',
	docket_db text,
	docket_error text,
	docket_key text,
	docket_key_id text,
	docket_key_expires_at bigint,
	docket_at bigint
);
-- Tables made before company_id existed hold no company for their teams; Teams.backfillCompanies
-- (src/teams/service.ts), run once at gateway start-up, resolves one for each from its maker's
-- verified email domain, the same way a fresh team would get one.
alter table teams add column if not exists company_id uuid references companies(id);
-- What crews file goes through Fleetyard (docs/teams.md, "Crews filing facts"), written with a second
-- key that can only write to the team's database, sealed like the read key. docket_ontology is the
-- version of the seed ontology the database was last given (src/teams/ontology.ts, ONTOLOGY_VERSION).
alter table teams add column if not exists docket_write_key text;
alter table teams add column if not exists docket_write_key_id text;
alter table teams add column if not exists docket_write_key_expires_at bigint;
alter table teams add column if not exists docket_ontology text;
-- Same gap, same reason: a team made under the old count(*)-based quota left no counter behind.
-- Safe to re-run: it only ever raises the counter to what count(*) already says.
update users set teams_made = greatest(teams_made, (select count(*)::int from teams where teams.created_by = users.id));
create table if not exists team_members (
	team_id uuid not null references teams(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	role text not null,
	joined_at bigint not null,
	invited_by uuid references users(id) on delete set null,
	primary key (team_id, user_id)
);
create index if not exists team_members_user on team_members(user_id);
-- A link anyone signed in may use until it expires, or one for a named person (an email address or a
-- GitHub login), used once. Only the token's hash is kept.
create table if not exists team_invites (
	id uuid primary key,
	team_id uuid not null references teams(id) on delete cascade,
	token_hash text not null unique,
	role text not null,
	kind text not null,
	address text not null default '',
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	expires_at bigint not null,
	uses integer not null default 0,
	used_at bigint,
	used_by uuid references users(id) on delete set null,
	revoked_at bigint
);
create index if not exists team_invites_team on team_invites(team_id);
-- Rotating tokens (store.ts Rotating): the token a cookie replaced keeps working until the new one is used.
alter table sessions add column if not exists prev_token_hash text;
alter table sessions add column if not exists prev_until bigint;
alter table sessions add column if not exists rotated_at bigint;
create index if not exists sessions_prev_token on sessions(prev_token_hash);
alter table relay_entries add column if not exists prev_token_hash text;
alter table relay_entries add column if not exists prev_until bigint;
alter table relay_entries add column if not exists rotated_at bigint;
create index if not exists relay_entries_prev_token on relay_entries(prev_token_hash);

-- Fleets (docs/design.md, "Fleets"): the organization a ship, hosted machine or mate belongs to. Every
-- user has a personal one, personal_of them, which they own alone; a company has one too (below). Store.backfillOrgs,
-- run at gateway start-up, makes the personal ones and fills org_id on rows from before (or from a
-- gateway that predates them, which is why org_id stays nullable).
create table if not exists organizations (
	id uuid primary key,
	slug text not null unique,
	name text not null,
	kind text not null check (kind in ('personal', 'company')),
	plan text not null default 'beta',
	personal_of uuid unique references users(id) on delete cascade,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	suspended_at bigint,
	docket_binding text not null default 'shared' check (docket_binding in ('shared', 'dedicated')),
	check ((kind = 'personal') = (personal_of is not null))
);
-- One role each. A Viewer is not a member: it comes from a verified email at one of the org's domains.
create table if not exists org_members (
	org_id uuid not null references organizations(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	role text not null check (role in ('owner', 'admin', 'billing', 'member')),
	joined_at bigint not null,
	primary key (org_id, user_id)
);
create index if not exists org_members_user on org_members(user_id);
-- A domain belongs to one org at most, as company_domains does.
create table if not exists org_domains (
	domain text primary key,
	org_id uuid not null references organizations(id) on delete cascade
);
alter table devices add column if not exists org_id uuid references organizations(id);
alter table hosted_machines add column if not exists org_id uuid references organizations(id);
alter table mates add column if not exists org_id uuid references organizations(id);
create index if not exists devices_org on devices(org_id);
create index if not exists hosted_machines_org on hosted_machines(org_id);
create index if not exists mates_org on mates(org_id);

-- Company fleets (docs/design.md, "Fleets"): each company is a fleet of kind 'company' with the same id,
-- its domains are org_domains and teams.org_id is the fleet a team belongs to. Teams.backfillCompanies,
-- run at gateway start-up, makes them from companies a gateway from before them made (which is why
-- org_id stays nullable). companies, company_domains and teams.company_id are still written alongside,
-- so a gateway from before company fleets reads what it always did; nothing here reads them.
alter table teams add column if not exists org_id uuid references organizations(id);
create index if not exists teams_org on teams(org_id);

-- Entitlements (docs/design.md, "Entitlements"): plans are code (src/entitlements/plans.ts); these are
-- the operator's say over one feature for one fleet (state 'on' or 'off', or null for limits alone),
-- and an org's and a team's own setting for one feature. Limits are JSON, by limit name. A feature key
-- the gateway doesn't know is ignored. Store.backfillAdminMachines, at gateway start-up, gives each
-- admin's personal fleet the hosted machines admins could always make.
create table if not exists operator_overrides (
	org_id uuid not null references organizations(id) on delete cascade,
	feature text not null,
	state text check (state in ('on', 'off')),
	limits text not null default '{}',
	reason text not null default '',
	set_by uuid references users(id) on delete set null,
	set_at bigint not null,
	primary key (org_id, feature)
);
create table if not exists org_features (
	org_id uuid not null references organizations(id) on delete cascade,
	feature text not null,
	enabled boolean not null,
	limits text not null default '{}',
	why text not null default '',
	set_by uuid references users(id) on delete set null,
	set_at bigint not null,
	primary key (org_id, feature)
);
create table if not exists team_features (
	team_id uuid not null references teams(id) on delete cascade,
	feature text not null,
	enabled boolean not null,
	limits text not null default '{}',
	why text not null default '',
	set_by uuid references users(id) on delete set null,
	set_at bigint not null,
	primary key (team_id, feature)
);
-- Provider creation and first-boot trust are idempotent and require an independent device-key fingerprint check.
alter table hosted_machines add column if not exists create_request_id text;
create unique index if not exists hosted_machines_create_request on hosted_machines(user_id, create_request_id) where create_request_id is not null;
-- Each live hosted machine reserves one account slot before an instance is created.
create table if not exists hosted_reservations (
	user_id uuid not null references users(id) on delete cascade,
	slot integer not null,
	request_id text,
	machine_id uuid unique references hosted_machines(id) on delete cascade,
	created_at bigint not null,
	unique (user_id, slot)
);
alter table hosted_reservations drop constraint if exists hosted_reservations_slot_check;
create unique index if not exists hosted_reservations_request on hosted_reservations(user_id, request_id) where request_id is not null;
insert into hosted_reservations (user_id, slot, request_id, machine_id, created_at)
select user_id, slot, create_request_id, id, created_at from (
	select user_id, id, create_request_id, created_at, row_number() over (partition by user_id order by created_at, id) as slot
	from hosted_machines where state <> 'deleted'
) live where slot between 1 and 5 on conflict do nothing;
alter table hosted_machines add column if not exists pending_device_key text;
alter table hosted_machines add column if not exists pending_trust_mode text;
alter table hosted_machines add column if not exists provider_identity_at bigint;
alter table hosted_machines add column if not exists trusted_device_fingerprint text;
alter table hosted_machines add column if not exists trusted_device_at bigint;
alter table hosted_machines add column if not exists trust_confirmed_by uuid references users(id) on delete set null;
alter table hosted_machines add column if not exists drain_verified_at bigint;
alter table hosted_machines add column if not exists hibernated_at bigint;
-- A second mate asked for on a new machine of its own (docs/gateway-contracts.md, "New mate machine"):
-- nothing is created until its owner's passkey approves it, which launches the machine with the id
-- reserved here and signs its first mate list for the asking computer's key.
create table if not exists mate_launches (
	id uuid primary key,
	user_id uuid not null references users(id) on delete cascade,
	request_id uuid not null,
	device_id uuid references devices(id) on delete cascade,
	parent_ref text not null,
	name text not null,
	charter text not null,
	projects text not null default '',
	size text not null,
	region text not null,
	plan text not null,
	agent text not null,
	auth text not null,
	provider text,
	ssh_key_id uuid,
	machine_id uuid not null unique,
	mate_id uuid,
	state text not null,
	message text,
	created_at bigint not null,
	expires_at bigint not null,
	decided_at bigint,
	unique (user_id, request_id)
);
-- Once a device has proven its signed protocol-v3 connect (docs/protocol.md §4), it is held to that:
-- a later connect that announces a lower protocol, or omits the signature, is refused rather than
-- silently relayed in plaintext.
alter table devices add column if not exists signed_v3_at bigint;
-- Machine-terminated origins (docs/protocol.md §12): a device's machine label, drawn once, kept while it
-- is paired and never reused (§12.1); whether it connected with a sealed origin (§12.7), after which the
-- gateway opens no relay session to it again; and a row per origin certificate it asked for, with what
-- was issued. The machine's key never reaches the gateway: only its SubjectPublicKeyInfo's SHA-256.
alter table devices add column if not exists sealed_origin_at bigint;
alter table devices add column if not exists machine_label text unique;
create table if not exists machine_certificates (
	id uuid primary key,
	device_id uuid not null references devices(id) on delete cascade,
	requested_at bigint not null,
	issued_at bigint,
	serial text,
	names text,
	not_before bigint,
	not_after bigint,
	spki_sha256 text
);
create index if not exists machine_certificates_device on machine_certificates(device_id, requested_at);

-- Reviews between ships (docs/teams.md, "Reviews between ships"): a PR a team's ship asks the rest of
-- the team to review, one per team and PR, kept by the person whose ship asked. touches holds the dev
-- portal record ids the change touches and checks the PR's checks, both JSON; never its diff.
create table if not exists team_reviews (
	id uuid primary key,
	team_id uuid not null references teams(id) on delete cascade,
	author_id uuid not null references users(id) on delete cascade,
	device_id uuid references devices(id) on delete set null,
	writer text not null,
	repo text not null,
	number integer not null,
	url text not null,
	title text not null,
	summary text not null default '',
	touches text not null default '[]',
	checks text not null default '[]',
	state text not null check (state in ('open', 'merged', 'closed')),
	opened_at bigint not null,
	updated_at bigint not null,
	closed_at bigint,
	unique (team_id, repo, number)
);
create index if not exists team_reviews_team on team_reviews(team_id, state);
-- Who is reviewing a PR, how (their crew's first pass, or alone) and where they are; and teammates
-- someone suggested should.
create table if not exists team_reviewers (
	review_id uuid not null references team_reviews(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	mode text not null check (mode in ('crew', 'myself')),
	state text not null check (state in ('reviewing', 'first_pass', 'approved', 'changes_requested')),
	taken_at bigint not null,
	updated_at bigint not null,
	primary key (review_id, user_id)
);
create table if not exists team_review_suggestions (
	review_id uuid not null references team_reviews(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	by_id uuid not null references users(id) on delete cascade,
	note text not null default '',
	at bigint not null,
	primary key (review_id, user_id)
);
-- A team's must-have passage steps: each passes when the PR's check of that name does. blocks_merge
-- records that the team holds merges on it, through GitHub branch protection, not Fleetyard. A step
-- belongs to one team (team_id) or, as a company must-have every one of its teams gets and can't
-- remove, to the company's fleet (org_id): never both.
create table if not exists team_passage_steps (
	id uuid primary key,
	team_id uuid references teams(id) on delete cascade,
	org_id uuid references organizations(id) on delete cascade,
	position integer not null,
	label text not null,
	check_name text not null,
	about text not null default '',
	blocks_merge boolean not null default false,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	updated_at bigint not null,
	check ((team_id is not null) <> (org_id is not null))
);
create unique index if not exists team_passage_steps_check on team_passage_steps(team_id, lower(check_name)) where team_id is not null;
create unique index if not exists team_passage_steps_org_check on team_passage_steps(org_id, lower(check_name)) where org_id is not null;
-- Single sign-on with a self-hosted gateway's own OpenID Connect provider (src/oidc.ts): the
-- provider's stable id for the person a user signs in as, with the issuer it is unique within.
alter table users add column if not exists oidc_issuer text;
alter table users add column if not exists oidc_subject text;
create unique index if not exists users_oidc on users(oidc_issuer, oidc_subject) where oidc_subject is not null;
-- An OpenID Connect sign-in under way, keyed by a cookie, as github_signins: its state, nonce and
-- PKCE verifier until the provider sends the browser back, then, for an account not made yet, who
-- signed in, for a few minutes.
-- Each sign-in identity's own verified emails, so signing in with one never drops the other's:
-- users.emails is their union. Emails from before single sign-on were GitHub's.
alter table users add column if not exists github_emails text;
alter table users add column if not exists oidc_emails text not null default '';
update users set github_emails = emails where github_emails is null and oidc_subject is null;
create table if not exists oidc_signins (
	id uuid primary key,
	token_hash text not null unique,
	state text not null,
	verifier text not null,
	nonce text not null,
	next text not null default '/',
	created_at bigint not null,
	expires_at bigint not null,
	oidc_issuer text,
	oidc_subject text,
	oidc_name text,
	oidc_emails text not null default ''
);

-- Monthly spend notices (docs/hosted.md, "Monthly spend cap"): the month a fleet's billing contacts
-- were told its hosted machines had spent 80% of its cap (level 80), or passed it (level 100), with
-- the spend and cap in cents then. Each goes out once a month.
create table if not exists spend_notices (
	org_id uuid not null references organizations(id) on delete cascade,
	month text not null,
	level integer not null check (level in (80, 100)),
	spent bigint not null,
	cap bigint not null,
	at bigint not null,
	primary key (org_id, month, level)
);

-- A ship's knowledge access (docs/protocol.md §6.13, docs/teams.md "A ship's knowledge access"): the
-- short-lived tokens the gateway hands a paired ship over its socket, one per team it may reach, for
-- the team's MCP endpoint here. Only each token's SHA-256 is kept. scopes is a space-separated list
-- (knowledge:read, knowledge:write, ontology:propose, ontology:publish), what the person's role and
-- the team's entitlements allowed when it was issued; every call checks them again.
create table if not exists knowledge_tokens (
	id uuid primary key,
	token_hash text not null unique,
	device_id uuid not null references devices(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	team_id uuid not null references teams(id) on delete cascade,
	scopes text not null,
	issued_at bigint not null,
	expires_at bigint not null,
	revoked_at bigint,
	revoked_why text
);
create index if not exists knowledge_tokens_device on knowledge_tokens(device_id);
create index if not exists knowledge_tokens_team on knowledge_tokens(team_id, expires_at);
-- A ship a team's owner or admin took knowledge access away from: it gets no token for that team
-- until one of them gives it back.
create table if not exists knowledge_blocks (
	team_id uuid not null references teams(id) on delete cascade,
	device_id uuid not null references devices(id) on delete cascade,
	by_id uuid references users(id) on delete set null,
	at bigint not null,
	primary key (team_id, device_id)
);
-- Ontology changes crews propose over a team's MCP endpoint, for an owner or admin to publish; and
-- the ontology a team publishes in place of the seed (docket_ontology then reads 'custom:<hash>').
create table if not exists team_ontology_proposals (
	id uuid primary key,
	team_id uuid not null references teams(id) on delete cascade,
	yaml text not null,
	message text not null default '',
	proposed_by uuid references users(id) on delete set null,
	device_id uuid references devices(id) on delete set null,
	created_at bigint not null,
	published_at bigint,
	published_by uuid references users(id) on delete set null
);
create index if not exists team_ontology_proposals_team on team_ontology_proposals(team_id, created_at);
alter table teams add column if not exists docket_ontology_yaml text;
-- Several ways of signing in at once (docs/deploy.md, "Sign-in methods"): which OpenID Connect
-- provider, Google or the gateway's own, a sign-in under way was started with.
alter table oidc_signins add column if not exists provider text not null default 'oidc';
-- Signing in with an email address and a password (src/password.ts): the address, lower-case, and
-- the password's scrypt hash. It is made on registering, confirmed by a link mailed to the address
-- (verified_at), and linked to a user once they make or link their account (user_id).
create table if not exists password_identities (
	id uuid primary key,
	email text not null unique,
	hash text not null,
	user_id uuid unique references users(id) on delete cascade,
	created_at bigint not null,
	updated_at bigint not null,
	verified_at bigint
);
-- The links mailed to it, each good once and briefly: confirming the address, or setting a new password.
create table if not exists password_tokens (
	id uuid primary key,
	identity_id uuid not null references password_identities(id) on delete cascade,
	kind text not null check (kind in ('verify', 'reset')),
	token_hash text not null unique,
	next text not null default '/',
	created_at bigint not null,
	expires_at bigint not null,
	used_at bigint
);
create index if not exists password_tokens_identity on password_tokens(identity_id, kind);
-- Signing in with a one-time link mailed to the address (src/control/email-link-routes.ts): a third kind.
alter table password_tokens drop constraint if exists password_tokens_kind_check;
alter table password_tokens add constraint password_tokens_kind_check check (kind in ('verify', 'reset', 'signin'));
-- A confirmed email sign-in with no account yet, keyed by a cookie, as github_signins: held a few
-- minutes while its owner makes an account or links one from before.
create table if not exists password_signins (
	id uuid primary key,
	token_hash text not null unique,
	identity_id uuid not null references password_identities(id) on delete cascade,
	next text not null default '/',
	created_at bigint not null,
	expires_at bigint not null
);
-- The email sign-in's address, kept with GitHub's and the provider's in users.emails.
alter table users add column if not exists password_emails text not null default '';
-- Events (docs/events.md): each fleet's capture address (hook_id), its event sources, and a receipt
-- for each delivery to one. A source's secret, and the one before it while a rotation overlaps, is
-- sealed (src/events/sources.ts) and never shown again. A receipt says what came and what was done
-- with it, never a body or a header value, and is kept for the fleet's retention_days (docs/events.md).
-- accept, limits and deliver_to are JSON.
alter table organizations add column if not exists hook_id text;
create unique index if not exists organizations_hook on organizations(hook_id) where hook_id is not null;
create table if not exists event_sources (
	id uuid primary key,
	org_id uuid not null references organizations(id) on delete cascade,
	team_id uuid references teams(id) on delete cascade,
	preset text not null,
	name text not null,
	hook_path text not null,
	secret text not null,
	previous_secret text,
	previous_until bigint,
	accept text not null default '{}',
	limits text not null default '{}',
	deliver_to text not null default '{}',
	paused boolean not null default false,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	unique (org_id, hook_path)
);
create table if not exists event_receipts (
	id bigserial primary key,
	at bigint not null,
	org_id uuid not null references organizations(id) on delete cascade,
	source_id uuid not null references event_sources(id) on delete cascade,
	delivery text,
	kind text not null default '',
	outcome text not null,
	bytes integer not null default 0,
	ships integer not null default 0
);
create index if not exists event_receipts_source on event_receipts(source_id, at);
create index if not exists event_receipts_org on event_receipts(org_id, at);
create index if not exists event_receipts_delivery on event_receipts(source_id, delivery) where delivery is not null;
-- Fleets first (docs/design.md, "Fleets"): a fleet is shown, in the switcher and on /start, once someone
-- made it. A company fleet always was; a personal one once its owner picks "Just me" (set_up_at). The
-- default fills in every fleet that is here when the column is added, so a personal fleet from before
-- keeps showing; dropping it at once leaves every personal fleet made from then on unset until chosen.
alter table organizations add column if not exists set_up_at bigint default 0;
alter table organizations alter column set_up_at drop default;
-- Machines as grants (docs/design.md, "Machines as grants"): a machine is paired once, to its owner, and
-- each organisation fleet it serves holds a grant on it. A grant is live while removed_at is null;
-- removing it keeps the row, so start-up never grants it again. devices.grants_at is when a device's
-- grants were first decided (on pairing, or by Store.backfillGrants for a device from before grants, or
-- one a gateway from before them paired), so a device paired into no fleet stays in none.
create table if not exists fleet_devices (
	org_id uuid not null references organizations(id) on delete cascade,
	device_id uuid not null references devices(id) on delete cascade,
	granted_by uuid references users(id) on delete set null,
	granted_at bigint not null,
	removed_at bigint,
	removed_by uuid references users(id) on delete set null,
	primary key (org_id, device_id)
);
create index if not exists fleet_devices_device on fleet_devices(device_id);
alter table devices add column if not exists grants_at bigint;
-- Cloud machines and events in Wheelhouse (docs/design.md, "Fleets from Wheelhouse"). A cloud machine
-- may be ephemeral: when it goes idle it is deleted rather than stopped. launched_for is the fleet it
-- was launched from Wheelhouse for, whose cloud policy it was checked against; null for one from
-- before, which stays as it was (not ephemeral, its owner's personal fleet's). A fleet's cloud policy
-- (cloud_policies, set on its Permissions page) says whether its people may launch, who, its monthly
-- cap for what is launched for it, in cents, and whether new machines start ephemeral; a fleet with
-- none has the defaults (src/cloud-policy.ts). event_routes is where each person wants each of a
-- fleet's sources to reach them; a source with none reaches their Firstmate.
alter table hosted_machines add column if not exists ephemeral boolean not null default false;
alter table hosted_machines add column if not exists launched_for uuid references organizations(id) on delete set null;
alter table mate_launches add column if not exists ephemeral boolean not null default false;
alter table mate_launches add column if not exists launched_for uuid references organizations(id) on delete set null;
create table if not exists cloud_policies (
	org_id uuid primary key references organizations(id) on delete cascade,
	enabled boolean not null,
	who text not null,
	cap_cents integer,
	ephemeral_default boolean not null,
	updated_by uuid references users(id) on delete set null,
	updated_at bigint not null
);
create table if not exists event_routes (
	org_id uuid not null references organizations(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	source_id uuid not null references event_sources(id) on delete cascade,
	route text not null,
	updated_at bigint not null,
	primary key (user_id, source_id)
);
create index if not exists event_routes_org on event_routes(org_id, user_id);
-- Fleet comms (docs/design.md, "Fleet comms"): what a fleet's people post to each other, and what
-- happens between them, as one append-only log per fleet (fleet_comms, its bigserial the order a
-- reader keeps its place by) and the conversations it is in (fleet_topics: the crew room, a PR review,
-- a question), each updated with the event that changes it. client_id makes a sender's retry land once.
-- fleet_comms_reads is how far each person has read each topic; fleet_comms_sweeps the newest cursor the
-- retention sweep dropped from a fleet, so a reader behind it is told to start again from a snapshot.
-- Nothing a member runs is in any of it: only what they posted.
create table if not exists fleet_topics (
	id uuid primary key,
	org_id uuid not null references organizations(id) on delete cascade,
	kind text not null,
	title text not null default '',
	state text not null default 'open',
	review_id uuid references team_reviews(id) on delete set null,
	created_by uuid references users(id) on delete set null,
	created_at bigint not null,
	last_cursor bigint not null default 0,
	last_at bigint not null
);
create unique index if not exists fleet_topics_crew_room on fleet_topics(org_id) where kind = 'crew_room';
-- Each fleet's one ships topic: what its members' ships did (docs/events.md, "Ships sending events").
create unique index if not exists fleet_topics_ships on fleet_topics(org_id) where kind = 'ships';
-- A PR review topic is backed by one review request (team_reviews), in its fleet's home team.
create unique index if not exists fleet_topics_review on fleet_topics(review_id) where review_id is not null;
create index if not exists fleet_topics_org on fleet_topics(org_id, last_cursor);
create table if not exists fleet_comms (
	cursor bigserial primary key,
	org_id uuid not null references organizations(id) on delete cascade,
	topic_id uuid not null references fleet_topics(id) on delete cascade,
	kind text not null,
	actor_user uuid references users(id) on delete set null,
	actor_mate boolean not null default false,
	body jsonb not null default '{}',
	at bigint not null,
	client_id text
);
create index if not exists fleet_comms_org on fleet_comms(org_id, cursor);
create index if not exists fleet_comms_topic on fleet_comms(topic_id, cursor);
create unique index if not exists fleet_comms_client on fleet_comms(org_id, actor_user, client_id) where client_id is not null;
-- A post an owner or admin hid (a post.hidden event says so): it stays in the log, in its place, and
-- readers are given it without its text.
alter table fleet_comms add column if not exists hidden_at bigint;
alter table fleet_comms add column if not exists hidden_by uuid references users(id) on delete set null;
create table if not exists fleet_comms_reads (
	org_id uuid not null references organizations(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	topic_id uuid not null references fleet_topics(id) on delete cascade,
	cursor bigint not null,
	primary key (user_id, topic_id)
);
create table if not exists fleet_comms_sweeps (
	org_id uuid primary key references organizations(id) on delete cascade,
	swept_cursor bigint not null
);
-- Fleetyard v1's feature switches (src/control/features.ts): an admin's say over one feature for
-- everyone (feature_switches; no row is the feature's default) and for named accounts besides
-- (feature_accounts). A feature the gateway doesn't know is ignored.
create table if not exists feature_switches (
	feature text primary key,
	everyone boolean not null,
	set_by uuid references users(id) on delete set null,
	set_at bigint not null
);
create table if not exists feature_accounts (
	feature text not null,
	user_id uuid not null references users(id) on delete cascade,
	set_by uuid references users(id) on delete set null,
	set_at bigint not null,
	primary key (feature, user_id)
);
-- How long each fleet's comms are kept (src/comms/retention.ts), in days, null for forever: what its
-- owners chose (fleet_comms_retention; no row is 90 days), and the longest Admin allows, for one fleet
-- (fleet_comms_retention_limits) or else every fleet (fleet_comms_retention_all; no row is 365 days).
create table if not exists fleet_comms_retention (
	org_id uuid primary key references organizations(id) on delete cascade,
	days integer,
	set_by uuid references users(id) on delete set null,
	set_at bigint not null
);
create table if not exists fleet_comms_retention_limits (
	org_id uuid primary key references organizations(id) on delete cascade,
	max_days integer,
	set_by uuid references users(id) on delete set null,
	set_at bigint not null
);
create table if not exists fleet_comms_retention_all (
	only_row boolean primary key default true check (only_row),
	max_days integer,
	set_by uuid references users(id) on delete set null,
	set_at bigint not null
);
-- Fleet notifications (docs/notifications.md): one row for each send (fleet_notifications: its kind,
-- title, body, where it came from, what it is about, who it was sent to, its actions, and the other
-- sources of the same thing in also_from) and one for each recipient (fleet_notification_to: their
-- state, the task their Firstmate started from it, and seq, taken again from fleet_notification_seq on
-- every change, so a reader asks for what changed after the highest it has seen). A fleet's rules for
-- its sources' events and its members' ships' events are fleet_notify_rules (source_id null for the
-- ships). An accepted delivery keeps its normalised event, never its body, and what routing did with
-- it, on its receipt.
create sequence if not exists fleet_notification_seq;
create table if not exists fleet_notifications (
	id text primary key,
	org_id uuid not null references organizations(id) on delete cascade,
	kind text not null,
	title text not null,
	body text not null default '',
	source jsonb not null,
	about jsonb not null default '{}',
	to_sent jsonb not null,
	actions jsonb not null default '[]',
	also_from jsonb not null default '[]',
	sender uuid references users(id) on delete set null,
	client_id text,
	re text,
	test boolean not null default false,
	at bigint not null,
	expires_at bigint
);
create index if not exists fleet_notifications_org on fleet_notifications(org_id, at);
create index if not exists fleet_notifications_sender on fleet_notifications(org_id, sender, at);
create unique index if not exists fleet_notifications_client on fleet_notifications(org_id, sender, client_id) where client_id is not null;
create table if not exists fleet_notification_to (
	notification_id text not null references fleet_notifications(id) on delete cascade,
	org_id uuid not null references organizations(id) on delete cascade,
	user_id uuid not null references users(id) on delete cascade,
	state text not null default 'open',
	state_at bigint not null,
	task jsonb,
	seq bigint not null,
	primary key (notification_id, user_id)
);
create index if not exists fleet_notification_to_seq on fleet_notification_to(org_id, user_id, seq);
create index if not exists fleet_notification_to_open on fleet_notification_to(org_id, user_id) where state = 'open';
create table if not exists fleet_notify_rules (
	id text primary key,
	org_id uuid not null references organizations(id) on delete cascade,
	source_id uuid references event_sources(id) on delete cascade,
	name text not null,
	on_kind text not null,
	filter jsonb not null default '{}',
	as_kind text not null,
	title text,
	body text,
	to_route jsonb not null,
	else_route jsonb,
	send text not null default 'auto',
	enabled boolean not null default true,
	made_by uuid references users(id) on delete set null,
	made_at bigint not null,
	fired integer not null default 0,
	last_fired_at bigint
);
create index if not exists fleet_notify_rules_org on fleet_notify_rules(org_id, source_id);
alter table event_receipts add column if not exists event jsonb;
alter table event_receipts add column if not exists routed jsonb;
`;

export async function migrate(db: Db): Promise<void> {
	await db.exec(SCHEMA);
}

/**
 * Undoes the fleet tables above, leaving every other row as it was. A gateway from before them never
 * reads them, so rolling back needs none of this; it is for removing them afterwards, by hand
 * (docs/deploy.md, "Rolling back"). A gateway that has them adds them again when it starts.
 */
export const ORGS_DOWN = `
drop table if exists fleet_notify_rules;
drop table if exists fleet_notification_to;
drop table if exists fleet_notifications;
drop sequence if exists fleet_notification_seq;
drop table if exists fleet_comms_retention_all;
drop table if exists fleet_comms_retention_limits;
drop table if exists fleet_comms_retention;
drop table if exists fleet_comms_sweeps;
drop table if exists fleet_comms_reads;
drop table if exists fleet_comms;
drop table if exists fleet_topics;
drop table if exists event_routes;
drop table if exists cloud_policies;
alter table mate_launches drop column if exists launched_for;
alter table hosted_machines drop column if exists launched_for;
drop table if exists fleet_devices;
drop table if exists event_receipts;
drop table if exists event_sources;
drop table if exists spend_notices;
drop table if exists team_features;
drop table if exists org_features;
drop table if exists operator_overrides;
drop table if exists team_passage_steps;
alter table teams drop column if exists org_id;
alter table mates drop column if exists org_id;
alter table hosted_machines drop column if exists org_id;
alter table devices drop column if exists org_id;
drop table if exists org_domains;
drop table if exists org_members;
drop table if exists organizations;
`;

/**
 * Undoes only the company fleets, back to personal fleets alone: by hand, as ORGS_DOWN. Companies,
 * their domains and teams.company_id were kept up to date all along, so nothing is lost; a gateway
 * that has company fleets makes them again from those when it starts.
 */
export const COMPANY_ORGS_DOWN = `
alter table teams drop column if exists org_id;
delete from organizations where kind = 'company';
`;

/**
 * Undoes only the entitlement tables, by hand, as ORGS_DOWN. A gateway from before them keeps to the
 * quotas and the admin-only check they replaced; one that has them adds them again when it starts, with
 * each admin's override.
 */
export const ENTITLEMENTS_DOWN = `
drop table if exists team_features;
drop table if exists org_features;
drop table if exists operator_overrides;
`;

/** Undoes only fleets-first's column, by hand, as ORGS_DOWN. A gateway from before it never reads it. */
export const FLEETS_DOWN = `
alter table organizations drop column if exists set_up_at;
`;

/**
 * Undoes machines as grants, by hand, as ORGS_DOWN. A gateway from before them never reads them; one
 * that has them grants every device its owner's fleets again when it starts, as it did the first time.
 */
export const GRANTS_DOWN = `
drop table if exists fleet_devices;
alter table devices drop column if exists grants_at;
`;

/** Undoes the event tables above, by hand, as ORGS_DOWN. A gateway that has them adds them again when it starts. */
export const EVENTS_DOWN = `
drop table if exists fleet_notify_rules;
drop table if exists event_receipts;
drop table if exists event_sources;
drop index if exists organizations_hook;
alter table organizations drop column if exists hook_id;
`;

/**
 * Undoes fleet comms, by hand, as ORGS_DOWN: every fleet's posts, topics and read places go with it. A
 * gateway from before them never reads them; one that has them adds them again, empty, when it starts.
 */
export const COMMS_DOWN = `
drop table if exists fleet_comms_retention_all;
drop table if exists fleet_comms_retention_limits;
drop table if exists fleet_comms_retention;
drop table if exists fleet_comms_sweeps;
drop table if exists fleet_comms_reads;
drop table if exists fleet_comms;
drop table if exists fleet_topics;
`;

/**
 * Undoes fleet notifications, by hand, as ORGS_DOWN: every notification, each recipient's state and the
 * fleets' rules go with them, and receipts lose their normalised events. A gateway from before them
 * never reads them; one that has them adds them again, empty, when it starts.
 */
export const NOTIFY_DOWN = `
drop table if exists fleet_notify_rules;
drop table if exists fleet_notification_to;
drop table if exists fleet_notifications;
drop sequence if exists fleet_notification_seq;
alter table event_receipts drop column if exists event;
alter table event_receipts drop column if exists routed;
`;

/** Undoes Fleetyard v1's feature switches, by hand, as ORGS_DOWN: every feature goes back to its default. */
export const FEATURES_DOWN = `
drop table if exists feature_accounts;
drop table if exists feature_switches;
`;

/** Undoes one-time pairing keys, by hand, as ORGS_DOWN. Computers paired with one stay paired. */
export const PAIRING_KEYS_DOWN = `
drop table if exists pairing_keys;
`;

const INT8 = 20;

export async function openPostgres(url: string): Promise<Db> {
	const pg = (await import('pg')).default;
	pg.types.setTypeParser(INT8, (v: string) => Number(v));
	const pool = new pg.Pool({ connectionString: url, max: 10 });
	const listeners = new Set<() => Promise<void>>();
	const db: Db = {
		async query(sql, params) {
			const r = await pool.query(sql, params as unknown[]);
			return r.rows;
		},
		async exec(sql) {
			await pool.query(sql);
		},
		async close() {
			for (const stop of [...listeners]) await stop();
			await pool.end();
		},
		async locked(key, fn) {
			const client = await pool.connect();
			try {
				await client.query('begin');
				await client.query('select pg_advisory_xact_lock(hashtext($1))', [key]);
				const tx: Db = {
					query: async (sql, params) => (await client.query(sql, params as unknown[])).rows,
					exec: async (sql) => void (await client.query(sql)),
					close: async () => {}
				};
				const out = await fn(tx);
				await client.query('commit');
				return out;
			} catch (err) {
				await client.query('rollback').catch(() => {});
				throw err;
			} finally {
				client.release();
			}
		},
		async listen(channel, fn, onReconnect) {
			let client: InstanceType<typeof pg.Client> | undefined;
			let stopped = false;
			let retry: NodeJS.Timeout | undefined;
			const connect = async (again: boolean): Promise<void> => {
				const c = new pg.Client({ connectionString: url, keepAlive: true });
				c.on('notification', (n) => {
					if (n.channel === channel) fn(n.payload ?? '');
				});
				c.on('error', () => {});
				c.once('end', () => {
					if (stopped || client !== c) return;
					client = undefined;
					schedule(1);
				});
				await c.connect();
				await c.query(`listen ${pg.escapeIdentifier(channel)}`);
				if (stopped) {
					await c.end().catch(() => {});
					return;
				}
				client = c;
				if (again) onReconnect?.();
			};
			const schedule = (attempt: number) => {
				retry = setTimeout(
					() =>
						void connect(true).catch((err) => {
							console.error(`database: listening on ${channel} (${(err as Error).message}); retrying`);
							schedule(attempt + 1);
						}),
					Math.min(30_000, 500 * 2 ** attempt)
				);
				retry.unref();
			};
			await connect(false);
			const stop = async () => {
				stopped = true;
				listeners.delete(stop);
				clearTimeout(retry);
				await client?.end().catch(() => {});
				client = undefined;
			};
			listeners.add(stop);
			return stop;
		}
	};
	// Postgres may still be starting when the gateway does; give it a minute.
	for (let attempt = 1; ; attempt++) {
		try {
			await migrate(db);
			return db;
		} catch (err) {
			if (attempt >= 30) throw err;
			console.error(`database not ready (${(err as Error).message}); retrying`);
			await new Promise((r) => setTimeout(r, 2000));
		}
	}
}

/** The store a config names: Postgres at databaseUrl, else SQLite in sqliteFile, else PGlite (in pgliteDir, or in memory). */
export async function openStore(config: Pick<Config, 'databaseUrl' | 'pgliteDir' | 'sqliteFile'>): Promise<Db> {
	if (config.databaseUrl) return openPostgres(config.databaseUrl);
	if (config.sqliteFile) return openSqliteStore(config.sqliteFile);
	return openPglite(config.pgliteDir);
}

/** SQLite (sqlite.ts) in `file`, or in memory, with the schema migrated. */
export async function openSqliteStore(file?: string): Promise<Db> {
	const { openSqlite } = await import('./sqlite.js');
	const db = await openSqlite(file);
	await migrate(db);
	return db;
}

export async function openPglite(dataDir?: string): Promise<Db> {
	let PGlite: typeof import('@electric-sql/pglite').PGlite;
	try {
		({ PGlite } = await import('@electric-sql/pglite'));
	} catch (err) {
		// Wheelhouse does not install PGlite (it is about 26 MB): whoever picks it installs it beside it.
		if ((err as NodeJS.ErrnoException).code !== 'ERR_MODULE_NOT_FOUND') throw err;
		throw new Error('the PGlite store needs @electric-sql/pglite, which is not installed: npm install -g @electric-sql/pglite');
	}
	// PGlite creates only the last path segment, so a nested data directory needs its parents.
	if (dataDir && !dataDir.includes('://')) await mkdir(path.dirname(dataDir), { recursive: true });
	const pg = new PGlite(dataDir, { parsers: { [INT8]: (v: string) => Number(v) } });
	const db: Db = {
		async query(sql, params) {
			const r = await pg.query(sql, params as unknown[]);
			return r.rows as never[];
		},
		async exec(sql) {
			await pg.exec(sql);
		},
		async close() {
			await pg.close();
		}
	};
	await migrate(db);
	return db;
}
