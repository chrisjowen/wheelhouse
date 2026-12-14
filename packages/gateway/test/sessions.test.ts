// Sessions that last while they are used, rotate their tokens, end at once when revoked, and come
// back in place with Sign in again (design.md, "Sessions" and "Coming back to a session").
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { createGateway, type Gateway } from '../src/server.js';
import { SESSION_COOKIE } from '../src/control/control.js';
import { RELAY_COOKIE } from '../src/relay/relay.js';
import { CONTROL_ABSOLUTE, CONTROL_IDLE, DAY, RELAY_ABSOLUTE, RELAY_IDLE, ROTATE_AFTER, ROTATE_GRACE, hashToken } from '../src/store.js';
import { acceptInvite, newFlow, openMachine, pairMachine, requestOpen, signIn, type Flow } from './flow.js';
import { Browser, fakeWheelhouse, freePort, github, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let wh: Awaited<ReturnType<typeof fakeWheelhouse>>;
let f: Flow;
/** A machine that checks sessions itself (protocol 2), and one that leaves that to the gateway. */
let pinned: Awaited<ReturnType<typeof pairMachine>>;
let plain: Awaited<ReturnType<typeof pairMachine>>;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }));
	await gw.listen(port, '127.0.0.1');
	wh = await fakeWheelhouse();
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
	pinned = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Pinned' });
	plain = await pairMachine(f, { app: wh.url, lookup: loopbackLookup, checkWrongPick: false, name: 'Plain', protocol: 1 });
}, 60_000);

afterAll(async () => {
	pinned?.connector.stop();
	plain?.connector.stop();
	await gw?.close();
	await wh?.close();
});

const labelOf = (relay: string) => new URL(relay).hostname.split('.')[0]!;
const relayRow = async (label: string) =>
	(await gw.store.db.query<{ id: string; control_session_id: string; ended_at: number | null; end_reason: string | null; expires_at: number; created_at: number }>(
		'select * from relay_sessions where label = $1',
		[label]
	))[0]!;
const controlId = async (b: Browser) =>
	(await gw.store.db.query<{ id: string }>('select id from sessions where token_hash = $1', [hashToken(b.jar.get('whc.test')!.get(SESSION_COOKIE)!)]))[0]!.id;
/** A new browser signed in as the same person, with the same passkey. */
async function anotherBrowser(): Promise<Flow> {
	const other = newFlow(origin, loopbackLookup);
	other.authenticator = f.authenticator;
	other.login = f.login;
	await signIn(other);
	return other;
}
const setCookie = (r: { headers: Record<string, unknown> }, name: string) =>
	([r.headers['set-cookie']].flat().filter(Boolean) as string[]).find((c) => c.startsWith(`${name}=`));

describe('lifetimes', () => {
	it('lets a control session last 30 days, ending after 7 days unused', async () => {
		expect(CONTROL_ABSOLUTE).toBe(30 * DAY);
		expect(CONTROL_IDLE).toBe(7 * DAY);
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		const [row] = await gw.store.db.query<{ created_at: number; expires_at: number }>('select created_at, expires_at from sessions where id = $1', [id]);
		expect(row!.expires_at - row!.created_at).toBe(CONTROL_ABSOLUTE);

		// Days old and used yesterday: still signed in, well past the old 12 hours.
		await gw.store.db.query('update sessions set created_at = created_at - $2, expires_at = expires_at - $2, last_seen_at = $3 where id = $1', [id, 3 * DAY, Date.now() - DAY]);
		expect((await g.browser.request(`${origin}/machines`)).status).toBe(200);
		// Unused for a week: signed out.
		await gw.store.db.query('update sessions set last_seen_at = $2 where id = $1', [id, Date.now() - CONTROL_IDLE - 1000]);
		expect((await g.browser.request(`${origin}/machines`)).location).toBe(`${origin}/?next=%2Fmachines`);
	});

	it('ends a control session at its absolute end, however much it is used', async () => {
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		await gw.store.db.query('update sessions set expires_at = $2 where id = $1', [id, Date.now() - 1]);
		expect((await g.browser.request(`${origin}/machines`)).status).toBe(303);
	});

	it('lets a relay session last up to 30 days while used, ending after 12 hours unused', async () => {
		expect(RELAY_ABSOLUTE).toBe(30 * DAY);
		expect(RELAY_IDLE).toBe(12 * 3600_000);
		const relay = await openMachine(f, plain.deviceId);
		const row = await relayRow(labelOf(relay));
		expect(row.expires_at - row.created_at).toBeGreaterThan(29 * DAY);

		// Used two hours ago, nine hours after opening (past the old 8-hour cap and 30-minute idle).
		await gw.store.db.query('update relay_sessions set created_at = created_at - $2, last_seen_at = $3 where id = $1', [row.id, 9 * 3600_000, Date.now() - 2 * 3600_000]);
		gw.relay.invalidate();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);

		await gw.relay.flush();
		await gw.store.db.query('update relay_sessions set last_seen_at = $2 where id = $1', [row.id, Date.now() - RELAY_IDLE - 1000]);
		gw.relay.invalidate();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(401);
		await gw.relay.sweep();
		expect((await relayRow(labelOf(relay))).end_reason).toBe('idle');
	});

	it('ends a relay session at its absolute end', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const row = await relayRow(labelOf(relay));
		await gw.store.db.query('update relay_sessions set expires_at = $2 where id = $1', [row.id, Date.now() - 1]);
		gw.relay.invalidate();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(401);
		await gw.relay.sweep();
		expect((await relayRow(labelOf(relay))).end_reason).toBe('expired');
	});
});

describe('rotating the control cookie', () => {
	it('gives a session in use a new token, and the old one stops soon after the new one is used', async () => {
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		const old = g.browser.jar.get('whc.test')!.get(SESSION_COOKIE)!;
		// Not due yet: no new cookie.
		expect(setCookie(await g.browser.request(`${origin}/machines`), SESSION_COOKIE)).toBeUndefined();

		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		const r = await g.browser.request(`${origin}/machines`);
		expect(r.status).toBe(200);
		const line = setCookie(r, SESSION_COOKIE)!;
		expect(line).toMatch(/HttpOnly; SameSite=Lax; Max-Age=\d+/);
		const fresh = g.browser.jar.get('whc.test')!.get(SESSION_COOKIE)!;
		expect(fresh).not.toBe(old);
		expect(await controlId(g.browser)).toBe(id);

		// The old token works until the new one has been used...
		const stale = new Browser(loopbackLookup);
		stale.jar.set('whc.test', new Map([[SESSION_COOKIE, old]]));
		expect((await stale.request(`${origin}/machines`)).status).toBe(200);
		// ...and for a moment after, for requests already on their way...
		expect((await g.browser.request(`${origin}/machines`)).status).toBe(200);
		expect((await stale.request(`${origin}/machines`)).status).toBe(200);
		// ...then no more.
		await gw.store.db.query('update sessions set prev_until = $2 where id = $1', [id, Date.now() - 1]);
		expect((await stale.request(`${origin}/machines`)).status).toBe(303);
		expect((await g.browser.request(`${origin}/machines`)).status).toBe(200);
		expect(ROTATE_GRACE).toBeLessThanOrEqual(60_000);
	});

	it('keeps a browser signed in when the new cookie never reached it, and tries again later', async () => {
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		const old = g.browser.jar.get('whc.test')!.get(SESSION_COOKIE)!;
		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		const lost = await g.browser.request(`${origin}/machines`);
		expect(setCookie(lost, SESSION_COOKIE)).toBeDefined();
		// The response with the new token was lost: the browser still has the old one.
		g.browser.jar.get('whc.test')!.set(SESSION_COOKIE, old);
		const again = await g.browser.request(`${origin}/machines`);
		expect(again.status).toBe(200);
		expect(setCookie(again, SESSION_COOKIE)).toBeUndefined();

		// Next time it is due, the token nobody used is replaced, and the old one still works meanwhile.
		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		const retried = await g.browser.request(`${origin}/machines`);
		expect(retried.status).toBe(200);
		expect(setCookie(retried, SESSION_COOKIE)).toBeDefined();
		expect(g.browser.jar.get('whc.test')!.get(SESSION_COOKIE)).not.toBe(old);
		expect((await g.browser.request(`${origin}/machines`)).status).toBe(200);
	});

	it('rotates once when several requests race on the same token', async () => {
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		const cookie = g.browser.cookieHeader('whc.test')!;
		const bare = new Browser(loopbackLookup);
		const answers = await Promise.all(Array.from({ length: 5 }, () => bare.request(`${origin}/machines`, { headers: { cookie } })));
		expect(answers.every((a) => a.status === 200)).toBe(true);
		expect(answers.filter((a) => setCookie(a, SESSION_COOKIE)).length).toBe(1);
	});

	it('lets a cookie the page itself sets replace the rotated one', async () => {
		const g = await anotherBrowser();
		const id = await controlId(g.browser);
		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		// Sign out clears the session cookie: that one wins, and nothing else is left behind.
		const out = await g.browser.request(`${origin}/signout`, { form: {} });
		const lines = [out.headers['set-cookie']].flat().filter((l): l is string => typeof l === 'string' && l.startsWith(`${SESSION_COOKIE}=`));
		expect(lines).toEqual([expect.stringMatching(/Max-Age=0/)]);
	});
});

describe('rotating the relay cookie', () => {
	it('gives a relay cookie in use a new token on an uncached answer, and the old one stops soon after', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const host = new URL(relay).hostname;
		const old = f.browser.jar.get(host)!.get(RELAY_COOKIE)!;
		expect(setCookie(await f.browser.request(`${relay}/api/echo`), RELAY_COOKIE)).toBeUndefined();

		await gw.store.db.query('update relay_entries set rotated_at = $2 where token_hash = $1', [hashToken(old), Date.now() - ROTATE_AFTER - 1000]);
		gw.relay.invalidate();
		const r = await f.browser.request(`${relay}/api/echo`);
		expect(r.status).toBe(200);
		expect(setCookie(r, RELAY_COOKIE)).toMatch(/Secure; HttpOnly; SameSite=Strict; Max-Age=\d+/);
		expect(r.headers['cache-control']).toBe('no-store');
		const fresh = f.browser.jar.get(host)!.get(RELAY_COOKIE)!;
		expect(fresh).not.toBe(old);

		const stale = new Browser(loopbackLookup);
		stale.jar.set(host, new Map([[RELAY_COOKIE, old]]));
		expect((await stale.request(`${relay}/api/echo`)).status).toBe(200);
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
		await gw.store.db.query('update relay_entries set prev_until = $2 where token_hash = $1', [hashToken(fresh), Date.now() - 1]);
		gw.relay.invalidate();
		expect((await stale.request(`${relay}/api/echo`)).status).toBe(401);
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});
});

describe('revoking', () => {
	it('ends control and relay sessions at once on Sign out everywhere, old tokens included', async () => {
		const g = await anotherBrowser();
		const relay = await openMachine(g, plain.deviceId);
		const host = new URL(relay).hostname;
		const id = await controlId(g.browser);
		const oldControl = g.browser.jar.get('whc.test')!.get(SESSION_COOKIE)!;
		const oldRelay = g.browser.jar.get(host)!.get(RELAY_COOKIE)!;
		await gw.store.db.query('update sessions set rotated_at = $2 where id = $1', [id, Date.now() - ROTATE_AFTER - 1000]);
		await gw.store.db.query('update relay_entries set rotated_at = $2 where token_hash = $1', [hashToken(oldRelay), Date.now() - ROTATE_AFTER - 1000]);
		gw.relay.invalidate();
		await g.browser.request(`${origin}/machines`);
		await g.browser.request(`${relay}/api/echo`);

		await g.browser.request(`${origin}/signout-all`, { form: {} });
		for (const [h, name, token] of [
			['whc.test', SESSION_COOKIE, oldControl],
			[host, RELAY_COOKIE, oldRelay]
		] as const) {
			const b = new Browser(loopbackLookup);
			b.jar.set(h, new Map([[name, token]]));
			expect((await b.request(h === host ? `${relay}/api/echo` : `${origin}/machines`)).status).not.toBe(200);
		}
		expect((await g.browser.request(`${relay}/api/echo`)).status).toBe(401);
		// Every session of this person ended: sign the main browser back in for the tests after.
		await signIn(f);
	});

	it('ends a relay session at once from My machines, however recently it was used', async () => {
		const relay = await openMachine(f, plain.deviceId);
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(401);
	});
});

describe('coming back to a session', () => {
	it('says a session has ended on every answer, and the page goes to Sign in again by itself', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const label = labelOf(relay);
		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		const resume = `${origin}/resume/${label}?next=${encodeURIComponent('/tasks/42?tab=chat')}`;

		const page = await f.browser.request(`${relay}/tasks/42?tab=chat`, { headers: { 'sec-fetch-dest': 'document' } });
		expect(page.status).toBe(401);
		expect(page.headers['x-whc-session']).toBe('ended');
		expect(page.text).toContain(`<meta http-equiv="refresh" content="0;url=${resume}">`);
		expect(page.text).toContain(`href="${resume}" target="_top">Sign in again</a>`);

		// Inside the installed app's frame it takes a press, which moves the whole app.
		const framed = await f.browser.request(`${relay}/tasks/42?tab=chat`, { headers: { 'sec-fetch-dest': 'iframe' } });
		expect(framed.text).not.toContain('http-equiv="refresh"');
		expect(framed.text).toContain(`href="${resume}" target="_top"`);

		// What the page's own requests get: no redirect, just the marker.
		const api = await f.browser.request(`${relay}/api/echo`, { headers: { 'sec-fetch-dest': 'empty' } });
		expect(api.status).toBe(401);
		expect(api.headers['x-whc-session']).toBe('ended');
	});

	it('tells the page whether its session is live and its machine online', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const live = await f.browser.request(`${relay}/__whc/session`);
		expect(live.status).toBe(200);
		expect(live.headers['cache-control']).toBe('no-store');
		expect(JSON.parse(live.text)).toMatchObject({ live: true, machine: 'online', resume: `${origin}/resume/${labelOf(relay)}` });
		// Asking doesn't count as using the session.
		const [{ last_seen_at: before }] = await gw.store.db.query<{ last_seen_at: number }>('select last_seen_at from relay_sessions where label = $1', [labelOf(relay)]);
		await gw.relay.flush();
		const [{ last_seen_at: after }] = await gw.store.db.query<{ last_seen_at: number }>('select last_seen_at from relay_sessions where label = $1', [labelOf(relay)]);
		expect(after).toBe(before);

		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		const ended = await f.browser.request(`${relay}/__whc/session`);
		expect(JSON.parse(ended.text)).toEqual({ live: false, resume: `${origin}/resume/${labelOf(relay)}` });
		expect(ended.headers['x-whc-session']).toBe('ended');
	});

	it('sends a page to where it was through /__whc/resume while the session lives, and to Sign in again after', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const back = await f.browser.request(`${relay}/__whc/resume?next=${encodeURIComponent('/tasks/7')}`);
		expect(back.status).toBe(302);
		expect(back.headers.location).toBe('/tasks/7');
		expect((await f.browser.request(`${relay}/__whc/resume?next=${encodeURIComponent('//evil.example')}`)).headers.location).toBe('/');

		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		const ended = await f.browser.request(`${relay}/__whc/resume?next=${encodeURIComponent('/tasks/7')}`, { headers: { 'sec-fetch-dest': 'document' } });
		expect(ended.status).toBe(401);
		expect(ended.text).toContain(`url=${origin}/resume/${labelOf(relay)}?next=%2Ftasks%2F7`);
	});

	it('resumes a preview host to its own next while the session lives, and only answers as ended once it has not', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const label = labelOf(relay);
		const previewOrigin = relay.replace(label, `${label}-p4000`);

		const grant = await f.browser.request(`${relay}/__whc/preview?port=4000&next=/`);
		expect(grant.status).toBe(302);
		const entered = await f.browser.follow(grant.location!);
		expect(entered.url).toBe(`${previewOrigin}/`);

		const back = await f.browser.request(`${previewOrigin}/__whc/resume?next=${encodeURIComponent('/tasks/7')}`);
		expect(back.status).toBe(302);
		expect(back.headers.location).toBe('/tasks/7');

		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		const ended = await f.browser.request(`${previewOrigin}/__whc/resume?next=${encodeURIComponent('/tasks/7')}`, { headers: { 'sec-fetch-dest': 'document' } });
		expect(ended.status).toBe(401);
		expect(ended.text).toContain(`url=${origin}/resume/${label}">`);
	});

	it('signs in again in place: back to the same page on the same machine, and the old session ends', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const label = labelOf(relay);
		await gw.store.db.query("update relay_sessions set expires_at = $2 where label = $1", [label, Date.now() - 1]);
		gw.relay.invalidate();

		const page = await f.browser.request(`${origin}/resume/${label}?next=${encodeURIComponent('/tasks/42')}`);
		expect(page.status).toBe(200);
		expect(page.text).toContain('Sign in again');
		expect(page.text).toContain(`action="/machines/${plain.deviceId}/open"`);
		expect(page.text).toContain('name="next" value="/tasks/42"');
		expect(page.text).toContain(`name="replaces" value="${label}"`);
		expect(page.text).toContain('data-auto-open');

		const enter = new URL(await requestOpen(f, plain.deviceId, '', { next: '/tasks/42', replaces: label }));
		expect(enter.pathname).toBe('/__whc/enter');
		expect(enter.hostname).not.toContain(label);
		const entered = await f.browser.request(enter.toString());
		expect(entered.status).toBe(302);
		expect(entered.headers.location).toBe('/tasks/42');
		expect((await f.browser.request(`${enter.origin}/api/echo`)).status).toBe(200);
	});

	it('ends the session it replaces when that one was still live', async () => {
		const relay = await openMachine(f, pinned.deviceId);
		const label = labelOf(relay);
		const page = await f.browser.request(`${origin}/resume/${label}`);
		// A machine that checks sessions itself signs the new one; the press asks for the passkey.
		expect(page.text).toContain('data-sign-session');
		const enter = new URL(await requestOpen(f, pinned.deviceId, '', { next: '/', replaces: label }));
		expect((await f.browser.request(enter.toString())).status).toBe(302);
		const old = await relayRow(label);
		expect(old.ended_at).not.toBeNull();
		expect(old.end_reason).toBe('replaced');
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(401);
	});

	it('signs in with GitHub first when that has ended too, and comes back to Sign in again', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const label = labelOf(relay);
		const g = newFlow(origin, loopbackLookup);
		g.authenticator = f.authenticator;
		g.login = f.login;
		const path = `/resume/${label}?next=${encodeURIComponent('/tasks/9')}`;
		const r = await g.browser.request(`${origin}${path}`);
		expect(r.location).toBe(`${origin}/?next=${encodeURIComponent(path)}`);
		(await github()).signInAs(g.browser, g.login);
		const back = await g.browser.follow(`${origin}/auth/github?next=${encodeURIComponent(path)}`);
		expect(new URL(back.url).pathname).toBe(`/resume/${label}`);
		expect(back.text).toContain('name="next" value="/tasks/9"');
	});

	it('never resumes another person’s session, or one that is not there', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const stranger = newFlow(origin, loopbackLookup);
		const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'stranger' });
		await acceptInvite(stranger, `${origin}/invite/${token}`, 'Sam');
		expect((await stranger.browser.request(`${origin}/resume/${labelOf(relay)}`)).location).toBe(`${origin}/machines`);
		expect((await f.browser.request(`${origin}/resume/abcdefghijklmnopqrst`)).location).toBe(`${origin}/machines`);
		// Opening another machine in its place leaves it alone.
		await requestOpen(f, pinned.deviceId, '', { replaces: labelOf(relay) });
		expect((await relayRow(labelOf(relay))).ended_at).toBeNull();
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});

	it('does not open by itself for a page another site sent', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const r = await f.browser.request(`${origin}/resume/${labelOf(relay)}`, { headers: { 'sec-fetch-site': 'cross-site' } });
		expect(r.status).toBe(200);
		expect(r.text).not.toContain('data-auto-open');
	});

	it('brings the installed app back through Sign in again when its session ended', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const label = labelOf(relay);
		await f.browser.request(`${origin}/machines/${plain.deviceId}/end`, { form: {} });
		expect((await f.browser.request(`${origin}/app/${label}`)).location).toBe(`${origin}/resume/${label}`);
	});
});

describe('when the machine drops', () => {
	it('keeps relay sessions through a short outage, and the offline page tries again by itself', async () => {
		const relay = await openMachine(f, plain.deviceId);
		const link = gw.hub.link(plain.deviceId)!;
		gw.hub.links.delete(plain.deviceId);
		try {
			const r = await f.browser.request(`${relay}/tasks/1`);
			expect(r.status).toBe(502);
			expect(r.text).toContain('<meta http-equiv="refresh" content="5">');
			expect(JSON.parse((await f.browser.request(`${relay}/__whc/session`)).text)).toMatchObject({ live: true, machine: 'offline' });
		} finally {
			gw.hub.links.set(plain.deviceId, link);
		}
		expect((await f.browser.request(`${relay}/api/echo`)).status).toBe(200);
	});
});
