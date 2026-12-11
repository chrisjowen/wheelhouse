import path from 'node:path';
import { version } from '../../../../package.json';
import { parseHarness, type Harness } from '../../harness';
import type { FirstmateInstall } from '../firstmate/install';
import { cloudSettings } from '../cloud/local';
import { readKnowledgeRule } from '../cloud/knowledge-setup';
import { defaultConfigDir } from '../plugins/config';
import { fleetLaterSwitchedOn } from '../plugins/fleet';
import type { PluginRegistry } from '../plugins/registry';
import { HOOK_RECORD, sessionScope } from '../sessions/firstmate';
import { defaultStateDir } from '../store/store';
import { contextFileFor } from './context';
import { materialDir } from './manifest';
import type { SkillsCli } from './ops';
import {
	briefIncludeFile,
	cached,
	gitHead,
	MaterialSync,
	reviewSurfaceOf,
	syncMaterial,
	type MaterialContext,
	type MaterialResult
} from './sync';

/**
 * The server's side of the agent material: the context it syncs with, and
 * the `MaterialSync` the runtime keeps. Only a server started by the
 * `wheelhouse` CLI (which sets WHEELHOUSE_INSTALL_DIR) installs anything.
 * It also keeps the worker block in the home's brief include file, and the
 * session context beside the hook record of the session it starts.
 */

export function materialContext(
	install: Pick<FirstmateInstall, 'firstmateDir' | 'homeDir'>,
	env: NodeJS.ProcessEnv
): MaterialContext {
	return {
		install,
		env,
		configDir: defaultConfigDir(env),
		skillsRoot: env.WHEELHOUSE_INSTALL_DIR
			? path.join(env.WHEELHOUSE_INSTALL_DIR, 'skills')
			: undefined,
		version,
		briefInclude: briefIncludeFile(install.homeDir),
		contextFile: contextFileFor(
			path.join(sessionScope(defaultStateDir(env), install.homeDir), HOOK_RECORD)
		),
		url: env.WHEELHOUSE_URL || null
	};
}

/** The harness Firstmate runs on, as the CLI chose it (claude when unset or unknown). */
export function serverHarness(env: NodeJS.ProcessEnv): Harness {
	try {
		return parseHarness(env.WHEELHOUSE_HARNESS);
	} catch {
		return 'claude';
	}
}

/**
 * What the material says about team knowledge now; nothing when it cannot be
 * read, or while the Fleet plugin, which brings the team's knowledge, is off (or in its
 * first version, which has none).
 */
async function knowledgeOf(env: NodeJS.ProcessEnv) {
	if (!(await fleetLaterSwitchedOn(env).catch(() => false))) return null;
	return readKnowledgeRule(cloudSettings(env)).catch(() => null);
}

/** Sync once now, with the review surface the plugins name (setup's connection and finish). */
export async function syncForServer(
	install: Pick<FirstmateInstall, 'firstmateDir' | 'homeDir'>,
	env: NodeJS.ProcessEnv,
	plugins?: PluginRegistry
): Promise<MaterialResult> {
	const reviewSurface = plugins
		? reviewSurfaceOf(await plugins.roleProvider('review.surface'), plugins.status())
		: null;
	return syncMaterial(materialContext(install, env), {
		reviewSurface,
		harness: serverHarness(env),
		knowledge: await knowledgeOf(env)
	});
}

/** What Settings → Agent material changes items with: the server's own context and inputs. */
export async function serverMaterial(
	install: Pick<FirstmateInstall, 'firstmateDir' | 'homeDir'>,
	env: NodeJS.ProcessEnv,
	plugins: PluginRegistry
): Promise<SkillsCli> {
	const ctx = materialContext(install, env);
	return {
		ctx,
		inputs: {
			reviewSurface: reviewSurfaceOf(
				await plugins.roleProvider('review.surface'),
				plugins.status()
			),
			harness: serverHarness(env),
			knowledge: await knowledgeOf(env)
		},
		dir: materialDir(ctx.configDir)
	};
}

/** Firstmate's commit is read at most once a minute, though the fleet is collected far more often. */
const COMMIT_MS = 60_000;
/** The team knowledge rule is read again at most this often. */
const KNOWLEDGE_MS = 30_000;

export function materialSync(
	install: Pick<FirstmateInstall, 'firstmateDir' | 'homeDir'>,
	env: NodeJS.ProcessEnv,
	plugins: PluginRegistry,
	log: (line: string) => void
): MaterialSync {
	const commit = cached(() => gitHead(install.firstmateDir), COMMIT_MS);
	// A team given or taken away, or the captain's habits changed, reach the material within a minute.
	const knowledge = cached(() => knowledgeOf(env), KNOWLEDGE_MS);
	const ctx: MaterialContext = { ...materialContext(install, env), commit: () => commit() };
	return new MaterialSync(
		async () => ({
			reviewSurface: reviewSurfaceOf(
				await plugins.roleProvider('review.surface'),
				plugins.status()
			),
			harness: serverHarness(env),
			knowledge: await knowledge(),
			firstmateCommit: await commit()
		}),
		(inputs) => syncMaterial(ctx, inputs),
		log
	);
}
