import { error, json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { currentTvTask } from '$lib/server/tvroute';
import type { RequestHandler } from './$types';

/** One task as the TV's Task screen shows it: its card, the callout, its facts and its timeline's lanes. */
export const GET: RequestHandler = async ({ params }) => {
	const view = await currentTvTask(params.id);
	if (!view) error(404, `There is no task called ${params.id}.`);
	return json(view, { headers: NO_STORE });
};
