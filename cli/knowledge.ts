import path from 'node:path';
import { Command } from 'commander';
import {
	KNOWLEDGE_SCOPES,
	USAGE_WINDOW_DAYS,
	type KnowledgeSetupView,
	type KnowledgeView
} from '../src/lib/knowledge';
import { KnowledgeBridge } from '../src/lib/server/cloud/knowledge-bridge';
import { appendUsage } from '../src/lib/server/cloud/knowledge-usage';
import { readKnowledgeSetup } from '../src/lib/server/cloud/knowledge-setup';
import {
	KnowledgeStore,
	readKnowledgeView,
	type BridgeCommand
} from '../src/lib/server/cloud/knowledge';
import { cloudKeychain } from '../src/lib/server/cloud/local';
import { cloudDir, CloudSettings } from '../src/lib/server/cloud/settings';
import { defaultConfigDir } from '../src/lib/server/plugins/config';

/**
 * `wheelhouse knowledge …`: this ship's access to its teams' Docket, which the
 * fleet's gateway gives over the connector (wheelhouse-cloud docs/protocol.md
 * §6.13). `status` says which teams and what crews may do there; `mcp <team>`
 * is the MCP server Claude Code runs for a team (registered as
 * `docket-<team>`), which is not for typing by hand.
 */

/** The command a running Wheelhouse registers with Claude Code for a team: this CLI's `knowledge mcp`. */
export function bridgeCommand(cliPath: () => string, configDir: string): BridgeCommand {
	return (slug) => ({
		command: process.execPath,
		args: [cliPath(), 'knowledge', 'mcp', slug, '--config-dir', configDir]
	});
}

const SCOPE_WORDS = new Map(KNOWLEDGE_SCOPES.map((s) => [s.scope as string, s.label]));

/** The status in lines, never with a token. */
export function knowledgeLines(v: KnowledgeView): string[] {
	const lines: string[] = [];
	const said: Record<KnowledgeView['state'], string> = {
		'not-paired': 'This ship has not joined a fleet: wheelhouse remote connect.',
		waiting: 'Not heard from the gateway yet: knowledge access comes while remote access runs.',
		'not-offered': `${v.gateway ?? 'The gateway'} gives ships no knowledge access.`,
		connected: `Connected through ${v.gateway}${v.online ? '' : ' (the connector is offline now)'}.`,
		'not-in-team': 'You are in no team with Knowledge on this fleet.',
		removed: 'This ship’s knowledge access was taken away.'
	};
	lines.push(said[v.state]);
	for (const t of v.teams) {
		lines.push(
			`${t.name} (${t.role}): ${t.server}${t.expired ? ', its token expired' : ''}`,
			`  may: ${t.scopes.map((s) => SCOPE_WORDS.get(s) ?? s).join('; ') || 'nothing'}`
		);
	}
	for (const w of v.withdrawn) lines.push(`Withdrawn: ${w.name}, ${w.at}`);
	if (v.registration?.error) lines.push(`Claude Code: ${v.registration.error}`);
	return lines;
}

/** The team this ship works for, the last week's use and the setup's next step, after the status. */
export function setupLines(s: KnowledgeSetupView): string[] {
	const lines: string[] = [];
	if (s.team) lines.push(`Works for: ${s.team.name} (${s.team.server}).`);
	const u = s.usage;
	lines.push(
		`Last ${USAGE_WINDOW_DAYS} days: ${u.searches} searches (${u.answered} found something), ${u.filed} facts filed.`
	);
	const next =
		s.steps.find((x) => x.state === 'todo') ?? s.steps.find((x) => x.state === 'blocked');
	if (next) lines.push(`Setup: ${next.title}: ${next.detail} See Fleet → Knowledge.`);
	return lines;
}

export function knowledgeCommand(): Command {
	const cmd = new Command('knowledge')
		.description(
			'This ship’s access to its teams’ knowledge (Docket) through its fleet: what Firstmate and its crews may use.'
		)
		.option(
			'--config-dir <dir>',
			'the Wheelhouse config directory (default: $WHEELHOUSE_CONFIG_DIR, else $XDG_CONFIG_HOME/wheelhouse, else ~/.config/wheelhouse)'
		);
	const dirOf = (c: Command) => {
		const dir = c.optsWithGlobals().configDir as string | undefined;
		return cloudDir(dir ? path.resolve(dir) : defaultConfigDir(process.env));
	};
	cmd
		.command('status')
		.description('Which teams’ knowledge this ship may use, and the MCP server for each.')
		.option('--json', 'as JSON')
		.action(async (o: { json?: boolean }, c: Command) => {
			const settings = new CloudSettings(dirOf(c), cloudKeychain());
			const v = await readKnowledgeView(settings);
			if (o.json) console.log(JSON.stringify(v, null, 2));
			else
				for (const line of [
					...knowledgeLines(v),
					...setupLines(await readKnowledgeSetup(settings))
				])
					console.log(line);
		});
	cmd
		.command('mcp')
		.description(
			'The MCP server (stdio) for a team’s knowledge, which Claude Code runs as docket-<team>; not for typing by hand.'
		)
		.argument('<team>', 'the team’s slug, such as payments')
		.action(async (team: string, _o: unknown, c: Command) => {
			const dir = dirOf(c);
			const store = new KnowledgeStore(dir, cloudKeychain());
			await new KnowledgeBridge({
				store,
				team,
				stdin: process.stdin,
				stdout: process.stdout,
				log: (line) => console.error(line),
				// What Fleet → Knowledge counts: the kind of each call, never its content.
				usage: (e) => appendUsage(dir, e)
			}).serve();
		});
	return cmd;
}
