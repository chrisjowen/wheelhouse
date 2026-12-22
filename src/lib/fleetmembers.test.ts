import { describe, expect, it } from 'vitest';
import {
	handoffInvite,
	handoffLink,
	handoffResult,
	handoffReturn,
	crewChanges,
	crewGlance,
	crewHistory,
	crewOf,
	eventWho,
	inviteAddress,
	inviteProgress,
	memberRole,
	type CrewMember
} from './fleetmembers';
import type { FleetMachine, FleetMachines, FleetPeople } from './fleets';

const FLEET = {
	id: 'f-1',
	slug: 'larkspur',
	name: 'Larkspur Market',
	kind: 'company',
	role: 'owner'
} as const;

const person = (
	id: string,
	name: string,
	role: string,
	over: Partial<FleetPeople['people'][0]> = {}
) => ({
	id,
	name,
	login: name.split(' ')[0].toLowerCase(),
	role,
	joinedAt: '2026-12-01T00:00:00.000Z',
	online: false,
	machines: 1,
	tasks: 0,
	...over
});

const machine = (id: string, owner: string, over: Partial<FleetMachine> = {}): FleetMachine => ({
	id,
	ids: [id],
	name: `${owner}-mbp`,
	kind: 'computer',
	platform: null,
	agentVersion: '0.57.1',
	firstmateLink: true,
	owner: { id: owner, name: owner, login: null },
	yours: false,
	thisShip: false,
	status: { word: 'Offline', tone: 'off', tasks: null },
	lastSeenAt: '2026-12-10T00:00:00.000Z',
	since: '2026-12-02T00:00:00.000Z',
	...over
});

const people = (list: FleetPeople['people']): FleetPeople => ({
	fleet: FLEET,
	people: list,
	waiting: [],
	manage: 'https://fleetyard.io/fleets/larkspur/people'
});
const machines = (list: FleetMachine[]): FleetMachines => ({
	fleet: FLEET,
	machines: list,
	yoursOutside: [],
	manage: null
});

describe('the crew roster', () => {
	it('lists the captain first, then owners, managers and members by name, each with their ships', () => {
		const crew = crewOf(
			people([
				person('u-3', 'Tom Okafor', 'member'),
				person('u-2', 'Ana Sousa', 'member'),
				person('u-4', 'Priya Nair', 'admin'),
				person('u-1', 'Dev Kapoor', 'owner'),
				person('u-5', 'Zed Yates', 'member', { online: true, tasks: 3 })
			]),
			machines([
				machine('m-old', 'u-5', { lastSeenAt: '2026-12-01T00:00:00.000Z' }),
				machine('m-on', 'u-5', { status: { word: 'Working', tone: 'work', tasks: 3 } }),
				machine('m-dev', 'u-1'),
				machine('m-me', 'u-3', { yours: true })
			])
		);
		expect(crew.map((m) => m.name)).toEqual([
			'Tom Okafor',
			'Dev Kapoor',
			'Priya Nair',
			'Ana Sousa',
			'Zed Yates'
		]);
		expect(crew[0].you).toBe(true);
		// The online ship first.
		expect(crew[4].ships.map((s) => s.id)).toEqual(['m-on', 'm-old']);
		expect(crew[4].ships[0]).toMatchObject({ online: true, tasks: 3, version: '0.57.1' });
		expect(crewGlance(crew)).toEqual({ members: 5, shipsOnline: 1, ships: 4, tasks: 3 });
	});

	it('calls Fleetyard’s admin a Manager', () => {
		expect(['owner', 'admin', 'member', 'billing'].map(memberRole)).toEqual([
			'Owner',
			'Manager',
			'Member',
			'Billing'
		]);
	});
});

describe('from their ships', () => {
	const crew = (
		over: { online?: boolean; tasks?: number | null; version?: string; ships?: number } = {}
	) =>
		crewOf(
			people([person('u-1', 'Priya Nair', 'member', { online: !!over.online })]),
			machines(
				Array.from({ length: over.ships ?? 1 }, (_, i) =>
					machine(i ? `m-${i}` : 'm-0', 'u-1', {
						name: i ? `priya-${i}` : 'priya-air',
						agentVersion: over.version ?? '0.57.1',
						status: over.online
							? { word: 'Working', tone: 'work', tasks: over.tasks ?? 0 }
							: { word: 'Offline', tone: 'off', tasks: over.tasks ?? null }
					})
				)
			)
		);

	it('starts with who joined the fleet and when each ship joined, newest first', () => {
		const got = crewHistory(crew());
		expect(got.map((e) => [e.kind, eventWho(e), e.ship, e.says])).toEqual([
			['ship-joined', 'Priya’s ship', 'priya-air', 'joined the fleet'],
			['joined', 'Priya Nair', null, 'joined the fleet']
		]);
	});

	it('tells a ship coming online, its tasks moving and an update, once each', () => {
		const at = '2026-12-11T10:00:00.000Z';
		const before = crew();
		const after = crew({ online: true, tasks: 2, version: '0.58.0' });
		expect(crewChanges(before, after, at).map((e) => [e.kind, e.ship, e.says])).toEqual([
			['online', 'priya-air', 'came online'],
			['updated', 'priya-air', 'updated to Wheelhouse 0.58.0']
		]);
		const later = crew({ online: true, tasks: 3, version: '0.58.0' });
		expect(crewChanges(after, later, at).map((e) => e.says)).toEqual([
			'has 3 tasks moving (was 2)'
		]);
		expect(crewChanges(later, later, at)).toEqual([]);
		expect(crewChanges(later, crew({ version: '0.58.0' }), at).map((e) => e.says)).toEqual([
			'went offline'
		]);
	});

	it('tells ships and people joining and leaving the fleet', () => {
		const at = '2026-12-11T10:00:00.000Z';
		const one = crew();
		const two = crew({ ships: 2 });
		expect(crewChanges(one, two, at).map((e) => [e.kind, e.ship])).toEqual([
			['ship-joined', 'priya-1']
		]);
		expect(crewChanges(two, one, at).map((e) => [e.kind, e.ship])).toEqual([
			['ship-left', 'priya-1']
		]);
		expect(crewChanges([], one, at).map((e) => [e.kind, eventWho(e)])).toEqual([
			['joined', 'Priya Nair']
		]);
		expect(crewChanges(one, [], at).map((e) => [e.kind, eventWho(e)])).toEqual([
			['left', 'Priya Nair']
		]);
	});
});

describe('an invite’s address', () => {
	const crew: CrewMember[] = crewOf(people([person('u-1', 'Priya Nair', 'member')]), null);
	const waiting = [{ address: 'sam@rivera.test' }, { address: 'octo' }, { address: null }];

	it('takes an email or an @login', () => {
		expect(inviteAddress(' ana@larkspur.test ', crew, waiting)).toEqual({
			ok: true,
			kind: 'email',
			address: 'ana@larkspur.test'
		});
		expect(inviteAddress('@tom-okafor', crew, waiting)).toEqual({
			ok: true,
			kind: 'github',
			address: '@tom-okafor'
		});
	});

	it('refuses anything else, someone in the fleet, and an invite already waiting', () => {
		expect(inviteAddress('', crew, waiting).ok).toBe(false);
		expect(inviteAddress('tom', crew, waiting)).toMatchObject({
			ok: false,
			why: expect.stringContaining('starts with @')
		});
		expect(inviteAddress('@-bad', crew, waiting).ok).toBe(false);
		expect(inviteAddress('@Priya', crew, waiting)).toMatchObject({
			ok: false,
			why: '@Priya is in the fleet already.'
		});
		expect(inviteAddress('SAM@rivera.test', crew, waiting)).toMatchObject({
			ok: false,
			why: expect.stringContaining('waiting already')
		});
		expect(inviteAddress('@octo', crew, waiting)).toMatchObject({
			ok: false,
			why: expect.stringContaining('waiting already')
		});
	});
});

describe('Fleetyard hand-off links', () => {
	const here = new URL('http://127.0.0.1:4310/fleet');

	it('opens Fleetyard’s confirm page for the change, coming back to Members', () => {
		const back = handoffReturn(here, 'lark spur');
		expect(back).toBe('http://127.0.0.1:4310/fleet?fleet=lark%20spur');
		expect(
			handoffLink(
				'https://fleetyard.io/',
				'larkspur',
				{ action: 'invite', address: 'sam@x.test', role: 'member' },
				back
			)
		).toBe(
			`https://fleetyard.io/fleets/larkspur/confirm/invite?address=sam%40x.test&return=${encodeURIComponent(back!)}`
		);
		expect(
			handoffLink(
				'https://fleetyard.io',
				'larkspur',
				{ action: 'role', person: 'u-2', role: 'manager' },
				null
			)
		).toBe('https://fleetyard.io/fleets/larkspur/confirm/role?person=u-2&role=manager');
	});

	it('comes back only to this computer', () => {
		expect(handoffReturn(new URL('http://localhost:4310/'), 'f')).not.toBeNull();
		expect(handoffReturn(new URL('http://[::1]:4310/'), 'f')).not.toBeNull();
		expect(handoffReturn(new URL('https://mac.tail1234.ts.net/'), 'f')).toBeNull();
	});

	it('says what Fleetyard did', () => {
		const said = (q: string) => handoffResult(new URLSearchParams(q));
		expect(said('fleetyard=done&action=remove')).toBe('Removed from the fleet.');
		expect(said('fleetyard=cancelled')).toContain('nothing changed');
		expect(said('fleetyard=done&action=toString')).toBe('Done on Fleetyard.');
		expect(said('fleet=larkspur')).toBeNull();
	});
});

describe('an invite on its way', () => {
	const GW = 'https://fleetyard.io';
	const back = (q: string) => handoffInvite(new URLSearchParams(q), GW);
	const done = 'fleetyard=done&action=invite';

	it('reads the invite and its welcome link from the way back', () => {
		expect(back(`${done}&invite=inv_7Hq2-x&welcome=${GW}/welcome/inv_7Hq2-x`)).toEqual({
			invite: 'inv_7Hq2-x',
			welcome: `${GW}/welcome/inv_7Hq2-x`
		});
		// Without the gateway known, any http(s) origin will do.
		expect(
			handoffInvite(
				new URLSearchParams(`${done}&invite=abcd&welcome=http://127.0.0.1:4472/welcome/abcd`)
			)?.welcome
		).toBe('http://127.0.0.1:4472/welcome/abcd');
	});

	it.each([
		['no invite', `${done}&welcome=${GW}/welcome/abcd`],
		['a short id', `${done}&invite=abc&welcome=${GW}/welcome/abc`],
		['an id with odd characters', `${done}&invite=ab%2Fcd&welcome=${GW}/welcome/ab%2Fcd`],
		['a link for another invite', `${done}&invite=abcd&welcome=${GW}/welcome/wxyz`],
		['a link to another page', `${done}&invite=abcd&welcome=${GW}/welcome/abcd/more`],
		['a link elsewhere', `${done}&invite=abcd&welcome=https://evil.test/welcome/abcd`],
		['not http', `${done}&invite=abcd&welcome=javascript:alert(1)//welcome/abcd`],
		['a user in the link', `${done}&invite=abcd&welcome=https://x@fleetyard.io/welcome/abcd`],
		['another action', `fleetyard=done&action=cancel&invite=abcd&welcome=${GW}/welcome/abcd`],
		['a cancelled invite', `fleetyard=cancelled&invite=abcd&welcome=${GW}/welcome/abcd`]
	])('ignores %s', (_why, q) => {
		expect(back(q)).toBeNull();
	});

	const at = (waiting: string[], list: FleetPeople['people']): FleetPeople => ({
		...people(list),
		waiting: waiting.map((id) => ({
			id,
			kind: 'person',
			address: null,
			role: 'member',
			createdAt: null,
			expiresAt: null
		}))
	});

	it('follows a GitHub invite: joined once they are in the fleet, aboard once a ship is online', () => {
		const sam = (over = {}) => person('u-9', 'Sam Rivera', 'member', { login: 'SamR', ...over });
		expect(inviteProgress(at(['i-1'], []), 'i-1', '@samr')).toEqual({
			joined: false,
			connected: false,
			who: null,
			known: true
		});
		// Gone from the waiting ones but not in the fleet (cancelled, say): not joined.
		expect(inviteProgress(at([], []), 'i-1', '@samr').joined).toBe(false);
		expect(inviteProgress(at([], [sam({ machines: 0 })]), 'i-1', '@samr')).toEqual({
			joined: true,
			connected: false,
			who: 'Sam Rivera',
			known: true
		});
		expect(inviteProgress(at([], [sam({ online: false })]), 'i-1', 'samr').connected).toBe(false);
		expect(inviteProgress(at([], [sam({ online: true })]), 'i-1', '@samr').connected).toBe(true);
	});

	it('follows an email invite as far as it can: joined once it stops waiting', () => {
		const sam = person('u-9', 'Sam Rivera', 'member', { online: true });
		expect(inviteProgress(at(['i-1'], [sam]), 'i-1', 'sam@rivera.test').joined).toBe(false);
		expect(inviteProgress(at([], [sam]), 'i-1', 'sam@rivera.test')).toEqual({
			joined: true,
			connected: false,
			who: null,
			known: false
		});
		// An invite never seen waiting can't be matched either.
		expect(inviteProgress(at([], [sam]), 'i-1', null).known).toBe(false);
	});
});
