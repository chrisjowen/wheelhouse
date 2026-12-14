import { PARTY_LABEL } from './buildlog';
import { plainStatus } from './plain';
import type { TaskTab } from './taskpage';
import type { TimelineItem } from './tasktimeline';

/**
 * The logbook column beside a focused task's chat: its passage with what
 * happened at each stage, one plain line an entry, the latest few under each
 * stage (the full Timeline opens on asking). Pure, so it is unit-tested.
 */

/**
 * The logbook's own switch: on a narrow screen a tab beside the task's views,
 * on a wide one the focused task's panel's first tab (the Logbook).
 */
export const PASSAGE_TAB = 'passage';

/** The views the work shows first, in the panel's order; the rest keep theirs after them. */
const PANEL_FIRST = ['preview', 'changes', 'chat', 'docs', 'screenshots', 'timeline', 'overview'];

/**
 * The focused task's panel's tabs, down its strip: the Logbook, then what the
 * work shows (Live preview, Changes, Crew, Docs, Screenshots), the Timeline and
 * Overview, and each plugin's.
 */
export function panelTabs(views: TaskTab[]): TaskTab[] {
	const rank = (id: string) => {
		const i = PANEL_FIRST.indexOf(id);
		return i < 0 ? PANEL_FIRST.length : i;
	};
	return [
		{ id: PASSAGE_TAB, label: 'Logbook' },
		...views
			.map((t, i) => ({ t, i }))
			.sort((a, b) => rank(a.t.id) - rank(b.t.id) || a.i - b.i)
			.map((x) => x.t)
	];
}

/** One entry of the logbook: when, what, and the task view it opens, when one shows it better. */
export interface LogLine {
	at: string | null;
	text: string;
	open: string | null;
}

/** Entries a stage shows before the rest fold into "n earlier". */
export const LOG_KEEP = 4;

const host = (url: string) => {
	try {
		const u = new URL(url);
		return u.host + (u.pathname === '/' ? '' : u.pathname);
	} catch {
		return url;
	}
};
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const RUN_WORDS: Record<string, string> = {
	building: 'being built',
	ready: 'ready for review',
	'changes-requested': 'changes asked',
	landed: 'landed',
	closed: 'closed'
};

/** A timeline entry in one plain line. */
export function logLine(i: TimelineItem): LogLine {
	switch (i.kind) {
		case 'event':
			return {
				at: i.at,
				text: i.text,
				open: i.event === 'pr-ready' || i.pr !== null ? 'changes' : null
			};
		case 'status':
			return { at: i.at, text: plainStatus(i.state, i.text), open: null };
		case 'preview':
			return { at: i.at, text: `Live preview at ${host(i.url)}`, open: 'preview' };
		case 'talk':
			return {
				at: i.at,
				text: `${PARTY_LABEL[i.entry.from]}: ${i.entry.title}`,
				open: i.entry.kind === 'review' ? 'timeline' : 'chat'
			};
		case 'shots':
			return {
				at: i.at,
				text: `${plural(i.shots.length, 'screenshot')} saved`,
				open: 'screenshots'
			};
		case 'run':
			return {
				at: i.at,
				text: `Run ${i.run.n}${i.run.basis ? `: ${i.run.basis}` : ''} (${RUN_WORDS[i.run.outcome] ?? i.run.outcome})`,
				open: 'timeline'
			};
		case 'validation':
			return { at: i.at, text: i.run.text, open: 'timeline' };
	}
}

/** A stage's entries as the logbook shows them: the latest `keep`, and how many earlier ones fold. */
export function stageLines(
	items: TimelineItem[],
	keep = LOG_KEEP
): { lines: LogLine[]; earlier: number } {
	const lines = items.map(logLine).filter((l) => l.text.trim());
	return { lines: lines.slice(-keep), earlier: Math.max(0, lines.length - keep) };
}
