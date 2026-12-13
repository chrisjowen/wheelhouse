/**
 * The chat's Health thread: Soundings' report cards, the asks sent to
 * Firstmate from Soundings, and Firstmate's replies to them (filed by its
 * `<!-- project: health -->` marker) read together in a thread of their own,
 * kept out of All conversation and listed on the task rail with how many
 * findings are still open. The captain clears the thread (everything in it so
 * far is handled, drawn again only when asked) or dismisses one finding at a
 * time; Soundings keeps both (SoundingsChat). Pure, so it is unit-tested.
 */
import type { SoundingsChat } from '../soundings';
import type { BridgeMessage } from '../types';
import { otherAsks } from './soundings';

/** The Health thread's topic, as Firstmate's marker names it: `<!-- project: health -->`. */
export const HEALTH = 'health';

/** A finding in the thread: a report card (its id) or an ask (its request id). */
export interface HealthItem {
	id: string;
	at: string;
}

type Tidy = Pick<SoundingsChat, 'clearedAt' | 'dismissed'>;

/** Whether the thread was cleared after this time (an unreadable time counts as before). */
export function clearedAfter(at: string | null, tidy: Pick<Tidy, 'clearedAt'>): boolean {
	if (!tidy.clearedAt) return false;
	const t = at ? Date.parse(at) : NaN;
	return Number.isNaN(t) || t <= Date.parse(tidy.clearedAt);
}

/** Whether a finding is handled: dismissed, or in the thread before it was cleared. */
export function handled(item: HealthItem, tidy: Tidy): boolean {
	return tidy.dismissed.includes(item.id) || clearedAfter(item.at, tidy);
}

/** The findings still open, oldest first. */
export function openFindings(items: readonly HealthItem[], tidy: Tidy): HealthItem[] {
	return items.filter((i) => !handled(i, tidy));
}

/** Every finding the thread holds while Soundings is on: its report cards and its asks, oldest first. */
export function healthItems(
	chat: Pick<SoundingsChat, 'on' | 'cards'>,
	messages: BridgeMessage[]
): HealthItem[] {
	if (!chat.on) return [];
	return [
		...chat.cards.map((c) => ({ id: c.id, at: c.at })),
		...otherAsks(messages, chat.cards).map((a) => ({ id: a.id, at: a.at }))
	].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
