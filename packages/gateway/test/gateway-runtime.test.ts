import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGatewayRuntime } from '../src/gateway/runtime.js';
import { GatewayModuleRegistry } from '../src/gateway/modules.js';

const runtimes: Awaited<ReturnType<typeof createGatewayRuntime>>[] = [];

afterEach(async () => {
	await Promise.all(runtimes.splice(0).map((runtime) => runtime.close()));
});

function request(origin: string, host: string, path: string, method = 'GET', body?: string): Promise<{ status: number; text: string }> {
	const url = new URL(origin);
	return new Promise((resolve, reject) => {
		const req = http.request(
			{ hostname: url.hostname, port: url.port, path, method, headers: { host, ...(body ? { 'content-type': 'application/json' } : {}) } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on('data', (chunk: Buffer) => chunks.push(chunk));
				res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
			}
		);
		req.on('error', reject);
		if (body) req.write(body);
		req.end();
	});
}

async function runtime(enabledModules: string[]) {
	const gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: 'http://cloud.localhost' }), { enabledModules });
	runtimes.push(gateway);
	const port = await gateway.listen(0, '127.0.0.1');
	return { gateway, origin: `http://127.0.0.1:${port}` };
}

describe('headless Gateway runtime', () => {
	// A disk-backed PGlite's cold boot writes its WASM Postgres files to disk, which can pass 5s
	// (vitest's default) under a loaded CI runner, so this needs the same headroom as the race test below.
	it('creates missing parent directories for nested PGlite storage', { timeout: 30_000 }, async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'gateway-pglite-'));
		try {
			const gateway = await createGatewayRuntime(
				{ ...loadConfig({ WHC_PUBLIC_URL: 'http://cloud.localhost' }), pgliteDir: path.join(root, '.data', 'wheelhouse-gateway') },
				{ enabledModules: [] }
			);
			await gateway.close();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it('serves the connector API and health check without Fleetyard product pages', async () => {
		const { origin } = await runtime(['remote-access']);
		const health = await fetch(`${origin}/healthz`);
		expect(health.status).toBe(200);
		expect(await health.text()).toBe('ok\n');

		const pairing = await request(origin, 'cloud.localhost', '/v1/pair/start', 'POST', JSON.stringify({}));
		expect(pairing.status).toBe(426);

		const productPage = await request(origin, 'cloud.localhost', '/');
		expect(productPage.status).toBe(404);
		expect(productPage.text).toBe('Not found\n');
	});

	it('enforces the configured remote-access module and reports stub modules', async () => {
		const { gateway, origin } = await runtime([]);
		const relay = await request(origin, 'abcdefghijklmnopqrst.cloud.localhost', '/');
		expect(relay.status).toBe(404);
		expect(relay.text).toBe('Remote access module is disabled\n');
		expect(gateway.modules.list()).toEqual([
			{ id: 'remote-access', enabled: false, state: 'ready', description: 'HTTP, WebSocket and bounded stream relay.' },
			{ id: 'second-mate-ssh-tunnel', enabled: false, state: 'stub', description: 'Requires the Fleetyard hosted-machine product adapter to serve SSH routes.' },
			{ id: 'scheduler-event-bridge', enabled: false, state: 'stub', description: 'Reserved module; no Gateway scheduler or event source is installed yet.' },
			{ id: 'crew-dispatcher', enabled: false, state: 'stub', description: 'Reserved module; individual worker placement is not implemented.' }
		]);
	});

	it('refuses /v1/machines once second-mate-ssh-tunnel is disabled, not just the gated dispatch', async () => {
		const { origin } = await runtime([]);
		const machines = await request(origin, 'cloud.localhost', '/v1/machines');
		expect(machines.status).toBe(404);
		expect(machines.text).toBe('Second-mate SSH tunnel module is disabled\n');
	});

	it('rejects unknown configured modules rather than silently enabling them', () => {
		const registry = new GatewayModuleRegistry();
		expect(() => registry.configure(['made-up-module'])).toThrow('Unknown Gateway module: made-up-module');
	});

	it('bootstraps the ACME account key once when two gateways race on the same file, instead of one crashing with EEXIST', { timeout: 60_000 }, async () => {
		const root = await mkdtemp(path.join(os.tmpdir(), 'gateway-acme-key-'));
		try {
			const acmeAccountKeyFile = path.join(root, 'acme-account.pem');
			const config = loadConfig({
				WHC_PUBLIC_URL: 'http://cloud.localhost',
				WHC_ACME_DIRECTORY: 'https://acme.invalid/dir',
				WHC_ACME_ACCOUNT_KEY_FILE: acmeAccountKeyFile,
				WHC_ROUTE53_ZONE_ID: 'Z_TEST'
			});
			// Neither process finds a key file yet: both generate one and race the `wx` write.
			const [a, b] = await Promise.all([createGatewayRuntime(config), createGatewayRuntime(config)]);
			runtimes.push(a, b);
			expect(a.hub.origins).toBeDefined();
			expect(b.hub.origins).toBeDefined();
			// Exactly one key ended up on disk, and it is a valid EC private key.
			const { readFile } = await import('node:fs/promises');
			const crypto = await import('node:crypto');
			const pem = await readFile(acmeAccountKeyFile, 'utf8');
			expect(() => crypto.createPrivateKey(pem)).not.toThrow();
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});
