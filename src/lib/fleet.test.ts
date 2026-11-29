import { describe, expect, it } from 'vitest';
import { DEFAULT_GATEWAY } from './cloud';
import { fleetKnowledgeCard, switchedOff, type FleetView } from './fleet';

const base: FleetView = {
	schema: 'wheelhouse-fleet.v1',
	state: 'joined',
	gateway: DEFAULT_GATEWAY,
	fleetyard: true,
	ship: { name: 'priya-mbp', fingerprint: 'ABCD', pairedAt: '' },
	fleet: {
		name: 'Larkspur Market',
		slug: 'larkspur',
		kind: 'company',
		plan: 'Team',
		role: 'member',
		person: 'Priya',
		teams: []
	},
	features: [
		{
			key: 'remotes',
			label: 'Reach this ship from anywhere',
			on: true,
			reason: null,
			note: null,
			why: null
		}
	],
	checkedAt: null,
	error: null,
	gateways: [],
	pairing: null,
	viaRelay: false
};
const remotesOff: FleetView = {
	...base,
	features: [
		{
			key: 'remotes',
			label: 'Reach this ship from anywhere',
			on: false,
			reason: 'off_by_org',
			note: 'Switched off for Larkspur Market by Tom Okafor.',
			why: 'Only from the office network for now.'
		}
	]
};

describe('what the fleet switched off', () => {
	it('says what is switched off, with who and why', () => {
		const off = switchedOff(remotesOff, 'remotes');
		expect(off?.reason).toBe('off_by_org');
		expect(off?.why).toBe('Only from the office network for now.');
	});

	it('shows the Knowledge card only when the fleet has the dev portal', () => {
		const knowledge = (on: boolean, kind: 'company' | 'personal' = 'company'): FleetView => ({
			...base,
			fleet: { ...base.fleet!, kind },
			features: [
				...base.features,
				{
					key: 'knowledge',
					label: 'Team knowledge and dev portal',
					on,
					reason: on ? null : 'off_by_org',
					note: on ? null : 'Switched off for Larkspur Market by Tom Okafor.',
					why: on ? null : 'Read it on Fleetyard for now.'
				}
			]
		});
		expect(fleetKnowledgeCard(knowledge(true))).toMatchObject({
			href: '/fleet/knowledge',
			label: 'Knowledge',
			off: null
		});
		expect(fleetKnowledgeCard(knowledge(false))?.off?.why).toBe('Read it on Fleetyard for now.');
		// A fleet of one shows the card only when the dev portal is enabled for it.
		expect(fleetKnowledgeCard(knowledge(false, 'personal'))).toBeNull();
		// No fleet document with it (not joined, or a gateway without it): no card.
		expect(fleetKnowledgeCard(base)).toBeNull();
		expect(fleetKnowledgeCard({ ...knowledge(true), state: 'unknown' })).toBeNull();
	});

	it('says nothing is switched off without a fleet document to say so', () => {
		expect(switchedOff(base, 'remotes')).toBeNull();
		expect(switchedOff({ ...remotesOff, state: 'unknown' }, 'remotes')).toBeNull();
		expect(switchedOff(null, 'remotes')).toBeNull();
		expect(switchedOff(remotesOff, 'knowledge')).toBeNull();
	});
});
