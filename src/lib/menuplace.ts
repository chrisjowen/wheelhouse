/**
 * Where a menu opened from a button goes on screen: right-aligned under the
 * button, flipped above it when there is no room below, and kept inside the
 * viewport. Coordinates are the viewport's, for a `position: fixed` menu (one in
 * the top layer, clear of any `overflow: hidden` box it was opened from).
 */
export type Box = { top: number; bottom: number; left: number; right: number };
export type Placement = { top: number; left: number; side: 'below' | 'above' };

/** The space kept between the menu and the button, and the viewport's edges. */
export const GAP = 6;

export function placeMenu(
	button: Box,
	menu: { width: number; height: number },
	viewport: { width: number; height: number }
): Placement {
	const below = viewport.height - button.bottom - GAP;
	const above = button.top - GAP;
	const side = menu.height + GAP <= below || below >= above ? 'below' : 'above';
	const rawTop = side === 'below' ? button.bottom + GAP : button.top - GAP - menu.height;
	const top = clamp(rawTop, GAP, viewport.height - GAP - menu.height);
	const left = clamp(button.right - menu.width, GAP, viewport.width - GAP - menu.width);
	return { top, left, side };
}

/** `value` within [min, max]; when the range is empty (a menu bigger than the screen), `min`. */
function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(value, max));
}
