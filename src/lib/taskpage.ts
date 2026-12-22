import type { Strand } from './tasktimeline';
import type { PassageStep, TaskEvidence, TaskSummary } from './types';

/**
 * The task page's layout rules: which tabs it shows, in what order, which one
 * opens, and the one line a folded stage of the timeline shows. Pure, so they
 * are unit-tested.
 */

export type TaskTab = { id: string; label: string; count?: number };

export const TIMELINE = 'timeline';
/**
 * The tab a task page opens on: its Overview, the passage across the top, the
 * key facts and the whole timeline under it. Its id is still `timeline`, so
 * links to the Timeline keep working.
 */
export const DEFAULT_TAB = TIMELINE;

/**
 * Tabs the page used to have, whose content is now part of the Overview, so
 * an old link (`?tab=stages`, `talk`, `checks`, `log`, `overview` or
 * `passage`) still lands on it: the conversation's link with the timeline
 * showing only the conversation, the checks' link at the Checks section.
 */
export const MERGED_TABS: Record<string, { strand?: Strand; anchor?: string }> = {
	stages: {},
	talk: { strand: 'talk' },
	checks: { anchor: 'checks' },
	log: {},
	overview: {},
	passage: {}
};

/**
 * The tabs across the top of the page, in order: the Overview (its passage,
 * key facts and whole story in one), Chat (the worker's own conversation,
 * where the captain can chat with crew), Live preview only while one is
 * reported, the files changed, the docs, the screenshots and each plugin's
 * section (counted when there is something in them).
 */
export function taskTabs(o: {
	preview: boolean;
	shots: number;
	files: number;
	docs: number;
	plugins: { key: string; title: string }[];
}): TaskTab[] {
	const counted = (n: number) => (n ? { count: n } : {});
	return [
		{ id: TIMELINE, label: 'Overview' },
		{ id: 'chat', label: 'Chat' },
		...(o.preview ? [{ id: 'preview', label: 'Live preview' }] : []),
		{ id: 'changes', label: 'Changes', ...counted(o.files) },
		{ id: 'docs', label: 'Docs', ...counted(o.docs) },
		{ id: 'screenshots', label: 'Screenshots', ...counted(o.shots) },
		...o.plugins.map((p) => ({ id: `plugin:${p.key}`, label: p.title }))
	];
}

/**
 * A task's tabs as the home page's focus on it shows them, under the
 * Firstmate chat's own switch: the worker's conversation read as the crew's.
 */
export const focusTabs = (tabs: TaskTab[]): TaskTab[] =>
	tabs.map((t) => (t.id === 'chat' ? { ...t, label: 'Crew' } : t));

/** The views in the panel's order; the rest keep theirs after them. */
const PANEL_FIRST = [TIMELINE, 'preview', 'changes', 'chat', 'docs', 'screenshots'];

/**
 * The focused task's panel's tabs, across its top on a wide screen: the
 * Overview, what the work shows (Live preview, Changes, Crew, Docs,
 * Screenshots) and each plugin's.
 */
export function panelTabs(views: TaskTab[]): TaskTab[] {
	const rank = (id: string) => {
		const i = PANEL_FIRST.indexOf(id);
		return i < 0 ? PANEL_FIRST.length : i;
	};
	return views
		.map((t, i) => ({ t, i }))
		.sort((a, b) => rank(a.t.id) - rank(b.t.id) || a.i - b.i)
		.map((x) => x.t);
}

/**
 * How long something has been under way, from when it started to `now`
 * (epoch ms), in the few words a live line needs: "under a minute", "12m",
 * "1h 5m", "2d 3h". Null when the start is unknown.
 */
export function underWay(since: string | null, now: number): string | null {
	const t = since ? Date.parse(since) : NaN;
	if (Number.isNaN(t)) return null;
	const m = Math.floor(Math.max(0, now - t) / 60_000);
	if (m < 1) return 'under a minute';
	if (m < 60) return `${m}m`;
	const h = Math.floor(m / 60);
	if (h < 24) return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
	const d = Math.floor(h / 24);
	return h % 24 ? `${d}d ${h % 24}h` : `${d}d`;
}

/**
 * The tab a `?tab=` value asks for, when the page has it; an old tab's content
 * is in the Overview; anything else opens the Overview.
 */
export const pickTab = (want: string | null, tabs: TaskTab[]): string =>
	want && tabs.some((t) => t.id === want)
		? want
		: want && MERGED_TABS[want]
			? TIMELINE
			: DEFAULT_TAB;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * The one plain line a folded stage shows: what its evidence came to, else
 * its note. Null when there is nothing worth a line.
 */
export function stepGist(
	s: PassageStep,
	task: TaskSummary,
	ev: TaskEvidence | null
): string | null {
	if (s.state === 'skipped') return s.note;
	if (s.state === 'upcoming') return null;
	const parts: string[] = [];
	for (const id of s.evidence) {
		if (id === 'files' && ev?.files.available) {
			const n = ev.files.value.total;
			parts.push(n ? `${plural(n, 'file')} changed` : 'No changes yet');
		} else if (id === 'pr' && (ev?.pr.available || task.pr)) {
			const pr = ev?.pr.available ? ev.pr.value : null;
			const n = pr?.number ?? task.pr?.number ?? null;
			const state = pr ? (pr.draft ? 'draft' : pr.state) : null;
			parts.push(`Pull request${n ? ` #${n}` : ''}${state ? ` ${state}` : ''}`);
		} else if (id === 'screenshots' && ev?.screenshots.available && ev.screenshots.value.length) {
			parts.push(plural(ev.screenshots.value.length, 'screenshot'));
		} else if (id === 'report' && ev?.report.available) {
			parts.push('Report written');
		} else if (id === 'validation' && s.state === 'done') {
			parts.push('Checks passed');
		}
	}
	return parts.length ? parts.join(' · ') : s.note;
}

/** A pull request's state in a word or two, as the overview and the Pull request stage say it. */
export const prState = (s: string | null, draft: boolean | null): string =>
	draft
		? 'draft'
		: s === 'merged'
			? 'merged'
			: s === 'closed'
				? 'closed'
				: s === 'open'
					? 'open'
					: (s ?? 'state unknown');
