import { describe, expect, it } from 'vitest';
import type { SoundingsCard } from '../soundings';
import type { BridgeMessage } from '../types';
import { askId, askNote, askStatus, otherAsks, PICKUP_MS, REPLY_MS } from './soundings';

const SENT = Date.parse('2026-12-04T10:00:00.000Z');
const card: SoundingsCard = {
	id: 'r1',
	at: '2026-12-04T09:58:00.000Z',
	headline: 'The startup disk is nearly full.',
	title: 'Disk nearly full',
	cause: 'Old worktrees.',
	fix: 'Prune them.',
	more: 1
};
const message = (o: Partial<BridgeMessage> = {}): BridgeMessage => ({
	requestId: askId(card),
	text: askNote(card),
	taskId: null,
	submittedAt: new Date(SENT).toISOString(),
	delivery: 'delivered',
	deliveryDetail: null,
	acknowledged: null,
	noteId: 'n1',
	reply: null,
	...o
});

describe('asking Firstmate about a Soundings report', () => {
	it('asks once per report, with the headline, cause and fix', () => {
		expect(askId(card)).toBe('wh-soundings-report-r1');
		const note = askNote(card);
		expect(note).toContain('wants a look: The startup disk is nearly full.');
		expect(note).toContain('Likely cause: Old worktrees.');
		expect(note).toContain('Suggested fix: Prune them.');
		expect(note).toContain('/health?tab=findings');
		expect(note).toContain('Reply to this note');
	});

	it('follows it from sent, to Firstmate having it, to its reply', () => {
		expect(askStatus(message({ delivery: 'sending' }), SENT).state).toBe('sending');
		expect(askStatus(message(), SENT + 60_000)).toMatchObject({ state: 'sent', tone: 'busy' });
		expect(askStatus(message({ acknowledged: true }), SENT + 60_000)).toMatchObject({
			state: 'seen',
			text: 'Firstmate has it and is looking into it'
		});
		expect(
			askStatus(
				message({ acknowledged: true, reply: { body: 'Pruned 12 worktrees.', at: null } }),
				SENT
			)
		).toMatchObject({ state: 'answered', tone: 'ok', reply: 'Pruned 12 worktrees.' });
		expect(
			askStatus(message({ delivery: 'failed', deliveryDetail: 'Inbox missing' }), SENT)
		).toMatchObject({ state: 'failed', text: 'Inbox missing', tone: 'fail' });
	});

	it('says plainly when no answer has come', () => {
		expect(askStatus(message(), SENT + PICKUP_MS + 2 * 60_000)).toEqual({
			state: 'unheard',
			text: 'No response yet: Firstmate has not picked it up in 12 minutes',
			tone: 'warn',
			reply: null
		});
		expect(askStatus(message({ acknowledged: true }), SENT + REPLY_MS - 1).state).toBe('seen');
		expect(askStatus(message({ acknowledged: true }), SENT + 3 * 3600_000)).toMatchObject({
			state: 'quiet',
			text: 'No reply yet: Firstmate took it 3 hours ago and has not answered',
			tone: 'warn'
		});
	});

	it('gives asks from the Health page or the bell cards of their own, not the chat’s report cards’', () => {
		const fromHealth = message({ requestId: 'wh-soundings-abc123', text: 'Please look.' });
		const other = message({ requestId: 'wh-123', text: 'Unrelated.' });
		expect(otherAsks([message(), fromHealth, other], [card]).map((a) => a.id)).toEqual([
			'wh-soundings-abc123'
		]);
		// A report's ask whose card is gone still shows.
		expect(otherAsks([message()], []).map((a) => a.id)).toEqual(['wh-soundings-report-r1']);
	});
});
