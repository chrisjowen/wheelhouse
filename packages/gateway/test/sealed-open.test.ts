// Open on a machine with a sealed origin (protocol.md §12.5–§12.7): the gateway opens no relay
// session and asks for no passkey; it sends the browser to the machine's own origin, top level or in
// the installed app's frame, wakes a stopped hosted machine first, and refuses a fleet without
// `remotes.sealed`. Machines without a sealed origin open through the relay as before.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import https from 'node:https';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { SealedOriginHandler } from '../src/connector/connector.js';
import { loadConfig } from '../src/config.js';
import { LocalProvisioner } from '../src/hosted/local.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { HostedMachine } from '../src/store.js';
import { acceptInvite, newFlow, pairMachine, requestOpen, stepupField, type Flow } from './flow.js';
import { fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

const HOST = 'whc-open.test';
const DOMAIN = `m.${HOST}`;

let gw: Gateway;
let origin: string;
let f: Flow;
let app: Awaited<ReturnType<typeof fakeWheelhouse>>;
let sealed: Awaited<ReturnType<typeof pairMachine>>;
let plain: Awaited<ReturnType<typeof pairMachine>>;
let userId: string;
let orgId: string;
let label: string;
let dir: string;
let machineCert: string;
let machineServer: https.Server;

/** The machine's own TLS server, which answers with the name and path it was asked for. */
const handler: SealedOriginHandler = {
	hasCertificate: () => !!machineCert,
	serve: (stream: Duplex) => void machineServer.emit('connection', stream)
};

beforeAll(async () => {
	const port = await freePort();
	origin = `http://${HOST}:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		sealedOrigin: { host: '127.0.0.1' },
		provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 200, haltMs: 100 }),
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
	app = await fakeWheelhouse();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'open' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Open test');
	userId = (await gw.store.listUsers())[0]!.id;
	orgId = (await gw.store.personalOrg(userId)).id;
	sealed = await pairMachine(f, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 3, sealedOrigin: handler, name: 'Sealed' });
	plain = await pairMachine(f, { app: app.url, lookup: loopbackLookup, checkWrongPick: false, protocol: 2, name: 'Plain' });
	label = gw.hub.link(sealed.deviceId)!.origin!.label;
	dir = mkdtempSync(path.join(os.tmpdir(), 'whc-open-'));
	execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-256', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '1', '-subj', `/CN=${label}.${DOMAIN}`, '-addext', `subjectAltName=DNS:${label}.${DOMAIN},DNS:*.${label}.${DOMAIN}`], { stdio: 'ignore' });
	machineCert = readFileSync(path.join(dir, 'cert.pem'), 'utf8');
	machineServer = https.createServer({ key: readFileSync(path.join(dir, 'key.pem')), cert: machineCert }, (req, res) => {
		res.writeHead(200, { 'content-type': 'text/plain' });
		res.end(`machine ${req.headers.host} ${req.url}`);
	});
}, 90_000);

afterAll(async () => {
	sealed?.connector.stop();
	plain?.connector.stop();
	await gw?.close();
	await app?.close();
	machineServer?.close();
	if (dir) rmSync(dir, { recursive: true, force: true });
});

const routerPort = () => (gw.tlsRouter!.server.address() as net.AddressInfo).port;
const appOrigin = () => `https://${label}.${DOMAIN}:${routerPort()}`;
const page = (p: string) => f.browser.request(`${origin}${p}`);
const open = (deviceId: string, form: Record<string, string> = {}) => f.browser.request(`${origin}/machines/${deviceId}/open`, { form: { view: '', ...form } });
const policy = (enabled: boolean) => ({ enabled, limits: {}, why: 'fixture', by: userId });

/** A GET for `url` over TLS through the gateway's listener, as the browser makes it, trusting only the machine's certificate. */
function viaGateway(url: string): Promise<{ status: number; body: string }> {
	const u = new URL(url);
	return new Promise((resolve, reject) => {
		const req = https.request({ host: '127.0.0.1', port: Number(u.port), servername: u.hostname, headers: { host: u.host }, path: u.pathname + u.search, ca: machineCert, agent: false }, (res) => {
			let body = '';
			res.setEncoding('utf8');
			res.on('data', (c: string) => (body += c));
			res.on('end', () => resolve({ status: res.statusCode!, body }));
		});
		req.on('error', reject);
		req.end();
	});
}

describe('Open on a machine with a sealed origin', () => {
	it('sends the browser to the machine\'s own origin with no passkey asked here and no relay session', async () => {
		await gw.store.db.query('update sessions set stepup_at = 0');
		const r = await open(sealed.deviceId, { next: '/setup' });
		expect(r.status).toBe(303);
		expect(r.location).toBe(`${appOrigin()}/setup`);
		expect(await gw.store.countLiveRelaySessions(userId)).toBe(0);
		const opened = (await gw.store.listAudit(userId)).filter((a) => a.kind === 'origin.opened');
		expect(opened[0]).toMatchObject({ device_id: sealed.deviceId });
		// The link works: through the gateway, the browser's TLS reaches the machine's own server.
		expect(await viaGateway(r.location!)).toEqual({ status: 200, body: `machine ${new URL(r.location!).host} /setup` });
	});

	it('keeps `next` to a path on the machine', async () => {
		expect((await open(sealed.deviceId, { next: '//evil.example.net/x' })).location).toBe(`${appOrigin()}/`);
		expect((await open(sealed.deviceId, { next: 'https://evil.example.net/' })).location).toBe(`${appOrigin()}/`);
	});

	it('shows an Open that asks nothing here, and the machine\'s address to bookmark', async () => {
		const r = await page('/machines');
		const card = r.text.slice(r.text.indexOf(`data-device="${sealed.deviceId}"`));
		const form = /<form method="post" action="\/machines\/[^"]+\/open"[^>]*>/.exec(card)![0];
		expect(form).toBe(`<form method="post" action="/machines/${sealed.deviceId}/open" >`);
		expect(card.slice(0, card.indexOf('</article>'))).toContain(`<a href="${appOrigin()}/" data-machine-address>${label}.${DOMAIN}:${routerPort()}</a>`);
		// Open's redirect there is part of the form's navigation, which the page's CSP allows.
		expect(String(r.headers['content-security-policy'])).toMatch(new RegExp(`form-action 'self' [^;]* https://\\*\\.m\\.whc-open\\.test:\\*;`));
	});

	it('opens in the installed app\'s frame, which may frame only that origin and lets it ask for the passkey', async () => {
		const r = await open(sealed.deviceId, { view: 'app', next: '/setup' });
		expect(r.location).toBe(`${origin}/app/m/${label}?next=%2Fsetup`);
		const frame = await f.browser.request(r.location!);
		expect(frame.status).toBe(200);
		expect(String(frame.headers['content-security-policy'])).toContain(`frame-src ${appOrigin()}`);
		expect(String(frame.headers['permissions-policy'])).toContain(`publickey-credentials-get=(self "${appOrigin()}")`);
		expect(frame.text).toContain(`data-src="${appOrigin()}/setup"`);
		expect(frame.text).toMatch(/allow="[^"]*; publickey-credentials-get"/);
		// No frame for a label that isn't one of this user's machines.
		expect((await page(`/app/m/${'a'.repeat(20)}`)).location).toBe(`${origin}/machines`);
	});

	it('refuses a fleet without remotes.sealed', async () => {
		await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(false));
		try {
			const r = await open(sealed.deviceId);
			expect(r.status).toBe(403);
			expect(r.text).toContain('Sealed remotes unavailable');
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'remotes.sealed', policy(true));
		}
		expect((await open(sealed.deviceId)).status).toBe(303);
	});

	it('refuses a fleet with remotes off', async () => {
		await gw.entitlements.setOrgFeature(orgId, 'remotes', policy(false));
		try {
			expect((await open(sealed.deviceId)).status).toBe(403);
		} finally {
			await gw.entitlements.setOrgFeature(orgId, 'remotes', policy(true));
		}
	});

	it('never signs a relay session for it', async () => {
		const r = await f.browser.request(`${origin}/machines/${sealed.deviceId}/open/options`, { json: {} });
		expect(r.status).toBe(409);
	});

	it('says so when the machine is connected without its own address', async () => {
		const link = gw.hub.link(sealed.deviceId)!;
		const origin_ = link.origin;
		link.origin = undefined;
		try {
			const r = await open(sealed.deviceId);
			expect(r.status).toBe(409);
			expect(r.text).toContain('doesn&#39;t serve its own address');
		} finally {
			link.origin = origin_;
		}
	});
});

describe('Open on a machine without a sealed origin', () => {
	it('still opens a relay session behind the passkey', async () => {
		await gw.store.db.query('update sessions set stepup_at = 0');
		expect((await open(plain.deviceId)).status).toBe(401);
		const enter = new URL(await requestOpen(f, plain.deviceId));
		expect(enter.pathname).toBe('/__whc/enter');
		expect(enter.hostname).not.toContain(`.${DOMAIN}`);
	});
});

describe('a stopped hosted machine with a sealed origin', () => {
	const machine = async (id: string) => (await gw.store.getHosted(id))!;
	async function until(id: string, state: HostedMachine['state']) {
		await vi.waitFor(
			async () => {
				await gw.hosted.sweep();
				const m = await machine(id);
				expect(m.state).toBe(state);
				if (state === 'running') expect(gw.hosted.isReachable(m)).toBe(true);
			},
			{ timeout: 10_000, interval: 50 }
		);
		return machine(id);
	}

	it('wakes on Open with no passkey here, then opens once it is back', async () => {
		const made = await f.browser.request(`${origin}/hosted`, { form: { name: 'sealed-cloud', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', stepup: await stepupField(f) } });
		expect(made.status).toBe(303);
		const to = new URL(made.location!);
		if (to.pathname === '/auth/github') await f.browser.follow(to.href);
		const id = /\/hosted\/([0-9a-f-]{36})$/.exec(to.searchParams.get('next') ?? to.pathname)![1]!;
		const running = await until(id, 'running');
		// As a hosted machine connects once it has turned its sealed origin on (§12.7).
		await gw.store.sealOrigin(running.device_id!);
		expect((await f.browser.request(`${origin}/hosted/${id}/stop`, { form: {} })).status).toBe(303);
		await until(id, 'stopped');
		expect((await page('/machines')).text).toMatch(new RegExp(`<form method="post" action="/hosted/${id}/wake" data-stepup-form="">`));

		await gw.store.db.query('update sessions set stepup_at = 0');
		const wake = await f.browser.request(`${origin}/hosted/${id}/wake`, { form: { view: '' } });
		expect(wake.status).toBe(303);
		expect(wake.location).toBe(`${origin}/hosted/${id}?open=1`);
		const awake = await until(id, 'running');
		// Once it is back, its page opens it by itself: a plain form, nothing to sign here.
		await gw.store.sealOrigin(awake.device_id!);
		const back = await page(`/hosted/${id}?open=1`);
		expect(back.text).toContain(`<form method="post" action="/machines/${awake.device_id}/open" data-auto-open>`);
	});
});
