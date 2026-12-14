// A protocol-v3 session is bound to the client that opened it (protocol.md §11.2): the passkey signs
// the client's X25519 session key, and the machine serves sealed streams only from that key. A party
// holding only gateway-side state (the device key, the target key binding and the session id it
// assigned) can no longer seal its own requests into a session the user opened.
import crypto from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { E2EClientSession, createE2ESessionKey, type E2EEnvelope } from '../src/e2e.js';
import { publicKeyB64u } from '../src/connector/connector.js';
import { loadConfig, type Config } from '../src/config.js';
import { isChallengeFor, sessionBindingChallenge } from '../src/protocol.js';
import { VERIFY_WAIT_MS, type DeviceLink } from '../src/relay/hub.js';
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
	origin = `http://whc-bind.test:${port}`;
	config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) });
	gateway = await createGateway(config);
	await gateway.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'bind' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'Bind test');
	machine = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3 });
}, 60_000);

afterAll(async () => {
	machine?.connector.stop();
	await gateway?.close();
	await app?.close();
});

const link = (): DeviceLink => gateway.hub.link(machine.deviceId)!;
const latestSession = () => [...machine.connector.verified.entries()].sort((a, b) => b[1].signedAt - a[1].signedAt)[0]![0];

/** Opens a session for a trusted client holding `key`; returns the relay origin and the session id. */
async function openBound(key = createE2ESessionKey()) {
	const relay = await openMachine(flow, machine.deviceId, key.publicKey);
	return { relay, sessionId: latestSession(), key };
}

function post(relay: string, streamId: string, envelope: E2EEnvelope) {
	return flow.browser.request(`${relay}/__whc/e2e/http`, {
		method: 'POST',
		headers: { 'content-type': 'application/vnd.wheelhouse.e2e+json' },
		body: JSON.stringify({ streamId, envelope })
	});
}

const injected = (path: string) => Buffer.from(JSON.stringify({ method: 'POST', path, headers: [], body: '', originChecked: true }));

describe('protocol-v3 sessions are bound to their client', () => {
	it('advertises session-bind, and the gateway takes it at v3', () => {
		expect(link().protocol).toBe(3);
		expect(link().features).toContain('session-bind');
	});

	it('refuses a sealed request from a client built only from gateway-held state', async () => {
		const { relay, sessionId } = await openBound();
		// Only what the gateway already holds: the enrolled device key, the target key binding from
		// `auth`, and the relay session id it assigned (Evidence E1 of the layer-3 design).
		const streamId = crypto.randomUUID();
		const forged = new E2EClientSession(link().encryptionKey!, link().device.public_key, { deviceId: machine.deviceId, sessionId, streamId });
		const before = app.seen.length;
		const res = await post(relay, streamId, forged.seal('client-to-target', 0, injected('/api/injected-by-gateway')));
		expect(res.status).toBe(403);
		expect(app.seen.slice(before).map((s) => s.path)).not.toContain('/api/injected-by-gateway');
	});

	it('refuses a forged envelope that claims the bound client key', async () => {
		const { relay, sessionId, key } = await openBound();
		const streamId = crypto.randomUUID();
		const forged = new E2EClientSession(link().encryptionKey!, link().device.public_key, { deviceId: machine.deviceId, sessionId, streamId });
		const envelope = { ...forged.seal('client-to-target', 0, injected('/api/injected-by-gateway')), clientKey: key.publicKey };
		const before = app.seen.length;
		const res = await post(relay, streamId, envelope);
		expect(res.status).toBe(403);
		expect(app.seen.slice(before).map((s) => s.path)).not.toContain('/api/injected-by-gateway');
	});

	it('refuses a forged WebSocket from a client built only from gateway-held state', async () => {
		const { relay, sessionId } = await openBound();
		const streamId = crypto.randomUUID();
		const forged = new E2EClientSession(link().encryptionKey!, link().device.public_key, { deviceId: machine.deviceId, sessionId, streamId });
		const ws = flow.browser.websocket(`${relay.replace(/^http/, 'ws')}/__whc/e2e/ws`, ['wheelhouse.e2e.v1'], relay);
		ws.on('error', () => {});
		await once(ws, 'open');
		const messages: unknown[] = [];
		ws.on('message', (m) => messages.push(m));
		const closed = once<number>(ws, 'close');
		const init = Buffer.from(JSON.stringify({ path: '/ws', headers: [], protocols: ['wheelhouse.terminal.v1'], originChecked: true }));
		ws.send(JSON.stringify({ streamId, envelope: forged.seal('client-to-target', 0, init) }));
		await closed;
		expect(messages).toHaveLength(0);
	});

	it('serves the client whose key the passkey bound, on every stream of its session', async () => {
		const { relay, sessionId, key } = await openBound();
		for (const path of ['/api/echo', '/api/echo?again']) {
			const streamId = crypto.randomUUID();
			const client = new E2EClientSession(machine.connector.encryptionKeyBinding!, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, key.privateKey);
			const res = await post(relay, streamId, client.seal('client-to-target', 0, Buffer.from(JSON.stringify({ method: 'GET', path, headers: [], body: '' }))));
			expect(res.status).toBe(200);
			expect(JSON.parse(client.open('target-to-client', JSON.parse(res.text).envelope).toString('utf8')).status).toBe(200);
			expect(app.seen.at(-1)?.path).toBe(path);
		}
	});

	it('refuses a session key bound to another session', async () => {
		const first = await openBound();
		const { relay, sessionId } = await openBound();
		const streamId = crypto.randomUUID();
		const client = new E2EClientSession(machine.connector.encryptionKeyBinding!, publicKeyB64u(machine.privateKey), { deviceId: machine.deviceId, sessionId, streamId }, first.key.privateKey);
		const before = app.seen.length;
		const res = await post(relay, streamId, client.seal('client-to-target', 0, injected('/api/other-session')));
		expect(res.status).toBe(403);
		expect(app.seen).toHaveLength(before);
	});

	it('refuses a binding replayed into another session', async () => {
		// The user opens a session with their client key; the gateway keeps the signed assertion.
		const key = createE2ESessionKey();
		const options = await flow.browser.postJson(`${origin}/machines/${machine.deviceId}/open/options`, { clientKey: key.publicKey });
		expect(options.options.challenge).toBe(sessionBindingChallenge(options.challenge, key.publicKey));
		const assertion = flow.authenticator.get(options.options);
		const opened = await flow.browser.postJson(`${origin}/machines/${machine.deviceId}/open/verify`, { ceremonyId: options.ceremonyId, sessionId: options.sessionId, response: assertion, clientKey: key.publicKey });
		expect(opened.ok).toBe(true);
		// It then asks the machine for another session and hands it the same signature and key.
		const sessionId = crypto.randomUUID();
		const issued = await link().request({ t: 'session.challenge', sessionId }, 'session.challenge', VERIFY_WAIT_MS);
		expect(isChallengeFor(issued?.challenge, 'session')).toBe(true);
		const replayed = await link().request({ t: 'session.verify', sessionId, assertion, clientKey: key.publicKey }, 'session.verified', VERIFY_WAIT_MS);
		expect(replayed).toMatchObject({ ok: false, reason: 'signed another challenge' });
		expect(machine.connector.verified.has(sessionId)).toBe(false);
	});

	it('refuses a v3 session the passkey signed without a client key', async () => {
		const sessionId = crypto.randomUUID();
		const issued = await link().request({ t: 'session.challenge', sessionId }, 'session.challenge', VERIFY_WAIT_MS);
		const assertion = flow.authenticator.get({ challenge: issued!.challenge, allowCredentials: (issued!.credentials as string[]).map((id) => ({ id })) });
		const reply = await link().request({ t: 'session.verify', sessionId, assertion }, 'session.verified', VERIFY_WAIT_MS);
		expect(reply).toMatchObject({ ok: false, reason: 'the session is not bound to a client key' });
		expect(machine.connector.verified.has(sessionId)).toBe(false);
		// The gateway doesn't ask for the passkey at all without one.
		const open = await flow.browser.request(`${origin}/machines/${machine.deviceId}/open/options`, { json: {} });
		expect(open.status).toBe(400);
	});
});
