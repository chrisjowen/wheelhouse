import { describe, expect, it } from 'vitest';
import type { PanelIntegrations } from '@infinitary/contracts';
import { call, FLEETYARD, listFleets, readFleet } from '../infinitary/fleet-panel/fleet';

/**
 * The Infinitary Fleet panel's data layer, against the fleet MCP server's answers as a gateway
 * gives them (its tools' JSON text), through a stand-in for Infinitary's `integrations`.
 */

const DANA = 'u-dana';
const CHRIS = 'u-chris';
const T0 = 1_797_000_000_000;

const answers: Record<string, unknown> = {
	fleet_list: {
		fleets: [{ slug: 'acme-shipyard', name: 'Acme Shipyard', kind: 'company', role: 'owner' }],
		allowed: 'all'
	},
	fleet_feed: {
		fleet: 'acme-shipyard',
		cursor: 3,
		events: [
			{
				cursor: 1,
				topic: 'rv1',
				kind: 'review.requested',
				at: T0,
				actor: { id: CHRIS, name: 'Chris', login: 'chris-acme', mate: false },
				body: { url: 'https://github.com/acme/api/pull/214', repo: 'acme/api', number: 214 }
			},
			{
				cursor: 2,
				topic: 'ships',
				kind: 'ship.task.waiting',
				at: T0 + 1,
				actor: { id: CHRIS, name: 'Chris', login: 'chris-acme', mate: true },
				body: {
					ship: { id: 'g1', name: 'Infinitary' },
					task: { id: 'ACM-31', title: 'Retry card payments', project: 'ACM' },
					waiting: { on: 'dana-acme', why: 'Which retry limit?' }
				}
			},
			{ cursor: 3, topic: 'room', kind: 'post', at: T0 + 2, actor: null, body: {}, hidden: true }
		],
		topics: [
			{
				id: 'rv1',
				kind: 'review',
				title: 'rate limits',
				state: 'open',
				pr: { url: 'https://github.com/acme/api/pull/214' }
			}
		]
	},
	fleet_people: {
		fleet: {
			id: 'f1',
			slug: 'acme-shipyard',
			name: 'Acme Shipyard',
			kind: 'company',
			role: 'owner'
		},
		me: DANA,
		people: [
			{
				id: DANA,
				name: 'Dana',
				login: 'dana-acme',
				role: 'owner',
				online: false,
				machines: 0,
				current: []
			},
			{
				id: CHRIS,
				name: 'Chris',
				login: 'chris-acme',
				role: 'member',
				online: true,
				machines: 1,
				current: [
					{
						task: { id: 'ACM-31', title: 'Retry card payments' },
						ship: { id: 'g1', name: 'Infinitary' },
						step: 'Building'
					}
				]
			}
		]
	},
	fleet_notifications: {
		fleet: 'acme-shipyard',
		seq: 4,
		notifications: [
			{
				id: 'ntf_aaaaaaaaaaaa',
				kind: 'question',
				title: 'Chris asks you a question',
				source: { member: { id: CHRIS, name: 'Chris', login: 'chris-acme' }, via: 'manual' },
				about: {},
				at: T0,
				state: 'open'
			}
		]
	},
	reviews_waiting: {
		fleet: 'acme-shipyard',
		reviews: [
			{
				topic: 'rv1',
				notification: null,
				pr: {
					url: 'https://github.com/acme/api/pull/214',
					repo: 'acme/api',
					number: 214,
					title: 'rate limits'
				},
				by: 'Chris',
				via: 'asked the fleet',
				add: 212,
				del: 18,
				files: 7,
				at: T0,
				handed: false
			}
		]
	}
};

function integrations(answer = (action: string) => ({ text: JSON.stringify(answers[action]) })) {
	const calls: { name: string; action: string; input: unknown }[] = [];
	const i: PanelIntegrations = {
		list: async () => [],
		show: async () => ({}),
		call: async (name, action, input) => {
			calls.push({ name, action, input });
			return answer(action);
		},
		on: () => () => {}
	};
	return { i, calls };
}

describe('the Fleet panel, through the fleet MCP server', () => {
	it('lists the fleets the person allowed', async () => {
		const { i, calls } = integrations();
		const got = await listFleets(i);
		expect(got).toEqual({
			ok: true,
			value: [{ slug: 'acme-shipyard', name: 'Acme Shipyard', kind: 'company', role: 'owner' }]
		});
		expect(calls[0]).toMatchObject({ name: FLEETYARD, action: 'fleet_list' });
	});

	it('reads the fleet in one go, in words the views draw', async () => {
		const { i, calls } = integrations();
		const got = await readFleet(i, 'acme-shipyard');
		if (!got.ok) throw new Error(got.message);
		const s = got.value;
		expect(calls.map((c) => c.action).sort()).toEqual([
			'fleet_feed',
			'fleet_notifications',
			'fleet_people',
			'reviews_waiting'
		]);
		expect(calls.every((c) => (c.input as { fleet: string }).fleet === 'acme-shipyard')).toBe(true);
		expect(s.fleet).toEqual({ slug: 'acme-shipyard', name: 'Acme Shipyard' });
		expect(s.me).toEqual({ id: DANA, name: 'Dana', login: 'dana-acme' });
		expect(s.feed.map((e) => e.text)).toEqual([
			'Chris asked the fleet to review acme/api #214',
			'Retry card payments is waiting on you: Which retry limit?'
		]);
		expect(s.feed[1]).toMatchObject({ forYou: true, ship: 'Infinitary' });
		expect(s.people.find((p) => p.id === CHRIS)?.current[0]).toMatchObject({
			infinitary: true,
			step: 'Building'
		});
		expect(s.people.find((p) => p.id === DANA)?.you).toBe(true);
		expect(s.notifications.open.map((n) => n.from)).toEqual(['Chris']);
		expect(s.reviews).toMatchObject([{ topic: 'rv1', add: 212, pr: { number: 214 } }]);
		expect(s.problems).toEqual([]);
	});

	it('tells a connection not added, one signed out and one waiting on a card apart', async () => {
		const as = (text: string) => integrations(() => ({ text, refused: 'refused' as const })).i;
		expect(
			await call(as('No connection called Fleetyard.'), FLEETYARD, 'fleet_list')
		).toMatchObject({
			ok: false,
			missing: true
		});
		expect(
			await call(
				as('Fleetyard needs a sign-in again: sign in again in Settings.'),
				FLEETYARD,
				'fleet_list'
			)
		).toMatchObject({ ok: false, signIn: true, waiting: false });
		expect(
			await call(as('This waits on your approval card.'), FLEETYARD, 'fleet_list')
		).toMatchObject({ ok: false, waiting: true, signIn: false });
	});
});
