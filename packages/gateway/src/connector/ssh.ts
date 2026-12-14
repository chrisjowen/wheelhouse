// On a machine that carries SSH (protocol.md §6.8): the owner's mate keys go into a block of the
// connector's user's ~/.ssh/authorized_keys that only the connector writes, and the SSH server's
// host keys go back to the gateway so the owner's computers can check them.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseSshKey } from '../protocol.js';
import type { SshHandler } from './connector.js';

const BEGIN = '# Fleetyard mate keys: whc-connector rewrites everything from here to the end line';
const END = '# end of Fleetyard mate keys';
/** What a mate key may not do; port forwarding stays, for `ssh -W` previews. */
const OPTIONS = 'no-agent-forwarding,no-X11-forwarding';

/** authorized_keys with the managed block replaced by these keys (none: the block goes). */
export function withMateKeys(existing: string, keys: { id: string; publicKey: string }[]): string {
	const kept: string[] = [];
	let inside = false;
	for (const line of existing.split('\n')) {
		if (line === BEGIN) inside = true;
		else if (line === END) inside = false;
		else if (!inside) kept.push(line);
	}
	while (kept.length && kept[kept.length - 1] === '') kept.pop();
	const block = keys.length ? [BEGIN, ...keys.map((k) => `${OPTIONS} ${k.publicKey} fleetyard-mate-key-${k.id}`), END] : [];
	const out = [...kept, ...block];
	return out.length ? out.join('\n') + '\n' : '';
}

/** The SSH server's public host keys in `dir`, ed25519 first. */
export function readHostKeys(dir: string): string[] {
	let names: string[];
	try {
		names = fs.readdirSync(dir).filter((n) => /^ssh_host_[a-z0-9]+_key\.pub$/.test(n));
	} catch {
		return [];
	}
	const keys = names.flatMap((n) => {
		try {
			const k = parseSshKey(fs.readFileSync(path.join(dir, n), 'utf8'));
			return k ? [k] : [];
		} catch {
			return [];
		}
	});
	return keys.sort((a, b) => Number(!a.startsWith('ssh-ed25519')) - Number(!b.startsWith('ssh-ed25519')));
}

/** The SSH server on this machine, for the user the connector runs as. */
export function sshServer(o: { port?: number; home?: string; hostKeyDir?: string } = {}): SshHandler {
	const home = o.home ?? os.homedir();
	const dir = path.join(home, '.ssh');
	const file = path.join(dir, 'authorized_keys');
	return {
		port: o.port ?? 22,
		async authorize(keys) {
			fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
			fs.chmodSync(dir, 0o700);
			let existing = '';
			try {
				existing = fs.readFileSync(file, 'utf8');
			} catch {
				// none yet
			}
			const next = withMateKeys(existing, keys);
			if (next !== existing) {
				const tmp = `${file}.whc-${process.pid}`;
				fs.writeFileSync(tmp, next, { mode: 0o600 });
				fs.renameSync(tmp, file);
			}
			return readHostKeys(o.hostKeyDir ?? '/etc/ssh');
		}
	};
}
