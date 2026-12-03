/**
 * Soundings in the Firstmate chat: asking Firstmate to look into a report
 * that wants a look, and following that ask (and the ones sent from the
 * Health page or the ship's bell) from sent, to Firstmate having it, to its
 * reply, saying plainly when no answer has come. The asks are ordinary notes
 * to Firstmate's inbox, read back from Wheelhouse's own record of the
 * messages it sent. Pure, so it is unit-tested.
 */
import { FINDINGS_PAGE, type SoundingsCard } from '../soundings';
import type { BridgeMessage } from '../types';

/** Every ask Soundings sends starts with this request id (the Health page's and the bell's too). */
export const SOUNDINGS_ASK = 'wh-soundings-';

/** A report card's ask: one per report, so asking twice sends nothing new. */
export const askId = (card: Pick<SoundingsCard, 'id'>) => `${SOUNDINGS_ASK}report-${card.id}`;

/** Firstmate has not taken the note from its inbox this long after it was sent: say so. */
export const PICKUP_MS = 10 * 60_000;
/** Firstmate took it but has not replied this long after it was sent: say so. */
export const REPLY_MS = 30 * 60_000;

/** What Firstmate is asked about a report. */
export function askNote(card: SoundingsCard): string {
	const lines = [
		`Soundings (Wheelhouse's health check) wrote a report that wants a look: ${card.headline}`
	];
	if (card.cause) lines.push(`Likely cause: ${card.cause}`);
	if (card.fix) lines.push(`Suggested fix: ${card.fix}`);
	if (card.more)
		lines.push(`The report has ${card.more} more on the Health page (${FINDINGS_PAGE}).`);
	lines.push(
		'Please look into it, tell me what you find and what you would do, and ask me before stopping or deleting anything. Reply to this note when you have looked.'
	);
	return lines.join('\n');
}

export type AskTone = 'busy' | 'ok' | 'warn' | 'fail';

export interface AskStatus {
	state: 'sending' | 'failed' | 'sent' | 'unheard' | 'seen' | 'quiet' | 'answered';
	/** In plain words. */
	text: string;
	tone: AskTone;
	/** Firstmate's reply, once it gave one. */
	reply: string | null;
}

const minutes = (ms: number) => {
	const m = Math.max(1, Math.round(ms / 60_000));
	return m >= 120 ? `${Math.round(m / 60)} hours` : `${m} minute${m === 1 ? '' : 's'}`;
};

/** Where an ask stands, from Wheelhouse's record of it, at `now`. */
export function askStatus(m: BridgeMessage, now: number): AskStatus {
	if (m.reply)
		return { state: 'answered', text: 'Firstmate replied', tone: 'ok', reply: m.reply.body };
	if (m.delivery === 'failed')
		return {
			state: 'failed',
			text: m.deliveryDetail || 'Not delivered',
			tone: 'fail',
			reply: null
		};
	if (m.delivery === 'sending' || m.delivery === 'uncertain')
		return { state: 'sending', text: 'Sending to Firstmate…', tone: 'busy', reply: null };
	const waited = now - Date.parse(m.submittedAt);
	if (m.acknowledged)
		return waited >= REPLY_MS
			? {
					state: 'quiet',
					text: `No reply yet: Firstmate took it ${minutes(waited)} ago and has not answered`,
					tone: 'warn',
					reply: null
				}
			: {
					state: 'seen',
					text: 'Firstmate has it and is looking into it',
					tone: 'busy',
					reply: null
				};
	return waited >= PICKUP_MS
		? {
				state: 'unheard',
				text: `No response yet: Firstmate has not picked it up in ${minutes(waited)}`,
				tone: 'warn',
				reply: null
			}
		: {
				state: 'sent',
				text: 'Sent to Firstmate, waiting for it to pick it up',
				tone: 'busy',
				reply: null
			};
}

/** An ask sent from Soundings elsewhere (the Health page, the bell), for a card of its own. */
export interface SoundingsAsk {
	id: string;
	at: string;
	message: BridgeMessage;
}

/** Soundings' asks not made from a report card in the chat, oldest first. */
export function otherAsks(messages: BridgeMessage[], cards: SoundingsCard[]): SoundingsAsk[] {
	const own = new Set(cards.map(askId));
	return messages
		.filter((m) => m.requestId.startsWith(SOUNDINGS_ASK) && !own.has(m.requestId))
		.map((m) => ({ id: m.requestId, at: m.submittedAt, message: m }));
}
