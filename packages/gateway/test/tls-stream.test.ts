// The `tls` byte stream behind the `sealed-origin` feature (protocol.md §12.3, §12.7): the gateway
// opens one per browser TLS connection to a machine that serves its own origin, carries the records
// unchanged under flow control with `tls`'s own window, and from the first such connect opens no
// relay session to that machine again.
import crypto from 'node:crypto';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Connector, type SealedOriginHandler } from '../src/connector/connector.js';
import { loadConfig } from '../src/config.js';
import { CHALLENGE_WAIT_MS, type DeviceLink } from '../src/relay/hub.js';
import { openTcp, openTls, type TcpEvents } from '../src/relay/tcp.js';
import { LIMITS, TLS_WINDOW, machineHost, type ResetCode } from '../src/protocol.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, pairMachine, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

let gateway: Gateway;
let origin: string;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let flow: Flow;
let sealed: Awaited<ReturnType<typeof pairMachine>>;
let plain: Awaited<ReturnType<typeof pairMachine>>;
const labels: string[] = [];
let certificate = true;
/** What the machine's TLS server does with the next stream it is handed. */
let serve: (stream: Duplex, info: { host: string; ip?: string }) => void = () => {};
const handler: SealedOriginHandler = {
	onLabel: (label) => labels.push(label),
	hasCertificate: () => certificate,
	serve: (stream, info) => serve(stream, info)
};

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc-tls.test:${port}`;
	const config = loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) });
	gateway = await createGateway(config, { sealedOrigin: true });
	await gateway.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	flow = newFlow(origin, loopbackLookup);
	const { token } = await gateway.store.createInvite({ kind: 'signup', isAdmin: true, note: 'tls' });
	await acceptInvite(flow, `${origin}/invite/${token}`, 'TLS test');
	sealed = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, sealedOrigin: handler, name: 'Sealed' });
	plain = await pairMachine(flow, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, name: 'Plain' });
}, 60_000);

afterAll(async () => {
	sealed?.connector.stop();
	plain?.connector.stop();
	await gateway?.close();
	await app?.close();
});

const link = (m = sealed): DeviceLink => gateway.hub.link(m.deviceId)!;
const domain = () => 'm.whc-tls.test';
const appHost = () => `${link().origin!.label}.${domain()}`;

/** A gateway-side stream's events, as promises and counts. */
function watch() {
	const got: Buffer[] = [];
	const held: (() => void)[] = [];
	let hold = false;
	let accept!: () => void;
	let ended!: () => void;
	let gone!: (v: { why: ResetCode | string; message?: string }) => void;
	let drain = () => {};
	const events: TcpEvents = {
		accepted: () => accept(),
		data: (payload, passed) => {
			got.push(payload);
			if (hold) held.push(passed);
			else passed();
		},
		end: () => ended(),
		gone: (why, message) => gone({ why, message }),
		drain: () => drain()
	};
	return {
		events,
		got,
		accepted: new Promise<void>((r) => (accept = r)),
		ended: new Promise<void>((r) => (ended = r)),
		gone: new Promise<{ why: ResetCode | string; message?: string }>((r) => (gone = r)),
		bytes: () => got.reduce((n, b) => n + b.length, 0),
		/** Stop crediting what arrives, until `release`. */
		holdCredit: () => (hold = true),
		release: () => {
			hold = false;
			for (const passed of held.splice(0)) passed();
		},
		drained: () => new Promise<void>((r) => (drain = r))
	};
}

/** The next stream the machine's TLS server is handed. */
function nextServed(): Promise<{ stream: Duplex; info: { host: string; ip?: string } }> {
	return new Promise((r) => (serve = (stream, info) => r({ stream, info })));
}

/** Each forced reconnect backs off longer (protocol.md §4.2), so tests that make one wait longer. */
const RECONNECT_MS = 90_000;

const until = async (check: () => boolean, ms = 5000) => {
	const deadline = Date.now() + ms;
	while (!check()) {
		if (Date.now() > deadline) throw new Error('timed out');
		await new Promise((r) => setTimeout(r, 10));
	}
};

/** Drops the machine's socket and waits for it to be ready again. */
async function reconnect(m = sealed) {
	const ready = new Promise<void>((r) => (m.connector.onReady = r));
	link(m).close(1012, 'restart');
	await ready;
	await until(() => !!gateway.hub.link(m.deviceId), RECONNECT_MS);
}

describe('sealed-origin in the handshake', () => {
	it('takes the feature at v3, hands over a machine label and the tls window, and records it', async () => {
		const l = link();
		expect(l.features).toContain('sealed-origin');
		expect(l.origin).toEqual({ label: expect.stringMatching(/^[a-z2-7]{20}$/), domain: domain() });
		expect(l.limits.tlsWindow).toBe(TLS_WINDOW);
		expect(labels).toEqual([l.origin!.label]);
		expect(sealed.connector.appOrigin).toBe(`https://${appHost()}`);
		const device = await gateway.store.getDevice(sealed.deviceId);
		expect(device!.sealed_origin_at).toBeGreaterThan(0);
		expect(device!.machine_label).toBe(l.origin!.label);
	});

	it('keeps the same label across reconnects', async () => {
		const before = link().origin!.label;
		await reconnect();
		expect(link().origin!.label).toBe(before);
		expect(labels).toEqual([before]);
	}, RECONNECT_MS);

	it('leaves the feature, the origin and the tls window out for a connector without it', async () => {
		const l = link(plain);
		expect(l.features).not.toContain('sealed-origin');
		expect(l.origin).toBeUndefined();
		expect(l.limits.tlsWindow).toBeUndefined();
		expect((await gateway.store.getDevice(plain.deviceId))!.sealed_origin_at).toBeNull();
	});

	it('names only a machine\'s own app and preview hosts', () => {
		const label = 'abcdefghijklmnopqrst';
		expect(machineHost(`${label}.m.gw.example`, 'm.gw.example')).toEqual({ label, port: 0 });
		expect(machineHost(`p5173.${label}.m.gw.example`, 'm.gw.example')).toEqual({ label, port: 5173 });
		for (const bad of [`p0.${label}.m.gw.example`, `p05173.${label}.m.gw.example`, `p65536.${label}.m.gw.example`, `x.${label}.m.gw.example`, `${label}.gw.example`, 'm.gw.example', `${label.slice(1)}.m.gw.example`]) {
			expect(machineHost(bad, 'm.gw.example'), bad).toBeUndefined();
		}
	});
});

describe('the gateway opens tls streams only where it may', () => {
	it('opens none to a machine it did not take sealed-origin from', () => {
		expect(openTls(link(plain), { host: appHost(), ip: '203.0.113.7', events: watch().events })).toBeUndefined();
	});

	it('opens none for a name that is not the machine\'s own', () => {
		const other = 'a'.repeat(20);
		for (const host of [`${other}.${domain()}`, `p5173.${other}.${domain()}`, 'whc-tls.test', `x.${appHost()}`]) {
			expect(openTls(link(), { host, ip: '203.0.113.7', events: watch().events }), host).toBeUndefined();
		}
	});
});

describe('the connector refuses tls streams it does not serve', () => {
	const refusedOn = async (l: DeviceLink, host: string) => {
		const w = watch();
		openTcp(l, { sessionId: 'test', target: { kind: 'tls', host }, client: { ip: '203.0.113.7' }, events: w.events });
		return w.gone;
	};

	it('without its sealed origin on', async () => {
		expect(await refusedOn(link(plain), appHost())).toEqual({ why: 'refused', message: 'this machine does not serve its own origin' });
	});

	it('for another machine\'s name', async () => {
		expect(await refusedOn(link(), `${'b'.repeat(20)}.${domain()}`)).toEqual({ why: 'refused', message: "not one of this machine's names" });
	});

	it('until it holds a valid certificate', async () => {
		certificate = false;
		try {
			expect(await refusedOn(link(), appHost())).toEqual({ why: 'refused', message: 'this machine has no valid certificate yet' });
		} finally {
			certificate = true;
		}
	});
});

describe('a tls stream', () => {
	it('opens, is accepted, carries bytes both ways and half-closes each side', async () => {
		const served = nextServed();
		const w = watch();
		const stream = openTls(link(), { host: appHost().toUpperCase(), ip: '203.0.113.7', events: w.events })!;
		expect(stream).toBeDefined();
		await w.accepted;
		const { stream: machine, info } = await served;
		expect(info).toEqual({ host: appHost(), ip: '203.0.113.7' });

		const clientHello = crypto.randomBytes(512);
		const received: Buffer[] = [];
		machine.on('data', (b: Buffer) => received.push(b));
		stream.write(clientHello);
		await until(() => Buffer.concat(received).equals(clientHello));

		const serverHello = crypto.randomBytes(300);
		machine.write(serverHello);
		await until(() => Buffer.concat(w.got).equals(serverHello));

		const machineEnded = new Promise<void>((r) => machine.on('end', r));
		stream.end();
		await machineEnded;
		expect(link().streams.has(stream.id)).toBe(true);
		machine.end();
		await w.ended;
		await until(() => !link().streams.has(stream.id));
	});

	it('serves a preview host under the machine\'s label', async () => {
		const served = nextServed();
		const w = watch();
		const host = `p5173.${appHost()}`;
		const stream = openTls(link(), { host, ip: '203.0.113.7', events: w.events })!;
		await w.accepted;
		expect((await served).info.host).toBe(host);
		stream.reset('cancelled');
	});

	it('is reset by the gateway, and the machine\'s side closes', async () => {
		const served = nextServed();
		const w = watch();
		const stream = openTls(link(), { host: appHost(), ip: '203.0.113.7', events: w.events })!;
		await w.accepted;
		const { stream: machine } = await served;
		const closed = new Promise<void>((r) => machine.on('close', r));
		stream.reset('cancelled');
		await closed;
		expect(machine.destroyed).toBe(true);
	});

	it('is reset by the machine, and the gateway hears it', async () => {
		const served = nextServed();
		const w = watch();
		const stream = openTls(link(), { host: appHost(), ip: '203.0.113.7', events: w.events })!;
		await w.accepted;
		(await served).stream.destroy();
		expect((await w.gone).why).toBe('cancelled');
		expect(link().streams.has(stream.id)).toBe(false);
	});

	it('sends the machine no more than the tls window, not limits.window, until it credits', async () => {
		const served = nextServed();
		const w = watch();
		const stream = openTls(link(), { host: appHost(), ip: '203.0.113.7', events: w.events })!;
		await w.accepted;
		const { stream: machine } = await served;
		machine.pause(); // its TLS server isn't reading: nothing is passed on, so nothing is credited
		let written = 0;
		const chunk = Buffer.alloc(LIMITS.maxFrame, 7);
		while (stream.write(chunk)) written += chunk.length;
		written += chunk.length;
		expect(written).toBeGreaterThanOrEqual(TLS_WINDOW);
		expect(written).toBeLessThan(TLS_WINDOW + LIMITS.maxFrame + 1);
		expect(written).toBeGreaterThan(LIMITS.window);
		const drained = w.drained();
		let read = 0;
		machine.on('data', (b: Buffer) => (read += b.length));
		machine.resume();
		await drained;
		await until(() => read === written);
		expect(await Promise.race([w.gone, new Promise((r) => setTimeout(() => r('open'), 50))])).toBe('open');
		stream.reset('cancelled');
	});

	it('holds the machine to the tls window until the gateway credits, and loses nothing', async () => {
		const served = nextServed();
		const w = watch();
		const stream = openTls(link(), { host: appHost(), ip: '203.0.113.7', events: w.events })!;
		await w.accepted;
		const { stream: machine } = await served;
		w.holdCredit();
		const body = crypto.randomBytes(3 * TLS_WINDOW);
		const written = new Promise<void>((r) => machine.write(body, () => r()));
		await until(() => w.bytes() >= TLS_WINDOW);
		await new Promise((r) => setTimeout(r, 100));
		expect(w.bytes()).toBe(TLS_WINDOW);
		w.release();
		await written;
		await until(() => w.bytes() === body.length);
		expect(Buffer.concat(w.got).equals(body)).toBe(true);
		stream.reset('cancelled');
	});

	it('takes its window from ready.limits', async () => {
		const tlsWindow = 2 * TLS_WINDOW;
		gateway.hub.sealedOrigin = { domain: domain(), tlsWindow };
		try {
			await reconnect();
			expect(link().limits.tlsWindow).toBe(tlsWindow);
			const served = nextServed();
			const w = watch();
			const stream = openTls(link(), { host: appHost(), ip: '203.0.113.7', events: w.events })!;
			await w.accepted;
			const { stream: machine } = await served;
			w.holdCredit();
			machine.write(crypto.randomBytes(3 * tlsWindow));
			await until(() => w.bytes() >= tlsWindow);
			await new Promise((r) => setTimeout(r, 100));
			expect(w.bytes()).toBe(tlsWindow);
			w.release();
			stream.reset('cancelled');
		} finally {
			gateway.hub.sealedOrigin = { domain: domain() };
			await reconnect();
		}
	}, RECONNECT_MS);
});

describe('no downgrade', () => {
	it('the machine refuses the relay the gateway can read, and signs no relay session', async () => {
		const reset = new Promise<Record<string, unknown>>((resolve) => {
			const id = link().open({ sessionId: crypto.randomUUID(), onControl: resolve, onData: () => {}, onGone: () => {} })!;
			link().send({ t: 'req', id, method: 'GET', path: '/', headers: [], target: { kind: 'app' }, relay: { sessionId: crypto.randomUUID(), user: { id: 'u', name: 'u' }, origin, previewOrigin: origin } });
		});
		expect(await reset).toMatchObject({ t: 'reset', code: 'refused', message: 'this machine serves only its own origin' });
		const reply = await link().request({ t: 'session.challenge', sessionId: crypto.randomUUID() }, 'session.challenge', CHALLENGE_WAIT_MS);
		expect(reply).toMatchObject({ challenge: null, error: `this machine serves only its own origin, https://${appHost()}` });
	});

	it('the gateway opens no relay session to it', async () => {
		const r = await flow.browser.request(`${origin}/machines/${sealed.deviceId}/open/options`, { json: {} });
		expect(r.status).toBe(409);
		expect(JSON.parse(r.text).error).toContain('no longer opens a relay');
	});

	it('stays sealed behind a gateway that stops taking the feature', async () => {
		gateway.hub.sealedOrigin = undefined;
		try {
			await reconnect();
			expect(link().features).not.toContain('sealed-origin');
			expect(sealed.connector.appOrigin).toBeUndefined();
			const reply = await link().request({ t: 'session.challenge', sessionId: crypto.randomUUID() }, 'session.challenge', CHALLENGE_WAIT_MS);
			expect(reply).toMatchObject({ challenge: null });
		} finally {
			gateway.hub.sealedOrigin = { domain: domain() };
			await reconnect();
		}
	}, RECONNECT_MS);

	it('the gateway still opens no relay session once the machine connects without it', async () => {
		const label = link().origin!.label;
		const stopped = sealed.running;
		const plainAgain = new Connector({
			gateway: origin,
			app: app.url,
			privateKey: sealed.privateKey,
			deviceId: sealed.deviceId,
			pins: sealed.connector.pins,
			lookup: loopbackLookup,
			protocol: 3
		});
		const ready = new Promise<void>((r) => (plainAgain.onReady = r));
		void plainAgain.run();
		try {
			await ready;
			expect(await stopped).toBe('replaced');
			expect(link().features).not.toContain('sealed-origin');
			const device = await gateway.store.getDevice(sealed.deviceId);
			expect(device!.sealed_origin_at).toBeGreaterThan(0);
			expect(device!.machine_label).toBe(label);
			const r = await flow.browser.request(`${origin}/machines/${sealed.deviceId}/open/options`, { json: {} });
			expect(r.status).toBe(409);
		} finally {
			plainAgain.stop();
		}
	});
});
