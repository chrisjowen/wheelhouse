# Fleet

The Fleet plugin, bundled with Wheelhouse in the installed-plugin format: everything beyond this computer, as one plugin the captain can turn off. Wheelhouse ships this folder in its package and loads it at startup through the same loader as an installed plugin, shown as built in.

```
.wheelhouse-plugin/plugin.json   the manifest: id, version, contract, entries, enable rule, slots
wheelhouse/server/index.js       providers and contributions (ESM, no dependencies)
```

It adds the **Fleet** section of the menu (Overview, People, Firstmates & machines, Knowledge and Events, each its own page under it) and the **Fleet** chip in the header, which switches between the captain's fleets. It asks for the `cloud` capability: its `fleets` provider reads the captain's fleets on Fleetyard through this Mac's pairing (`ctx.cloud.fleets`), and Wheelhouse's own route makes the changes the captain asks for in their browser (make or join a fleet, take one of their machines out of a fleet or put it back). Both are drawn by Wheelhouse's own code, which a plugin bundled with Wheelhouse may name: the section is `fleet/menu` (`src/lib/nav.ts`, `PLUGIN_SECTIONS`, a `nav.section`, which only a bundled plugin can add) and the chip is the `fleet/team-chip` panel (a `header.indicator`).

It is off by default while it is being built, with one switch for the whole of Wheelhouse (`perProject: false`) in **Settings → Plugins → Fleet**, or `{ "plugins": { "fleet": { "enabled": true } } }` in `plugins.json`. Off, there is no Fleet anywhere: no menu section, no Fleet pages, no team chip, and no team knowledge for Firstmate and its crews (their `docket-<team>` servers are removed from Claude Code and the brief no longer mentions them). Remote access and the pairing with the gateway are the **Remote** tab of its **Fleet** page (`/fleet?tab=remote`); off, they keep running as they are (a started connection stays up, the pairing is kept), and `wheelhouse remote` manages them in a terminal.

See [docs/plugins.md](../../docs/plugins.md#fleet).
