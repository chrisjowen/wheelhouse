import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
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
	gatewayFile,
	parseGatewaySettings,
	type GatewayCliDeps
} from './gateway';

/** `wheelhouse gateway` against a temporary directory, with a stand-in gateway answering /healthz. */

let dir: string;
let out: string[];
let health: Server;
let port: number;
let launched: { args: string[]; env: NodeJS.ProcessEnv }[];

beforeEach(async () => {
	resolveLocalhostNames();
	dir = mkdtempSync(path.join(tmpdir(), 'wh-gateway-cli-'));
	writeFileSync(path.join(dir, 'cli.js'), '');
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
const settings = () => new CloudSettings(cloudDir(configDir()));
/** gateway.yaml, as the captain would write it. */
const configure = (text: string) => {
	mkdirSync(configDir(), { recursive: true });
	writeFileSync(path.join(configDir(), 'gateway.yaml'), text);
};

async function run(args: string[], over: Partial<GatewayCliDeps> = {}) {
	const cmd = gatewayCommand({
		env: { WHEELHOUSE_GATEWAY_DIR: path.join(dir, 'gw') },
		keychain: null,
		settings,
		entry: path.join(dir, 'cli.js'),
		launch: (_entry, a, env) => {
			launched.push({ args: a, env });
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
			store: { kind: 'sqlite', urlEnv: 'DATABASE_URL' }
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
			['- a list', 'mapping']
		])
			expect(() => parseGatewaySettings(text), text).toThrow(why);
	});
});

describe('gatewayFile', () => {
	it('runs loopback only at cloud.localhost, one local owner, the store chosen', () => {
		const f = gatewayFile({
			settings: { port: 8787, store: { kind: 'sqlite', urlEnv: 'DATABASE_URL' } },
			username: 'ada'
		});
		expect(f).toMatchObject({
			version: 1,
			publicUrl: 'http://cloud.localhost:8787',
			relayDomain: 'cloud.localhost',
			listen: { host: '127.0.0.1', port: 8787 },
			storage: { kind: 'sqlite' },
			modules: ['remote-access'],
			auth: { provider: 'local', username: 'ada', passwordEnv: 'WHC_LOCAL_PASSWORD' }
		});
		expect(
			gatewayFile({
				settings: { port: 1, store: { kind: 'postgres', urlEnv: 'GATEWAY_DB' } },
				username: 'a'
			}).storage
		).toEqual({ kind: 'postgres', databaseUrlEnv: 'GATEWAY_DB' });
	});
});

describe('wheelhouse gateway start', () => {
	it('writes gateway.yaml the first time, at its defaults', async () => {
		// Its default port is 8787, where nothing need answer here: a stand-in says it is up.
		await run(['start'], { fetch: async () => new Response('ok') });
		expect(readFileSync(path.join(configDir(), 'gateway.yaml'), 'utf8')).toBe(DEFAULT_CONFIG);
		expect(out.join('\n')).toContain('gateway.yaml');
	});

	it('writes the config without the password, passes it in the environment, and saves the gateway', async () => {
		configure(`port: ${port}\nstore:\n  kind: pglite\n`);
		await run(['start']);
		expect(process.exitCode).toBeUndefined();
		const gw = path.join(dir, 'gw');
		const config = readFileSync(path.join(gw, 'gateway.json'), 'utf8');
		const password = readFileSync(path.join(gw, 'owner-password'), 'utf8').trim();
		expect(password.length).toBeGreaterThanOrEqual(12);
		expect(config).not.toContain(password);
		expect(statSync(path.join(gw, 'owner-password')).mode & 0o077).toBe(0);
		expect(launched).toHaveLength(1);
		expect(launched[0]!.args).toEqual(['start', '--config', path.join(gw, 'gateway.json')]);
		expect(launched[0]!.env.WHC_LOCAL_PASSWORD).toBe(password);
		const { settings: s } = await settings().read();
		expect(s.gateways.find((g) => g.name === 'This computer')?.gateway).toBe(
			`http://cloud.localhost:${port}`
		);
		expect(out.join('\n')).toContain(`running at http://cloud.localhost:${port}`);

		// Again: it is running, so nothing new starts; the password stays the same.
		await run(['start']);
		expect(launched).toHaveLength(1);
		expect(out.at(-1)).toContain('already running');
		await run(['password']);
		expect(out.at(-1)).toBe(password);
	});

	it('--use switches this Wheelhouse to it', async () => {
		configure(`port: ${port}\n`);
		await run(['start', '--use']);
		const { settings: s } = await settings().read();
		expect(s.gateway).toBe(`http://cloud.localhost:${port}`);
		expect(s.profileName).toBe('This computer');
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

	it('passes postgres its URL through the environment only', async () => {
		configure(`port: ${port}\nstore:\n  kind: postgres\n  urlEnv: GATEWAY_DB\n`);
		const url = 'postgres://gw:secret@127.0.0.1:5432/gw';
		await run(['start'], {
			env: { WHEELHOUSE_GATEWAY_DIR: path.join(dir, 'gw'), GATEWAY_DB: url }
		});
		expect(launched[0]!.env.GATEWAY_DB).toBe(url);
		expect(readFileSync(path.join(dir, 'gw', 'gateway.json'), 'utf8')).not.toContain('secret');
	});

	it('says why when the gateway is not built', async () => {
		await run(['start'], { entry: path.join(dir, 'missing.js') });
		expect(process.exitCode).toBe(1);
		expect(out.join('\n')).toContain('not built');
	});
});

describe('wheelhouse gateway status', () => {
	it('says when it is not running', async () => {
		await run(['status']);
		expect(out.join('\n')).toContain('not running');
	});
});
