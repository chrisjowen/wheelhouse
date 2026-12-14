// Compatibility contracts for the connector-facing socket and persisted relational shapes.
// Higher-level HTTP, relay, pairing, mate and hosted behavior is exercised in e2e.test.ts,
// verified.test.ts, matelink.test.ts, hosted.test.ts and hosted-provision.test.ts.
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { createE2EIdentity } from '../src/e2e.js';
import { connectMessage, connectProtocolMessage, sign } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { Device } from '../src/store.js';
import { freePort, loopbackLookup } from './helpers.js';

let gw: Gateway;
let port: number;
let origin: string;
let device: Device;
let privateKey: ReturnType<typeof newKeyPair>['privateKey'];
const sockets = new Set<WebSocket>();

function opened(ws: WebSocket): Promise<void> {
	return new Promise((resolve, reject) => {
		ws.once('open', resolve);
		ws.once('error', reject);
	});
}

type MessageWaiter = { resolve: (message: Record<string, unknown>) => void; reject: (error: Error) => void };
type MessageBuffer = { values: Record<string, unknown>[]; waiters: MessageWaiter[]; error?: Error };
const messageBuffers = new WeakMap<WebSocket, MessageBuffer>();

function watchMessages(ws: WebSocket): MessageBuffer {
	const existing = messageBuffers.get(ws);
	if (existing) return existing;
	const buffer: MessageBuffer = { values: [], waiters: [] };
	messageBuffers.set(ws, buffer);
	ws.on('message', (data) => {
		try {
			const text = Array.isArray(data) ? Buffer.concat(data).toString('utf8') : Buffer.from(data as Buffer).toString('utf8');
			const message = JSON.parse(text) as Record<string, unknown>;
			const waiter = buffer.waiters.shift();
			if (waiter) waiter.resolve(message);
			else buffer.values.push(message);
		} catch (error) {
			buffer.error = error as Error;
			for (const waiter of buffer.waiters.splice(0)) waiter.reject(buffer.error);
		}
	});
	ws.on('error', (error) => {
		buffer.error = error;
		for (const waiter of buffer.waiters.splice(0)) waiter.reject(error);
	});
	return buffer;
}

function nextMessage(ws: WebSocket): Promise<Record<string, unknown>> {
	const buffer = watchMessages(ws);
	if (buffer.error) return Promise.reject(buffer.error);
	const message = buffer.values.shift();
	if (message) return Promise.resolve(message);
	return new Promise((resolve, reject) => buffer.waiters.push({ resolve, reject }));
}

function closed(ws: WebSocket): Promise<{ code: number; reason: string }> {
	return new Promise((resolve) => ws.once('close', (code, reason) => resolve({ code, reason: reason.toString() })));
}

const HEARTBEAT_MS = 1_000;

async function socket(options: { autoPong?: boolean } = {}) {
	const ws = new WebSocket(`${origin.replace(/^http/, 'ws')}/v1/connect`, [], { lookup: loopbackLookup } as never);
	sockets.add(ws);
	watchMessages(ws);
	if (options.autoPong) {
		ws.on('message', (data) => {
			const message = JSON.parse(Buffer.from(data as Buffer).toString('utf8')) as Record<string, unknown>;
			if (message.t === 'ping') ws.send(JSON.stringify({ t: 'pong', ts: message.ts }));
		});
	}
	await opened(ws);
	const hello = await nextMessage(ws);
	return { ws, hello };
}

type AuthOptions = { protocol?: number; id?: string; key?: typeof privateKey; badSignature?: boolean; signProtocol?: number | false };

function sendAuth(
	ws: WebSocket,
	hello: Record<string, unknown>,
	options: AuthOptions = {}
): void {
	const protocol = options.protocol ?? 2;
	const id = options.id ?? device.id;
	const key = options.key ?? privateKey;
	const signer = options.badSignature ? newKeyPair().privateKey : key;
	const signProtocol = options.signProtocol === false ? undefined : options.signProtocol ?? (protocol >= 3 ? protocol : undefined);
	ws.send(JSON.stringify({
		t: 'auth',
		protocol,
		deviceId: id,
		sig: sign(signer, connectMessage(String(hello.nonce), id)),
		...(signProtocol !== undefined ? { protocolSig: sign(signer, connectProtocolMessage(String(hello.nonce), id, signProtocol)) } : {}),
		...(protocol >= 3 ? { e2eKey: createE2EIdentity(id, signer).binding } : {}),
		agent: { name: 'contract-test', version: '1.2.3' },
		features: [],
		...(protocol >= 2 ? { pins: [] } : {})
	}));
}

async function authenticate(
	ws: WebSocket,
	hello: Record<string, unknown>,
	options: AuthOptions = {}
): Promise<Record<string, unknown>> {
	sendAuth(ws, hello, options);
	return nextMessage(ws);
}

beforeAll(async () => {
	port = await freePort();
	origin = `http://whc.test:${port}`;
	const config = loadConfig({ WHC_PUBLIC_URL: origin, PORT: String(port) });
	gw = await createGateway(config, { heartbeatMs: HEARTBEAT_MS });
	gw.hub.protocol = 2;
	await gw.listen(port, '127.0.0.1');
	const user = await gw.store.createUser('Contract owner', false);
	privateKey = newKeyPair().privateKey;
	device = await gw.store.addHostedDevice(user.id, 'Contract connector', publicKeyB64u(privateKey), 'linux-x64', '0.1.0');
}, 120_000);

afterEach(() => {
	for (const ws of sockets) ws.terminate();
	sockets.clear();
});

afterAll(async () => {
	await gw?.close();
});

describe('GET /v1/connect', () => {
	it('pins the v2 hello → signed auth → ready exchange and application heartbeats', async () => {
		const { ws, hello } = await socket();
		expect(hello).toMatchObject({ t: 'hello', protocol: 2, server: 'wheelhouse-cloud/0.1.0' });
		expect(hello.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);

		const ready = await authenticate(ws, hello);
		expect(ready).toEqual({
			t: 'ready',
			protocol: 2,
			deviceId: device.id,
			heartbeatMs: HEARTBEAT_MS,
			limits: { maxStreams: 256, window: 262144, maxFrame: 65536, maxBody: 33554432, maxWsMessage: 4194304 },
			features: []
		});

		const ping = await nextMessage(ws);
		expect(ping).toMatchObject({ t: 'ping' });
		expect(typeof ping.ts).toBe('number');
		ws.send(JSON.stringify({ t: 'pong', ts: ping.ts }));
		const nextPing = await nextMessage(ws);
		expect(nextPing).toMatchObject({ t: 'ping' });
		ws.send(JSON.stringify({ t: 'pong', ts: nextPing.ts }));
		expect(ws.readyState).toBe(WebSocket.OPEN);
	}, 15_000);

	it('negotiates the lower connector/gateway version without silently changing the range', async () => {
		const v1Connector = await socket({ autoPong: true });
		const v1Ready = await authenticate(v1Connector.ws, v1Connector.hello, { protocol: 1 });
		expect(v1Ready).toMatchObject({ t: 'ready', protocol: 1, deviceId: device.id });
		v1Connector.ws.terminate();

		gw.hub.protocol = 1;
		try {
			const v1Gateway = await socket({ autoPong: true });
			const v1GatewayReady = await authenticate(v1Gateway.ws, v1Gateway.hello, { protocol: 2 });
			expect(v1GatewayReady).toMatchObject({ t: 'ready', protocol: 1, deviceId: device.id });
		} finally {
			gw.hub.protocol = 2;
		}
	});

	it('closes an unsupported connector version with 4426', async () => {
		const { ws, hello } = await socket();
		const done = closed(ws);
		sendAuth(ws, hello, { protocol: 0 });
		expect(await done).toEqual({ code: 4426, reason: 'unsupported protocol' });
	});

	it('rejects an unknown device and a bad device signature with 4401', async () => {
		for (const auth of [
			{ id: '00000000-0000-4000-8000-000000000000' },
			{ badSignature: true }
		]) {
			const { ws, hello } = await socket();
			const done = closed(ws);
			sendAuth(ws, hello, auth);
			expect(await done).toEqual({ code: 4401, reason: 'unknown device' });
		}
	});

	it('closes a replaced device socket with 4409', async () => {
		const first = await socket({ autoPong: true });
		await authenticate(first.ws, first.hello);
		const oldClosed = closed(first.ws);
		const second = await socket({ autoPong: true });
		await authenticate(second.ws, second.hello);
		expect(await oldClosed).toEqual({ code: 4409, reason: 'replaced by a newer connection' });
	});

	it('closes a revoked device socket with 4403', async () => {
		const user = await gw.store.createUser('Revoked connector owner', false);
		const key = newKeyPair().privateKey;
		const revoked = await gw.store.addHostedDevice(user.id, 'Revoked connector', publicKeyB64u(key), 'linux-x64');
		await gw.store.revokeDevice(revoked.id);
		const { ws, hello } = await socket();
		const done = closed(ws);
		sendAuth(ws, hello, { id: revoked.id, key });
		expect(await done).toEqual({ code: 4403, reason: 'device revoked' });
	});

	it('closes a connector that misses the application heartbeat with 4408', async () => {
		const { ws, hello } = await socket();
		await authenticate(ws, hello);
		const ping = await nextMessage(ws);
		expect(ping.t).toBe('ping');
		// The gateway drops the link after 2.5 heartbeat intervals without a pong.
		expect(await closed(ws)).toEqual({ code: 4408, reason: 'heartbeat timeout' });
	}, 15_000);
});

describe('protocol-v3 signed connect (protocol.md §4)', () => {
	it('refuses a v3 connect whose protocol was tampered after signing', async () => {
		const { ws, hello } = await socket();
		const done = closed(ws);
		sendAuth(ws, hello, { protocol: 3, signProtocol: 2 });
		expect(await done).toEqual({ code: 4400, reason: 'invalid protocol signature' });
	});

	it('refuses a v3 connect that omits protocolSig', async () => {
		const { ws, hello } = await socket();
		const done = closed(ws);
		sendAuth(ws, hello, { protocol: 3, signProtocol: false });
		expect(await done).toEqual({ code: 4400, reason: 'protocol v3 requires a signed protocol' });
	});

	it('accepts a signed v3 connect and negotiates protocol 3', async () => {
		const user = await gw.store.createUser('Signed v3 connector owner', false);
		const key = newKeyPair().privateKey;
		const fresh = await gw.store.addHostedDevice(user.id, 'Signed v3 connector', publicKeyB64u(key), 'linux-x64');
		gw.hub.protocol = 3;
		try {
			const { ws, hello } = await socket({ autoPong: true });
			const ready = await authenticate(ws, hello, { protocol: 3, id: fresh.id, key });
			expect(ready).toMatchObject({ t: 'ready', protocol: 3, deviceId: fresh.id });
			ws.terminate();
		} finally {
			gw.hub.protocol = 2;
		}
	});

	it('keeps a legacy v2 connector working unsealed', async () => {
		const { ws, hello } = await socket({ autoPong: true });
		const ready = await authenticate(ws, hello, { protocol: 2 });
		expect(ready).toMatchObject({ t: 'ready', protocol: 2, deviceId: device.id });
		ws.terminate();
	});

	it('refuses a once-sealed device that later announces a lower protocol or omits protocolSig', async () => {
		const user = await gw.store.createUser('Sealed connector owner', false);
		const key = newKeyPair().privateKey;
		const sealed = await gw.store.addHostedDevice(user.id, 'Sealed connector', publicKeyB64u(key), 'linux-x64');
		gw.hub.protocol = 3;
		try {
			const first = await socket({ autoPong: true });
			const firstReady = await authenticate(first.ws, first.hello, { protocol: 3, id: sealed.id, key });
			expect(firstReady).toMatchObject({ t: 'ready', protocol: 3, deviceId: sealed.id });
			first.ws.terminate();

			const lower = await socket();
			const lowerClosed = closed(lower.ws);
			sendAuth(lower.ws, lower.hello, { protocol: 2, id: sealed.id, key });
			expect(await lowerClosed).toEqual({ code: 4400, reason: 'this device requires a signed protocol-v3 connect' });

			const omitted = await socket();
			const omittedClosed = closed(omitted.ws);
			sendAuth(omitted.ws, omitted.hello, { protocol: 3, id: sealed.id, key, signProtocol: false });
			expect(await omittedClosed).toEqual({ code: 4400, reason: 'protocol v3 requires a signed protocol' });
		} finally {
			gw.hub.protocol = 2;
		}
	});
});

describe('persisted row columns', () => {
	const expected: Record<string, string[]> = {
		users: ['id', 'name', 'is_admin', 'webauthn_user_id', 'created_at', 'disabled_at', 'github_id', 'github_login', 'github_token', 'github_token_at', 'emails', 'teams_made', 'oidc_issuer', 'oidc_subject', 'github_emails', 'oidc_emails', 'password_emails'],
		passkeys: ['id', 'user_id', 'public_key', 'counter', 'transports', 'name', 'created_at', 'last_used_at'],
		invites: ['id', 'token_hash', 'kind', 'is_admin', 'user_id', 'note', 'created_by', 'created_at', 'expires_at', 'used_at', 'used_by', 'revoked_at', 'github_login'],
		sessions: ['id', 'token_hash', 'user_id', 'created_at', 'last_seen_at', 'expires_at', 'stepup_at', 'ended_at', 'ip', 'user_agent', 'github', 'prev_token_hash', 'prev_until', 'rotated_at'],
		devices: ['id', 'user_id', 'public_key', 'fingerprint', 'name', 'platform', 'agent_version', 'paired_at', 'last_connected_at', 'last_seen_at', 'revoked_at', 'org_id', 'signed_v3_at', 'sealed_origin_at', 'machine_label', 'grants_at'],
		machine_certificates: ['id', 'device_id', 'requested_at', 'issued_at', 'serial', 'names', 'not_before', 'not_after', 'spki_sha256'],
		pairings: ['id', 'public_key', 'fingerprint', 'user_code', 'name', 'platform', 'agent_name', 'agent_version', 'ip', 'choices', 'created_at', 'expires_at', 'status', 'user_id', 'device_id', 'decided_at', 'pin_challenge', 'pin_result'],
		pairing_keys: ['id', 'user_id', 'key_hash', 'ip', 'pins', 'created_at', 'expires_at', 'used_at', 'pairing_id', 'cancelled_at'],
		relay_sessions: ['id', 'label', 'user_id', 'device_id', 'control_session_id', 'created_at', 'expires_at', 'last_seen_at', 'ended_at', 'end_reason', 'ip', 'user_agent', 'requests', 'sockets', 'bytes_in', 'bytes_out'],
		relay_entries: ['token_hash', 'session_id', 'port', 'created_at', 'prev_token_hash', 'prev_until', 'rotated_at'],
		audit: ['id', 'at', 'user_id', 'device_id', 'kind', 'ip', 'detail'],
		hosted_machines: ['id', 'user_id', 'name', 'size', 'region', 'plan', 'crew', 'state', 'state_at', 'stop_reason', 'provisioner', 'instance_id', 'device_id', 'created_at', 'deleted_at', 'running_since', 'active_at', 'meter_month', 'meter_ms', 'token_hash', 'token_expires_at', 'token_used_at', 'agent', 'auth', 'provider', 'opened_at', 'github_sent', 'ssh_host_keys', 'ssh_host_keys_sig', 'pins', 'org_id', 'create_request_id', 'pending_device_key', 'pending_trust_mode', 'provider_identity_at', 'trusted_device_fingerprint', 'trusted_device_at', 'trust_confirmed_by', 'drain_verified_at', 'hibernated_at', 'ephemeral', 'launched_for'],
		mates: ['id', 'user_id', 'name', 'charter', 'parent_ref', 'machine_ref', 'projects', 'home', 'created_at', 'retired_at', 'org_id'],
		github_signins: ['id', 'token_hash', 'state', 'verifier', 'next', 'created_at', 'expires_at', 'github_id', 'github_login', 'github_name', 'github_token', 'github_scopes'],
		oidc_signins: ['id', 'token_hash', 'state', 'verifier', 'nonce', 'next', 'created_at', 'expires_at', 'oidc_issuer', 'oidc_subject', 'oidc_name', 'oidc_emails', 'provider'],
		password_identities: ['id', 'email', 'hash', 'user_id', 'created_at', 'updated_at', 'verified_at'],
		password_tokens: ['id', 'identity_id', 'kind', 'token_hash', 'next', 'created_at', 'expires_at', 'used_at'],
		password_signins: ['id', 'token_hash', 'identity_id', 'next', 'created_at', 'expires_at'],
		access_requests: ['id', 'kind', 'contact', 'note', 'ip', 'created_at', 'invited_at', 'invite_id', 'dismissed_at', 'handled_by'],
		ssh_keys: ['id', 'user_id', 'device_id', 'public_key', 'fingerprint', 'created_at', 'revoked_at'],
		machine_mate_lists: ['machine_id', 'user_id', 'version', 'content', 'assertion', 'signed_at'],
		home_commands: ['request_id', 'user_id', 'machine_id', 'intent_hash', 'intent', 'intent_signature', 'signer_device_id', 'status', 'result', 'created_at', 'updated_at'],
		hosted_events: ['cursor', 'machine_id', 'home_id', 'user_id', 'state', 'reachable', 'at'],
		hosted_reservations: ['user_id', 'slot', 'request_id', 'machine_id', 'created_at'],
		mate_launches: ['id', 'user_id', 'request_id', 'device_id', 'parent_ref', 'name', 'charter', 'projects', 'size', 'region', 'plan', 'agent', 'auth', 'provider', 'ssh_key_id', 'machine_id', 'mate_id', 'state', 'message', 'created_at', 'expires_at', 'decided_at', 'ephemeral', 'launched_for'],
		organizations: ['id', 'slug', 'name', 'kind', 'plan', 'personal_of', 'created_by', 'created_at', 'suspended_at', 'docket_binding', 'hook_id', 'set_up_at'],
		org_members: ['org_id', 'user_id', 'role', 'joined_at'],
		org_domains: ['domain', 'org_id'],
		operator_overrides: ['org_id', 'feature', 'state', 'limits', 'reason', 'set_by', 'set_at'],
		org_features: ['org_id', 'feature', 'enabled', 'limits', 'why', 'set_by', 'set_at'],
		team_features: ['team_id', 'feature', 'enabled', 'limits', 'why', 'set_by', 'set_at'],
		spend_notices: ['org_id', 'month', 'level', 'spent', 'cap', 'at'],
		event_sources: ['id', 'org_id', 'team_id', 'preset', 'name', 'hook_path', 'secret', 'previous_secret', 'previous_until', 'accept', 'limits', 'deliver_to', 'paused', 'created_by', 'created_at'],
		event_receipts: ['id', 'at', 'org_id', 'source_id', 'delivery', 'kind', 'outcome', 'bytes', 'ships', 'event', 'routed']
	};

	it('preserves the current persisted schema used by gateway flows', async () => {
		for (const [table, columns] of Object.entries(expected)) {
			const rows = await gw.store.db.query<{ column_name: string }>(
				"select column_name from information_schema.columns where table_schema = 'public' and table_name = $1 order by ordinal_position",
				[table]
			);
			expect(rows.map((row) => row.column_name), table).toEqual(columns);
		}
	});
});
