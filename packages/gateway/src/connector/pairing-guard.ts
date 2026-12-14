// A connector directory holds one pairing. Pairing it with a different gateway would silently
// replace that pairing (and with it the machine's way into every other machine on that gateway),
// so it takes `--replace`, and the old files are kept in a dated backup first.
import fs from 'node:fs';
import path from 'node:path';

/** The files that make up a pairing, all kept in the backup. */
const PAIRING_FILES = ['state.json', 'key.pem', 'envelope-key.pem'];

export class PairingConflict extends Error {}

function readGateway(dir: string): string | undefined {
	try {
		const gateway = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))?.gateway;
		return typeof gateway === 'string' && gateway ? gateway : undefined;
	} catch {
		return undefined;
	}
}

function normalize(gateway: string): string {
	try {
		const url = new URL(gateway);
		return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
	} catch {
		return gateway.trim().replace(/\/+$/, '');
	}
}

export function sameGateway(a: string, b: string): boolean {
	return normalize(a) === normalize(b);
}

/**
 * The gateway DIR is paired with, when it differs from GATEWAY: the pairing a new one would replace.
 * Throws PairingConflict unless REPLACE, so nothing has been asked of either gateway yet.
 */
export function checkPairingTarget(dir: string, gateway: string, replace: boolean): string | undefined {
	const current = readGateway(dir);
	if (!current || sameGateway(current, gateway)) return undefined;
	if (!replace) {
		throw new PairingConflict(
			`${dir} is already paired with ${current}; pairing it with ${gateway} would replace that pairing. ` +
				`To pair with ${gateway} as well, set WHC_CONNECTOR_DIR to another directory. ` +
				`To replace it (the old files are backed up first), run again with --replace.`
		);
	}
	return current;
}

/** Copies the pairing files in DIR into DIR/backup-<UTC time>/ and returns that directory, or undefined when there are none. */
export function backupPairing(dir: string, now = new Date()): string | undefined {
	const present = PAIRING_FILES.filter((f) => fs.existsSync(path.join(dir, f)));
	if (!present.length) return undefined;
	const stamp = now.toISOString().replace(/[:.]/g, '-');
	let backup = path.join(dir, `backup-${stamp}`);
	for (let n = 2; fs.existsSync(backup); n++) backup = path.join(dir, `backup-${stamp}-${n}`);
	fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
	for (const f of present) fs.copyFileSync(path.join(dir, f), path.join(backup, f));
	for (const f of present) fs.chmodSync(path.join(backup, f), 0o600);
	return backup;
}
