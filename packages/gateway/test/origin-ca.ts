// Test helpers for machine origin certificates (protocol.md §12.2): a local CA that signs a
// machine's request the way a public CA would (names from the request, serverAuth, embedded SCTs),
// and a paired protocol-v3 machine with a sealed origin on a bare gateway runtime.
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Connector, newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { OriginCertificate, type OriginCertificateOptions } from '../src/connector/origin-cert.js';
import type { GatewayRuntime } from '../src/gateway/runtime.js';
import { fingerprint } from '../src/protocol.js';
import type { CertificateAuthority } from '../src/relay/origin-certs.js';
import { fromPem, parseCertificateRequest, toPem } from '../src/x509.js';
import { loopbackLookup } from './helpers.js';

const run = promisify(execFile);
const openssl = (args: string[], cwd: string) => run('openssl', args, { cwd });

/** A TLS-encoded SignedCertificateTimestampList of `n` placeholder SCTs, as an OCTET STRING (RFC 6962 §3.3). */
export function sctListDer(n: number): Buffer {
	const entries = Array.from({ length: n }, (_, i) => {
		const sct = Buffer.alloc(47, i + 1);
		const len = Buffer.alloc(2);
		len.writeUInt16BE(sct.length);
		return Buffer.concat([len, sct]);
	});
	const body = Buffer.concat(entries);
	const total = Buffer.alloc(2);
	total.writeUInt16BE(body.length);
	const list = Buffer.concat([total, body]);
	return Buffer.concat([Buffer.from(list.length < 0x80 ? [0x04, list.length] : [0x04, 0x81, list.length]), list]);
}

export interface LocalCa extends CertificateAuthority {
	root: string;
	/** Every order it took, in order. */
	orders: { label: string; names: string[] }[];
	/** Signs a certificate for `names` and `publicKey`'s request with chosen properties; leaf PEM. */
	sign(csrPem: string, o?: { names?: string[]; scts?: number; serverAuth?: boolean; days?: number }): Promise<string>;
	close(): Promise<void>;
}

export async function localCa(defaults: { scts?: number } = {}): Promise<LocalCa> {
	const dir = await mkdtemp(path.join(os.tmpdir(), 'whc-origin-ca-'));
	await openssl(['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '30', '-subj', '/CN=Origin Test Root', '-addext', 'basicConstraints=critical,CA:TRUE', '-addext', 'keyUsage=critical,keyCertSign,cRLSign'], dir);
	const root = await readFile(path.join(dir, 'ca.crt'), 'utf8');
	let n = 0;
	const ca: LocalCa = {
		root,
		orders: [],
		async sign(csrPem, o = {}) {
			const id = n++;
			await writeFile(path.join(dir, `${id}.csr`), csrPem);
			const names = o.names ?? parseCertificateRequest(fromPem('CERTIFICATE REQUEST', csrPem)!).names;
			const ext = [
				'basicConstraints=critical,CA:FALSE',
				`subjectAltName=${names.map((d) => `DNS:${d}`).join(',')}`,
				...(o.serverAuth === false ? ['extendedKeyUsage=clientAuth'] : ['extendedKeyUsage=serverAuth']),
				...((o.scts ?? defaults.scts ?? 2) > 0 ? [`1.3.6.1.4.1.11129.2.4.2=DER:${sctListDer(o.scts ?? defaults.scts ?? 2).toString('hex')}`] : [])
			];
			await writeFile(path.join(dir, `${id}.ext`), ext.join('\n') + '\n');
			await openssl(['x509', '-req', '-in', `${id}.csr`, '-CA', 'ca.crt', '-CAkey', 'ca.key', '-set_serial', `0x${crypto.randomBytes(12).toString('hex')}`, '-days', String(o.days ?? 7), '-extfile', `${id}.ext`, '-out', `${id}.crt`], dir);
			return readFile(path.join(dir, `${id}.crt`), 'utf8');
		},
		async issue({ label, names, csr }) {
			ca.orders.push({ label, names });
			return ca.sign(toPem('CERTIFICATE REQUEST', csr));
		},
		close: () => rm(dir, { recursive: true, force: true })
	};
	return ca;
}

/** Pairs a machine straight in the store, owned by a new user; returns its key and device id. */
export async function pairedDevice(gateway: GatewayRuntime) {
	const { privateKey } = newKeyPair();
	const publicKey = publicKeyB64u(privateKey);
	const user = await gateway.store.createUser('Origin owner', false);
	const pairing = await gateway.store.createPairing({ publicKey, fingerprint: fingerprint(publicKey), name: 'Origin machine', platform: 'linux-x64', agentName: 'whc-connector', agentVersion: 'test', ip: '127.0.0.1' });
	const device = (await gateway.store.approvePairing(pairing.id, user.id, 'Origin machine'))!;
	return { privateKey, deviceId: device.id, userId: user.id };
}

/** Starts a protocol-v3 connector with a sealed origin against `gatewayUrl`; resolves once it is ready. */
export async function sealedConnector(gatewayUrl: string, machine: { privateKey: crypto.KeyObject; deviceId: string }, origin: Omit<OriginCertificateOptions, 'dir'> & { dir?: string } = {}) {
	const dir = origin.dir ?? (await mkdtemp(path.join(os.tmpdir(), 'whc-origin-machine-')));
	const logs: string[] = [];
	const certificate = new OriginCertificate({ log: (l) => logs.push(l), ...origin, dir });
	const connector = new Connector({
		gateway: gatewayUrl,
		app: 'http://127.0.0.1:9',
		privateKey: machine.privateKey,
		deviceId: machine.deviceId,
		lookup: loopbackLookup,
		protocol: 3,
		sealedOrigin: certificate,
		log: (l) => logs.push(l)
	});
	const ready = new Promise<void>((r) => (connector.onReady = r));
	const running = connector.run();
	await ready;
	return { connector, certificate, dir, logs, running };
}

/** Resolves once `check` is true, polling; rejects after `ms`. */
export async function until(check: () => boolean, ms = 15_000): Promise<void> {
	const end = Date.now() + ms;
	while (!check()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 25));
	}
}
