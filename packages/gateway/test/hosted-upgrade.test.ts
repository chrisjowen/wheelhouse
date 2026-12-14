import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chmod, mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import {
	CONNECTOR_ARTIFACT_PATH,
	HOSTED_UPGRADE_PATH,
	WHEELHOUSE_PIN,
	WHEELHOUSE_REGISTRY,
	handleHostedUpgrade,
	isVersionOlder,
	sha256,
	upgradeHostedMachine,
	validateManifest,
	wheelhouseTarballUrl
} from '../src/hosted/upgrade.js';
import { createGateway, type Gateway } from '../src/server.js';
import { freePort } from './helpers.js';

const execFileAsync = promisify(execFile);
let gateway: Gateway;
let origin: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://127.0.0.1:${port}`;
	gateway = await createGateway(loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		hostedUpgradeArtifact: Buffer.from('connector archive fixture'),
		hostedUpgradeFingerprint: 'd'.repeat(64)
	});
	await gateway.listen(port, '127.0.0.1');
}, 30_000);

afterAll(async () => {
	await gateway?.close();
});

describe('the hosted upgrade endpoint', () => {
	it('advertises the current versions and the digest of the exact connector artifact', async () => {
		const artifact = Buffer.from('connector archive fixture');
		const response = await fetch(`${origin}${HOSTED_UPGRADE_PATH}`);
		expect(response.status).toBe(200);
		const manifest = await response.json();
		expect(manifest).toEqual({
			schema: 'whc-hosted-upgrade.v1',
			connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: sha256(artifact), fingerprint: 'd'.repeat(64) },
			wheelhouse: { version: WHEELHOUSE_PIN.version, registry: WHEELHOUSE_REGISTRY, integrity: WHEELHOUSE_PIN.integrity }
		});
		const downloaded = await fetch(`${origin}${CONNECTOR_ARTIFACT_PATH}`);
		expect(Buffer.from(await downloaded.arrayBuffer())).toEqual(artifact);
	});

	it('pins a well-formed Wheelhouse release no older than the stated minimum', () => {
		// Raise this with every bump, so a pin can only move forward.
		const minimum = '0.31.0';
		expect(isVersionOlder(WHEELHOUSE_PIN.version, minimum)).toBe(false);
		expect(() =>
			validateManifest({
				schema: 'whc-hosted-upgrade.v1',
				connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: 'a'.repeat(64), fingerprint: 'c'.repeat(64) },
				wheelhouse: { version: WHEELHOUSE_PIN.version, registry: WHEELHOUSE_REGISTRY, integrity: WHEELHOUSE_PIN.integrity }
			})
		).not.toThrow();
	});

	it('only serves the manifest and artifact for GET requests', async () => {
		const res = { writeHead: () => undefined, end: () => undefined } as never;
		const req = { method: 'POST' } as never;
		expect(await handleHostedUpgrade(req, res, HOSTED_UPGRADE_PATH, Buffer.from('x'))).toBe(false);
	});

	it('only accepts a custom release source on a guest built for it', () => {
		const wheelhouse = { version: '1.2.3', registry: 'https://registry.example.net/npm', package: '@example/wheelhouse', integrity: WHEELHOUSE_PIN.integrity };
		const manifest = {
			schema: 'whc-hosted-upgrade.v1',
			connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: 'a'.repeat(64), fingerprint: 'c'.repeat(64) },
			wheelhouse
		};
		expect(() => validateManifest(manifest)).toThrow('does not match the guest image');
		expect(validateManifest(manifest, wheelhouse).wheelhouse).toEqual(wheelhouse);
		expect(wheelhouseTarballUrl(wheelhouse.version, wheelhouse.registry, wheelhouse.package)).toBe('https://registry.example.net/npm/@example/wheelhouse/-/wheelhouse-1.2.3.tgz');
	});
});

describe('hosted machine upgrades', () => {
	it('verifies and installs both gateway artifacts before the next Wheelhouse start', async () => {
		const root = await mkdtemp(join(tmpdir(), 'whc-upgrade-test-'));
		try {
			const connectorArchive = await makeConnectorArchive(root, '0.1.0');
			const wheelhouseArchive = await makeWheelhouseArchive(root, WHEELHOUSE_PIN.version);
			const wheelhouseIntegrity = `sha512-${createHash('sha512').update(wheelhouseArchive).digest('base64')}`;
			const manifest = {
				schema: 'whc-hosted-upgrade.v1',
				connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: sha256(connectorArchive), fingerprint: 'c'.repeat(64) },
				wheelhouse: { version: WHEELHOUSE_PIN.version, registry: WHEELHOUSE_REGISTRY, integrity: wheelhouseIntegrity }
			};
			const provisionFile = join(root, 'provision.json');
			const connectorRoot = join(root, 'installed-connector');
			const wheelhousePackageJson = join(root, 'npm-global/package.json');
			const wheelhousePrefix = join(root, 'npm-global');
			await writeFile(provisionFile, JSON.stringify({ gateway: 'https://gateway.example.net' }));
			await mkdir(connectorRoot, { recursive: true });
			await writeFile(join(connectorRoot, '.gateway-artifact.sha256'), 'old digest\n');
			await writeFile(join(connectorRoot, 'old.txt'), 'old connector');
			await mkdir(join(root, 'npm-global'), { recursive: true });
			await writeFile(wheelhousePackageJson, JSON.stringify({ version: '0.21.0' }));
			const urls: string[] = [];
			const fetcher: typeof fetch = async (input, init) => {
				const url = String(input);
				urls.push(url);
				expect(init?.redirect).toBe('error');
				if (url === `https://gateway.example.net${HOSTED_UPGRADE_PATH}`) return new Response(JSON.stringify(manifest));
				if (url === `https://gateway.example.net${CONNECTOR_ARTIFACT_PATH}`) return new Response(connectorArchive);
				if (url === wheelhouseTarballUrl(WHEELHOUSE_PIN.version)) return new Response(wheelhouseArchive);
				throw new Error(`unexpected download origin: ${url}`);
			};
			const runCommand = async (command: string, args: string[], options: { cwd?: string; timeoutMs?: number } = {}) => {
				if (command === 'chown') return '';
				if (command === 'runuser' && args.includes('ci')) return '';
				if (command === 'runuser' && args.includes('install')) {
					await writeFile(wheelhousePackageJson, JSON.stringify({ version: WHEELHOUSE_PIN.version }));
					return '';
				}
				return (await execFileAsync(command, args, { cwd: options.cwd, timeout: options.timeoutMs })).stdout;
			};
			const result = await upgradeHostedMachine({
				provisionFile,
				connectorRoot,
				wheelhousePackageJson,
				wheelhousePrefix,
				fetcher,
				runCommand,
				log: () => undefined
			});
			expect(result).toEqual({ ok: true, changed: ['whc-connector', 'Wheelhouse'] });
			// The service runs as captain after the staged directory becomes root-owned.
			for (const path of [connectorRoot, join(connectorRoot, 'dist'), join(connectorRoot, 'dist/connector')]) {
				expect((await stat(path)).mode & 0o005).toBe(0o005);
			}
			expect(await readFile(join(connectorRoot, '.gateway-artifact.sha256'), 'utf8')).toBe(`${'c'.repeat(64)}\n`);
			expect(await readFile(join(connectorRoot, 'dist/connector/cli.js'), 'utf8')).toBe('connector 0.1.0');
			expect(await readFile(wheelhousePackageJson, 'utf8')).toContain(WHEELHOUSE_PIN.version);
			expect(urls).toEqual([
				`https://gateway.example.net${HOSTED_UPGRADE_PATH}`,
				`https://gateway.example.net${CONNECTOR_ARTIFACT_PATH}`,
				wheelhouseTarballUrl(WHEELHOUSE_PIN.version)
			]);
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it('keeps a newer Wheelhouse version instead of downgrading it to the gateway floor', async () => {
		const root = await mkdtemp(join(tmpdir(), 'whc-upgrade-test-'));
		try {
			const provisionFile = join(root, 'provision.json');
			const connectorRoot = join(root, 'installed-connector');
			const wheelhousePackageJson = join(root, 'npm-global/package.json');
			await writeFile(provisionFile, JSON.stringify({ gateway: 'https://gateway.example.net' }));
			await mkdir(connectorRoot, { recursive: true });
			await writeFile(join(connectorRoot, '.gateway-artifact.sha256'), `${'c'.repeat(64)}\n`);
			await mkdir(join(root, 'npm-global'), { recursive: true });
			await writeFile(wheelhousePackageJson, JSON.stringify({ version: '999.0.0' }));
			const manifest = {
				schema: 'whc-hosted-upgrade.v1',
				connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: 'a'.repeat(64), fingerprint: 'c'.repeat(64) },
				wheelhouse: { version: WHEELHOUSE_PIN.version, registry: WHEELHOUSE_REGISTRY, integrity: WHEELHOUSE_PIN.integrity }
			};
			const urls: string[] = [];
			const fetcher: typeof fetch = async (input) => {
				urls.push(String(input));
				return new Response(JSON.stringify(manifest));
			};
			const result = await upgradeHostedMachine({ provisionFile, connectorRoot, wheelhousePackageJson, fetcher, log: () => undefined });
			expect(result).toEqual({ ok: true, changed: [] });
			expect(urls).toEqual([`https://gateway.example.net${HOSTED_UPGRADE_PATH}`]);
			expect(JSON.parse(await readFile(wheelhousePackageJson, 'utf8')).version).toBe('999.0.0');
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});

	it('refuses a connector whose bytes do not match the gateway digest without replacing the installed copy', async () => {
		const root = await mkdtemp(join(tmpdir(), 'whc-upgrade-test-'));
		try {
			const provisionFile = join(root, 'provision.json');
			const connectorRoot = join(root, 'installed-connector');
			await writeFile(provisionFile, JSON.stringify({ gateway: 'https://gateway.example.net' }));
			await mkdir(connectorRoot, { recursive: true });
			await writeFile(join(connectorRoot, 'old.txt'), 'keep this connector');
			const manifest = {
				schema: 'whc-hosted-upgrade.v1',
				connector: { version: '0.1.0', artifact: CONNECTOR_ARTIFACT_PATH, sha256: 'a'.repeat(64), fingerprint: 'c'.repeat(64) },
				wheelhouse: { version: WHEELHOUSE_PIN.version, registry: WHEELHOUSE_REGISTRY, integrity: WHEELHOUSE_PIN.integrity }
			};
			const fetcher: typeof fetch = async (input) => String(input).endsWith(HOSTED_UPGRADE_PATH)
				? new Response(JSON.stringify(manifest))
				: new Response('not the advertised artifact');
			const result = await upgradeHostedMachine({ provisionFile, connectorRoot, fetcher, log: () => undefined });
			expect(result.ok).toBe(false);
			expect(await readFile(join(connectorRoot, 'old.txt'), 'utf8')).toBe('keep this connector');
			expect(await readFile(join(connectorRoot, '.gateway-artifact.sha256'), 'utf8').catch(() => '')).toBe('');
		} finally {
			await rm(root, { recursive: true, force: true });
		}
	});
});

async function makeConnectorArchive(root: string, version: string): Promise<Buffer> {
	const source = join(root, 'connector-source');
	await mkdir(join(source, 'dist/connector'), { recursive: true });
	await chmod(join(source, 'dist'), 0o700);
	await chmod(join(source, 'dist/connector'), 0o700);
	await writeFile(join(source, 'package.json'), JSON.stringify({ name: 'wheelhouse-cloud', version }));
	await writeFile(join(source, 'package-lock.json'), '{}');
	await writeFile(join(source, 'dist/connector/cli.js'), `connector ${version}`);
	await writeFile(join(source, '.gateway-artifact.sha256'), `${'c'.repeat(64)}\n`);
	const archive = join(root, 'connector.tgz');
	await execFileAsync('tar', ['-czf', archive, '-C', source, '.gateway-artifact.sha256', 'dist', 'package.json', 'package-lock.json']);
	return readFile(archive);
}

async function makeWheelhouseArchive(root: string, version: string): Promise<Buffer> {
	const source = join(root, 'wheelhouse-source/package');
	await mkdir(source, { recursive: true });
	await writeFile(join(source, 'package.json'), JSON.stringify({ name: '@chrisjowen/wheelhouse', version }));
	const archive = join(root, 'wheelhouse.tgz');
	await execFileAsync('tar', ['-czf', archive, '-C', join(root, 'wheelhouse-source'), 'package']);
	return readFile(archive);
}
