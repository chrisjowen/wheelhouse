import type { TvDecision, TvState, TvTask } from './tv';

/**
 * Wheelhouse's simple phone view (`/m`): the TV's glance at the Bridge, its
 * tasks, the decisions waiting on the captain, Health and the fleet's events
 * (lib/tv.ts, read from the same /api/tv/ views), made for a thumb, with a reply
 * dock that attaches files, the vault by name and a roomy terminal. A phone
 * opens it by default; **Full Wheelhouse** remembers the choice in a cookie,
 * and **Simple view** in the full app's menu forgets it. Pure, so it is
 * unit-tested.
 */

export const SIMPLE_PATH = '/m';

/** The cookie that remembers a phone chose the full Wheelhouse. */
export const VIEW_COOKIE = 'wh_view';
/** A year: a choice is kept until changed. */
export const VIEW_COOKIE_MAX_AGE = 365 * 24 * 60 * 60;

/** What a decline from the phone says to Firstmate when the captain gave no reason. */
export const DECLINED_ON_PHONE = 'Declined on my phone. Ask me what I want instead.';

/** How long a quick approval waits for Undo before it is sent. */
export const UNDO_MS = 5000;

/** Whether a browser's User-Agent is a phone's: an iPhone, or Android or any other browser saying Mobile (not a tablet). */
export function isPhone(ua: string): boolean {
	if (/\b(iPad|Tablet)\b/i.test(ua)) return false;
	return /\b(iPhone|iPod)\b/.test(ua) || /\bMobi(le)?\b/.test(ua);
}

/**
 * Where `/` sends this browser instead, or null to stay: a phone that hasn't
 * chosen the full Wheelhouse goes to the simple view, a task or decision it
 * was linked to kept as the simple view's own link.
 */
export function simpleRedirect(ua: string, choice: string | undefined, url: URL): string | null {
	if (choice === 'full' || !isPhone(ua)) return null;
	const task = url.searchParams.get('task');
	if (task) return `${SIMPLE_PATH}#task/${encodeURIComponent(task)}`;
	if (url.searchParams.has('decision')) return `${SIMPLE_PATH}#decisions`;
	return SIMPLE_PATH;
}

/** The simple view's screens, as its address's fragment names them. */
export type PhoneScreen = 'home' | 'bridge' | 'task' | 'decisions' | 'health' | 'fleet' | 'vault';
export type TaskTab = 'overview' | 'preview' | 'timeline';

export interface PhoneRoute {
	screen: PhoneScreen;
	task: string | null;
	tab: TaskTab;
}

const SCREENS: readonly PhoneScreen[] = ['home', 'bridge', 'decisions', 'health', 'fleet', 'vault'];
const TABS: readonly TaskTab[] = ['overview', 'preview', 'timeline'];

/** A fragment (`#task/<id>/timeline`, `#decisions`) as a screen; Home for anything else. */
export function parseRoute(hash: string): PhoneRoute {
	const h = hash.replace(/^#/, '');
	const m = /^task\/([^/]+)(?:\/([a-z]+))?$/.exec(h);
	if (m) {
		let id: string;
		try {
			id = decodeURIComponent(m[1]);
		} catch {
			return { screen: 'home', task: null, tab: 'overview' };
		}
		const tab = TABS.find((t) => t === m[2]) ?? 'overview';
		return { screen: 'task', task: id, tab };
	}
	const screen = SCREENS.find((s) => s === h) ?? 'home';
	return { screen, task: null, tab: 'overview' };
}

export function routeHash(r: PhoneRoute): string {
	if (r.screen === 'task' && r.task)
		return `#task/${encodeURIComponent(r.task)}${r.tab === 'overview' ? '' : `/${r.tab}`}`;
	return r.screen === 'home' ? '' : `#${r.screen}`;
}

/** What the roomy terminal shows: Firstmate's own session, live, or a task's worker console. */
export type TerminalTarget = { kind: 'firstmate' } | { kind: 'task'; id: string; title: string };

/** The full Wheelhouse at the same place, remembered as the choice. */
export function fullHref(r: PhoneRoute): string {
	if (r.screen === 'task' && r.task) return `/?view=full&task=${encodeURIComponent(r.task)}`;
	if (r.screen === 'health') return '/health?view=full';
	if (r.screen === 'fleet') return '/fleet?view=full';
	if (r.screen === 'vault') return '/settings/plugins/vault?view=full';
	return '/?view=full';
}

/**
 * How much it takes to approve a decision on the phone, by what is at stake: a
 * tap with Undo for a sign-off or a review answer, a hold for anything that
 * merges or commits to a course, the options as buttons for a single call, and
 * the passkey for anything touching a secret or that can't be undone (a hold
 * where there is no passkey to ask for).
 */
export type Weight = 'quick' | 'hold' | 'choice' | 'passkey';

export function weightOf(
	d: Pick<TvDecision, 'phone' | 'picks' | 'kind'>,
	passkey: boolean
): Weight {
	if (d.phone) return passkey ? 'passkey' : 'hold';
	if (d.picks) return 'choice';
	return d.kind === 'preview' || d.kind === 'review' ? 'quick' : 'hold';
}

export const WEIGHT_LABEL: Record<Weight, string> = {
	quick: 'Quick',
	hold: 'Hold to approve',
	choice: 'Your call',
	passkey: 'Needs your passkey'
};

/** "a, b and c". */
const and = (items: string[]) =>
	items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`;

/** One stretch of the Home summary: plain, or a task's name set in gold italics. */
export interface SummaryPart {
	text: string;
	em?: boolean;
}

const waitWords = (d: TvDecision) =>
	d.kind === 'merge'
		? ' is ready to merge'
		: d.kind === 'preview'
			? ' is ready for your sign-off'
			: d.kind === 'blocked'
				? ' is blocked on you'
				: ' needs your call';

/**
 * Firstmate's line on the Home screen, built from the same counts as the
 * status line: what waits on the captain first, then what is being built and
 * what landed today.
 */
export function homeSummary(
	state: Pick<TvState, 'tasks' | 'decisions' | 'onWatch'>,
	now: number
): SummaryPart[] {
	const parts: SummaryPart[] = [];
	const open = state.decisions.filter((d) => !d.sent);
	if (open.length) {
		parts.push({ text: open[0].taskTitle, em: true }, { text: waitWords(open[0]) });
		const more = open.length - 1;
		parts.push({
			text: more ? ` and ${more} more ${more === 1 ? 'thing needs' : 'things need'} you. ` : '. '
		});
	}
	const under = state.tasks.filter((t) => t.row === 'under');
	if (under.length) {
		const named = under.slice(0, 2).map((t) => t.title);
		const rest = under.length - named.length;
		const who = rest ? `${named.join(', ')} and ${rest} more` : and(named);
		parts.push({ text: `${who} ${under.length === 1 ? 'is' : 'are'} being built. ` });
	}
	const today = landedToday(state.tasks, now).length;
	if (today) parts.push({ text: `${today} landed today.` });
	if (!parts.length)
		parts.push({
			text: state.onWatch
				? 'Nothing needs you. All quiet on the water.'
				: 'Firstmate is not on watch.'
		});
	const last = parts.at(-1)!;
	last.text = last.text.trimEnd();
	return parts;
}

/** The tasks that landed since midnight, here. */
export function landedToday(tasks: readonly TvTask[], now: number): TvTask[] {
	const midnight = new Date(now);
	midnight.setHours(0, 0, 0, 0);
	return tasks.filter(
		(t) => t.row === 'landed' && t.at !== null && Date.parse(t.at) >= midnight.getTime()
	);
}

/** "Good morning", "Good afternoon" or "Good evening", by the hour. */
export function greeting(now: Date): string {
	const h = now.getHours();
	return h < 5
		? 'Good evening'
		: h < 12
			? 'Good morning'
			: h < 18
				? 'Good afternoon'
				: 'Good evening';
}

/** The suggestions the reply sheet offers, about a task or not. */
export function suggestions(about: Pick<TvTask, 'row' | 'call'> | null): string[] {
	if (!about) return ['What needs me?', 'Anything on fire?', 'What landed today?'];
	if (about.call) return ['Ship it when green', 'What’s left?', 'Hold off for now'];
	return about.row === 'landed'
		? ['Thanks, nice work', 'Any follow-ups?']
		: ['What’s left?', 'How long to go?', 'Show me a preview'];
}
