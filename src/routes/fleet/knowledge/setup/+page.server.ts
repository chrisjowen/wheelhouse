import { isSetupStep, type KnowledgeSetupView } from '$lib/knowledge';
import type { FleetView } from '$lib/types';
import type { PageServerLoad } from './$types';

/**
 * Fleet → Knowledge → Set up: the guided setup, one step a page (`?step=`), opening on the
 * first step left to do. The projects it offers to learn from are Firstmate's registered
 * ones.
 */
export const load: PageServerLoad = async ({ parent, url }) => {
	const { knowledge, fleet } = await parent();
	const setup = knowledge as KnowledgeSetupView | null;
	const asked = url.searchParams.get('step');
	const step = isSetupStep(asked)
		? asked
		: (setup?.steps.find((s) => s.state !== 'done')?.step ?? 'team');
	const projects = ((fleet as FleetView | null)?.projects ?? [])
		.filter((p) => p.registered)
		.map((p) => ({ id: p.id, name: p.name, description: p.description }));
	return { step, projects };
};
