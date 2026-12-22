import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FleetNotify, PreviewHub } from './notifications';
import { NotifyRules, type NotifyRulesDeps } from './notify-rules';
import type { OutgoingShipEvent } from '../../shipevents';

let dir: string;
const NOW = 1_797_000_000_000;

beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-notify-'));
});
afterEach(async () => {
	// A send asks Fleetyard again in the background, which may still be writing.
	await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
});

function setup(
	fleets: Awaited<ReturnType<NotifyRulesDeps['fleets']>> = {
		ok: true,
		fleets: [{ slug: 'preview-fleet', name: 'Preview fleet' }]
	}
) {
	const hub = new PreviewHub(path.join(dir, 'hub.json'), () => NOW);
	const notify = new FleetNotify(path.join(dir, 'notifications.json'), {
		call: hub.call,
		fleets: () => hub.fleets(),
		asks: () => rules.asks(),
		now: () => NOW
	});
	const rules: NotifyRules = new NotifyRules(path.join(dir, 'rules.json'), {
		send: (fleet, out) => notify.send(fleet, out),
		fleets: async () => fleets,
		now: () => NOW
	});
	return { hub, notify, rules };
}

describe('FleetNotify', () => {
	it('reads every notification, then only what changed', async () => {
		const { hub, notify } = setup();
		await notify.sync();
		const first = await notify.view();
		expect(first.notifications.length).toBe(8);
		expect(first.fleets).toEqual([{ slug: 'preview-fleet', name: 'Preview fleet' }]);
		await hub.sample('alert');
		await notify.sync();
		expect((await notify.view()).notifications.length).toBe(9);
	});

	it('dismisses, brings back and clears, as Fleetyard keeps them', async () => {
		const { notify } = setup();
		await notify.sync();
		const [one] = (await notify.view()).notifications;
		expect((await notify.setState('preview-fleet', one.id, 'dismissed')).ok).toBe(true);
		expect((await notify.view()).notifications.find((n) => n.id === one.id)?.state).toBe(
			'dismissed'
		);
		await notify.setState('preview-fleet', one.id, 'open');
		const cleared = await notify.clear('preview-fleet', 1000);
		expect(cleared).toMatchObject({ ok: true, value: { cleared: 8 } });
		await notify.sync();
		expect((await notify.view()).notifications.every((n) => n.state === 'dismissed')).toBe(true);
	});

	it('records Hand to Firstmate with the task Firstmate started', async () => {
		const { notify } = setup();
		await notify.sync();
		const [one] = (await notify.view()).notifications;
		const got = await notify.setState('preview-fleet', one.id, 'handed_to_firstmate', {
			id: 't-review',
			title: 'Review it'
		});
		expect(got.ok && got.value).toMatchObject({
			state: 'handed_to_firstmate',
			task: { id: 't-review' }
		});
	});

	it('keeps a Dismiss Fleetyard could not hear, and sends it again once it can', async () => {
		const hub = new PreviewHub(path.join(dir, 'hub.json'), () => NOW);
		let down = false;
		const deps = {
			call: (async (method, p, body) =>
				down && method === 'POST'
					? {
							ok: false,
							status: 0,
							code: null,
							message: 'Fleetyard could not be reached. Try again in a minute.',
							manage: null
						}
					: hub.call(method, p, body)) as typeof hub.call,
			fleets: () => hub.fleets(),
			now: () => NOW
		};
		const file = path.join(dir, 'notifications.json');
		const notify = new FleetNotify(file, deps);
		await notify.sync();
		const verdict = (await notify.view()).notifications.find((n) => n.kind === 'verdict')!;
		const stateOf = async (n: FleetNotify) =>
			(await n.view()).notifications.find((x) => x.id === verdict.id)?.state;

		down = true;
		expect((await notify.setState('preview-fleet', verdict.id, 'dismissed')).ok).toBe(true);
		await notify.sync();
		expect(await stateOf(notify)).toBe('dismissed');
		// Wheelhouse restarted meanwhile: still dismissed.
		const again = new FleetNotify(file, deps);
		await again.sync();
		expect(await stateOf(again)).toBe('dismissed');

		// Fleetyard reached again: the next sync tells it, and it keeps it dismissed too.
		down = false;
		await again.sync();
		const fresh = new FleetNotify(path.join(dir, 'fresh.json'), deps);
		await fresh.sync();
		expect(await stateOf(fresh)).toBe('dismissed');
	});

	it('puts the card back when Fleetyard refuses the change', async () => {
		const hub = new PreviewHub(path.join(dir, 'hub.json'), () => NOW);
		const notify = new FleetNotify(path.join(dir, 'notifications.json'), {
			call: (async (method, p, body) =>
				method === 'POST'
					? { ok: false, status: 403, code: 'not_yours', message: 'Not yours.', manage: null }
					: hub.call(method, p, body)) as typeof hub.call,
			fleets: () => hub.fleets(),
			now: () => NOW
		});
		await notify.sync();
		const [one] = (await notify.view()).notifications;
		expect(await notify.setState('preview-fleet', one.id, 'dismissed')).toMatchObject({
			ok: false,
			status: 403
		});
		expect((await notify.view()).notifications.find((n) => n.id === one.id)?.state).toBe('open');
	});

	it('says nothing is wrong when the gateway has no notifications yet', async () => {
		const notify = new FleetNotify(path.join(dir, 'n.json'), {
			call: async () => ({
				ok: false,
				status: 404,
				code: null,
				message: 'Not found',
				manage: null
			}),
			fleets: async () => ({ ok: true, fleets: [{ slug: 'acme', name: 'Acme' }] })
		});
		await notify.sync();
		expect(await notify.view()).toMatchObject({ on: true, problem: null, notifications: [] });
	});
});

describe('NotifyRules', () => {
	const raised: OutgoingShipEvent = {
		id: 'wh_raised_1',
		kind: 'ship.pr.raised',
		at: NOW,
		task: { id: 't1', title: 'Share links', project: 'tidepool' },
		pr: { url: 'https://github.com/example/tidepool/pull/41', repo: 'example/tidepool', number: 41 }
	};

	it('asks first by default, and sends on Send', async () => {
		const { rules, hub } = setup();
		await rules.take([raised]);
		const [ask] = await rules.asks();
		expect(ask).toMatchObject({ fleet: 'preview-fleet', on: 'ship.pr.raised', rule: null });
		expect((await rules.answer(ask.id, 'send')).ok).toBe(true);
		expect(await rules.asks()).toEqual([]);
		const sent = (await rules.view()).sent;
		expect(sent[0]).toMatchObject({
			via: 'default',
			kind: 'review',
			fleet: 'preview-fleet',
			fleetName: 'Preview fleet',
			error: null
		});
		expect(
			(
				(await hub.call('GET', '/v1/fleets/preview-fleet/notifications/sent')) as {
					ok: true;
					value: { sent: unknown[] };
				}
			).value.sent.length
		).toBe(1);
	});

	it('sends at once under an automatic rule, and counts it', async () => {
		const { rules } = setup();
		await rules.put({
			on: 'ship.pr.raised',
			projects: ['tidepool'],
			to: 'fleet',
			as: 'review',
			send: 'auto'
		});
		await rules.take([raised]);
		expect(await rules.asks()).toEqual([]);
		const v = await rules.view();
		expect(v.rules[0].fired).toBe(1);
		expect(v.sent[0]).toMatchObject({ via: 'rule' });
	});

	it('Always makes the default send at once; Never switches it off', async () => {
		const { rules } = setup();
		await rules.take([raised]);
		await rules.answer((await rules.asks())[0].id, 'always');
		expect((await rules.view()).defaults['ship.pr.raised'].send).toBe('auto');
		await rules.take([{ ...raised, id: 'wh_raised_2', kind: 'ship.preview.ready' }]);
		await rules.answer((await rules.asks())[0].id, 'never');
		expect((await rules.view()).defaults['ship.preview.ready'].send).toBe('off');
	});

	it('sends a passage step’s Notify the fleet at once', async () => {
		const { rules } = setup();
		const step: OutgoingShipEvent = {
			...raised,
			id: 'wh_step_1',
			kind: 'ship.task.step',
			step: 'Landed'
		};
		await rules.take([step], new Map([['t1/Landed', { to: { fleet: true }, as: 'fyi' }]]));
		expect((await rules.view()).sent[0]).toMatchObject({
			via: 'passage',
			kind: 'fyi',
			title: 'Share links reached Landed'
		});
	});

	it('sends once, to the one fleet it is given', async () => {
		const { rules } = setup();
		await rules.put({ on: 'ship.pr.raised', to: 'fleet', as: 'fyi', send: 'auto' });
		await rules.take([raised]);
		const v = await rules.view();
		expect(v.sent).toHaveLength(1);
		expect(v.sent[0]).toMatchObject({ fleet: 'preview-fleet', fleetName: 'Preview fleet' });
		expect(v.held).toBeNull();
	});

	it('sends nothing and records no failure while the fleet can’t take them, and says why once', async () => {
		const why = 'This gateway doesn’t take fleet notifications yet.';
		const { rules } = setup({ ok: false, why });
		await rules.put({ on: 'ship.pr.raised', to: 'fleet', as: 'fyi', send: 'auto' });
		await rules.take([raised]);
		await rules.take([{ ...raised, id: 'wh_raised_2' }]);
		const v = await rules.view();
		expect(v.sent).toEqual([]);
		expect(await rules.asks()).toEqual([]);
		expect(v.held).toBe(why);
	});

	it('neither sends nor asks when there is no current fleet', async () => {
		const { rules } = setup({ ok: true, fleets: [] });
		await rules.take([raised]);
		expect(await rules.asks()).toEqual([]);
		expect((await rules.view()).sent).toEqual([]);
	});
});
