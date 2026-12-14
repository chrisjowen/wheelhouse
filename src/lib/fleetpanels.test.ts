import { describe, expect, it } from 'vitest';
import { ageText, sinceText } from './fleetpanels';

describe('Fleet panels', () => {
	it('says how long ago, from an age or a timestamp', () => {
		expect(ageText(null)).toBeNull();
		expect(ageText(30)).toBe('just now');
		expect(ageText(3 * 86400)).toBe('3 d ago');
		const now = Date.parse('2026-12-05T06:00:00.000Z');
		expect(sinceText('2026-12-05T04:00:00.000Z', now)).toBe('2 h ago');
		expect(sinceText('not a date', now)).toBeNull();
		expect(sinceText(null, now)).toBeNull();
	});
});
