import type { LineState } from '$lib/ondeck';

/**
 * The crew On deck and in the All hands card draw: each worker a small
 * pixel-art pirate whose pose says how its work stands, as Grand Fleet does
 * for Herdr, in Wheelhouse's own nautical world. Presentation only: a pose is
 * read from the line's state (lib/ondeck.ts), never stored.
 *
 * A crewmember is a 12×16 grid: a head (hat and face, from its look) with a
 * pose laid over it, two frames a pose, traced with a dark outline. Every
 * worker keeps one look (by its task id); Firstmate and each second mate
 * stand as captains. Pure, so it is unit-tested; CrewAvatar.svelte draws it.
 */

export type Pose = 'idle' | 'working' | 'hail' | 'done' | 'fail';

/**
 * A line's pose, from its state's icon: a crewmember hails, and jumps, only
 * while the line waits on the captain (the gold flag); it hauls while its crew
 * works or its checks run, cheers once landed, and sits under a cloud when it
 * failed or is stuck. Anything else stands at ease.
 */
export function poseOf(state: Pick<LineState, 'icon'>): Pose {
	switch (state.icon) {
		case 'flag':
			return 'hail';
		case 'sailing':
		case 'lighthouse':
			return 'working';
		case 'moored':
			return 'done';
		case 'danger':
		case 'aground':
			return 'fail';
		default:
			return 'idle';
	}
}

/** What the crewmember wears. */
export interface Look {
	hat: 'bandana' | 'tricorn' | 'hair' | 'captain';
	/** The hat's colour, and its band (or the hair). */
	hatColor: string;
	band: string;
	skin: string;
	shirt: string;
	/** Breton stripes across the shirt, in this colour. */
	stripes?: string;
	sash: string;
	trousers: string;
	beard?: string;
	patch?: boolean;
	parrot?: boolean;
}

const SKINS = ['#f1cba5', '#dba67b', '#b57b51', '#86573a', '#5f3d29'];

/** The crew's looks; a worker takes one by its task id. */
export const LOOKS: Look[] = [
	{
		hat: 'bandana',
		hatColor: '#b9442a',
		band: '#f3efe6',
		skin: SKINS[0],
		shirt: '#f3efe6',
		stripes: '#2b5481',
		sash: '#b9442a',
		trousers: '#2f3e4f'
	},
	{
		hat: 'tricorn',
		hatColor: '#1d2129',
		band: '#8a6440',
		skin: SKINS[2],
		shirt: '#7a3b2a',
		sash: '#e0bd62',
		trousers: '#3b3227',
		beard: '#4a2f1d',
		patch: true
	},
	{
		hat: 'hair',
		hatColor: '#2b1d14',
		band: '#2b1d14',
		skin: SKINS[3],
		shirt: '#f3efe6',
		stripes: '#b9442a',
		sash: '#2b5481',
		trousers: '#2f3e4f'
	},
	{
		hat: 'bandana',
		hatColor: '#2b5481',
		band: '#f3efe6',
		skin: SKINS[1],
		shirt: '#d9c9a3',
		sash: '#b9442a',
		trousers: '#4a3a28',
		beard: '#8a5a2b',
		patch: true
	},
	{
		hat: 'tricorn',
		hatColor: '#3a2a1c',
		band: '#c79a3a',
		skin: SKINS[4],
		shirt: '#2f5d4f',
		sash: '#e0bd62',
		trousers: '#e9e2cf'
	},
	{
		hat: 'hair',
		hatColor: '#c9a24a',
		band: '#c9a24a',
		skin: SKINS[0],
		shirt: '#f3efe6',
		stripes: '#1d2b3c',
		sash: '#b9442a',
		trousers: '#3b3227',
		patch: true
	},
	{
		hat: 'bandana',
		hatColor: '#13836c',
		band: '#f3efe6',
		skin: SKINS[2],
		shirt: '#6e4a2c',
		sash: '#e0bd62',
		trousers: '#2f3e4f',
		beard: '#2b1d14'
	},
	{
		hat: 'hair',
		hatColor: '#7a4a2a',
		band: '#7a4a2a',
		skin: SKINS[1],
		shirt: '#f3efe6',
		stripes: '#2b5481',
		sash: '#c0432a',
		trousers: '#4a3a28',
		beard: '#7a4a2a'
	}
];

/** Firstmate, captain of the fleet: a black tricorn with gold, a parrot on its shoulder. */
export const FIRSTMATE: Look = {
	hat: 'captain',
	hatColor: '#15181d',
	band: '#e0bd62',
	skin: SKINS[1],
	shirt: '#1b2638',
	sash: '#e0bd62',
	trousers: '#e9e2cf',
	beard: '#3a2a1c',
	parrot: true
};

/** Second mates captain their own crews, each in one of these coats. */
const MATES: Look[] = [
	{
		hat: 'captain',
		hatColor: '#3a2414',
		band: '#e0bd62',
		skin: SKINS[3],
		shirt: '#6b3a26',
		sash: '#e0bd62',
		trousers: '#d8cdb5',
		patch: true,
		parrot: true
	},
	{
		hat: 'captain',
		hatColor: '#1f2d3d',
		band: '#c9cfd6',
		skin: SKINS[4],
		shirt: '#2b4560',
		sash: '#c9cfd6',
		trousers: '#d8cdb5',
		beard: '#c9cfd6',
		parrot: true
	},
	{
		hat: 'captain',
		hatColor: '#2f3b2a',
		band: '#e0bd62',
		skin: SKINS[0],
		shirt: '#3f5a3a',
		sash: '#e0bd62',
		trousers: '#e9e2cf',
		beard: '#7a4a2a',
		parrot: true
	}
];

/** A stable small number for an id, so a worker keeps its look from page to page. */
export function hashOf(id: string): number {
	let h = 0;
	for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
	return h;
}

/** A worker's look, by its task id. */
export const lookOf = (id: string): Look => LOOKS[hashOf(id) % LOOKS.length];

/** A crew's captain: Firstmate's own crew (`:firstmate`), else that second mate. */
export const captainOf = (crew: string): Look =>
	crew === ':firstmate' ? FIRSTMATE : MATES[hashOf(crew) % MATES.length];

/** A stagger for a crewmember's animation, in seconds, so a crew does not move as one. */
export const staggerOf = (id: string): number => -((hashOf(id) % 14) / 10);

const B = '............';
const HATS: Record<Look['hat'], string[]> = {
	tricorn: ['.HH.HHHH.HH.', '.HHHHHHHHHH.', '...hhhhhh...'],
	bandana: [B, '...HHHHHH...', '..HhHHhHHHHH'],
	hair: [B, '...HHHHHH...', '..HHHHHHHH..'],
	captain: ['.HH.HHHH.HH.', 'HHHHHWWHHHHH', '.hhhhhhhhhh.']
};
const LEGS = ['...PPPPPP...', '...PP..PP...', '...PP..PP...', '..BBB..BBB..'];
const BRACED = ['...PPPPPP...', '..PP...PP...', '.PP.....PP..', '.BB.....BB..'];
const AT_EASE = [
	B,
	B,
	B,
	B,
	B,
	B,
	B,
	'...CCCCCC...',
	'..CCCcCCCC..',
	'..CCCcCCCC..',
	'..SCCcCCCS..',
	'...CCCCCC...',
	...LEGS
];
const ARMS_UP = [
	'..CCCCCCCC..',
	'...CCcCCC...',
	'...CCcCCC...',
	'...CCcCCC...',
	'...CCCCCC...',
	...LEGS
];
const HAILING = [
	'..CCCCCCC...',
	'...CCcCCC...',
	'...CCcCCCS..',
	'...CCcCC....',
	'...CCCCCC...',
	...LEGS
];
const SITTING = [
	B,
	B,
	B,
	B,
	B,
	B,
	B,
	B,
	B,
	B,
	'..CCCCCCCC..',
	'..SCCcCCCS..',
	'..CCCCCCCC..',
	'.PPPPPPPPPP.',
	'.PPPPPPPPPP.',
	'BB........BB'
];

/** Each pose's two frames, laid over the head; `rope` runs a line up the right for hauling. */
const POSES: Record<
	Pose,
	{ frames: [string[], string[]]; blink?: boolean; rope?: boolean; sits?: boolean }
> = {
	idle: { blink: true, frames: [AT_EASE, AT_EASE] },
	working: {
		rope: true,
		frames: [
			[
				B,
				B,
				B,
				B,
				B,
				B,
				B,
				'...CCCCCCCS.',
				'..CCCcCCCCS.',
				'..CCCcCCC...',
				'...CCcCC....',
				'...CCCCCC...',
				...BRACED
			],
			[
				B,
				B,
				B,
				B,
				B,
				B,
				B,
				'...CCCCCC...',
				'..CCCcCCC...',
				'..CCCcCCCCS.',
				'...CCcCCCCS.',
				'...CCCCCC...',
				...BRACED
			]
		]
	},
	hail: {
		frames: [
			[
				'.XYYY.......',
				'.XYYY.......',
				'.X..........',
				'.S..........',
				'.C..........',
				'.C..........',
				'..C.........',
				...HAILING
			],
			[
				'.X..........',
				'.XYYY.......',
				'.XYYY.......',
				'.S..........',
				'.C..........',
				'..C.........',
				'..C.........',
				...HAILING
			]
		]
	},
	done: {
		frames: [
			[B, B, B, '.S........S.', '.C........C.', '.C........C.', '..C......C..', ...ARMS_UP],
			[
				B,
				B,
				'S..........S',
				'.C........C.',
				'.C........C.',
				'..C......C..',
				'..C......C..',
				...ARMS_UP
			]
		]
	},
	fail: { sits: true, frames: [SITTING, SITTING] }
};

const OUTLINE = '#161c24';

function palette(l: Look): Record<string, string | undefined> {
	return {
		H: l.hatColor,
		h: l.band,
		S: l.skin,
		E: '#15181c',
		Q: '#15181c',
		b: l.beard,
		C: l.shirt,
		c: l.sash,
		R: l.stripes,
		P: l.trousers,
		B: '#1f1a17',
		X: '#8a6a3e',
		Y: '#c0432a',
		G: '#3f9b4f',
		y: '#e8b04a',
		W: '#f3efe6'
	};
}

/** A frame as letters, 14×18 with its outline traced ('O'); '.' is clear. */
export function frameGrid(l: Look, pose: Pose, frame: 0 | 1): string[] {
	const p = POSES[pose];
	const pal = palette(l);
	let face = [
		'...SSSSSS...',
		l.patch ? '..QQQSSES...' : '...SESSES...',
		l.beard ? '...bSSSSb...' : '...SSSSSS...',
		l.beard ? '....bbbb....' : '....SSSS....'
	];
	if (p.blink && frame === 1) face = face.map((r) => r.replace(/E/g, 'S'));
	const rows = Array.from({ length: 16 }, () => B.split(''));
	const lay = (lines: string[], top: number) =>
		lines.forEach((r, y) =>
			[...r].forEach((ch, x) => {
				if (ch !== '.') rows[y + top][x] = ch;
			})
		);
	lay([...HATS[l.hat], ...face], p.sits ? 3 : 0);
	lay(p.frames[frame], 0);
	if (l.stripes)
		for (const y of p.sits ? [10, 12] : [8, 10])
			rows[y] = rows[y].map((ch) => (ch === 'C' ? 'R' : ch));
	if (l.parrot && pose === 'idle')
		for (const [y, x, ch] of [
			[4, 10, 'G'],
			[4, 11, 'y'],
			[5, 10, 'G'],
			[5, 11, 'G'],
			[6, 10, 'G']
		] as const)
			rows[y][x] = ch;
	if (p.rope) for (let y = 0; y < 16; y++) if (rows[y][10] === '.') rows[y][10] = 'X';
	const solid = (ch: string) => ch !== '.' && ch !== 'X' && !!pal[ch];
	const g = Array.from({ length: 18 }, (_, y) =>
		Array.from({ length: 14 }, (_, x) =>
			y > 0 && y < 17 && x > 0 && x < 13 ? rows[y - 1][x - 1] : '.'
		)
	);
	return g.map((row, y) =>
		row
			.map((ch, x) => {
				if (ch !== '.' && pal[ch]) return ch;
				const near = [
					[0, 1],
					[0, -1],
					[1, 0],
					[-1, 0]
				].some(([dy, dx]) => solid(g[y + dy]?.[x + dx] ?? '.'));
				return near ? 'O' : '.';
			})
			.join('')
	);
}

/** A frame as SVG paths, one per colour, each run of a row a rectangle. */
function framePaths(l: Look, pose: Pose, frame: 0 | 1): string {
	const pal = palette(l);
	const by = new Map<string, string[]>();
	frameGrid(l, pose, frame).forEach((row, y) => {
		for (let x = 0; x < row.length;) {
			const ch = row[x];
			let w = 1;
			while (row[x + w] === ch) w++;
			if (ch !== '.') by.set(ch, [...(by.get(ch) ?? []), `M${x} ${y}h${w}v1h-${w}z`]);
			x += w;
		}
	});
	return [...by]
		.map(([ch, d]) => `<path fill="${ch === 'O' ? OUTLINE : pal[ch]}" d="${d.join('')}"/>`)
		.join('');
}

/** The whole figure, and just the head for a portrait. */
export const FIGURE_BOX = '0 0 14 18';
export const FACE_BOX = '0 0 14 11';

const drawn = new Map<string, [string, string]>();
/** A crewmember's two frames as SVG markup (only our own paths and colours), kept once drawn. */
export function spriteFrames(l: Look, pose: Pose): [string, string] {
	const key = `${JSON.stringify(l)}|${pose}`;
	let f = drawn.get(key);
	if (!f) {
		f = [framePaths(l, pose, 0), framePaths(l, pose, 1)];
		drawn.set(key, f);
	}
	return f;
}
