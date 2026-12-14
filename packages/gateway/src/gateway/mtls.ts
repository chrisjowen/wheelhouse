import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { access, chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { X509Certificate } from 'node:crypto';

const execFileAsync = promisify(execFile);
export const MTLS_CERT_TTL_SECONDS = 24 * 60 * 60;
export const normalizeSerial = (serial: string) => serial.toLowerCase().replace(/^0x/, '').replace(/^0+/, '') || '0';

export type MtlsClientRole = 'wheelhouse-client' | 'machine-connector';

export interface MtlsCertificateRecord {
	serial: string;
	role: MtlsClientRole;
	fingerprint: string;
	deviceId: string;
	userId: string;
	issuedAt: number;
	expiresAt: number;
	revokedAt: number | null;
}

export interface IssuedMtlsCertificate {
	serial: string;
	fingerprint: string;
	certificate: string;
	expiresAt: number;
}

async function openssl(args: string[], cwd?: string): Promise<string> {
	const result = await execFileAsync('openssl', args, { cwd, maxBuffer: 1024 * 1024 });
	return result.stdout;
}

async function exists(file: string): Promise<boolean> {
	try {
		await access(file);
		return true;
	} catch {
		return false;
	}
}

/**
 * A small self-hosted CA: the root signs only the constrained online intermediate; short-lived
 * client certificates are signed by the intermediate. Keep root.key offline after bootstrap.
 */
export class MtlsAuthority {
	private recordsTail: Promise<void> = Promise.resolve();
	private constructor(readonly directory: string) {}

	static async initialize(directory: string): Promise<{ authority: MtlsAuthority; fingerprint: string }> {
		const dir = path.resolve(directory);
		await mkdir(dir, { recursive: true, mode: 0o700 });
		await chmod(dir, 0o700);
		if (await exists(path.join(dir, 'root.crt')) || await exists(path.join(dir, 'root.key')) || await exists(path.join(dir, 'intermediate.crt')) || await exists(path.join(dir, 'intermediate.key'))) {
			throw new Error('CA files already exist; refusing to replace the trust root');
		}
		const work = await mkdtemp(path.join(dir, '.init-'));
		try {
			await openssl(['req', '-x509', '-newkey', 'rsa:3072', '-nodes', '-keyout', path.join(dir, 'root.key'), '-out', path.join(dir, 'root.crt'), '-days', '3650', '-sha256', '-subj', '/CN=Wheelhouse Gateway Root CA', '-addext', 'basicConstraints=critical,CA:TRUE,pathlen:1', '-addext', 'keyUsage=critical,keyCertSign,cRLSign']);
			await openssl(['req', '-new', '-newkey', 'rsa:3072', '-nodes', '-keyout', path.join(dir, 'intermediate.key'), '-out', path.join(work, 'intermediate.csr'), '-subj', '/CN=Wheelhouse Gateway Online Intermediate']);
			const ext = path.join(work, 'intermediate.ext');
			await writeFile(ext, 'basicConstraints=critical,CA:TRUE,pathlen:0\nkeyUsage=critical,keyCertSign,cRLSign\nsubjectKeyIdentifier=hash\nauthorityKeyIdentifier=keyid,issuer\n', { mode: 0o600 });
			await openssl(['x509', '-req', '-in', path.join(work, 'intermediate.csr'), '-CA', path.join(dir, 'root.crt'), '-CAkey', path.join(dir, 'root.key'), '-set_serial', `0x${crypto.randomBytes(16).toString('hex')}`, '-out', path.join(dir, 'intermediate.crt'), '-days', '1825', '-sha256', '-extfile', ext]);
			for (const name of ['root.key', 'intermediate.key']) await chmod(path.join(dir, name), 0o600);
			for (const name of ['root.crt', 'intermediate.crt']) await chmod(path.join(dir, name), 0o644);
			await writeFile(path.join(dir, 'revoked.json'), '{}\n', { mode: 0o600, flag: 'wx' });
			const root = new X509Certificate(await readFile(path.join(dir, 'root.crt')));
			return { authority: new MtlsAuthority(dir), fingerprint: root.fingerprint256.replaceAll(':', '').toLowerCase() };
		} catch (error) {
			for (const name of ['root.key', 'root.crt', 'intermediate.key', 'intermediate.crt']) await rm(path.join(dir, name), { force: true });
			throw new Error(`could not initialize Gateway CA: ${(error as Error).message}`);
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	static async open(directory: string): Promise<MtlsAuthority> {
		const dir = path.resolve(directory);
		for (const name of ['root.crt', 'intermediate.crt', 'intermediate.key', 'revoked.json']) {
			if (!(await exists(path.join(dir, name)))) throw new Error(`Gateway CA is missing ${name}`);
		}
		const keyMode = (await stat(path.join(dir, 'intermediate.key'))).mode & 0o777;
		if ((keyMode & 0o077) !== 0) throw new Error('Gateway CA intermediate private key must not be accessible to group or other users');
		return new MtlsAuthority(dir);
	}

	async rootCertificate(): Promise<string> {
		return readFile(path.join(this.directory, 'root.crt'), 'utf8');
	}

	/** Issue a 24-hour mTLS client certificate scoped to one previously paired device. */
	async issue(csr: string, deviceId: string, userId: string, role: MtlsClientRole): Promise<IssuedMtlsCertificate> {
		if (!/^[0-9a-f-]{36}$/i.test(deviceId) || !/^[0-9a-f-]{36}$/i.test(userId)) throw new Error('invalid device or user id');
		if (role !== 'wheelhouse-client' && role !== 'machine-connector') throw new Error('invalid mTLS client role');
		if (typeof csr !== 'string' || csr.length > 48 * 1024 || !csr.includes('-----BEGIN CERTIFICATE REQUEST-----')) throw new Error('invalid CSR');
		const work = await mkdtemp(path.join(this.directory, '.issue-'));
		try {
			const csrFile = path.join(work, 'client.csr');
			const extFile = path.join(work, 'client.ext');
			const certFile = path.join(work, 'client.crt');
			await writeFile(csrFile, csr, { mode: 0o600 });
			await openssl(['req', '-in', csrFile, '-verify', '-noout']);
			await writeFile(extFile, [
				'basicConstraints=critical,CA:FALSE',
				'keyUsage=critical,digitalSignature,keyEncipherment',
				'extendedKeyUsage=clientAuth',
				'subjectAltName=critical,URI:urn:wheelhouse:device:' + deviceId + ',URI:urn:wheelhouse:role:' + role,
				'subjectKeyIdentifier=hash',
				'authorityKeyIdentifier=keyid,issuer',
				''
			].join('\n'), { mode: 0o600 });
			const serial = crypto.randomBytes(16).toString('hex');
			await openssl(['x509', '-req', '-in', csrFile, '-CA', path.join(this.directory, 'intermediate.crt'), '-CAkey', path.join(this.directory, 'intermediate.key'), '-set_serial', `0x${serial}`, '-out', certFile, '-days', '1', '-sha256', '-extfile', extFile]);
			const leaf = new X509Certificate(await readFile(certFile));
			const certificate = `${leaf.toString()}\n${await readFile(path.join(this.directory, 'intermediate.crt'), 'utf8')}`;
			const now = Date.now();
			const record: MtlsCertificateRecord = { serial: normalizeSerial(leaf.serialNumber), fingerprint: leaf.fingerprint256.replaceAll(':', '').toLowerCase(), deviceId, userId, role, issuedAt: now, expiresAt: now + MTLS_CERT_TTL_SECONDS * 1000, revokedAt: null };
			await this.mutateRecords((records) => {
				records[record.serial] = record;
				return { result: undefined, changed: true };
			});
			return { serial: record.serial, fingerprint: record.fingerprint, certificate, expiresAt: record.expiresAt };
		} catch (error) {
			throw new Error(`could not issue mTLS certificate: ${(error as Error).message}`);
		} finally {
			await rm(work, { recursive: true, force: true });
		}
	}

	async revoke(serial: string, userId: string): Promise<MtlsCertificateRecord | undefined> {
		const normalized = normalizeSerial(serial);
		return this.mutateRecords((records) => {
			const record = records[normalized];
			if (!record || record.userId !== userId) return { result: undefined, changed: false };
			const changed = !record.revokedAt;
			if (changed) record.revokedAt = Date.now();
			return { result: record, changed };
		});
	}

	async revokeDevice(deviceId: string): Promise<string[]> {
		return this.mutateRecords((records) => {
			const serials: string[] = [];
			for (const record of Object.values(records)) {
				if (record.deviceId === deviceId && !record.revokedAt) {
					record.revokedAt = Date.now();
					serials.push(record.serial);
				}
			}
			return { result: serials, changed: serials.length > 0 };
		});
	}

	async isRevoked(serial: string): Promise<boolean> {
		const record = (await this.records())[normalizeSerial(serial)];
		return !record || record.revokedAt !== null || record.expiresAt <= Date.now();
	}

	async certificate(serial: string): Promise<MtlsCertificateRecord | undefined> {
		return (await this.records())[normalizeSerial(serial)];
	}

	async records(): Promise<Record<string, MtlsCertificateRecord>> {
		try {
			return JSON.parse(await readFile(path.join(this.directory, 'revoked.json'), 'utf8')) as Record<string, MtlsCertificateRecord>;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
			throw error;
		}
	}

	private async mutateRecords<T>(mutation: (records: Record<string, MtlsCertificateRecord>) => { result: T; changed: boolean }): Promise<T> {
		const previous = this.recordsTail;
		let release!: () => void;
		this.recordsTail = new Promise<void>((resolve) => (release = resolve));
		await previous;
		try {
			const records = await this.records();
			const outcome = mutation(records);
			if (outcome.changed) await this.writeRecords(records);
			return outcome.result;
		} finally {
			release();
		}
	}

	private async writeRecords(records: Record<string, MtlsCertificateRecord>): Promise<void> {
		const temp = path.join(this.directory, `.revoked-${crypto.randomUUID()}.tmp`);
		await writeFile(temp, JSON.stringify(records) + '\n', { mode: 0o600, flag: 'wx' });
		await chmod(temp, 0o600);
		const { rename } = await import('node:fs/promises');
		await rename(temp, path.join(this.directory, 'revoked.json'));
	}
}

/** Device-key signature binding a CSR to an enrolled device. */
export function mtlsCsrMessage(deviceId: string, csr: string): string {
	const digest = crypto.createHash('sha256').update(csr).digest('hex');
	return `wheelhouse-mtls-csr-v1\n${deviceId}\n${digest}`;
}

/** Device-key signature authorizing revocation of one of the device's own certificates. */
export function mtlsRevokeMessage(deviceId: string, serial: string): string {
	return `wheelhouse-mtls-revoke-v1\n${deviceId}\n${serial}`;
}
