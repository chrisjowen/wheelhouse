import { existsSync } from 'node:fs';
import { copyFile, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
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

/**
 * The Shared review plugin, once bundled with Wheelhouse, is retired too: on
 * any live preview, Review ▾ → Request feedback from fleet asks fleet members
 * for a review in Wheelhouse's own live review instead. Nothing is left to
 * load it, and a plugins.json entry for it is ignored, as for any plugin that
 * is not loaded. Its desk kept each closed review's comments in its state
 * folder as bundles/<id>.json; at startup those are copied, once, to
 * exports/shared-review/bundles/ in Wheelhouse's state directory, with a
 * README.txt saying what they are. The originals are left where they are.
 */

/** Where the Shared review desk kept its state: $WH_REVIEW_STATE, else plugins/shared-review in Wheelhouse's state directory. */
export function sharedReviewDir(stateDir: string, env: NodeJS.ProcessEnv): string {
	if (env.WH_REVIEW_STATE) return path.resolve(env.WH_REVIEW_STATE);
	return path.join(stateDir, 'plugins', 'shared-review');
}

/** Where its past review bundles are copied to. */
export function sharedReviewExportDir(stateDir: string): string {
	return path.join(stateDir, 'exports', 'shared-review');
}

/**
 * Copy the desk's bundles in `from` to `to`, unless `to` already has its
 * README.txt (written last, so an export cut short is tried again). Returns
 * the file names copied: none when there is nothing to copy or it is done.
 */
export async function exportSharedReviews(from: string, to: string): Promise<string[]> {
	if (existsSync(path.join(to, 'README.txt'))) return [];
	let names: string[];
	try {
		const entries = await readdir(path.join(from, 'bundles'), { withFileTypes: true });
		names = entries
			.filter((e) => e.isFile() && e.name.endsWith('.json'))
			.map((e) => e.name)
			.sort();
	} catch {
		return [];
	}
	if (!names.length) return [];
	// Reviewers' names and comments, kept as private as the desk kept them.
	await mkdir(path.join(to, 'bundles'), { recursive: true, mode: 0o700 });
	for (const name of names)
		await copyFile(path.join(from, 'bundles', name), path.join(to, 'bundles', name));
	await writeFile(
		path.join(to, 'README.txt'),
		[
			'These are the past review bundles of the Shared review plugin, which Wheelhouse no longer ships.',
			'',
			'Each bundles/<id>.json is one closed review: its comment threads and replies, each marked',
			'as sent to Firstmate or not, with the names of any attachments.',
			'',
			`They were copied here once from ${path.join(from, 'bundles')}, which is left as it was.`,
			'',
			'To ask others for feedback on a preview now: on any live preview, Review ▾ → Request',
			'feedback from fleet.',
			''
		].join('\n'),
		{ mode: 0o600 }
	);
	return names;
}
