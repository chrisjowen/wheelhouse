import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyKnowledgePrefs } from '../../knowledge';
import {
	changePrefs,
	parseChange,
	parsePrefs,
	prefsFile,
	PREFS_SCHEMA,
	readPrefs
} from './knowledge-prefs';

/** The captain's team knowledge choices on this ship: checked as read, and changed only as asked. */

const NOW = new Date('2026-12-05T10:00:00Z');

describe('parsePrefs', () => {
	it('falls back to the defaults for anything it cannot read', () => {
		expect(parsePrefs(null)).toEqual(emptyKnowledgePrefs());
		expect(parsePrefs({ schema: 'other', worksFor: 'x' })).toEqual(emptyKnowledgePrefs());
		expect(
			parsePrefs({
				schema: PREFS_SCHEMA,
				worksFor: '../etc',
				habits: { search: false, file: 'yes' },
				sources: ['wheelhouse', '../x', 'wheelhouse', 3],
				surveyedAt: 'soon'
			})
		).toEqual({
			worksFor: null,
			habits: { search: false, file: true, report: true },
			habitsAt: null,
			sources: ['wheelhouse'],
			surveyedAt: null
		});
	});
});

describe('parseChange', () => {
	it('applies each field asked for, stamping habits and the survey', () => {
		const c = parseChange({
			worksFor: 'core',
			habits: { search: true, file: false, report: true },
			sources: ['a', 'b'],
			surveyed: true
		});
		expect(c.ok).toBe(true);
		if (!c.ok) return;
		expect(c.apply(emptyKnowledgePrefs(), NOW)).toEqual({
			worksFor: 'core',
			habits: { search: true, file: false, report: true },
			habitsAt: NOW.toISOString(),
			sources: ['a', 'b'],
			surveyedAt: NOW.toISOString()
		});
	});

	it('refuses a field that does not check, and an empty change', () => {
		expect(parseChange({}).ok).toBe(false);
		expect(parseChange({ worksFor: 'Bad Slug' }).ok).toBe(false);
		expect(parseChange({ habits: { search: true } }).ok).toBe(false);
		expect(parseChange({ sources: ['ok', '../no'] }).ok).toBe(false);
		expect(parseChange({ surveyed: false }).ok).toBe(false);
		expect(parseChange([]).ok).toBe(false);
	});
});

describe('the prefs file', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'wh-prefs-'));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('reads the defaults until something is saved, then keeps each change', async () => {
		expect(await readPrefs(dir)).toEqual(emptyKnowledgePrefs());
		const c = parseChange({ worksFor: 'core' });
		if (!c.ok) throw new Error(c.error);
		await changePrefs(dir, c.apply, NOW);
		const d = parseChange({ sources: ['wheelhouse'] });
		if (!d.ok) throw new Error(d.error);
		const after = await changePrefs(dir, d.apply, NOW);
		expect(after).toMatchObject({ worksFor: 'core', sources: ['wheelhouse'] });
		expect(await readPrefs(dir)).toEqual(after);
		expect(JSON.parse(await readFile(prefsFile(dir), 'utf8')).schema).toBe(PREFS_SCHEMA);
	});

	it('reads the defaults from a broken file', async () => {
		await writeFile(prefsFile(dir), '{not json');
		expect(await readPrefs(dir)).toEqual(emptyKnowledgePrefs());
	});
});
