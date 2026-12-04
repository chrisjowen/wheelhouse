import { describe, expect, it } from 'vitest';
import {
	MATE_NAME_MAX,
	cleanMateName,
	mateLabel,
	mateMention,
	nameMates,
	parseMateNames
} from './matenames';

describe('second mate aliases', () => {
	const names = { docket: 'Captin Birdseye' };

	it('leads with the real name and shows the alias after it, else the real name alone', () => {
		expect(mateLabel('docket', names)).toBe('docket · Captin Birdseye');
		expect(mateLabel('hostinger-mate', names)).toBe('hostinger-mate');
		expect(mateLabel('docket', {})).toBe('docket');
		expect(mateLabel('docket', null)).toBe('docket');
	});

	it('names it in running words with the alias in brackets', () => {
		expect(mateMention('docket', names)).toBe('docket (Captin Birdseye)');
		expect(mateMention('hostinger-mate', names)).toBe('hostinger-mate');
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

	it('adds the alias after a whole id in the server’s words, keeping the id', () => {
		expect(nameMates('Second mate docket', names)).toBe('Second mate docket (Captin Birdseye)');
		expect(nameMates('brief.md in second mate docket’s home', names)).toBe(
			'brief.md in second mate docket (Captin Birdseye)’s home'
		);
		expect(nameMates('Second mate docket-2', names)).toBe('Second mate docket-2');
		expect(nameMates('Second mate hostinger-mate', names)).toBe('Second mate hostinger-mate');
		expect(nameMates('docket is busy', names)).toBe('docket is busy');
	});
});
