# The Infinitary Fleet panel

A panel for [Infinitary](https://getinfinitary.com) that shows a Wheelhouse fleet in its right rail: the fleet's feed, its members, your notifications and the pull requests waiting for your review, with one click to hand what waits on you to your first mate, and a way to tell the fleet something. Setup and what it reads and writes: [docs/infinitary.md](../../docs/infinitary.md).

It is an ordinary panel folder, written as Infinitary's own panels are (`docs/personal-panels.md` in Infinitary, "Panels for others"): `panel.tsx` and the files it imports, built from React and `@infinitary/ui` alone, with `manifest.json` naming what it reaches. It has no `server.ts` and fetches nothing: everything goes through two of the person's connections in Infinitary, under their rules in Settings → Integrations.

| Connection                                               | Actions                                                                                                                                                                  | For                                                                       |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------- |
| **Fleetyard** (the fleet MCP server, `<gateway>/v1/mcp`) | `fleet_list`, `fleet_feed`, `fleet_people`, `fleet_notifications`, `reviews_waiting`, `notification_state`, `tell_fleet`, `send_to_first_mate`; event `resource_changed` | Everything it shows, and what the person sends                            |
| **GitHub**                                               | `read`, `write`                                                                                                                                                          | A pull request's size and checks, and the person's review, posted as them |

It also uses two of the host's own pointers, each only on the person's click: `point.openSettings` (to open Integrations or Automation during setup) and `point.draft` (to put words for the first mate in the person's next message).

| File        | What it draws                                                                             |
| ----------- | ----------------------------------------------------------------------------------------- |
| `panel.tsx` | The panel: not connected yet, connected, or connection lost; the tabs, the strip and Undo |
| `setup.tsx` | The three first-run steps                                                                 |
| `views.tsx` | Feed, Members, For you, Reviews and Tell                                                  |
| `fleet.ts`  | The calls, and the server's answers turned into what the views draw                       |
| `panel.css` | Layout, in the app's tokens only                                                          |

`wheelhouse fleet-panel --copy <dir>` puts a copy where Infinitary can add it from.
