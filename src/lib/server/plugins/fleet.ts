import path from 'node:path';
import { FLEET_FIRST_VERSION } from '../../fleet';
import { readSavedFeatures } from '../features';
import { defaultConfigDir, isEnabled, PLUGINS_FILE, PluginConfigFile } from './config';

/**
 * Fleet, the plugin bundled with Wheelhouse (plugins/fleet): Fleet's menu
 * section and pages, the header's team chip and the team knowledge Firstmate
 * and its crews reach. It has one switch for the whole of Wheelhouse and is off
 * by default while it is being built. Its pages include Fleet → Remotes, remote
 * access and the pairing with the gateway; off, both keep running as they are, managed with
 * `wheelhouse remote` in a terminal.
 */
export const FLEET_PLUGIN = 'fleet';

/** Its manifest's enable rule (plugins/fleet/.wheelhouse-plugin/plugin.json). */
const RULE = { id: FLEET_PLUGIN, enabledByDefault: false };

const files = new Map<string, PluginConfigFile>();

/**
 * Whether the captain's plugins file leaves Fleet on, read straight from the
 * file (re-read as it changes): for what runs outside the web server, which
 * has no plugin registry, such as the cloud connector registering the team
 * knowledge servers and the agent material. An unreadable file keeps the
 * default, as the registry does.
 */
export async function fleetSwitchedOn(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
	const file = path.join(defaultConfigDir(env), PLUGINS_FILE);
	let f = files.get(file);
	if (!f) files.set(file, (f = new PluginConfigFile(file)));
	const { config } = await f.current();
	return isEnabled(config, RULE, '', true);
}

/**
 * Whether Fleet's later pieces may run outside the web server: the team knowledge servers
 * Firstmate and its crews reach, and the fleets' comms the connector keeps. In Fleet's first
 * version (lib/fleet.ts) they wait, whether Fleet is on or off.
 */
export async function fleetLaterSwitchedOn(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
	return !FLEET_FIRST_VERSION && (await fleetSwitchedOn(env));
}

/**
 * Whether the fleets' comms may run outside the web server for Fleet → Chat: Fleet on and
 * Settings → Experimental → Crew chat on, in Fleet's first version too.
 */
export async function fleetChatSwitchedOn(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
	if (!(await fleetSwitchedOn(env))) return false;
	return (await readSavedFeatures(defaultConfigDir(env))).crewChat;
}

/** Whether the connector keeps the fleets' comms: for Fleet's later pieces, or for Fleet → Chat. */
export async function fleetCommsSwitchedOn(env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
	return (await fleetLaterSwitchedOn(env)) || (await fleetChatSwitchedOn(env));
}
