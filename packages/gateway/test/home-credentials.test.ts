import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { installHomeLaunchCredentials, RUNTIME_AUTH_PATHS } from '../src/connector/home-credentials.js';
import type { HomeLaunchCredentials } from '../src/hosted/lifecycle.js';

const homes: string[] = [];
function home() {
	const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-launch-credentials-'));
	homes.push(directory);
	return directory;
}

afterEach(() => {
	for (const directory of homes.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
});

describe('machine-side launch credential bootstrap', () => {
	it('installs selected runtime auth at fixed native paths with owner-only permissions and returns Vault values for the worker', () => {
		const directory = home();
		const credentials: HomeLaunchCredentials = {
			version: 1,
			targetId: '12345678-1234-4234-8234-123456789abc',
			homeId: 'mate',
			requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			selectedSecretNames: ['OPENAI_API_KEY'],
			runtimeAuth: {
				claude: { claudeAiOauth: { accessToken: 'claude-token' } },
				codex: { auth_mode: 'chatgpt', tokens: { access_token: 'codex-token' } },
				pi: { providers: { openai: { apiKey: 'pi-token' } } },
				opencode: { openai: { type: 'api', key: 'opencode-token' } }
			},
			vaultEntries: { OPENAI_API_KEY: 'vault-token' }
		};

		const environment = installHomeLaunchCredentials(directory, credentials);
		for (const [runtime, relative] of Object.entries(RUNTIME_AUTH_PATHS)) {
			const file = path.join(directory, relative);
			expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(credentials.runtimeAuth[runtime as keyof typeof credentials.runtimeAuth]);
			expect(fs.statSync(file).mode & 0o777).toBe(0o600);
		}
		expect(environment).toEqual(credentials.vaultEntries);
		expect(fs.existsSync(path.join(directory, '.config', 'wheelhouse'))).toBe(false);
	});

	it('refuses to follow a symlinked runtime credential directory', () => {
		const directory = home();
		const outside = home();
		fs.symlinkSync(outside, path.join(directory, '.codex'));
		const credentials: HomeLaunchCredentials = {
			version: 1,
			targetId: '12345678-1234-4234-8234-123456789abc',
			homeId: 'mate',
			requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
			selectedSecretNames: [],
			runtimeAuth: { codex: { token: 'must-not-write-outside-home' } },
			vaultEntries: {}
		};
		expect(() => installHomeLaunchCredentials(directory, credentials)).toThrow(/credential directory/);
		expect(fs.readdirSync(outside)).toEqual([]);
	});
});
