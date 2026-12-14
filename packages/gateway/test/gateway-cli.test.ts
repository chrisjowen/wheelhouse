import { describe, expect, it } from 'vitest';
import { buildRuntimeConfig, startupErrorMessage } from '../src/gateway/cli.js';

const config = (overrides: Record<string, unknown> = {}) =>
	({ version: 1, publicUrl: 'https://gateway.example.net', ...overrides }) as Parameters<typeof buildRuntimeConfig>[0];

describe('Gateway CLI configuration', () => {
	it('requires loopback binding for HTTP development and resolves PGlite storage', () => {
		const runtime = buildRuntimeConfig(
			{
				version: 1,
				publicUrl: 'http://cloud.localhost:8787',
				relayDomain: 'cloud.localhost',
				listen: { host: '127.0.0.1', port: 8787 },
				storage: { kind: 'pglite', directory: '.data/gateway' }
			},
			'/tmp/gateway-config-test'
		);
		expect(runtime.host).toBe('127.0.0.1');
		expect(runtime.config.pgliteDir).toBe('/tmp/gateway-config-test/.data/gateway');
		expect(runtime.modules).toEqual(['remote-access']);
		expect(() =>
			buildRuntimeConfig(
				{ version: 1, publicUrl: 'http://cloud.localhost', listen: { host: '0.0.0.0' } },
				'/tmp/gateway-config-test'
			)
		).toThrow('plain HTTP development must bind to a loopback address');
	});

	it('rejects remote plaintext origins but accepts an external HTTPS origin', () => {
		expect(() => buildRuntimeConfig(config({ publicUrl: 'http://gateway.example.net' }), '/tmp')).toThrow(
			'plain HTTP is allowed only for loopback development'
		);
		const runtime = buildRuntimeConfig(config({ listen: { host: '0.0.0.0', port: 8787 } }), '/tmp');
		expect(runtime.config.scheme).toBe('https');
		expect(runtime.host).toBe('0.0.0.0');
	});

	it('requires the Postgres URL from the environment', () => {
		expect(() => buildRuntimeConfig(config({ storage: { kind: 'postgres' } }), '/tmp')).toThrow(
			'environment variable DATABASE_URL is required for postgres storage'
		);
	});

	it('selects local auth explicitly and refuses public exposure unless HTTPS remote access is opted in', () => {
		const local = buildRuntimeConfig(
			{
				version: 1,
				publicUrl: 'http://cloud.localhost:8787',
				auth: { provider: 'local', username: 'owner' }
			},
			'/tmp/gateway-config-test',
			undefined,
			{ WHC_LOCAL_PASSWORD: 'a-long-local-secret' }
		);
		expect(local.host).toBe('127.0.0.1');
		expect(local.localAuth).toEqual({ username: 'owner', password: 'a-long-local-secret' });
		expect(() => buildRuntimeConfig(
			{ version: 1, publicUrl: 'https://gateway.example.net', auth: { provider: 'local', username: 'owner' } },
			'/tmp',
			undefined,
			{ WHC_LOCAL_PASSWORD: 'a-long-local-secret' }
		)).toThrow('local sign-in is loopback-only');
		const remote = buildRuntimeConfig(
			{ version: 1, publicUrl: 'https://gateway.example.net', auth: { provider: 'local', username: 'owner', allowRemote: true } },
			'/tmp',
			undefined,
			{ WHC_LOCAL_PASSWORD: 'a-long-local-secret' }
		);
		expect(remote.allowRemoteLocalAuth).toBe(true);
		expect(() => buildRuntimeConfig(
			{ version: 1, publicUrl: 'http://cloud.localhost', auth: { provider: 'local', username: 'owner', allowRemote: true } },
			'/tmp',
			undefined,
			{ WHC_LOCAL_PASSWORD: 'a-long-local-secret' }
		)).toThrow('remote local sign-in requires an HTTPS publicUrl');
	});

	it('trusts proxy headers only when configured with a boolean', () => {
		expect(buildRuntimeConfig(config(), '/tmp').config.trustProxy).toBe(false);
		expect(buildRuntimeConfig(config({ trustProxy: true }), '/tmp').config.trustProxy).toBe(true);
		expect(() => buildRuntimeConfig(config({ trustProxy: 'yes' }), '/tmp')).toThrow('trustProxy must be a boolean');
	});

	it('keeps native mTLS optional and resolves its separate listener and CA paths', () => {
		expect(buildRuntimeConfig(config(), '/tmp').config.nativeMtls).toBeUndefined();
		const runtime = buildRuntimeConfig(config({ nativeMtls: { enabled: true, caDirectory: '.ca', listen: { host: '127.0.0.1', port: 3443 }, serverCertificate: './native.crt', serverKey: './native.key' } }), '/tmp/gateway');
		expect(runtime.config.nativeMtls).toEqual({ caDirectory: '/tmp/gateway/.ca', host: '127.0.0.1', port: 3443, serverCertificate: '/tmp/gateway/native.crt', serverKey: '/tmp/gateway/native.key' });
		expect(() => buildRuntimeConfig(config({ nativeMtls: { enabled: true } }), '/tmp')).toThrow('requires caDirectory');
		expect(() => buildRuntimeConfig(config({ listen: { port: 3443 }, nativeMtls: { enabled: true, caDirectory: './ca', serverCertificate: './cert', serverKey: './key', listen: { port: 3443 } } }), '/tmp')).toThrow('must differ from listen.port');
	});

	it('reports the startup cause without URL credentials', () => {
		expect(startupErrorMessage(new Error('publicUrl is required'))).toBe('wheelhouse-gateway could not start: publicUrl is required');
		const message = startupErrorMessage(new Error('connect failed for postgres://admin:s3cret@db.internal:5432/gw'));
		expect(message).not.toContain('s3cret');
		expect(message).toContain('postgres://[redacted]@db.internal:5432/gw');
	});
});
