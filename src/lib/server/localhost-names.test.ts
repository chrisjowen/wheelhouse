import { createServer, get, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveLocalhostNames } from './localhost-names';

let server: Server;
let port: number;

beforeAll(async () => {
	resolveLocalhostNames();
	server = createServer((req, res) => res.end(req.headers.host));
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	port = (server.address() as AddressInfo).port;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

describe('resolveLocalhostNames', () => {
	it('reaches this computer at a name under localhost, by fetch and by http, keeping the Host', async () => {
		expect(await (await fetch(`http://cloud.localhost:${port}/`)).text()).toBe(
			`cloud.localhost:${port}`
		);
		const viaHttp = await new Promise<string>((resolve, reject) => {
			get(`http://ab12.cloud.localhost:${port}/`, (res) => {
				let body = '';
				res.on('data', (d) => (body += d));
				res.on('end', () => resolve(body));
			}).on('error', reject);
		});
		expect(viaHttp).toBe(`ab12.cloud.localhost:${port}`);
	});

	it('leaves other names alone', async () => {
		await expect(fetch(`http://cloud.localhost.invalid:${port}/`)).rejects.toThrow();
	});
});
