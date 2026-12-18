import type { InboxCard } from './inbox';

/**
 * Wheelhouse on a TV (`/tv`): a 10-foot view of the Bridge, its tasks, the
 * decisions waiting on the captain, Health and the fleet's events, driven
 * with a remote's D-pad. Through Wheelhouse Cloud a TV is a **screen**
 * (wheelhouse-cloud docs/screens.md): a scoped, revocable grant whose relay
 * session reaches only the TV's page, the app's built files and the TV's own
 * API, never a WebSocket, and whose requests the connector stamps with
 * `X-Wheelhouse-Remote-Screen`. Anything that needs a passkey (the vault,
 * a secret, anything destructive) is never taken on a TV: it goes to the
 * captain's phone instead. The words both sides share live here; pure, so
 * they are unit-tested.
 */

/** The headers the connector sets from `relay.screen` (and the gateway strips from browsers). */
export const SCREEN_HEADER = 'x-wheelhouse-remote-screen';
export const SCREEN_NAME_HEADER = 'x-wheelhouse-remote-screen-name';

/**
 * What a screen's relay session reaches on Wheelhouse (screens.md, "What a
 * screen reaches"): the TV's page and its routes, the app's built files and
 * the TV's API to read; the TV's API alone to write. A copy of the gateway's
 * `SCREEN_GRANT`, which it and the connector hold the session to.
 */
export const SCREEN_GRANT = {
	read: ['/tv', '/_app/', '/api/tv/'],
	write: ['/api/tv/']
} as const;

/** What a screen is refused with, everywhere: the gateway's words. */
export const NOT_ON_A_TV = 'A TV can’t reach this.';
export const LOOK_ONLY = 'A TV only looks at a preview: clicking and typing in it are off.';

/**
 * Whether a request path (with its query) is under one of `prefixes`: one
 * ending in `/` covers what is under it, any other itself and what is under
 * it. A path with dot segments, a doubled slash, a backslash or an escaped
 * dot, slash, backslash or NUL is refused outright, so what is checked is
 * what the server routes. The gateway's `pathAllowed`, unchanged.
 */
export function grantPath(prefixes: readonly string[], raw: string): boolean {
	const pathname = raw.split(/[?#]/, 1)[0]!;
	if (
		!pathname.startsWith('/') ||
		pathname.includes('\\') ||
		pathname.includes('//') ||
		/%(2e|2f|5c|00)/i.test(pathname)
	)
		return false;
	let decoded: string;
	try {
		decoded = decodeURIComponent(pathname);
	} catch {
		return false;
	}
	// eslint-disable-next-line no-control-regex
	if (/[\x00-\x1f\x7f]/.test(decoded) || decoded.split('/').some((s) => s === '.' || s === '..'))
		return false;
	return prefixes.some((p) =>
		p.endsWith('/') ? decoded.startsWith(p) : decoded === p || decoded.startsWith(`${p}/`)
	);
}

/**
 * Why a screen's request is outside the screen grant, or null when it is
 * inside it. `port` is a preview's local port, 0 for Wheelhouse itself;
 * `upgrade` a WebSocket.
 */
export function screenRefusal(
	port: number,
	method: string,
	rawPath: string,
	upgrade: boolean
): string | null {
	const look = method === 'GET' || method === 'HEAD';
	if (port) return upgrade || !look ? LOOK_ONLY : null;
	if (upgrade) return NOT_ON_A_TV;
	if (look) return grantPath(SCREEN_GRANT.read, rawPath) ? null : NOT_ON_A_TV;
	if (method === 'POST') return grantPath(SCREEN_GRANT.write, rawPath) ? null : NOT_ON_A_TV;
	return NOT_ON_A_TV;
}

/** A screen's id and name, as the connector stamped them. */
export interface Screen {
	id: string;
	name: string;
}

/** The screen a request comes from, or null when it is not a TV's. */
export function screenOf(headers: Headers): Screen | null {
	const id = headers.get(SCREEN_HEADER);
	if (id === null) return null;
	let name = headers.get(SCREEN_NAME_HEADER) ?? '';
	try {
		name = decodeURIComponent(name);
	} catch {
		// kept as it came
	}
	return { id, name: name.replace(/\s+/g, ' ').trim().slice(0, 60) || 'TV' };
}

/* --------------------------------------------------- decisions a TV may not take */

/** Words about the vault or a secret: such a decision needs the captain's passkey. */
const SECRET =
	/\b(?:vault|wh-vault|secrets?|credentials?|api[ -]?keys?|passwords?|passkeys?|private[ -]keys?|ssh[ -]keys?|signing[ -]keys?|access[ -]tokens?|auth[ -]tokens?|tokens? (?:with|for) (?:write|admin)|[A-Z][A-Z0-9]*_(?:KEY|TOKEN|SECRET|PASSWORD))\b/i;

/** Words about something that can't be taken back: such a decision needs the passkey too. */
const DESTRUCTIVE =
	/\b(?:delete (?:the |a |all |every )?(?:branch(?:es)?|repo(?:sitory|s)?|database|db|bucket|data|production|prod|accounts?|backups?|history|users?|records|files|worktrees?|machines?)|drop (?:the )?(?:table|database|db|schema)|force[- ]push|rm -rf|wipe|destroy|purge|truncate|reset --hard|tear ?down|deprovision|irreversibl[ey]|can(?:no|')t be undone|permanently|rewrite (?:the )?history)\b/i;

/**
 * Whether a decision needs the captain's passkey, so a TV must never take
 * it: anything touching the vault or a secret, and anything destructive.
 * Read from the card's own words (its title, question and key), erring on
 * the side of the phone.
 */
export function needsPasskey(card: Pick<InboxCard, 'title' | 'question' | 'key'>): boolean {
	const text = `${card.title}\n${card.question}\n${card.key}`;
	return SECRET.test(text) || DESTRUCTIVE.test(text);
}

/* ------------------------------------------------------------ what the TV draws */

/** One colour per state, as the prototype drew it: gold needs you, blue Firstmate at work, teal going well. */
export type TvTone = 'gold' | 'work' | 'teal' | 'danger' | 'muted';

export interface TvStep {
	label: string;
	state: 'done' | 'current' | 'upcoming' | 'skipped';
	failed: boolean;
}

export type TvRow = 'needs' | 'under' | 'landed' | 'queued';

/** A task as the TV shows it: a card on the Bridge, the head of its Task screen. */
export interface TvTask {
	id: string;
	title: string;
	project: string;
	row: TvRow;
	/** Its flag in a word or two ("Merge?", "Working"). */
	status: string;
	tone: TvTone;
	busy: boolean;
	steps: TvStep[];
	/** When its age counts from. */
	at: string | null;
	/** One line of what it is doing, or what it asks. */
	line: string | null;
	/** The open decision about it, by card id. */
	call: string | null;
	preview: string | null;
	pr: { number: number | null; url: string } | null;
	filesChanged: number | null;
}

/** A decision as the TV offers it. */
export interface TvDecision {
	id: string;
	taskId: string;
	taskTitle: string;
	project: string | null;
	kind: InboxCard['kind'];
	title: string;
	/** The question, cut to what reads from across a room. */
	context: string;
	/** It needs the captain's passkey: the TV only sends it to their phone. */
	phone: boolean;
	/** The options to pick one of, when the question is a single call. */
	picks: { call: string; options: { id: string; label: string; recommended: boolean }[] } | null;
	/** The Approve button's words ("Approve merge"). */
	approve: string;
	recommendation: string | null;
	askedAt: string | null;
	/** Sent from here and waiting for Firstmate to close it. */
	sent: string | null;
}

export interface TvHealthLine {
	at: string | null;
	/** Fixed, Watch, Note, All clear… */
	label: string;
	tone: TvTone;
	text: string;
	more: string | null;
}

export interface TvFleetEvent {
	id: string;
	at: number;
	who: string;
	/** A stable hue for who it is (0-5). */
	hue: number;
	text: string;
	more: string | null;
}

export interface TvState {
	schema: 'wheelhouse-tv.v1';
	/** The Firstmate home's name, for the corner. */
	home: string | null;
	/** Firstmate is reachable and its session up. */
	onWatch: boolean;
	tasks: TvTask[];
	decisions: TvDecision[];
	/** Answering and replying work (messaging to Firstmate is set up). */
	canAnswer: boolean;
	health: { summary: string; tone: TvTone; lines: TvHealthLine[] };
	fleet: { on: boolean; name: string | null; events: TvFleetEvent[]; note: string | null };
}

/** One lane of a task's timeline: who did things, and what each thing was. */
export interface TvLane {
	name: string;
	tone: 'captain' | 'build' | 'review' | 'ci' | 'deciding';
	/** Stretches of work on the lane, epoch ms. */
	spans: { from: number; to: number }[];
	marks: { at: number; text: string }[];
}

export interface TvTaskDetail {
	task: TvTask;
	/** The lanes, from the task's first event to now. */
	lanes: TvLane[];
	from: number;
	to: number;
	facts: { value: string; label: string }[];
	/** What it is doing or waits on, as the callout says it. */
	headline: string;
	body: string;
}

/* ------------------------------------------------------------------ spatial focus */

export interface Box {
	left: number;
	top: number;
	right: number;
	bottom: number;
}
export type Dir = 'up' | 'down' | 'left' | 'right';

const gap = (a1: number, a2: number, b1: number, b2: number) =>
	b2 < a1 ? a1 - b2 : b1 > a2 ? b1 - a2 : 0;

/**
 * Which of `boxes` a D-pad press in `dir` moves focus to from `from`, or -1
 * when nothing lies that way. A box counts as that way when it starts past
 * the focused one's far edge (a little slack for rings and scaling), or well
 * past its middle; the nearest wins, with sideways distance weighed three
 * times as much and the closer centre breaking a tie, as Google TV's rows do.
 */
export function nearest(from: Box, boxes: readonly Box[], dir: Dir, slack = 4): number {
	let best = -1;
	let score = Infinity;
	const w = from.right - from.left;
	const h = from.bottom - from.top;
	boxes.forEach((b, i) => {
		let prim: number;
		let cross: number;
		if (dir === 'right') {
			if (b.left < from.right - slack && !(b.left >= from.left + w * 0.6)) return;
			prim = b.left - from.right;
			cross = gap(from.top, from.bottom, b.top, b.bottom);
		} else if (dir === 'left') {
			if (b.right > from.left + slack && !(b.right <= from.right - w * 0.6)) return;
			prim = from.left - b.right;
			cross = gap(from.top, from.bottom, b.top, b.bottom);
		} else if (dir === 'down') {
			if (b.top < from.bottom - slack && !(b.top >= from.top + h * 0.6)) return;
			prim = b.top - from.bottom;
			cross = gap(from.left, from.right, b.left, b.right);
		} else {
			if (b.bottom > from.top + slack && !(b.bottom <= from.bottom - h * 0.6)) return;
			prim = from.top - b.bottom;
			cross = gap(from.left, from.right, b.left, b.right);
		}
		const centre =
			dir === 'left' || dir === 'right'
				? Math.abs(from.top + from.bottom - (b.top + b.bottom)) / 2
				: Math.abs(from.left + from.right - (b.left + b.right)) / 2;
		const s = Math.max(prim, 0) + cross * 3 + centre * 0.15;
		if (s < score) {
			score = s;
			best = i;
		}
	});
	return best;
}

/** A remote's keys as a TV's browser (or the Android TV app's WebView) reports them. */
export type TvKey = Dir | 'ok' | 'back' | 'home' | 'mic' | 'idle';

const KEYS: Record<string, TvKey> = {
	ArrowUp: 'up',
	ArrowDown: 'down',
	ArrowLeft: 'left',
	ArrowRight: 'right',
	Enter: 'ok',
	' ': 'ok',
	Select: 'ok',
	Escape: 'back',
	Backspace: 'back',
	GoBack: 'back',
	BrowserBack: 'back',
	BrowserHome: 'home',
	h: 'home',
	H: 'home',
	m: 'mic',
	M: 'mic',
	i: 'idle',
	I: 'idle'
};

/** The remote key a keyboard event stands for, or null for any other key. */
export const tvKey = (key: string): TvKey | null => KEYS[key] ?? null;

/** Holding OK this long approves (a remote has no confirm-click). */
export const HOLD_MS = 900;
/** The ambient dashboard comes on after this long without a key. */
export const IDLE_MS = 60_000;
/** What a decline from the TV says to Firstmate when the captain gave no reason. */
export const DECLINED = 'Declined on the TV. Ask me what I want instead.';

/** A reply from the TV is short: at most this many characters. */
export const REPLY_MAX = 500;

/** A stable hue (0-5) for a name. */
export function hueFor(name: string): number {
	let h = 0;
	for (const c of name) h = (h * 31 + c.codePointAt(0)!) >>> 0;
	return h % 6;
}

/** How long ago, as a card's corner says it: "now", "7m", "2h", "3d". */
export function ago(at: string | number | null, now: number): string {
	const t = typeof at === 'number' ? at : at ? Date.parse(at) : NaN;
	if (Number.isNaN(t)) return '';
	const m = Math.max(0, Math.round((now - t) / 60_000));
	if (m < 1) return 'now';
	if (m < 60) return `${m}m`;
	const h = Math.round(m / 60);
	return h < 48 ? `${h}h` : `${Math.round(h / 24)}d`;
}

/** A time of day on the 24-hour clock, "21:14". */
export function hhmm(at: string | number | Date): string {
	const d = at instanceof Date ? at : new Date(at);
	return Number.isNaN(d.getTime())
		? ''
		: `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
