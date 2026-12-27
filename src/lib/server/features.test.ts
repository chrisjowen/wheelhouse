import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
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
	it('defaults Soundings and provider switching on, New task and the simple phone view off', async () => {
		const config = await configDir();
		expect(await readSavedFeatures(config)).toEqual({
			soundings: true,
			automaticProviderSwitching: true,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		expect(parseFeatureList('soundings, soundings')).toEqual(['soundings']);
		expect(() => parseFeatureList('soundings,other')).toThrow('Unknown feature "other"');
		expect(() => parseFeatureList('automaticProviderSwitching')).toThrow(
			'Unknown feature "automaticProviderSwitching"'
		);
	});

	it('reads an older launch’s flags: Fleet, what it gathered and what is always on mean nothing', async () => {
		expect(parseFeatureList('fleet,remotes,events,hosted-second-mates')).toEqual([]);
		expect(parseFeatureList('discussion,lanes,livereview')).toEqual([]);
		// All hands and Fleet panels are retired: a launch that still names them is not refused.
		expect(parseFeatureList('allHands,fleetPanels,soundings')).toEqual(['soundings']);
		expect(parseFeatureList('fleet,soundings')).toEqual(['soundings']);
		const config = await configDir();
		await saveFeatureSettings(config, {
			soundings: false,
			automaticProviderSwitching: true,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		expect(
			await featureSettings({ WHEELHOUSE_ENABLE_FEATURES: 'fleet,soundings' }, config)
		).toEqual({
			soundings: true,
			automaticProviderSwitching: true,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
	});

	it('ignores a Fleet choice saved before Fleet was always on', async () => {
		const config = await configDir();
		const file = path.join(config, 'features.json');
		await writeFile(
			file,
			JSON.stringify({
				fleet: false,
				remotes: false,
				events: true,
				discussion: false,
				lanes: false,
				livereview: false,
				allHands: true,
				fleetPanels: true
			})
		);
		expect(await readSavedFeatures(config)).toEqual({
			soundings: true,
			automaticProviderSwitching: true,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
	});

	it('persists each choice and leaves other settings and feature data untouched', async () => {
		const config = await configDir();
		await saveFeatureSettings(config, {
			soundings: false,
			automaticProviderSwitching: true,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		await saveFeatureSettings(config, {
			soundings: true,
			automaticProviderSwitching: false,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		expect(await readSavedFeatures(config)).toEqual({
			soundings: true,
			automaticProviderSwitching: false,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		expect(JSON.parse(await readFile(path.join(config, 'features.json'), 'utf8'))).toEqual({
			soundings: true,
			automaticProviderSwitching: false,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
	});

	it('reads the saved flags again only when the file changes', async () => {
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
			automaticProviderSwitching: false,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
	});

	it('identifies feature-owned pages and APIs while leaving shared APIs available', () => {
		// Fleet, with events, remote access and hosted second mates, is always on.
		expect(featureForPath('/events')).toBeNull();
		expect(featureForPath('/settings/events')).toBeNull();
		expect(featureForPath('/api/wh-events')).toBeNull();
		expect(featureForPath('/remotes')).toBeNull();
		expect(featureForPath('/settings/fleet')).toBeNull();
		expect(featureForPath('/settings/cloud')).toBeNull();
		expect(featureForPath('/settings/gateway')).toBeNull();
		expect(featureForPath('/api/fleet/membership')).toBeNull();
		expect(featureForPath('/api/cloud/previews')).toBeNull();
		expect(featureForPath('/api/tasks/task%40tokyo/output')).toBeNull();
		expect(featureForPath('/tasks/task@tokyo/doc')).toBeNull();
		expect(featureForPath('/second-mates/add')).toBeNull();
		expect(featureForPath('/second-mates/docket')).toBeNull();
		expect(featureForPath('/api/second-mate-setup')).toBeNull();
		// Soundings owns its API; the Health page and what is running now on it are always there.
		expect(featureForPath('/api/soundings')).toBe('soundings');
		expect(featureForPath('/api/soundings/settings')).toBe('soundings');
		// New task conversations' store is there only while New task is on.
		expect(featureForPath('/api/specs')).toBe('newTask');
		expect(featureForPath('/api/specs/spec-abc')).toBe('newTask');
		expect(featureForPath('/api/specsheet')).toBeNull();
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
		expect(featureForPath('/fleet')).toBeNull();
		expect(featureForPath('/fleet/events')).toBeNull();
		expect(featureForPath('/fleetwood')).toBeNull();
	});

	it('sends the pages that moved there: remote access to Fleet’s Remote tab, the rest into Fleet too', () => {
		const at = (p: string) => new URL(`http://127.0.0.1:4310${p}`);
		expect(fleetMoved(at('/remotes?x=1'))).toBe('/fleet?x=1&tab=remote');
		expect(fleetMoved(at('/settings/remote'))).toBe('/fleet?tab=remote');
		expect(fleetMoved(at('/settings/fleet'))).toBe('/fleet?tab=remote');
		expect(fleetMoved(at('/fleet/remotes'))).toBe('/fleet?tab=remote');
		expect(fleetMoved(at('/fleet/members?fleet=larkspur&fleetyard=done&action=invite'))).toBe(
			'/fleet?fleet=larkspur&fleetyard=done&action=invite'
		);
		expect(fleetMoved(at('/fleet'))).toBeNull();
		expect(fleetMoved(at('/remotes/x'))).toBeNull();
		expect(fleetMoved(at('/events'))).toBe('/fleet/events');
		expect(fleetMoved(at('/settings/events'))).toBe('/fleet/events');
		expect(fleetMoved(at('/second-mates/add'))).toBe('/fleet/machines/new');
	});
});
