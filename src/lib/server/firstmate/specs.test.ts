import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readPatch, SpecStore } from './specs';

let dir: string;
let file: string;
beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), 'wh-specs-'));
	file = path.join(dir, 'state', 'spec-conversations.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('SpecStore', () => {
	it('keeps conversations across a restart', async () => {
		const a = await SpecStore.open(file, '/home/fm');
		const s = await a.create({ project: 'wheelhouse' }, new Date('2026-12-15T10:00:00Z'));
		await a.update(s.id, {
			title: 'Offline Logbook',
			draft: '# T',
			draftAt: '2026-12-15T10:05:00Z'
		});
		const b = await SpecStore.open(file, '/home/fm');
		expect(b.get(s.id)).toMatchObject({
			title: 'Offline Logbook',
			project: 'wheelhouse',
			status: 'open',
			draft: '# T',
			createdAt: '2026-12-15T10:00:00.000Z'
		});
	});

	it('removes with a time, and brings back', async () => {
		const a = await SpecStore.open(file, '/home/fm');
		const s = await a.create();
		const gone = await a.update(s.id, { status: 'removed' }, new Date('2026-12-15T12:00:00Z'));
		expect(gone?.removedAt).toBe('2026-12-15T12:00:00.000Z');
		expect(a.removed()).toEqual([s.id]);
		expect((await a.update(s.id, { status: 'open' }))?.removedAt).toBeNull();
		expect(a.removed()).toEqual([]);
		expect(await a.update('spec-nope00', { title: 'x' })).toBeNull();
	});

	it('reads nothing from a missing file', async () => {
		expect((await SpecStore.open(path.join(dir, 'none.json'), '/h')).list()).toEqual([]);
	});
});

describe('readPatch', () => {
	it('takes what the captain can change, and refuses the rest', () => {
		expect(readPatch({ title: ' T ', project: null, after: 'remove' })).toEqual({
			title: 'T',
			project: null,
			after: 'remove'
		});
		expect(readPatch({ status: 'gone' })).toBeTypeOf('string');
		expect(readPatch({ project: '../etc' })).toBeTypeOf('string');
		expect(readPatch({ taskId: 'a b' })).toBeTypeOf('string');
		expect(readPatch({ askedAt: 'soon' })).toBeTypeOf('string');
	});
});
