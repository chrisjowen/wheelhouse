import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { MATE_NAME_PATTERN } from '$lib/mate-name';
import { cleanMateName, parseMateNames } from '$lib/matenames';
import { defaultConfigDir } from './plugins/config';

/**
 * Second mates' display names (lib/matenames.ts), in Wheelhouse's own config
 * directory (`<config-dir>/mate-names.json`), never in the Firstmate home: the
 * registry and every id stay as they are. One file, id → name.
 */

export const MATE_NAMES_FILE = 'mate-names.json';

const fileIn = (configDir: string) => path.join(configDir, MATE_NAMES_FILE);

/** Every saved display name; none when the file is missing or unreadable. */
export async function readMateNames(
	configDir = defaultConfigDir(process.env)
): Promise<Record<string, string>> {
	try {
		return parseMateNames(JSON.parse(await readFile(fileIn(configDir), 'utf8')));
	} catch {
		return {};
	}
}

/**
 * Gives a second mate a display name, or clears it when `name` is empty or
 * its id. Throws on an id that is not a second mate's. Returns every name after.
 */
export async function saveMateName(
	id: string,
	name: string,
	configDir = defaultConfigDir(process.env)
): Promise<Record<string, string>> {
	if (!MATE_NAME_PATTERN.test(id)) throw new Error(`“${id}” is not a second mate’s id.`);
	const names = await readMateNames(configDir);
	const clean = cleanMateName(name);
	if (clean && clean !== id) names[id] = clean;
	else delete names[id];
	await mkdir(configDir, { recursive: true });
	const target = fileIn(configDir);
	const temporary = `${target}.${randomUUID()}.tmp`;
	try {
		await writeFile(temporary, `${JSON.stringify(names, null, 2)}\n`, { mode: 0o600 });
		await rename(temporary, target);
	} catch (error) {
		await unlink(temporary).catch(() => {});
		throw error;
	}
	return names;
}
