import { describe, expect, it } from 'vitest';
import {
	MATE_NAME_MAX,
	cleanMateName,
	mateLabel,
	mateTitle,
	nameMates,
	parseMateNames
} from './matenames';

describe('second mate display names', () => {
	const names = { 'hostinger-mate': 'Hostinger box' };

	it('shows the display name, else the id', () => {
		expect(mateLabel('hostinger-mate', names)).toBe('Hostinger box');
		expect(mateLabel('docket', names)).toBe('docket');
		expect(mateLabel('docket', null)).toBe('docket');
	});

	it('keeps the id beside the name for a tooltip', () => {
		expect(mateTitle('hostinger-mate', names)).toBe('Hostinger box (hostinger-mate)');
		expect(mateTitle('docket', names)).toBe('docket');
	});

	it('makes a typed name one plain line, no longer than the limit', () => {
		expect(cleanMateName('  Hostinger\n\tbox  ')).toBe('Hostinger box');
		expect(cleanMateName('a​b')).toBe('a b');
		expect(cleanMateName('x'.repeat(60))).toHaveLength(MATE_NAME_MAX);
		expect(cleanMateName('   ')).toBe('');
	});

	it('keeps only names that say something other than the id', () => {
		expect(
			parseMateNames({ a: ' Alpha ', b: '', c: 7, d: 'd', 'hostinger-mate': 'Hostinger box' })
		).toEqual({ a: 'Alpha', 'hostinger-mate': 'Hostinger box' });
		expect(parseMateNames(['x'])).toEqual({});
		expect(parseMateNames(null)).toEqual({});
	});

	it('names a second mate in the server’s words, and only a whole id', () => {
		expect(nameMates('Second mate hostinger-mate', names)).toBe('Second mate Hostinger box');
		expect(nameMates('brief.md in second mate hostinger-mate’s home', names)).toBe(
			'brief.md in second mate Hostinger box’s home'
		);
		expect(nameMates('Second mate hostinger-mate-2', names)).toBe('Second mate hostinger-mate-2');
		expect(nameMates('Second mate docket', names)).toBe('Second mate docket');
		expect(nameMates('hostinger-mate is busy', names)).toBe('hostinger-mate is busy');
	});
});
