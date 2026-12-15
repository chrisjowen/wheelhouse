import { macKeychain, type Keychain } from '../keychain';
import { defaultConfigDir } from '../plugins/config';
import path from 'node:path';
import { CommsLog, CommsTail } from './comms';
import { FleetReviews, ghPr } from './fleet-reviews';
import { FleetSync } from './fleet';
import { MateReviews } from './mate-reviews';
import { PreviewReviews } from './preview-reviews';
import { saveFleetSession } from '../livereview/scribe';
import { CloudFleets } from './fleets';
import { DevPortal } from './portal';
import { cloudDir, CloudSettings, CLOUD_KEYCHAIN_SERVICE } from './settings';

/** Where the device key is kept first: the macOS Keychain (service `wheelhouse-cloud`); elsewhere its file. */
export function cloudKeychain(): Keychain | null {
	return process.platform === 'darwin' ? macKeychain(CLOUD_KEYCHAIN_SERVICE) : null;
}

/** This Wheelhouse's cloud settings, in its config directory. */
export function cloudSettings(env: NodeJS.ProcessEnv = process.env): CloudSettings {
	return new CloudSettings(cloudDir(defaultConfigDir(env)), cloudKeychain());
}

const FLEET = Symbol.for('wheelhouse.fleet-sync');
const g = globalThis as unknown as Record<symbol, { dir: string; sync: FleetSync } | undefined>;

/** This process's view of this Wheelhouse's fleet (one per process, so asks are not doubled). */
export function localFleet(env: NodeJS.ProcessEnv = process.env): FleetSync {
	const settings = cloudSettings(env);
	if (g[FLEET]?.dir !== settings.dir)
		g[FLEET] = { dir: settings.dir, sync: new FleetSync(settings) };
	return g[FLEET].sync;
}

/** The captain's fleets through this Mac's pairing (the Fleet plugin's `cloud` capability). */
export function localCloudFleets(env: NodeJS.ProcessEnv = process.env): CloudFleets {
	return new CloudFleets(cloudSettings(env), localFleet(env));
}

/** This Wheelhouse's way into its teams' dev portals, while its ship is in a fleet that has them. */
export function localDevPortal(env: NodeJS.ProcessEnv = process.env): DevPortal {
	return new DevPortal(cloudSettings(env), localFleet(env));
}

const COMMS = Symbol.for('wheelhouse.fleet-comms');
const gc = globalThis as unknown as Record<
	symbol,
	{ dir: string; log: CommsLog; tail: CommsTail } | undefined
>;

/**
 * The fleets' comms logs the connector keeps (cloud/comms.ts), and one follower of them
 * for this process's pages (one per process, so each line is read once).
 */
export function localComms(env: NodeJS.ProcessEnv = process.env): {
	log: CommsLog;
	tail: CommsTail;
} {
	const dir = path.join(cloudSettings(env).dir, 'comms');
	if (gc[COMMS]?.dir !== dir) {
		const log = new CommsLog(dir);
		gc[COMMS] = { dir, log, tail: new CommsTail(log) };
	}
	return gc[COMMS];
}

const REVIEWS = Symbol.for('wheelhouse.fleet-reviews');
const gr = globalThis as unknown as Record<
	symbol,
	{ file: string; reviews: FleetReviews } | undefined
>;

/**
 * The captain's PRs put to fleets for review, and the projects that ask for theirs
 * (cloud/fleet-reviews.ts), kept beside the comms logs (one per process).
 */
export function localFleetReviews(env: NodeJS.ProcessEnv = process.env): FleetReviews {
	const file = path.join(cloudSettings(env).dir, 'comms', 'reviews.json');
	if (gr[REVIEWS]?.file !== file) {
		const fleets = localCloudFleets(env);
		gr[REVIEWS] = {
			file,
			reviews: new FleetReviews(file, {
				call: (method, p, body) => fleets.ask(method, p, body),
				pr: (url) => ghPr(url, env)
			})
		};
	}
	return gr[REVIEWS].reviews;
}

const MATES = Symbol.for('wheelhouse.mate-reviews');
const gm = globalThis as unknown as Record<
	symbol,
	{ file: string; mates: MateReviews } | undefined
>;

/**
 * The captain's first mate sent to review PRs in the fleets' comms, and its verdicts
 * (cloud/mate-reviews.ts), kept beside the comms logs (one per process).
 */
export function localMateReviews(env: NodeJS.ProcessEnv = process.env): MateReviews {
	const file = path.join(cloudSettings(env).dir, 'comms', 'mate-reviews.json');
	if (gm[MATES]?.file !== file) {
		const fleets = localCloudFleets(env);
		gm[MATES] = {
			file,
			mates: new MateReviews(file, { call: (method, p, body) => fleets.ask(method, p, body) })
		};
	}
	return gm[MATES].mates;
}

const PREVIEWS = Symbol.for('wheelhouse.preview-reviews');
const gp = globalThis as unknown as Record<
	symbol,
	{ file: string; reviews: PreviewReviews } | undefined
>;

/**
 * The captain's requests for feedback from a fleet on a live preview, and the
 * verdicts that came back (cloud/preview-reviews.ts), kept beside the comms logs
 * (one per process).
 */
export function localPreviewReviews(env: NodeJS.ProcessEnv = process.env): PreviewReviews {
	const file = path.join(cloudSettings(env).dir, 'comms', 'preview-reviews.json');
	if (gp[PREVIEWS]?.file !== file) {
		const fleets = localCloudFleets(env);
		gp[PREVIEWS] = {
			file,
			reviews: new PreviewReviews(file, {
				call: (method, p, body) => fleets.ask(method, p, body),
				save: (task, folder, session, shots) => saveFleetSession(task, folder, session, shots, env)
			})
		};
	}
	return gp[PREVIEWS].reviews;
}
