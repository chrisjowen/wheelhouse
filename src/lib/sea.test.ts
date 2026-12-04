import { describe, expect, it } from 'vitest';
import { question, taskSummary } from '../../tests/helpers/task-summary';
import {
	FLAGSHIP,
	calling,
	depthScale,
	liveryOf,
	ringsFor,
	shipGrid,
	shipOf,
	shipPaths,
	shipsOf,
	stations
} from './sea';

const call = (id: string) => question(id);

describe('the fleet at sea', () => {
	it('puts every task in play to sea, and none that has sailed home', () => {
		expect(shipOf(taskSummary('done', 'landed'))).toBeNull();
		expect(shipOf(taskSummary('dropped', 'closed'))).toBeNull();
		expect(shipOf(taskSummary('w', 'working', { busy: true }))).toMatchObject({
			berth: 'under-way',
			pose: 'working',
			flag: null
		});
		expect(shipOf(taskSummary('q', 'queued'))).toMatchObject({ berth: 'queued', pose: 'idle' });
	});

	it('brings in what waits on the captain under a gold flag, and trouble under a red one', () => {
		expect(shipOf(call('c'))).toMatchObject({ berth: 'call', flag: 'gold', pose: 'hail' });
		expect(shipOf(taskSummary('b', 'blocked'))).toMatchObject({
			berth: 'trouble',
			flag: 'red',
			pose: 'fail'
		});
		expect(shipOf(taskSummary('f', 'failed'))).toMatchObject({ berth: 'trouble', flag: 'red' });
	});

	it('orders the fleet: calls, trouble, the work under way, then the queue, each in the fleet’s order', () => {
		const ships = shipsOf([
			taskSummary('q', 'queued'),
			taskSummary('w1', 'working'),
			taskSummary('b', 'blocked'),
			call('c1'),
			taskSummary('w2', 'working'),
			call('c2'),
			taskSummary('l', 'landed')
		]);
		expect(ships.map((s) => s.task.id)).toEqual(['c1', 'c2', 'b', 'w1', 'w2', 'q']);
		expect(calling(ships).map((s) => s.task.id)).toEqual(['c1', 'c2', 'b']);
	});
});

describe('stations around the flagship', () => {
	const ships = shipsOf([
		call('c1'),
		call('c2'),
		taskSummary('w1', 'working'),
		taskSummary('w2', 'working'),
		taskSummary('w3', 'working'),
		taskSummary('q', 'queued')
	]);
	const rings = ringsFor(ships);

	it('holds the calls in front of the flagship, on the inner ring', () => {
		const at = stations(ships, rings);
		for (const id of ['c1', 'c2']) {
			const p = at.get(id)!;
			expect(p.y).toBeGreaterThan(FLAGSHIP.y);
			expect(Math.abs(p.x - FLAGSHIP.x)).toBeLessThanOrEqual(rings.inner.rx);
		}
		// Side by side, never on top of each other.
		expect(Math.abs(at.get('c1')!.x - at.get('c2')!.x)).toBeGreaterThan(200);
		// And they hold still while the outer ring turns.
		expect(stations(ships, rings, 60).get('c1')).toEqual(at.get('c1'));
	});

	it('spaces the work under way round the outer ring, turning with time', () => {
		const still = stations(ships, rings, 0);
		const later = stations(ships, rings, 10);
		for (const id of ['w1', 'w2', 'w3']) {
			const p = still.get(id)!;
			const r =
				((p.x - FLAGSHIP.x) / rings.outer.rx) ** 2 + ((p.y - FLAGSHIP.y) / rings.outer.ry) ** 2;
			expect(r).toBeCloseTo(1);
			expect(later.get(id)).not.toEqual(p);
		}
	});

	it('keeps the queue astern of the flagship', () => {
		expect(stations(ships, rings).get('q')!.y).toBeLessThan(FLAGSHIP.y);
	});

	it('stands tall on a phone, and wider for a bigger fleet', () => {
		const tall = ringsFor(ships, true);
		expect(tall.outer.ry).toBeGreaterThan(tall.outer.rx);
		const big = shipsOf(Array.from({ length: 14 }, (_, i) => taskSummary(`w${i}`, 'working')));
		expect(ringsFor(big).outer.rx).toBeGreaterThan(rings.outer.rx);
	});

	it('draws a ship nearer the front a little larger', () => {
		expect(depthScale(FLAGSHIP.y + rings.outer.ry, rings)).toBeGreaterThan(
			depthScale(FLAGSHIP.y - rings.outer.ry, rings)
		);
	});
});

describe('the ships themselves', () => {
	it('flies a flag only when it signals', () => {
		expect(shipGrid(null).join('')).not.toContain('F');
		expect(shipGrid('gold').join('')).toContain('F');
		expect(shipPaths(liveryOf('lumen'), 'gold')).toContain('#e8b04a');
		expect(shipPaths(liveryOf('lumen'), 'red')).toContain('#c0432a');
	});

	it('gives each project one livery', () => {
		expect(liveryOf('lumen')).toEqual(liveryOf('lumen'));
	});
});
