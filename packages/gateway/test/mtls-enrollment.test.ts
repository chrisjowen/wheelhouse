import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { MtlsAuthority, mtlsCsrMessage } from '../src/gateway/mtls.js';
import { sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, pairMachine, stepupField, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

let directory: string;
let gateway: Gateway;
let flow: Flow;
let origin: string;
let connector: Awaited<ReturnType<typeof pairMachine>>;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;

beforeAll(async () => {
	directory = await mkdtemp(path.join(os.tmpdir(), 'whc-mtls-enroll-'));
	const caDirectory = path.join(directory, 'ca');
	await MtlsAuthority.initialize(caDirectory);
	const serverCertificate = path.join(directory, 'server.crt');
	const serverKey = path.join(directory, 'server.key');
	execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', serverKey, '-out', serverCertificate, '-days', '1', '-sha256', '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-addext', 'extendedKeyUsage=serverAuth'], { stdio: 'ignore' });
	const mainPort = await freePort();
	const nativePort = await freePort();
	origin = `http://mtls-enroll.test:${mainPort}`;
	const config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(mainPort) });
	config.nativeMtls = { caDirectory, host: '127.0.0.1', port: nativePort, serverCertificate, serverKey };
	gateway = await createGateway(config);
	await gateway.listen(mainPort, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'mTLS' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'mTLS test');
	connector = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 2 });
}, 60_000);

afterAll(async () => {
	connector?.connector.stop();
	await gateway?.close();
	await app?.close();
	if (directory) await rm(directory, { recursive: true, force: true });
});

describe('passkey-confirmed mTLS enrollment', () => {
	it('issues a short-lived certificate only for the enrolled device CSR and supports rotation/revocation', async () => {
		const key = path.join(directory, 'client.key');
		const csrFile = path.join(directory, 'client.csr');
		execFileSync('openssl', ['req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', csrFile, '-subj', '/CN=Wheelhouse native client'], { stdio: 'ignore' });
		const csr = await readFile(csrFile, 'utf8');
		const deviceSignature = sign(connector.privateKey, mtlsCsrMessage(connector.deviceId, csr));
		const invalid = await flow.browser.request(`${origin}/v1/mtls/enroll`, { json: { deviceId: connector.deviceId, role: 'wheelhouse-client', csr, deviceSignature: 'forged' } });
		expect(invalid.status).toBe(401);

		const enrollment = await flow.browser.request(`${origin}/v1/mtls/enroll`, {
			json: { deviceId: connector.deviceId, role: 'wheelhouse-client', csr, deviceSignature, stepup: await stepupField(flow) }
		});
		expect(enrollment.status).toBe(201);
		const first = JSON.parse(enrollment.text);
		expect(first.certificate).toContain('BEGIN CERTIFICATE');
		expect(first.expiresAt - Date.now()).toBeLessThanOrEqual(24 * 60 * 60_000);
		expect(await gateway.mtlsAuthority?.isRevoked(first.serial)).toBe(false);

		const rotated = await flow.browser.request(`${origin}/v1/mtls/enroll`, {
			json: { deviceId: connector.deviceId, role: 'wheelhouse-client', csr, deviceSignature, previousSerial: first.serial, stepup: await stepupField(flow) }
		});
		expect(rotated.status).toBe(201);
		const second = JSON.parse(rotated.text);
		expect(second.serial).not.toBe(first.serial);
		expect(await gateway.mtlsAuthority?.isRevoked(first.serial)).toBe(true);

		const revoked = await flow.browser.request(`${origin}/v1/mtls/revoke`, { json: { serial: second.serial, stepup: await stepupField(flow) } });
		expect(revoked.status).toBe(200);
		expect(await gateway.mtlsAuthority?.isRevoked(second.serial)).toBe(true);
	});
});
