import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, existsSync, openSync } from 'node:fs';
import { chmod, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command, InvalidArgumentError } from 'commander';
import { parse } from 'yaml';
import { addGateway, switchGateway } from '../src/lib/server/cloud/gateways';
import { cloudKeychain } from '../src/lib/server/cloud/local';
import { cloudDir, CloudSettings } from '../src/lib/server/cloud/settings';
import { defaultConfigDir } from '../src/lib/server/plugins/config';

/**
 * `wheelhouse gateway …`: run a Wheelhouse gateway on this computer, the same
 * gateway Fleetyard runs (packages/gateway), for trying remote access and
 * fleets without an account anywhere. `start` runs it in the background on
 * http://cloud.localhost:<port>, listening on 127.0.0.1 only (machines open at
 * <label>.cloud.localhost, which browsers resolve to this computer
 * themselves), and saves it on Fleet → Remotes as "This computer". People sign
 * in with an email and a password, then a passkey; mail is not sent but shown
 * on the gateway's own outbox page (/dev/mail). The first account comes from
 * an admin invite `start` prints. `status`, `stop` and `logs` look after the
 * process `start` ran.
 *
 * Its settings are the captain's, in gateway.yaml in the Wheelhouse config
 * directory (CONFIG_FILE; `start` writes a commented default the first time):
 * its port, its store (SQLite by default, an existing Postgres whose URL
 * comes from the environment, never the file, or PGlite), whether passkeys
 * are required (the default) or optional, and how its fleets run: Fleetyard
 * v1's console, where a fleet's notification rules are, and a capture host for
 * the fleets' event sources (both on by default). What it keeps lives
 * in one directory (~/.wheelhouse/gateway, or $WHEELHOUSE_GATEWAY_DIR):
 * gateway.pid, gateway.log, the store's data, and the key it seals event
 * sources' secrets with (hooks-seal.key).
 */

export const STORES = ['sqlite', 'postgres', 'pglite'] as const;
export type Store = (typeof STORES)[number];
export const PASSKEYS = ['required', 'optional'] as const;
export type Passkeys = (typeof PASSKEYS)[number];
export const CONSOLES = ['v1', 'classic'] as const;
export type Console = (typeof CONSOLES)[number];

export const DEFAULT_PORT = 8787;
export const CONFIG_FILE = 'gateway.yaml';
export const GATEWAY_NAME = 'This computer';
const READY_MS = 60_000;
const STOP_MS = 10_000;

/** What gateway.yaml says. */
export interface GatewaySettings {
	port: number;
	store: { kind: Store; urlEnv: string };
	auth: { passkeys: Passkeys };
	fleets: { console: Console; events: boolean };
}

/** The capture host a fleet's event sources post to, beside the gateway's own host. */
export const HOOKS_HOST = 'hooks.cloud.localhost';
/** The file in the gateway's directory holding the key it seals event sources' secrets with. */
export const SEAL_KEY_FILE = 'hooks-seal.key';

/** The gateway.yaml `start` writes the first time: every setting, at its default, with what it does. */
export const DEFAULT_CONFIG = `# The gateway \`wheelhouse gateway start\` runs on this computer (docs/gateway.md).
# After a change, run \`wheelhouse gateway stop\` and \`wheelhouse gateway start\`.

# The port it listens on, on 127.0.0.1 only. Browsers reach it at http://cloud.localhost:<port>.
port: ${DEFAULT_PORT}

# Where it keeps accounts, passkeys, pairings and fleets.
store:
  # sqlite:   a file in its directory (~/.wheelhouse/gateway); built into Node 22.16 and later.
  # postgres: an existing database. Its connection URL is read from the environment variable
  #           named by urlEnv, never from this file. To keep it in the vault instead:
  #             wh-vault run --only DATABASE_URL -- wheelhouse gateway start
  # pglite:   Postgres in-process, only once you install @electric-sql/pglite yourself.
  kind: sqlite
  # urlEnv: DATABASE_URL

# How people confirm what they do to a machine: approving a computer, opening remote access,
# launching a machine and the rest.
auth:
  # required: a passkey confirms each, from the first account on.
  # optional: signing in within the last 15 minutes (email and password, or a mailed link)
  #           confirms each too, and an account can be made without a passkey. Weaker: a stolen
  #           sign-in session can approve computers and remote access. Passkeys still work when
  #           someone has one, and a machine paired with one still checks every session itself.
  passkeys: required

# How its fleets run.
fleets:
  # v1:      Fleetyard v1's console (Account, Fleets and Admin), where a fleet's notification
  #          rules and event sources are set.
  # classic: the console as it was, without them.
  console: v1
  # on:  a capture host, http://hooks.cloud.localhost:<port>, that a fleet's event sources
  #      (GitHub, Custom) post their events to. Their secrets are sealed with a key the
  #      gateway makes once and keeps in its directory (hooks-seal.key).
  # off: no events come in.
  events: on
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
	const auth = doc.auth ?? {};
	if (!isRecord(auth)) throw new Error('auth must be a mapping, with passkeys');
	const passkeys = auth.passkeys ?? 'required';
	if (typeof passkeys !== 'string' || !(PASSKEYS as readonly string[]).includes(passkeys))
		throw new Error(`auth.passkeys must be one of ${PASSKEYS.join(', ')}`);
	const fleets = doc.fleets ?? {};
	if (!isRecord(fleets)) throw new Error('fleets must be a mapping, with console and events');
	const consoleMode = fleets.console ?? 'v1';
	if (typeof consoleMode !== 'string' || !(CONSOLES as readonly string[]).includes(consoleMode))
		throw new Error(`fleets.console must be one of ${CONSOLES.join(', ')}`);
	const events = fleets.events ?? true;
	const on =
		events === true || events === 'on' ? true : events === false || events === 'off' ? false : null;
	if (on === null) throw new Error('fleets.events must be on or off');
	return {
		port,
		store: { kind: kind as Store, urlEnv },
		auth: { passkeys: passkeys as Passkeys },
		fleets: { console: consoleMode as Console, events: on }
	};
}

export const originFor = (port: number) => `http://cloud.localhost:${port}`;

/**
 * The gateway's environment (packages/gateway/src/config.ts) for these settings:
 * self-hosted on loopback, email sign-in with its mail on the outbox page,
 * accounts by invite only, a first admin invite while it has no one, the
 * store, whether passkeys are required, its console, and its capture host
 * with the key `sealKey` that seals sources' secrets (when events are on).
 * Undefined values are removed from the environment it inherits, so a
 * DATABASE_URL of the captain's own never picks its store.
 */
export function gatewayEnv(
	s: GatewaySettings,
	dir: string,
	env: NodeJS.ProcessEnv,
	sealKey?: string
): Record<string, string | undefined> {
	const store: Record<string, string | undefined> =
		s.store.kind === 'postgres'
			? { DATABASE_URL: env[s.store.urlEnv], WHC_PGLITE_DIR: undefined, WHC_SQLITE_FILE: undefined }
			: s.store.kind === 'pglite'
				? {
						DATABASE_URL: undefined,
						WHC_PGLITE_DIR: path.join(dir, 'data', 'pglite'),
						WHC_SQLITE_FILE: undefined
					}
				: {
						DATABASE_URL: undefined,
						WHC_PGLITE_DIR: undefined,
						WHC_SQLITE_FILE: path.join(dir, 'data', 'gateway.sqlite')
					};
	return {
		WHC_DEPLOYMENT_MODE: 'self-hosted',
		WHC_PUBLIC_URL: originFor(s.port),
		WHC_RELAY_DOMAIN: 'cloud.localhost',
		PORT: String(s.port),
		WHC_LISTEN_HOST: '127.0.0.1',
		WHC_PASSWORD_SIGNIN: '1',
		WHC_MAIL: 'log',
		WHC_SIGNUP: 'invite',
		WHC_DEV_INVITE: '1',
		WHC_PASSKEYS: s.auth.passkeys,
		WHC_CONSOLE: s.fleets.console,
		WHC_HOOKS_HOST: s.fleets.events && sealKey ? HOOKS_HOST : undefined,
		WHC_HOOKS_SEAL_KEY: s.fleets.events && sealKey ? sealKey : undefined,
		...store
	};
}

/** The key the gateway seals event sources' secrets with: made once, kept 0600 in its directory. */
export async function sealKey(dir: string): Promise<string> {
	const file = path.join(dir, SEAL_KEY_FILE);
	const kept = (await readFile(file, 'utf8').catch(() => '')).trim();
	if (kept.length >= 32) return kept;
	const key = randomBytes(36).toString('base64url');
	await writeFile(file, `${key}\n`, { mode: 0o600 });
	return key;
}

interface PidRecord {
	pid: number;
	url: string;
	entry: string;
	startedAt: string;
}

export interface GatewayCliDeps {
	env: NodeJS.ProcessEnv;
	/** The cloud settings Fleet → Remotes reads in a config directory, for saving the gateway there. */
	settings: (configDir: string) => CloudSettings;
	/** The built gateway's entry point. */
	entry: string;
	/** Starts the gateway detached, its output appended to `log`; returns its pid. */
	launch: (entry: string, env: NodeJS.ProcessEnv, log: string) => number;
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
		'main.js'
	);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function processAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === 'EPERM';
	}
}

function launchDetached(entry: string, env: NodeJS.ProcessEnv, log: string): number {
	const fd = openSync(log, 'a', 0o600);
	try {
		const child = spawn(process.execPath, [entry], {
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

/** The last first-admin invite the gateway printed in `log` since `from` (a byte offset). */
export function inviteIn(log: string, from = 0): string | null {
	const found = [...log.slice(from).matchAll(/dev admin invite: (\S+)/g)];
	return found.at(-1)?.[1] ?? null;
}

export function gatewayCommand(over: Partial<GatewayCliDeps> = {}): Command {
	const deps: GatewayCliDeps = {
		env: process.env,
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
		pid: path.join(dir(), 'gateway.pid'),
		log: path.join(dir(), 'gateway.log')
	});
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

	const readLog = async () => {
		try {
			return await readFile(files().log, 'utf8');
		} catch {
			return '';
		}
	};
	const tail = async (lines: number) => (await readLog()).trimEnd().split('\n').slice(-lines);

	/** gateway.yaml, written at its defaults the first time; null (with why) when it cannot be used. */
	const readSettings = async (c: Command, write: boolean): Promise<GatewaySettings | null> => {
		const file = path.join(configDir(c), CONFIG_FILE);
		if (write && !existsSync(file)) {
			await mkdir(path.dirname(file), { recursive: true });
			await writeFile(file, DEFAULT_CONFIG, { mode: 0o600, flag: 'wx' }).catch(() => {});
			deps.log(`Wrote its settings, at their defaults, to ${file}.`);
		}
		try {
			return parseGatewaySettings(await readFile(file, 'utf8'));
		} catch (e) {
			if (!write && (e as NodeJS.ErrnoException).code === 'ENOENT') return parseGatewaySettings('');
			fail(`${file}: ${(e as Error).message}.`);
			return null;
		}
	};

	const cmd = new Command('gateway')
		.description(
			'Run a Wheelhouse gateway on this computer (sign-in, pairing, the relay and fleets, as Fleetyard runs them), with no account anywhere.'
		)
		.option(
			'--config-dir <dir>',
			`the Wheelhouse config directory, where ${CONFIG_FILE} and Fleet → Remotes' gateways are (default: $WHEELHOUSE_CONFIG_DIR, else $XDG_CONFIG_HOME/wheelhouse, else ~/.config/wheelhouse)`
		);

	cmd
		.command('start')
		.description(
			`Start the gateway in the background, as ${CONFIG_FILE} sets it (on ${originFor(DEFAULT_PORT)} by default), and save it on Fleet → Remotes as "${GATEWAY_NAME}".`
		)
		.option(
			'--use',
			'also switch this Wheelhouse to it (Fleet → Remotes) instead of only saving it'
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
			const settings = await readSettings(c, true);
			if (!settings) return;
			const store = settings.store.kind;
			if (store === 'postgres' && !deps.env[settings.store.urlEnv]) {
				fail(
					`the store is postgres, which reads its connection URL from $${settings.store.urlEnv}; it is not set.`
				);
				return;
			}
			await mkdir(dir(), { recursive: true, mode: 0o700 });
			await chmod(dir(), 0o700);
			const env: NodeJS.ProcessEnv = { ...deps.env };
			const seal = settings.fleets.events ? await sealKey(dir()) : undefined;
			for (const [k, v] of Object.entries(gatewayEnv(settings, dir(), deps.env, seal))) {
				if (v === undefined) delete env[k];
				else env[k] = v;
			}
			const url = originFor(settings.port);
			const logFrom = (await readLog()).length;
			const pid = deps.launch(deps.entry, env, f.log);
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
			deps.log(`The gateway is running at ${url} (pid ${pid}), its store ${store}.`);
			if (settings.auth.passkeys === 'optional')
				deps.log(
					'Passkeys are optional (auth.passkeys): signing in within the last 15 minutes approves computers and remote access too, so a stolen sign-in session can as well.'
				);
			// The invite comes a moment after the listener: give it that moment.
			let invite: string | null = null;
			for (let i = 0; i < 20 && !(invite = inviteIn(await readLog(), logFrom)); i++)
				await sleep(100);
			if (invite) {
				deps.log(`Make the first account, its admin, with this invite: ${invite}`);
				deps.log(
					`It asks for an email and a password; the confirmation mail is not sent but shown at ${url}/dev/mail.`
				);
			} else {
				deps.log(`Sign in at ${url}. Mail it would send is shown at ${url}/dev/mail.`);
			}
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
		.action(async (_opts: unknown, c: Command) => {
			const r = await running();
			if (!r) {
				deps.log(`The gateway is not running. Its files are in ${dir()}.`);
				return;
			}
			const settings = await readSettings(c, false);
			const ok = await healthy(r.url);
			deps.log(`The gateway is running at ${r.url} (pid ${r.pid}, since ${r.startedAt}).`);
			deps.log(
				`Health: ${ok ? 'ok' : 'not answering'}. Store: ${settings?.store.kind ?? 'unknown'}. Passkeys: ${settings?.auth.passkeys ?? 'unknown'}.`
			);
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
			const lines = (await readLog()) ? await tail(opts.lines) : [];
			if (!lines.length) deps.log(`No log yet (${files().log}).`);
			for (const line of lines) deps.log(line);
		});

	return cmd;
}
