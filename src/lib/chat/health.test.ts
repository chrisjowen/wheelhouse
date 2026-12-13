import { describe, expect, it } from 'vitest';
import type { BridgeMessage } from '../types';
import { clearedAfter, handled, healthItems, openFindings } from './health';

const tidy = (clearedAt: string | null = null, dismissed: string[] = []) => ({
	clearedAt,
	dismissed
});
const card = (id: string, at: string) => ({
	id,
	at,
	headline: id,
	title: null,
	cause: null,
	fix: null,
	more: 0
});
const ask = (requestId: string, submittedAt: string) =>
	({ requestId, submittedAt, text: 'Soundings sees…' }) as BridgeMessage;

describe('the Health thread', () => {
	it('holds the report cards and asks while Soundings is on, oldest first', () => {
		const messages = [
			ask('wh-soundings-a', '2026-12-01T10:05:00Z'),
			ask('other', '2026-12-01T10:06:00Z')
		];
		const on = { on: true, cards: [card('r1', '2026-12-01T10:10:00Z')] };
		expect(healthItems(on, messages).map((i) => i.id)).toEqual(['wh-soundings-a', 'r1']);
		expect(healthItems({ ...on, on: false }, messages)).toEqual([]);
	});

	it('counts what came after a clear and was not dismissed as open', () => {
		const items = [
			{ id: 'a', at: '2026-12-01T10:00:00Z' },
			{ id: 'b', at: '2026-12-01T11:00:00Z' },
			{ id: 'c', at: '2026-12-01T12:00:00Z' }
		];
		expect(openFindings(items, tidy()).map((i) => i.id)).toEqual(['a', 'b', 'c']);
		expect(openFindings(items, tidy('2026-12-01T10:30:00Z', ['c'])).map((i) => i.id)).toEqual([
			'b'
		]);
		expect(handled(items[0], tidy(null, ['a']))).toBe(true);
	});

	it('treats an unreadable time as before the clear, and nothing as cleared without one', () => {
		expect(clearedAfter(null, tidy('2026-12-01T10:00:00Z'))).toBe(true);
		expect(clearedAfter('2026-12-01T09:00:00Z', tidy())).toBe(false);
	});
});
