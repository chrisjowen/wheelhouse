import { describe, expect, it } from 'vitest';
import { NO_FLEET, chooseFleet, teamFleetsOf, type FleetEntry, type FleetsList } from './fleets';

const entry = (slug: string, over: Partial<FleetEntry> = {}): FleetEntry => ({
	id: `id-${slug}`,
	slug,
	name: slug,
	kind: 'company',
	role: 'member',
	thisShip: true,
	manage: null,
	...over
});

const list = (fleets: FleetEntry[]): FleetsList => ({
	ship: { id: 's1', name: 'dev-mbp', kind: 'computer' },
	fleets,
	waiting: [],
	canCreate: { team: true, personal: true },
	console: null
});

describe('the fleets Wheelhouse shows', () => {
	it('has no personal fleet: team fleets only, and never offers Just me', () => {
		const got = teamFleetsOf(
			list([
				entry('user_dev', { kind: 'personal', name: 'Dev Kapoor' }),
				entry('core'),
				entry('larkspur')
			])
		);
		expect(got.fleets.map((f) => f.slug)).toEqual(['core', 'larkspur']);
		expect(got.canCreate).toEqual({ team: true, personal: false });
	});
});

describe('the fleet selected', () => {
	const fleets = [entry('core', { thisShip: false }), entry('larkspur')];

	it('is the one the captain chose while they are still in it', () => {
		expect(chooseFleet(fleets, 'core')?.slug).toBe('core');
	});

	it('is none when the captain chose none, whatever this Mac is in', () => {
		expect(NO_FLEET).not.toMatch(/^[a-z0-9]/);
		expect(chooseFleet(fleets, NO_FLEET, 'larkspur')).toBeNull();
	});

	it('before any choice, or after leaving the one chosen: the fleet document’s, else one this Mac is in', () => {
		expect(chooseFleet(fleets, null, 'core')?.slug).toBe('core');
		expect(chooseFleet(fleets, 'gone')?.slug).toBe('larkspur');
		expect(chooseFleet([], null)).toBeNull();
	});

	it('is never a personal fleet the fleet document names, once it is filtered out', () => {
		const shown = teamFleetsOf(list([entry('user_dev', { kind: 'personal' }), entry('larkspur')]));
		expect(chooseFleet(shown.fleets, null, 'user_dev')?.slug).toBe('larkspur');
	});
});
