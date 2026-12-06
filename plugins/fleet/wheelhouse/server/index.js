/**
 * Fleet, bundled with Wheelhouse in the installed-plugin format: everything
 * beyond this computer, as one plugin the captain can turn off. It adds Fleet's
 * menu section (Overview, Second mates, Knowledge, Events) and the header's
 * team chip. Both are drawn by Wheelhouse's own code, which a plugin bundled
 * with Wheelhouse may name: the section is `fleet/menu`
 * (src/lib/nav.ts PLUGIN_SECTIONS) and the chip is the `fleet/team-chip` panel
 * (src/lib/plugins/panels.ts), which shows the team this ship works for.
 *
 * Off, Wheelhouse has no Fleet anywhere: no menu section, no Fleet pages, no
 * team chip, and no team knowledge for Firstmate and its crews (their
 * `docket-<team>` servers are removed and the brief no longer mentions them).
 * The pairing with the gateway and remote access are Wheelhouse's own
 * (Settings → Remote access) and stay as they are.
 *
 * It reads nothing itself, and has one switch for the whole of Wheelhouse
 * (`perProject: false`), never one per project.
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

/** @type {WheelhousePlugin} */
export default {
	apiVersion: 1,
	id: 'fleet',
	name: 'Fleet',
	version: '0.1.0',
	providers: [{ id: 'on', scope: 'fleet', ttlMs: 60_000, fetch: on }],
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
