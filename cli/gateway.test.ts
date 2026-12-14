import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudDir, CloudSettings } from '../src/lib/server/cloud/settings';
import { resolveLocalhostNames } from '../src/lib/server/localhost-names';
import {
	DEFAULT_CONFIG,
	gatewayCommand,
	gatewayEnv,
	inviteIn,
	parseGatewaySettings,
	type GatewayCliDeps
} from './gateway';

/** `wheelhouse gateway` against a temporary directory, with a stand-in gateway answering /healthz. */

let dir: string;
let out: string[];
let health: Server;
let port: number;
let launched: { env: NodeJS.ProcessEnv }[];

beforeEach(async () => {
	resolveLocalhostNames();
	dir = mkdtempSync(path.join(tmpdir(), 'wh-gateway-cli-'));
	writeFileSync(path.join(dir, 'main.js'), '');
	out = [];
	launched = [];
	health = createServer((req, res) => res.writeHead(req.url === '/healthz' ? 200 : 404).end('ok'));
	await new Promise<void>((r) => health.listen(0, '127.0.0.1', r));
	port = (health.address() as AddressInfo).port;
});
afterEach(async () => {
	await new Promise<void>((r) => health.close(() => r()));
	rmSync(dir, { recursive: true, force: true });
	process.exitCode = undefined;
});

const configDir = () => path.join(dir, 'config');
const gwDir = () => path.join(dir, 'gw');
const settings = () => new CloudSettings(cloudDir(configDir()));
/** gateway.yaml, as the captain would write it. */
const configure = (text: string) => {
	mkdirSync(configDir(), { recursive: true });
	writeFileSync(path.join(configDir(), 'gateway.yaml'), text);
};

async function run(args: string[], over: Partial<GatewayCliDeps> = {}) {
	const cmd = gatewayCommand({
		env: { WHEELHOUSE_GATEWAY_DIR: gwDir(), DATABASE_URL: 'postgres://mine@db/x' },
		settings,
		entry: path.join(dir, 'main.js'),
		launch: (_entry, env, log) => {
			launched.push({ env });
			// What the gateway prints on its first start, with no one yet.
			appendFileSync(log, `dev admin invite: ${env.WHC_PUBLIC_URL}/invite/tok${launched.length}\n`);
			return 424242;
		},
		alive: (pid) => pid === 424242,
		log: (l) => out.push(l),
		error: (l) => out.push(l),
		...over
	});
	cmd
		.exitOverride()
		.configureOutput({ writeErr: (s) => out.push(s), writeOut: (s) => out.push(s) });
	await cmd.parseAsync(['--config-dir', configDir(), ...args], { from: 'user' });
}

describe('gateway.yaml', () => {
	it('the default written on first start is every setting at its default', () => {
		expect(parseGatewaySettings(DEFAULT_CONFIG)).toEqual({
			port: 8787,
			store: { kind: 'sqlite', urlEnv: 'DATABASE_URL' },
			auth: { passkeys: 'required' },
			fleets: { console: 'v1', events: true }
		});
		expect(parseGatewaySettings('')).toEqual(parseGatewaySettings(DEFAULT_CONFIG));
	});

	it('refuses what it cannot use, and a connection URL in the file', () => {
		for (const [text, why] of [
			['port: 0', 'port'],
			['port: "8787"', 'port'],
			['store: { kind: mysql }', 'store.kind'],
			['store: { kind: postgres, url: "postgres://u:p@db/x" }', 'environment variable'],
			['store: { kind: postgres, urlEnv: "not a name" }', 'store.urlEnv'],
			['auth: { passkeys: never }', 'auth.passkeys'],
			['auth: optional', 'auth must be a mapping'],
			['fleets: { console: v2 }', 'fleets.console'],
			['fleets: { events: maybe }', 'fleets.events'],
			['- a list', 'mapping']
		])
			expect(() => parseGatewaySettings(text), text).toThrow(why);
	});

	it('makes passkeys optional only when auth.passkeys says so', () => {
		expect(parseGatewaySettings('auth: { passkeys: optional }').auth).toEqual({
			passkeys: 'optional'
		});
		expect(parseGatewaySettings('auth: {}').auth).toEqual({ passkeys: 'required' });
	});

	it('reads the fleets console and events, on or off', () => {
		expect(parseGatewaySettings('fleets: { console: classic, events: off }').fleets).toEqual({
			console: 'classic',
			events: false
		});
		expect(parseGatewaySettings('fleets: { events: false }').fleets.events).toBe(false);
		expect(parseGatewaySettings('fleets: {}').fleets).toEqual({ console: 'v1', events: true });
	});
});

describe('gatewayEnv', () => {
	const env = { DATABASE_URL: 'postgres://mine@db/x', GATEWAY_DB: 'postgres://gw@db/gw' };

	it('runs self-hosted on loopback at cloud.localhost, email sign-in by invite, mail kept local', () => {
		expect(
			gatewayEnv(
				{
					port: 8787,
					store: { kind: 'pglite', urlEnv: 'DATABASE_URL' },
					auth: { passkeys: 'required' },
					fleets: { console: 'v1', events: false }
				},
				'/gw',
				env
			)
		).toEqual({
			WHC_DEPLOYMENT_MODE: 'self-hosted',
			WHC_PUBLIC_URL: 'http://cloud.localhost:8787',
			WHC_RELAY_DOMAIN: 'cloud.localhost',
			PORT: '8787',
			WHC_LISTEN_HOST: '127.0.0.1',
			WHC_PASSWORD_SIGNIN: '1',
			WHC_MAIL: 'log',
			WHC_SIGNUP: 'invite',
			WHC_DEV_INVITE: '1',
			WHC_PASSKEYS: 'required',
			WHC_CONSOLE: 'v1',
			WHC_HOOKS_HOST: undefined,
			WHC_HOOKS_SEAL_KEY: undefined,
			// The captain's own DATABASE_URL never picks the store.
			DATABASE_URL: undefined,
			WHC_PGLITE_DIR: '/gw/data/pglite',
			WHC_SQLITE_FILE: undefined
		});
	});

	it('keeps SQLite in a file in its directory, by default', () => {
		const e = gatewayEnv(parseGatewaySettings(''), '/gw', env);
		expect(e.WHC_SQLITE_FILE).toBe('/gw/data/gateway.sqlite');
		expect(e.DATABASE_URL).toBeUndefined();
		expect(e.WHC_PGLITE_DIR).toBeUndefined();
	});

	it('gives postgres the URL from the variable gateway.yaml names', () => {
		const e = gatewayEnv(
			{
				port: 1,
				store: { kind: 'postgres', urlEnv: 'GATEWAY_DB' },
				auth: { passkeys: 'required' },
				fleets: { console: 'classic', events: true }
			},
			'/gw',
			env
		);
		expect(e.DATABASE_URL).toBe('postgres://gw@db/gw');
		expect(e.WHC_PGLITE_DIR).toBeUndefined();
	});

	it('gives fleets a capture host with the seal key only while events are on', () => {
		const key = 'k'.repeat(48);
		const on = gatewayEnv(parseGatewaySettings(''), '/gw', env, key);
		expect(on.WHC_HOOKS_HOST).toBe('hooks.cloud.localhost');
		expect(on.WHC_HOOKS_SEAL_KEY).toBe(key);
		expect(on.WHC_CONSOLE).toBe('v1');
		const off = gatewayEnv(parseGatewaySettings('fleets: { events: off }'), '/gw', env, key);
		expect(off.WHC_HOOKS_HOST).toBeUndefined();
		expect(off.WHC_HOOKS_SEAL_KEY).toBeUndefined();
	});

	it('passes auth.passkeys on as WHC_PASSKEYS', () => {
		expect(
			gatewayEnv(parseGatewaySettings('auth: { passkeys: optional }'), '/gw', env).WHC_PASSKEYS
		).toBe('optional');
	});
});

describe('wheelhouse gateway start', () => {
	it('writes gateway.yaml the first time, at its defaults', async () => {
		// Its default port is 8787, where nothing need answer here: a stand-in says it is up.
		await run(['start'], { fetch: async () => new Response('ok') });
		expect(readFileSync(path.join(configDir(), 'gateway.yaml'), 'utf8')).toBe(DEFAULT_CONFIG);
		expect(out.join('\n')).toContain('gateway.yaml');
	});

	it('starts it as gateway.yaml says, prints the first admin invite, and saves the gateway', async () => {
		configure(`port: ${port}\nstore:\n  kind: pglite\n`);
		await run(['start']);
		expect(process.exitCode).toBeUndefined();
		expect(launched).toHaveLength(1);
		expect(launched[0]!.env.WHC_PUBLIC_URL).toBe(`http://cloud.localhost:${port}`);
		expect(launched[0]!.env.WHC_PGLITE_DIR).toBe(path.join(gwDir(), 'data', 'pglite'));
		expect(launched[0]!.env.DATABASE_URL).toBeUndefined();
		const said = out.join('\n');
		expect(said).toContain(`running at http://cloud.localhost:${port}`);
		expect(said).toContain(`http://cloud.localhost:${port}/invite/tok1`);
		expect(said).toContain('/dev/mail');
		const { settings: s } = await settings().read();
		expect(s.gateways.find((g) => g.name === 'This computer')?.gateway).toBe(
			`http://cloud.localhost:${port}`
		);

		// Again: it is running, so nothing new starts.
		await run(['start']);
		expect(launched).toHaveLength(1);
		expect(out.at(-1)).toContain('already running');
	});

	it('gives its fleets a capture host, sealing sources with a key it keeps', async () => {
		configure(`port: ${port}\nstore:\n  kind: pglite\n`);
		await run(['start']);
		const env = launched[0]!.env;
		expect(env.WHC_CONSOLE).toBe('v1');
		expect(env.WHC_HOOKS_HOST).toBe('hooks.cloud.localhost');
		const file = path.join(gwDir(), 'hooks-seal.key');
		expect(readFileSync(file, 'utf8').trim()).toBe(env.WHC_HOOKS_SEAL_KEY);
		expect(statSync(file).mode & 0o777).toBe(0o600);
	});

	it('--use switches this Wheelhouse to it', async () => {
		configure(`port: ${port}\nstore:\n  kind: pglite\n`);
		await run(['start', '--use']);
		const { settings: s } = await settings().read();
		expect(s.gateway).toBe(`http://cloud.localhost:${port}`);
		expect(s.profileName).toBe('This computer');
	});

	it('passes postgres its URL through the environment only', async () => {
		configure(`port: ${port}\nstore:\n  kind: postgres\n  urlEnv: GATEWAY_DB\n`);
		const url = 'postgres://gw:secret@127.0.0.1:5432/gw';
		await run(['start'], { env: { WHEELHOUSE_GATEWAY_DIR: gwDir(), GATEWAY_DB: url } });
		expect(launched[0]!.env.DATABASE_URL).toBe(url);
	});

	it('refuses postgres without its URL in the environment, and settings it cannot use', async () => {
		configure('store:\n  kind: postgres\n  urlEnv: GATEWAY_DB\n');
		await run(['start']);
		expect(process.exitCode).toBe(1);
		expect(out.join('\n')).toContain('$GATEWAY_DB');
		configure('store:\n  kind: mysql\n');
		await run(['start']);
		expect(out.at(-1)).toContain('store.kind');
		expect(launched).toHaveLength(0);
	});

	it('says why when the gateway is not built', async () => {
		await run(['start'], { entry: path.join(dir, 'missing.js') });
		expect(process.exitCode).toBe(1);
		expect(out.join('\n')).toContain('not built');
	});
});

describe('inviteIn', () => {
	it('finds the last invite printed after an offset', () => {
		const log = 'dev admin invite: http://a/invite/1\nlater\ndev admin invite: http://a/invite/2\n';
		expect(inviteIn(log)).toBe('http://a/invite/2');
		expect(inviteIn(log, log.length)).toBeNull();
	});
});

describe('wheelhouse gateway status', () => {
	it('says when it is not running', async () => {
		await run(['status']);
		expect(out.join('\n')).toContain('not running');
	});
});
