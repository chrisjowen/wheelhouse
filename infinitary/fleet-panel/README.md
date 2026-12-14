# The Infinitary Fleet panel

A panel for [Infinitary](https://getinfinitary.com) that shows a Wheelhouse fleet in its right rail: the fleet's feed, its members, your notifications and the pull requests waiting for your review, with one click to hand what waits on you to your first mate, and a way to tell the fleet something. Setup and what it reads and writes: [docs/infinitary.md](../../docs/infinitary.md).

It is an ordinary panel folder, written as Infinitary's own panels are (`docs/personal-panels.md` in Infinitary, "Panels for others"): `panel.tsx` and the files it imports, built from React and `@infinitary/ui` alone, with `manifest.json` naming what it reaches. It has no `server.ts` and fetches nothing: everything goes through two of the person's connections in Infinitary, under their rules in Settings → Integrations.

| Connection                                       | Actions                                                                                                                                                               | For                                                                       |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| **Fleet bridge** (`wheelhouse fleet-bridge mcp`) | `bridge_status`, `bridge_sync`, `bridge_fleets`, `bridge_connect`, `bridge_setup`, `tell_fleet`, `notification_state`, `send_to_first_mate`; event `resource_changed` | Everything it shows, the first-run steps, and what the person sends       |
| **GitHub**                                       | `read`, `write`                                                                                                                                                       | A pull request's size and checks, and the person's review, posted as them |

| File        | What it draws                                                                                    |
| ----------- | ------------------------------------------------------------------------------------------------ |
| `panel.tsx` | The panel: not connected yet, connected, or connection lost; the tabs, the bridge strip and Undo |
| `setup.tsx` | The four first-run steps                                                                         |
| `views.tsx` | Feed, Members, For you, Reviews and Tell                                                         |
| `bridge.ts` | The calls, and the shapes the bridge answers                                                     |
| `panel.css` | Layout, in the app's tokens only                                                                 |

`wheelhouse fleet-bridge panel --copy <dir>` puts a copy where Infinitary can add it from.
