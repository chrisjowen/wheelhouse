import { lineState, type LineState } from '$lib/ondeck';
import { poseOf, type Pose } from '$lib/pirates';
import { hue } from '$lib/projectnames';
import type { TaskSummary } from '$lib/types';

/**
 * At sea (routes/sea): the fleet as ships around Firstmate's flagship. Each
 * task in play is a ship crewed by its pirate (lib/pirates.ts); one that
 * waits on the captain sails into the gold ring in front of the flagship and
 * holds there under its signal flag, one that is stuck or failed comes in
 * under a red one, the work under way circles slowly further out, and queued
 * work waits astern. Landed and closed work has sailed home and is not at
 * sea. Pure, so it is unit-tested; Sea.svelte only draws and moves it.
 */

/** Where a ship keeps station. */
export type Berth = 'call' | 'trouble' | 'under-way' | 'queued';

export interface Ship {
	task: TaskSummary;
	berth: Berth;
	/** Its line's state (lib/ondeck.ts): the words under the ship and its crew's pose. */
	state: LineState;
	pose: Pose;
	/** The signal it flies: gold while it waits on the captain, red while stuck or failed. */
	flag: 'gold' | 'red' | null;
}

const ORDER: Record<Berth, number> = { call: 0, trouble: 1, 'under-way': 2, queued: 3 };

/** A task's ship, or null once it has sailed home (landed or closed). */
export function shipOf(task: TaskSummary): Ship | null {
	if (task.status === 'landed' || task.status === 'closed') return null;
	const state = lineState(task);
	const berth: Berth =
		state.icon === 'flag'
			? 'call'
			: state.icon === 'danger' || state.icon === 'aground'
				? 'trouble'
				: task.status === 'queued'
					? 'queued'
					: 'under-way';
	return {
		task,
		berth,
		state,
		pose: poseOf(state),
		flag: berth === 'call' ? 'gold' : berth === 'trouble' ? 'red' : null
	};
}

/** The fleet at sea, whatever needs the captain first, then trouble, the work under way, the queue. */
export function shipsOf(tasks: TaskSummary[]): Ship[] {
	return tasks
		.map(shipOf)
		.filter((s): s is Ship => s !== null)
		.map((s, i) => ({ s, i }))
		.sort((a, b) => ORDER[a.s.berth] - ORDER[b.s.berth] || a.i - b.i)
		.map(({ s }) => s);
}

/** The ships that want the captain: a call to make, or trouble to look at. */
export const calling = (ships: Ship[]) =>
	ships.filter((s) => s.berth === 'call' || s.berth === 'trouble');

/** The flagship's place in the world, which the rings are drawn around. */
export const FLAGSHIP = { x: 1500, y: 900 } as const;

export interface Rings {
	/** Under way: the outer ring, radii x and y (a flattened circle, as seen from above the bow). */
	outer: { rx: number; ry: number };
	/** Wanting the captain: the gold inner ring, in front of the flagship. */
	inner: { rx: number; ry: number };
	/** Queued: astern of the flagship. */
	astern: { rx: number; ry: number };
}

/**
 * The rings for a fleet this size: a wide oval on a wide screen, a tall one on a
 * phone, and wider for a bigger fleet so ships under way keep their distance.
 */
export function ringsFor(ships: Ship[], tall = false): Rings {
	const busy = ships.filter((s) => s.berth === 'under-way').length;
	const grow = Math.max(0, busy - 8) * (tall ? 30 : 45);
	return tall
		? {
				outer: { rx: 380 + grow / 2, ry: 500 + grow },
				inner: { rx: 300, ry: 170 },
				astern: { rx: 340, ry: 300 }
			}
		: {
				outer: { rx: 640 + grow, ry: 330 + grow / 2 },
				inner: { rx: 440, ry: 170 },
				astern: { rx: 460, ry: 260 }
			};
}

/** Radians the outer ring turns each second: slow enough to read the names as they pass. */
export const DRIFT = 0.04;

/**
 * Where each ship keeps station at `seconds` (0 holds the ring still, as with
 * reduced motion): the ones wanting the captain spread across the front of the
 * inner ring and hold still, the work under way evenly round the outer ring,
 * turning, the queue in an arc astern.
 */
export function stations(
	ships: Ship[],
	rings: Rings,
	seconds = 0
): Map<string, { x: number; y: number }> {
	const out = new Map<string, { x: number; y: number }>();
	const { x: cx, y: cy } = FLAGSHIP;
	const front = calling(ships);
	const spread = Math.min(0.62, 2.4 / Math.max(1, front.length));
	front.forEach((s, i) => {
		const a = Math.PI / 2 + (i - (front.length - 1) / 2) * spread;
		// Every other one a little further forward, so neighbours' names never overlap.
		out.set(s.task.id, {
			x: cx + Math.cos(a) * rings.inner.rx,
			y: cy + 30 + Math.sin(a) * rings.inner.ry + (i % 2) * 110
		});
	});
	const under = ships.filter((s) => s.berth === 'under-way');
	under.forEach((s, i) => {
		const a = (i / under.length) * Math.PI * 2 + seconds * DRIFT;
		out.set(s.task.id, {
			x: cx + Math.cos(a) * rings.outer.rx,
			y: cy + Math.sin(a) * rings.outer.ry
		});
	});
	const queued = ships.filter((s) => s.berth === 'queued');
	const step = Math.min(0.55, 2.4 / Math.max(1, queued.length));
	queued.forEach((s, i) => {
		const a = -Math.PI / 2 + (i - (queued.length - 1) / 2) * step;
		// Two staggered rows astern, so a long queue keeps its names apart.
		const r = i % 2 ? 1 : 0.62;
		out.set(s.task.id, {
			x: cx + Math.cos(a) * rings.astern.rx,
			y: cy - 30 + Math.sin(a) * rings.astern.ry * r
		});
	});
	return out;
}

/** A ship nearer the front (lower on screen) is drawn a little larger, for depth. */
export const depthScale = (y: number, rings: Rings) =>
	0.72 + 0.5 * Math.max(0, Math.min(1, (y - (FLAGSHIP.y - rings.outer.ry)) / (2 * rings.outer.ry)));

/** Each project's colours: its hull and the band across its sail, by its hue (lib/projectnames). */
const LIVERIES = [
	{ hull: '#2b4560', band: '#2b5481' },
	{ hull: '#2f5d4f', band: '#13836c' },
	{ hull: '#7a3b2a', band: '#b9442a' },
	{ hull: '#3a2a1c', band: '#a87412' },
	{ hull: '#3f3654', band: '#6b55a3' },
	{ hull: '#4a4436', band: '#8a7a3a' }
];
export const liveryOf = (projectId: string) => LIVERIES[hue(projectId) % LIVERIES.length];
/** Firstmate's flagship: navy with gold. */
export const FLAGSHIP_LIVERY = { hull: '#121820', band: '#e0bd62', sail: '#1b2638' };

/**
 * A ship as 30×22 pixels: mast (M), signal flag (F), sail (S) with its band (T),
 * gunwale (W), hull (H) with portholes (h) and keel (K). Original art.
 */
const HULL = [
	'..............................',
	'...............M..............',
	'...............MFFF...........',
	'...............MFFFF..........',
	'...............MFFF...........',
	'...............M..............',
	'.........SSSSSSMSSSSSS........',
	'........SSSSSSSMSSSSSSS.......',
	'........SSSSSSSMSSSSSSSS......',
	'.......TTTTTTTTMTTTTTTTT......',
	'.......SSSSSSSSMSSSSSSSSS.....',
	'.......SSSSSSSSMSSSSSSSSS.....',
	'......SSSSSSSSSMSSSSSSSSSS....',
	'......SSSSSSSSSMSSSSSSSSSS....',
	'...............M..............',
	'...............M..............',
	'..WWWWWWWWWWWWWWWWWWWWWWWWWWW.',
	'..HHHHHHHHHHHHHHHHHHHHHHHHHHH.',
	'...HHHhHHHHHhHHHHHhHHHHHhHHH..',
	'....HHHHHHHHHHHHHHHHHHHHHHH...',
	'.....KKKKKKKKKKKKKKKKKKKKK....',
	'..............................'
];
export const SHIP_BOX = '0 0 30 22';
const FLAGS = { gold: '#e8b04a', red: '#c0432a' };

/** The ship's pixels, its outline traced around them ('O'); the flag only when one flies. */
export function shipGrid(flag: 'gold' | 'red' | null): string[] {
	const rows = HULL.map((r) => (flag ? r : r.replace(/F/g, '.')));
	const solid = (ch: string) => ch !== '.' && ch !== 'M';
	return rows.map((row, y) =>
		[...row]
			.map((ch, x) => {
				if (ch !== '.') return ch;
				return [
					[0, 1],
					[0, -1],
					[1, 0],
					[-1, 0]
				].some(([dy, dx]) => solid(rows[y + dy]?.[x + dx] ?? '.'))
					? 'O'
					: '.';
			})
			.join('')
	);
}

const drawn = new Map<string, string>();
/** A ship as SVG paths (only our own colours), one per colour, kept once drawn. */
export function shipPaths(
	livery: { hull: string; band: string; sail?: string },
	flag: 'gold' | 'red' | null
): string {
	const key = `${livery.hull}|${livery.band}|${livery.sail ?? ''}|${flag ?? ''}`;
	const hit = drawn.get(key);
	if (hit) return hit;
	const pal: Record<string, string> = {
		M: '#5a4330',
		F: flag ? FLAGS[flag] : 'transparent',
		S: livery.sail ?? '#efe7d4',
		T: livery.band,
		W: '#c9a97a',
		H: livery.hull,
		h: '#f3d27a',
		K: '#2a2320',
		O: '#161c24'
	};
	const by = new Map<string, string[]>();
	shipGrid(flag).forEach((row, y) => {
		for (let x = 0; x < row.length;) {
			const ch = row[x];
			let w = 1;
			while (row[x + w] === ch) w++;
			if (ch !== '.') by.set(ch, [...(by.get(ch) ?? []), `M${x} ${y}h${w}v1h-${w}z`]);
			x += w;
		}
	});
	const svg = [...by].map(([ch, d]) => `<path fill="${pal[ch]}" d="${d.join('')}"/>`).join('');
	drawn.set(key, svg);
	return svg;
}

/** The words under a ship: what it wants of the captain, else how its work stands. */
export function shipWords(s: Ship): string {
	if (s.berth === 'call') return s.state.label;
	if (s.berth === 'trouble') return `${s.state.label} · needs a look`;
	return s.state.label;
}
