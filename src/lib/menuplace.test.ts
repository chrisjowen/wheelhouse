import { describe, expect, it } from 'vitest';
import { GAP, placeMenu } from './menuplace';

const viewport = { width: 1000, height: 800 };
const menu = { width: 320, height: 200 };
const button = (top: number, right = 900) => ({ top, bottom: top + 28, left: right - 80, right });

describe('placeMenu', () => {
	it('opens below the button, right-aligned to it, when there is room', () => {
		expect(placeMenu(button(100), menu, viewport)).toEqual({
			top: 128 + GAP,
			left: 900 - 320,
			side: 'below'
		});
	});

	it('opens above the button when there is no room below', () => {
		const at = placeMenu(button(700), menu, viewport);
		expect(at.side).toBe('above');
		expect(at.top).toBe(700 - GAP - 200);
	});

	it('stays below when there is no room either way but more below, kept on screen', () => {
		const at = placeMenu(button(300), { width: 320, height: 700 }, viewport);
		expect(at.side).toBe('below');
		expect(at.top + 700).toBeLessThanOrEqual(800 - GAP);
	});

	it('keeps the menu inside the viewport when the button is near the left edge', () => {
		expect(placeMenu(button(100, 60), menu, viewport).left).toBe(GAP);
	});

	it('pins a menu wider than a phone screen to its left edge', () => {
		expect(placeMenu(button(100, 300), menu, { width: 300, height: 800 }).left).toBe(GAP);
	});
});
