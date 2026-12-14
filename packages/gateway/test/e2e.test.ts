// End to end: the reference connector and a fake Wheelhouse, relayed through a real gateway
// (PGlite in memory), HTTP and WebSocket.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig, type Config } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { Connector, newKeyPair } from '../src/connector/connector.js';
import { MAX_CEREMONIES } from '../src/control/webauthn.js';
import { CONTROL_IDLE, STEPUP_FRESH } from '../src/store.js';
import { github, fakePreview, fakeWheelhouse, freePort, loopbackLookup, once } from './helpers.js';
import { acceptInvite, fingerprintChoices, newFlow, openMachine, pairMachine, requestOpen, signIn, stepupField, type Flow } from './flow.js';
import { Browser } from './helpers.js';

let gw: Gateway;
let config: Config;
let origin: string;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
let preview: Awaited<ReturnType<typeof fakePreview>>;
let f: Flow;
let machine: Awaited<ReturnType<typeof pairMachine>>;
let relay: string;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) });
	gw = await createGateway(config);
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	preview = await fakePreview();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
	machine = await pairMachine(f, { app: wh.url, allowedPorts: [preview.port], lookup: loopbackLookup });
	relay = await openMachine(f, machine.deviceId);
}, 30_000);

afterAll(async () => {
	machine?.connector.stop();
	await gw?.close();
	await wh?.close();
	await preview?.close();
});

describe('dev gateway on cloud.localhost', () => {
	it('lets the connector reach a *.localhost gateway without help from the OS resolver', async () => {
		const port = await freePort();
		const dev = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: `http://cloud.localhost:${port}`, PORT: String(port) }));
		await dev.listen(port, '127.0.0.1');
		try {
			const connector = new Connector({ gateway: `http://cloud.localhost:${port}`, app: wh.url, privateKey: newKeyPair().privateKey });
			const start = await connector.startPairing();
			expect(start.verificationUri).toBe(`http://cloud.localhost:${port}/pair`);
		} finally {
			await dev.close();
		}
	});
});

describe('sign-in and machines', () => {
	it('lists the paired machine as online', async () => {
		const page = await f.browser.request(`${origin}/machines`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Test machine');
		expect(page.text).toContain('Online');
		const status = JSON.parse((await f.browser.request(`${origin}/machines/status.json`)).text);
		expect(status.devices).toEqual([{ id: machine.deviceId, online: true }]);
	});

	it('refuses cross-origin control-plane posts', async () => {
		const r = await f.browser.request(`${origin}/signout`, { form: {}, origin: 'https://evil.example' });
		expect(r.status).toBe(403);
		const none = await f.browser.request(`${origin}/signout`, { form: {}, origin: null });
		expect(none.status).toBe(403);
	});

	it('signs in again with GitHub, never with a passkey alone', async () => {
		const other = newFlow(origin, loopbackLookup);
		other.authenticator = f.authenticator;
		other.login = f.login;
		expect((await other.browser.request(`${origin}/auth/options`, { json: { purpose: 'signin' } })).status).toBe(401);
		await signIn(other);
		expect((await other.browser.request(`${origin}/machines`)).status).toBe(200);
	});

	it('keeps at most MAX_CEREMONIES passkey ceremonies, dropping the oldest', async () => {
		const oldest = await f.browser.postJson(`${origin}/auth/options`, { purpose: 'stepup' });
		for (let i = 0; i < MAX_CEREMONIES; i++) await gw.control.passkeys.authenticationOptions('signin');
		const dropped = await f.browser.request(`${origin}/auth/verify`, {
			json: { purpose: 'stepup', ceremonyId: oldest.ceremonyId, response: f.authenticator.get(oldest.options) }
		});
		expect(dropped.status).not.toBe(200);
		expect(JSON.parse(await stepupField(f)).ceremonyId).toBeTruthy();
	});

	it('audits a pairing that runs out once, from a late poll or from the sweep', async () => {
		const late = new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, name: 'Late machine', allowedPorts: () => [], lookup: loopbackLookup });
		const start = await late.startPairing();
		const unpolled = await gw.store.createPairing({ publicKey: 'y'.repeat(43), fingerprint: 'EEEE-FFFF-GGGG-HHHH', name: 'Quiet machine', platform: '', agentName: '', agentVersion: '', ip: '203.0.113.7' });
		await gw.store.db.query('update pairings set expires_at = $1 where id in ($2, $3)', [Date.now() - 1000, start.pairingId, unpolled.id]);
		const noSleep = async () => {};
		await expect(late.waitForApproval(start, noSleep)).rejects.toThrow('pairing expired');
		await expect(late.waitForApproval(start, noSleep)).rejects.toThrow('pairing expired');
		await gw.api.expire();
		await gw.api.expire();
		const expired = (await gw.store.listAudit(null)).filter((r) => r.kind === 'pairing.expired').map((r) => JSON.parse(r.detail));
		expect(expired.filter((d) => d.pairing === start.pairingId)).toEqual([{ pairing: start.pairingId, fingerprint: start.fingerprint, startIp: '127.0.0.1' }]);
		expect(expired.filter((d) => d.pairing === unpolled.id)).toEqual([{ pairing: unpolled.id, fingerprint: 'EEEE-FFFF-GGGG-HHHH', startIp: '203.0.113.7' }]);
	});

	it('forgets pairing poll and start bookkeeping once no pairing can still need it', async () => {
		const api = gw.api as unknown as { lastPoll: Map<string, number>; starts: Map<string, number[]> };
		const quitter = new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, name: 'Quitter', allowedPorts: () => [], lookup: loopbackLookup });
		const start = await quitter.startPairing();
		let polls = 0;
		await expect(quitter.waitForApproval(start, async () => { if (polls++) throw new Error('abandoned'); })).rejects.toThrow('abandoned');
		expect(api.lastPoll.has(start.pairingId)).toBe(true);
		expect(api.starts.has('127.0.0.1')).toBe(true);
		const spy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60_000 + 1000);
		try {
			await gw.api.sweep();
		} finally {
			spy.mockRestore();
		}
		expect(api.lastPoll.has(start.pairingId)).toBe(false);
		expect(api.starts.has('127.0.0.1')).toBe(false);
	});

	it('has every session to a machine that checks them signed, however fresh the step-up', async () => {
		const asked = await f.browser.request(`${origin}/machines/${machine.deviceId}/open`, { form: { stepup: await stepupField(f) } });
		expect(asked.status).toBe(401);
		expect(asked.text).toContain('checks every session itself');
		expect(asked.text).toContain(`action="/machines/${machine.deviceId}/open" data-sign-session`);
		expect((await f.browser.request(`${origin}/machines`)).text).toContain('data-sign-session');
		expect(await requestOpen(f, machine.deviceId)).toMatch(/\/__whc\/enter\?ticket=/);
	});

	it('warns when the pairing came from another network, and when networks cannot be compared', async () => {
		const base = { publicKey: 'x'.repeat(43), fingerprint: 'AAAA-BBBB-CCCC-DDDD', name: 'Far machine', platform: 'linux-x64', agentName: 'wheelhouse', agentVersion: '0.4.0' };
		const far = await gw.store.createPairing({ ...base, ip: '203.0.113.9' });
		const farPage = await f.browser.request(`${origin}/pair/${far.id}`);
		expect(farPage.text).toContain('came from a different network');
		expect(farPage.text).toContain('203.0.113.9');
		const v6 = await gw.store.createPairing({ ...base, ip: '2001:db8::1' });
		expect((await f.browser.request(`${origin}/pair/${v6.id}`)).text).toContain("networks can&#39;t be compared");
		const near = await gw.store.createPairing({ ...base, ip: '127.0.0.9' });
		expect((await f.browser.request(`${origin}/pair/${near.id}`)).text).toContain('on the same network');
		const same = await gw.store.createPairing({ ...base, ip: '127.0.0.1' });
		expect((await f.browser.request(`${origin}/pair/${same.id}`)).text).not.toContain('role="alert"');
		expect(fingerprintChoices((await f.browser.request(`${origin}/pair/${same.id}`)).text)).toContain('AAAA-BBBB-CCCC-DDDD');
	});

	it('treats private addresses behind a proxy as unknown, so the warning always shows', async () => {
		const { isPrivateIp } = await import('../src/control/control.js');
		for (const ip of ['10.42.0.1', '127.0.0.1', '172.16.3.4', '192.168.1.2', '100.64.0.1', '::1', 'fd00::1', 'fe80::1']) expect(isPrivateIp(ip)).toBe(true);
		for (const ip of ['203.0.113.9', '218.212.172.70', '172.32.0.1', '2001:db8::1']) expect(isPrivateIp(ip)).toBe(false);
	});

	it('takes no pairing code from the query string', async () => {
		const page = await f.browser.request(`${origin}/pair?code=BCDF-2345`);
		expect(page.status).toBe(200);
		expect(page.text).not.toContain('BCDF-2345"');
		expect(page.text).not.toMatch(/name="code"[^>]*value=/);
	});

	it('records an audit trail without payloads', async () => {
		const rows = await gw.store.listAudit(null);
		const kinds = rows.map((r) => r.kind);
		for (const k of ['invite.used', 'account.signin', 'pairing.started', 'pairing.denied', 'pairing.approved', 'device.connected', 'relay.opened', 'relay.entered']) {
			expect(kinds).toContain(k);
		}
		const approved = JSON.parse(rows.find((r) => r.kind === 'pairing.approved')!.detail);
		expect(approved).toMatchObject({ startIp: '127.0.0.1', approverIp: '127.0.0.1' });
		expect(JSON.parse(rows.find((r) => r.kind === 'pairing.denied')!.detail).reason).toBe('wrong_fingerprint');
		expect(JSON.stringify(rows)).not.toContain('/api/echo');
	});
});

describe('HTTP through the relay', () => {
	it('serves the local Wheelhouse with Host, Origin and remote headers rewritten', async () => {
		const r = await f.browser.request(`${relay}/api/echo?x=1`);
		expect(r.status).toBe(200);
		expect(JSON.parse(r.text)).toMatchObject({ method: 'GET', path: '/api/echo?x=1' });
		const seen = wh.seen.at(-1)!;
		expect(seen.headers.host).toBe(`127.0.0.1:${wh.port}`);
		expect(seen.headers['x-wheelhouse-remote']).toBe('1');
		expect(seen.headers['x-wheelhouse-remote-origin']).toBe(relay);
		expect(seen.headers['x-wheelhouse-remote-preview']).toMatch(/-p\{port\}\./);
		expect(seen.headers.cookie ?? '').not.toContain('whc_');
	});

	it('relays a same-origin POST with its body and rewrites Origin', async () => {
		const body = Buffer.alloc(1024 * 1024 + 17, 3);
		const r = await f.browser.request(`${relay}/api/upload`, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
		expect(r.status).toBe(200);
		expect(JSON.parse(r.text).bodyLength).toBe(body.length);
		expect(wh.seen.at(-1)!.headers.origin).toBe(`http://127.0.0.1:${wh.port}`);
	});

	it('refuses a cross-origin POST before it reaches the machine', async () => {
		const before = wh.seen.length;
		const r = await f.browser.request(`${relay}/api/upload`, { method: 'POST', body: 'x', origin: 'https://evil.example' });
		expect(r.status).toBe(403);
		const fetchSite = await f.browser.request(`${relay}/api/upload`, { method: 'POST', body: 'x', origin: null, headers: { 'sec-fetch-site': 'cross-site' } });
		expect(fetchSite.status).toBe(403);
		expect(wh.seen.length).toBe(before);
	});

	it('streams a large response under flow control', async () => {
		const size = 3 * 1024 * 1024 + 5;
		const r = await f.browser.request(`${relay}/big?size=${size}`);
		expect(r.status).toBe(200);
		expect(r.body.length).toBe(size);
		expect(r.body.every((b) => b === 7)).toBe(true);
	});

	it('streams server-sent events', async () => {
		const r = await f.browser.request(`${relay}/sse`);
		expect(r.headers['content-type']).toBe('text/event-stream');
		expect(r.text).toBe('data: one\n\ndata: two\n\n');
	});

	it('keeps redirects on the relay host', async () => {
		const r = await f.browser.request(`${relay}/redirect`);
		expect(r.status).toBe(302);
		expect(r.headers.location).toBe('/landed');
	});

	it('strips Domain= and refuses gateway cookie names from relayed Set-Cookie', async () => {
		const r = await f.browser.request(`${relay}/cookie`);
		expect(r.headers['set-cookie']).toEqual(['wh=1; Path=/']);
	});

	it('lets the connector refuse /api/wheelhouse/restart', async () => {
		const r = await f.browser.request(`${relay}/api/%77heelhouse/restart`, { method: 'POST', body: '' });
		expect(r.status).toBe(403);
	});

	it('needs the relay cookie of that very host', async () => {
		const stranger = newFlow(origin, loopbackLookup);
		const r = await stranger.browser.request(`${relay}/api/echo`);
		expect(r.status).toBe(401);
		expect(r.text).toContain('This session has ended');
	});
});

describe('a machine in the installed app', () => {
	it('opens in the app\'s own frame, with the entry ticket in the fragment', async () => {
		const to = new URL(await requestOpen(f, machine.deviceId, 'app'));
		expect(to.origin).toBe(origin);
		const m = /^\/app\/([a-z2-7]{20})#ticket=([A-Za-z0-9_-]{43})$/.exec(to.pathname + to.hash);
		expect(m).not.toBeNull();
		const [, label, ticket] = m!;
		const appHost = `http://${label}.${new URL(origin).host}`;

		const page = await f.browser.request(`${origin}/app/${label}`);
		expect(page.status).toBe(200);
		expect(page.text).toContain(`data-app-frame data-origin="${appHost}"`);
		expect(page.text).toContain('allow="clipboard-read; clipboard-write; fullscreen; microphone; web-share"');
		expect(page.text).toContain('<title>Test machine · Wheelhouse Gateway</title>');
		expect(page.text).toContain('<link rel="manifest" href="/manifest.webmanifest">');
		expect(page.text).not.toContain(ticket);
		// Only this session's relay host may be framed, and only it and the page get the microphone.
		const csp = String(page.headers['content-security-policy']);
		expect(csp).toContain(`frame-src ${appHost}`);
		expect(csp).not.toMatch(/frame-src [^;]*\*/);
		expect(csp).toContain("frame-ancestors 'none'");
		expect(page.headers['permissions-policy']).toBe(`camera=(), microphone=(self "${appHost}"), geolocation=()`);

		const entered = await f.browser.request(`${appHost}/__whc/enter?ticket=${ticket}`);
		expect(entered.status).toBe(302);
		expect((await f.browser.request(`${appHost}/api/echo`)).status).toBe(200);
	});

	it('leaves the app view for My machines when the session is not a live one of yours', async () => {
		expect((await f.browser.request(`${origin}/app/abcdefghijklmnopqrst`)).location).toBe(`${origin}/machines`);
		const label = new URL(relay).hostname.split('.')[0]!;
		const stranger = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'stranger' });
		await acceptInvite(stranger, `${origin}/invite/${token}`, 'Sam');
		const r = await stranger.browser.request(`${origin}/app/${label}`);
		expect(r.status).toBe(303);
		expect(r.location).toBe(`${origin}/machines`);
		expect((await newFlow(origin, loopbackLookup).browser.request(`${origin}/app/${label}`)).location).toBe(`${origin}/?next=${encodeURIComponent(`/app/${label}`)}`);
	});

	it('opens the usual way outside the app', async () => {
		expect(new URL(await requestOpen(f, machine.deviceId, '')).pathname).toBe('/__whc/enter');
	});

	it('lets the gateway\'s own relay pages show inside the app\'s frame', async () => {
		const relayed = await f.browser.request(`${relay}/api/echo`);
		expect(relayed.headers['content-security-policy']).toBeUndefined();
		const ended = await newFlow(origin, loopbackLookup).browser.request(`${relay}/`);
		expect(ended.status).toBe(401);
		expect(String(ended.headers['content-security-policy'])).toContain(`frame-ancestors 'self' ${origin};`);
		expect(ended.text).toContain('target="_top"');
	});
});

describe('WebSocket through the relay', () => {
	const wsUrl = () => relay.replace(/^http/, 'ws');

	it('carries the chosen subprotocol and echoes text and binary', async () => {
		const ws = f.browser.websocket(`${wsUrl()}/ws?cols=80`, ['wheelhouse.terminal.v1', 'wheelhouse.token.abc'], relay);
		await once(ws, 'open');
		expect(ws.protocol).toBe('wheelhouse.terminal.v1');
		const seen = wh.seen.at(-1)!;
		expect(seen.headers.origin).toBe(`http://127.0.0.1:${wh.port}`);
		expect(seen.headers['sec-websocket-protocol']).toMatch(/^wheelhouse\.terminal\.v1,\s*wheelhouse\.token\.abc$/);
		ws.send('hello');
		const [text, isBinary] = await once<any>(ws, 'message');
		expect(isBinary).toBe(false);
		expect(text.toString()).toBe('hello');
		const big = Buffer.alloc(600 * 1024, 9);
		ws.send(big);
		const [bin, isBin] = await once<any>(ws, 'message');
		expect(isBin).toBe(true);
		expect(Buffer.compare(bin, big)).toBe(0);
		ws.send('close-me');
		const [code, reason] = await once<any>(ws, 'close');
		expect(code).toBe(4000);
		expect(reason.toString()).toBe('asked to');
	});

	it('never relays /__whc/ or over-long paths as WebSockets', async () => {
		const before = wh.seen.length;
		for (const [path, status] of [['/__whc/enter', 404], [`/ws?${'a'.repeat(8200)}`, 414]] as const) {
			const ws = f.browser.websocket(`${wsUrl()}${path}`, ['wheelhouse.terminal.v1'], relay);
			ws.on('error', () => {});
			const [, res] = await once<any>(ws, 'unexpected-response');
			expect(res.statusCode).toBe(status);
			ws.terminate();
		}
		expect(wh.seen.length).toBe(before);
	});

	it('refuses an upgrade from another origin', async () => {
		const ws = f.browser.websocket(`${wsUrl()}/ws`, ['wheelhouse.terminal.v1'], 'https://evil.example');
		ws.on('error', () => {});
		const [, res] = await once<any>(ws, 'unexpected-response');
		expect(res.statusCode).toBe(403);
		ws.terminate();
	});
});

describe('previews', () => {
	const label = () => new URL(relay).hostname.split('.')[0]!;
	const previewOrigin = (port = preview.port) => relay.replace(label(), `${label()}-p${port}`);
	/** The grant URL the app host hands out for a preview. */
	const grantUrl = async (next = '/') => {
		const r = await f.browser.request(`${relay}/__whc/preview?port=${preview.port}&next=${encodeURIComponent(next)}`);
		expect(r.status).toBe(302);
		return new URL(r.location!);
	};
	/** A browser with no cookies at all for the preview host. */
	const fresh = () => {
		const b = new Browser(loopbackLookup);
		for (const [host, jar] of f.browser.jar) if (!host.includes('-p')) b.jar.set(host, new Map(jar));
		return b;
	};

	it('enters a preview host through a grant from the live app host, without a new step-up', async () => {
		await gw.store.db.query('update sessions set stepup_at = $1', [Date.now() - STEPUP_FRESH - 1000]);
		const first = await f.browser.request(`${previewOrigin()}/index.html?a=1`);
		expect(first.status).toBe(302);
		expect(first.location).toBe(`${relay}/__whc/preview?port=${preview.port}&next=${encodeURIComponent('/index.html?a=1')}`);
		const landed = await f.browser.follow(first.location!);
		expect(landed.url).toBe(`${previewOrigin()}/index.html?a=1`);
		expect(landed.text).toBe(`preview /index.html?a=1 host=localhost:${preview.port}`);
	});

	it('answers non-GET requests to a preview host without its cookie with 401', async () => {
		const r = await fresh().request(`${previewOrigin()}/api`, { method: 'POST', body: 'x' });
		expect(r.status).toBe(401);
		expect(r.location).toBeUndefined();
	});

	it('refuses bad ports and unsafe next paths with 400', async () => {
		for (const port of ['0', '65536', 'abc', '']) {
			expect((await f.browser.request(`${relay}/__whc/preview?port=${port}&next=/`)).status).toBe(400);
		}
		for (const next of ['//x', '/\\x', '/a\\b', 'https://x', '/a\u0001b']) {
			expect((await f.browser.request(`${relay}/__whc/preview?port=${preview.port}&next=${encodeURIComponent(next)}`)).status).toBe(400);
		}
	});

	it('will not mint a grant without the app host cookie, even with a control cookie', async () => {
		const controlOnly = new Browser(loopbackLookup);
		controlOnly.jar.set('whc.test', new Map(f.browser.jar.get('whc.test')));
		expect((await controlOnly.request(`${origin}/machines`)).status).toBe(200);
		const r = await controlOnly.request(`${relay}/__whc/preview?port=${preview.port}&next=/`);
		expect(r.status).toBe(403);
	});

	it('refuses a reused, tampered, misdirected or re-pointed grant', async () => {
		const good = await grantUrl('/ok');
		const b = fresh();
		const used = await b.request(good.toString());
		expect(used.status).toBe(302);
		expect(used.headers.location).toBe('/ok');
		expect(String(used.headers['set-cookie'])).toContain('__Host-whc_relay=');
		expect((await fresh().request(good.toString())).status).toBe(403);

		const tampered = await grantUrl('/ok');
		const [payload, mac] = tampered.searchParams.get('grant')!.split('.');
		const forged = JSON.parse(Buffer.from(payload!, 'base64url').toString());
		forged.n = '/evil';
		tampered.searchParams.set('grant', `${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${mac}`);
		tampered.searchParams.set('next', '/evil');
		expect((await fresh().request(tampered.toString())).status).toBe(403);

		const otherHost = await grantUrl('/ok');
		const moved = new URL(otherHost.pathname + otherHost.search, previewOrigin(preview.port + 1));
		expect((await fresh().request(moved.toString())).status).toBe(403);

		const repointed = await grantUrl('/ok');
		repointed.searchParams.set('next', '/elsewhere');
		expect((await fresh().request(repointed.toString())).status).toBe(403);

		const unsafe = await grantUrl('/ok');
		unsafe.searchParams.set('next', '//evil.example');
		expect((await fresh().request(unsafe.toString())).status).toBe(403);
	});

	it('refuses an expired grant', async () => {
		const g = await grantUrl('/');
		const later = Date.now() + 61_000;
		const spy = vi.spyOn(Date, 'now').mockReturnValue(later);
		try {
			expect((await fresh().request(g.toString())).status).toBe(403);
		} finally {
			spy.mockRestore();
		}
	});

	it('lets the connector refuse ports that are not previews', async () => {
		const landed = await f.browser.follow(`${previewOrigin(wh.port)}/`);
		expect(landed.status).toBe(403);
	});

	it('never relays /__whc/ paths', async () => {
		const before = wh.seen.length;
		expect((await f.browser.request(`${relay}/__whc/anything`)).status).toBe(404);
		expect(wh.seen.length).toBe(before);
	});

	it('uses each entry ticket once', async () => {
		const ticket = await requestOpen(f, machine.deviceId);
		expect((await f.browser.request(ticket)).status).toBe(302);
		expect((await f.browser.request(ticket)).status).toBe(401);
	});
});

describe('ending things', () => {
	it('keeps a control session alive while its relay session is used, and ends the relay session once the control session is idle', async () => {
		const other = newFlow(origin, loopbackLookup);
		other.authenticator = f.authenticator;
		other.login = f.login;
		await signIn(other);
		const otherRelay = await openMachine(other, machine.deviceId);
		const label = new URL(otherRelay).hostname.split('.')[0]!;
		const [{ control_session_id: csId }] = await gw.store.db.query<{ control_session_id: string }>('select control_session_id from relay_sessions where label = $1', [label]);
		const controlSeen = async () => Number((await gw.store.db.query<{ last_seen_at: number }>('select last_seen_at from sessions where id = $1', [csId]))[0]!.last_seen_at);
		await gw.store.db.query('update sessions set last_seen_at = $2 where id = $1', [csId, Date.now() - CONTROL_IDLE / 2]);
		const before = await controlSeen();
		expect((await other.browser.request(`${otherRelay}/api/echo`)).status).toBe(200);
		await gw.relay.flush();
		expect(await controlSeen()).toBeGreaterThan(before);

		await gw.store.db.query('update sessions set last_seen_at = $2 where id = $1', [csId, Date.now() - CONTROL_IDLE - 1000]);
		gw.relay.invalidate();
		expect((await other.browser.request(`${otherRelay}/api/echo`)).status).toBe(401);
		await gw.relay.sweep();
		const [row] = await gw.store.db.query<{ end_reason: string }>('select end_reason from relay_sessions where label = $1', [label]);
		expect(row!.end_reason).toBe('control_session_idle');
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});

	it('ends sessions from My machines, and their grants stop working', async () => {
		const label = new URL(relay).hostname.split('.')[0]!;
		const g = await f.browser.request(`${relay}/__whc/preview?port=${preview.port}&next=/`);
		await f.browser.request(`${origin}/machines/${machine.deviceId}/end`, { form: {} });
		expect((await new Browser(loopbackLookup).request(g.location!)).status).toBe(403);
		void label;
		const r = await f.browser.request(`${relay}/api/echo`);
		expect(r.status).toBe(401);
		const kinds = (await gw.store.listAudit(null)).map((a) => a.kind);
		expect(kinds).toContain('relay.ended');
	});

	it('removing the machine closes its socket with 4403 and the connector stops', async () => {
		await f.browser.request(`${origin}/machines/${machine.deviceId}/remove`, { form: {} });
		await expect(machine.running).resolves.toBe('revoked');
		expect(gw.hub.isOnline(machine.deviceId)).toBe(false);
	});

	it('signs out', async () => {
		const r = await f.browser.request(`${origin}/signout`, { form: {} });
		expect(r.status).toBe(303);
		expect((await f.browser.request(`${origin}/machines`)).status).toBe(303);
	});
});
