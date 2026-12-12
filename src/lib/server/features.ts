import { statSync } from 'node:fs';
import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { defaultConfigDir } from './plugins/config';
import { fleetPageFor } from '../fleet';

export const FEATURE_FLAGS = ['soundings', 'allHands', 'fleetPanels'] as const;
export const FEATURE_SETTINGS = [...FEATURE_FLAGS, 'automaticProviderSwitching'] as const;
export type FeatureFlag = (typeof FEATURE_SETTINGS)[number];
export type FeatureSettings = Record<FeatureFlag, boolean>;

/** A machine's defaults: Soundings and automatic provider switching start on, All hands and Fleet panels off. */
export const defaultFeatures = (): FeatureSettings => ({
	// Soundings is Health's health check: on unless switched off on the Health page.
	soundings: true,
	// All hands: On deck as one list led by the crew, and its chat card. Off: On deck as it was.
	allHands: false,
	// Fleet panels: the Fleet pages as panels, maps and counts. Off: the Fleet pages as they were.
	fleetPanels: false,
	automaticProviderSwitching: true
});

/** Feature-owned pages and APIs return 404 while their feature is disabled. */
export function featureForPath(pathname: string): FeatureFlag | null {
	// Soundings' API (the Health page itself, and what is running now on it, are always there,
	// and so is the process block in /api/health).
	if (
		(pathname === '/api/soundings' || pathname.startsWith('/api/soundings/')) &&
		pathname !== '/api/soundings/monitor'
	)
		return 'soundings';
	// A second mate's own page is Fleet panels' (the old Add address still goes to Fleet).
	if (pathname.startsWith('/second-mates/') && pathname !== '/second-mates/add')
		return 'fleetPanels';
	return null;
}

/**
 * Pages that moved: remote access and the pairing back into Fleet, on its Remote control card (Settings →
 * Remote access was their home for a while), Fleet's own Members and Remote control into Fleet,
 * and the old addresses of Events and Second mates into Fleet.
 */
export function fleetMoved(url: URL): string | null {
	if (['/remotes', '/settings/remote', '/settings/fleet'].includes(url.pathname))
		return fleetPageFor(new URL(`/fleet/remotes${url.search}`, url));
	// Membership, Members and Remote control became one page, Fleet: their own addresses (an old
	// bookmark, Fleetyard's way back from a hand-off) open it on the part they were for.
	if (url.pathname === '/fleet/members' || url.pathname === '/fleet/remotes')
		return fleetPageFor(url);
	if (url.pathname === '/events' || url.pathname === '/settings/events')
		return `/fleet/events${url.search}`;
	if (url.pathname === '/second-mates/add') return '/fleet/machines/new';
	return null;
}

/**
 * What belongs to the Fleet plugin (plugins/fleet), which is not there while it is off: its
 * pages (whose layout says so) and the team knowledge API. The pairing's API
 * (/api/fleet/membership) and the fleet document (/api/fleet) are Wheelhouse's own.
 */
export const fleetApi = (pathname: string): boolean =>
	pathname === '/api/fleet/knowledge' || pathname.startsWith('/api/fleet/knowledge/');

/** Names an older launch may still pass: Fleet and what it gathered, and the rest now always on, mean nothing. */
const RETIRED_FLAGS: Record<string, FeatureFlag | null> = {
	fleet: null,
	remotes: null,
	events: null,
	'hosted-second-mates': null,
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
		soundings: saved.soundings || forced.includes('soundings'),
		allHands: saved.allHands || forced.includes('allHands'),
		fleetPanels: saved.fleetPanels || forced.includes('fleetPanels'),
		automaticProviderSwitching: saved.automaticProviderSwitching
	};
}

/**
 * The last read of each config directory's flags, by the identity of the file
 * they come from (features.json):
 * every request asks, and re-reading and parsing them each time is wasted while
 * they have not changed. A write by anything (another Wheelhouse, by hand)
 * changes its size, times or inode, so the next ask reads them again.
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
		stamp = stampOf(path.join(configDir, 'features.json'));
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
	const defaults = defaultFeatures();
	try {
		const raw: unknown = JSON.parse(await readFile(path.join(configDir, 'features.json'), 'utf8'));
		if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return defaults;
		const record = raw as Record<string, unknown>;
		// A `fleet` (or older `remotes`, `events`) value saved before Fleet was always on is ignored.
		return {
			soundings: typeof record.soundings === 'boolean' ? record.soundings : defaults.soundings,
			allHands: typeof record.allHands === 'boolean' ? record.allHands : defaults.allHands,
			fleetPanels:
				typeof record.fleetPanels === 'boolean' ? record.fleetPanels : defaults.fleetPanels,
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
