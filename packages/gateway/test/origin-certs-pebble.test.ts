// Machine origin certificates against a real ACME CA (protocol.md §12.2): Pebble, Let's Encrypt's
// test CA, validating DNS-01 against pebble-challtestsrv's DNS. Runs when both binaries are on PATH
// or in WHC_PEBBLE_DIR (`go install github.com/letsencrypt/pebble/v2/cmd/...@latest`); skipped otherwise.
import crypto from 'node:crypto';
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { Resolver } from 'node:dns/promises';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import https from 'node:https';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { AcmeClient, type DnsAdapter } from '../src/gateway/acme.js';
import { createGatewayRuntime, type GatewayRuntime } from '../src/gateway/runtime.js';
import { certRequestMessage, sign } from '../src/protocol.js';
import type { DeviceLink } from '../src/relay/hub.js';
import { AcmeAuthority, type OriginCertificates } from '../src/relay/origin-certs.js';
import { certificateDnsNames, createCertificateRequest, pemCertificates, spkiSha256, toPem } from '../src/x509.js';
import { freePort } from './helpers.js';
import { pairedDevice, sealedConnector, until } from './origin-ca.js';

function binary(name: string): string | undefined {
	const dir = process.env.WHC_PEBBLE_DIR;
	if (dir) return existsSync(path.join(dir, name)) ? path.join(dir, name) : undefined;
	try {
		return execFileSync('which', [name], { encoding: 'utf8' }).trim() || undefined;
	} catch {
		return undefined;
	}
}
const pebbleBin = binary('pebble');
const challBin = binary('pebble-challtestsrv');

/** pebble-challtestsrv's management API: the DNS writer a gateway would point at Route 53 instead. */
class ChallTestSrvDns implements DnsAdapter {
	readonly writes: string[] = [];
	constructor(private readonly management: string) {}
	async present(name: string, values: string[]) {
		this.writes.push(name);
		for (const value of values) await this.post('/set-txt', { host: `${name}.`, value });
	}
	async cleanup(name: string) {
		await this.post('/clear-txt', { host: `${name}.` });
	}
	private post(p: string, body: unknown): Promise<void> {
		return new Promise((resolve, reject) => {
			const req = http.request(`${this.management}${p}`, { method: 'POST' }, (res) => {
				res.resume();
				res.on('end', () => (res.statusCode === 200 ? resolve() : reject(new Error(`challtestsrv ${p}: ${res.statusCode}`))));
			});
			req.on('error', reject);
			req.end(JSON.stringify(body));
		});
	}
}

function get(url: string, ca: string): Promise<string> {
	return new Promise((resolve, reject) => {
		https.get(url, { ca }, (res) => {
			let body = '';
			res.on('data', (c) => (body += c));
			res.on('end', () => (res.statusCode === 200 ? resolve(body) : reject(new Error(`${url}: ${res.statusCode}`))));
		}).on('error', reject);
	});
}

async function listening(url: string, ca?: string): Promise<void> {
	const end = Date.now() + 20_000;
	for (;;) {
		const up = await new Promise<boolean>((resolve) => {
			const lib = url.startsWith('https') ? https : http;
			const req = lib.get(url, ca ? { ca } : {}, (res) => (res.resume(), resolve(true)));
			req.on('error', () => resolve(false));
		});
		if (up) return;
		if (Date.now() > end) throw new Error(`${url} did not start`);
		await new Promise((r) => setTimeout(r, 100));
	}
}

describe.skipIf(!pebbleBin || !challBin)('origin certificates from Pebble (ACME DNS-01)', () => {
	const children: ChildProcess[] = [];
	let dir: string;
	let gateway: GatewayRuntime;
	let url: string;
	let dns: ChallTestSrvDns;
	let dnsPort: number;
	let pebbleRoot: string;
	const stops: (() => void)[] = [];

	beforeAll(async () => {
		dir = await mkdtemp(path.join(os.tmpdir(), 'whc-pebble-'));
		// Pebble's own HTTPS certificate, for 127.0.0.1.
		await promisify(execFile)('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', 'tls.key', '-out', 'tls.crt', '-days', '2', '-subj', '/CN=pebble', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:localhost'], { cwd: dir });
		const tlsCert = await readFile(path.join(dir, 'tls.crt'), 'utf8');
		const [acmePort, pebbleMgmt, challMgmt] = [await freePort(), await freePort(), await freePort()];
		dnsPort = await freePort();
		await writeFile(path.join(dir, 'pebble.json'), JSON.stringify({ pebble: { listenAddress: `127.0.0.1:${acmePort}`, managementListenAddress: `127.0.0.1:${pebbleMgmt}`, certificate: path.join(dir, 'tls.crt'), privateKey: path.join(dir, 'tls.key'), httpPort: 5002, tlsPort: 5001, ocspResponderURL: '', externalAccountBindingRequired: false } }));
		const start = (bin: string, args: string[]) => {
			const child = spawn(bin, args, { cwd: dir, env: { ...process.env, PEBBLE_VA_NOSLEEP: '1', PEBBLE_WFE_NONCEREJECT: '10' }, stdio: 'ignore' });
			children.push(child);
		};
		start(challBin!, ['-management', `127.0.0.1:${challMgmt}`, '-dnsserver', `127.0.0.1:${dnsPort}`, '-http01', '', '-https01', '', '-tlsalpn01', '', '-doh', '']);
		start(pebbleBin!, ['-config', path.join(dir, 'pebble.json'), '-dnsserver', `127.0.0.1:${dnsPort}`]);
		await listening(`http://127.0.0.1:${challMgmt}/`);
		await listening(`https://127.0.0.1:${acmePort}/dir`, tlsCert);
		pebbleRoot = await get(`https://127.0.0.1:${pebbleMgmt}/roots/0`, tlsCert);

		dns = new ChallTestSrvDns(`http://127.0.0.1:${challMgmt}`);
		const acme = new AcmeClient({ directory: `https://127.0.0.1:${acmePort}/dir`, accountKey: crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, ca: tlsCert, pollMs: 200 });
		const port = await freePort();
		url = `http://gw.test:${port}`;
		gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: url, PORT: String(port) }), { certificateAuthority: new AcmeAuthority(acme, dns, 'm.gw.test') });
		await gateway.listen(port, '127.0.0.1');
	}, 90_000);

	afterAll(async () => {
		for (const stop of stops) stop();
		await gateway?.close();
		for (const child of children) child.kill();
		if (dir) await rm(dir, { recursive: true, force: true });
	});

	it('issues a chain for exactly the machine names, for the key the machine kept', { timeout: 90_000 }, async () => {
		const machine = await pairedDevice(gateway);
		// Pebble logs to no CT log, so this test CA's certificates carry no SCTs.
		const m = await sealedConnector(url, machine, { trust: [pebbleRoot], minScts: 0 });
		stops.push(() => m.connector.stop());
		await until(() => !!m.certificate.current(), 60_000);
		const label = m.certificate.label!;
		const { key, chain } = m.certificate.current()!;
		const certs = pemCertificates(chain);
		expect(certs.length).toBeGreaterThanOrEqual(2);
		expect(certificateDnsNames(certs[0]!).sort()).toEqual([`*.${label}.m.gw.test`, `${label}.m.gw.test`].sort());
		expect(spkiSha256(certs[0]!.publicKey)).toBe(spkiSha256(key));
		// Only the one machine's challenge record was written, and it is gone again.
		expect(new Set(dns.writes)).toEqual(new Set([`_acme-challenge.${label}.m.gw.test`]));
		const resolver = new Resolver();
		resolver.setServers([`127.0.0.1:${dnsPort}`]);
		const left = await resolver.resolveTxt(`_acme-challenge.${label}.m.gw.test`).catch(() => []);
		expect(left).toEqual([]);
	});

	it('refuses a foreign name before anything reaches the CA', async () => {
		const machine = await pairedDevice(gateway);
		const origins = gateway.hub.origins as OriginCertificates;
		const other = await origins.label((await pairedDevice(gateway)).deviceId);
		const writes = dns.writes.length;
		const der = createCertificateRequest(crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey, [`${other}.m.gw.test`, `*.${other}.m.gw.test`]);
		const sent: Record<string, unknown>[] = [];
		const link = { device: await gateway.store.getDevice(machine.deviceId), ip: '127.0.0.1', origin: { label: await origins.label(machine.deviceId), domain: origins.domain }, send: (msg: Record<string, unknown>) => sent.push(msg) } as unknown as DeviceLink;
		await origins.certRequest(link, { t: 'cert.request', ref: crypto.randomUUID(), csr: toPem('CERTIFICATE REQUEST', der), sig: sign(machine.privateKey, certRequestMessage(machine.deviceId, der)) });
		expect(sent[0]).toMatchObject({ t: 'cert.issued', ok: false });
		expect(dns.writes.length).toBe(writes);
	});
});
