import { beforeEach, describe, expect, it } from 'vitest';
import {
	FOCUS_RAIL_KEY,
	homeLayout,
	LOGBOOK_FOLDED_KEY,
	PANEL_WIDENED_KEY,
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

	it('clears a rail choice an older Wheelhouse kept: the rail is always in full', () => {
		localStorage.setItem(FOCUS_RAIL_KEY, 'strip');
		homeLayout.load();
		expect(localStorage.getItem(FOCUS_RAIL_KEY)).toBeNull();
	});

	it('remembers the folded logbook in this browser', () => {
		homeLayout.load();
		expect(homeLayout.logbookFolded).toBe(false);
		homeLayout.foldLogbook(true);
		expect(localStorage.getItem(LOGBOOK_FOLDED_KEY)).toBe('1');
		homeLayout.logbookFolded = false;
		homeLayout.load();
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
