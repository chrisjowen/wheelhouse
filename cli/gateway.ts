import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, openSync, closeSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError, Option } from 'commander';
import { addGateway, switchGateway } from '../src/lib/server/cloud/gateways';
import { cloudKeychain } from '../src/lib/server/cloud/local';
import { cloudDir, CloudSettings } from '../src/lib/server/cloud/settings';
import { macKeychain, type Keychain } from '../src/lib/server/keychain';
import { defaultConfigDir } from '../src/lib/server/plugins/config';

/**
 * `wheelhouse gateway …`: run a Wheelhouse gateway on this computer, the same
 * gateway Fleetyard runs (packages/gateway), for trying remote access and
 * fleets without an account anywhere. `start` runs it in the background on
 * http://cloud.localhost:<port> (relay hosts are <label>.cloud.localhost, which
 * browsers resolve to this computer themselves), with one local owner who
 * signs in with a password and then a passkey, and saves it on Fleet → Remotes
 * as "This computer". `status`, `stop` and `logs` look after the one it
 * started; `password` shows the owner's password.
 *
 * Everything lives in one directory (~/.wheelhouse/gateway, or
 * $WHEELHOUSE_GATEWAY_DIR): gateway.json (the gateway's own config file, no
 * secrets in it), gateway.pid, gateway.log and the store's data. The owner's
 * password is kept in the Keychain on a Mac (service `wheelhouse-gateway`, one
 * account per directory), elsewhere in a file only you can read, and reaches
 * the gateway only through its environment.
 */

export const STORES = ['sqlite', 'postgres', 'pglite'] as const;
export type Store = (typeof STORES)[number];

export const DEFAULT_PORT = 8787;
export const GATEWAY_NAME = 'This computer';
export const KEYCHAIN_SERVICE = 'wheelhouse-gateway';
const PASSWORD_ENV = 'WHC_LOCAL_PASSWORD';
const PASSWORD_FILE = 'owner-password';
const READY_MS = 30_000;
const STOP_MS = 10_000;

/** The gateway's config file, as `wheelhouse-gateway start --config` reads it (packages/gateway/src/gateway/cli.ts). */
export interface GatewayFile {
	version: 1;
	publicUrl: string;
	relayDomain: string;
	listen: { host: string; port: number };
	storage: { kind: Store; directory?: string; databaseUrlEnv?: string };
	modules: string[];
	auth: { provider: 'local'; username: string; passwordEnv: string };
}

interface PidRecord {
	pid: number;
	url: string;
	entry: string;
	startedAt: string;
}

export interface GatewayCliDeps {
	env: NodeJS.ProcessEnv;
	/** Where the owner's password is kept, or null for a file in the gateway's directory. */
	keychain: Keychain | null;
	/** The cloud settings Fleet → Remotes reads, for saving the gateway there. */
	settings: (configDir?: string) => CloudSettings;
	/** The built gateway's command-line entry point. */
	entry: string;
	/** Starts the gateway detached, its output appended to `log`; returns its pid. */
	launch: (entry: string, args: string[], env: NodeJS.ProcessEnv, log: string) => number;
	alive: (pid: number) => boolean;
	fetch: typeof fetch;
	log: (line: string) => void;
	error: (line: string) => void;
}

/** The gateway's directory. */
export const gatewayDir = (env: NodeJS.ProcessEnv) =>
	env.WHEELHOUSE_GATEWAY_DIR
		? path.resolve(env.WHEELHOUSE_GATEWAY_DIR)
		: path.join(homedir(), '.wheelhouse', 'gateway');

/** The built gateway, packages/gateway/dist, beside dist/ in the package and beside cli/ in a checkout. */
export const defaultEntry = () =>
	path.resolve(
		path.dirname(fileURLToPath(import.meta.url)),
		'..',
		'packages',
		'gateway',
		'dist',
		'gateway',
		'cli.js'
	);

export const originFor = (port: number) => `http://cloud.localhost:${port}`;

/** The config `start` writes: loopback only, one local owner, remote access, the chosen store. */
export function gatewayFile(opts: { port: number; store: Store; username: string }): GatewayFile {
	const storage: GatewayFile['storage'] =
		opts.store === 'postgres'
			? { kind: 'postgres', databaseUrlEnv: 'DATABASE_URL' }
			: {
					kind: opts.store,
					directory: opts.store === 'sqlite' ? 'data/gateway.sqlite' : 'data/pglite'
				};
	return {
		version: 1,
		publicUrl: originFor(opts.port),
		relayDomain: 'cloud.localhost',
		listen: { host: '127.0.0.1', port: opts.port },
		storage,
		modules: ['remote-access'],
		auth: { provider: 'local', username: opts.username, passwordEnv: PASSWORD_ENV }
	};
}

function parsePort(value: string): number {
	const n = Number(value);
	if (!Number.isInteger(n) || n < 1 || n > 65535) {
		throw new InvalidArgumentError('Port must be a whole number from 1 to 65535.');
	}
	return n;
}

export function parseStore(value: string): Store {
	if ((STORES as readonly string[]).includes(value)) return value as Store;
	throw new InvalidArgumentError(`The store must be one of ${STORES.join(', ')}.`);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

function launchDetached(
	entry: string,
	args: string[],
	env: NodeJS.ProcessEnv,
	log: string
): number {
	const fd = openSync(log, 'a', 0o600);
	try {
		const child = spawn(process.execPath, [entry, ...args], {
			cwd: path.dirname(log),
			env,
			detached: true,
			stdio: ['ignore', fd, fd]
		});
		child.unref();
		if (!child.pid) throw new Error('the gateway process did not start');
		return child.pid;
	} finally {
		closeSync(fd);
	}
}

export function gatewayCommand(over: Partial<GatewayCliDeps> = {}): Command {
	const deps: GatewayCliDeps = {
		env: process.env,
		keychain: process.platform === 'darwin' ? macKeychain(KEYCHAIN_SERVICE) : null,
		settings: (configDir) =>
			new CloudSettings(
				cloudDir(configDir ? path.resolve(configDir) : defaultConfigDir(process.env)),
				cloudKeychain()
			),
		entry: defaultEntry(),
		launch: launchDetached,
		alive: processAlive,
		fetch,
		log: (line) => console.log(line),
		error: (line) => console.error(line),
		...over
	};
	const dir = () => gatewayDir(deps.env);
	const files = () => ({
		config: path.join(dir(), 'gateway.json'),
		pid: path.join(dir(), 'gateway.pid'),
		log: path.join(dir(), 'gateway.log'),
		password: path.join(dir(), PASSWORD_FILE)
	});
	/** The Keychain account of this directory's owner (security's line mode takes no spaces). */
	const account = () => `owner-${createHash('sha256').update(dir()).digest('hex').slice(0, 16)}`;
	const fail = (line: string) => {
		deps.error(`wheelhouse: ${line}`);
		process.exitCode = 1;
	};

	/** The record of the gateway `start` ran, while that process is alive; a stale one is removed. */
	const running = async (): Promise<PidRecord | null> => {
		let r: PidRecord;
		try {
			r = JSON.parse(await readFile(files().pid, 'utf8')) as PidRecord;
		} catch {
			return null;
		}
		if (typeof r.pid !== 'number' || !deps.alive(r.pid)) {
			await rm(files().pid, { force: true });
			return null;
		}
		return r;
	};

	const healthy = async (url: string) => {
		try {
			const res = await deps.fetch(new URL('/healthz', url), {
				signal: AbortSignal.timeout(2000)
			});
			return res.ok;
		} catch {
			return false;
		}
	};

	/** The owner's password, made once and kept (never in the config file). */
	const password = async (create: boolean): Promise<string | null> => {
		if (deps.keychain) {
			const kept = await deps.keychain.get(account());
			if (kept || !create) return kept;
			const made = randomBytes(18).toString('base64url');
			await deps.keychain.set(account(), made);
			return made;
		}
		const file = files().password;
		try {
			return (await readFile(file, 'utf8')).trim();
		} catch {
			if (!create) return null;
		}
		const made = randomBytes(18).toString('base64url');
		await writeFile(file, `${made}\n`, { mode: 0o600 });
		return made;
	};

	const tail = async (lines: number) => {
		try {
			return (await readFile(files().log, 'utf8')).trimEnd().split('\n').slice(-lines);
		} catch {
			return [];
		}
	};

	const cmd = new Command('gateway')
		.description(
			'Run a Wheelhouse gateway on this computer (sign-in, pairing and the relay Fleetyard runs), for remote access and fleets without an account anywhere.'
		)
		.option(
			'--config-dir <dir>',
			'the Wheelhouse config directory, where Fleet → Remotes keeps its gateways (default: $WHEELHOUSE_CONFIG_DIR, else $XDG_CONFIG_HOME/wheelhouse, else ~/.config/wheelhouse)'
		);

	cmd
		.command('start')
		.description(
			`Start the gateway in the background on ${originFor(DEFAULT_PORT)} and save it on Fleet → Remotes as "${GATEWAY_NAME}".`
		)
		.option('--port <n>', 'the port it listens on, on 127.0.0.1', parsePort)
		.addOption(
			new Option(
				'--store <kind>',
				'where it keeps accounts, passkeys and pairings: sqlite (built into Node 22.13 and later), postgres (an existing database at $DATABASE_URL) or pglite (Postgres in-process, only if you install @electric-sql/pglite yourself) (default: $WHEELHOUSE_GATEWAY_STORE, else what it used before, else sqlite)'
			).argParser(parseStore)
		)
		.option(
			'--use',
			`also switch this Wheelhouse to it (Fleet → Remotes) instead of only saving it`
		)
		.action(async (opts: { port?: number; store?: Store; use?: boolean }, c: Command) => {
			const f = files();
			const already = await running();
			if (already) {
				deps.log(`The gateway is already running at ${already.url} (pid ${already.pid}).`);
				return;
			}
			if (!existsSync(deps.entry)) {
				fail(
					`the gateway is not built (${deps.entry} is missing). In a checkout, run npm run build -w packages/gateway.`
				);
				return;
			}
			await mkdir(dir(), { recursive: true, mode: 0o700 });
			await chmod(dir(), 0o700);
			let before: Partial<GatewayFile> = {};
			try {
				before = JSON.parse(await readFile(f.config, 'utf8')) as GatewayFile;
			} catch {
				// First start.
			}
			const envStore = deps.env.WHEELHOUSE_GATEWAY_STORE;
			let store: Store;
			try {
				store =
					opts.store ?? (envStore ? parseStore(envStore) : (before.storage?.kind ?? 'sqlite'));
			} catch (e) {
				fail(`WHEELHOUSE_GATEWAY_STORE: ${(e as Error).message}`);
				return;
			}
			if (store === 'postgres' && !deps.env.DATABASE_URL) {
				fail('--store postgres reads the database from $DATABASE_URL, which is not set.');
				return;
			}
			const port = opts.port ?? before.listen?.port ?? DEFAULT_PORT;
			const username = before.auth?.username ?? (userInfo().username || 'owner');
			const file = gatewayFile({ port, store, username });
			await writeFile(f.config, `${JSON.stringify(file, null, '\t')}\n`, { mode: 0o600 });
			let secret: string;
			try {
				secret = (await password(true))!;
			} catch (e) {
				fail(`could not keep the owner's password: ${(e as Error).message}`);
				return;
			}
			const url = file.publicUrl;
			const pid = deps.launch(
				deps.entry,
				['start', '--config', f.config],
				{ ...deps.env, [PASSWORD_ENV]: secret },
				f.log
			);
			const record: PidRecord = {
				pid,
				url,
				entry: deps.entry,
				startedAt: new Date().toISOString()
			};
			await writeFile(f.pid, `${JSON.stringify(record)}\n`, { mode: 0o600 });
			const until = Date.now() + READY_MS;
			let up = false;
			while (Date.now() < until && deps.alive(pid)) {
				if ((up = await healthy(url))) break;
				await sleep(250);
			}
			if (!up) {
				fail(`the gateway did not start. The end of ${f.log}:`);
				for (const line of await tail(15)) deps.error(`  ${line}`);
				if (deps.alive(pid)) process.kill(pid, 'SIGTERM');
				await rm(f.pid, { force: true });
				return;
			}
			deps.log(`The gateway is running at ${url} (pid ${pid}), keeping its data in ${store}.`);
			deps.log(
				`Sign in at ${url}/auth/local as ${username}; \`wheelhouse gateway password\` shows the password.`
			);
			const settings = deps.settings(c.optsWithGlobals().configDir as string | undefined);
			const saved = await addGateway(settings, { name: GATEWAY_NAME, gateway: url });
			if (!saved.ok && saved.status !== 409) {
				deps.log(`It could not be saved on Fleet → Remotes: ${saved.error}`);
				return;
			}
			if (opts.use) {
				const { settings: s } = await settings.read();
				const entry = s.gateways.find((g) => (g.id === s.activeId ? s.gateway : g.gateway) === url);
				const switched = entry ? await switchGateway(settings, entry.id) : null;
				if (switched?.ok)
					deps.log(
						`This Wheelhouse now uses it. ${switched.needsJoin ? 'Join on Fleet → Remotes (or `wheelhouse remote connect`) to pair.' : ''}`.trim()
					);
				else deps.log(`It is saved on Fleet → Remotes as "${GATEWAY_NAME}"; switch to it there.`);
			} else {
				deps.log(
					`It is saved on Fleet → Remotes as "${GATEWAY_NAME}": switch to it there, then Join to pair this computer.`
				);
			}
		});

	cmd
		.command('status')
		.description('Whether the gateway `start` ran is up, and where its files are.')
		.action(async () => {
			const r = await running();
			if (!r) {
				deps.log(`The gateway is not running. Its files are in ${dir()}.`);
				return;
			}
			let store = 'unknown';
			try {
				store = (JSON.parse(await readFile(files().config, 'utf8')) as GatewayFile).storage.kind;
			} catch {
				// Reported as unknown.
			}
			const ok = await healthy(r.url);
			deps.log(`The gateway is running at ${r.url} (pid ${r.pid}, since ${r.startedAt}).`);
			deps.log(`Health: ${ok ? 'ok' : 'not answering'}. Store: ${store}.`);
			deps.log(`Files: ${dir()} (log: ${files().log}).`);
			if (!ok) process.exitCode = 1;
		});

	cmd
		.command('stop')
		.description('Stop the gateway `start` ran (only that process).')
		.action(async () => {
			const r = await running();
			if (!r) {
				deps.log('The gateway is not running.');
				return;
			}
			process.kill(r.pid, 'SIGTERM');
			const until = Date.now() + STOP_MS;
			while (Date.now() < until && deps.alive(r.pid)) await sleep(100);
			if (deps.alive(r.pid)) {
				fail(`the gateway (pid ${r.pid}) did not stop within ${STOP_MS / 1000} seconds.`);
				return;
			}
			await rm(files().pid, { force: true });
			deps.log(`Stopped the gateway (pid ${r.pid}).`);
		});

	cmd
		.command('logs')
		.description("The end of the gateway's log.")
		.option('-n, --lines <n>', 'how many lines', (v) => parsePort(v), 50)
		.action(async (opts: { lines: number }) => {
			const lines = await tail(opts.lines);
			if (!lines.length) deps.log(`No log yet (${files().log}).`);
			for (const line of lines) deps.log(line);
		});

	cmd
		.command('password')
		.description("Show the local owner's password, for signing in to the gateway.")
		.action(async () => {
			const kept = await password(false);
			if (!kept) {
				fail('there is no password yet: `wheelhouse gateway start` makes one.');
				return;
			}
			deps.log(kept);
		});

	return cmd;
}
