import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_LIMITS } from './protocol';
import { Relay, type RelayContext } from './relay';
import type { ReviewGrant } from '../../fleetreview';

/**
 * A fleet member's review relay session through the connector (lib/fleetreview.ts):
 * served only while Wheelhouse lists its review open to that reviewer, held to the
 * review's recording copy and the live review panel's paths, look only when asked,
 * stamped with who the gateway verified (never who the browser says), and cut once
 * the review stops.
 */

let app: http.Server;
let copy: http.Server;
let appPort = 0;
let copyPort = 0;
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
			if (req.url === '/slow') {
				res.writeHead(200, { 'content-type': 'text/event-stream' });
				res.write(': hello\n\n');
				return;
			}
			res.writeHead(200, { 'content-type': 'text/plain' });
			res.end('ok');
		});
		s.listen(0, '127.0.0.1', () => resolve([s, (s.address() as AddressInfo).port]));
	});
}

beforeAll(async () => {
	[app, appPort] = await serve();
	[copy, copyPort] = await serve();
});
afterAll(() => {
	app.closeAllConnections();
	copy.closeAllConnections();
	app.close();
	copy.close();
});

const until = async (ok: () => boolean, ms = 3000) => {
	const end = Date.now() + ms;
	while (!ok()) {
		if (Date.now() > end) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 10));
	}
};

const PRIYA = '7f0c3c1e-0000-4000-8000-000000000001';
const TOM = '7f0c3c1e-0000-4000-8000-000000000002';

function reviewer(id = PRIYA, over: Partial<NonNullable<RelayContext['review']>> = {}) {
	return {
		sessionId: `sess-${id.slice(-1)}`,
		user: { id, name: 'Priya Shah' },
		origin: 'https://k7d2.gateway.example.net',
		previewOrigin: 'https://k7d2-p{port}.gateway.example.net',
		review: {
			id: 'prv_abcdefghijkl',
			reviewer: { id, name: 'Priya Shah', login: 'priya' },
			access: 'interact' as const,
			port: copyPort,
			paths: ['/live-review/tw-booking'],
			proof: '1797000000000.proof',
			...over
		}
	};
}

function relayWith(grants: () => ReviewGrant[]) {
	const sent: Record<string, unknown>[] = [];
	const relay = new Relay({
		send: (m) => sent.push(m),
		sendFrame: () => {},
		limits: DEFAULT_LIMITS,
		targets: {
			appPort: () => appPort,
			previewPorts: async () => new Set([copyPort]),
			enabled: () => true,
			reviews: async () => grants()
		},
		// A pinned machine: every session it did not verify is refused. A review session is not one.
		sessionRefusal: () => 'not signed here',
		reviewSweepMs: 20
	});
	let id = 0;
	const req = (
		target: { kind: 'app' } | { kind: 'port'; port: number },
		path: string,
		opts: { method?: string; relay?: unknown; headers?: [string, string][]; t?: 'req' | 'ws' } = {}
	) => {
		id += 1;
		relay.control({
			t: opts.t ?? 'req',
			id,
			target,
			method: opts.method ?? 'GET',
			path,
			headers: opts.headers ?? [],
			body: false,
			...(opts.t === 'ws' ? { protocols: [] } : {}),
			relay: opts.relay ?? reviewer()
		});
		return id;
	};
	const answer = async (n: number) => {
		await until(() => sent.some((m) => m.id === n && (m.t === 'res' || m.t === 'reset')));
		return sent.find((m) => m.id === n && (m.t === 'res' || m.t === 'reset'))!;
	};
	return { relay, sent, req, answer };
}

const open = (over: Partial<ReviewGrant> = {}): ReviewGrant => ({
	id: 'prv_abcdefghijkl',
	task: 'tw-booking',
	reviewers: [PRIYA],
	expiresAt: Date.now() + 60 * 60_000,
	lookOnly: false,
	scribe: true,
	ports: [copyPort],
	...over
});

describe('a review relay session', () => {
	it('reaches the review’s copy and the panel, stamped with who the gateway verified', async () => {
		const { req, answer } = relayWith(() => [open()]);
		const page = req({ kind: 'port', port: copyPort }, '/book', {
			headers: [
				['x-wheelhouse-fleet-reviewer', 'someone-else'],
				['x-wheelhouse-fleet-proof', 'forged']
			]
		});
		expect(await answer(page)).toMatchObject({ t: 'res', status: 200 });
		const panel = req({ kind: 'app' }, '/live-review/tw-booking?from=x&review=prv_abcdefghijkl');
		expect(await answer(panel)).toMatchObject({ t: 'res', status: 200 });
		const got = seen.find((s) => s.url === '/book')!;
		expect(got.headers['x-wheelhouse-fleet-review']).toBe('prv_abcdefghijkl');
		expect(got.headers['x-wheelhouse-fleet-reviewer']).toBe(PRIYA);
		expect(got.headers['x-wheelhouse-fleet-proof']).toBe('1797000000000.proof');
		expect(got.headers['x-wheelhouse-fleet-reviewer-name']).toBe('Priya%20Shah');
	});

	it('reaches nothing else of Wheelhouse, nor another port', async () => {
		const { req, answer } = relayWith(() => [open()]);
		for (const path of [
			'/',
			'/api/inbox',
			'/api/cloud/previews',
			'/live-review/other-task',
			'/tasks/tw-booking'
		]) {
			expect(await answer(req({ kind: 'app' }, path))).toMatchObject({
				t: 'reset',
				code: 'refused'
			});
		}
		expect(
			await answer(req({ kind: 'app' }, '/api/firstmate/messages', { method: 'POST' }))
		).toMatchObject({ t: 'reset', code: 'refused' });
		expect(await answer(req({ kind: 'port', port: appPort }, '/'))).toMatchObject({
			t: 'reset',
			code: 'refused'
		});
	});

	it('is refused for someone the review does not name, or once it has ended', async () => {
		const named = relayWith(() => [open()]);
		const tom = named.req({ kind: 'port', port: copyPort }, '/book', { relay: reviewer(TOM) });
		expect(await named.answer(tom)).toMatchObject({ t: 'reset', code: 'refused' });
		const ended = relayWith(() => [open({ expiresAt: Date.now() - 1 })]);
		expect(await ended.answer(ended.req({ kind: 'port', port: copyPort }, '/book'))).toMatchObject({
			t: 'reset',
			code: 'refused'
		});
		const none = relayWith(() => []);
		expect(await none.answer(none.req({ kind: 'port', port: copyPort }, '/book'))).toMatchObject({
			t: 'reset',
			code: 'refused'
		});
	});

	it('is refused when its context names a reviewer other than the session’s owner', async () => {
		const { req, answer } = relayWith(() => [open({ reviewers: [PRIYA, TOM] })]);
		const forged = { ...reviewer(TOM), review: reviewer(PRIYA).review };
		expect(
			await answer(req({ kind: 'port', port: copyPort }, '/book', { relay: forged }))
		).toMatchObject({
			t: 'reset',
			code: 'protocol'
		});
	});

	it('only looks while the review is look only, here or as the gateway says', async () => {
		const here = relayWith(() => [open({ lookOnly: true })]);
		expect(await here.answer(here.req({ kind: 'port', port: copyPort }, '/book'))).toMatchObject({
			t: 'res'
		});
		expect(
			await here.answer(here.req({ kind: 'port', port: copyPort }, '/book', { method: 'POST' }))
		).toMatchObject({ t: 'reset', code: 'refused' });
		expect(
			await here.answer(here.req({ kind: 'port', port: copyPort }, '/hmr', { t: 'ws' }))
		).toMatchObject({ t: 'reset', code: 'refused' });
		const gateway = relayWith(() => [open()]);
		const look = reviewer(PRIYA, { access: 'look' });
		expect(
			await gateway.answer(
				gateway.req({ kind: 'port', port: copyPort }, '/book', { method: 'POST', relay: look })
			)
		).toMatchObject({ t: 'reset', code: 'refused' });
		// The panel's own calls still pass.
		expect(
			await here.answer(
				here.req({ kind: 'app' }, '/api/tasks/tw-booking/livereview', { method: 'POST' })
			)
		).toMatchObject({ t: 'res' });
	});

	it('is cut at once when the review stops', async () => {
		let grants = [open()];
		const { req, answer, sent } = relayWith(() => grants);
		const stream = req({ kind: 'port', port: copyPort }, '/slow');
		expect(await answer(stream)).toMatchObject({ t: 'res', status: 200 });
		grants = [];
		await until(() => sent.some((m) => m.id === stream && m.t === 'reset'));
		expect(sent.find((m) => m.id === stream && m.t === 'reset')).toMatchObject({ code: 'refused' });
	});

	it('leaves the captain’s own sessions to the passkey check', async () => {
		const { req, answer } = relayWith(() => [open()]);
		const own = {
			sessionId: 'own',
			user: { id: 'captain', name: 'Captain' },
			origin: 'https://k7d2.gateway.example.net',
			previewOrigin: 'https://k7d2-p{port}.gateway.example.net'
		};
		expect(await answer(req({ kind: 'app' }, '/', { relay: own }))).toMatchObject({
			t: 'reset',
			code: 'refused',
			message: 'not signed here'
		});
	});
});
