import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { HomeLaunchCredentials, LaunchRuntimeName } from '../hosted/lifecycle.js';

/** Native auth files used by the supported command-line runtimes. Paths are never caller-controlled. */
export const RUNTIME_AUTH_PATHS: Readonly<Record<LaunchRuntimeName, string>> = {
	claude: '.claude/.credentials.json',
	codex: '.codex/auth.json',
	pi: '.pi/agent/auth.json',
	opencode: '.local/share/opencode/auth.json'
};

/**
 * Installs the selected runtimes' auth JSON with owner-only permissions and returns selected Vault
 * values for the caller to add to the worker process environment. The caller must do this before
 * starting the home; Vault values are deliberately not persisted by this helper.
 */
export function installHomeLaunchCredentials(homeDirectory: string, credentials: HomeLaunchCredentials): Record<string, string> {
	const home = fs.realpathSync(homeDirectory);
	for (const runtime of Object.keys(credentials.runtimeAuth) as LaunchRuntimeName[]) {
		const auth = credentials.runtimeAuth[runtime];
		if (!auth) continue;
		const serialized = `${JSON.stringify(auth)}\n`;
		writePrivateFile(home, RUNTIME_AUTH_PATHS[runtime], serialized);
	}
	return { ...credentials.vaultEntries };
}

function writePrivateFile(home: string, relativeFile: string, contents: string): void {
	const parts = relativeFile.split('/');
	let directory = home;
	for (const part of parts.slice(0, -1)) {
		directory = path.join(directory, part);
		try {
			const stat = fs.lstatSync(directory);
			if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('credential directory is not a real directory');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error('could not prepare runtime credential directory');
			fs.mkdirSync(directory, { mode: 0o700 });
		}
		fs.chmodSync(directory, 0o700);
	}
	const target = path.join(directory, parts.at(-1)!);
	const temporary = `${target}.${process.pid}.${crypto.randomUUID()}.tmp`;
	let fd: number | undefined;
	try {
		fd = fs.openSync(temporary, 'wx', 0o600);
		fs.writeFileSync(fd, contents, 'utf8');
		fs.fsyncSync(fd);
		fs.closeSync(fd);
		fd = undefined;
		fs.renameSync(temporary, target);
		fs.chmodSync(target, 0o600);
	} catch {
		if (fd !== undefined) fs.closeSync(fd);
		fs.rmSync(temporary, { force: true });
		throw new Error('could not install runtime credentials');
	}
}
