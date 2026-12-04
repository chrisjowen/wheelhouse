import { describe, expect, it } from 'vitest';
import {
	FIRSTMATE,
	LOOKS,
	captainOf,
	frameGrid,
	lookOf,
	poseOf,
	spriteFrames,
	staggerOf,
	type Pose
} from './pirates';

describe('poseOf', () => {
	it('hails only for the gold flag: what waits on the captain', () => {
		expect(poseOf({ icon: 'flag' })).toBe('hail');
		for (const icon of ['compass', 'spyglass', 'anchored', 'buoy', 'becalmed'] as const)
			expect(poseOf({ icon })).toBe('idle');
	});

	it('hauls while the work moves, cheers once landed, sits under a cloud when it failed or is stuck', () => {
		expect(poseOf({ icon: 'sailing' })).toBe('working');
		expect(poseOf({ icon: 'lighthouse' })).toBe('working');
		expect(poseOf({ icon: 'moored' })).toBe('done');
		expect(poseOf({ icon: 'danger' })).toBe('fail');
		expect(poseOf({ icon: 'aground' })).toBe('fail');
	});
});

describe('looks', () => {
	it('keeps a worker’s look by its task id, and spreads the crew across the looks', () => {
		expect(lookOf('wh-grand-fleet')).toBe(lookOf('wh-grand-fleet'));
		const ids = Array.from({ length: 40 }, (_, i) => `task-${i}`);
		expect(new Set(ids.map(lookOf)).size).toBe(LOOKS.length);
	});

	it('stands Firstmate as captain of its own crew, and each second mate as a captain too', () => {
		expect(captainOf(':firstmate')).toBe(FIRSTMATE);
		expect(captainOf('north-mate').hat).toBe('captain');
		expect(captainOf('north-mate')).toBe(captainOf('north-mate'));
	});

	it('staggers a crew’s animation by up to a beat and a half', () => {
		const s = staggerOf('wh-grand-fleet');
		expect(s).toBeLessThanOrEqual(0);
		expect(s).toBeGreaterThan(-1.4);
	});
});

describe('frames', () => {
	const poses: Pose[] = ['idle', 'working', 'hail', 'done', 'fail'];

	it('draws every pose of every look as a 14 by 18 grid, traced with an outline', () => {
		for (const look of [...LOOKS, FIRSTMATE])
			for (const pose of poses)
				for (const frame of [0, 1] as const) {
					const g = frameGrid(look, pose, frame);
					expect(g).toHaveLength(18);
					expect(g.every((row) => row.length === 14)).toBe(true);
					expect(g.join('')).toContain('O');
				}
	});

	it('moves between its two frames in every pose; at ease it only blinks', () => {
		const look = LOOKS[0];
		for (const pose of ['working', 'hail', 'done'] as const)
			expect(frameGrid(look, pose, 0)).not.toEqual(frameGrid(look, pose, 1));
		const [open, shut] = [frameGrid(look, 'idle', 0), frameGrid(look, 'idle', 1)];
		expect(open.join('')).toContain('E');
		expect(shut.join('')).not.toContain('E');
	});

	it('waves a flag when hailing and sits when it failed', () => {
		expect(frameGrid(LOOKS[0], 'hail', 0).join('')).toContain('Y');
		const sitting = frameGrid(LOOKS[0], 'fail', 0);
		// Its head is lower: the top rows are clear.
		expect(sitting.slice(0, 4).join('')).not.toMatch(/[^.O]/);
	});

	it('draws only its own paths and colours', () => {
		const [a, b] = spriteFrames(LOOKS[1], 'working');
		for (const svg of [a, b])
			expect(svg).toMatch(/^(<path fill="#[0-9a-f]{6}" d="[Mhvz0-9 -]+"\/>)+$/);
		expect(spriteFrames(LOOKS[1], 'working')).toBe(spriteFrames(LOOKS[1], 'working'));
	});
});
