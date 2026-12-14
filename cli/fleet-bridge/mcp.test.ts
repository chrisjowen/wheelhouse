import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ResourceUpdatedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NOT_RUNNING, serveMcp } from './mcp';
import { serveSocket } from './socket';

let dir: string;
let server: Server | null;
let client: Client | null;
const asked: { method: string; params: unknown }[] = [];
const subscribers = new Set<(changed: string[]) => void>();

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'fb-'));
	asked.length = 0;
	server = null;
	client = null;
});
afterEach(async () => {
	await client?.close();
	await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
	rmSync(dir, { recursive: true, force: true });
});

/** A running bridge's door that answers every request with what it was asked. */
async function bridge() {
	server = await serveSocket(
		path.join(dir, 'bridge.sock'),
		async (method, params) => {
			asked.push({ method, params });
			if (method === 'status') return { running: true, fleet: { slug: 'acme-shipyard' } };
			if (method === 'feed') return { items: [{ cursor: 4, text: 'Chris merged #209' }] };
			return { ok: true };
		},
		subscribers
	);
}

async function face() {
	const [a, b] = InMemoryTransport.createLinkedPair();
	await serveMcp(path.join(dir, 'bridge.sock'), '0.0.0-test', a);
	client = new Client({ name: 'infinitary-test', version: '1' });
	await client.connect(b);
	return client;
}

const json = (r: unknown) =>
	JSON.parse((r as { content: { text: string }[] }).content[0]!.text) as Record<string, unknown>;

describe('the bridge’s MCP face', () => {
	it('lists the fleet tools, reads marked read-only and changes not', async () => {
		await bridge();
		const c = await face();
		const tools = (await c.listTools()).tools;
		const readOnly = Object.fromEntries(tools.map((t) => [t.name, t.annotations?.readOnlyHint]));
		expect(readOnly).toMatchObject({
			bridge_status: true,
			fleet_feed: true,
			fleet_people: true,
			fleet_notifications: true,
			reviews_waiting: true,
			tell_fleet: false,
			notification_state: false,
			send_to_first_mate: false,
			bridge_connect: false,
			bridge_setup: false
		});
	});

	it('answers each tool through the running bridge', async () => {
		await bridge();
		const c = await face();
		expect(json(await c.callTool({ name: 'bridge_status', arguments: {} }))).toMatchObject({
			running: true
		});
		expect(json(await c.callTool({ name: 'fleet_feed', arguments: { limit: 5 } }))).toEqual({
			items: [{ cursor: 4, text: 'Chris merged #209' }]
		});
		await c.callTool({
			name: 'send_to_first_mate',
			arguments: { items: [{ notification: 'ntf_abc' }, { event: 4 }] }
		});
		await c.callTool({ name: 'tell_fleet', arguments: { text: 'Staging is back', to: ['chris'] } });
		expect(asked.map((a) => a.method)).toEqual(['status', 'feed', 'sendToFirstMate', 'tell']);
		expect(asked[2]!.params).toEqual({ items: [{ notification: 'ntf_abc' }, { event: 4 }] });
	});

	it('says how to start the bridge when it is not running', async () => {
		const c = await face();
		expect(json(await c.callTool({ name: 'bridge_status', arguments: {} }))).toEqual({
			running: false,
			message: NOT_RUNNING
		});
		const feed = await c.callTool({ name: 'fleet_feed', arguments: {} });
		expect(feed.isError).toBe(true);
		expect((feed.content as { text: string }[])[0]!.text).toBe(NOT_RUNNING);
	});

	it('tells a subscriber when the bridge says what it shows changed', async () => {
		await bridge();
		const c = await face();
		const updated: string[] = [];
		c.setNotificationHandler(ResourceUpdatedNotificationSchema, (n) => {
			updated.push(n.params.uri);
		});
		const listed = (await c.listResources()).resources.map((r) => r.uri);
		expect(listed).toContain('fleet-bridge://feed');
		await c.subscribeResource({ uri: 'fleet-bridge://feed' });
		for (let i = 0; i < 50 && subscribers.size === 0; i++)
			await new Promise((r) => setTimeout(r, 20));
		for (const s of subscribers) s(['feed', 'people']);
		for (let i = 0; i < 50 && updated.length === 0; i++)
			await new Promise((r) => setTimeout(r, 20));
		expect(updated).toEqual(['fleet-bridge://feed']);
	});
});
