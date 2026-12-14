import { execFileSync } from 'node:child_process';
import https from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { handleDeviceMtls } from '../src/gateway/device-mtls.js';
import { MtlsAuthority, mtlsCsrMessage, mtlsRevokeMessage } from '../src/gateway/mtls.js';
import { createGatewayRuntime, type GatewayRuntime } from '../src/gateway/runtime.js';
import { connectMessage, sign, unpairMessage } from '../src/protocol.js';
import { freePort, once } from './helpers.js';

let directory: string;
let runtime: GatewayRuntime;
let origin: string;
let nativePort: number;
let serverCertPem: Buffer;
let authority: MtlsAuthority;
let userId: string;

function makeCsr(name: string): Promise<{ key: string; csr: string }> {
	const key = path.join(directory, `${name}.key`);
	const csr = path.join(directory, `${name}.csr`);
	execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csr, '-subj', `/CN=${name}`], { stdio: 'ignore' });
	return Promise.all([readFile(key, 'utf8'), readFile(csr, 'utf8')]).then(([keyPem, csrPem]) => ({ key: keyPem, csr: csrPem }));
}

function post(pathname: string, body: unknown): Promise<Response> {
	return fetch(`${origin}${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
}

function nativeHealthz(agent: https.Agent): Promise<number> {
	return new Promise((resolve, reject) => {
		const req = https.request({ hostname: '127.0.0.1', port: nativePort, path: '/healthz', method: 'GET', ca: serverCertPem, agent }, (res) => {
			res.resume();
			res.on('end', () => resolve(res.statusCode ?? 0));
		});
		req.on('error', reject);
		req.end();
	});
}

beforeAll(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'whc-device-trust-'));
	const caDirectory = path.join(directory, 'ca');
	({ authority } = await MtlsAuthority.initialize(caDirectory));
	const serverCert = path.join(directory, 'server.crt');
	const serverKey = path.join(directory, 'server.key');
	execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCert, '-days', '1', '-sha256', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
	serverCertPem = await readFile(serverCert);
	const mainPort = await freePort();
	nativePort = await freePort();
	origin = `http://127.0.0.1:${mainPort}`;
	const config = loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(mainPort) });
	config.nativeMtls = { caDirectory, host: '127.0.0.1', port: nativePort, serverCertificate: serverCert, serverKey };
	runtime = await createGatewayRuntime(config, {
		handlers: {
			handleRequest: (req, res, ip, pathname) => handleDeviceMtls(runtime, req, res, pathname, ip)
		}
	});
	await runtime.listen(mainPort, '127.0.0.1');
	const owner = await runtime.store.createUser('Device trust owner', false);
	userId = owner.id;
}, 60_000);

afterAll(async () => {
	await runtime?.close();
	if (directory) await rm(directory, { recursive: true, force: true });
});

describe('headless device trust', () => {
	it('unpairing closes the connector, live native sockets and issued certificates', async () => {
		const privateKey = newKeyPair().privateKey;
		const device = await runtime.store.addHostedDevice(userId, 'Unpair target', publicKeyB64u(privateKey), 'test');
		const { key: keyPem, csr } = await makeCsr('unpair-target');
		const issued = await authority.issue(csr, device.id, userId, 'machine-connector');
		const certificate = Buffer.from(issued.certificate);
		const clientCert = { cert: certificate, key: Buffer.from(keyPem), ca: serverCertPem };
		const agent = new https.Agent({ keepAlive: true, ...clientCert });
		try {
			const ws = new WebSocket(`wss://127.0.0.1:${nativePort}/v1/connect`, [], clientCert as never);
			ws.on('error', () => {});
			const [helloData] = await once(ws, 'message');
			const hello = JSON.parse(Buffer.from(helloData as Buffer).toString('utf8'));
			const ready = once(ws, 'message');
			ws.send(JSON.stringify({ t: 'auth', protocol: 2, deviceId: device.id, sig: sign(privateKey, connectMessage(hello.nonce, device.id)), agent: { name: 'unpair', version: '1' }, features: [], pins: [] }));
			await ready;

			expect(await nativeHealthz(agent)).toBe(200);
			const live = [...Object.values(agent.sockets).flat(), ...Object.values(agent.freeSockets).flat()][0]!;
			expect(live).toBeDefined();
			const liveClosed = new Promise<void>((resolve) => live.once('close', () => resolve()));
			const wsClosed = once<number>(ws, 'close');

			const ts = Date.now();
			const response = await post('/v1/device/unpair', { deviceId: device.id, ts, sig: sign(privateKey, unpairMessage(device.id, ts)) });
			expect(response.status).toBe(204);

			const [code] = await wsClosed;
			expect(code).toBe(4403);
			await Promise.race([liveClosed, new Promise((_, reject) => setTimeout(() => reject(new Error('native socket stayed open after unpair')), 2000))]);
			expect(live.destroyed).toBe(true);
			const record = await authority.certificate(issued.serial);
			expect(record?.revokedAt).toBeTruthy();
		} finally {
			agent.destroy();
		}
	});

	it('revokes only the paired device\'s own certificates, authorized by its device key', async () => {
		const privateKey = newKeyPair().privateKey;
		const device = await runtime.store.addHostedDevice(userId, 'Headless device', publicKeyB64u(privateKey), 'test');
		const other = await runtime.store.addHostedDevice(userId, 'Other device', publicKeyB64u(newKeyPair().privateKey), 'test');
		const own = await makeCsr('headless-own');
		const ownIssued = await authority.issue(own.csr, device.id, userId, 'wheelhouse-client');
		const foreign = await makeCsr('headless-foreign');
		const foreignIssued = await authority.issue(foreign.csr, other.id, userId, 'wheelhouse-client');

		const crossDevice = await post('/v1/mtls/revoke', {
			deviceId: device.id,
			serial: foreignIssued.serial,
			deviceSignature: sign(privateKey, mtlsRevokeMessage(device.id, foreignIssued.serial))
		});
		expect(crossDevice.status).toBe(404);
		expect((await authority.certificate(foreignIssued.serial))?.revokedAt).toBeFalsy();

		const forged = await post('/v1/mtls/revoke', {
			deviceId: device.id,
			serial: ownIssued.serial,
			deviceSignature: sign(newKeyPair().privateKey, mtlsRevokeMessage(device.id, ownIssued.serial))
		});
		expect(forged.status).toBe(401);
		expect((await authority.certificate(ownIssued.serial))?.revokedAt).toBeFalsy();

		const revoked = await post('/v1/mtls/revoke', {
			deviceId: device.id,
			serial: ownIssued.serial,
			deviceSignature: sign(privateKey, mtlsRevokeMessage(device.id, ownIssued.serial))
		});
		expect(revoked.status).toBe(200);
		expect((await authority.certificate(ownIssued.serial))?.revokedAt).toBeTruthy();
	});

	it('does not issue certificates headlessly, even with a valid device signature', async () => {
		const privateKey = newKeyPair().privateKey;
		const device = await runtime.store.addHostedDevice(userId, 'Enroll attempt', publicKeyB64u(privateKey), 'test');
		const csr = await makeCsr('headless-enroll');
		const attempt = await post('/v1/mtls/enroll', {
			deviceId: device.id,
			role: 'wheelhouse-client',
			csr: csr.csr,
			deviceSignature: sign(privateKey, mtlsCsrMessage(device.id, csr.csr))
		});
		expect(attempt.status).toBe(404);
	});
});
