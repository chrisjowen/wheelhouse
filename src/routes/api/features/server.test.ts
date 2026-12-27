import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { GET, POST } from './+server';

let configDir = '';
let previous: string | undefined;

beforeEach(async () => {
	previous = process.env.WHEELHOUSE_CONFIG_DIR;
	configDir = await mkdtemp(path.join(os.tmpdir(), 'wheelhouse-feature-api-'));
	process.env.WHEELHOUSE_CONFIG_DIR = configDir;
	delete process.env.WHEELHOUSE_ENABLE_FEATURES;
});

afterEach(async () => {
	if (previous === undefined) delete process.env.WHEELHOUSE_CONFIG_DIR;
	else process.env.WHEELHOUSE_CONFIG_DIR = previous;
	delete process.env.WHEELHOUSE_ENABLE_FEATURES;
	await rm(configDir, { recursive: true, force: true });
});

async function post(body: unknown, headers: Record<string, string> = {}) {
	return POST({
		request: new Request('http://127.0.0.1:4310/api/features', {
			method: 'POST',
			headers: { 'content-type': 'application/json', ...headers },
			body: JSON.stringify(body)
		})
	} as never);
}

describe('/api/features', () => {
	const DEFAULTS = {
		soundings: true,
		automaticProviderSwitching: true,
		newTask: false,
		simplePhoneView: false,
		reviewLoop: false,
		crewChat: false,
		taskGrouping: false
	};

	it('reports feature defaults and persists changes without removing other flags', async () => {
		expect(await (await GET({} as never)).json()).toEqual({ saved: DEFAULTS, enabled: DEFAULTS });

		const first = await post({ feature: 'soundings', enabled: false });
		expect(first.status).toBe(200);
		const firstBody = await first.json();
		expect(firstBody.saved).toEqual({ ...DEFAULTS, soundings: false });
		expect(firstBody.enabled).toEqual({ ...DEFAULTS, soundings: false });

		const second = await post({ feature: 'automaticProviderSwitching', enabled: false });
		const secondBody = await second.json();
		expect(secondBody.saved).toEqual({
			soundings: false,
			automaticProviderSwitching: false,
			newTask: false,
			simplePhoneView: false,
			reviewLoop: false,
			crewChat: false,
			taskGrouping: false
		});
		expect(secondBody.restartRequired).toBe(false);
	});

	it('switches New task and the simple phone view on and off', async () => {
		const on = await (await post({ feature: 'newTask', enabled: true })).json();
		expect(on.saved).toEqual({ ...DEFAULTS, newTask: true });
		const phone = await (await post({ feature: 'simplePhoneView', enabled: true })).json();
		expect(phone.enabled).toEqual({ ...DEFAULTS, newTask: true, simplePhoneView: true });
	});

	it('rejects unknown feature names, the flags now part of Wheelhouse or Fleet, and non-boolean values', async () => {
		expect((await post({ feature: 'unknown', enabled: true })).status).toBe(400);
		for (const feature of [
			'fleet',
			'events',
			'remotes',
			'hosted-second-mates',
			'discussion',
			'lanes',
			'livereview'
		])
			expect((await post({ feature, enabled: true })).status, feature).toBe(400);
		expect((await post({ feature: 'soundings', enabled: 'yes' })).status).toBe(400);
	});

	it('changes automatic switching immediately without requesting a restart', async () => {
		const response = await post({ feature: 'automaticProviderSwitching', enabled: false });
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			saved: { automaticProviderSwitching: false },
			enabled: { automaticProviderSwitching: false },
			restartRequired: false
		});
	});
});
