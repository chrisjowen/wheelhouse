// In a real browser: headless Chrome with a virtual platform authenticator (Chrome DevTools
// Protocol), driving the control plane's own pages and static/app.js. Slow, so it runs on its own:
//
//   npm run test:browser          (WHC_CHROME=<path> to pick the browser)
import { spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { PROMPT_TIMEOUT } from '../src/control/webauthn.js';
import { fingerprint, rawPublicKey, sshFingerprint } from '../src/protocol.js';
import { Connector, newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { OriginServer } from '../src/connector/origin-server.js';
import { LocalProvisioner } from '../src/hosted/local.js';
import { createGateway, type Gateway } from '../src/server.js';
import { github, fakeWheelhouse, freePort } from './helpers.js';
import { localCa, type LocalCa } from './origin-ca.js';
import { createCertificateRequest, toPem } from '../src/x509.js';

const CHROMES = [
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser'
];
const chrome = process.env.WHC_CHROME || CHROMES.find((p) => fs.existsSync(p));

function sshPublicKey(): string {
	const publicKey = crypto.generateKeyPairSync('ed25519').publicKey;
	const asString = (value: Buffer) => {
		const length = Buffer.alloc(4);
		length.writeUInt32BE(value.length);
		return Buffer.concat([length, value]);
	};
	const blob = Buffer.concat([asString(Buffer.from('ssh-ed25519')), asString(rawPublicKey(publicKey))]);
	return `ssh-ed25519 ${blob.toString('base64')}`;
}

/** One page of a headless Chrome, over the DevTools protocol. */
class Chrome {
	private nextId = 1;
	private pending = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>();
	private sessionId = '';

	private constructor(
		private proc: ChildProcess,
		private dir: string,
		private ws: WebSocket
	) {
		ws.addEventListener('message', (e) => {
			const m = JSON.parse(String(e.data));
			const p = m.id && this.pending.get(m.id);
			if (!p) return;
			this.pending.delete(m.id);
			if (m.error) p.reject(new Error(`${m.error.message} (${m.error.code})`));
			else p.resolve(m.result);
		});
	}

	static async launch(bin: string, extra: string[] = []): Promise<Chrome> {
		const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-chrome-'));
		// CI runners' kernels refuse Chrome's sandbox.
		const args = ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${dir}`, '--no-first-run', ...(process.env.CI ? ['--no-sandbox'] : []), ...extra];
		// Its own process group, so close() can stop Chrome's helper processes too.
		const proc = spawn(bin, [...args, 'about:blank'], { stdio: 'ignore', detached: true });
		let port = '';
		// A cold runner can take well over 10 s to bring Chrome up; stop early only if it exits.
		for (let i = 0; i < 400 && !port && proc.exitCode === null; i++) {
			await new Promise((r) => setTimeout(r, 50));
			try {
				port = fs.readFileSync(path.join(dir, 'DevToolsActivePort'), 'utf8').split('\n')[0]!;
			} catch {
				// not up yet
			}
		}
		if (!port) throw new Error('Chrome did not start');
		const { webSocketDebuggerUrl } = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()) as { webSocketDebuggerUrl: string };
		const ws = new WebSocket(webSocketDebuggerUrl);
		await new Promise((resolve, reject) => {
			ws.addEventListener('open', resolve);
			ws.addEventListener('error', reject);
		});
		const c = new Chrome(proc, dir, ws);
		const { targetId } = await c.browser('Target.createTarget', { url: 'about:blank' });
		c.sessionId = (await c.browser('Target.attachToTarget', { targetId, flatten: true })).sessionId;
		return c;
	}

	private browser(method: string, params: object = {}, sessionId?: string): Promise<any> {
		const id = this.nextId++;
		this.ws.send(JSON.stringify({ id, method, params, sessionId }));
		return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
	}

	send(method: string, params: object = {}): Promise<any> {
		return this.browser(method, params, this.sessionId);
	}

	async eval<T = unknown>(expression: string): Promise<T> {
		const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
		if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
		return r.result.value as T;
	}

	async open(url: string) {
		await this.send('Page.navigate', { url });
		await this.until('document.readyState === "complete" && !!document.querySelector("script[src]")');
	}

	/** Waits for a page expression to turn truthy, surviving navigations. */
	async until(expression: string, ms = 10_000): Promise<void> {
		const deadline = Date.now() + ms;
		for (;;) {
			try {
				if (await this.eval(expression)) return;
			} catch {
				// navigating
			}
			if (Date.now() > deadline) throw new Error(`timed out waiting for ${expression} on ${await this.eval('location.pathname').catch(() => '?')}`);
			await new Promise((r) => setTimeout(r, 100));
		}
	}

	async close() {
		this.ws.close();
		const exited = new Promise((r) => this.proc.once('exit', r));
		// The whole group: helper processes outlive the browser process and keep writing to the profile.
		process.kill(-this.proc.pid!, 'SIGKILL');
		await exited;
		// The helpers can take a moment to die after the browser process.
		fs.rmSync(this.dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
	}
}

const errorText = `(() => { const e = document.querySelector('[data-error]'); return e && !e.hidden ? e.textContent : ''; })()`;

describe.skipIf(!process.env.WHC_BROWSER_TEST || !chrome)('passkeys in a real browser', () => {
	let gw: Gateway;
	let origin: string;
	let browser: Chrome;
	let authenticatorId: string;

	beforeAll(async () => {
		const port = await freePort();
		// *.localhost is a secure context and resolves to loopback in Chrome, so WebAuthn works.
		origin = `http://cloud.localhost:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
			provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 1500, haltMs: 100 })
		});
		await gw.listen(port);
		browser = await Chrome.launch(chrome!);
		await browser.send('Page.enable');
		await browser.send('WebAuthn.enable', { enableUI: false });
		({ authenticatorId } = await browser.send('WebAuthn.addVirtualAuthenticator', {
			options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
		}));
	}, 30_000);

	afterAll(async () => {
		await browser?.close();
		await gw?.close();
	});

	/** Signs the browser in to the fake GitHub as `login`. */
	const githubAs = async (login: string) => browser.send('Network.setCookie', { name: 'gh_login', value: login, url: (await github()).url });

	/** Signs in with GitHub from the sign-in page; lands on `landing`. */
	async function signInWithGithub(login: string, landing = '/start') {
		await githubAs(login);
		await browser.open(`${origin}/`);
		await browser.eval(`document.querySelector('[data-github-signin]').click()`);
		await browser.until(`location.pathname === '${landing}'`);
	}

	it('signs in with GitHub to use an invite, creates a passkey, then signs in again with GitHub', async () => {
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: true, note: 'browser' });
		await githubAs('chris-browser');
		// Signed out, the invite sends you to sign in first, and comes back once GitHub has.
		await browser.open(`${origin}/invite/${token}`);
		expect(await browser.eval('location.pathname')).toBe('/');
		await browser.eval(`document.querySelector('[data-github-signin]').click()`);
		await browser.until(`location.pathname === '/invite/${token}'`);
		await browser.eval(`(() => {
			const form = document.querySelector('form[data-invite]');
			form.querySelector('[name=name]').value = 'Chris';
			form.querySelector('[name=passkeyName]').value = 'virtual';
			form.querySelector('button').click();
		})()`);
		// A new account, with no machine yet, starts on the cloud-or-local chooser.
		await browser.until(`location.pathname === '/start' || !!${errorText}`);
		expect(await browser.eval(errorText)).toBe('');
		expect(await browser.eval('location.pathname')).toBe('/start');
		const { credentials } = await browser.send('WebAuthn.getCredentials', { authenticatorId });
		expect(credentials).toHaveLength(1);
		expect(credentials[0].isResidentCredential).toBe(true);

		await browser.send('Network.clearBrowserCookies');
		await signInWithGithub('chris-browser');
		expect(await gw.store.listUsers()).toMatchObject([{ name: 'Chris', github_login: 'chris-browser' }]);
	}, 30_000);

	it("gives the browser's prompt long enough for a first save to a password manager", async () => {
		// Signed in to GitHub as someone with no account yet, holding an invite.
		await browser.send('Network.clearBrowserCookies');
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'timeout' });
		await githubAs('newcomer');
		await browser.open(`${origin}/auth/github?next=${encodeURIComponent(`/invite/${token}`)}`);
		await browser.until(`location.pathname === '/invite/${token}'`);
		const timeout = await browser.eval<number>(`fetch('/auth/options', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ purpose: 'signin' })
		}).then((r) => r.json()).then((r) => r.options.timeout)`);
		expect(PROMPT_TIMEOUT).toBeGreaterThanOrEqual(5 * 60_000);
		expect(timeout).toBe(PROMPT_TIMEOUT);

		const inviteTimeout = await browser.eval<number>(`fetch('/invite/${token}/options', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ name: 'Captain' })
		}).then((r) => r.json()).then((r) => r.options.timeout)`);
		expect(inviteTimeout).toBe(PROMPT_TIMEOUT);
	});

	it("shows the browser's own error when the prompt fails, and logs it", async () => {
		const log = vi.spyOn(console, 'log');
		try {
			// Still signed in to GitHub as the newcomer: /signup offers to link an account with its passkey.
			await browser.open(`${origin}/signup`);
			await browser.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: false });
			await browser.eval(`document.querySelector('[data-passkey="signin"]').click()`);
			await browser.until(`!!${errorText}`);
			const text = await browser.eval<string>(errorText);
			expect(text).toMatch(/^The passkey prompt was closed, timed out, or refused\. Try again\. \(Browser said NotAllowedError after \d+s: .+\)$/);
			await vi.waitFor(() => expect(log.mock.calls.flat().join('\n')).toMatch(/passkey prompt failed: get NotAllowedError after \d+ms: .*HeadlessChrome/));
		} finally {
			log.mockRestore();
			await browser.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified: true });
		}
	}, 30_000);

	it('installs as an app: the worker controls the pages and phones get the install hint', async () => {
		await browser.send('Network.clearBrowserCookies');
		await signInWithGithub('chris-browser');
		await browser.until('navigator.serviceWorker.controller !== null');
		await browser.open(`${origin}/machines`);
		const hint = `(() => {
			const h = document.querySelector('[data-install-hint]');
			return h.hidden ? '' : [...new Set([...h.querySelectorAll('[data-install-when]')].filter((e) => !e.hidden).map((e) => e.dataset.installWhen))].join(',');
		})()`;
		expect(await browser.eval(hint)).toBe('');

		const { userAgent } = await browser.send('Browser.getVersion');
		try {
			await browser.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' });
			await browser.open(`${origin}/machines`);
			expect(await browser.eval(hint)).toBe('ios');
			await browser.eval(`document.querySelector('[data-install-dismiss]').click()`);
			expect(await browser.eval(hint)).toBe('');
			await browser.open(`${origin}/machines`);
			expect(await browser.eval(hint)).toBe('');

			// Chrome fires its install prompt only for an installable app; here it stands in for Android's.
			const { identifier } = await browser.send('Page.addScriptToEvaluateOnNewDocument', {
				source: `BeforeInstallPromptEvent.prototype.prompt = function () { window.prompted = true; return Promise.resolve(); };`
			});
			await browser.send('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36' });
			await browser.eval(`localStorage.clear()`);
			await browser.open(`${origin}/machines`);
			await browser.until(`${hint} === 'prompt'`);
			await browser.eval(`document.querySelector('[data-install]').click()`);
			expect(await browser.eval('window.prompted')).toBe(true);
			expect(await browser.eval(hint)).toBe('');
			await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
		} finally {
			await browser.send('Emulation.setUserAgentOverride', { userAgent });
		}
	}, 30_000);

	it('keeps an opened machine inside the installed app, full screen in its own frame', async () => {
		const wh = await fakeWheelhouse();
		const connector = new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, name: 'Pixel test', protocol: 2 });
		let standalone = '';
		try {
			const start = await connector.startPairing();
			const [user] = await gw.store.db.query<{ id: string }>(`select id from users where name = 'Chris'`);
			await gw.store.approvePairing(start.pairingId, user!.id, 'Pixel test');
			await connector.waitForApproval(start, () => new Promise((r) => setTimeout(r, 50)));
			const ready = new Promise<void>((r) => (connector.onReady = r));
			void connector.run();
			await ready;

			// Headless Chrome can neither install the app nor emulate display-mode, so the page is told
			// it runs standalone, as it is when launched from a phone's home screen. Everything else
			// (cookies, CSP, frame headers, permissions) is the browser's own.
			({ identifier: standalone } = await browser.send('Page.addScriptToEvaluateOnNewDocument', {
				source: `{ const real = window.matchMedia.bind(window); window.matchMedia = (q) => /display-mode: standalone/.test(q) ? { matches: true, media: q } : real(q); }`
			}));
			await browser.open(`${origin}/machines`);
			expect(await browser.eval(`matchMedia('(display-mode: standalone)').matches`)).toBe(true);
			expect(await browser.eval(`document.querySelector('form[action$="/open"] [name=view]').value`)).toBe('app');
			await browser.eval(`document.querySelector('form[action$="/open"] button').click()`);
			await browser.until(`location.pathname.startsWith('/app/') && !!document.querySelector('iframe')?.src`);

			// The app's window stays on the control plane, so Android shows no browser bar.
			expect(await browser.eval('location.origin')).toBe(origin);
			expect(await browser.eval('location.hash')).toBe('');
			const label = (await browser.eval<string>('location.pathname')).slice('/app/'.length);
			const appHost = `http://${label}.${new URL(origin).host}`;
			expect(await browser.eval(`document.querySelector('iframe').src`)).toMatch(new RegExp(`^${appHost}/__whc/enter\\?ticket=[A-Za-z0-9_-]{43}$`));
			const frameText = async () => {
				const { frameTree } = await browser.send('Page.getFrameTree');
				const child = frameTree.childFrames?.[0]?.frame;
				if (!child || child.url !== `${appHost}/`) return '';
				const { executionContextId } = await browser.send('Page.createIsolatedWorld', { frameId: child.id });
				const r = await browser.send('Runtime.evaluate', { expression: 'document.body?.textContent ?? ""', contextId: executionContextId, returnByValue: true });
				return String(r.result.value);
			};
			await vi.waitFor(async () => expect(JSON.parse(await frameText())).toMatchObject({ method: 'GET', path: '/' }), { timeout: 10_000 });
			const box = await browser.eval<{ w: number; h: number; vw: number; vh: number }>(
				`(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return { w: r.width, h: r.height, vw: innerWidth, vh: innerHeight }; })()`
			);
			expect(box.w).toBe(box.vw);
			expect(box.h).toBe(box.vh);

			// The ticket is spent; a reload goes back in on the relay cookie.
			await browser.send('Page.reload');
			await browser.until(`document.readyState === 'complete' && document.querySelector('iframe')?.src === '${appHost}/'`);
			await vi.waitFor(async () => expect(JSON.parse(await frameText())).toMatchObject({ path: '/' }), { timeout: 10_000 });
		} finally {
			if (standalone) await browser.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: standalone });
			connector.stop();
			await wh.close();
		}
	}, 30_000);

	it('comes back to the same page by itself when a session ends, without going to My machines', async () => {
		const wh = await fakeWheelhouse();
		const connector = new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, name: 'Resume test', protocol: 2 });
		try {
			const start = await connector.startPairing();
			const [user] = await gw.store.db.query<{ id: string }>(`select id from users where name = 'Chris'`);
			await gw.store.approvePairing(start.pairingId, user!.id, 'Resume test');
			const deviceId = await connector.waitForApproval(start, () => new Promise((r) => setTimeout(r, 50)));
			const ready = new Promise<void>((r) => (connector.onReady = r));
			void connector.run();
			await ready;

			await browser.open(`${origin}/machines`);
			await browser.eval(`document.querySelector('form[action="/machines/${deviceId}/open"] button').click()`);
			await browser.until(`location.origin !== '${origin}' && location.pathname === '/'`);
			const firstHost = await browser.eval<string>('location.host');
			await browser.send('Page.navigate', { url: `http://${firstHost}/tasks/42?tab=chat` });
			await browser.until(`document.body?.textContent.includes('/tasks/42')`);

			// The session ends (it idled out, or the machine forgot it); the page is reloaded.
			await gw.relay.endSessions({ deviceId }, 'test');
			await browser.send('Page.reload');
			// It goes to Sign in again, opens the machine once more (the passkey step-up is fresh), and
			// lands on the same page of a new session.
			await browser.until(`location.host !== '${firstHost}' && location.pathname === '/tasks/42' && document.body?.textContent.includes('tab=chat')`, 15_000);
			expect(await browser.eval('location.origin')).not.toBe(origin);
			const [old] = await gw.store.db.query<{ end_reason: string }>('select end_reason from relay_sessions where label = $1', [firstHost.split('.')[0]]);
			expect(old!.end_reason).toBe('test');
		} finally {
			connector.stop();
			await wh.close();
		}
	}, 30_000);

	it('creates one invite from the admin page, however long the page stays open', async () => {
		await browser.open(`${origin}/admin`);
		if ((await browser.eval('location.pathname')) !== '/admin') {
			await signInWithGithub('chris-browser', '/machines');
			await browser.open(`${origin}/admin`);
		}
		const note = `left-open-${Date.now()}`;
		const count = async () => (await gw.store.listInvites()).filter((i) => i.note === note).length;
		await browser.eval(`(() => { const f = document.querySelector('form[action="/admin/invites"]'); f.querySelector('[name=note]').value = '${note}'; f.querySelector('button').click(); })()`);
		await browser.until(`!!document.querySelector('input.copy[data-select]')`);
		// The link is shown once, on a plain page: reloading it shows no link and makes nothing.
		expect(await browser.eval('location.pathname')).toBe('/admin');
		expect(await count()).toBe(1);
		// The page's own polling runs every 30 s; past it, nothing has been sent again.
		await new Promise((r) => setTimeout(r, 35_000));
		expect(await count()).toBe(1);
		await browser.send('Page.reload');
		await browser.until(`document.readyState === 'complete' && !!document.querySelector('form[action="/admin/invites"]')`);
		expect(await browser.eval(`!!document.querySelector('input.copy[data-select]')`)).toBe(false);
		expect(await count()).toBe(1);
	}, 60_000);

	it('pins the passkey when approving a machine, then signs every session it opens and updates its pins', async () => {
		const wh = await fakeWheelhouse();
		const connector = new Connector({ gateway: origin, app: wh.url, privateKey: newKeyPair().privateKey, name: 'Signed test', protocol: 2 });
		try {
			await browser.open(`${origin}/machines`);
			if ((await browser.eval('location.pathname')) !== '/machines') await signInWithGithub('chris-browser', '/machines');
			const start = await connector.startPairing();
			await browser.open(`${origin}/pair`);
			await browser.eval(`(() => { const f = document.querySelector('form.code-form'); f.querySelector('[name=code]').value = '${start.userCode}'; f.submit(); })()`);
			await browser.until(`!!document.querySelector('form[data-sign-pairing]')`);
			await browser.eval(`document.querySelector('input[name=fingerprint][value="${start.fingerprint}"]').click()`);
			await browser.eval(`document.querySelector('[data-approve]').click()`);
			await browser.until(`/is paired$/.test(document.querySelector('h1')?.textContent ?? '') || !!${errorText}`);
			expect(await browser.eval(errorText)).toBe('');
			const { credentials } = await browser.send('WebAuthn.getCredentials', { authenticatorId });
			await connector.waitForApproval(start, () => new Promise((r) => setTimeout(r, 50)));
			expect(connector.pins.map((p) => p.id)).toEqual([credentials[0].credentialId.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')]);
			const ready = new Promise<void>((r) => (connector.onReady = r));
			void connector.run();
			await ready;

			// Open signs this session with the passkey, and the machine serves it.
			await browser.open(`${origin}/machines`);
			const card = `document.querySelector('[data-device="${connector.deviceId}"]')`;
			await browser.eval(`${card}.querySelector('form[data-sign-session] button').click()`);
			await browser.until(`location.host !== '${new URL(origin).host}' || !!${errorText}`);
			expect(await browser.eval(errorText)).toBe('');
			await browser.until(`document.readyState === 'complete' && document.body?.textContent?.startsWith('{')`);
			expect(JSON.parse(await browser.eval<string>('document.body.textContent'))).toMatchObject({ method: 'GET', path: '/' });
			expect(connector.verified.size).toBe(1);

			// When its pins differ from the account's, one it trusts signs the update, and the machine
			// holds it until the user approves it there.
			gw.hub.link(connector.deviceId!)!.pins = [...connector.pins.map((p) => p.id), 'Z29uZQ'];
			await browser.open(`${origin}/machines`);
			await browser.eval(`${card}.querySelector('form[data-sign-pins] button').click()`);
			await browser.until(`(document.readyState === 'complete' && !!document.querySelector('[data-pins-pending]')) || !!${errorText}`);
			expect(await browser.eval(errorText)).toBe('');
			expect(await browser.eval(`${card}.querySelector('[data-pins-pending]').textContent`)).toContain('Waiting for approval on the machine');
			expect(connector.pendingPins).toBeDefined();
			expect(connector.approvePins()).toBe(true);
			await vi.waitFor(() => expect(gw.hub.link(connector.deviceId!)!.pins).toEqual(connector.pins.map((p) => p.id)));
			await browser.open(`${origin}/machines`);
			expect(await browser.eval(`!!${card}.querySelector('[data-pins-differ], [data-pins-pending]')`)).toBe(false);
			expect(await browser.eval(`${card}.querySelector('[data-pins-decided]').textContent`)).toContain('Approved on the machine');
			expect((await gw.store.listAudit(null)).map((a) => a.kind)).toContain('device.pins_updated');
		} finally {
			connector.stop();
			await wh.close();
		}
	}, 30_000);

	it('approves a linked computer from its machine page and returns there after the passkey', async () => {
		await browser.send('Network.clearBrowserCookies');
		await githubAs('chris-browser');
		await browser.open(`${origin}/`);
		await browser.eval(`document.querySelector('[data-github-signin]').click()`);
		// Signing in lands on their fleet, or on /start to make one (docs/design.md, "Fleetyard opens on your fleet").
		await browser.until(`/^\\/(start|fleets\\/)/.test(location.pathname)`);
		const [user] = await gw.store.db.query<{ id: string }>(`select id from users where name = 'Chris'`);
		const machine = await gw.store.createHosted({ user_id: user!.id, name: 'linked-computer-check', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', provisioner: 'local' });
		const [passkey] = await gw.store.listPasskeys(user!.id);
		await gw.store.updateHosted(machine.id, { state: 'stopped', pins: JSON.stringify([passkey!.id]) });
		const pairKey = newKeyPair();
		const publicKey = publicKeyB64u(pairKey.privateKey);
		const pairing = await gw.store.createPairing({
			publicKey,
			fingerprint: fingerprint(publicKey),
			name: 'MacBook Pro',
			platform: 'darwin-arm64',
			agentName: 'wheelhouse',
			agentVersion: 'test',
			ip: '127.0.0.1'
		});
		const device = (await gw.store.approvePairing(pairing.id, user!.id, 'MacBook Pro'))!;
		const publicSshKey = sshPublicKey();
		const { key } = await gw.store.setSshKey(user!.id, device.id, publicSshKey, sshFingerprint(publicSshKey));
		try {
			await browser.open(`${origin}/hosted/${machine.id}`);
			const before = await browser.eval<string>('document.body.textContent');
			expect(before).toContain("How it's reached");
			expect(before).toContain('Linked computers');
			expect(before).toContain('Approve with passkey');
			expect(before).not.toMatch(/\b(?:ssh|proxy|dial)\b/i);
			const code = await browser.eval<string>(`document.querySelector('[data-linked-computers] .code-match').textContent`);
			expect(code).toMatch(/^[A-Z2-7]{4} [A-Z2-7]{4}$/);

			await browser.open(`${origin}/account/mate-keys/${key.id}?machine=${machine.id}`);
			expect(await browser.eval<string>('document.querySelector("h1").textContent')).toBe('Let MacBook Pro reach linked-computer-check?');
			expect(await browser.eval<number>('document.querySelectorAll("[data-mate-machine]").length')).toBe(1);

			await browser.open(`${origin}/hosted/${machine.id}`);
			await browser.eval(`document.querySelector('form[data-sign-mates] button').click()`);
			await browser.until(`location.pathname === '/hosted/${machine.id}' && !!document.querySelector('[data-linked-computers] [data-approved="1"]')`);
			expect(await browser.eval<string>('document.body.textContent')).toContain('Will take your approval when it starts');
		} finally {
			await gw.store.db.query('delete from hosted_machines where id = $1', [machine.id]);
			await gw.store.revokeDevice(device.id);
			await gw.mateLink.deviceRevoked(device.id, user!.id);
		}
	}, 30_000);

	it('wakes a stopped hosted machine on Open, and opens it once it is back', async () => {
		const [user] = await gw.store.db.query<any>(`select * from users where name = 'Chris'`);
		let m = await gw.hosted.create(user, { name: 'sleeper', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first' });
		const settle = async (state: string, reachable: boolean) =>
			vi.waitFor(
				async () => {
					m = (await gw.hosted.status(m.id))!;
					expect([m.state, gw.hosted.isReachable(m)]).toEqual([state, reachable]);
				},
				{ timeout: 10_000, interval: 50 }
			);
		try {
			await settle('running', true);
			await gw.hosted.stop(m, 'user');
			await settle('stopped', false);

			await gw.store.db.query('update sessions set stepup_at = 0');
			await browser.open(`${origin}/machines`);
			// The passkey confirms the wake, and the machine's page waits for it to come back.
			await browser.eval(`document.querySelector('form[action$="/${m.id}/wake"] button').click()`);
			await browser.until(`location.pathname === '/hosted/${m.id}' && !!document.querySelector('[data-progress]')`);
			expect(await browser.eval('document.body.textContent')).toContain('opens by itself once it is back');
			// A hosted machine checks the owner's passkeys itself, so the page shows Ready and Open signs the session.
			await browser.until(`!!document.querySelector('form[data-sign-session] [data-ready]')`, 20_000);
			expect(await browser.eval('location.pathname + location.search')).toBe(`/hosted/${m.id}?open=1`);
			await browser.eval(`document.querySelector('form[data-sign-session] button').click()`);
			await browser.until(`location.host !== '${new URL(origin).host}' && document.title.startsWith('sleeper')`, 20_000);
			expect(await browser.eval('location.pathname')).toBe('/');
			expect((await gw.store.listAudit(null)).filter((a) => a.kind === 'relay.opened').length).toBeGreaterThan(0);
			// Going back to the machine's page doesn't offer to open it again by itself.
			await browser.open(`${origin}/hosted/${m.id}`);
			expect(await browser.eval('location.search')).toBe('');
			expect(await browser.eval(`!!document.querySelector('[data-ready], form[data-auto-open]')`)).toBe(false);
		} finally {
			await gw.hosted.remove(m);
			await settle('deleted', false).catch(() => {});
		}
	}, 40_000);

	it('shows the offline page when the gateway cannot be reached', async () => {
		await browser.open(`${origin}/machines`);
		await browser.until('navigator.serviceWorker.controller !== null');
		await browser.until(`caches.keys().then((k) => k.some((n) => n.startsWith('whc-shell-')))`);
		// Last test: the gateway goes away for good.
		gw.server.closeAllConnections();
		gw.server.close();
		await browser.send('Page.navigate', { url: `${origin}/pair` });
		await browser.until(`document.querySelector('h1')?.textContent === "You're offline"`);
		expect(await browser.eval(`getComputedStyle(document.body).backgroundColor`)).not.toBe('rgba(0, 0, 0, 0)');
	}, 30_000);
});

describe.skipIf(!process.env.WHC_BROWSER_TEST || !chrome)('signing in on a machine\'s own origin in a real browser', () => {
	// The machine's bundled sign-in page (protocol.md §12.5) under its own strict CSP, with a passkey
	// the machine pinned, over TLS the machine terminates with its own certificate.
	const gatewayHost = 'whc-origin.test';
	const domain = `m.${gatewayHost}`;
	const appHost = `abcdefghijklmnopqrst.${domain}`;
	let ca: LocalCa;
	let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
	let listener: net.Server;
	let server: OriginServer;
	let browser: Chrome;
	let appOrigin: string;
	const credentialId = crypto.randomBytes(16);
	const passkey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

	beforeAll(async () => {
		ca = await localCa();
		const key = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
		const chain = await ca.sign(toPem('CERTIFICATE REQUEST', createCertificateRequest(key, [appHost, `*.${appHost}`])));
		const spki = crypto.createHash('sha256').update(crypto.createPublicKey(key).export({ type: 'spki', format: 'der' })).digest('base64');
		wh = await fakeWheelhouse();
		const pins = [{ id: credentialId.toString('base64url'), publicKey: (passkey.publicKey.export({ type: 'spki', format: 'der' }) as Buffer).toString('base64url'), alg: -7, name: 'virtual' }];
		server = new OriginServer({ app: wh.url, pins: () => pins, gateway: `https://${gatewayHost}` });
		listener = net.createServer((socket) => server.serve(socket, { host: appHost, ip: '127.0.0.1' }, { label: 'abcdefghijklmnopqrst', domain, key, chain }));
		await new Promise<void>((r) => listener.listen(0, '127.0.0.1', () => r()));
		appOrigin = `https://${appHost}:${(listener.address() as net.AddressInfo).port}`;
		browser = await Chrome.launch(chrome!, [`--host-resolver-rules=MAP *.${domain} 127.0.0.1`, `--ignore-certificate-errors-spki-list=${spki}`]);
		await browser.send('WebAuthn.enable', { enableUI: false });
		const { authenticatorId } = await browser.send('WebAuthn.addVirtualAuthenticator', {
			options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
		});
		await browser.send('WebAuthn.addCredential', {
			authenticatorId,
			credential: { credentialId: credentialId.toString('base64'), isResidentCredential: false, rpId: gatewayHost, privateKey: (passkey.privateKey.export({ type: 'pkcs8', format: 'der' }) as Buffer).toString('base64'), signCount: 0 }
		});
	}, 60_000);

	afterAll(async () => {
		await browser?.close();
		server?.close();
		await new Promise<void>((r) => (listener ? listener.close(() => r()) : r()));
		await wh?.close();
		await ca?.close();
	});

	it('serves its sign-in page, signs in with the pinned passkey, and then serves Wheelhouse', async () => {
		await browser.open(`${appOrigin}/tasks`);
		expect(await browser.eval('document.title')).toBe('Sign in to this machine');
		expect(await browser.eval('document.getElementById("host").textContent')).toBe(new URL(appOrigin).host);
		await browser.eval(`document.getElementById('signin').click()`);
		await browser.until(`document.body.textContent.includes('"path":"/tasks"')`, 15_000);
		// Chrome also asks for /favicon.ico, now that it may.
		const seen = wh.seen.find((r) => r.path === '/tasks')!;
		expect(seen).toBeDefined();
		expect(seen.headers['x-wheelhouse-remote-user']).toBe(credentialId.toString('base64url'));
		expect(server.list()).toHaveLength(1);
	}, 30_000);
});

describe.skipIf(!process.env.WHC_BROWSER_TEST || !chrome)('a one-time pairing key in a real browser (Fleetyard v1)', () => {
	let gw: Gateway;
	let origin: string;
	let browser: Chrome;

	beforeAll(async () => {
		const port = await freePort();
		origin = `http://fleetyard.localhost:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_CONSOLE: 'v1' }));
		await gw.listen(port);
		browser = await Chrome.launch(chrome!);
		await browser.send('Page.enable');
		await browser.send('WebAuthn.enable', { enableUI: false });
		await browser.send('WebAuthn.addVirtualAuthenticator', {
			options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true }
		});
	}, 30_000);

	afterAll(async () => {
		await browser?.close();
		await gw?.close();
	});

	it('makes a key with the passkey, then shows the computer that used it, ready to disconnect', async () => {
		const { token } = await gw.store.createInvite({ kind: 'signup', note: 'key' });
		await browser.send('Network.setCookie', { name: 'gh_login', value: 'key-browser', url: (await github()).url });
		await browser.open(`${origin}/invite/${token}`);
		await browser.eval(`document.querySelector('[data-github-signin]').click()`);
		await browser.until(`location.pathname === '/invite/${token}'`);
		await browser.eval(`(() => {
			const form = document.querySelector('form[data-invite]');
			form.querySelector('[name=name]').value = 'Kay';
			form.querySelector('[name=passkeyName]').value = 'virtual';
			form.querySelector('button').click();
		})()`);
		await browser.until(`location.pathname !== '/invite/${token}' || !!${errorText}`);
		expect(await browser.eval(errorText)).toBe('');

		await browser.open(`${origin}/pair`);
		await browser.eval(`document.querySelector('form[data-make-pairing-key] button').click()`);
		const shown = `!document.querySelector('[data-key-state=shown]').hidden`;
		await browser.until(`${shown} || !!${errorText}`);
		expect(await browser.eval(errorText)).toBe('');
		const key = await browser.eval<string>(`document.querySelector('[data-key-value]').value`);
		expect(key).toMatch(/^whpk_[A-Za-z0-9_-]{32}$/);
		expect(await browser.eval(`document.querySelector('[data-key-state=make]').hidden`)).toBe(true);

		const connector = new Connector({ gateway: origin, app: 'http://127.0.0.1:1', privateKey: newKeyPair().privateKey, name: 'Pasted Mac', protocol: 2 });
		const deviceId = await connector.redeemKey(key);
		expect(connector.pins).toHaveLength(1);
		await browser.until(`!document.querySelector('[data-key-state=used]').hidden`, 15_000);
		expect(await browser.eval(`document.querySelector('[data-key-computer]').textContent`)).toBe('Pasted Mac');
		expect(await browser.eval(`document.querySelector('[data-key-value]').value`)).toBe('');
		expect(await browser.eval(`new URL(document.querySelector('[data-key-disconnect]').action).pathname`)).toBe(`/machines/${deviceId}/remove`);
	}, 30_000);
});
