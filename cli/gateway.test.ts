import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cloudDir, CloudSettings } from '../src/lib/server/cloud/settings';
import { resolveLocalhostNames } from '../src/lib/server/localhost-names';
import { gatewayCommand, gatewayFile, type GatewayCliDeps } from './gateway';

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

const settings = () => new CloudSettings(cloudDir(path.join(dir, 'config')));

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
	await cmd.parseAsync(args, { from: 'user' });
}

describe('gatewayFile', () => {
	it('runs loopback only at cloud.localhost, one local owner, the store chosen', () => {
		const f = gatewayFile({ port: 8787, store: 'sqlite', username: 'ada' });
		expect(f).toMatchObject({
			version: 1,
			publicUrl: 'http://cloud.localhost:8787',
			relayDomain: 'cloud.localhost',
			listen: { host: '127.0.0.1', port: 8787 },
			storage: { kind: 'sqlite' },
			modules: ['remote-access'],
			auth: { provider: 'local', username: 'ada', passwordEnv: 'WHC_LOCAL_PASSWORD' }
		});
		expect(gatewayFile({ port: 1, store: 'postgres', username: 'a' }).storage).toEqual({
			kind: 'postgres',
			databaseUrlEnv: 'DATABASE_URL'
		});
	});
});

describe('wheelhouse gateway start', () => {
	it('writes the config without the password, passes it in the environment, and saves the gateway', async () => {
		await run(['start', '--port', String(port), '--store', 'pglite']);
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
		await run(['start', '--port', String(port), '--store', 'pglite', '--use']);
		const { settings: s } = await settings().read();
		expect(s.gateway).toBe(`http://cloud.localhost:${port}`);
		expect(s.profileName).toBe('This computer');
	});

	it('refuses postgres without DATABASE_URL, and an unknown store', async () => {
		await run(['start', '--store', 'postgres']);
		expect(process.exitCode).toBe(1);
		expect(out.join('\n')).toContain('DATABASE_URL');
		expect(launched).toHaveLength(0);
		await expect(run(['start', '--store', 'mysql'])).rejects.toThrow();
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
