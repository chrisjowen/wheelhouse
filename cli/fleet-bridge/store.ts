import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import type { PinnedPasskey } from '../../src/lib/server/cloud/passkeys';
import { exportKey, importKey, type DeviceKey } from '../../src/lib/server/cloud/protocol';
import type { TaskPr } from './mapping';

/**
 * What the Fleet bridge keeps, in a directory of its own (`~/.wheelhouse/fleet-bridge`, or
 * `$WHEELHOUSE_FLEET_BRIDGE_DIR`), 0700, every file 0600. It is a ship of its own: its
 * pairing never touches Wheelhouse's (`<config>/cloud`) or the reference connector's
 * (`~/.config/whc-connector`).
 *
 * - `key`: the device key, PKCS#8 DER in base64url, as Wheelhouse keeps its own.
 * - `ship.json`: the pairing: the gateway, the device id and name, who approved it, the
 *   passkeys it pinned.
 * - `settings.json`: the person's choices: the fleet, whether to share what their first mate
 *   does, whether to bring fleet notifications to Infinitary, and where Infinitary's command is.
 * - `state.json`: where the pollers are: the task events' cursor, the notifications' seq,
 *   the notes handed to Infinitary waiting for its receipt.
 * - `bridge.sock`, `bridge.pid`, `bridge.log`: the running bridge's.
 */

export const BRIDGE_DIR_ENV = 'WHEELHOUSE_FLEET_BRIDGE_DIR';

export const bridgeDir = (env: NodeJS.ProcessEnv = process.env) =>
	env[BRIDGE_DIR_ENV]
		? path.resolve(env[BRIDGE_DIR_ENV]!)
		: path.join(homedir(), '.wheelhouse', 'fleet-bridge');

export const socketPath = (dir: string) => path.join(dir, 'bridge.sock');
export const pidPath = (dir: string) => path.join(dir, 'bridge.pid');
export const logPath = (dir: string) => path.join(dir, 'bridge.log');

/** This bridge's pairing. */
export interface Ship {
	gateway: string;
	deviceId: string;
	name: string;
	/** Who approved it on the gateway. */
	user: string | null;
	pins: PinnedPasskey[] | null;
	pairedAt: string;
}

export interface Settings {
	/** The fleet it is in, by slug; null until the person picks one. */
	fleet: string | null;
	/** Share what Infinitary's first mate does with the fleet, as ship events. */
	share: boolean;
	/** Bring fleet notifications to Infinitary: as the panel's cards, and to the Inbox when handed. */
	inbound: boolean;
	/** Hand each new notification that asks something to the first mate without a click. */
	autoHand: boolean;
	/** Infinitary's command, when it is not `infinitary-axi` on the PATH or in the app. */
	axi: string | null;
	/** Infinitary's data folder, when it is not the release's own (a development or test copy). */
	infinitaryData: string | null;
}

export const DEFAULT_SETTINGS: Settings = {
	fleet: null,
	share: true,
	inbound: true,
	autoHand: false,
	axi: null,
	infinitaryData: null
};

/** A note handed to Infinitary's Inbox, waiting for Infinitary to say its first mate handled it. */
export interface Handing {
	/** Infinitary's id for the note's event. */
	event: string;
	requestId: string;
	at: number;
}

export interface State {
	/** The newest `at` of the task events read; the next read starts there (`at >=`). */
	eventsAt: number | null;
	/** The ids already sent whose `at` is `eventsAt`, so the overlap is not sent again. */
	sentAtCursor: string[];
	/** Each task's PR, as its `pr_opened` named it. */
	prs: Record<string, TaskPr>;
	/** The notifications' seq read up to. */
	notifySeq: number | null;
	/** Notifications handed to Infinitary, by notification id, waiting for the receipt. */
	handing: Record<string, Handing>;
	/** Infinitary's receipts cursor. */
	receiptsAfter: number | null;
}

export const EMPTY_STATE: State = {
	eventsAt: null,
	sentAtCursor: [],
	prs: {},
	notifySeq: null,
	handing: {},
	receiptsAfter: null
};

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

async function readJson(file: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(file, 'utf8'));
	} catch {
		return null;
	}
}

/** Writes whole, through a temporary file, 0600. */
async function writeJson(file: string, value: unknown): Promise<void> {
	const tmp = `${file}.${process.pid}.tmp`;
	await writeFile(tmp, JSON.stringify(value, null, '\t') + '\n', { mode: 0o600 });
	await rename(tmp, file);
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : null);

export function parseSettings(v: unknown): Settings {
	const o = isObj(v) ? v : {};
	return {
		fleet: str(o.fleet),
		share: o.share !== false,
		inbound: o.inbound !== false,
		autoHand: o.autoHand === true,
		axi: str(o.axi),
		infinitaryData: str(o.infinitaryData)
	};
}

export function parseState(v: unknown): State {
	const o = isObj(v) ? v : {};
	const handing: Record<string, Handing> = {};
	if (isObj(o.handing))
		for (const [id, h] of Object.entries(o.handing))
			if (isObj(h) && typeof h.event === 'string' && typeof h.requestId === 'string')
				handing[id] = { event: h.event, requestId: h.requestId, at: Number(h.at) || 0 };
	const prs: Record<string, TaskPr> = {};
	if (isObj(o.prs))
		for (const [id, p] of Object.entries(o.prs))
			if (isObj(p) && typeof p.url === 'string' && typeof p.repo === 'string')
				prs[id] = {
					url: p.url,
					repo: p.repo,
					number: Number(p.number),
					...(typeof p.title === 'string' ? { title: p.title } : {})
				};
	return {
		eventsAt: typeof o.eventsAt === 'number' ? o.eventsAt : null,
		sentAtCursor: Array.isArray(o.sentAtCursor)
			? o.sentAtCursor.filter((x): x is string => typeof x === 'string')
			: [],
		prs,
		notifySeq: typeof o.notifySeq === 'number' ? o.notifySeq : null,
		handing,
		receiptsAfter: typeof o.receiptsAfter === 'number' ? o.receiptsAfter : null
	};
}

function parseShip(v: unknown): Ship | null {
	if (!isObj(v) || typeof v.gateway !== 'string' || typeof v.deviceId !== 'string') return null;
	return {
		gateway: v.gateway,
		deviceId: v.deviceId,
		name: typeof v.name === 'string' ? v.name : '',
		user: str(v.user),
		pins: Array.isArray(v.pins) ? (v.pins as PinnedPasskey[]) : null,
		pairedAt: typeof v.pairedAt === 'string' ? v.pairedAt : ''
	};
}

/** The bridge's directory, read and written. */
export class BridgeStore {
	constructor(readonly dir: string) {}

	private file = (name: string) => path.join(this.dir, name);

	async ensure(): Promise<void> {
		await mkdir(this.dir, { recursive: true, mode: 0o700 });
		await chmod(this.dir, 0o700);
	}

	async settings(): Promise<Settings> {
		return parseSettings(await readJson(this.file('settings.json')));
	}

	async saveSettings(s: Settings): Promise<void> {
		await this.ensure();
		await writeJson(this.file('settings.json'), s);
	}

	async state(): Promise<State> {
		return parseState(await readJson(this.file('state.json')));
	}

	async saveState(s: State): Promise<void> {
		await this.ensure();
		await writeJson(this.file('state.json'), s);
	}

	/** The pairing and its key, or null while it is not paired. */
	async ship(): Promise<{ ship: Ship; key: DeviceKey } | null> {
		const ship = parseShip(await readJson(this.file('ship.json')));
		if (!ship) return null;
		let text: string;
		try {
			text = await readFile(this.file('key'), 'utf8');
		} catch {
			return null;
		}
		const key = importKey(text);
		return key ? { ship, key } : null;
	}

	/** Keeps a pairing: the key first, so a ship record never names a key that is not there. */
	async keep(ship: Ship, key: DeviceKey): Promise<void> {
		await this.ensure();
		const tmp = this.file(`key.${process.pid}.tmp`);
		await writeFile(tmp, exportKey(key) + '\n', { mode: 0o600 });
		await rename(tmp, this.file('key'));
		await writeJson(this.file('ship.json'), ship);
	}

	/** Forgets the pairing and where the pollers were; the person's choices stay. */
	async forget(): Promise<void> {
		await rm(this.file('ship.json'), { force: true });
		await rm(this.file('key'), { force: true });
		await rm(this.file('state.json'), { force: true });
	}
}
