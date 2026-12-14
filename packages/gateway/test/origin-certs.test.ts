// Machine origin certificates (protocol.md §12.2): the machine makes its key and keeps it, sends a
// request signed with its device key for exactly its own two names, and checks the chain the gateway
// returns before it uses it. The gateway refuses any other name, and writes only that machine's
// `_acme-challenge` record.
import crypto, { X509Certificate } from 'node:crypto';
import { statSync } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ChangeResourceRecordSetsCommand, GetChangeCommand } from '@aws-sdk/client-route-53';
import { OriginCertificate, chainProblem } from '../src/connector/origin-cert.js';
import { loadConfig } from '../src/config.js';
import { AcmeAuthority, CERT_REQUESTS, OriginCertificates } from '../src/relay/origin-certs.js';
import type { AcmeClient } from '../src/gateway/acme.js';
import { MemoryDns, Route53Dns, scopedDns } from '../src/gateway/dns.js';
import { createGatewayRuntime, type GatewayRuntime } from '../src/gateway/runtime.js';
import { certRequestMessage, sign } from '../src/protocol.js';
import { AUTH_TIMEOUT_MS, type DeviceLink } from '../src/relay/hub.js';
import { createCertificateRequest, embeddedSctCount, fromPem, parseCertificateRequest, pemCertificates, spkiSha256, toPem } from '../src/x509.js';
import { freePort } from './helpers.js';
import { localCa, pairedDevice, sealedConnector, until, type LocalCa } from './origin-ca.js';

const p256 = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const LABEL = 'abcdefghijklmnopqrst';
const NAMES = [`${LABEL}.m.gw.test`, `*.${LABEL}.m.gw.test`];

describe('certificate requests (x509.ts)', () => {
	it('builds a request that names exactly the given DNS names and verifies with its own key', () => {
		const key = p256();
		const parsed = parseCertificateRequest(createCertificateRequest(key, NAMES));
		expect(parsed.names).toEqual(NAMES);
		expect(spkiSha256(parsed.publicKey)).toBe(spkiSha256(key));
	});

	it('refuses a request whose signature does not match its key', () => {
		const der = createCertificateRequest(p256(), NAMES);
		der[der.length - 5] ^= 0xff;
		expect(() => parseCertificateRequest(der)).toThrow();
	});

	it('round-trips PEM and counts embedded SCTs', async () => {
		const ca = await localCa();
		try {
			const der = createCertificateRequest(p256(), NAMES);
			const csr = toPem('CERTIFICATE REQUEST', der);
			expect(fromPem('CERTIFICATE REQUEST', csr)).toEqual(der);
			expect(fromPem('CERTIFICATE', csr)).toBeUndefined();
			expect(embeddedSctCount(new X509Certificate(await ca.sign(csr, { scts: 3 })))).toBe(3);
			expect(embeddedSctCount(new X509Certificate(await ca.sign(csr, { scts: 0 })))).toBe(0);
		} finally {
			await ca.close();
		}
	});
});

describe('checking the returned chain (§12.2 step 5)', () => {
	let ca: LocalCa;
	const key = p256();
	const csr = toPem('CERTIFICATE REQUEST', createCertificateRequest(key, NAMES));
	const checks = () => ({ now: Date.now(), trust: [ca.root], minScts: 2 });
	beforeAll(async () => {
		ca = await localCa();
	}, 60_000);
	afterAll(() => ca.close());

	it('takes a chain for its key and names that leads to a trusted root', async () => {
		expect(chainProblem(await ca.sign(csr), key, NAMES, checks())).toBeUndefined();
	});

	it('refuses a certificate for another key', async () => {
		expect(chainProblem(await ca.sign(csr), p256(), NAMES, checks())).toMatch(/key/);
	});

	it('refuses a certificate for other names, or for one more name', async () => {
		expect(chainProblem(await ca.sign(csr, { names: [NAMES[0]!] }), key, NAMES, checks())).toMatch(/names/);
		expect(chainProblem(await ca.sign(csr, { names: [...NAMES, 'gw.test'] }), key, NAMES, checks())).toMatch(/names/);
	});

	it('refuses a certificate without serverAuth, or with fewer than two SCTs', async () => {
		expect(chainProblem(await ca.sign(csr, { serverAuth: false }), key, NAMES, checks())).toMatch(/TLS servers/);
		expect(chainProblem(await ca.sign(csr, { scts: 1 }), key, NAMES, checks())).toMatch(/signed certificate timestamps/);
	});

	it('refuses a chain that leads to no trusted root, or is not valid now', async () => {
		const other = await localCa();
		try {
			expect(chainProblem(await other.sign(csr), key, NAMES, checks())).toMatch(/trusted root/);
		} finally {
			await other.close();
		}
		expect(chainProblem(await ca.sign(csr, { days: 1 }), key, NAMES, { ...checks(), now: Date.now() + 2 * 86_400_000 })).toMatch(/not valid now/);
	});
});

describe('the gateway answering cert.request', () => {
	let gateway: GatewayRuntime;
	let ca: LocalCa;
	let entitled = true;
	let origins: OriginCertificates;
	let machine: Awaited<ReturnType<typeof pairedDevice>>;
	let label: string;

	beforeAll(async () => {
		ca = await localCa();
		gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: 'http://gw.test:1' }), { certificateAuthority: ca, handlers: { allowSealedRelay: async () => entitled } });
		origins = gateway.hub.origins as OriginCertificates;
		machine = await pairedDevice(gateway);
		label = await origins.label(machine.deviceId);
	}, 60_000);
	afterAll(async () => {
		await gateway?.close();
		await ca?.close();
	});

	/** A link for the paired machine that records what the gateway answers. */
	const fakeLink = async (deviceId = machine.deviceId, l = label) => {
		const sent: Record<string, unknown>[] = [];
		const device = (await gateway.store.getDevice(deviceId))!;
		return { link: { device, ip: '127.0.0.1', origin: { label: l, domain: origins.domain }, send: (m: Record<string, unknown>) => sent.push(m) } as unknown as DeviceLink, sent };
	};
	const request = (names: string[], key = p256(), signer = machine.privateKey, deviceId = machine.deviceId) => {
		const der = createCertificateRequest(key, names);
		return { t: 'cert.request', ref: crypto.randomUUID(), csr: toPem('CERTIFICATE REQUEST', der), sig: sign(signer, certRequestMessage(deviceId, der)) };
	};
	const ask = async (msg: Record<string, unknown>) => {
		const { link, sent } = await fakeLink();
		await origins.certRequest(link, msg);
		return sent[0]!;
	};

	it('keeps one label per device, under m.<GATEWAY host>', async () => {
		expect(origins.domain).toBe('m.gw.test');
		expect(label).toMatch(/^[a-z2-7]{20}$/);
		expect(await origins.label(machine.deviceId)).toBe(label);
		const other = await pairedDevice(gateway);
		expect(await origins.label(other.deviceId)).not.toBe(label);
	});

	it('refuses a foreign name without ordering anything', async () => {
		const before = ca.orders.length;
		const other = await pairedDevice(gateway);
		const otherLabel = await origins.label(other.deviceId);
		for (const names of [
			[`${otherLabel}.m.gw.test`, `*.${otherLabel}.m.gw.test`], // another device's label
			[`${label}.m.gw.test`, `*.${label}.m.gw.test`, 'gw.test'], // one name more
			[`${label}.m.gw.test`], // one name fewer
			[`${label}.m.gw.test`, `*.m.gw.test`] // the whole machine domain
		]) {
			const answer = await ask(request(names));
			expect(answer).toMatchObject({ t: 'cert.issued', ok: false });
			expect(String(answer.reason)).toContain('must name exactly');
		}
		expect(ca.orders.length).toBe(before);
	});

	it('refuses a request the device key did not sign, or with a key that is not P-256', async () => {
		expect(await ask(request([`${label}.m.gw.test`, `*.${label}.m.gw.test`], p256(), crypto.generateKeyPairSync('ed25519').privateKey))).toMatchObject({ ok: false, reason: 'the device key did not sign this request' });
		const p384 = crypto.generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey;
		const der = createCertificateRequest(p384, [`${label}.m.gw.test`, `*.${label}.m.gw.test`]);
		expect(await ask({ t: 'cert.request', ref: crypto.randomUUID(), csr: toPem('CERTIFICATE REQUEST', der), sig: sign(machine.privateKey, certRequestMessage(machine.deviceId, der)) })).toMatchObject({ ok: false, reason: 'the key must be ECDSA P-256' });
	});

	it('refuses an owner without remotes.sealed', async () => {
		entitled = false;
		try {
			expect(await ask(request([`${label}.m.gw.test`, `*.${label}.m.gw.test`]))).toMatchObject({ ok: false, reason: expect.stringContaining('not available') });
		} finally {
			entitled = true;
		}
	});

	it(`issues, records only the key's hash, and refuses with rate_limited past ${CERT_REQUESTS} a week`, async () => {
		const fresh = await pairedDevice(gateway);
		const l = await origins.label(fresh.deviceId);
		const names = [`${l}.m.gw.test`, `*.${l}.m.gw.test`];
		const { link, sent } = await fakeLink(fresh.deviceId, l);
		for (let i = 0; i < CERT_REQUESTS; i++) {
			const key = p256();
			await origins.certRequest(link, request(names, key, fresh.privateKey, fresh.deviceId));
			expect(sent.at(-1)).toMatchObject({ t: 'cert.issued', ok: true });
			expect(spkiSha256(pemCertificates(String(sent.at(-1)!.chain))[0]!.publicKey)).toBe(spkiSha256(key));
		}
		await origins.certRequest(link, request(names, p256(), fresh.privateKey, fresh.deviceId));
		expect(sent.at(-1)).toMatchObject({ ok: false, reason: 'rate_limited' });
		const rows = await gateway.store.listMachineCertificates(fresh.deviceId);
		expect(rows).toHaveLength(CERT_REQUESTS);
		expect(rows[0]).toMatchObject({ names: names.join(' '), spki_sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
	});
});

describe('a connector with a sealed origin', { timeout: 30_000 }, () => {
	let gateway: GatewayRuntime;
	let ca: LocalCa;
	let url: string;
	const stops: (() => void)[] = [];

	beforeAll(async () => {
		ca = await localCa();
		const port = await freePort();
		url = `http://gw.test:${port}`;
		gateway = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: url, PORT: String(port) }), { certificateAuthority: ca });
		await gateway.listen(port, '127.0.0.1');
	}, 60_000);
	afterAll(async () => {
		for (const stop of stops) stop();
		await gateway?.close();
		await ca?.close();
	});

	it('gets a certificate for its own names, and its key never leaves the machine', async () => {
		const machine = await pairedDevice(gateway);
		// Everything the gateway hears from any connector.
		const heard: string[] = [];
		const onText = (gateway.hub as unknown as { onText: (link: DeviceLink, buf: Buffer) => void }).onText.bind(gateway.hub);
		const spy = vi.spyOn(gateway.hub as unknown as { onText: (link: DeviceLink, buf: Buffer) => void }, 'onText').mockImplementation((link, buf) => {
			heard.push(buf.toString('utf8'));
			onText(link, buf);
		});
		try {
			const m = await sealedConnector(url, machine, { trust: [ca.root] });
			stops.push(() => m.connector.stop());
			const link = gateway.hub.link(machine.deviceId)!;
			expect(link.features).toContain('sealed-origin');
			const label = await gateway.store.machineLabel(machine.deviceId);
			expect(link.origin).toEqual({ label, domain: 'm.gw.test' });
			await until(() => !!m.certificate.current());
			expect(m.certificate.label).toBe(label);
			expect(ca.orders).toContainEqual({ label, names: [`${label}.m.gw.test`, `*.${label}.m.gw.test`] });

			const current = m.certificate.current()!;
			// The key on disk is the one the certificate is for, readable only by the machine's user.
			expect(statSync(path.join(m.dir, 'key.pem')).mode & 0o777).toBe(0o600);
			expect(spkiSha256(pemCertificates(current.chain)[0]!.publicKey)).toBe(spkiSha256(current.key));
			expect(m.certificate.keys.map((k) => k.spki)).toContain(spkiSha256(current.key));
			// Nothing the gateway heard carries the private key, in any encoding.
			const jwk = current.key.export({ format: 'jwk' });
			const pkcs8 = current.key.export({ format: 'der', type: 'pkcs8' });
			const secrets = [jwk.d!, Buffer.from(jwk.d!, 'base64url').toString('hex'), Buffer.from(jwk.d!, 'base64url').toString('base64'), pkcs8.toString('base64').slice(0, 40)];
			expect(heard.some((h) => h.includes('cert.request'))).toBe(true);
			for (const s of secrets) expect(heard.join('\n')).not.toContain(s);
			// The gateway recorded the public key's hash, never more.
			const [row] = await gateway.store.listMachineCertificates(machine.deviceId);
			expect(row!.spki_sha256).toBe(spkiSha256(current.key));
		} finally {
			spy.mockRestore();
		}
	});

	it('keeps its first label and refuses another one', async () => {
		const machine = await pairedDevice(gateway);
		const dir = await mkdtemp(path.join(os.tmpdir(), 'whc-origin-machine-'));
		await writeFile(path.join(dir, 'state.json'), JSON.stringify({ label: 'zzzzzzzzzzzzzzzzzzzz', keys: [] }));
		const before = ca.orders.length;
		const m = await sealedConnector(url, machine, { dir, trust: [ca.root] });
		stops.push(() => m.connector.stop());
		expect(m.logs.join('\n')).toContain('pair it again to change it');
		await new Promise((r) => setTimeout(r, 200));
		expect(ca.orders.length).toBe(before);
		expect(m.certificate.current()).toBeUndefined();
	});

	it('refuses a returned chain it cannot use, and keeps serving nothing', async () => {
		const machine = await pairedDevice(gateway);
		// Trusts another root: the gateway's chain leads nowhere it trusts.
		const other = await localCa();
		try {
			const m = await sealedConnector(url, machine, { trust: [other.root] });
			stops.push(() => m.connector.stop());
			await until(() => m.logs.some((l) => l.includes('refused the origin certificate')));
			expect(m.logs.join('\n')).toContain('does not lead to a trusted root');
			expect(m.certificate.current()).toBeUndefined();
		} finally {
			await other.close();
		}
	});

	it('says so, and asks for nothing, on a gateway that does not take sealed-origin', async () => {
		const port = await freePort();
		const plain = await createGatewayRuntime(loadConfig({ WHC_PUBLIC_URL: `http://gw.test:${port}`, PORT: String(port) }));
		await plain.listen(port, '127.0.0.1');
		try {
			const machine = await pairedDevice(plain);
			const m = await sealedConnector(`http://gw.test:${port}`, machine, { trust: [ca.root] });
			stops.push(() => m.connector.stop());
			expect(plain.hub.link(machine.deviceId)!.features).not.toContain('sealed-origin');
			expect(m.logs.join('\n')).toContain('does not support sealed origins');
			expect(m.certificate.label).toBeUndefined();
		} finally {
			await plain.close();
		}
	});

	it(
		'does not drop a legitimately-authenticating connector while sealing its origin outlasts the auth timer',
		{ timeout: AUTH_TIMEOUT_MS + 15_000 },
		async () => {
			const machine = await pairedDevice(gateway);
			const original = gateway.store.sealOrigin.bind(gateway.store);
			const sealOrigin = vi.spyOn(gateway.store, 'sealOrigin').mockImplementation(async (deviceId) => {
				await new Promise((r) => setTimeout(r, AUTH_TIMEOUT_MS + 2_000));
				return original(deviceId);
			});
			try {
				const m = await sealedConnector(url, machine, { trust: [ca.root] });
				stops.push(() => m.connector.stop());
				// authenticate() already resolved and the auth timer was cleared before this slow
				// lookup started, so the socket must still be open and online once it finishes.
				await until(() => !!gateway.hub.link(machine.deviceId), AUTH_TIMEOUT_MS + 10_000);
				const link = gateway.hub.link(machine.deviceId)!;
				expect(link.features).toContain('sealed-origin');
				expect(m.logs.join('\n')).not.toContain('auth timeout');
			} finally {
				sealOrigin.mockRestore();
			}
		}
	);
});

describe('renewal at two thirds of the lifetime', () => {
	it('asks again once two thirds of its certificate lifetime have passed, and not before', async () => {
		const ca = await localCa();
		try {
			const dir = await mkdtemp(path.join(os.tmpdir(), 'whc-origin-renew-'));
			const key = p256();
			const chain = await ca.sign(toPem('CERTIFICATE REQUEST', createCertificateRequest(key, NAMES)), { days: 3 });
			await writeFile(path.join(dir, 'key.pem'), key.export({ format: 'pem', type: 'pkcs8' }) as string, { mode: 0o600 });
			await writeFile(path.join(dir, 'chain.pem'), chain);
			await writeFile(path.join(dir, 'state.json'), JSON.stringify({ label: LABEL, keys: [] }));
			const leaf = pemCertificates(chain)[0]!;
			const lifetime = Date.parse(leaf.validTo) - Date.parse(leaf.validFrom);
			const sent: Record<string, unknown>[] = [];
			const transport = { deviceId: 'device', sign: () => 'sig', send: (m: Record<string, unknown>) => sent.push(m) };

			const early = new OriginCertificate({ dir, trust: [ca.root], log: () => {}, now: () => Date.parse(leaf.validFrom) + lifetime / 2 });
			early.ready({ label: LABEL, domain: 'm.gw.test' }, 'gw.test', transport);
			await new Promise((r) => setTimeout(r, 50));
			expect(early.current()).toBeDefined();
			expect(sent).toHaveLength(0);
			early.stop();

			const due = new OriginCertificate({ dir, trust: [ca.root], log: () => {}, now: () => Date.parse(leaf.validFrom) + (lifetime * 2) / 3 + 1000 });
			due.ready({ label: LABEL, domain: 'm.gw.test' }, 'gw.test', transport);
			await until(() => sent.length === 1);
			expect(sent[0]).toMatchObject({ t: 'cert.request' });
			// A new key for the new certificate (§12.2 step 1).
			const asked = parseCertificateRequest(fromPem('CERTIFICATE REQUEST', String(sent[0]!.csr))!);
			expect(asked.names).toEqual(NAMES);
			expect(spkiSha256(asked.publicKey)).not.toBe(spkiSha256(key));
			due.stop();
		} finally {
			await ca.close();
		}
	});
});

describe('DNS writers', () => {
	it('write only the one machine challenge record', async () => {
		const dns = new MemoryDns();
		const scoped = scopedDns('m.gw.test', dns);
		await scoped.present(`_acme-challenge.${LABEL}.m.gw.test`, ['a', 'b']);
		expect(dns.records.get(`_acme-challenge.${LABEL}.m.gw.test`)).toEqual(['a', 'b']);
		for (const name of ['_acme-challenge.gw.test', `_acme-challenge.m.gw.test`, `${LABEL}.m.gw.test`, `_acme-challenge.${LABEL}.m.evil.test`, `_acme-challenge.x.${LABEL}.m.gw.test`]) {
			await expect(scoped.present(name, ['x'])).rejects.toThrow('outside the machine domain');
		}
	});

	it('AcmeAuthority lets the CA write only the ordering machine’s record', async () => {
		const dns = new MemoryDns();
		const order = vi.fn(async (_names: string[], _csr: Buffer, writer: { present(n: string, v: string[]): Promise<void> }) => {
			await expect(writer.present(`_acme-challenge.bcdefghijklmnopqrstu.m.gw.test`, ['x'])).rejects.toThrow('another name');
			await writer.present(`_acme-challenge.${LABEL}.m.gw.test`, ['ok']);
			return 'chain';
		});
		const authority = new AcmeAuthority({ order } as unknown as AcmeClient, dns, 'm.gw.test');
		expect(await authority.issue({ label: LABEL, names: NAMES, csr: Buffer.alloc(0) })).toBe('chain');
		expect(dns.log.map((l) => l.name)).toEqual([`_acme-challenge.${LABEL}.m.gw.test`]);
	});

	it('Route 53: upserts quoted values, waits until INSYNC, and deletes them afterwards', async () => {
		const sentCommands: unknown[] = [];
		let polls = 0;
		const client = {
			send: async (command: unknown) => {
				sentCommands.push(command);
				if (command instanceof GetChangeCommand) return { ChangeInfo: { Id: 'c1', Status: ++polls < 2 ? 'PENDING' : 'INSYNC' } };
				return { ChangeInfo: { Id: 'c1', Status: 'PENDING' } };
			}
		};
		const dns = new Route53Dns('Z123', client, { pollMs: 1 });
		const name = `_acme-challenge.${LABEL}.m.gw.test`;
		await dns.present(name, ['v1', 'v2']);
		const upsert = (sentCommands[0] as ChangeResourceRecordSetsCommand).input;
		expect(upsert.HostedZoneId).toBe('Z123');
		expect(upsert.ChangeBatch!.Changes![0]).toMatchObject({ Action: 'UPSERT', ResourceRecordSet: { Name: name, Type: 'TXT', ResourceRecords: [{ Value: '"v1"' }, { Value: '"v2"' }] } });
		expect(polls).toBe(2);
		await dns.cleanup(name, ['v1', 'v2']);
		expect((sentCommands.at(-1) as ChangeResourceRecordSetsCommand).input.ChangeBatch!.Changes![0]!.Action).toBe('DELETE');

		const gone = new Route53Dns('Z123', { send: async () => Promise.reject(Object.assign(new Error('not found'), { name: 'InvalidChangeBatch' })) });
		await expect(gone.cleanup(name, ['v1'])).resolves.toBeUndefined();
	});
});
