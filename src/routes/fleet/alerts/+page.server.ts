import { currentFleet, fleetNotifyOn, localNotify } from '$lib/server/runtime';
import type { PageServerLoad } from './$types';

/** Fleet → Alerts: the captain's rules, defaults and Sent lately, and their projects for a passage step. */
export const load: PageServerLoad = async () => {
	const on = await fleetNotifyOn();
	const fleet = await currentFleet();
	return {
		alerts: on ? await localNotify().rules.view() : null,
		projects: fleet.projects
			.filter((p) => p.registered && p.id !== 'unassigned')
			.map((p) => ({ id: p.id, name: p.name }))
	};
};
