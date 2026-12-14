// Live check against a deployed gateway: the reference connector and a fake Wheelhouse on this
// machine, relayed through the real gateway over the internet.
//
//   WHC_E2E_GATEWAY=https://gateway.example.net WHC_E2E_INVITE=<a one-time invite link> npm run test:live
//
// It signs up a throwaway account with a virtual passkey, pairs, relays HTTP and a WebSocket, then
// removes the machine. Skipped unless both variables are set. Signing in is with GitHub, which a
// test can't drive, so it signs in through the fake GitHub in test/helpers.ts: the gateway it checks
// must use that one (WHC_GITHUB_URL and WHC_GITHUB_API), so this is for a staging gateway.
import { afterAll, describe, expect, it } from 'vitest';
import { fakeWheelhouse, once } from './helpers.js';
import { acceptInvite, newFlow, openMachine, pairMachine } from './flow.js';

const gateway = process.env.WHC_E2E_GATEWAY;
const invite = process.env.WHC_E2E_INVITE;

describe.skipIf(!gateway || !invite)('live gateway', () => {
	let cleanup: Array<() => Promise<unknown> | void> = [];
	afterAll(async () => {
		for (const fn of cleanup.reverse()) await fn();
	});

	it('relays HTTP and WebSocket to a machine through the deployed gateway', async () => {
		const wh = await fakeWheelhouse();
		cleanup.push(() => wh.close());
		const f = newFlow(gateway!);
		await acceptInvite(f, invite!, `e2e check ${new Date().toISOString().slice(0, 16)}`);
		const machine = await pairMachine(f, { app: wh.url, name: 'e2e stub machine' });
		cleanup.push(() => machine.connector.stop());
		const relay = await openMachine(f, machine.deviceId);
		expect(relay).toMatch(/^https:\/\/[a-z2-7]{20}\./);

		const r = await f.browser.request(`${relay}/api/echo?live=1`);
		expect(r.status).toBe(200);
		expect(JSON.parse(r.text)).toMatchObject({ method: 'GET', path: '/api/echo?live=1' });
		const post = await f.browser.request(`${relay}/api/upload`, { method: 'POST', body: Buffer.alloc(300_000, 1) });
		expect(JSON.parse(post.text).bodyLength).toBe(300_000);
		const big = await f.browser.request(`${relay}/big?size=${2 * 1024 * 1024}`);
		expect(big.body.length).toBe(2 * 1024 * 1024);

		const ws = f.browser.websocket(`${relay.replace(/^https/, 'wss')}/ws`, ['wheelhouse.terminal.v1'], relay);
		await once(ws, 'open');
		expect(ws.protocol).toBe('wheelhouse.terminal.v1');
		ws.send('ping over the internet');
		const [msg] = await once<any>(ws, 'message');
		expect(msg.toString()).toBe('ping over the internet');
		ws.close();

		const removed = await f.browser.request(`${gateway}/machines/${machine.deviceId}/remove`, { form: {} });
		expect(removed.status).toBe(303);
		await expect(machine.running).resolves.toBe('revoked');
	}, 90_000);
});
