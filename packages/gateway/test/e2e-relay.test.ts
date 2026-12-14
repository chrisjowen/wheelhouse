import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { E2EClientSession, createE2ESessionKey, verifyE2EKeyBinding } from '../src/e2e.js';
import { publicKeyB64u } from '../src/connector/connector.js';
import { b64u } from '../src/protocol.js';
import { loadConfig, type Config } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { newFlow, acceptInvite, openMachine, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup, once } from './helpers.js';

let gateway: Gateway;
let config: Config;
let origin: string;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let flow: Flow;
let machine: Awaited<ReturnType<typeof pairMachine>>;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc-e2e.test:${port}`;
	config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) });
	gateway = await createGateway(config);
	await gateway.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'e2e' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'E2E test');
	machine = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3 });
}, 60_000);

afterAll(async () => {
	machine?.connector.stop();
	await gateway?.close();
	await app?.close();
});

describe('protocol-v3 sealed relay', () => {
	it('relays opaque encrypted HTTP request and response while preserving protocol-v2 clients', async () => {
		expect(gateway.hub.link(machine.deviceId)?.protocol).toBe(3);
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		expect((await flow.browser.request(`${relay}/api/echo`)).status).toBe(426);
		const control = await flow.browser.request(`${origin}/v1/e2e/devices/${machine.deviceId}/key`);
		expect(control.status).toBe(200);
		const keyInfo = JSON.parse(control.text);
		const devicePublicKey = publicKeyB64u(machine.privateKey);
		expect(verifyE2EKeyBinding(keyInfo.binding, machine.deviceId, devicePublicKey)).toBe(true);
		const sessionId = [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(keyInfo.binding, devicePublicKey, { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const secretCookie = 'wheelhouse_session=not-for-the-gateway';
		const payload = Buffer.from(JSON.stringify({ method: 'GET', path: '/api/echo', headers: [['cookie', secretCookie]], body: '' }));
		const envelope = client.seal('client-to-target', 0, payload);
		const packet = JSON.stringify({ streamId, envelope });
		expect(packet).not.toContain(secretCookie);
		expect(packet).not.toContain('/api/echo');

		const response = await flow.browser.request(`${relay}/__whc/e2e/http`, {
			method: 'POST',
			headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' },
			body: packet
		});
		expect(response.status).toBe(200);
		expect(response.text).not.toContain('/api/echo');
		expect(response.text).not.toContain(secretCookie);
		const sealed = JSON.parse(response.text);
		const plaintext = JSON.parse(client.open('target-to-client', sealed.envelope).toString('utf8'));
		expect(plaintext.status).toBe(200);
		expect(app.seen.at(-1)?.path).toBe('/api/echo');
		expect(app.seen.at(-1)?.headers.cookie).toBe(secretCookie);
	});

	it('streams a large encrypted HTTP response through opaque binary frames', async () => {
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		const binding = machine.connector.encryptionKeyBinding!;
		const sessionId = [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const request = Buffer.from(JSON.stringify({ method: 'GET', path: '/big?size=524288', headers: [], body: '' }));
		const envelope = client.seal('client-to-target', 0, request);
		const response = await flow.browser.request(`${relay}/__whc/e2e/http`, {
			method: 'POST', headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' },
			body: JSON.stringify({ streamId, envelope })
		});
		expect(response.status).toBe(200);
		const sealed = JSON.parse(response.text);
		const plaintext = JSON.parse(client.open('target-to-client', sealed.envelope).toString('utf8'));
		expect(Buffer.from(plaintext.body, 'base64url')).toHaveLength(524288);
	});

	it('streams large encrypted HTTP requests and preserves the target origin check', async () => {
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		const binding = machine.connector.encryptionKeyBinding!;
		const sessionId = [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const body = Buffer.alloc(512 * 1024, 7);
		const request = Buffer.from(JSON.stringify({ method: 'POST', path: '/upload', headers: [], body: b64u(body), originChecked: true }));
		const envelope = client.seal('client-to-target', 0, request);
		const response = await flow.browser.request(`${relay}/__whc/e2e/http`, {
			method: 'POST', headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' }, body: JSON.stringify({ streamId, envelope })
		});
		expect(response.status).toBe(200);
		const plaintext = JSON.parse(client.open('target-to-client', JSON.parse(response.text).envelope).toString('utf8'));
		expect(JSON.parse(Buffer.from(plaintext.body, 'base64url').toString('utf8'))).toMatchObject({ method: 'POST', bodyLength: body.length });
	});

	it('seals WebSocket bootstrap metadata and each application message', async () => {
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		const binding = machine.connector.encryptionKeyBinding!;
		const sessionId = [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const ws = flow.browser.websocket(`${relay.replace(/^http/, 'ws')}/__whc/e2e/ws`, ['wheelhouse.e2e.v1'], relay);
		const opened = once(ws, 'open');
		ws.on('error', () => {});
		await opened;
		const ready = once(ws, 'message');
		const init = Buffer.from(JSON.stringify({ path: '/ws', headers: [], protocols: ['wheelhouse.terminal.v1'], originChecked: true }));
		ws.send(JSON.stringify({ streamId, envelope: client.seal('client-to-target', 0, init) }));
		const [readyData] = await ready;
		expect(JSON.parse(Buffer.from(readyData as Buffer).toString('utf8'))).toEqual({ t: 'ready' });
		const echoed = once(ws, 'message');
		const message = Buffer.from(JSON.stringify({ binary: false, data: b64u(Buffer.from('sealed websocket payload')) }));
		ws.send(JSON.stringify(client.seal('client-to-target', 1, message)), { binary: true });
		const [response] = await echoed;
		const envelope = JSON.parse(Buffer.from(response as Buffer).toString('utf8'));
		const plaintext = JSON.parse(client.open('target-to-client', envelope).toString('utf8'));
		expect(Buffer.from(plaintext.data, 'base64url').toString()).toBe('sealed websocket payload');
		ws.close();
	});

	it('closes the browser socket when a second init packet arrives before the target accepts', async () => {
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		const binding = machine.connector.encryptionKeyBinding!;
		const sessionId = [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const ws = flow.browser.websocket(`${relay.replace(/^http/, 'ws')}/__whc/e2e/ws`, ['wheelhouse.e2e.v1'], relay);
		ws.on('error', () => {});
		await once(ws, 'open');
		const closed = once<number>(ws, 'close');
		const init = Buffer.from(JSON.stringify({ path: '/ws', headers: [], protocols: ['wheelhouse.terminal.v1'], originChecked: true }));
		ws.send(JSON.stringify({ streamId, envelope: client.seal('client-to-target', 0, init) }));
		ws.send(JSON.stringify({ streamId, envelope: client.seal('client-to-target', 1, init) }));
		const [code] = await closed;
		expect(code).toBe(1011);
	});

	it('refuses plaintext application relay after negotiation down to a v2 gateway', async () => {
		const waitForProtocol = async (protocol: number) => {
			for (let i = 0; i < 200; i++) {
				if (gateway.hub.link(machine.deviceId)?.protocol === protocol) return;
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			throw new Error(`connector did not negotiate protocol ${protocol}`);
		};
		gateway.hub.protocol = 2;
		gateway.hub.link(machine.deviceId)?.close(1012);
		try {
			await waitForProtocol(2);
			// At v2 the machine takes a session signed without a client key, as before.
			const relay = await openMachine(flow, machine.deviceId);
			const before = app.seen.length;
			expect((await flow.browser.request(`${relay}/api/echo`)).status).toBe(403);
			expect(app.seen).toHaveLength(before);
		} finally {
			gateway.hub.protocol = 3;
			gateway.hub.link(machine.deviceId)?.close(1012);
			await waitForProtocol(3);
		}
	});

	it('rejects a modified session binding before the target app receives it', async () => {
		const key = createE2ESessionKey();
		const relay = await openMachine(flow, machine.deviceId, key.publicKey);
		const binding = machine.connector.encryptionKeyBinding!;
		const sessionId = [...machine.connector.verified.keys()].at(-1)!;
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
		const before = app.seen.length;
		const packet = { streamId, envelope: client.seal('client-to-target', 0, Buffer.from(JSON.stringify({ method: 'GET', path: '/api/echo', headers: [], body: '' }))) };
		const changed = new E2EClientSession(binding, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId: 'different-session', streamId }, key.privateKey);
		// Encrypting a valid packet under another session's associated data fails target authentication.
		packet.envelope = changed.seal('client-to-target', 0, Buffer.from(JSON.stringify({ method: 'GET', path: '/api/echo', headers: [], body: '' })));
		const result = await flow.browser.request(`${relay}/__whc/e2e/http`, { method: 'POST', headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' }, body: JSON.stringify(packet) });
		expect(result.status).toBe(403);
		expect(app.seen).toHaveLength(before);
	});
});
