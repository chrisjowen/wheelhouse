import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MATE_NAMES_FILE, readMateNames, saveMateName } from './matenames';

describe('saved second mate display names', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'wh-matenames-'));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('reads none before any is saved, or from a broken file', async () => {
		expect(await readMateNames(dir)).toEqual({});
		await writeFile(path.join(dir, MATE_NAMES_FILE), '{not json');
		expect(await readMateNames(dir)).toEqual({});
	});

	it('saves a name in Wheelhouse’s config, and clears it again', async () => {
		expect(await saveMateName('hostinger-mate', '  Hostinger box ', dir)).toEqual({
			'hostinger-mate': 'Hostinger box'
		});
		expect(await saveMateName('docket', 'Docket', dir)).toEqual({
			'hostinger-mate': 'Hostinger box',
			docket: 'Docket'
		});
		expect(JSON.parse(await readFile(path.join(dir, MATE_NAMES_FILE), 'utf8'))).toEqual({
			'hostinger-mate': 'Hostinger box',
			docket: 'Docket'
		});
		expect(await saveMateName('hostinger-mate', '', dir)).toEqual({ docket: 'Docket' });
		// Naming it its own id is no name at all.
		expect(await saveMateName('docket', 'docket', dir)).toEqual({});
		expect(await readMateNames(dir)).toEqual({});
	});

	it('refuses an id no second mate can have', async () => {
		await expect(saveMateName('../registry', 'x', dir)).rejects.toThrow(/not a second mate/);
		await expect(saveMateName('Hostinger', 'x', dir)).rejects.toThrow(/not a second mate/);
		expect(await readMateNames(dir)).toEqual({});
	});
});
