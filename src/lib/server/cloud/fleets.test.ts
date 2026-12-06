import { createHash, createPublicKey, verify } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FleetSync } from './fleet';
import {
	CloudFleets,
	fleetsRequest,
	parseFleetMachines,
	parseFleetsList,
	parserFor
} from './fleets';
import { newDeviceKey, type DeviceKey } from './protocol';
import { CloudSettings } from './settings';

/** The captain's fleets through this Mac's pairing (protocol §6.14), from a stubbed gateway. */

const GW = 'http://127.0.0.1:47731';
const DEVICE = '0b0b0b0b-0000-4000-8000-000000000002';
const MACHINE = '0c0c0c0c-0000-4000-8000-000000000003';
const SCHEMA = 'fleetyard-fleets.v1';

let dir: string;
let settings: CloudSettings;
let key: DeviceKey;
let refreshed: number;
let seen: { method: string; url: string; headers: Record<string, string>; body: string }[];
let answer: { status: number; body: unknown };

/** What the gateway checks: the signature over the context, the ship, time, nonce, method, path and body. */
function signedRight(r: (typeof seen)[number]): boolean {
	const u = new URL(r.url);
	const sha = createHash('sha256').update(r.body).digest('base64url');
	const message = [
		'whc-fleets-v1',
		r.headers['X-WHC-Device'],
		r.headers['X-WHC-Ts'],
		r.headers['X-WHC-Nonce'],
		r.method,
		u.pathname + u.search,
		sha
	].join('\n');
	const pub = createPublicKey({
		key: Buffer.concat([
			Buffer.from('302a300506032b6570032100', 'hex'),
			Buffer.from(key.publicKey, 'base64url')
		]),
		format: 'der',
		type: 'spki'
	});
	return verify(null, Buffer.from(message), pub, Buffer.from(r.headers['X-WHC-Sig'], 'base64url'));
}

const stub: typeof fetch = async (input, init) => {
	seen.push({
		method: init?.method ?? 'GET',
		url: String(input),
		headers: init?.headers as Record<string, string>,
		body: init?.body ? Buffer.from(init.body as Uint8Array).toString('utf8') : ''
	});
	return new Response(JSON.stringify(answer.body), { status: answer.status });
};

async function paired() {
	await settings.setKey(key);
	await settings.update((s) => {
		s.enabled = true;
		s.gateway = GW;
		s.device = {
			id: DEVICE,
			name: 'sam-mbp',
			gateway: GW,
			publicKey: key.publicKey,
			user: 'Sam',
			pairedAt: new Date().toISOString(),
			pins: null,
			pinnedAt: null,
			pending: null,
			undelivered: []
		};
	});
}

const list = () => ({
	schema: SCHEMA,
	ship: { id: DEVICE, name: 'sam-mbp', kind: 'computer' },
	fleets: [
		{
			id: 'o-1',
			slug: 'larkspur',
			name: 'Larkspur Market',
			kind: 'company',
			role: 'member',
			thisShip: false,
			manage: 'https://fleetyard.io/fleets/larkspur'
		},
		{
			id: 'o-2',
			slug: 'sam',
			name: 'Sam Rivera',
			kind: 'personal',
			role: 'owner',
			thisShip: false
		},
		{ slug: '../etc', name: 'Not a fleet' }
	],
	waiting: [
		{
			id: 'i-1',
			fleet: { slug: 'harbor', name: 'Harbor & Vale' },
			role: 'member',
			inviter: 'Dev Kapoor',
			expiresAt: '2026-12-13T00:00:00.000Z'
		}
	],
	canCreate: { team: true, personal: false },
	console: 'javascript:alert(1)'
});

let fleets: CloudFleets;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-fleets-'));
	settings = new CloudSettings(path.join(dir, 'cloud'));
	const sync = new FleetSync(settings);
	refreshed = 0;
	sync.refresh = async () => {
		refreshed++;
		return null;
	};
	key = newDeviceKey();
	seen = [];
	answer = { status: 200, body: list() };
	fleets = new CloudFleets(settings, sync, { fetch: stub });
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('the fleets API through this Mac’s pairing', () => {
	it('signs each request with the device key, over its method, path and body', async () => {
		await paired();
		expect((await fleets.ask('GET', '/v1/fleets')).ok).toBe(true);
		answer = { status: 201, body: { fleet: { slug: 'tidewater', name: 'Tidewater' } } };
		const made = await fleets.ask('POST', '/v1/fleets', { kind: 'team', name: 'Tidewater' });
		expect(made).toMatchObject({ ok: true, value: { fleet: { slug: 'tidewater' }, invited: [] } });
		expect(seen.map((r) => [r.method, new URL(r.url).pathname])).toEqual([
			['GET', '/v1/fleets'],
			['POST', '/v1/fleets']
		]);
		expect(seen[1].body).toBe('{"kind":"team","name":"Tidewater"}');
		for (const r of seen) expect(signedRight(r), r.method).toBe(true);
		// A change moves which fleets this Mac is in: the fleet document is asked for again.
		expect(refreshed).toBe(1);
	});

	it('asks nothing but §6.14’s requests, and nothing before this Mac is connected', async () => {
		expect(await fleets.call('GET', '/v1/fleets')).toMatchObject({ ok: false, code: 'not_paired' });
		await paired();
		for (const [m, p] of [
			['GET', '/v1/portal'],
			['DELETE', '/v1/fleets'],
			['GET', '/v1/fleets/larkspur/machines/' + MACHINE + '/remove'],
			['POST', '/v1/fleets/larkspur/people'],
			['GET', '/v1/fleets/../people']
		])
			expect(await fleets.call(m, p), `${m} ${p}`).toMatchObject({ ok: false, status: 404 });
		expect(seen).toEqual([]);
		expect(fleetsRequest('POST', `/v1/fleets/larkspur/machines/${MACHINE}/remove`)).toBe(true);
	});

	it('passes on a refusal in the gateway’s words, with its Fleetyard page', async () => {
		await paired();
		answer = {
			status: 403,
			body: {
				error: 'not_yours',
				message: 'Only its owner removes a machine here.',
				manage: 'https://fleetyard.io/fleets/larkspur/firstmates'
			}
		};
		expect(await fleets.ask('POST', `/v1/fleets/larkspur/machines/${MACHINE}/remove`)).toEqual({
			ok: false,
			status: 403,
			code: 'not_yours',
			message: 'Only its owner removes a machine here.',
			manage: 'https://fleetyard.io/fleets/larkspur/firstmates'
		});
		expect(refreshed).toBe(0);
	});
});

describe('answers, checked and trimmed', () => {
	it('keeps the fleets, whether this Mac is in each, and the invites waiting', () => {
		const got = parseFleetsList(list())!;
		expect(got.fleets.map((f) => [f.slug, f.kind, f.thisShip])).toEqual([
			['larkspur', 'company', false],
			// A personal fleet has every machine of its owner's.
			['sam', 'personal', true]
		]);
		expect(got.waiting[0]).toEqual({
			id: 'i-1',
			fleet: { slug: 'harbor', name: 'Harbor & Vale' },
			role: 'member',
			inviter: 'Dev Kapoor',
			expiresAt: '2026-12-13T00:00:00.000Z'
		});
		expect(got.canCreate).toEqual({ team: true, personal: false });
		// Only http(s) addresses are linked.
		expect(got.console).toBeNull();
		expect(parseFleetsList({ ...list(), schema: 'other' })).toBeNull();
	});

	it('reads a machine’s status as words and a tone, never more', () => {
		const got = parseFleetMachines({
			fleet: { slug: 'larkspur', name: 'Larkspur Market', kind: 'company', role: 'member' },
			machines: [
				{
					id: MACHINE,
					ids: [MACHINE, 'not-an-id'],
					name: 'dev-mbp',
					kind: 'computer',
					firstmateLink: true,
					owner: { id: 'u-1', name: 'Dev Kapoor', login: 'dev-kapoor' },
					yours: false,
					thisShip: false,
					status: { word: 'Working', tone: 'work', tasks: 3, terminal: 'secret' },
					lastSeenAt: null,
					since: '2026-12-01T00:00:00.000Z'
				}
			],
			yoursOutside: []
		})!;
		expect(got.machines[0].ids).toEqual([MACHINE]);
		expect(got.machines[0].status).toEqual({ word: 'Working', tone: 'work', tasks: 3 });
		expect(parserFor('GET', '/v1/fleets/larkspur/people')).not.toBeNull();
		expect(parserFor('GET', '/v1/elsewhere')).toBeNull();
	});
});
