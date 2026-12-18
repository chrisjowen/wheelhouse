import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/**
 * The screen grants this machine keeps (wheelhouse-cloud docs/screens.md,
 * "Machines that check sessions"): a TV can't sign a session, so on a machine
 * with pinned passkeys a pinned passkey signs the TV's grant once, on the
 * captain's phone, and the machine serves that TV's sessions on it, within
 * the screen grant, until it runs out or the TV is removed. Kept in a file of
 * their own beside the cloud settings, so they outlast a restart.
 */
export interface ScreenGrant {
	id: string;
	name: string;
	grantedAt: number;
	expiresAt: number;
}

const DAY = 24 * 60 * 60_000;
/** The longest a grant is kept, whatever the gateway asks: a screen's 14 days, its pairing's 10 minutes and a day. */
export const MAX_GRANT_MS = 14 * DAY + 10 * 60_000 + DAY;
/** At most this many are kept (a person has at most 10 screens). */
export const MAX_GRANTS = 16;

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** A TV's name as the gateway sends it: one line, at most 60 characters, "TV" when empty. */
export function screenName(v: unknown): string {
	// eslint-disable-next-line no-control-regex
	const controls = /[\x00-\x1f\x7f]+/g;
	const name =
		typeof v === 'string' ? v.replace(controls, ' ').replace(/\s+/g, ' ').trim().slice(0, 60) : '';
	return name || 'TV';
}

export const screenId = (v: unknown): string | undefined =>
	typeof v === 'string' && ID.test(v) ? v : undefined;

/** The grants kept for one paired device, as read from its file (none when it can't be read). */
export function readGrants(file: string, now = Date.now()): ScreenGrant[] {
	try {
		const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
		if (!Array.isArray(raw)) return [];
		return raw
			.filter(
				(g): g is ScreenGrant =>
					!!g &&
					typeof g === 'object' &&
					!!screenId((g as ScreenGrant).id) &&
					typeof (g as ScreenGrant).grantedAt === 'number' &&
					typeof (g as ScreenGrant).expiresAt === 'number' &&
					(g as ScreenGrant).expiresAt > now &&
					(g as ScreenGrant).expiresAt <= now + MAX_GRANT_MS
			)
			.map((g) => ({ ...g, name: screenName(g.name) }))
			.slice(-MAX_GRANTS);
	} catch {
		return [];
	}
}

export function writeGrants(file: string, grants: ScreenGrant[]): void {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(grants, null, 2), { mode: 0o600 });
	renameSync(tmp, file);
}

/** Where one paired device's grants are kept. */
export const grantsFile = (dir: string, deviceId: string) =>
	path.join(dir, 'screens', `${deviceId.replace(/[^A-Za-z0-9_-]/g, '_')}.json`);
