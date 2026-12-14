/**
 * What the Fleet pages' panels share: a pill's look and how long ago something was.
 */

/** A pill's look: on and well, waiting on the captain, quiet or off, or in trouble. */
export type PanelTone = 'ok' | 'need' | 'idle' | 'trouble';

/** "12 min ago" from an age in seconds; null when unknown. */
export function ageText(seconds: number | null | undefined): string | null {
	if (seconds === null || seconds === undefined || !Number.isFinite(seconds)) return null;
	if (seconds < 60) return 'just now';
	const minutes = Math.round(seconds / 60);
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 24) return `${hours} h ago`;
	const days = Math.round(hours / 24);
	return `${days} d ago`;
}

/** The same from a timestamp. */
export const sinceText = (iso: string | null | undefined, now: number): string | null => {
	const at = iso ? Date.parse(iso) : NaN;
	return Number.isNaN(at) ? null : ageText(Math.max(0, (now - at) / 1000));
};
