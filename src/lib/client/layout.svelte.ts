/**
 * Which side of the Firstmate page the On deck rail docks to, kept in this browser.
 * On the left (the default) it sits next to the left-hand menu with the chat on the right.
 */
export const RAIL_SIDE_KEY = 'wheelhouse-ondeck-side';
/** How the task rail shows while a task is focused, kept in this browser. */
export const FOCUS_RAIL_KEY = 'wheelhouse-focus-rail';
/** Whether the focused task's panel is folded to its tab strip, kept in this browser. */
export const LOGBOOK_FOLDED_KEY = 'wheelhouse-logbook-folded';
/** Whether the focused task's panel is widened to leave the chat its least, kept in this browser. */
export const PANEL_WIDENED_KEY = 'wheelhouse-panel-widened';

export type RailSide = 'left' | 'right';

/**
 * The task rail while a task is focused: a strip of icons (the default), out
 * of the way and slid over the page on asking, or in full as with nothing focused.
 */
export type FocusRail = 'strip' | 'slide' | 'full';

export const FOCUS_RAIL: { id: FocusRail; label: string; hint: string }[] = [
	{
		id: 'strip',
		label: 'Icon strip',
		hint: 'A narrow strip of task icons with their passage; the full rail slides out on asking.'
	},
	{
		id: 'slide',
		label: 'Slide-over',
		hint: 'Hidden, for the most room; the rail slides out over the page on asking.'
	},
	{
		id: 'full',
		label: 'Full',
		hint: 'The whole rail stays beside the chat, as with no task focused.'
	}
];

/** The side as stored: `right` only when set so, else the default left. */
export function parseRailSide(raw: string | null): RailSide {
	return raw === 'right' ? 'right' : 'left';
}

/** The focused rail as stored: a known choice, else the icon strip. */
export function parseFocusRail(raw: string | null): FocusRail {
	return raw === 'slide' || raw === 'full' ? raw : 'strip';
}

function store(key: string, value: string) {
	try {
		localStorage.setItem(key, value);
	} catch {
		// storage unavailable: the choice lasts for this page only
	}
}

class HomeLayout {
	side = $state<RailSide>('left');
	focusRail = $state<FocusRail>('strip');
	logbookFolded = $state(false);
	panelWidened = $state(false);

	load() {
		try {
			this.side = parseRailSide(localStorage.getItem(RAIL_SIDE_KEY));
			this.focusRail = parseFocusRail(localStorage.getItem(FOCUS_RAIL_KEY));
			this.logbookFolded = localStorage.getItem(LOGBOOK_FOLDED_KEY) === '1';
			this.panelWidened = localStorage.getItem(PANEL_WIDENED_KEY) === '1';
		} catch {
			// storage unavailable: the defaults
		}
	}

	swap() {
		this.side = this.side === 'left' ? 'right' : 'left';
		store(RAIL_SIDE_KEY, this.side);
	}

	setFocusRail(mode: FocusRail) {
		this.focusRail = mode;
		store(FOCUS_RAIL_KEY, mode);
	}

	foldLogbook(folded: boolean) {
		this.logbookFolded = folded;
		store(LOGBOOK_FOLDED_KEY, folded ? '1' : '0');
	}

	widenPanel(widened: boolean) {
		this.panelWidened = widened;
		store(PANEL_WIDENED_KEY, widened ? '1' : '0');
	}
}

export const homeLayout = new HomeLayout();
