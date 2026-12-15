import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { install, type PluginCliDeps } from './install';
import { readInstalled } from './installed';
import {
	exportSharedReviews,
	retiredPlugin,
	retirePlugins,
	sharedReviewDir,
	sharedReviewExportDir
} from './retired';

/**
 * Docket's plugin is retired (Fleet → Knowledge took its place): an install of
 * it is removed once at startup, with its settings, and installing it again is
 * refused.
 */

let dir: string;
let plugins: string;
let config: string;
beforeEach(async () => {
	dir = await mkdtemp(path.join(tmpdir(), 'wh-retired-'));
	plugins = path.join(dir, 'plugins');
	config = path.join(dir, 'config');
	mkdirSync(path.join(plugins, 'docket'), { recursive: true });
	mkdirSync(path.join(plugins, 'improve'), { recursive: true });
	mkdirSync(config, { recursive: true });
	const record = (repository: string) => ({
		repository,
		ref: null,
		commit: 'abc',
		version: '1.0.0',
		installedAt: '2026-01-01T00:00:00Z',
		enabled: true
	});
	writeFileSync(
		path.join(plugins, 'installed.json'),
		JSON.stringify({
			schema: 'wheelhouse-installed-plugins.v1',
			plugins: { docket: record('chrisjowen/docket'), improve: record('chrisjowen/improve') }
		})
	);
	writeFileSync(
		path.join(config, 'plugins.json'),
		JSON.stringify({
			plugins: { docket: { settings: { bin: '/bin/docket' } }, improve: { enabled: true } },
			roles: { 'review.surface': 'docket' }
		})
	);
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

describe('retired plugins', () => {
	it('removes an installed Docket plugin with its settings and role, and leaves the rest', async () => {
		const logs: string[] = [];
		expect(await retirePlugins(plugins, config, (l) => logs.push(l))).toEqual(['docket']);
		expect(existsSync(path.join(plugins, 'docket'))).toBe(false);
		expect(existsSync(path.join(plugins, 'improve'))).toBe(true);
		const read = await readInstalled(plugins);
		expect(read.ok && Object.keys(read.installed.plugins)).toEqual(['improve']);
		const cfg = JSON.parse(readFileSync(path.join(config, 'plugins.json'), 'utf8'));
		expect(cfg.plugins).toEqual({ improve: { enabled: true } });
		expect(cfg.roles).toBeUndefined();
		expect(logs.join(' ')).toContain('Fleet → Knowledge');
		// Once: a second start has nothing to do.
		expect(await retirePlugins(plugins, config, (l) => logs.push(l))).toEqual([]);
	});

	it('knows it by repository, whatever its case, or by id', () => {
		expect(retiredPlugin('ChrisJOwen/Docket')?.id).toBe('docket');
		expect(retiredPlugin('docket')?.id).toBe('docket');
		expect(retiredPlugin('chrisjowen/improve')).toBeNull();
	});

	it('refuses to install it again, before fetching anything', async () => {
		const logs: string[] = [];
		const deps = {
			dir: plugins,
			configDir: config,
			log: (l: string) => logs.push(l),
			confirm: async () => true,
			git: async () => {
				throw new Error('fetched');
			}
		} as unknown as PluginCliDeps;
		const r = await install('chrisjowen/docket', deps, { yes: true });
		expect(r).toMatchObject({ ok: false, error: expect.stringContaining('Fleet → Knowledge') });
	});
});

describe('the retired Shared review plugin’s bundles', () => {
	const state = () => path.join(dir, 'state');

	it('copies its past review bundles once, with a README, and leaves the originals', async () => {
		const from = sharedReviewDir(state(), {});
		const to = sharedReviewExportDir(state());
		expect(to).toBe(path.join(state(), 'exports', 'shared-review'));
		mkdirSync(path.join(from, 'bundles'), { recursive: true });
		writeFileSync(path.join(from, 'bundles', 'r1.json'), '{"id":"r1"}');
		writeFileSync(path.join(from, 'bundles', 'r2.json'), '{"id":"r2"}');
		writeFileSync(path.join(from, 'bundles', 'notes.txt'), 'not a bundle');
		expect(await exportSharedReviews(from, to)).toEqual(['r1.json', 'r2.json']);
		expect(readFileSync(path.join(to, 'bundles', 'r1.json'), 'utf8')).toBe('{"id":"r1"}');
		expect(existsSync(path.join(to, 'bundles', 'notes.txt'))).toBe(false);
		expect(readFileSync(path.join(to, 'README.txt'), 'utf8')).toContain('Shared review');
		expect(existsSync(path.join(from, 'bundles', 'r1.json'))).toBe(true);
		// Once: a second start copies nothing, even a bundle that turned up since.
		writeFileSync(path.join(from, 'bundles', 'r3.json'), '{"id":"r3"}');
		expect(await exportSharedReviews(from, to)).toEqual([]);
		expect(existsSync(path.join(to, 'bundles', 'r3.json'))).toBe(false);
	});

	it('does nothing when there are no bundles', async () => {
		const from = sharedReviewDir(state(), { WH_REVIEW_STATE: path.join(dir, 'desk') });
		expect(from).toBe(path.join(dir, 'desk'));
		const to = sharedReviewExportDir(state());
		expect(await exportSharedReviews(from, to)).toEqual([]);
		mkdirSync(path.join(from, 'bundles'), { recursive: true });
		expect(await exportSharedReviews(from, to)).toEqual([]);
		expect(existsSync(to)).toBe(false);
	});
});
