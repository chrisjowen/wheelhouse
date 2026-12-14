// Ships sending events (docs/events.md, "Ships sending events"): each event a ship sends is checked on
// its own, lands once per id in the fleet's ships topic from its member's first mate, is caught up on
// with the rest of comms but kept out of the snapshot's topics, and folds into each member's current
// tasks on the people list. Only a ship connected to the fleet, for a member with fleet comms, sends.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { newKeyPair, publicKeyB64u } from '../src/connector/connector.js';
import { fleetComms, fleetCommsPost, fleetCommsSnapshot, fleetPeople, fleetShipEvents, fleetsCreate, fleetsJoin } from '../src/connector/fleets.js';
import type { PortalError } from '../src/connector/portal.js';
import { Bad, checkShipEvent, currentTasks, isLocal, ShipEventLimit } from '../src/comms/ship-events.js';
import { createGateway, type Gateway } from '../src/server.js';
import { acceptInvite, newFlow, type Flow } from './flow.js';
import { freePort, github, loopbackLookup } from './helpers.js';

const now = 1_800_000_000_000;
const task = { id: 'fy-ship-events', title: 'Emit ship events', project: 'wheelhouse-cloud' };
const pr = { url: 'https://github.com/example/wheelhouse-cloud/pull/93', repo: 'Example/wheelhouse-cloud', number: 93, title: 'feat: ship events' };

describe('checking one event', () => {
	it('takes each kind with its own fields, and marks a link to the member’s own computer', () => {
		expect(checkShipEvent({ id: 'evt-00001', kind: 'ship.task.dispatched', at: now - 1000, task }, now)).toEqual({ id: 'evt-00001', kind: 'ship.task.dispatched', at: now - 1000, body: { task } });
		expect(checkShipEvent({ id: 'evt-00002', kind: 'ship.task.step', task, step: 'Building', passage: ['Queued', 'Building', 'Landed'] }, now).body).toMatchObject({ step: 'Building', passage: ['Queued', 'Building', 'Landed'] });
		expect(checkShipEvent({ id: 'evt-00003', kind: 'ship.pr.raised', task, pr }, now).body.pr).toEqual({ ...pr, repo: 'example/wheelhouse-cloud' });
		expect(checkShipEvent({ id: 'evt-00004', kind: 'ship.pr.merged', task, pr: { ...pr, title: undefined } }, now).body.pr).not.toHaveProperty('title');
		expect(checkShipEvent({ id: 'evt-00005', kind: 'ship.preview.ready', task, item: { name: 'Members page', type: 'text/html', url: 'http://127.0.0.1:4387/members' } }, now).body.item).toEqual({
			name: 'Members page',
			type: 'text/html',
			url: 'http://127.0.0.1:4387/members',
			local: true
		});
		expect(checkShipEvent({ id: 'evt-00006', kind: 'ship.document.added', task, item: { name: 'Plan', type: 'text/markdown', url: 'https://docs.example.net/plan' } }, now).body.item).toMatchObject({ local: false });
		// Within the tolerance, the ship's own clock is taken as given, ahead or behind.
		expect(checkShipEvent({ id: 'evt-00009', kind: 'ship.task.dispatched', at: now + 30_000, task }, now).at).toBe(now + 30_000);
		expect(checkShipEvent({ id: 'evt-00010', kind: 'ship.task.dispatched', at: now - 30_000, task }, now).at).toBe(now - 30_000);
		// A time too far ahead, or too far behind, is now.
		expect(checkShipEvent({ id: 'evt-00007', kind: 'ship.task.dispatched', at: now + 3_600_000, task }, now).at).toBe(now);
		expect(checkShipEvent({ id: 'evt-00008', kind: 'ship.task.dispatched', at: now - 2 * 86_400_000, task }, now).at).toBe(now);
	});

	it('refuses an unknown kind, a missing field, a link that isn’t http(s), and a secret', () => {
		const bad = (e: Record<string, unknown>) => {
			try {
				checkShipEvent({ id: 'evt-00001', task, ...e }, now);
			} catch (err) {
				return (err as Bad).code;
			}
			return 'taken';
		};
		expect(bad({ kind: 'ship.task.exploded' })).toBe('bad_request');
		expect(bad({ kind: 'ship.task.step' })).toBe('bad_request');
		expect(bad({ kind: 'ship.pr.raised', pr: { ...pr, title: undefined } })).toBe('bad_request');
		expect(bad({ kind: 'ship.screenshot.added', item: { name: 'shot', type: 'image/png', url: 'file:///tmp/shot.png' } })).toBe('bad_request');
		expect(bad({ kind: 'ship.task.dispatched', id: 'short' })).toBe('bad_request');
		expect(bad({ kind: 'ship.task.dispatched', task: { ...task, title: 'token ghp_abcdefghijklmnopqrstuvwxyz0123456789' } })).toBe('looks_secret');
	});

	it('knows the member’s own computer by its host', () => {
		for (const h of ['localhost', 'app.localhost', '127.0.0.1', '127.1.2.3', '[::1]', '0.0.0.0']) expect(isLocal(h)).toBe(true);
		for (const h of ['example.net', '10.0.0.1', 'localhost.example.net']) expect(isLocal(h)).toBe(false);
	});

	it('limits each ship to its share in a window', () => {
		const limit = new ShipEventLimit(2, 1000);
		expect([limit.take('a', 0), limit.take('a', 1), limit.take('a', 2), limit.take('b', 2), limit.take('a', 1001)]).toEqual([true, true, false, true, true]);
	});
});

describe('current tasks', () => {
	it('folds the latest step, the PR and where it is, and the task’s items, latest activity first', () => {
		const ship = { id: 'm1', name: 'ada-mbp' };
		const ev = (kind: string, at: number, body: Record<string, unknown>, actor = 'ada') => ({ kind, at, actor_user: actor, body: { ship, task, ...body } });
		const other = { id: 'other', title: 'Another task' };
		const tasks = currentTasks([
			ev('ship.task.dispatched', 1, {}),
			ev('ship.task.step', 2, { step: 'Building', passage: ['Building', 'Pull request', 'Landed'] }),
			ev('ship.pr.raised', 3, { pr: { ...pr, repo: 'example/wheelhouse-cloud' } }),
			ev('ship.preview.ready', 4, { item: { name: 'Members', type: 'text/html', url: 'http://localhost:1/', local: true } }),
			ev('ship.task.dispatched', 5, { task: other }),
			ev('ship.task.step', 6, { step: 'Landed' }),
			ev('ship.pr.merged', 7, { pr: { url: pr.url, repo: 'example/wheelhouse-cloud', number: 93 } }),
			ev('ship.task.dispatched', 8, { task: other }, 'bea')
		]);
		expect(tasks.get('ada')!.map((t) => t.task.id)).toEqual(['fy-ship-events', 'other']);
		expect(tasks.get('ada')![0]).toMatchObject({
			step: 'Landed',
			passage: ['Building', 'Pull request', 'Landed'],
			pr: { number: 93, title: 'feat: ship events', state: 'merged' },
			items: [{ kind: 'preview', name: 'Members', local: true, at: 4 }],
			dispatchedAt: 1,
			at: 7,
			ship
		});
		expect(tasks.get('bea')).toHaveLength(1);
	});
});

describe('through the gateway', () => {
	let gw: Gateway;
	let origin: string;
	type Ship = Awaited<ReturnType<typeof ship>>;
	let annMac: Ship, beaMac: Ship, beaSpare: Ship, calMac: Ship;
	const userId = async (f: Flow) => (await gw.store.getUserByGithubId((await github()).users.get(f.login)!.id))!.id;
	async function ship(f: Flow, name: string) {
		const key = newKeyPair().privateKey;
		const device = await gw.store.addHostedDevice(await userId(f), name, publicKeyB64u(key), 'darwin-arm64', '0.53.0');
		return { device, gateway: origin, deviceId: device.id, privateKey: key, lookup: loopbackLookup };
	}
	const refusal = (p: Promise<unknown>) =>
		p.then(
			() => {
				throw new Error('expected a refusal');
			},
			(err: PortalError) => ({ status: err.status, code: err.code })
		);
	type Sent = { accepted: number; events: { id: string; outcome: string; cursor?: number; error?: string }[] };
	const send = async (s: Ship, events: Record<string, unknown>[]) => (await fleetShipEvents(s, 'harbor-vale', events)) as unknown as Sent;

	beforeAll(async () => {
		const port = await freePort();
		origin = `http://whc.test:${port}`;
		gw = await createGateway(loadConfig({ ...(await github()).env, WHC_PUBLIC_URL: origin, PORT: String(port), WHC_DOCKET: 'local' }), { localLookup: loopbackLookup });
		await gw.listen(port, '127.0.0.1');
		const people: Flow[] = [];
		for (const name of ['Ann', 'Bea', 'Cal']) {
			const f = newFlow(origin, loopbackLookup);
			const { token } = await gw.store.createInvite({ kind: 'signup', note: 'test' });
			await acceptInvite(f, `${origin}/invite/${token}`, name);
			people.push(f);
		}
		const [ann, bea, cal] = people as [Flow, Flow, Flow];
		annMac = await ship(ann, 'ann-mbp');
		beaMac = await ship(bea, 'bea-thinkpad');
		beaSpare = await ship(bea, 'bea-spare');
		calMac = await ship(cal, 'cal-air');
		await fleetsCreate(annMac, { kind: 'team', name: 'Harbor & Vale' });
		const home = (await gw.teams.store.bySlug('harbor-vale'))!;
		const { token } = await gw.teams.store.createInvite(home.id, { role: 'member', kind: 'link', address: '', createdBy: await userId(ann) });
		await fleetsJoin(beaMac, { invite: `${origin}/join/${token}` });
	}, 60_000);

	afterAll(async () => {
		await gw?.close();
	});

	it('lands each event once, from the member’s first mate, with the ship it came from', async () => {
		const before = (await fleetCommsSnapshot(beaMac, 'harbor-vale')) as unknown as { cursor: number };
		const sent = await send(beaMac, [
			{ id: 'bea-task-001', kind: 'ship.task.dispatched', task },
			{ id: 'bea-task-002', kind: 'ship.task.step', task, step: 'Pull request' },
			{ id: 'bea-task-003', kind: 'ship.pr.raised', task, pr },
			{ id: 'bea-task-004', kind: 'ship.task.step', task }
		]);
		expect(sent.accepted).toBe(3);
		expect(sent.events.map((e) => e.outcome)).toEqual(['accepted', 'accepted', 'accepted', 'refused']);
		expect((await send(beaMac, [{ id: 'bea-task-003', kind: 'ship.pr.raised', task, pr }])).events[0]).toMatchObject({ outcome: 'replay', cursor: sent.events[2]!.cursor });

		// Caught up on with the rest of comms, as ship.* events from Bea's first mate.
		const caught = (await fleetComms(annMac, 'harbor-vale', before.cursor)) as unknown as { events: { kind: string; actor: { mate: boolean }; body: Record<string, unknown> }[] };
		expect(caught.events.map((e) => e.kind)).toEqual(['ship.task.dispatched', 'ship.task.step', 'ship.pr.raised']);
		expect(caught.events[2]).toMatchObject({ actor: { mate: true }, body: { ship: { name: 'bea-thinkpad' }, task, pr: { repo: 'example/wheelhouse-cloud', number: 93 } } });

		// The snapshot keeps them apart, so a reader that knows nothing of them draws comms as before.
		const snap = (await fleetCommsSnapshot(annMac, 'harbor-vale')) as unknown as { topics: { kind: string }[]; events: { kind: string }[]; ships: { kind: string }[] };
		expect(snap.topics.map((t) => t.kind)).not.toContain('ships');
		expect(snap.events.some((e) => e.kind.startsWith('ship.'))).toBe(false);
		expect(snap.ships.map((e) => e.kind)).toEqual(['ship.task.dispatched', 'ship.task.step', 'ship.pr.raised']);

		// And the people list has Bea's current task.
		const people = (await fleetPeople(annMac, 'harbor-vale')) as unknown as { people: { name: string; current: Record<string, unknown>[] }[] };
		expect(people.people.find((p) => p.name === 'Bea')!.current).toEqual([
			expect.objectContaining({ task, step: 'Pull request', pr: expect.objectContaining({ number: 93, state: 'open' }), ship: expect.objectContaining({ name: 'bea-thinkpad' }) })
		]);
		expect(people.people.find((p) => p.name === 'Ann')!.current).toEqual([]);
	});

	it('keeps a ship event’s id out of the person’s chat clientId namespace, so the same raw id in both never collides', async () => {
		const shared = 'shared-id-0001';
		const posted = (await fleetCommsPost(beaMac, 'harbor-vale', { text: 'Morning crew', clientId: shared })) as unknown as { event: { cursor: number } };
		const sent = await send(beaMac, [{ id: shared, kind: 'ship.task.dispatched', task }]);
		expect(sent.events[0]).toMatchObject({ outcome: 'accepted' });
		expect(sent.events[0]!.cursor).not.toBe(posted.event.cursor);
		// Resending the same ship event id is still recognised as its own replay.
		expect((await send(beaMac, [{ id: shared, kind: 'ship.task.dispatched', task }])).events[0]).toMatchObject({ outcome: 'replay', cursor: sent.events[0]!.cursor });
	});

	it('takes them only from a ship connected to the fleet, for a member of it', async () => {
		const one = [{ id: 'nope-00001', kind: 'ship.task.dispatched', task }];
		expect(await refusal(fleetShipEvents(calMac, 'harbor-vale', one))).toEqual({ status: 404, code: 'not_found' });
		expect(await refusal(fleetShipEvents(beaSpare, 'harbor-vale', one))).toEqual({ status: 403, code: 'not_allowed' });
		expect(await refusal(fleetShipEvents(beaMac, 'harbor-vale', []))).toEqual({ status: 400, code: 'bad_request' });
	});
});
