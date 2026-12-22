import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGateway } from '../../../../../tests/helpers/fake-cloud-gateway';
import { DEFAULT_GATEWAY } from '$lib/cloud';
import type { FleetView } from '$lib/fleet';
import { FleetSync } from '$lib/server/cloud/fleet';
import { newDeviceKey } from '$lib/server/cloud/protocol';
import { CloudSettings } from '$lib/server/cloud/settings';
import { remoteStarter } from '$lib/server/cloud/starter';

/**
 * GET and POST /api/fleet/membership, as Fleet → Remotes calls them, on a
 * temporary config directory (no Keychain) and a gateway on loopback. Origin,
 * the session token and captain-only are hooks.server.ts's, tested with it.
 */

let dir: string;
let settings: CloudSettings;
let fleet: FleetSync;
let gw: FakeGateway;

vi.mock('$lib/server/cloud/local', () => ({
	cloudKeychain: () => null,
	cloudSettings: () => settings,
	localFleet: () => fleet
}));

const { GET, POST } = await import('./+server');
const { fleetPage } = await import('$lib/server/cloud/page');

const ORIGIN = 'http://127.0.0.1:4310';
type Event = Parameters<typeof POST>[0];
const RELAYED = { 'x-wheelhouse-remote': '1' };

function get(headers: Record<string, string> = {}) {
	const request = new Request(`${ORIGIN}/api/fleet/membership`, { headers });
	return GET({ request } as unknown as Event) as Promise<Response>;
}
function post(body: object, headers: Record<string, string> = {}) {
	const request = new Request(`${ORIGIN}/api/fleet/membership`, {
		method: 'POST',
		headers: { 'content-type': 'application/json', ...headers },
		body: JSON.stringify(body)
	});
	return POST({ request } as unknown as Event) as Promise<Response>;
}
const viewOf = async (r: Response) => ((await r.json()) as { view: FleetView }).view;

const document = (id: string) => ({
	schema: 'fleetyard-fleet.v1',
	version: 'v-1',
	issued_at: Date.now(),
	refresh_after_s: 900,
	org: { id: 'o-1', slug: 'captain', name: 'Captain', kind: 'personal', plan: 'beta' },
	me: { id: 'u-1', name: 'Captain', login: 'captain', org_role: 'owner', teams: [] },
	ship: { id, name: 'Studio Mac', kind: 'computer' },
	features: { remotes: { on: true, limits: {} } }
});

async function paired() {
	const key = newDeviceKey();
	gw.devices.set('d-1', { publicKey: key.publicKey, name: 'Mac', revoked: false });
	await settings.setKey(key);
	await settings.update((s) => {
		s.gateway = gw.origin;
		s.enabled = true;
		s.device = {
			id: 'd-1',
			name: 'Mac',
			gateway: gw.origin,
			publicKey: key.publicKey,
			user: null,
			pairedAt: new Date().toISOString(),
			pins: null,
			pinnedAt: null,
			pending: null,
			undelivered: []
		};
	});
}

beforeEach(async () => {
	dir = mkdtempSync(path.join(tmpdir(), 'wh-fleet-route-'));
	settings = new CloudSettings(path.join(dir, 'cloud'));
	fleet = new FleetSync(settings);
	gw = await FakeGateway.start();
});
afterEach(async () => {
	await remoteStarter().stop();
	await gw.stop();
	rmSync(dir, { recursive: true, force: true });
});

describe('/api/fleet/membership', () => {
	it('shows a ship not in a fleet, on Fleetyard by default', async () => {
		const v = (await (await get()).json()) as FleetView;
		expect(v).toMatchObject({
			state: 'not-joined',
			gateway: DEFAULT_GATEWAY,
			fleetyard: true,
			pairing: null
		});
	});

	it('joins through the gateway in use, leaving remote access off', async () => {
		gw.fleet = document;
		await settings.update((s) => (s.gateway = gw.origin));
		let v = await viewOf(await post({ action: 'join' }));
		const p = await gw.pending();
		expect(v).toMatchObject({ state: 'not-joined', fleetyard: false, gateway: gw.origin });
		expect(v.pairing).toMatchObject({ userCode: p.code, verificationUri: `${gw.origin}/pair` });
		gw.approve(p.code);
		for (let i = 0; i < 300 && !(await settings.read()).settings.device; i++)
			await new Promise((r) => setTimeout(r, 10));
		expect((await settings.read()).settings).toMatchObject({ enabled: true, started: false });
		v = (await (await get()).json()) as FleetView;
		expect(v).toMatchObject({
			state: 'joined',
			pairing: null,
			fleet: { name: 'Captain', kind: 'personal', role: 'owner' }
		});
		expect(v.features.map((f) => [f.key, f.on])).toEqual([['remotes', true]]);
	});

	it('has no gateway set until the captain chooses one, then uses it', async () => {
		let v = (await (await get()).json()) as FleetView;
		expect(v.gatewaySet).toBe(false);
		expect((await post({ action: 'choose', id: 'nope' })).status).toBe(400);
		v = await viewOf(await post({ action: 'choose', id: 'default' }));
		expect(v).toMatchObject({ gatewaySet: true, gateway: DEFAULT_GATEWAY, state: 'not-joined' });
		v = await viewOf(await post({ action: 'add', name: 'Lab', gateway: gw.origin }));
		const lab = v.gateways.find((g) => g.name === 'Lab')!.id;
		v = await viewOf(await post({ action: 'choose', id: lab }));
		expect(v).toMatchObject({ gatewaySet: true, gateway: gw.origin, pairing: null });
	});

	it('connects with a one-time pairing key, checking the passkey that issued it', async () => {
		gw.fleet = document;
		await settings.update((s) => (s.gateway = gw.origin));
		const key = gw.issuePairingKey();
		expect((await post({ action: 'redeem', key: 'short' })).status).toBe(400);
		const v = await viewOf(await post({ action: 'redeem', key: `  ${key}\n` }));
		expect(v).toMatchObject({ state: 'joined', gatewaySet: true, pairing: null });
		const { settings: s } = await settings.read();
		expect(s).toMatchObject({ enabled: true, started: false, gatewayChosen: true });
		expect(s.device?.pins?.map((p) => p.name)).toEqual(['MacBook Touch ID']);
		expect(gw.pairings.size).toBe(0);
	});

	it('says which fleet a key from an invite’s welcome page joined, and none for any other key', async () => {
		gw.fleet = document;
		await settings.update((s) => (s.gateway = gw.origin));
		gw.redeemFleets = [{ id: 'f-1', slug: 'larkspur', name: 'Larkspur Market' }];
		const r = await post({ action: 'redeem', key: gw.issuePairingKey() });
		expect(((await r.json()) as { joined: unknown }).joined).toEqual([
			{ slug: 'larkspur', name: 'Larkspur Market' }
		]);
		await post({ action: 'leave' });
		gw.redeemFleets = [];
		const plain = await post({ action: 'redeem', key: gw.issuePairingKey() });
		expect(((await plain.json()) as { joined: unknown }).joined).toEqual([]);
	});

	it('refuses a used pairing key, and one whose passkey signature does not check out', async () => {
		await settings.update((s) => (s.gateway = gw.origin));
		const key = gw.issuePairingKey();
		gw.pairingKeys.get(key)!.used = true;
		const used = await post({ action: 'redeem', key });
		expect(used.status).toBe(502);
		expect(((await used.json()) as { message: string }).message).toContain('not valid any more');
		const expired = gw.issuePairingKey();
		gw.pairingKeys.get(expired)!.expired = true;
		const cancelled = gw.issuePairingKey();
		gw.issuePairingKey();
		const unknown = `whpk_${'A'.repeat(32)}`;
		for (const k of [expired, cancelled, unknown]) {
			const r = await post({ action: 'redeem', key: k });
			expect(r.status).toBe(502);
			expect(((await r.json()) as { message: string }).message).toContain('not valid any more');
		}
		gw.approvalSignature = (challenge) => gw.passkeys[0].sign(`${challenge}x`, gw.origin);
		const forged = await post({ action: 'redeem', key: gw.issuePairingKey() });
		expect(forged.status).toBe(502);
		expect(((await forged.json()) as { message: string }).message).toContain('did not check out');
		expect((await settings.read()).settings.device).toBeNull();
		expect(gw.unpaired).toHaveLength(1);
	});

	it('cancels a Join waiting for approval', async () => {
		await settings.update((s) => (s.gateway = gw.origin));
		await post({ action: 'join' });
		await gw.pending();
		const v = await viewOf(await post({ action: 'cancel' }));
		expect(v.pairing).toBeNull();
		expect((await settings.read()).settings.device).toBeNull();
	});

	it('refuses a second fleet while in one', async () => {
		await paired();
		expect((await post({ action: 'join' })).status).toBe(409);
		expect(gw.pairings.size).toBe(0);
	});

	it('saves gateways, and switching to one not paired waits for Connect there', async () => {
		// Nothing here reaches the real Fleetyard: the first gateway is one nobody answers on.
		await settings.update((s) => {
			s.gateway = 'http://127.0.0.1:9';
			s.profileName = 'Nobody';
		});
		let v = await viewOf(await post({ action: 'add', name: 'Local', gateway: gw.origin }));
		expect(v.gateways.map((g) => [g.name, g.active, g.paired])).toEqual([
			['Nobody', true, false],
			['Local', false, false]
		]);
		expect(
			(await post({ action: 'add', name: 'Bad', gateway: 'http://x.example.org' })).status
		).toBe(400);
		const local = v.gateways[1].id;
		v = await viewOf(await post({ action: 'switch', id: local }));
		// No Join starts by itself: the ship connects there with a pairing key.
		expect(v).toMatchObject({ gateway: gw.origin, state: 'not-joined', pairing: null });
		expect(v.gatewaySet).toBe(true);
		v = await viewOf(await post({ action: 'join' }));
		const p = await gw.pending();
		expect(v.pairing?.userCode).toBe(p.code);
		// Not while a Join waits.
		expect((await post({ action: 'switch', id: 'default' })).status).toBe(409);
		expect((await post({ action: 'remove', id: 'default' })).status).toBe(409);
		await post({ action: 'cancel' });
		v = await viewOf(await post({ action: 'edit', id: local, name: 'Lab', gateway: gw.origin }));
		expect(v.gateways[1].name).toBe('Lab');
		const back = await post({ action: 'switch', id: 'default' });
		expect(back.status).toBe(200);
		expect((await viewOf(back)).gateway).toBe('http://127.0.0.1:9');
		v = await viewOf(await post({ action: 'remove', id: local }));
		expect(v.gateways.map((g) => g.name)).toEqual(['Nobody']);
	});

	it('switching from a fleet keeps its pairing, and switching back rejoins it at once', async () => {
		gw.fleet = document;
		await paired();
		let v = await viewOf(
			await post({ action: 'add', name: 'Nobody', gateway: 'http://127.0.0.1:9' })
		);
		const other = v.gateways.find((g) => !g.active)!.id;
		// The pairing with the first is kept, unused, while the other waits for Connect.
		expect((await post({ action: 'switch', id: other })).status).toBe(200);
		expect((await settings.read()).settings.device).toBeNull();
		v = await viewOf(await post({ action: 'switch', id: 'default' }));
		expect(v).toMatchObject({ state: 'joined', gateway: gw.origin });
		expect(v.gateways.find((g) => g.active)?.paired).toBe(true);
		expect(gw.pairings.size).toBe(0);
	});

	it('works with an older gateway that has no fleets', async () => {
		await paired();
		const v = (await (await get()).json()) as FleetView;
		expect(v).toMatchObject({ state: 'no-fleets', fleet: null, error: null });
	});

	it('asks the gateway again on Check now', async () => {
		gw.fleet = document;
		await paired();
		await get();
		const v = await viewOf(await post({ action: 'check' }));
		expect(v.state).toBe('joined');
		expect(gw.fleetRequests.length).toBeGreaterThanOrEqual(1);
	});

	it('leaves: the gateway forgets the ship, and its key and fleet go here', async () => {
		gw.fleet = document;
		await paired();
		await get();
		expect(await fleet.read()).not.toBeNull();
		const v = await viewOf(await post({ action: 'leave' }));
		expect(v.state).toBe('not-joined');
		expect(gw.unpaired).toEqual(['d-1']);
		expect(await settings.findKey()).toBeNull();
		expect(await fleet.read()).toBeNull();
		expect((await settings.read()).settings).toMatchObject({ enabled: false, started: false });
	});

	it('answers only on this machine: never a request that came through the cloud', async () => {
		await paired();
		expect((await get(RELAYED)).status).toBe(403);
		for (const body of [
			{ action: 'join' },
			{ action: 'add', name: 'Evil', gateway: 'https://evil.example' },
			{ action: 'switch', id: 'default' },
			{ action: 'cancel' },
			{ action: 'check' },
			{ action: 'leave' }
		]) {
			expect((await post(body, RELAYED)).status).toBe(403);
		}
		expect((await settings.read()).settings.device?.id).toBe('d-1');
		const relayedPage = new Request(`${ORIGIN}/settings/fleet`, { headers: RELAYED });
		expect(await fleetPage(relayedPage)).toEqual({ view: null, gateway: gw.origin });
	});

	it('refuses an unknown action', async () => {
		expect((await post({ action: 'sink' })).status).toBe(400);
	});
});
