import { currentTv } from '$lib/server/tvroute';
import type { PageServerLoad } from './$types';

/** What the TV draws first; after that it reads /api/tv/ itself (lib/client/tv.svelte.ts). */
export const load: PageServerLoad = async () => ({ tv: await currentTv() });
