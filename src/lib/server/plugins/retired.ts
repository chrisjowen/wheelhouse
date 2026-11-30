import { rm } from 'node:fs/promises';
import path from 'node:path';
import { ROLES } from '../../plugins/types';
import { chooseRole, forgetPlugin } from './config';
import { readInstalled, writeInstalled } from './installed';

/**
 * Plugins Wheelhouse no longer takes, because what they did is now part of it.
 * At startup, before installed plugins load, an install of one is removed (its
 * copy, its record in installed.json, its entry in plugins.json and any role it
 * held), once, with a line saying why; `wheelhouse plugin install` refuses it.
 *
 * Docket's plugin (chrisjowen/docket) drew a project's docket and its search
 * results in the chat from a docket viewer the captain launched here. A team's
 * Docket now reaches Firstmate and its crews through the fleet (Fleet →
 * Knowledge), as an MCP server Wheelhouse registers and keeps current.
 */

export interface RetiredPlugin {
	id: string;
	/** `org/repo` on GitHub. */
	repository: string;
	why: string;
}

export const RETIRED_PLUGINS: readonly RetiredPlugin[] = [
	{
		id: 'docket',
		repository: 'chrisjowen/docket',
		why: 'Docket’s plugin is retired: a team’s Docket reaches Firstmate and its crews through the fleet now (Fleet → Knowledge).'
	}
];

/** The retired plugin a repository or id is, if any. */
export function retiredPlugin(
	repositoryOrId: string,
	list: readonly RetiredPlugin[] = RETIRED_PLUGINS
): RetiredPlugin | null {
	const want = repositoryOrId.toLowerCase();
	return list.find((p) => p.repository.toLowerCase() === want || p.id === want) ?? null;
}

/**
 * Remove every retired plugin installed in `dir`, with its settings in the
 * plugins file in `configDir`. Returns the ids removed; anything it cannot do
 * is said and left, so a running Wheelhouse still starts.
 */
export async function retirePlugins(
	dir: string,
	configDir: string,
	log: (line: string) => void,
	list: readonly RetiredPlugin[] = RETIRED_PLUGINS
): Promise<string[]> {
	const read = await readInstalled(dir);
	if (!read.ok) return [];
	const installed = read.installed;
	const removed: string[] = [];
	for (const [id, record] of Object.entries(installed.plugins)) {
		const retired = list.find(
			(p) => p.repository.toLowerCase() === record.repository.toLowerCase()
		);
		if (!retired) continue;
		try {
			await rm(path.join(dir, id), { recursive: true, force: true });
		} catch (e) {
			log(`Could not remove the retired plugin ${id}: ${(e as Error).message}`);
			continue;
		}
		delete installed.plugins[id];
		removed.push(id);
	}
	if (!removed.length) return [];
	await writeInstalled(dir, installed);
	for (const id of removed) {
		const forgot = await forgetPlugin(configDir, id);
		if (!forgot.ok) log(`Could not drop ${id}’s settings: ${forgot.error}`);
		for (const role of ROLES) await chooseRole(configDir, role, null, id);
		const why = list.find((p) => p.id === id)?.why ?? `${id} is retired.`;
		log(`Removed the ${id} plugin. ${why}`);
	}
	return removed;
}
