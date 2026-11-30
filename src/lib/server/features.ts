import { statSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultConfigDir } from './plugins/config';
import { isCloudMachine } from './setup/cloud';
import { answersFile } from './setup/answers';

export const FEATURE_FLAGS = ['fleet', 'soundings'] as const;
export const FEATURE_SETTINGS = [...FEATURE_FLAGS, 'automaticProviderSwitching'] as const;
export type FeatureFlag = (typeof FEATURE_SETTINGS)[number];
export type FeatureSettings = Record<FeatureFlag, boolean>;

/**
 * Flags that were once their own and now belong to Fleet (Fleet → Remotes, Fleet → Events,
 * Fleet → Second mates): a features.json saved before then with one of them on turns Fleet on,
 * so nothing that was reachable goes missing. Live mode, live review and chat lanes are simply
 * part of Wheelhouse now; an old saved value for them is ignored.
 */
const FOLDED_INTO_FLEET = ['remotes', 'events', 'hosted-second-mates'];

/** Fleet (and so Remotes) starts on only for a machine the cloud product made, which is reached through it. */
export const defaultFeatures = (configDir: string): FeatureSettings => ({
	fleet: isCloudMachine(configDir),
	// Soundings is Health's health check: on unless switched off on the Health page.
	soundings: true,
	automaticProviderSwitching: true
});

/** Feature-owned pages and APIs return 404 while their feature is disabled. */
export function featureForPath(pathname: string): FeatureFlag | null {
	if (pathname === '/fleet' || pathname.startsWith('/fleet/')) return 'fleet';
	// Events, hosted second mates and remote access live in Fleet.
	if (
		pathname === '/events' ||
		pathname.startsWith('/events/') ||
		pathname === '/settings/events' ||
		pathname.startsWith('/settings/events/') ||
		pathname === '/api/wh-events'
	)
		return 'fleet';
	if (
		pathname === '/second-mates/add' ||
		pathname.startsWith('/second-mates/add/') ||
		pathname === '/api/second-mate-setup' ||
		pathname.startsWith('/api/second-mate-setup/')
	)
		return 'fleet';
	const taskSegment = pathname.startsWith('/tasks/')
		? pathname.split('/')[2]
		: pathname.startsWith('/api/tasks/')
			? pathname.split('/')[3]
			: null;
	// Soundings' API (the Health page itself, and what is running now on it, are always there,
	// and so is the process block in /api/health).
	if (
		(pathname === '/api/soundings' || pathname.startsWith('/api/soundings/')) &&
		pathname !== '/api/soundings/monitor'
	)
		return 'soundings';
	if (taskSegment?.includes('@') || taskSegment?.toLowerCase().includes('%40')) return 'fleet';
	if (
		pathname === '/remotes' ||
		pathname.startsWith('/remotes/') ||
		pathname === '/api/cloud' ||
		pathname.startsWith('/api/cloud/')
	)
		return 'fleet';
	return null;
}

/** Pages that moved into Fleet: their old addresses go to Fleet → Remotes, Events and Second mates. */
export function fleetMoved(url: URL, flags: Pick<FeatureSettings, 'fleet'>): string | null {
	if (!flags.fleet) return null;
	if (url.pathname === '/remotes') return `/fleet/remotes${url.search}`;
	if (url.pathname === '/events' || url.pathname === '/settings/events')
		return `/fleet/events${url.search}`;
	if (url.pathname === '/second-mates/add') return '/fleet/mates#launch';
	return null;
}

/** Names an older launch may still pass: those now in Fleet mean it, and those always on mean nothing. */
const RETIRED_FLAGS: Record<string, FeatureFlag | null> = {
	remotes: 'fleet',
	events: 'fleet',
	'hosted-second-mates': 'fleet',
	discussion: null,
	lanes: null,
	livereview: null
};

export function parseFeatureList(value: string): FeatureFlag[] {
	const names = value
		.split(',')
		.map((name) => name.trim())
		.filter(Boolean)
		.map((name) => (name in RETIRED_FLAGS ? RETIRED_FLAGS[name] : name))
		.filter((name): name is string => name !== null);
	const unknown = names.find(
		(name) => !FEATURE_FLAGS.includes(name as (typeof FEATURE_FLAGS)[number])
	);
	if (unknown)
		throw new Error(`Unknown feature "${unknown}". Choose: ${FEATURE_FLAGS.join(', ')}.`);
	return [...new Set(names as FeatureFlag[])];
}

/** Read saved experimental flags, then add any explicit launch-time enables. */
export async function featureSettings(
	env: NodeJS.ProcessEnv = process.env,
	configDir = defaultConfigDir(env)
): Promise<FeatureSettings> {
	const saved = await readSavedFeatures(configDir);
	let forced: FeatureFlag[] = [];
	try {
		forced = parseFeatureList(env.WHEELHOUSE_ENABLE_FEATURES ?? '');
	} catch {
		// Invalid environment configuration fails closed rather than enabling anything unexpectedly.
	}
	return {
		fleet: saved.fleet || forced.includes('fleet'),
		soundings: saved.soundings || forced.includes('soundings'),
		automaticProviderSwitching: saved.automaticProviderSwitching
	};
}

/**
 * The last read of each config directory's flags, by the identity of the files
 * they come from (features.json, and the setup answers its defaults read):
 * every request asks, and re-reading and parsing them each time is wasted while
 * they have not changed. A write by anything (another Wheelhouse, by hand)
 * changes a file's size, times or inode, so the next ask reads them again.
 */
const savedCache = new Map<string, { stamp: string; value: FeatureSettings }>();

/** A file's identity, by a synchronous stat: microseconds, and never queued behind other file work. */
function stampOf(file: string): string {
	const st = statSync(file, { throwIfNoEntry: false });
	return st ? `${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}` : '-';
}

/** Saved experimental flags; a flag never saved takes this machine's default. */
export async function readSavedFeatures(configDir: string): Promise<FeatureSettings> {
	let stamp: string;
	try {
		stamp = `${stampOf(path.join(configDir, 'features.json'))}|${stampOf(answersFile(configDir))}`;
	} catch {
		return readSavedFile(configDir);
	}
	const hit = savedCache.get(configDir);
	if (hit?.stamp === stamp) return { ...hit.value };
	const value = await readSavedFile(configDir);
	savedCache.set(configDir, { stamp, value });
	return { ...value };
}

async function readSavedFile(configDir: string): Promise<FeatureSettings> {
	const defaults = defaultFeatures(configDir);
	try {
		const raw: unknown = JSON.parse(await readFile(path.join(configDir, 'features.json'), 'utf8'));
		if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaults;
		const record = raw as Record<string, unknown>;
		const folded = FOLDED_INTO_FLEET.some((name) => record[name] === true);
		return {
			fleet: (typeof record.fleet === 'boolean' ? record.fleet : defaults.fleet) || folded,
			soundings: typeof record.soundings === 'boolean' ? record.soundings : defaults.soundings,
			automaticProviderSwitching:
				typeof record.automaticProviderSwitching === 'boolean'
					? record.automaticProviderSwitching
					: defaults.automaticProviderSwitching
		};
	} catch {
		return defaults;
	}
}

/** Persist the user's choices without touching any feature-owned data. */
export async function saveFeatureSettings(
	configDir: string,
	settings: FeatureSettings
): Promise<void> {
	await mkdir(configDir, { recursive: true });
	const target = path.join(configDir, 'features.json');
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
		await rename(temporary, target);
		savedCache.delete(configDir);
	} catch (error) {
		await unlink(temporary).catch(() => {});
		throw error;
	}
}
