// Release settings the Helm chart and Compose install pass through the environment: the source link
// AGPL-3.0 section 13 requires (/source), the optional native mTLS listener (protocol.md §11.5) and
// the listener for machines' own origins (§12.3).
import http from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig, machineOrigin, startupWarnings } from '../src/config.js';
import { buildRuntimeConfig } from '../src/gateway/cli.js';
import { createGateway, type Gateway } from '../src/server.js';
import { freePort } from './helpers.js';

const SOURCE = 'https://source.test/wheelhouse-gateway/tree/0123456789abcdef0123456789abcdef01234567';

function get(port: number, host: string, path: string): Promise<{ status: number; location?: string; body: string }> {
	return new Promise((resolve, reject) => {
		const req = http.request({ host: '127.0.0.1', port, path, headers: { host } }, (res) => {
			const chunks: Buffer[] = [];
			res.on('data', (chunk: Buffer) => chunks.push(chunk));
			res.on('end', () => resolve({ status: res.statusCode ?? 0, location: res.headers.location, body: Buffer.concat(chunks).toString('utf8') }));
		});
		req.on('error', reject);
		req.end();
	});
}

describe('source link settings', () => {
	const env = { WHC_PUBLIC_URL: 'https://gateway.test' };

	it('reads WHC_SOURCE_URL and warns at startup when it is unset', () => {
		expect(loadConfig({ ...env, WHC_SOURCE_URL: SOURCE }).sourceUrl).toBe(SOURCE);
		expect(startupWarnings(loadConfig(env)).some((w) => w.includes('WHC_SOURCE_URL'))).toBe(true);
		expect(startupWarnings(loadConfig({ ...env, WHC_SOURCE_URL: SOURCE })).some((w) => w.includes('WHC_SOURCE_URL'))).toBe(false);
	});

	it('refuses a source link that is not an http(s) URL or carries credentials', () => {
		for (const value of ['ftp://source.test/x', 'not a url', 'https://user:pass@source.test/x']) {
			expect(() => loadConfig({ ...env, WHC_SOURCE_URL: value })).toThrow('WHC_SOURCE_URL');
		}
	});

	it('gives the headless Gateway the same source link', () => {
		const runtime = buildRuntimeConfig({ version: 1, publicUrl: 'https://gateway.test' }, '/tmp', undefined, { WHC_SOURCE_URL: SOURCE });
		expect(runtime.config.sourceUrl).toBe(SOURCE);
	});
});

describe('native mTLS settings', () => {
	const env = { WHC_PUBLIC_URL: 'https://gateway.test' };
	const files = { WHC_NATIVE_MTLS_CA_DIR: '/var/lib/gateway/mtls-ca', WHC_NATIVE_MTLS_CERT_FILE: '/run/native/tls.crt', WHC_NATIVE_MTLS_KEY_FILE: '/run/native/tls.key' };

	it('stays off without any native mTLS setting', () => {
		expect(loadConfig(env).nativeMtls).toBeUndefined();
	});

	it('listens on 0.0.0.0:3443 by default once the CA directory and server certificate are set', () => {
		expect(loadConfig({ ...env, ...files }).nativeMtls).toEqual({
			caDirectory: '/var/lib/gateway/mtls-ca',
			serverCertificate: '/run/native/tls.crt',
			serverKey: '/run/native/tls.key',
			host: '0.0.0.0',
			port: 3443
		});
		expect(loadConfig({ ...env, ...files, WHC_NATIVE_MTLS_HOST: '127.0.0.1', WHC_NATIVE_MTLS_PORT: '8443' }).nativeMtls).toMatchObject({ host: '127.0.0.1', port: 8443 });
	});

	it('refuses a partial configuration rather than starting without the listener', () => {
		expect(() => loadConfig({ ...env, WHC_NATIVE_MTLS_CA_DIR: files.WHC_NATIVE_MTLS_CA_DIR })).toThrow('WHC_NATIVE_MTLS_CERT_FILE');
		expect(() => loadConfig({ ...env, WHC_NATIVE_MTLS_PORT: '3443' })).toThrow('WHC_NATIVE_MTLS_CA_DIR');
	});

	it('refuses an invalid port or the HTTP listener port', () => {
		expect(() => loadConfig({ ...env, ...files, WHC_NATIVE_MTLS_PORT: '70000' })).toThrow('WHC_NATIVE_MTLS_PORT');
		expect(() => loadConfig({ ...env, ...files, PORT: '3443' })).toThrow('must differ from PORT');
	});
});

describe('machine origin listener settings', () => {
	const env = { WHC_PUBLIC_URL: 'https://gateway.test' };
	const acme = { WHC_ACME_DIRECTORY: 'https://acme.example.net/directory', WHC_ACME_ACCOUNT_KEY_FILE: '/var/lib/gateway/acme/account.key', WHC_ROUTE53_ZONE_ID: 'ZFAKE' };

	it('stays off without origin certificates, and refuses its settings alone', () => {
		expect(loadConfig(env).sealedOrigin).toBeUndefined();
		expect(() => loadConfig({ ...env, WHC_SEALED_ORIGIN_PORT: '8443' })).toThrow('WHC_SEALED_ORIGIN_PORT needs the machine origin certificate settings');
		expect(() => loadConfig({ ...env, WHC_SEALED_ORIGIN_PROXY_PROTOCOL: '1' })).toThrow('WHC_SEALED_ORIGIN_PROXY_PROTOCOL needs');
	});

	it('listens on 0.0.0.0:8443 for browsers on 443 once the gateway issues machine certificates', () => {
		expect(loadConfig({ ...env, ...acme }).sealedOrigin).toEqual({ host: '0.0.0.0', port: 8443, publicPort: 443, proxyProtocol: false });
		expect(
			loadConfig({ ...env, ...acme, WHC_SEALED_ORIGIN_HOST: '127.0.0.1', WHC_SEALED_ORIGIN_PORT: '9443', WHC_SEALED_ORIGIN_PUBLIC_PORT: '8443', WHC_SEALED_ORIGIN_PROXY_PROTOCOL: '1' }).sealedOrigin
		).toEqual({ host: '127.0.0.1', port: 9443, publicPort: 8443, proxyProtocol: true });
	});

	it('refuses an invalid port, another listener\'s port or an unknown PROXY protocol setting', () => {
		expect(() => loadConfig({ ...env, ...acme, WHC_SEALED_ORIGIN_PORT: '0' })).toThrow('WHC_SEALED_ORIGIN_PORT must be a port');
		expect(() => loadConfig({ ...env, ...acme, WHC_SEALED_ORIGIN_PUBLIC_PORT: '70000' })).toThrow('WHC_SEALED_ORIGIN_PUBLIC_PORT must be a port');
		expect(() => loadConfig({ ...env, ...acme, PORT: '8443' })).toThrow('must differ from PORT');
		const mtls = { WHC_NATIVE_MTLS_CA_DIR: '/ca', WHC_NATIVE_MTLS_CERT_FILE: '/tls.crt', WHC_NATIVE_MTLS_KEY_FILE: '/tls.key' };
		expect(() => loadConfig({ ...env, ...acme, ...mtls, WHC_SEALED_ORIGIN_PORT: '3443' })).toThrow('must differ from WHC_NATIVE_MTLS_PORT');
		expect(() => loadConfig({ ...env, ...acme, WHC_SEALED_ORIGIN_PROXY_PROTOCOL: 'yes' })).toThrow('WHC_SEALED_ORIGIN_PROXY_PROTOCOL must be 1 or 0');
	});

	it('names a machine\'s app origin under m.<gateway host>, with the public port only when it isn\'t 443', () => {
		const config = loadConfig({ ...env, ...acme });
		expect(machineOrigin(config, 'abcdefghijklmnopqrst', 443)).toBe('https://abcdefghijklmnopqrst.m.gateway.test');
		expect(machineOrigin(config, 'abcdefghijklmnopqrst', 8443)).toBe('https://abcdefghijklmnopqrst.m.gateway.test:8443');
	});
});

describe('/source', () => {
	let withSource: Gateway;
	let withoutSource: Gateway;
	let sourcePort: number;
	let plainPort: number;

	beforeAll(async () => {
		sourcePort = await freePort();
		plainPort = await freePort();
		withSource = await createGateway(loadConfig({ WHC_PUBLIC_URL: `http://whc.test:${sourcePort}`, PORT: String(sourcePort), WHC_SOURCE_URL: SOURCE }));
		await withSource.listen(sourcePort, '127.0.0.1');
		withoutSource = await createGateway(loadConfig({ WHC_PUBLIC_URL: `http://whc.test:${plainPort}`, PORT: String(plainPort) }));
		await withoutSource.listen(plainPort, '127.0.0.1');
	}, 60_000);

	afterAll(async () => {
		await withSource?.close();
		await withoutSource?.close();
	});

	it('redirects to the configured source of this build', async () => {
		const res = await get(sourcePort, `whc.test:${sourcePort}`, '/source');
		expect(res.status).toBe(302);
		expect(res.location).toBe(SOURCE);
	});

	it('links to it from the control pages', async () => {
		const res = await get(sourcePort, `whc.test:${sourcePort}`, '/');
		const page = res.status === 200 ? res.body : (await get(sourcePort, `whc.test:${sourcePort}`, res.location ?? '/signin')).body;
		expect(page).toContain('href="/source"');
	});

	it('says the operator has not set it when it is unset', async () => {
		const res = await get(plainPort, `whc.test:${plainPort}`, '/source');
		expect(res.status).toBe(404);
		expect(res.body).toContain('WHC_SOURCE_URL');
	});

	it('leaves /source on a relay host to the relayed Wheelhouse', async () => {
		const res = await get(sourcePort, `abcdefghijklmnopqrst.whc.test:${sourcePort}`, '/source');
		expect(res.status).not.toBe(302);
	});
});
