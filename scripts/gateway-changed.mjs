// Whether a change touches the gateway (packages/gateway): CI runs the gateway's jobs, and the
// no-mistakes Test step its suite, only when it does. Wheelhouse itself never runs the gateway's
// tests, and the gateway imports nothing from outside packages/gateway, so what counts is that
// package and the few files outside it that decide how its checks run (GATEWAY, below).
//
//   node scripts/gateway-changed.mjs [<base> [<head>]]
//
// Compares <head> with its merge base with <base> (default: origin/dev, else dev), and, without a
// <head>, HEAD plus any uncommitted changes, and prints the files that count. Exits 0 when the change touches the
// gateway, 1 when it does not, like `grep -q`; when it cannot tell (no such base, a shallow clone,
// a first push), it says why and exits 0, so the gateway's checks run.
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Paths (a directory ends in /) whose change runs the gateway's checks. */
export const GATEWAY = [
	'packages/gateway/',
	// Where its CI jobs are defined, and this list.
	'.github/workflows/ci.yml',
	'scripts/gateway-changed.mjs',
	// How the no-mistakes Test step runs its suite.
	'.no-mistakes.yaml'
];

export const touchesGateway = (file) =>
	GATEWAY.some((p) => (p.endsWith('/') ? file.startsWith(p) : file === p));

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' });
const resolves = (ref) => {
	try {
		git('rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
		return true;
	} catch {
		return false;
	}
};

function main() {
	const [asked, head] = process.argv.slice(2);
	const base = asked || ['origin/dev', 'dev'].find(resolves);
	if (!base || !resolves(base)) {
		console.log(`gateway: run (cannot compare with ${base ?? 'origin/dev or dev'})`);
		return 0;
	}
	let changed;
	try {
		const from = git('merge-base', base, head || 'HEAD').trim();
		changed = (
			head
				? git('diff', '--name-only', '--no-renames', from, head)
				: git('diff', '--name-only', '--no-renames', from) +
					git('ls-files', '--others', '--exclude-standard')
		)
			.split('\n')
			.filter(Boolean);
	} catch (e) {
		console.log(`gateway: run (cannot compare with ${base}: ${e.message.split('\n')[0]})`);
		return 0;
	}
	const hits = [...new Set(changed.filter(touchesGateway))];
	if (!hits.length) {
		console.log(`gateway: skip (nothing it depends on changed since ${base})`);
		return 1;
	}
	console.log(`gateway: run (changed since ${base}: ${hits.join(', ')})`);
	return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
	process.exitCode = main();
