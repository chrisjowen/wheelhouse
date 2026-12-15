import { json } from '@sveltejs/kit';
import { NO_STORE } from '$lib/server/http';
import { parseFleetsList } from '$lib/server/cloud/fleets';
import { me } from '$lib/server/cloud/comms-route';
import { fleetMembersCloud } from '$lib/server/runtime';
import type { RequestHandler } from './$types';

const isObj = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * What the fleet allows (Fleetyard's Settings → Preview reviews): the longest open time,
 * whether reviewers may click and type and the scribe may run, and whether the captain
 * may ask at all. Fleetyard checks it again; this only shapes the sheet.
 */
function limitsOf(v: unknown) {
	const l = isObj(v) && isObj(v.limits) ? v.limits : {};
	return {
		limits: {
			maxMinutes: typeof l.maxMinutes === 'number' && l.maxMinutes > 0 ? l.maxMinutes : 24 * 60,
			interact: l.interact !== false,
			scribe: l.scribe !== false
		},
		mayAsk: !isObj(v) || v.mayAsk !== false,
		why: isObj(v) && typeof v.why === 'string' ? v.why.slice(0, 300) : null
	};
}

/**
 * Who the captain can ask for feedback on a live preview (Request feedback from fleet):
 * each team fleet this Mac is in, with its people but the captain. Fleet members only:
 * nobody outside a fleet can be asked. `{ fleets: [{ slug, name, people: [{ id, name, login }] }] }`.
 */
export const GET: RequestHandler = async () => {
	const cloud = await fleetMembersCloud();
	if (!cloud)
		return json(
			{ fleets: [], message: 'Fleet is off. Turn it on in Settings → Plugins → Fleet.' },
			{ headers: NO_STORE }
		);
	const listed = await cloud.call('GET', '/v1/fleets');
	const list = listed.ok ? parseFleetsList(listed.value) : null;
	if (!list) {
		const message = listed.ok ? 'Fleetyard’s answer could not be read.' : listed.message;
		return json({ fleets: [], message }, { headers: NO_STORE });
	}
	const fleets = [];
	for (const f of list.fleets.filter((f) => f.kind === 'company' && f.thisShip)) {
		const [people, mine, asks] = await Promise.all([
			cloud.people(f.slug),
			me(cloud, f.slug),
			cloud.call('GET', `/v1/fleets/${encodeURIComponent(f.slug)}/preview-reviews`)
		]);
		if (!people.ok) continue;
		fleets.push({
			slug: f.slug,
			name: f.name,
			...limitsOf(asks.ok ? asks.value : null),
			people: people.value.people
				.filter((p) => p.id !== mine)
				.map((p) => ({ id: p.id, name: p.name, login: p.login }))
		});
	}
	return json(
		{
			fleets,
			message: fleets.length ? null : 'This Mac is in no team fleet with other people yet.'
		},
		{ headers: NO_STORE }
	);
};
