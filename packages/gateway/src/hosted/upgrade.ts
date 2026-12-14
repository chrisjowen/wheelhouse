// A hosted machine fetches these public, integrity-checked artifacts before Wheelhouse starts.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFile, rename, rm, writeFile, mkdir, mkdtemp, readdir, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import type http from 'node:http';
import { VERSION } from '../config.js';
import { checkWheelhouseRelease, checkWheelhouseSource, DEFAULT_WHEELHOUSE_RELEASE, INTEGRITY_PATTERN, WHEELHOUSE_PACKAGE, WHEELHOUSE_REGISTRY, type WheelhouseRelease, type WheelhouseSource } from './release.js';

export { WHEELHOUSE_PIN, WHEELHOUSE_REGISTRY } from './release.js';

export const HOSTED_UPGRADE_PATH = '/v1/hosted/upgrade';
export const CONNECTOR_ARTIFACT_PATH = `${HOSTED_UPGRADE_PATH}/connector.tgz`;

const CONNECTOR_ARCHIVE = 'whc-connector.tgz';
const CONNECTOR_MARKER = '.gateway-artifact.sha256';
const MAX_METADATA_BYTES = 16 * 1024;
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024;
const MAX_CONNECTOR_FILES = 10_000;
const MAX_CONNECTOR_UNPACKED_BYTES = 128 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 20_000;
const NPM_TIMEOUT_MS = 60_000;
const execFileAsync = promisify(execFile);

type UpgradeManifest = {
	schema: 'whc-hosted-upgrade.v1';
	connector: { version: string; artifact: typeof CONNECTOR_ARTIFACT_PATH; sha256: string; fingerprint: string };
	wheelhouse: WheelhouseRelease;
};

type UpgradeResponse = { ok: true; changed: string[] } | { ok: false; error: string };
type CommandOptions = { cwd?: string; timeoutMs?: number; env?: NodeJS.ProcessEnv; maxBuffer?: number };
type CommandRunner = (command: string, args: string[], options?: CommandOptions) => Promise<string>;

export interface HostedUpgradeOptions {
	/** Injected for gateway tests; production reads the Docker image's packaged connector archive. */
	artifact?: Uint8Array;
	artifactPath?: string;
	fingerprint?: string;
	fingerprintPath?: string;
	provisionFile?: string;
	connectorRoot?: string;
	wheelhousePackageJson?: string;
	wheelhousePrefix?: string;
	wheelhouseSourcePath?: string;
	fetcher?: typeof fetch;
	runCommand?: CommandRunner;
	log?: (line: string) => void;
}

/** Serve the public gateway manifest and its exact connector artifact, or return false for other paths. */
export async function handleHostedUpgrade(
	req: http.IncomingMessage,
	res: http.ServerResponse,
	path: string,
	artifact?: Uint8Array,
	artifactPath = join(process.cwd(), CONNECTOR_ARCHIVE),
	fingerprint?: string,
	fingerprintPath = join(process.cwd(), 'whc-connector.fingerprint'),
	wheelhouse = DEFAULT_WHEELHOUSE_RELEASE
): Promise<boolean> {
	if (req.method !== 'GET' || (path !== HOSTED_UPGRADE_PATH && path !== CONNECTOR_ARTIFACT_PATH)) return false;
	let bytes: Buffer;
	try {
		bytes = artifact ? Buffer.from(artifact) : await readFile(artifactPath);
	} catch {
		res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
		res.end(JSON.stringify({ error: 'Hosted upgrade artifact is unavailable.' }));
		return true;
	}
	if (path === CONNECTOR_ARTIFACT_PATH) {
		res.writeHead(200, { 'content-type': 'application/gzip', 'content-length': bytes.length, 'cache-control': 'public, max-age=300' });
		res.end(bytes);
		return true;
	}
	const artifactFingerprint = fingerprint ?? (await readFile(fingerprintPath, 'utf8').catch(() => '')).trim();
	if (!/^[a-f0-9]{64}$/.test(artifactFingerprint)) {
		res.writeHead(503, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
		res.end(JSON.stringify({ error: 'Hosted upgrade fingerprint is unavailable.' }));
		return true;
	}
	const manifest: UpgradeManifest = {
		schema: 'whc-hosted-upgrade.v1',
		connector: { version: VERSION, artifact: CONNECTOR_ARTIFACT_PATH, sha256: sha256(bytes), fingerprint: artifactFingerprint },
		wheelhouse
	};
	res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
	res.end(JSON.stringify(manifest));
	return true;
}

/**
 * Upgrade a hosted machine from the gateway named in its root-owned provisioning record.
 * All downloads are bounded, redirects are refused, and a failure is logged but never blocks boot.
 */
export async function upgradeHostedMachine(options: HostedUpgradeOptions = {}): Promise<UpgradeResponse> {
	const log = options.log ?? ((line: string) => console.error(line));
	const run = options.runCommand ?? runCommand;
	const fetcher = options.fetcher ?? fetch;
	let work = '';
	let connectorBackup = '';
	try {
		const provisionPath = options.provisionFile ?? '/var/lib/whc-hosted/provision.json';
		let provisionText: string;
		try {
			provisionText = await readFile(provisionPath, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			log('whc-hosted-upgrade: no provision.json yet; skipping this pre-start check');
			return { ok: true, changed: [] };
		}
		let provision: { gateway?: unknown };
		try {
			provision = JSON.parse(provisionText) as { gateway?: unknown };
		} catch {
			throw new Error('provision.json is not valid JSON');
		}
		const gateway = pinnedGatewayOrigin(provision.gateway);
		const manifestResponse = await fetcher(`${gateway}${HOSTED_UPGRADE_PATH}`, {
			redirect: 'error',
			signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
			headers: { accept: 'application/json' }
		});
		if (!manifestResponse.ok) throw new Error(`gateway manifest returned HTTP ${manifestResponse.status}`);
		const manifestBytes = await readBoundedBody(manifestResponse, MAX_METADATA_BYTES);
		const source = await readFile(options.wheelhouseSourcePath ?? '/etc/whc-hosted/wheelhouse-source.json', 'utf8').catch((error: NodeJS.ErrnoException) => {
			if (error.code !== 'ENOENT') throw error;
		});
		const wheelhouseSource = source === undefined ? DEFAULT_WHEELHOUSE_RELEASE : checkWheelhouseSource(JSON.parse(source));
		const manifest = validateManifest(JSON.parse(manifestBytes.toString('utf8')), wheelhouseSource);
		const changed: string[] = [];
		const connectorRoot = options.connectorRoot ?? '/opt/whc-connector';
		const connectorMarker = join(connectorRoot, CONNECTOR_MARKER);
		const installedConnectorHash = await readFile(connectorMarker, 'utf8').catch(() => '');

		if (installedConnectorHash.trim() !== manifest.connector.fingerprint) {
			log(`whc-hosted-upgrade: installing connector ${manifest.connector.version}`);
			const connectorBytes = await download(fetcher, `${gateway}${CONNECTOR_ARTIFACT_PATH}`, MAX_ARTIFACT_BYTES);
			if (sha256(connectorBytes) !== manifest.connector.sha256) throw new Error('connector artifact SHA-256 does not match the gateway manifest');
			work = await makeWorkDirectory();
			const archivePath = join(work, CONNECTOR_ARCHIVE);
			const stage = join(work, 'connector');
			await writeFile(archivePath, connectorBytes, { mode: 0o600 });
			await mkdir(stage, { mode: 0o700 });
			const listing = await run('tar', ['-tzf', archivePath], { timeoutMs: 10_000, maxBuffer: 2 * 1024 * 1024 });
			const entries = listing.split('\n').filter(Boolean);
			const detailedListing = await run('tar', ['-tvzf', archivePath], { timeoutMs: 10_000, maxBuffer: 2 * 1024 * 1024 });
			const details = detailedListing.split('\n').filter(Boolean);
			if (details.length > MAX_CONNECTOR_FILES) throw new Error('connector artifact has too many files');
			let unpackedBytes = 0;
			for (const line of details) {
				if (!['-', 'd'].includes(line[0] ?? '')) throw new Error('connector artifact contains a link or special file');
				const fields = line.trim().split(/\s+/);
				const dateIndex = fields.findIndex((field, index) => index > 1 && (/^\d{4}-\d{2}-\d{2}$/.test(field) || /^(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)$/.test(field)));
				const size = dateIndex > 1 ? Number(fields[dateIndex - 1]) : Number.NaN;
				if (!Number.isSafeInteger(size) || size < 0) throw new Error('connector artifact has an unreadable file listing');
				unpackedBytes += size;
				if (unpackedBytes > MAX_CONNECTOR_UNPACKED_BYTES) throw new Error('connector artifact expands beyond the size limit');
			}
			if (entries.some(unsafeArchivePath)) throw new Error('connector artifact contains an unsafe archive path');
			if (!entries.includes(CONNECTOR_MARKER) || !entries.includes('package.json') || !entries.includes('package-lock.json') || !entries.includes('dist/connector/cli.js')) {
				throw new Error('connector artifact is missing required files');
			}
			await run('tar', ['-xzf', archivePath, '-C', stage], { timeoutMs: 15_000 });
			const packageInfo = JSON.parse(await readFile(join(stage, 'package.json'), 'utf8')) as { name?: string; version?: string };
			if (packageInfo.name !== 'wheelhouse-cloud' || packageInfo.version !== manifest.connector.version) {
				throw new Error('connector archive package identity does not match the gateway manifest');
			}
			const archiveFingerprint = (await readFile(join(stage, CONNECTOR_MARKER), 'utf8')).trim();
			if (archiveFingerprint !== manifest.connector.fingerprint) throw new Error('connector artifact content fingerprint does not match the gateway manifest');
			await run('chown', ['-R', 'captain:captain', stage]);
			await run('runuser', ['-u', 'captain', '--', 'env', ...captainEnvironmentArgs(), 'npm', 'ci', '--omit=dev', '--ignore-scripts', '--no-fund', '--no-audit', '--registry', WHEELHOUSE_REGISTRY, '--fetch-retries=1', '--fetch-timeout=30000'], {
				cwd: stage,
				timeoutMs: NPM_TIMEOUT_MS
			});
			// The archive is public code. Captain must retain read/traverse access after
			// this private staging directory becomes the root-owned installation.
			await run('chmod', ['-R', 'a+rX', stage]);
			await run('chown', ['-R', 'root:root', stage]);
			// Staging is private while captain installs dependencies. Once root owns the
			// published code, captain still needs to traverse it to run the connector.
			await chmod(stage, 0o755);
			connectorBackup = `${connectorRoot}.previous-${process.pid}`;
			await rm(connectorBackup, { recursive: true, force: true });
			await mkdir(dirname(connectorRoot), { recursive: true });
			let hadConnector = false;
			try {
				await rename(connectorRoot, connectorBackup);
				hadConnector = true;
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
			}
			try {
				await rename(stage, connectorRoot);
			} catch (error) {
				if (hadConnector) {
					try {
						await rename(connectorBackup, connectorRoot);
						connectorBackup = '';
					} catch (restoreError) {
						const backup = connectorBackup;
						connectorBackup = '';
						throw new Error(`connector replacement failed and the previous installation remains at ${backup}: ${(restoreError as Error).message}`);
					}
				}
				throw error;
			}
			if (hadConnector) await rm(connectorBackup, { recursive: true, force: true });
			connectorBackup = '';
			changed.push('whc-connector');
		}

		const wheelhousePackage = manifest.wheelhouse.package ?? WHEELHOUSE_PACKAGE;
		const prefix = options.wheelhousePrefix ?? '/home/captain/.npm-global';
		const wheelhousePackageJson = options.wheelhousePackageJson ?? join(prefix, 'lib/node_modules', wheelhousePackage, 'package.json');
		const installedWheelhouseVersion = await packageVersion(wheelhousePackageJson);
		if (isVersionOlder(installedWheelhouseVersion, manifest.wheelhouse.version)) {
			log(`whc-hosted-upgrade: installing Wheelhouse ${manifest.wheelhouse.version}`);
			const wheelhouseUrl = wheelhouseTarballUrl(manifest.wheelhouse.version, manifest.wheelhouse.registry, wheelhousePackage);
			const wheelhouseBytes = await download(fetcher, wheelhouseUrl, MAX_ARTIFACT_BYTES);
			verifyIntegrity(wheelhouseBytes, manifest.wheelhouse.integrity);
			work ||= await makeWorkDirectory();
			const wheelhouseArchive = join(work, 'wheelhouse.tgz');
			await writeFile(wheelhouseArchive, wheelhouseBytes, { mode: 0o644 });
			const packed = await run('tar', ['-xOzf', wheelhouseArchive, 'package/package.json'], { timeoutMs: 10_000, maxBuffer: 1024 * 1024 });
			const wheelhouseInfo = JSON.parse(packed) as { name?: string; version?: string };
			if (wheelhouseInfo.name !== wheelhousePackage || wheelhouseInfo.version !== manifest.wheelhouse.version) {
				throw new Error('Wheelhouse package identity does not match the gateway manifest');
			}
			await run('runuser', ['-u', 'captain', '--', 'env', ...captainEnvironmentArgs(), 'npm', 'install', '--global', '--prefix', prefix, '--no-fund', '--no-audit', '--registry', manifest.wheelhouse.registry, '--fetch-retries=1', '--fetch-timeout=30000', wheelhouseArchive], {
				cwd: '/home/captain',
				timeoutMs: NPM_TIMEOUT_MS
			});
			if (await packageVersion(wheelhousePackageJson) !== manifest.wheelhouse.version) throw new Error('Wheelhouse did not report the requested version after install');
			changed.push('Wheelhouse');
		}
		log(changed.length ? `whc-hosted-upgrade: installed ${changed.join(' and ')}` : 'whc-hosted-upgrade: installed artifacts are current');
		return { ok: true, changed };
	} catch (error) {
		const message = (error as Error).message || String(error);
		log(`whc-hosted-upgrade: FAILED: ${message}. Continuing with the installed versions.`);
		return { ok: false, error: message };
	} finally {
		if (connectorBackup) await rm(connectorBackup, { recursive: true, force: true }).catch(() => {});
		if (work) await rm(work, { recursive: true, force: true }).catch(() => {});
	}
}

export function validateManifest(value: unknown, source: WheelhouseSource = DEFAULT_WHEELHOUSE_RELEASE): UpgradeManifest {
	if (!value || typeof value !== 'object') throw new Error('gateway manifest is not an object');
	const manifest = value as Partial<UpgradeManifest>;
	if (manifest.schema !== 'whc-hosted-upgrade.v1') throw new Error('unsupported gateway manifest schema');
	if (!manifest.connector || !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(manifest.connector.version)) throw new Error('invalid connector version in gateway manifest');
	if (manifest.connector.artifact !== CONNECTOR_ARTIFACT_PATH || !/^[a-f0-9]{64}$/.test(manifest.connector.sha256) || !/^[a-f0-9]{64}$/.test(manifest.connector.fingerprint)) throw new Error('invalid connector artifact in gateway manifest');
	const wheelhouse = checkWheelhouseRelease(manifest.wheelhouse);
	if (wheelhouse.registry !== source.registry || (wheelhouse.package ?? WHEELHOUSE_PACKAGE) !== (source.package ?? WHEELHOUSE_PACKAGE)) {
		throw new Error('Wheelhouse registry or package does not match the guest image configuration');
	}
	return { schema: manifest.schema, connector: manifest.connector, wheelhouse };
}

export function wheelhouseTarballUrl(version: string, registry = WHEELHOUSE_REGISTRY, pkg = WHEELHOUSE_PACKAGE): string {
	if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version)) throw new Error('invalid Wheelhouse version');
	return `${registry}/${pkg}/-/${pkg.split('/').at(-1)}-${version}.tgz`;
}

export function sha256(bytes: Uint8Array): string {
	return createHash('sha256').update(bytes).digest('hex');
}

/** Fingerprint the connector source independently of tar metadata and installed dependencies. */
export async function connectorDirectoryFingerprint(root: string): Promise<string> {
	const hash = createHash('sha256');
	const add = async (path: string, relative: string): Promise<void> => {
		const entries = await readdir(path, { withFileTypes: true });
		entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
		for (const entry of entries) {
			const child = join(path, entry.name);
			const name = relative ? `${relative}/${entry.name}` : entry.name;
			if (name === CONNECTOR_MARKER || name === 'node_modules' || name.startsWith(`node_modules/`)) continue;
			if (entry.isSymbolicLink()) throw new Error(`connector source contains a symbolic link: ${name}`);
			if (entry.isDirectory()) await add(child, name);
			else if (entry.isFile() && (name === 'package.json' || name === 'package-lock.json' || name.startsWith('dist/'))) {
				hash.update(name).update('\0').update(await readFile(child)).update('\0');
			}
		}
	};
	await add(root, '');
	return hash.digest('hex');
}

export function isVersionOlder(current: string | undefined, expected: string): boolean {
	if (!current) return true;
	const parse = (value: string) => /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(value);
	const a = parse(current);
	const b = parse(expected);
	if (!a || !b) return true;
	for (let i = 1; i <= 3; i++) {
		const diff = Number(a[i]) - Number(b[i]);
		if (diff) return diff < 0;
	}
	if (!a[4] && b[4]) return false;
	if (a[4] && !b[4]) return true;
	return !!(a[4] && b[4] && a[4] < b[4]);
}

export function verifyIntegrity(bytes: Uint8Array, integrity: string): void {
	if (!INTEGRITY_PATTERN.test(integrity)) throw new Error('invalid Wheelhouse SHA-512 integrity');
	const actual = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
	if (actual !== integrity) throw new Error('Wheelhouse tarball SHA-512 does not match the gateway manifest');
}

async function download(fetcher: typeof fetch, url: string, maxBytes: number): Promise<Buffer> {
	const response = await fetcher(url, { redirect: 'error', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
	if (!response.ok) throw new Error(`download from ${new URL(url).origin} returned HTTP ${response.status}`);
	try {
		return await readBoundedBody(response, maxBytes);
	} catch (error) {
		if ((error as Error).message === 'download is too large') throw new Error(`download from ${new URL(url).origin} is too large`);
		throw error;
	}
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Buffer> {
	if (!response.body) return Buffer.alloc(0);
	const reader = response.body.getReader();
	const chunks: Uint8Array[] = [];
	let size = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) break;
			size += value.byteLength;
			if (size > maxBytes) {
				await reader.cancel();
				throw new Error('download is too large');
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)), size);
}

function pinnedGatewayOrigin(value: unknown): string {
	if (typeof value !== 'string') throw new Error('provision.json has no gateway origin');
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		throw new Error('provision.json has an invalid gateway origin');
	}
	if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
		throw new Error('provision.json gateway must be an HTTP(S) origin');
	}
	if (url.protocol === 'http:' && !url.hostname.endsWith('.localhost') && url.hostname !== 'localhost') {
		throw new Error('hosted upgrade requires HTTPS for a non-local gateway');
	}
	return url.origin;
}

function unsafeArchivePath(value: string): boolean {
	return value.startsWith('/') || value.split('/').some((part) => part === '..');
}

async function makeWorkDirectory(): Promise<string> {
	const directory = await mkdtemp(join(tmpdir(), 'whc-hosted-upgrade-'));
	await chmod(directory, 0o755);
	return directory;
}

async function packageVersion(path: string): Promise<string | undefined> {
	try {
		const pkg = JSON.parse(await readFile(path, 'utf8')) as { version?: unknown };
		return typeof pkg.version === 'string' ? pkg.version : undefined;
	} catch {
		return undefined;
	}
}

function captainEnvironmentArgs(): string[] {
	return [
		'HOME=/home/captain',
		'PATH=/home/captain/.local/bin:/home/captain/.npm-global/bin:/home/captain/.no-mistakes/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
	];
}

async function runCommand(command: string, args: string[], options: CommandOptions = {}): Promise<string> {
	const result = await execFileAsync(command, args, {
		cwd: options.cwd,
		env: options.env,
		timeout: options.timeoutMs,
		maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024
	});
	return result.stdout;
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] ?? '')) {
	if (process.argv[2] === '--machine') await upgradeHostedMachine();
	else if (process.argv[2] === '--fingerprint') {
		const root = process.argv[3] === '--root' ? process.argv[4] : undefined;
		if (!root) throw new Error('usage: upgrade.js --fingerprint --root <connector directory>');
		console.log(await connectorDirectoryFingerprint(root));
	}
}
