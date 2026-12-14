import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MtlsAuthority, mtlsCsrMessage } from '../src/gateway/mtls.js';
import { b64u, rawPublicKey, sign, verify } from '../src/protocol.js';

const dirs: string[] = [];
async function temp() {
	const directory = await mkdtemp(path.join(os.tmpdir(), 'whc-mtls-'));
	dirs.push(directory);
	return directory;
}
afterEach(async () => {
	await Promise.all(dirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

async function csr(directory: string) {
	const key = path.join(directory, 'client.key');
	const request = path.join(directory, 'client.csr');
	execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', request, '-subj', '/CN=Wheelhouse client'], { stdio: 'ignore' });
	return { key, pem: await readFile(request, 'utf8') };
}

describe('optional native mTLS authority', () => {
	it('refuses to replace an existing trust root and rejects invalid CSRs', async () => {
		const directory = await temp();
		const { authority } = await MtlsAuthority.initialize(directory);
		await expect(MtlsAuthority.initialize(directory)).rejects.toThrow('refusing to replace the trust root');
		await expect(authority.issue('not a CSR', '123e4567-e89b-42d3-a456-426614174000', '123e4567-e89b-42d3-a456-426614174001', 'wheelhouse-client')).rejects.toThrow('invalid CSR');
		const { pem } = await csr(directory);
		const encoded = pem.replace(/-----[^-]+-----|\s/g, '');
		const altered = `-----BEGIN CERTIFICATE REQUEST-----\n${encoded.slice(0, 20)}${encoded[20] === 'A' ? 'B' : 'A'}${encoded.slice(21)}\n-----END CERTIFICATE REQUEST-----\n`;
		await expect(authority.issue(altered, '123e4567-e89b-42d3-a456-426614174000', '123e4567-e89b-42d3-a456-426614174001', 'wheelhouse-client')).rejects.toThrow('could not issue');
	});

	it('binds device-authorized CSR requests to their exact bytes', async () => {
		const privateKey = crypto.generateKeyPairSync('ed25519').privateKey;
		const csrText = '-----BEGIN CERTIFICATE REQUEST-----\ncsr-data\n-----END CERTIFICATE REQUEST-----';
		const message = mtlsCsrMessage('device', csrText);
		const signature = sign(privateKey, message);
		const publicKey = b64u(rawPublicKey(crypto.createPublicKey(privateKey)));
		expect(verify(publicKey, message, signature)).toBe(true);
		expect(verify(publicKey, mtlsCsrMessage('device', `${csrText}!`), signature)).toBe(false);
		expect(mtlsCsrMessage('device', csrText)).not.toBe(mtlsCsrMessage('another-device', csrText));
	});
});
