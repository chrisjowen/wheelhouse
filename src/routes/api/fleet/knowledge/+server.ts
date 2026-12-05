import { json } from '@sveltejs/kit';
import { cloudSettings } from '$lib/server/cloud/local';
import { changePrefs, parseChange } from '$lib/server/cloud/knowledge-prefs';
import { readKnowledgeSetup } from '$lib/server/cloud/knowledge-setup';
import { NO_STORE, readJson } from '$lib/server/http';
import type { RequestHandler } from './$types';

const MAX_REQUEST_BYTES = 16 * 1024;

/**
 * This ship's team knowledge, for Fleet → Knowledge and its guided setup: what the
 * connector keeps (never a token), the captain's choices, the last week's usage and
 * where the setup stands.
 */
export const GET: RequestHandler = async () =>
	json(await readKnowledgeSetup(cloudSettings()), { headers: NO_STORE });

/**
 * Change the captain's choices: `worksFor` (a team this ship reaches), `habits`
 * (`{ search, file, report }`), `sources` (project ids) or `surveyed: true`. What crews
 * may do stays the gateway's to decide. The agent material picks the change up within a
 * minute (material/server.ts). Origin and session token are checked in hooks.server.ts;
 * captain-only (agentauth.ts).
 */
export const POST: RequestHandler = async ({ request }) => {
	const read = await readJson(request, MAX_REQUEST_BYTES);
	if (!read.ok) return read.response;
	const change = parseChange(read.body);
	if (!change.ok) return json({ message: change.error }, { status: 400, headers: NO_STORE });
	const settings = cloudSettings();
	if (typeof read.body.worksFor === 'string') {
		const { view } = await readKnowledgeSetup(settings);
		if (!view.teams.some((t) => t.slug === read.body.worksFor))
			return json(
				{ message: 'This ship does not reach that team’s knowledge.' },
				{ status: 409, headers: NO_STORE }
			);
	}
	await changePrefs(settings.dir, change.apply);
	return json(await readKnowledgeSetup(settings), { headers: NO_STORE });
};
