import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { currentTv } from '$lib/server/tvroute';
import type { RequestHandler } from './$types';

/**
 * Everything `/tv` draws (lib/tv.ts `TvState`): the Bridge's tasks, the decisions
 * waiting on the captain, Health and the fleet's events. A TV left on its ambient
 * screen reads it every few minutes, which keeps its screen and relay session alive.
 */
export const GET: RequestHandler = async () => json(await currentTv(), { headers: NO_STORE });
