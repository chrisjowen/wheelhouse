import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ANSWERS_SCHEMA, answersFile } from './setup/answers';
import {
	featureForPath,
	fleetMoved,
	featureSettings,
	parseFeatureList,
	readSavedFeatures,
	saveFeatureSettings
} from './features';

let dir = '';
afterEach(async () => {
	if (dir) await rm(dir, { recursive: true, force: true });
	dir = '';
});

async function configDir() {
	dir = await mkdtemp(path.join(os.tmpdir(), 'wheelhouse-features-'));
	return dir;
}

describe('feature settings', () => {
	it('defaults Fleet off, and Soundings and provider switching on', async () => {
		const config = await configDir();
		expect(await readSavedFeatures(config)).toEqual({
			fleet: false,
			soundings: true,
			automaticProviderSwitching: true
		});
		expect(
			await featureSettings({ WHEELHOUSE_ENABLE_FEATURES: 'fleet,soundings' }, config)
		).toEqual({ fleet: true, soundings: true, automaticProviderSwitching: true });
		expect(parseFeatureList('fleet, fleet,soundings')).toEqual(['fleet', 'soundings']);
		expect(() => parseFeatureList('fleet,other')).toThrow('Unknown feature "other"');
		expect(() => parseFeatureList('automaticProviderSwitching')).toThrow(
			'Unknown feature "automaticProviderSwitching"'
		);
	});

	it('reads an older launch’s flags: those now in Fleet mean it, those always on mean nothing', async () => {
		expect(parseFeatureList('remotes,events,hosted-second-mates')).toEqual(['fleet']);
		expect(parseFeatureList('discussion,lanes,livereview')).toEqual([]);
		expect(parseFeatureList('lanes,soundings')).toEqual(['soundings']);
		const config = await configDir();
		expect(await featureSettings({ WHEELHOUSE_ENABLE_FEATURES: 'remotes' }, config)).toEqual({
			fleet: true,
			soundings: true,
			automaticProviderSwitching: true
		});
	});

	it('defaults Fleet on for cloud machines and respects saved choices and launch enables', async () => {
		const config = await configDir();
		await writeFile(
			answersFile(config),
			JSON.stringify({ schema: ANSWERS_SCHEMA, agent: 'claude', auth: 'subscription' })
		);
		expect(await featureSettings({}, config)).toEqual({
			fleet: true,
			soundings: true,
			automaticProviderSwitching: true
		});

		await saveFeatureSettings(config, {
			fleet: false,
			soundings: false,
			automaticProviderSwitching: false
		});
		expect(await featureSettings({}, config)).toEqual({
			fleet: false,
			soundings: false,
			automaticProviderSwitching: false
		});
		expect(await featureSettings({ WHEELHOUSE_ENABLE_FEATURES: 'fleet' }, config)).toEqual({
			fleet: true,
			soundings: false,
			automaticProviderSwitching: false
		});
	});

	it('keeps an ordinary install’s Fleet off unless saved on or enabled at launch', async () => {
		const config = await configDir();
		expect(await featureSettings({}, config)).toEqual({
			fleet: false,
			soundings: true,
			automaticProviderSwitching: true
		});
		await saveFeatureSettings(config, {
			fleet: true,
			soundings: false,
			automaticProviderSwitching: true
		});
		expect(await featureSettings({}, config)).toEqual({
			fleet: true,
			soundings: false,
			automaticProviderSwitching: true
		});
	});

	it('turns Fleet on for a features.json that had remote access, events or hosted second mates on', async () => {
		const config = await configDir();
		const file = path.join(config, 'features.json');
		for (const old of ['remotes', 'events', 'hosted-second-mates']) {
			await writeFile(file, JSON.stringify({ fleet: false, [old]: true }));
			expect((await readSavedFeatures(config)).fleet).toBe(true);
		}
		// Old values for what is always on now hide nothing, and turn nothing on.
		await writeFile(
			file,
			JSON.stringify({
				fleet: false,
				remotes: false,
				discussion: false,
				lanes: false,
				livereview: false
			})
		);
		expect(await readSavedFeatures(config)).toEqual({
			fleet: false,
			soundings: true,
			automaticProviderSwitching: true
		});
	});

	it('persists each choice and leaves other settings and feature data untouched', async () => {
		const config = await configDir();
		await saveFeatureSettings(config, {
			fleet: true,
			soundings: false,
			automaticProviderSwitching: true
		});
		await saveFeatureSettings(config, {
			fleet: false,
			soundings: true,
			automaticProviderSwitching: false
		});
		expect(await readSavedFeatures(config)).toEqual({
			fleet: false,
			soundings: true,
			automaticProviderSwitching: false
		});
		expect(JSON.parse(await readFile(path.join(config, 'features.json'), 'utf8'))).toEqual({
			fleet: false,
			soundings: true,
			automaticProviderSwitching: false
		});
	});

	it('reads the saved flags again only when the file or the setup answers change', async () => {
		const config = await configDir();
		const file = path.join(config, 'features.json');
		await writeFile(file, JSON.stringify({ soundings: true }));
		const first = await readSavedFeatures(config);
		expect(first.soundings).toBe(true);
		// What a caller does with its copy does not reach the next one.
		first.soundings = false;
		expect((await readSavedFeatures(config)).soundings).toBe(true);
		// A change by hand.
		await writeFile(file, JSON.stringify({ automaticProviderSwitching: false }));
		expect(await readSavedFeatures(config)).toMatchObject({
			soundings: true,
			automaticProviderSwitching: false
		});
		// The defaults follow the setup answers too.
		expect((await readSavedFeatures(config)).fleet).toBe(false);
		await writeFile(
			answersFile(config),
			JSON.stringify({ schema: ANSWERS_SCHEMA, agent: 'claude', auth: 'subscription' })
		);
		expect((await readSavedFeatures(config)).fleet).toBe(true);
	});

	it('identifies feature-owned pages and APIs while leaving shared APIs available', () => {
		// Events, remote access and hosted second mates are Fleet's.
		expect(featureForPath('/events')).toBe('fleet');
		expect(featureForPath('/settings/events')).toBe('fleet');
		expect(featureForPath('/api/wh-events')).toBe('fleet');
		expect(featureForPath('/remotes')).toBe('fleet');
		// Settings → Fleet is for everyone; the old Gateway and Cloud addresses lead to it.
		expect(featureForPath('/settings/fleet')).toBeNull();
		expect(featureForPath('/settings/cloud')).toBeNull();
		expect(featureForPath('/settings/gateway')).toBeNull();
		expect(featureForPath('/api/fleet/membership')).toBeNull();
		expect(featureForPath('/api/cloud/previews')).toBe('fleet');
		expect(featureForPath('/api/tasks/task%40tokyo/output')).toBe('fleet');
		expect(featureForPath('/tasks/task@tokyo/doc')).toBe('fleet');
		expect(featureForPath('/second-mates/add')).toBe('fleet');
		expect(featureForPath('/api/second-mate-setup')).toBe('fleet');
		// Soundings owns its API; the Health page and what is running now on it are always there.
		expect(featureForPath('/api/soundings')).toBe('soundings');
		expect(featureForPath('/api/soundings/settings')).toBe('soundings');
		expect(featureForPath('/health')).toBeNull();
		expect(featureForPath('/api/soundings/monitor')).toBeNull();
		// Live mode and live review are part of Wheelhouse.
		expect(featureForPath('/api/live')).toBeNull();
		expect(featureForPath('/settings/discussion')).toBeNull();
		expect(featureForPath('/api/tasks/wh-task/livereview')).toBeNull();
		expect(featureForPath('/tasks/wh-task/live')).toBeNull();
		expect(featureForPath('/live-review/wh-task')).toBeNull();
		expect(featureForPath('/api/events')).toBeNull();
		expect(featureForPath('/api/fleet')).toBeNull();
		expect(featureForPath('/second-mates')).toBeNull();
		expect(featureForPath('/api/second-mates/tokyo/peek')).toBeNull();
		expect(featureForPath('/api/tasks/wh-task/preview')).toBeNull();
	});

	it('puts the Fleet area behind its flag', () => {
		expect(featureForPath('/fleet')).toBe('fleet');
		expect(featureForPath('/fleet/remotes')).toBe('fleet');
		expect(featureForPath('/fleet/events')).toBe('fleet');
		expect(featureForPath('/fleetwood')).toBeNull();
	});

	it('sends the pages that moved into Fleet there, only while Fleet is on', () => {
		const at = (p: string) => new URL(`http://127.0.0.1:4310${p}`);
		expect(fleetMoved(at('/remotes?x=1'), { fleet: true })).toBe('/fleet/remotes?x=1');
		expect(fleetMoved(at('/remotes?x=1'), { fleet: false })).toBeNull();
		expect(fleetMoved(at('/remotes/x'), { fleet: true })).toBeNull();
		expect(fleetMoved(at('/events'), { fleet: true })).toBe('/fleet/events');
		expect(fleetMoved(at('/settings/events'), { fleet: true })).toBe('/fleet/events');
		expect(fleetMoved(at('/second-mates/add'), { fleet: true })).toBe('/fleet/mates#launch');
	});
});
