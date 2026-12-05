import {
	knowledgeRule,
	setupSteps,
	worksForTeam,
	type KnowledgeRule,
	type KnowledgeSetupView,
	type KnowledgeTeamView
} from '../../knowledge';
import { readKnowledgeView } from './knowledge';
import { readPrefs } from './knowledge-prefs';
import { readUsage } from './knowledge-usage';
import type { CloudSettings } from './settings';

/**
 * Fleet → Knowledge's data (lib/knowledge.ts KnowledgeSetupView), read from the cloud
 * directory, and what the header's team chip and the agent material take from it.
 */

export type KnowledgeSetup = KnowledgeSetupView;

export async function readKnowledgeSetup(
	settings: CloudSettings,
	now = new Date()
): Promise<KnowledgeSetup> {
	const [view, prefs, usage] = await Promise.all([
		readKnowledgeView(settings, now.getTime()),
		readPrefs(settings.dir),
		readUsage(settings.dir, now)
	]);
	return {
		view,
		prefs,
		usage,
		steps: setupSteps(view, prefs, usage),
		team: view.state === 'connected' ? worksForTeam(view, prefs) : null
	};
}

/** What the installed agent material says about team knowledge now (material/bundle.ts). */
export async function readKnowledgeRule(settings: CloudSettings): Promise<KnowledgeRule | null> {
	const [view, prefs] = await Promise.all([readKnowledgeView(settings), readPrefs(settings.dir)]);
	return knowledgeRule(view, prefs);
}

/** The header's team chip: the team this ship works for and the others it reaches, or null when it reaches none. */
export interface KnowledgeChip {
	team: { slug: string; name: string; role: string };
	teams: { slug: string; name: string; role: string }[];
}

export async function readKnowledgeChip(settings: CloudSettings): Promise<KnowledgeChip | null> {
	const [view, prefs] = await Promise.all([readKnowledgeView(settings), readPrefs(settings.dir)]);
	const team = view.state === 'connected' ? worksForTeam(view, prefs) : null;
	if (!team) return null;
	const pick = (t: KnowledgeTeamView) => ({ slug: t.slug, name: t.name, role: t.role });
	return { team: pick(team), teams: view.teams.map(pick) };
}
