// The user journey, shared by the local end-to-end test and the live check against a deployed
// gateway: sign in with GitHub, accept an invite, pair a machine, open it.
import crypto from 'node:crypto';
import http from 'node:http';
import { expect } from 'vitest';
import { Connector, newKeyPair, type ConnectorOptions } from '../src/connector/connector.js';
import { sessionBindingChallenge } from '../src/protocol.js';
import { Authenticator, Browser, github } from './helpers.js';

export interface Flow {
	gateway: string;
	browser: Browser;
	authenticator: Authenticator;
	/** The GitHub account this browser signs in with (test/helpers.ts fakeGithub). */
	login: string;
}

export function newFlow(gateway: string, lookup?: http.RequestOptions['lookup'], login = `user-${crypto.randomBytes(3).toString('hex')}`): Flow {
	return { gateway, browser: new Browser(lookup), authenticator: new Authenticator(gateway), login };
}

/** Signs in with GitHub (the fake one) and follows the gateway's redirects; returns where it landed. */
export async function githubSignIn(f: Flow, next?: string) {
	(await github()).signInAs(f.browser, f.login);
	const r = await f.browser.follow(`${f.gateway}/auth/github${next ? `?next=${encodeURIComponent(next)}` : ''}`);
	expect(r.status).toBe(200);
	return r;
}

export async function acceptInvite(f: Flow, inviteUrl: string, name: string) {
	const path = new URL(inviteUrl).pathname;
	const page = await githubSignIn(f, path);
	expect(new URL(page.url).pathname).toBe(path);
	expect(page.text).toContain('data-invite');
	const { ceremonyId, options } = await f.browser.postJson(`${f.gateway}${path}/options`, { name });
	const response = f.authenticator.create(options);
	const done = await f.browser.postJson(`${f.gateway}${path}/verify`, { name, ceremonyId, response, passkeyName: 'test key' });
	expect(done.ok).toBe(true);
}

/** Signs in again with GitHub. A passkey confirms machine actions afterwards (stepupField). */
export async function signIn(f: Flow) {
	const r = await githubSignIn(f);
	expect(new URL(r.url).pathname).toMatch(/^\/(machines|start)$/);
}

/** A form field carrying a fresh passkey step-up. */
export async function stepupField(f: Flow): Promise<string> {
	const { ceremonyId, options } = await f.browser.postJson(`${f.gateway}/auth/options`, { purpose: 'stepup' });
	return JSON.stringify({ ceremonyId, response: f.authenticator.get(options) });
}

/**
 * The form field that approves a pairing: the machine's pin challenge signed with the passkey when
 * the page asks for that (protocol 2), else a fresh step-up.
 */
export async function approvalField(f: Flow, url: string, page: string): Promise<Record<string, string>> {
	if (!page.includes('data-sign-pairing')) return { stepup: await stepupField(f) };
	const { ceremonyId, options } = await f.browser.postJson(`${url}/options`, {});
	return { pin: JSON.stringify({ ceremonyId, response: f.authenticator.get(options) }) };
}

/** The fingerprints an approval page offers. */
export function fingerprintChoices(html: string): string[] {
	return [...html.matchAll(/name="fingerprint" value="([A-Z2-7-]+)"/g)].map((m) => m[1]!);
}

export async function pairMachine(
	f: Flow,
	opts: {
		app: string;
		allowedPorts?: number[];
		name?: string;
		lookup?: http.RequestOptions['lookup'];
		pollSleepMs?: number;
		checkWrongPick?: boolean;
		/** The highest protocol version the connector speaks: 1 acts as an older Wheelhouse. */
		protocol?: number;
		/** What the connector reports about its machine, and how often (protocol.md §4.3). */
		activity?: ConnectorOptions['activity'];
		activityMs?: number;
		/** Turns the machine's sealed origin on (protocol.md §12). */
		sealedOrigin?: ConnectorOptions['sealedOrigin'];
	}
) {
	const sleepMs = opts.pollSleepMs ?? 2600;
	const sleep = () => new Promise<void>((r) => setTimeout(r, sleepMs));
	const connectorFor = (privateKey = newKeyPair().privateKey) =>
		new Connector({
			gateway: f.gateway,
			app: opts.app,
			privateKey,
			name: opts.name ?? 'Test machine',
			allowedPorts: () => opts.allowedPorts ?? [],
			lookup: opts.lookup,
			protocol: opts.protocol ?? 2,
			activity: opts.activity,
			activityMs: opts.activityMs,
			sealedOrigin: opts.sealedOrigin
		});

	/** Types the code at /pair and returns the approval page. */
	const findPairing = async (userCode: string) => {
		const lookup = await f.browser.request(`${f.gateway}/pair`, { form: { code: userCode.toLowerCase() } });
		expect(lookup.status).toBe(303);
		const url = lookup.location!;
		const page = await f.browser.request(url);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Approve this machine?');
		return { url, page };
	};

	if (opts.checkWrongPick !== false) {
		// A wrong fingerprint pick denies the pairing, and the connector's poll says so.
		const victim = connectorFor();
		const start = await victim.startPairing();
		const { url, page } = await findPairing(start.userCode);
		const choices = fingerprintChoices(page.text);
		expect(choices).toHaveLength(4);
		expect(choices).toContain(start.fingerprint);
		const wrong = choices.find((c) => c !== start.fingerprint)!;
		const denied = await f.browser.request(`${url}/approve`, { form: { name: 'x', fingerprint: wrong, ...(await approvalField(f, url, page.text)) } });
		expect(denied.status).toBe(400);
		expect(denied.text).toContain('Pairing denied');
		await expect(victim.waitForApproval(start, sleep)).rejects.toThrow('pairing denied');
	}

	const { privateKey } = newKeyPair();
	const connector = connectorFor(privateKey);
	const start = await connector.startPairing();
	expect(start).not.toHaveProperty('verificationUriComplete');
	const { url, page } = await findPairing(start.userCode);
	const approved = await f.browser.request(`${url}/approve`, {
		form: { name: opts.name ?? 'Test machine', fingerprint: start.fingerprint, ...(await approvalField(f, url, page.text)) }
	});
	expect(approved.status).toBe(200);
	expect(approved.text).toContain('is paired');

	const deviceId = await connector.waitForApproval(start, sleep);
	const ready = new Promise<void>((r) => (connector.onReady = r));
	const running = connector.run();
	await ready;
	return { connector, deviceId, running, start, privateKey };
}

/**
 * Asks to open a machine: signs the machine's challenge when it checks sessions itself (protocol 2),
 * else posts the form with a step-up. Returns where the gateway sends the browser next. With
 * `clientKey`, a trusted protocol-v3 client's session key (§11.2), it signs only a challenge bound to
 * that key.
 */
export async function requestOpen(f: Flow, deviceId: string, view = '', extra: { next?: string; replaces?: string; clientKey?: string } = {}): Promise<string> {
	const options = await f.browser.request(`${f.gateway}/machines/${deviceId}/open/options`, { json: extra.clientKey ? { clientKey: extra.clientKey } : {} });
	if (options.status === 200) {
		const { ceremonyId, sessionId, options: o, challenge } = JSON.parse(options.text);
		if (extra.clientKey) expect(o.challenge, 'the challenge to sign binds this client key').toBe(sessionBindingChallenge(challenge, extra.clientKey));
		const done = await f.browser.postJson(`${f.gateway}/machines/${deviceId}/open/verify`, { ceremonyId, sessionId, response: f.authenticator.get(o), view, ...extra });
		return new URL(done.next, f.gateway).toString();
	}
	const open = await f.browser.request(`${f.gateway}/machines/${deviceId}/open`, { form: { stepup: await stepupField(f), view, ...extra } });
	expect(open.status).toBe(303);
	return open.location!;
}

/** Opens a machine and enters its relay host; returns the relay origin. */
export async function openMachine(f: Flow, deviceId: string, clientKey?: string): Promise<string> {
	const enter = new URL(await requestOpen(f, deviceId, '', clientKey ? { clientKey } : {}));
	expect(enter.pathname).toBe('/__whc/enter');
	const entered = await f.browser.request(enter.toString());
	expect(entered.status).toBe(302);
	expect(String(entered.headers['set-cookie'])).toMatch(/__Host-whc_relay=.*HttpOnly.*SameSite=Strict/);
	return enter.origin;
}

/**
 * Asks for a second mate on Fleetyard's page, then approves its launch with the passkey as the launch
 * page's script does. Returns the ask, and the approval's answer when the ask went through.
 */
export async function launchMate(f: Flow, form: Record<string, string>) {
	const ask = await f.browser.request(`${f.gateway}/mates`, { form: { size: 'small', region: 'us-east-1', ...form } });
	if (ask.status !== 303 || !ask.location?.includes('/mates/launch/')) return { ask };
	const launchPath = new URL(ask.location).pathname;
	const { ceremonyId, options } = await f.browser.postJson(`${f.gateway}${launchPath}/options`, {});
	const done = await f.browser.request(`${f.gateway}${launchPath}/verify`, { json: { ceremonyId, response: f.authenticator.get(options) } });
	return { ask, launchPath, status: done.status, done: JSON.parse(done.text) as { ok?: boolean; next?: string; error?: string } };
}
