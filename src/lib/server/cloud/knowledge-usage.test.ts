import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	appendUsage,
	classifyCall,
	pruneUsage,
	readUsage,
	readUsageEvents,
	usageFile
} from './knowledge-usage';

/** What Fleet → Knowledge counts of crews' calls to a team's knowledge: kinds and outcomes, never content. */

const AT = new Date('2026-12-05T10:00:00Z');
const call = (name: string, id = 1) => ({
	jsonrpc: '2.0',
	id,
	method: 'tools/call',
	params: { name, arguments: { query: 'where is sign-in?' } }
});
const ok = (result: unknown, id = 1) => [{ jsonrpc: '2.0', id, result }];
const text = (v: unknown) => ({ content: [{ type: 'text', text: JSON.stringify(v) }] });

describe('classifyCall', () => {
	it('counts a search that found something as a hit, and one that found nothing as a miss', () => {
		expect(
			classifyCall('payments', call('docket_search'), ok(text({ matches: [{ id: 'a' }] })), AT)
		).toEqual({ at: AT.toISOString(), team: 'payments', kind: 'search', outcome: 'hit' });
		expect(
			classifyCall('payments', call('docket_search'), ok(text({ matches: [] })), AT)?.outcome
		).toBe('miss');
		expect(
			classifyCall(
				'payments',
				call('docket_search'),
				ok({ structuredContent: { matches: [] } }),
				AT
			)?.outcome
		).toBe('miss');
	});

	it('counts a search whose answer it cannot read as found, since it answered', () => {
		expect(
			classifyCall(
				'payments',
				call('docket_search'),
				ok({ content: [{ type: 'text', text: 'prose' }] }),
				AT
			)?.outcome
		).toBe('hit');
	});

	it('counts reads and filings, and an error answer as a failure', () => {
		expect(classifyCall('t', call('docket_get'), ok(text({})), AT)?.kind).toBe('read');
		expect(classifyCall('t', call('docket_remember'), ok(text({})), AT)).toMatchObject({
			kind: 'file',
			outcome: 'filed'
		});
		expect(
			classifyCall('t', call('docket_remember'), ok({ isError: true, content: [] }), AT)?.outcome
		).toBe('error');
		expect(
			classifyCall(
				't',
				call('docket_search'),
				[{ jsonrpc: '2.0', id: 1, error: { code: -1, message: 'x' } }],
				AT
			)?.outcome
		).toBe('error');
	});

	it('leaves out what is not a tool call it counts', () => {
		expect(
			classifyCall('t', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, ok({}), AT)
		).toBeNull();
		expect(classifyCall('t', call('something_else'), ok({}), AT)).toBeNull();
		expect(
			classifyCall('t', { jsonrpc: '2.0', method: 'notifications/initialized' }, [], AT)
		).toBeNull();
	});
});

describe('the usage file', () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(path.join(tmpdir(), 'wh-usage-'));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it('keeps one line a call and counts the last week', async () => {
		const day = (n: number) => new Date(AT.getTime() - n * 86_400_000).toISOString();
		await appendUsage(dir, { at: day(1), team: 'payments', kind: 'search', outcome: 'hit' });
		await appendUsage(dir, { at: day(2), team: 'payments', kind: 'search', outcome: 'miss' });
		await appendUsage(dir, { at: day(3), team: 'data', kind: 'file', outcome: 'filed' });
		await appendUsage(dir, { at: day(9), team: 'payments', kind: 'search', outcome: 'hit' });
		const u = await readUsage(dir, AT);
		expect(u).toMatchObject({ searches: 2, answered: 1, filed: 1, failed: 0, lastAt: day(1) });
		expect(u.teams.payments).toEqual({ searches: 2, answered: 1, reads: 0, filed: 0 });
		expect(await readFile(usageFile(dir), 'utf8')).not.toContain('sign-in');
	});

	it('skips a torn or foreign line, and reads nothing from a missing file', async () => {
		expect(await readUsageEvents(dir)).toEqual([]);
		await writeFile(
			usageFile(dir),
			'{"at":"2026-12-05T09:00:00Z","team":"t","kind":"search","outcome":"hit"}\n{"at":\nnot json\n'
		);
		expect(await readUsageEvents(dir)).toHaveLength(1);
	});

	it('drops lines older than a month once the file grows large', async () => {
		const old = JSON.stringify({
			at: '2026-09-01T00:00:00Z',
			team: 't',
			kind: 'read',
			outcome: 'ok'
		});
		const fresh = JSON.stringify({ at: AT.toISOString(), team: 't', kind: 'read', outcome: 'ok' });
		await writeFile(usageFile(dir), `${old}\n`.repeat(8000) + `${fresh}\n`);
		await pruneUsage(dir, AT);
		expect(await readUsageEvents(dir)).toHaveLength(1);
	});
});
