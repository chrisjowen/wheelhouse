/**
 * Fleet, bundled with Wheelhouse in the installed-plugin format: everything
 * beyond this computer, as one plugin the captain can turn off. It adds Fleet's
 * menu section (Comms, Overview, People, Firstmates & machines, Knowledge,
 * Events) and the header's fleet chip. Both are drawn by Wheelhouse's own code, which a
 * plugin bundled with Wheelhouse may name: the section is `fleet/menu`
 * (src/lib/nav.ts PLUGIN_SECTIONS) and the chip is the `fleet/team-chip` panel
 * (src/lib/plugins/panels.ts), which shows the fleet the captain is looking at,
 * switches between their fleets, and the team this ship works for.
 *
 * It asks for the `cloud` capability: its `fleets` provider reads the captain's
 * fleets on Fleetyard through this Mac's pairing (`ctx.cloud.fleets`, signed with
 * a key it never sees), for the chip and Fleet's pages. Making or joining a fleet,
 * and taking a machine of the captain's out of one, are made only from the
 * captain's own browser session, through Wheelhouse's own route, never here.
 *
 * Its UI bundle is Fleetyard's own `<fleet-comms>` and `<fleet-chat>` elements,
 * vendored unchanged (wheelhouse/ui/VENDORED.md), which Fleet → Comms and Fleet →
 * Chat draw so Wheelhouse and fleetyard.io show a fleet's comms and chat the same way.
 *
 * Off, Wheelhouse has no Fleet anywhere: no menu section, no Fleet pages, no
 * team chip, and no team knowledge for Firstmate and its crews (their
 * `docket-<team>` servers are removed and the brief no longer mentions them).
 * The pairing with the gateway and remote access keep running; their page,
 * Fleet → Remotes, is Fleet's, so they are managed with `wheelhouse remote`.
 *
 * It has one switch for the whole of Wheelhouse (`perProject: false`), never
 * one per project.
 *
 * @typedef {import('@chrisjowen/wheelhouse-plugin-sdk').WheelhousePlugin} WheelhousePlugin
 */

const SOURCE = 'Wheelhouse';

/** Present while the plugin is on; what the section and the chip show is Wheelhouse's own. */
const on = async () => ({
	available: true,
	value: {},
	source: SOURCE,
	observedAt: new Date().toISOString()
});

/**
 * The captain's fleets (`GET /v1/fleets`, wheelhouse-cloud docs/protocol.md §6.14),
 * as the gateway answered: which fleets they are in, whether this Mac is in each, and
 * invites waiting for them. A refusal that will not clear by asking again (not paired,
 * no fleets on this gateway, this Mac unknown there) is an answer too; anything else
 * (the gateway unreachable, asked to slow down) is not available, and asked again soon.
 *
 * @param {import('@chrisjowen/wheelhouse-plugin-sdk').ProviderContext} ctx
 */
const fleets = async (ctx) => {
	if (!ctx.cloud) return { available: false, reason: 'Fleet has no way to reach Fleetyard.' };
	const answer = await ctx.cloud.fleets('GET', '/v1/fleets');
	if (!answer.ok && ![401, 403, 404, 409].includes(answer.status))
		return { available: false, reason: answer.message };
	return {
		available: true,
		value: answer,
		source: 'Fleetyard',
		observedAt: new Date().toISOString()
	};
};

/** @type {WheelhousePlugin} */
export default {
	apiVersion: 1,
	id: 'fleet',
	name: 'Fleet',
	version: '0.3.0',
	providers: [
		{ id: 'on', scope: 'fleet', ttlMs: 60_000, fetch: on },
		{ id: 'fleets', scope: 'fleet', ttlMs: 60_000, timeoutMs: 10_000, fetch: fleets }
	],
	contributions: [
		{
			slot: 'nav.section',
			id: 'menu',
			title: 'Fleet',
			provider: 'on',
			render: /** @type {any} */ ({ component: 'fleet/menu' })
		},
		{
			slot: 'header.indicator',
			id: 'team',
			title: 'Team',
			provider: 'on',
			render: /** @type {any} */ ({ component: 'fleet/team-chip' })
		}
	]
};
