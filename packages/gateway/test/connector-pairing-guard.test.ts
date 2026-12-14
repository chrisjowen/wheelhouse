// A connector directory holds one pairing (src/connector/pairing-guard.ts): pairing it with a
// different gateway is refused without --replace, and replacing keeps a dated backup first.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PairingConflict, backupPairing, checkPairingTarget, sameGateway } from '../src/connector/pairing-guard.js';

let dir: string;

beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whc-pairing-guard-'));
});

afterEach(() => {
	fs.rmSync(dir, { recursive: true, force: true });
});

function paired(gateway: string) {
	fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ gateway, deviceId: 'dev_1', name: 'mac' }));
	fs.writeFileSync(path.join(dir, 'key.pem'), 'old key');
}

describe('connector pairing guard', () => {
	it('lets an empty directory pair with any gateway', () => {
		expect(checkPairingTarget(dir, 'http://cloud.localhost:8799', false)).toBeUndefined();
		expect(checkPairingTarget(path.join(dir, 'missing'), 'http://cloud.localhost:8799', false)).toBeUndefined();
	});

	it('refuses to pair with a different gateway, naming both and the flag', () => {
		paired('https://fleetyard.io');
		const attempt = () => checkPairingTarget(dir, 'http://cloud.localhost:8799', false);
		expect(attempt).toThrow(PairingConflict);
		expect(attempt).toThrow(/already paired with https:\/\/fleetyard\.io.*with http:\/\/cloud\.localhost:8799.*WHC_CONNECTOR_DIR.*--replace/s);
		expect(fs.readFileSync(path.join(dir, 'key.pem'), 'utf8')).toBe('old key');
	});

	it('re-pairs with the same gateway as before, a trailing slash or case aside', () => {
		paired('https://fleetyard.io');
		expect(checkPairingTarget(dir, 'https://fleetyard.io', false)).toBeUndefined();
		expect(checkPairingTarget(dir, 'https://Fleetyard.io/', false)).toBeUndefined();
		expect(sameGateway('https://fleetyard.io', 'https://fleetyard.io:443/')).toBe(true);
		expect(sameGateway('http://cloud.localhost:8799', 'http://cloud.localhost:8787')).toBe(false);
	});

	it('with --replace, names the pairing it replaces, and the backup keeps its files', () => {
		paired('https://fleetyard.io');
		fs.writeFileSync(path.join(dir, 'envelope-key.pem'), 'old envelope key');
		expect(checkPairingTarget(dir, 'http://cloud.localhost:8799', true)).toBe('https://fleetyard.io');

		const backup = backupPairing(dir, new Date('2026-12-06T12:23:00.000Z'))!;
		expect(backup).toBe(path.join(dir, 'backup-2026-12-06T12-23-00-000Z'));
		expect(JSON.parse(fs.readFileSync(path.join(backup, 'state.json'), 'utf8')).gateway).toBe('https://fleetyard.io');
		expect(fs.readFileSync(path.join(backup, 'key.pem'), 'utf8')).toBe('old key');
		expect(fs.readFileSync(path.join(backup, 'envelope-key.pem'), 'utf8')).toBe('old envelope key');
		expect(fs.statSync(path.join(backup, 'key.pem')).mode & 0o777).toBe(0o600);
		// A copy: the pairing stays in place until the new one is written over it.
		expect(fs.readFileSync(path.join(dir, 'key.pem'), 'utf8')).toBe('old key');
	});

	it('never overwrites an earlier backup made in the same instant', () => {
		paired('https://fleetyard.io');
		const at = new Date('2026-12-06T12:23:00.000Z');
		const first = backupPairing(dir, at)!;
		const second = backupPairing(dir, at)!;
		expect(second).not.toBe(first);
		expect(fs.existsSync(path.join(first, 'key.pem'))).toBe(true);
		expect(fs.existsSync(path.join(second, 'key.pem'))).toBe(true);
	});

	it('makes no backup when there is nothing to keep', () => {
		expect(backupPairing(dir)).toBeUndefined();
		expect(fs.readdirSync(dir)).toEqual([]);
	});
});
