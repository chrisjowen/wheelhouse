import { describe, expect, it } from 'vitest';
import { DEFAULT_GATEWAY } from './cloud';
import { switchedOff, type FleetView } from './fleet';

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

	it('says nothing is switched off without a fleet document to say so', () => {
		expect(switchedOff(base, 'remotes')).toBeNull();
		expect(switchedOff({ ...remotesOff, state: 'unknown' }, 'remotes')).toBeNull();
		expect(switchedOff(null, 'remotes')).toBeNull();
		expect(switchedOff(remotesOff, 'knowledge')).toBeNull();
	});
});
