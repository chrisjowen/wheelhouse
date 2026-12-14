import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { WebSocket } from 'ws';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { connectMessage, sign } from '../src/protocol.js';
import { MtlsAuthority } from '../src/gateway/mtls.js';
import { freePort, once } from './helpers.js';

let directory: string;
let gateway: Gateway;
let authority: MtlsAuthority;
let nativePort: number;
let serverCert: string;
let serverCertPem: Buffer;
let agent: https.Agent;
let clientKey: string;
let clientCertificate: string;
let serial: string;
let userId: string;
let deviceId: string;
let devicePrivateKey: ReturnType<typeof newKeyPair>['privateKey'];

function get(pathname: string, client = true): Promise<{ status: number; body: string }> {
	return new Promise((resolve, reject) => {
		const req = https.request({
			hostname: '127.0.0.1', port: nativePort, path: pathname, method: 'GET',
			ca: serverCertPem,
			...(client ? { agent } : { agent: false })
		}, (res) => {
			const chunks: Buffer[] = [];
			res.on('data', (chunk: Buffer) => chunks.push(chunk));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
		});
		req.on('error', reject);
		req.end();
	});
}

beforeAll(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'whc-mtls-runtime-'));
	const caDirectory = path.join(directory, 'ca');
	({ authority } = await MtlsAuthority.initialize(caDirectory));
	serverCert = path.join(directory, 'server.crt');
	const serverKey = path.join(directory, 'server.key');
	execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCert, '-days', '1', '-sha256', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
	serverCertPem = await readFile(serverCert);
	const mainPort = await freePort();
	nativePort = await freePort();
	const config = loadConfig({ WHC_PUBLIC_URL: `http://127.0.0.1:${mainPort}`, PORT: String(mainPort) });
	config.nativeMtls = { caDirectory, host: '127.0.0.1', port: nativePort, serverCertificate: serverCert, serverKey };
	gateway = await createGateway(config);
	await gateway.listen(mainPort, '127.0.0.1');
	const owner = await gateway.store.createUser('Native mTLS owner', false);
	userId = owner.id;
	devicePrivateKey = newKeyPair().privateKey;
	const device = await gateway.store.addHostedDevice(userId, 'Native connector', publicKeyB64u(devicePrivateKey), 'test');
	deviceId = device.id;
	clientKey = path.join(directory, 'client.key');
	const csr = path.join(directory, 'client.csr');
	execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', clientKey, '-out', csr, '-subj', '/CN=Native Wheelhouse client'], { stdio: 'ignore' });
	const issued = await authority.issue(await readFile(csr, 'utf8'), deviceId, userId, 'machine-connector');
	serial = issued.serial;
	clientCertificate = path.join(directory, 'client.crt');
	await writeFile(clientCertificate, issued.certificate, { mode: 0o600 });
	agent = new https.Agent({ keepAlive: true, cert: await readFile(clientCertificate), key: await readFile(clientKey), ca: serverCertPem });
}, 60_000);

afterAll(async () => {
	agent?.destroy();
	await gateway?.close();
	if (directory) await rm(directory, { recursive: true, force: true });
});

describe('separate native mTLS listener', () => {
	it('requires a client certificate, validates its device SAN, and closes live sockets on revocation', async () => {
		const ok = await get('/healthz');
		expect(ok.status).toBe(200);
		expect(ok.body).toBe('ok\n');

		const ws = new WebSocket(`wss://127.0.0.1:${nativePort}/v1/connect`, [], {
			cert: await readFile(clientCertificate), key: await readFile(clientKey), ca: serverCertPem
		} as never);
		ws.on('error', () => {});
		const helloPromise = once(ws, 'message');
		const [helloData] = await helloPromise;
		const hello = JSON.parse(Buffer.from(helloData as Buffer).toString('utf8'));
		const readyPromise = once(ws, 'message');
		ws.send(JSON.stringify({ t: 'auth', protocol: 2, deviceId, sig: sign(devicePrivateKey, connectMessage(hello.nonce, deviceId)), agent: { name: 'mTLS test', version: '1' }, features: [], pins: [] }));
		const [readyData] = await readyPromise;
		expect(JSON.parse(Buffer.from(readyData as Buffer).toString('utf8'))).toMatchObject({ t: 'ready', protocol: 2, deviceId });
		const wsClosed = new Promise<void>((resolve) => ws.once('close', () => resolve()));
		ws.close();
		await wsClosed;

		const impostorKey = newKeyPair().privateKey;
		const impostor = await gateway.store.addHostedDevice(userId, 'Other native connector', publicKeyB64u(impostorKey), 'test');
		const mismatched = new WebSocket(`wss://127.0.0.1:${nativePort}/v1/connect`, [], {
			cert: await readFile(clientCertificate), key: await readFile(clientKey), ca: serverCertPem
		} as never);
		mismatched.on('error', () => {});
		const mismatchedHello = once(mismatched, 'message');
		const [mismatchedData] = await mismatchedHello;
		const rejected = once(mismatched, 'close');
		const mismatchedHelloJson = JSON.parse(Buffer.from(mismatchedData as Buffer).toString('utf8'));
		mismatched.send(JSON.stringify({ t: 'auth', protocol: 2, deviceId: impostor.id, sig: sign(impostorKey, connectMessage(mismatchedHelloJson.nonce, impostor.id)), agent: { name: 'mTLS mismatch', version: '1' }, features: [], pins: [] }));
		const [closeCode] = await rejected;
		expect(closeCode).toBe(4401);

		const sockets = [...Object.values(agent.sockets).flat(), ...Object.values(agent.freeSockets).flat()];
		expect(sockets.length).toBeGreaterThan(0);
		const live = sockets[0]!;
		const closed = new Promise<void>((resolve) => live.once('close', () => resolve()));
		const revoked = await authority.revoke(serial, userId);
		expect(revoked).toBeDefined();
		gateway.revokeMtls(serial);
		await Promise.race([closed, new Promise((_, reject) => setTimeout(() => reject(new Error('revoked TLS socket stayed open')), 1000))]);
		expect(live.destroyed).toBe(true);
		const denied = await get('/healthz');
		expect(denied.status).toBe(401);
		expect(denied.body).toContain('certificate revoked or invalid');
	});

	it('rejects clients without a certificate at the TLS handshake', async () => {
		await expect(get('/healthz', false)).rejects.toThrow();
	});
});
