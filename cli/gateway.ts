import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, openSync, closeSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import { parse } from 'yaml';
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
 * What it runs with is the captain's to set, in gateway.yaml in the Wheelhouse
 * config directory (CONFIG_FILE; `start` writes a commented default the first
 * time): its port, and its store (SQLite by default, an existing Postgres
 * whose URL comes from the environment, or PGlite). What it keeps lives in
 * one directory (~/.wheelhouse/gateway, or $WHEELHOUSE_GATEWAY_DIR):
 * gateway.json (the gateway's own config, made from gateway.yaml, no secrets
 * in it), gateway.pid, gateway.log and the store's data. The owner's
 * password is kept in the Keychain on a Mac (service `wheelhouse-gateway`, one
 * account per directory), elsewhere in a file only you can read, and reaches
 * the gateway only through its environment.
 */

export const STORES = ['sqlite', 'postgres', 'pglite'] as const;
export type Store = (typeof STORES)[number];

export const DEFAULT_PORT = 8787;
export const CONFIG_FILE = 'gateway.yaml';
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
	/** The cloud settings Fleet → Remotes reads in a config directory, for saving the gateway there. */
	settings: (configDir: string) => CloudSettings;
	/** The built gateway's command-line entry point. */
	entry: string;
	/** Starts the gateway detached, its output appended to `log`; returns its pid. */
	launch: (entry: string, args: string[], env: NodeJS.ProcessEnv, log: string) => number;
	alive: (pid: number) => boolean;
	fetch: typeof fetch;
	log: (line: string) => void;
	error: (line: string) => void;
}

/** What gateway.yaml says. */
export interface GatewaySettings {
	port: number;
	store: { kind: Store; urlEnv: string };
}

/** The gateway.yaml `start` writes the first time: every setting, at its default, with what it does. */
export const DEFAULT_CONFIG = `# The gateway \`wheelhouse gateway start\` runs on this computer (docs/gateway.md).
# After a change, run \`wheelhouse gateway stop\` and \`wheelhouse gateway start\`.

# The port it listens on, on 127.0.0.1 only. Browsers reach it at http://cloud.localhost:<port>.
port: ${DEFAULT_PORT}

# Where it keeps accounts, passkeys, pairings and fleets.
store:
  # sqlite:   a file in its directory (~/.wheelhouse/gateway); built into Node 22.13 and later.
  # postgres: an existing database. Its connection URL is read from the environment variable
  #           named by urlEnv, never from this file. To keep it in the vault instead:
  #             wh-vault run --only DATABASE_URL -- wheelhouse gateway start
  # pglite:   Postgres in-process, only once you install @electric-sql/pglite yourself.
  kind: sqlite
  # urlEnv: DATABASE_URL
`;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/** gateway.yaml's settings, or why they cannot be used (thrown). */
export function parseGatewaySettings(text: string): GatewaySettings {
	const doc: unknown = parse(text) ?? {};
	if (!isRecord(doc)) throw new Error('it must be a YAML mapping');
	const port = doc.port ?? DEFAULT_PORT;
	if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535)
		throw new Error('port must be a whole number from 1 to 65535');
	const store = doc.store ?? {};
	if (!isRecord(store)) throw new Error('store must be a mapping, with kind');
	const kind = store.kind ?? 'sqlite';
	if (typeof kind !== 'string' || !(STORES as readonly string[]).includes(kind))
		throw new Error(`store.kind must be one of ${STORES.join(', ')}`);
	if ('url' in store)
		throw new Error(
			'store.url is not read: a connection URL holds a password, so put it in an environment variable and name that in store.urlEnv'
		);
	const urlEnv = store.urlEnv ?? 'DATABASE_URL';
	if (typeof urlEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(urlEnv))
		throw new Error('store.urlEnv must be an environment variable name');
	return { port, store: { kind: kind as Store, urlEnv } };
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
export function gatewayFile(opts: { settings: GatewaySettings; username: string }): GatewayFile {
	const { port, store } = opts.settings;
	const storage: GatewayFile['storage'] =
		store.kind === 'postgres'
			? { kind: 'postgres', databaseUrlEnv: store.urlEnv }
			: {
					kind: store.kind,
					directory: store.kind === 'sqlite' ? 'data/gateway.sqlite' : 'data/pglite'
				};
	return {
		version: 1,
		publicUrl: originFor(port),
		relayDomain: 'cloud.localhost',
		listen: { host: '127.0.0.1', port },
		storage,
		modules: ['remote-access'],
		auth: { provider: 'local', username: opts.username, passwordEnv: PASSWORD_ENV }
	};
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
		settings: (configDir) => new CloudSettings(cloudDir(configDir), cloudKeychain()),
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
	const configDir = (c: Command) => {
		const d = c.optsWithGlobals().configDir as string | undefined;
		return d ? path.resolve(d) : defaultConfigDir(deps.env);
	};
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
		.option(
			'--use',
			`also switch this Wheelhouse to it (Fleet → Remotes) instead of only saving it`
		)
		.action(async (opts: { use?: boolean }, c: Command) => {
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
			const yamlFile = path.join(configDir(c), CONFIG_FILE);
			if (!existsSync(yamlFile)) {
				await mkdir(path.dirname(yamlFile), { recursive: true });
				await writeFile(yamlFile, DEFAULT_CONFIG, { mode: 0o600, flag: 'wx' }).catch(() => {});
				deps.log(`Wrote its settings, at their defaults, to ${yamlFile}.`);
			}
			let settings: GatewaySettings;
			try {
				settings = parseGatewaySettings(await readFile(yamlFile, 'utf8'));
			} catch (e) {
				fail(`${yamlFile}: ${(e as Error).message}.`);
				return;
			}
			const store = settings.store.kind;
			if (store === 'postgres' && !deps.env[settings.store.urlEnv]) {
				fail(
					`the store is postgres, which reads its connection URL from $${settings.store.urlEnv}; it is not set.`
				);
				return;
			}
			let before: Partial<GatewayFile> = {};
			try {
				before = JSON.parse(await readFile(f.config, 'utf8')) as GatewayFile;
			} catch {
				// First start.
			}
			const username = before.auth?.username ?? (userInfo().username || 'owner');
			const file = gatewayFile({ settings, username });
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
			const cloud = deps.settings(configDir(c));
			const saved = await addGateway(cloud, { name: GATEWAY_NAME, gateway: url });
			if (!saved.ok && saved.status !== 409) {
				deps.log(`It could not be saved on Fleet → Remotes: ${saved.error}`);
				return;
			}
			if (opts.use) {
				const { settings: s } = await cloud.read();
				const entry = s.gateways.find((g) => (g.id === s.activeId ? s.gateway : g.gateway) === url);
				const switched = entry ? await switchGateway(cloud, entry.id) : null;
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
		.option(
			'-n, --lines <n>',
			'how many lines',
			(v) => {
				const n = Number(v);
				if (!Number.isInteger(n) || n < 1)
					throw new InvalidArgumentError('A whole number, 1 or more.');
				return n;
			},
			50
		)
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
