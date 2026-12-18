import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from './protocol';
import { Relay } from './relay';

/**
 * A TV's relay session through the connector (wheelhouse-cloud docs/screens.md, "The
 * connector's half"): served only on a machine that shows on TVs, held to the screen
 * grant (the TV's page, built files and API; previews to look at; never a WebSocket),
 * checked against the session guard as that TV, and stamped with the screen the gateway
 * verified, never one the browser names.
 */

let app: http.Server;
let preview: http.Server;
let appPort = 0;
let previewPort = 0;
const seen: { port: number; method: string; url: string; headers: http.IncomingHttpHeaders }[] = [];

function serve(): Promise<[http.Server, number]> {
	return new Promise((resolve) => {
		const s = http.createServer((req, res) => {
			seen.push({
				port: (s.address() as AddressInfo).port,
				method: req.method ?? '',
				url: req.url ?? '',
				headers: req.headers
			});
			res.writeHead(200, { 'content-type': 'text/plain' });
			res.end('ok');
		});
		s.listen(0, '127.0.0.1', () => resolve([s, (s.address() as AddressInfo).port]));
	});
}

beforeAll(async () => {
	[app, appPort] = await serve();
	[preview, previewPort] = await serve();
});
afterAll(() => {
	app.closeAllConnections();
	preview.closeAllConnections();
	app.close();
	preview.close();
});

const until = async (ok: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 10));
	}
};

const SCREEN = '6f1c2a40-1d6a-4c55-9a5e-2f3b1c0d9e11';
const tv = (screen: unknown = { id: SCREEN, name: 'Living room TV' }) => ({
	sessionId: 'sess-tv',
	user: { id: 'owner', name: 'Chris' },
	origin: 'https://k7d2.gateway.example.net',
	previewOrigin: 'https://k7d2-p{port}.gateway.example.net',
	screen
});

function relayWith(
	opts: { screens?: boolean; refusal?: (id: string, screen: string | null) => string | null } = {}
) {
	const sent: Record<string, unknown>[] = [];
	const asked: [string, string | null][] = [];
	const relay = new Relay({
		send: (m) => sent.push(m),
		sendFrame: () => {},
		limits: DEFAULT_LIMITS,
		targets: {
			appPort: () => appPort,
			previewPorts: async () => new Set([previewPort]),
			enabled: () => true
		},
		screens: opts.screens ?? true,
		sessionRefusal: (id, screen) => {
			asked.push([id, screen]);
			return opts.refusal?.(id, screen) ?? null;
		}
	});
	let id = 0;
	const req = (
		target: { kind: 'app' } | { kind: 'port'; port: number },
		path: string,
		o: { method?: string; relay?: unknown; headers?: [string, string][]; t?: 'req' | 'ws' } = {}
	) => {
		id += 1;
		relay.control({
			t: o.t ?? 'req',
			id,
			target,
			method: o.method ?? 'GET',
			path,
			headers: o.headers ?? [],
			body: false,
			...(o.t === 'ws' ? { protocols: [] } : {}),
			relay: o.relay ?? tv()
		});
		if ((o.method ?? 'GET') === 'POST') relay.control({ t: 'req.end', id });
		return id;
	};
	const answer = async (n: number) => {
		await until(() => sent.some((m) => m.id === n && (m.t === 'res' || m.t === 'reset')));
		return sent.find((m) => m.id === n && (m.t === 'res' || m.t === 'reset'))!;
	};
	return { relay, sent, asked, req, answer };
}

describe('a TV’s relay session', () => {
	it('reaches the TV’s page, the built files and the TV’s API, stamped with the screen the gateway verified', async () => {
		const { req, answer, asked } = relayWith();
		const page = req({ kind: 'app' }, '/tv', {
			headers: [
				['x-wheelhouse-remote-screen', 'forged'],
				['x-wheelhouse-remote-screen-name', 'Forged']
			]
		});
		expect(await answer(page)).toMatchObject({ t: 'res', status: 200 });
		const hit = seen.find((s) => s.url === '/tv')!;
		expect(hit.headers['x-wheelhouse-remote-screen']).toBe(SCREEN);
		expect(hit.headers['x-wheelhouse-remote-screen-name']).toBe('Living%20room%20TV');
		expect(asked).toContainEqual(['sess-tv', SCREEN]);
		for (const path of ['/tv/__data.json', '/_app/immutable/x.js', '/api/tv/state'])
			expect(await answer(req({ kind: 'app' }, path))).toMatchObject({ t: 'res' });
		expect(await answer(req({ kind: 'app' }, '/api/tv/decide', { method: 'POST' }))).toMatchObject({
			t: 'res'
		});
	});

	it('reaches nothing else on Wheelhouse: other pages and APIs, writes elsewhere, tricks with the path', async () => {
		const { req, answer } = relayWith();
		const refused = [
			['GET', '/'],
			['GET', '/api/inbox'],
			['GET', '/api/vault'],
			['GET', '/settings'],
			['POST', '/api/inbox'],
			['POST', '/api/firstmate/input'],
			['PUT', '/api/tv/decide'],
			['DELETE', '/api/tv/state'],
			['POST', '/tv'],
			['GET', '/tvx'],
			['GET', '/tv/../api/inbox'],
			['GET', '/tv/%2e%2e/api/inbox'],
			['GET', '/api/tv/..%2fvault'],
			['GET', '//api/tv/state']
		];
		for (const [method, path] of refused) {
			const a = await answer(req({ kind: 'app' }, path, { method }));
			expect(a, `${method} ${path}`).toMatchObject({ t: 'reset', code: 'refused' });
		}
	});

	it('never opens a WebSocket, to Wheelhouse or to a preview', async () => {
		const { req, answer } = relayWith();
		expect(await answer(req({ kind: 'app' }, '/api/tv/state', { t: 'ws' }))).toMatchObject({
			t: 'reset',
			code: 'refused'
		});
		expect(await answer(req({ kind: 'port', port: previewPort }, '/', { t: 'ws' }))).toMatchObject({
			t: 'reset',
			code: 'refused',
			message: expect.stringMatching(/only looks at a preview/)
		});
	});

	it('only looks at a preview, and only at a port that is one', async () => {
		const { req, answer } = relayWith();
		expect(await answer(req({ kind: 'port', port: previewPort }, '/albums'))).toMatchObject({
			t: 'res',
			status: 200
		});
		expect(
			await answer(req({ kind: 'port', port: previewPort }, '/albums', { method: 'POST' }))
		).toMatchObject({ t: 'reset', code: 'refused' });
		expect(await answer(req({ kind: 'port', port: appPort }, '/api/inbox'))).toMatchObject({
			t: 'reset',
			code: 'refused'
		});
	});

	it('is refused outright on a machine that doesn’t show on TVs', async () => {
		const { req, answer } = relayWith({ screens: false });
		expect(await answer(req({ kind: 'app' }, '/tv'))).toMatchObject({
			t: 'reset',
			code: 'refused',
			message: expect.stringMatching(/does not show on TVs/)
		});
	});

	it('is refused when the session guard refuses it as that TV', async () => {
		const { req, answer } = relayWith({
			refusal: (_id, screen) => (screen === SCREEN ? 'grant ran out' : null)
		});
		expect(await answer(req({ kind: 'app' }, '/tv'))).toMatchObject({
			t: 'reset',
			code: 'refused',
			message: 'grant ran out'
		});
	});

	it('is a protocol error when the screen is malformed, or comes with a review', async () => {
		const { req, answer } = relayWith();
		expect(
			await answer(req({ kind: 'app' }, '/tv', { relay: tv({ id: 'bad id!', name: 'x' }) }))
		).toMatchObject({ t: 'reset', code: 'protocol' });
		expect(await answer(req({ kind: 'app' }, '/tv', { relay: tv('not an object') }))).toMatchObject(
			{ t: 'reset', code: 'protocol' }
		);
	});
});
