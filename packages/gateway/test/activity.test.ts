// What a hosted machine's connector reports about it (protocol.md §4.3): CPU and Firstmate tasks in flight.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { activityProbe, cpuMeter, tasksInFlight } from '../src/connector/activity.js';

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-activity-'));
afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

const cpu = (busy: number, idle: number) => ({ model: 'x', speed: 1, times: { user: busy, nice: 0, sys: 0, irq: 0, idle } }) as os.CpuInfo;

describe('the activity a connector reports', () => {
	it('measures CPU busy across cores since the last reading', () => {
		const readings = [
			[cpu(100, 900), cpu(100, 900)],
			[cpu(110, 990), cpu(130, 970)],
			[cpu(110, 990), cpu(130, 970)]
		];
		let i = 0;
		const meter = cpuMeter(() => readings[i++]!);
		expect(meter()).toBeCloseTo(0.1);
		expect(meter()).toBeCloseTo(40 / 200);
		// No time passed: nothing to measure.
		expect(meter()).toBe(0);
	});

	it('counts the Firstmate tasks whose crewmate is still at it', () => {
		expect(tasksInFlight(home)).toBe(0);
		const state = path.join(home, 'state');
		fs.mkdirSync(state);
		fs.writeFileSync(path.join(state, 'build.status'), 'working [at=1]: started\n');
		fs.writeFileSync(path.join(state, 'pipeline.status'), 'working [at=1]: started\npaused [at=2]: waiting on CI\n');
		fs.writeFileSync(path.join(state, 'shipped.status'), 'working [at=1]: started\ndone [at=2]: PR checks green\n');
		fs.writeFileSync(path.join(state, 'asking.status'), 'working [at=1]: started\nneeds-decision [at=2]: which way\n');
		fs.writeFileSync(path.join(state, 'empty.status'), '');
		fs.writeFileSync(path.join(state, 'build.status.bak'), 'working [at=1]: started\n');
		expect(tasksInFlight(home)).toBe(2);
		expect(activityProbe(home)().tasks).toBe(2);
		expect(activityProbe()().tasks).toBe(0);
	});

	it('reports counts for every Firstmate home beneath captain without task details', () => {
		const captain = path.join(home, 'captain');
		const primary = path.join(captain, 'firstmate');
		const second = path.join(captain, 'fm-home');
		const unrelated = path.join(captain, 'cache');
		for (const dir of [primary, second]) fs.mkdirSync(path.join(dir, 'state'), { recursive: true });
		fs.mkdirSync(unrelated);
		// Hidden directories and names the gateway would drop are not Firstmate homes.
		for (const name of ['.local', 'my home']) {
			fs.mkdirSync(path.join(captain, name, 'state'), { recursive: true });
			fs.writeFileSync(path.join(captain, name, 'state', 'x.status'), 'working [at=1]: started\n');
		}
		fs.writeFileSync(path.join(primary, 'state', 'one.status'), 'working [at=1]: secret task name\n');
		fs.writeFileSync(path.join(second, 'state', 'two.status'), 'paused [at=1]: private task body\n');
		fs.writeFileSync(path.join(second, 'state', 'done.status'), 'done [at=1]: finished\n');
		const report = activityProbe(primary)();
		expect(report.tasks).toBe(2);
		expect(report.homes).toEqual([{ name: 'firstmate', tasks: 1 }, { name: 'fm-home', tasks: 1 }]);
		expect(JSON.stringify(report)).not.toContain('secret task name');
		expect(JSON.stringify(report)).not.toContain('private task body');
		expect(JSON.stringify(report)).not.toContain(captain);
	});
});
