/**
 * Which side of the Firstmate page the On deck rail docks to, kept in this browser.
 * On the left (the default) it sits next to the left-hand menu with the chat on the right;
 * with At sea on, its column (On deck or the fleet at sea) starts on the right instead.
 */
export const RAIL_SIDE_KEY = 'wheelhouse-ondeck-side';

export type RailSide = 'left' | 'right';

/** The side as stored, else `fallback` (the left unless said otherwise). */
export function parseRailSide(raw: string | null, fallback: RailSide = 'left'): RailSide {
	return raw === 'right' || raw === 'left' ? raw : fallback;
}

class HomeLayout {
	side = $state<RailSide>('left');

	/** Reads the side the captain chose, else `fallback`. */
	load(fallback: RailSide = 'left') {
		this.side = fallback;
		try {
			this.side = parseRailSide(localStorage.getItem(RAIL_SIDE_KEY), fallback);
		} catch {
			// storage unavailable: the default side
		}
	}

	swap() {
		this.side = this.side === 'left' ? 'right' : 'left';
		try {
			localStorage.setItem(RAIL_SIDE_KEY, this.side);
		} catch {
			// storage unavailable: the side lasts for this page only
		}
	}
}

export const homeLayout = new HomeLayout();
