import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import {
	knowledgeServer,
	type KnowledgeState,
	type KnowledgeTeamView,
	type KnowledgeView
} from '../../knowledge';
import { runBounded } from '../firstmate/exec';
import type { Keychain } from '../keychain';
import { alive, writeAtomic, type CloudSettings } from './settings';

/**
 * Knowledge access (wheelhouse-cloud docs/protocol.md §6.13): the gateway
 * gives this ship, over the connector's socket, each of its person's teams'
 * Docket as an MCP endpoint on the gateway with a short-lived bearer token.
 *
 * The connector's process (`wheelhouse open`'s watcher, or `wheelhouse remote
 * run`) keeps what it was given here, in the cloud directory:
 *
 * - each team's token in the macOS Keychain (service `wheelhouse-cloud`, one
 *   account per config directory and team), else in `knowledge/<team>.token`,
 *   readable by the captain's user only. Never in a log, a page or a config
 *   file another program reads.
 * - `knowledge.json`, everything else: the teams, their endpoints and scopes,
 *   when each token is replaced and expires, the teams whose access went, and
 *   which MCP servers are registered. No token is in it.
 *
 * Firstmate and its crews reach each team through `wheelhouse knowledge mcp
 * <team>`, a stdio MCP server Claude Code starts in each session
 * (knowledge-bridge.ts): it reads the token from here at each call and sends
 * it to the team's endpoint only. It is registered with Claude Code at user
 * scope as `docket-<team>`, so every Claude Code session of this user has it,
 * and removed when the team's access goes. The registration names a command,
 * never a token, so the token never reaches Claude Code's config file.
 *
 * When the endpoint refuses a token (401), the bridge asks for a fresh one by
 * writing `knowledge-refresh.json`, which the connector's process sends on as
 * `knowledge.refresh`.
 */

export const KNOWLEDGE_SCHEMA = 'wheelhouse-knowledge.v1';
const ACCESS_SCHEMA = 'fleetyard-knowledge.v1';
const SLUG = /^[a-z0-9][a-z0-9-]{0,62}$/;
/** What a Keychain line can hold, and what the gateway's tokens are made of (`whk_` and base64url). */
const TOKEN = /^[A-Za-z0-9._-]{16,512}$/;
const MAX_WITHDRAWN = 20;
const MAX_GRANTS = 64;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string | null =>
	typeof v === 'string' && v.length <= max ? v : null;
const time = (v: unknown): number | null =>
	typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;

/** One team's grant, as kept (no token). */
export interface KnowledgeGrant {
	team: { slug: string; name: string; role: string };
	/** The team's MCP endpoint on the gateway: its token goes here and nowhere else. */
	url: string;
	tokenId: string;
	scopes: string[];
	issuedAt: number;
	expiresAt: number;
	refreshAt: number;
}

export interface KnowledgeRecord {
	schema: typeof KNOWLEDGE_SCHEMA;
	/** The device and gateway this was given to; anything else's is dropped. */
	deviceId: string | null;
	gateway: string | null;
	/** Whether the gateway gives knowledge access (its `ready.features`); null until it said. */
	offered: boolean | null;
	/** When the gateway last said what this ship may use (ISO). */
	receivedAt: string | null;
	grants: KnowledgeGrant[];
	withdrawn: { slug: string; name: string; at: string }[];
	registration: { at: string; servers: string[]; error: string | null } | null;
}

export const emptyKnowledge = (): KnowledgeRecord => ({
	schema: KNOWLEDGE_SCHEMA,
	deviceId: null,
	gateway: null,
	offered: null,
	receivedAt: null,
	grants: [],
	withdrawn: [],
	registration: null
});

export type ParsedAccess =
	{ ok: true; grants: (KnowledgeGrant & { token: string })[] } | { ok: false; reason: string };

/**
 * A `knowledge.access` message, checked: every grant whole, its endpoint on
 * the gateway's own origin under /v1/knowledge/mcp/<its team>, and its token a
 * bearer token. One bad grant refuses the message, so what is kept is always
 * a set the gateway sent.
 */
export function parseAccess(msg: unknown, gateway: string): ParsedAccess {
	if (!isObj(msg) || msg.t !== 'knowledge.access')
		return { ok: false, reason: 'not knowledge.access' };
	if (msg.schema !== undefined && msg.schema !== ACCESS_SCHEMA) {
		return { ok: false, reason: `unknown schema ${String(msg.schema).slice(0, 60)}` };
	}
	if (!Array.isArray(msg.grants)) return { ok: false, reason: 'grants is not a list' };
	if (msg.grants.length > MAX_GRANTS) return { ok: false, reason: 'too many grants' };
	let origin: string;
	try {
		origin = new URL(gateway).origin;
	} catch {
		return { ok: false, reason: 'no gateway' };
	}
	const out: (KnowledgeGrant & { token: string })[] = [];
	for (const [i, g] of msg.grants.entries()) {
		const bad = (why: string): ParsedAccess => ({ ok: false, reason: `grant ${i}: ${why}` });
		if (!isObj(g) || !isObj(g.team) || !isObj(g.mcp)) return bad('not a grant');
		const slug = str(g.team.slug, 63);
		if (!slug || !SLUG.test(slug)) return bad('its team slug is not one');
		if (out.some((x) => x.team.slug === slug)) return bad(`team ${slug} is given twice`);
		const name = str(g.team.name)?.trim() || slug;
		const role = str(g.team.role, 40) ?? 'member';
		if (g.mcp.transport !== 'streamable-http') return bad('its transport is not streamable-http');
		let url: URL;
		try {
			url = new URL(String(g.mcp.url));
		} catch {
			return bad('its endpoint is not an address');
		}
		if (url.origin !== origin || url.pathname !== `/v1/knowledge/mcp/${slug}` || url.search) {
			return bad('its endpoint is not this gateway’s for its team');
		}
		const auth = isObj(g.mcp.headers) ? str(g.mcp.headers.authorization, 600) : null;
		const token = auth?.startsWith('Bearer ') ? auth.slice(7) : null;
		if (!token || !TOKEN.test(token)) return bad('it carries no bearer token');
		const tokenId = str(g.tokenId, 100);
		if (!tokenId) return bad('it has no token id');
		const scopes = Array.isArray(g.scopes)
			? g.scopes.filter((s): s is string => typeof s === 'string' && s.length <= 60).slice(0, 20)
			: [];
		const issuedAt = time(g.issuedAt);
		const expiresAt = time(g.expiresAt);
		const refreshAt = time(g.refreshAt) ?? expiresAt;
		if (!issuedAt || !expiresAt || !refreshAt) return bad('its times are missing');
		out.push({
			team: { slug, name: name.slice(0, 120), role },
			url: url.href,
			tokenId,
			scopes,
			issuedAt,
			expiresAt,
			refreshAt,
			token
		});
	}
	return { ok: true, grants: out };
}

function parseRecord(v: unknown): KnowledgeRecord {
	const r = emptyKnowledge();
	if (!isObj(v) || v.schema !== KNOWLEDGE_SCHEMA) return r;
	r.deviceId = str(v.deviceId);
	r.gateway = str(v.gateway, 2000);
	r.offered = typeof v.offered === 'boolean' ? v.offered : null;
	r.receivedAt = str(v.receivedAt);
	r.grants = Array.isArray(v.grants)
		? v.grants.flatMap((g): KnowledgeGrant[] => {
				if (!isObj(g) || !isObj(g.team)) return [];
				const slug = str(g.team.slug, 63);
				const url = str(g.url, 2000);
				const tokenId = str(g.tokenId, 100);
				const [issuedAt, expiresAt, refreshAt] = [g.issuedAt, g.expiresAt, g.refreshAt].map(time);
				if (!slug || !SLUG.test(slug) || !url || !tokenId || !issuedAt || !expiresAt || !refreshAt)
					return [];
				return [
					{
						team: { slug, name: str(g.team.name) ?? slug, role: str(g.team.role, 40) ?? 'member' },
						url,
						tokenId,
						scopes: Array.isArray(g.scopes) ? g.scopes.filter((s) => typeof s === 'string') : [],
						issuedAt,
						expiresAt,
						refreshAt
					}
				];
			})
		: [];
	r.withdrawn = Array.isArray(v.withdrawn)
		? v.withdrawn.flatMap((w) => {
				const slug = isObj(w) ? str(w.slug, 63) : null;
				const at = isObj(w) ? str(w.at) : null;
				return slug && at ? [{ slug, name: str((w as Obj).name) ?? slug, at }] : [];
			})
		: [];
	const reg = v.registration;
	r.registration =
		isObj(reg) && str(reg.at)
			? {
					at: str(reg.at)!,
					servers: Array.isArray(reg.servers)
						? reg.servers.filter((s): s is string => typeof s === 'string')
						: [],
					error: str(reg.error, 2000)
				}
			: null;
	return r;
}

/** What `knowledge.stored` answers (§6.13). */
export type Stored = { ok: true } | { ok: false; reason: string };

/**
 * The kept grants and their tokens, for one cloud directory. The connector's
 * process writes; the bridge and the pages only read.
 */
export class KnowledgeStore {
	private writing: Promise<unknown> = Promise.resolve();

	constructor(
		readonly dir: string,
		private keychain: Keychain | null = null,
		private now: () => number = Date.now
	) {}

	get file(): string {
		return path.join(this.dir, 'knowledge.json');
	}
	get refreshFile(): string {
		return path.join(this.dir, 'knowledge-refresh.json');
	}
	private tokenFile(slug: string): string {
		return path.join(this.dir, 'knowledge', `${slug}.token`);
	}

	private async account(slug: string): Promise<string> {
		const real = await realpath(this.dir).catch(() => path.resolve(this.dir));
		return `knowledge:${createHash('sha256').update(real).digest('hex').slice(0, 16)}:${slug}`;
	}

	async read(): Promise<KnowledgeRecord> {
		try {
			return parseRecord(JSON.parse(await readFile(this.file, 'utf8')));
		} catch {
			return emptyKnowledge();
		}
	}

	/** Change the record, one change at a time within this process. */
	update(change: (r: KnowledgeRecord) => void | Promise<void>): Promise<KnowledgeRecord> {
		const next = this.writing.then(async () => {
			const r = await this.read();
			await change(r);
			await writeAtomic(this.file, JSON.stringify(r, null, '\t') + '\n');
			return r;
		});
		this.writing = next.catch(() => {});
		return next;
	}

	/** A team's token, or null; the Keychain first, then its file. */
	async token(slug: string): Promise<string | null> {
		if (!SLUG.test(slug)) return null;
		const kept = this.keychain
			? await this.keychain.get(await this.account(slug)).catch(() => null)
			: null;
		if (kept) return kept;
		const file = this.tokenFile(slug);
		try {
			const s = await lstat(file);
			if (!s.isFile()) return null;
			if ((s.mode & 0o077) !== 0) await chmod(file, 0o600);
			const t = (await readFile(file, 'utf8')).trim();
			return TOKEN.test(t) ? t : null;
		} catch {
			return null;
		}
	}

	private async keepToken(slug: string, token: string): Promise<void> {
		const kept = this.keychain
			? await this.keychain.set(await this.account(slug), token).then(
					() => true,
					() => false
				)
			: false;
		if (kept) {
			await rm(this.tokenFile(slug), { force: true });
			return;
		}
		await writeAtomic(this.tokenFile(slug), `${token}\n`);
		await chmod(path.dirname(this.tokenFile(slug)), 0o700).catch(() => {});
	}

	private async dropToken(slug: string): Promise<void> {
		await this.keychain?.remove(await this.account(slug)).catch(() => false);
		await rm(this.tokenFile(slug), { force: true });
	}

	/**
	 * Whether the gateway gives knowledge access, after each `ready`, for this
	 * device and gateway (another's record is cleared). A gateway that stopped
	 * giving it has withdrawn every team. Returns whether the teams changed.
	 */
	async offered(device: { id: string; gateway: string }, offered: boolean): Promise<boolean> {
		const r = await this.read();
		const same = r.deviceId === device.id && r.gateway === device.gateway;
		if (same && r.offered === offered && (offered || !r.grants.length)) return false;
		const had = same ? r.grants : [];
		if (!same && (r.deviceId || r.grants.length)) await this.clear();
		const at = new Date(this.now()).toISOString();
		await this.update((x) => {
			x.deviceId = device.id;
			x.gateway = device.gateway;
			x.offered = offered;
			if (offered) return;
			x.withdrawn = [
				...x.grants.map((g) => ({ slug: g.team.slug, name: g.team.name, at })),
				...x.withdrawn
			].slice(0, MAX_WITHDRAWN);
			x.grants = [];
		});
		if (!offered) for (const g of had) await this.dropToken(g.team.slug);
		return !same || (!offered && had.length > 0);
	}

	/**
	 * Keep a `knowledge.access` set in place of the one kept: the new tokens
	 * first, then the record, then the tokens of teams no longer in it. A team
	 * that was kept and is not in the set is withdrawn (§6.13).
	 */
	async apply(
		msg: unknown,
		device: { id: string; gateway: string }
	): Promise<{ stored: Stored; record: KnowledgeRecord | null }> {
		const parsed = parseAccess(msg, device.gateway);
		if (!parsed.ok) return { stored: parsed, record: null };
		try {
			for (const g of parsed.grants) await this.keepToken(g.team.slug, g.token);
		} catch (e) {
			return {
				stored: {
					ok: false,
					reason: `could not keep a token: ${(e as Error).message}`.slice(0, 200)
				},
				record: null
			};
		}
		const at = new Date(this.now()).toISOString();
		const gone: string[] = [];
		const record = await this.update((r) => {
			const same = r.deviceId === device.id && r.gateway === device.gateway;
			const before = same ? r.grants : [];
			const kept = new Set(parsed.grants.map((g) => g.team.slug));
			const went = before.filter((g) => !kept.has(g.team.slug));
			gone.push(...(same ? went : r.grants).map((g) => g.team.slug));
			r.deviceId = device.id;
			r.gateway = device.gateway;
			r.offered = true;
			r.receivedAt = at;
			r.grants = parsed.grants.map(({ token: _token, ...g }) => g);
			r.withdrawn = [
				...went.map((g) => ({ slug: g.team.slug, name: g.team.name, at })),
				...(same ? r.withdrawn : []).filter((w) => !kept.has(w.slug))
			].slice(0, MAX_WITHDRAWN);
		});
		for (const slug of gone) await this.dropToken(slug);
		return { stored: { ok: true }, record };
	}

	/** Forget everything: this ship is no longer paired, or was removed. */
	async clear(): Promise<KnowledgeRecord> {
		const r = await this.read();
		for (const g of r.grants) await this.dropToken(g.team.slug);
		await rm(path.join(this.dir, 'knowledge'), { recursive: true, force: true });
		await rm(this.refreshFile, { force: true });
		return this.update((x) => {
			Object.assign(x, emptyKnowledge(), { registration: x.registration });
		});
	}

	/** The bridge was refused a token (401): ask the connector's process to have the gateway send fresh ones. */
	async askRefresh(team: string): Promise<void> {
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		await writeAtomic(
			this.refreshFile,
			JSON.stringify({ team, at: new Date(this.now()).toISOString() }) + '\n'
		);
	}

	/** When the bridge last asked for fresh tokens (ms), or null. */
	async refreshAsked(): Promise<number | null> {
		const s = await stat(this.refreshFile).catch(() => null);
		return s ? s.mtimeMs : null;
	}
}

/* ------------------------------------------------------------------------ */
/* Registering each team with Claude Code                                    */
/* ------------------------------------------------------------------------ */

/** The command Claude Code runs for a team's server: `wheelhouse knowledge mcp <team>`, or the preview's stand-in. */
export type BridgeCommand = (slug: string) => { command: string; args: string[] };

export interface RegistrarDeps {
	/** The `claude` executable, or null when Claude Code is not installed. */
	claude: string | null;
	env?: NodeJS.ProcessEnv;
	/** Runs `claude` with these arguments; by default a bounded child process. */
	run?: (args: string[]) => Promise<{ ok: boolean; message: string }>;
}

/** Claude Code's user config: `$CLAUDE_CONFIG_DIR/.claude.json`, else `~/.claude.json`. */
export function claudeConfigFile(env: NodeJS.ProcessEnv = process.env): string {
	return env.CLAUDE_CONFIG_DIR
		? path.join(env.CLAUDE_CONFIG_DIR, '.claude.json')
		: path.join(env.HOME ?? homedir(), '.claude.json');
}

async function userServers(env: NodeJS.ProcessEnv): Promise<Record<string, Obj>> {
	try {
		const v: unknown = JSON.parse(await readFile(claudeConfigFile(env), 'utf8'));
		return isObj(v) && isObj(v.mcpServers) ? (v.mcpServers as Record<string, Obj>) : {};
	} catch {
		return {};
	}
}

const sameServer = (have: Obj | undefined, want: { command: string; args: string[] }) =>
	!!have &&
	(have.type === undefined || have.type === 'stdio') &&
	have.command === want.command &&
	isDeepStrictEqual(have.args, want.args);

/**
 * Make Claude Code's user-scope MCP servers match the grants: add or update
 * `docket-<team>` for each, and remove those Wheelhouse registered for teams
 * no longer granted. A server of that name Wheelhouse did not register is
 * left alone, and said. Goes through `claude mcp`, which edits its own config.
 */
export async function registerWithClaude(
	grants: { team: { slug: string } }[],
	command: BridgeCommand,
	registered: string[],
	deps: RegistrarDeps
): Promise<{ servers: string[]; error: string | null }> {
	const env = deps.env ?? process.env;
	const claude = deps.claude;
	const want = new Map(grants.map((g) => [knowledgeServer(g.team.slug), command(g.team.slug)]));
	if (!claude) {
		return {
			servers: [],
			error: want.size
				? 'Claude Code is not installed here (no `claude` on PATH), so no session can reach the team’s Docket.'
				: null
		};
	}
	const run =
		deps.run ??
		(async (args: string[]) => {
			const r = await runBounded(claude, args, {
				env,
				timeoutMs: 30_000,
				maxOutputBytes: 64 * 1024
			});
			return { ok: r.ok, message: r.ok ? '' : (r.stderr || r.stdout || r.message).trim() };
		});
	const have = await userServers(env);
	const mine = new Set(registered);
	const servers: string[] = [];
	const problems: string[] = [];
	for (const [name, cmd] of want) {
		if (sameServer(have[name], cmd)) {
			servers.push(name);
			continue;
		}
		if (have[name] && !mine.has(name)) {
			problems.push(
				`Claude Code already has a server named ${name} that Wheelhouse did not add; left as it is.`
			);
			continue;
		}
		if (have[name]) await run(['mcp', 'remove', '--scope', 'user', name]);
		const added = await run([
			'mcp',
			'add-json',
			'--scope',
			'user',
			name,
			JSON.stringify({ type: 'stdio', command: cmd.command, args: cmd.args })
		]);
		if (added.ok) servers.push(name);
		else
			problems.push(`Could not register ${name} with Claude Code: ${added.message.slice(0, 300)}`);
	}
	for (const name of mine) {
		if (want.has(name) || !have[name]) continue;
		const removed = await run(['mcp', 'remove', '--scope', 'user', name]);
		if (!removed.ok) {
			servers.push(name);
			problems.push(`Could not remove ${name} from Claude Code: ${removed.message.slice(0, 300)}`);
		}
	}
	return { servers, error: problems.length ? problems.join(' ') : null };
}

/* ------------------------------------------------------------------------ */
/* The page's view                                                           */
/* ------------------------------------------------------------------------ */

export function knowledgeView(
	r: KnowledgeRecord,
	o: { paired: { id: string; gateway: string } | null; online: boolean; now?: number }
): KnowledgeView {
	const now = o.now ?? Date.now();
	const mine = !!o.paired && r.deviceId === o.paired.id && r.gateway === o.paired.gateway;
	const grants = mine ? r.grants : [];
	const teams: KnowledgeTeamView[] = grants.map((g) => ({
		slug: g.team.slug,
		name: g.team.name,
		role: g.team.role,
		scopes: g.scopes,
		server: knowledgeServer(g.team.slug),
		refreshAt: new Date(g.refreshAt).toISOString(),
		expiresAt: new Date(g.expiresAt).toISOString(),
		expired: g.expiresAt <= now
	}));
	const withdrawn = mine ? r.withdrawn : [];
	const state: KnowledgeState = !o.paired
		? 'not-paired'
		: teams.length
			? 'connected'
			: mine && withdrawn.length
				? 'removed'
				: mine && r.receivedAt
					? 'not-in-team'
					: mine && r.offered === false
						? 'not-offered'
						: 'waiting';
	return {
		state,
		gateway: o.paired?.gateway ?? null,
		online: o.online,
		teams,
		withdrawn,
		receivedAt: mine ? r.receivedAt : null,
		registration: r.registration
	};
}

/** Fleet → Knowledge and `wheelhouse knowledge status`: what this Wheelhouse's connector keeps, with no token. */
export async function readKnowledgeView(
	settings: CloudSettings,
	now = Date.now()
): Promise<KnowledgeView> {
	const store = new KnowledgeStore(settings.dir, settings.keychain);
	const [{ settings: s }, status, record] = await Promise.all([
		settings.read(),
		settings.readStatus(),
		store.read()
	]);
	const device = s.device;
	const online =
		!!device && status?.state === 'online' && status.deviceId === device.id && alive(status.pid);
	return knowledgeView(record, {
		paired: device ? { id: device.id, gateway: device.gateway } : null,
		online,
		now
	});
}
