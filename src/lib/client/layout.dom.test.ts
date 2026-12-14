import { beforeEach, describe, expect, it } from 'vitest';
import {
	FOCUS_RAIL_KEY,
	homeLayout,
	LOGBOOK_FOLDED_KEY,
	PANEL_WIDENED_KEY,
	parseFocusRail,
	parseRailSide,
	RAIL_SIDE_KEY
} from './layout.svelte';

describe('the On deck rail side', () => {
	beforeEach(() => localStorage.clear());

	it('defaults to the left, and reads right only when set so', () => {
		expect(parseRailSide(null)).toBe('left');
		expect(parseRailSide('sideways')).toBe('left');
		expect(parseRailSide('right')).toBe('right');
	});

	it('swaps sides and remembers the choice in this browser', () => {
		homeLayout.load();
		expect(homeLayout.side).toBe('left');
		homeLayout.swap();
		expect(homeLayout.side).toBe('right');
		expect(localStorage.getItem(RAIL_SIDE_KEY)).toBe('right');
		homeLayout.side = 'left';
		homeLayout.load();
		expect(homeLayout.side).toBe('right');
	});
});

describe('the task rail and logbook while a task is focused', () => {
	beforeEach(() => localStorage.clear());

	it('defaults to the icon strip, and reads only a known choice', () => {
		expect(parseFocusRail(null)).toBe('strip');
		expect(parseFocusRail('wide')).toBe('strip');
		expect(parseFocusRail('slide')).toBe('slide');
		expect(parseFocusRail('full')).toBe('full');
	});

	it('remembers the rail and the folded logbook in this browser', () => {
		homeLayout.load();
		expect(homeLayout.focusRail).toBe('strip');
		expect(homeLayout.logbookFolded).toBe(false);
		homeLayout.setFocusRail('full');
		homeLayout.foldLogbook(true);
		expect(localStorage.getItem(FOCUS_RAIL_KEY)).toBe('full');
		expect(localStorage.getItem(LOGBOOK_FOLDED_KEY)).toBe('1');
		homeLayout.focusRail = 'strip';
		homeLayout.logbookFolded = false;
		homeLayout.load();
		expect(homeLayout.focusRail).toBe('full');
		expect(homeLayout.logbookFolded).toBe(true);
	});

	it('remembers a widened panel in this browser', () => {
		homeLayout.load();
		expect(homeLayout.panelWidened).toBe(false);
		homeLayout.widenPanel(true);
		expect(localStorage.getItem(PANEL_WIDENED_KEY)).toBe('1');
		homeLayout.panelWidened = false;
		homeLayout.load();
		expect(homeLayout.panelWidened).toBe(true);
	});
});
