// On a hosted machine, the owner's GitHub credentials from the gateway (protocol.md §6.7) sign in
// the GitHub CLI, and git through it, for the user the connector runs as. The token goes to gh on
// its standard input, never on a command line or into a log.
import { execFile } from 'node:child_process';
import type { GithubGrant, GithubHandler } from './connector.js';

const HOST = 'github.com';
const TIMEOUT_MS = 60_000;

interface Ran {
	code: number;
	stdout: string;
	stderr: string;
}

function run(cmd: string, args: string[], input?: string): Promise<Ran> {
	return new Promise((resolve) => {
		const child = execFile(
			cmd,
			args,
			{ timeout: TIMEOUT_MS, env: { ...process.env, GH_PROMPT_DISABLED: '1', GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' }, maxBuffer: 1024 * 1024 },
			(err, stdout, stderr) => {
				const code = err ? (typeof (err as { code?: unknown }).code === 'number' ? ((err as { code: number }).code as number) : 1) : 0;
				resolve({ code, stdout: String(stdout), stderr: String(stderr || (err && !stdout ? err.message : '')) });
			}
		);
		// The child may exit (and close its end of the pipe) before this write reaches it,
		// e.g. when it refuses before reading stdin; that EPIPE is harmless since the
		// callback above already has the exit code and stderr.
		child.stdin?.on('error', () => {});
		child.stdin?.end(input ?? '');
	});
}

/** gh's own words for why it failed, short, and with anything token-shaped taken out. */
const why = (r: Ran) =>
	(r.stderr || r.stdout)
		.replace(/\bgh[opsu]_[A-Za-z0-9_]+/g, '[token]')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 200) || `exit ${r.code}`;

/** Signs gh (and git through it) in and out with `gh` and `git` from PATH. */
export function ghCredentials(log?: (line: string) => void, bin = { gh: 'gh', git: 'git' }): GithubHandler {
	return {
		async store(g: GithubGrant) {
			// Plain-text storage: a headless server has no keyring for gh to use.
			let r = await run(bin.gh, ['auth', 'login', '--hostname', HOST, '--git-protocol', 'https', '--insecure-storage', '--with-token'], `${g.token}\n`);
			if (r.code !== 0 && /unknown flag: --insecure-storage/.test(r.stderr)) {
				r = await run(bin.gh, ['auth', 'login', '--hostname', HOST, '--git-protocol', 'https', '--with-token'], `${g.token}\n`);
			}
			if (r.code !== 0) throw new Error(`gh auth login: ${why(r)}`);
			const git = await run(bin.gh, ['auth', 'setup-git', '--hostname', HOST]);
			if (git.code !== 0) throw new Error(`gh auth setup-git: ${why(git)}`);
			// Commits need an author: the GitHub account's, unless this user already set one.
			for (const [key, value] of [
				['user.name', g.name],
				['user.email', `${g.id}+${g.login}@users.noreply.github.com`]
			] as const) {
				const has = await run(bin.git, ['config', '--global', '--get', key]);
				if (has.code === 0 && has.stdout.trim()) continue;
				const set = await run(bin.git, ['config', '--global', key, value]);
				if (set.code !== 0) log?.(`connector: could not set git ${key}: ${why(set)}`);
			}
		},
		async forget() {
			const r = await run(bin.gh, ['auth', 'logout', '--hostname', HOST]);
			if (r.code !== 0) throw new Error(`gh auth logout: ${why(r)}`);
		}
	};
}
