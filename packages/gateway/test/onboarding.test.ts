// First-run onboarding on the local provisioner: a new account starts on the cloud-or-local
// chooser, launches a hosted Firstmate with an agent and who pays for it, opens its setup first,
// and hands a second mate to its Firstmate through the machine's chat.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { LIMITS } from '../src/protocol.js';
import { LocalProvisioner } from '../src/hosted/local.js';
import { createGateway, type Gateway } from '../src/server.js';
import type { HostedMachine } from '../src/store.js';
import { acceptInvite, launchMate, newFlow, stepupField, type Flow } from './flow.js';
import { github, freePort, loopbackLookup } from './helpers.js';

let gw: Gateway;
let origin: string;
let f: Flow;

beforeAll(async () => {
	const port = await freePort();
	origin = `http://whc.test:${port}`;
	gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port) }), {
		provisioner: new LocalProvisioner({ bootMs: 300, wakeMs: 200, haltMs: 100 }),
		localLookup: loopbackLookup
	});
	await gw.listen(port, '127.0.0.1');
	f = newFlow(origin, loopbackLookup);
	const { token } = await gw.store.createInvite({ kind: 'signup', isAdmin: false, note: 'test' });
	await acceptInvite(f, `${origin}/invite/${token}`, 'Chris');
}, 30_000);

afterAll(async () => {
	await gw?.close();
});

const page = async (path: string) => (await f.browser.request(`${origin}${path}`)).text;
const machine = async (id: string) => (await gw.store.getHosted(id))!;

async function running(id: string): Promise<HostedMachine> {
	await vi.waitFor(
		async () => {
			await gw.hosted.sweep();
			const m = await machine(id);
			expect(m.state).toBe('running');
			expect(gw.hosted.isReachable(m)).toBe(true);
		},
		{ timeout: 10_000, interval: 50 }
	);
	return machine(id);
}

/**
 * Opens a machine as its page does, and follows the ticket to the page it lands on. A hosted machine
 * trusts its owner's passkeys, so the session is signed for it (protocol.md §6.6).
 */
async function openTo(deviceId: string, next: string): Promise<{ path: string; body: string }> {
	const { ceremonyId, sessionId, options } = await f.browser.postJson(`${origin}/machines/${deviceId}/open/options`, {});
	const done = await f.browser.postJson(`${origin}/machines/${deviceId}/open/verify`, { ceremonyId, sessionId, response: f.authenticator.get(options), view: '', next });
	const open = { location: new URL(done.next, origin).toString() };
	const entered = await f.browser.request(open.location);
	expect(entered.status).toBe(302);
	const landed = new URL(entered.location!, open.location!);
	return { path: landed.pathname + landed.search, body: (await f.browser.request(landed.toString())).text };
}

describe('first-run onboarding', () => {
	let id: string;

	it('starts a new account on making a fleet, then on the cloud-or-local chooser, not on Machines', async () => {
		const home = await f.browser.request(`${origin}/`);
		expect(home.status).toBe(303);
		expect(new URL(home.location!).pathname).toBe('/start');
		// Fleets first (docs/design.md, "Fleets"): no fleet yet, so /start asks for one.
		expect(await page('/start')).toContain('You have no <em>fleets</em> yet');
		const form = await page('/fleets/new');
		const made = await f.browser.request(`${origin}/fleets`, { form: { kind: 'personal', once: /name="once" value="([^"]+)"/.exec(form)![1]! } });
		expect(made.status).toBe(303);
		const start = await page('/start');
		expect(start).toContain('Welcome aboard, <em>Chris</em>');
		expect(start).toContain('href="/launch" data-choice="cloud"');
		expect(start).toContain('href="/local" data-choice="local"');
	});

	it('guides installing Wheelhouse on your own computer and pairing it here', async () => {
		const local = await page('/local');
		expect(local).toContain('npm i -g @chrisjowen/wheelhouse');
		expect(local).toContain('wheelhouse open');
		expect(local).toContain(`wheelhouse remote connect --gateway ${origin}`);
		expect(local).toContain('href="/pair"');
	});

	it('refuses a way to pay that is not ready, keeping what was picked', async () => {
		const r = await f.browser.request(`${origin}/hosted`, {
			form: { name: 'cloud-1', size: 'medium', region: 'us-east-1', plan: 'auto', crew: 'first', agent: 'pi', pay: 'subscription:claude', stepup: await stepupField(f) }
		});
		expect(r.status).toBe(400);
		expect(r.text).toContain('coming soon');
		expect(r.text).toContain('name="agent" value="pi" checked');
		expect(r.text).toContain('name="size" value="medium" checked');
		expect(await gw.store.countHosted((await gw.store.listUsers())[0]!.id)).toBe(0);
	});

	it('launches one with its setup answers, and opens its setup the first time', async () => {
		const r = await f.browser.request(`${origin}/hosted`, {
			form: { name: 'cloud-1', size: 'small', region: 'us-east-1', plan: 'auto', crew: 'first', agent: 'claude', pay: 'subscription:claude', stepup: await stepupField(f) }
		});
		expect(r.status).toBe(303);
		// A first launch goes by GitHub for the scopes a machine's token needs, on the way to its page.
		const to = new URL(r.location!);
		expect(to.pathname).toBe('/auth/github');
		await f.browser.follow(to.href);
		id = /^\/hosted\/([0-9a-f-]{36})$/.exec(to.searchParams.get('next')!)![1]!;
		expect(await machine(id)).toMatchObject({ agent: 'claude', auth: 'subscription', provider: 'claude', crew: 'first', opened_at: null });
		const m = await running(id);
		const shown = await page(`/hosted/${id}`);
		expect(shown).toContain('Claude Code, with my Claude subscription');
		expect(shown).toContain('<input type="hidden" name="next" value="/setup"><button class="primary" >Open setup</button>');
		// It trusts its owner's passkeys from first boot, so its session is signed, which needs a press:
		// on its own page it shows Ready rather than opening by itself; not on Machines.
		expect(shown).toMatch(/<form method="post" action="\/machines\/[0-9a-f-]{36}\/open" data-sign-session><span class="pill tone-good" data-ready>Ready<\/span>/);
		expect(await page('/machines')).not.toContain('data-ready');
		// The machine opens at its setup, which (on the stand-in) knows the answers.
		const setup = await openTo(m.device_id!, '/setup');
		expect(setup.path).toBe('/setup');
		expect(setup.body).toContain('Claude Code, with my Claude subscription');
		expect((await machine(id)).opened_at).not.toBeNull();
		// After that, Open is the plain one.
		const after = await page(`/hosted/${id}`);
		expect(after).not.toContain('name="next" value="/setup"');
		expect(after).not.toContain('data-ready');
		// In a fleet, the account starts on it (docs/design.md, "Fleetyard opens on your fleet").
		expect(new URL((await f.browser.request(`${origin}/`)).location!).pathname).toMatch(/^\/fleets\/[^/]+$/);
	});

	it('sends adding another cloud Firstmate or a second mate to Wheelhouse', async () => {
		const add = await f.browser.request(`${origin}/machines/new`);
		expect(new URL(add.location!, origin).pathname).toBe('/moved');
		expect(await page('/moved?from=cloud')).toContain('Open in Wheelhouse');
	});

	it("hands a second mate to its Firstmate, opening that machine's chat with the request typed in", async () => {
		const ok = await launchMate(f, { parent: `hosted:${id}`, name: 'docs-mate', charter: 'Keep the docs in step.', projects: 'wheelhouse' });
		expect(ok.done?.ok).toBe(true);
		const mate = (await gw.store.listMates((await machine(id)).user_id))[0]!;
		const own = (await gw.store.listHosted(mate.user_id)).find((h) => h.name === 'docs-mate')!;
		expect(mate).toMatchObject({ parent_ref: `hosted:${id}`, machine_ref: `hosted:${own.id}`, home: 'docs-mate' });
		const hand = await page(`/mates/${mate.id}/hand`);
		const next = /name="next" value="([^"]+)"/.exec(hand)![1]!.replace(/&amp;/g, '&');
		const draft = new URL(next, 'https://x').searchParams.get('draft')!;
		expect(draft).toBe(
			[
				'Please set up a remote secondmate, working for you, on the new Wheelhouse Gateway machine docs-mate that was launched for it. Do not create or launch another machine.',
				'Name: docs-mate',
				'Charter: Keep the docs in step.',
				'Projects: wheelhouse',
				`Reach it as captain@fy-docs-mate: pair a client identity of your own (WHC_CONNECTOR_DIR=~/.config/whc-mates whc-connector pair --gateway ${origin}), then run \`WHC_CONNECTOR_DIR=~/.config/whc-mates whc-connector ssh-setup docs-mate --write\` and wait for my passkey approval on Wheelhouse Gateway if it asks.`,
				'Seed its home /home/captain/docs-mate (Firstmate code root /home/captain/firstmate) with your remote second-mate path, start it, and register it for this Firstmate.'
			].join('\n')
		);
		expect(hand).toContain('Open cloud-1 with the request');
		const landed = await openTo((await machine(id)).device_id!, next);
		expect(landed.path).toBe(next);
	});

	it('still opens with the request typed in when a long non-ASCII charter would not fit, cutting the charter short', async () => {
		const charter = '文'.repeat(1000);
		const ok = await launchMate(f, { parent: `hosted:${id}`, name: 'cjk-mate', charter, projects: 'wheelhouse' });
		expect(ok.done?.ok).toBe(true);
		const mate = (await gw.store.listMates((await machine(id)).user_id)).find((m) => m.name === 'cjk-mate')!;
		const hand = await page(`/mates/${mate.id}/hand`);
		expect(hand).toContain(`Charter: ${charter}`);
		const next = /name="next" value="([^"]+)"/.exec(hand)![1]!.replace(/&amp;/g, '&');
		expect(next.length).toBeLessThanOrEqual(LIMITS.maxPath);
		const draft = new URL(next, 'https://x').searchParams.get('draft')!;
		expect(draft).toMatch(/^Please set up a remote secondmate, working for you, on the new Wheelhouse Gateway machine cjk-mate [^\n]+\nName: cjk-mate\nCharter: 文+…\nProjects: wheelhouse\nReach it as captain@fy-cjk-mate: [^\n]+\nSeed its home \/home\/captain\/cjk-mate [^\n]+$/);
		const landed = await openTo((await machine(id)).device_id!, next);
		expect(landed.path).toBe(next);
	});
});
