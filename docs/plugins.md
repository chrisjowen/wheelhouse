# Plugins

Plugins are "panels and providers". A provider reads data on the server; a contribution puts its output in one of the fixed slots below, drawn with Wheelhouse's built-in blocks, with a Svelte panel compiled into Wheelhouse (for a compiled-in or bundled plugin), with a custom element from an installed plugin's UI bundle, or as an MCP app from one of the plugin's own MCP servers. Plugins cannot add slots. A plugin is either compiled into Wheelhouse (under `src/lib/plugins/`; none ships today), bundled with it in the installed-plugin format (Project links, GitHub issues, Vault, Shared review, Skills and Fleet, under `plugins/`), or kept in a repository of its own and installed with `wheelhouse plugin install <org/repo>` or the Plugins page's **Install plugin** (see [Installed plugins](#installed-plugins)); all go through the same registry, checks and read-only context. The only iframes Wheelhouse draws for a plugin are MCP apps', drawn from a sandbox on another origin (see [MCP apps](#mcp-apps)); an installed plugin's custom element may draw its own, as Shared review's live thumbnails do.

| Slot               | About     | Where it shows                                                                                                                                        |
| ------------------ | --------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `project.tab`      | a project | its own page at `/projects/<id>/<plugin>/<tab>`, a tab in the row under the project's banner on its pages                                             |
| `harbour.card`     | a project | a card at the top of the project's work, on its Work tab                                                                                              |
| `task.section`     | a task    | a section at the end of the passage step named by `placement.step` (on the task page's Timeline), else a tab of its own, ordered by `placement.order` |
| `step.evidence`    | a task    | under the passage step named by `placement.step`                                                                                                      |
| `bridge.card`      | the fleet | under a Firstmate reply in the chat that contains one of the card's URLs exactly                                                                      |
| `home.card`        | the fleet | a tab of its own on the home page's rail, after Under way, Needs you and Landed, named by its title and counted by its `badge`                        |
| `header.indicator` | the fleet | a small pill in the header on every page, drawn by the plugin's own panel or element only; it shows nothing when it renders nothing                   |
| `nav.page`         | the fleet | its own page at `/plugins/<plugin>/<page>`, a top-level item in the left-hand menu after the built-in sections, with its manifest's `icon`            |
| `nav.section`      | the fleet | a section of the left-hand menu with pages of its own listed under it; only a plugin bundled with Wheelhouse, naming one of Wheelhouse's own sections |
| `preview.action`   | the fleet | a button on every live preview (the chat's preview boxes and a task's Live preview tab), drawn by the plugin's own element only, given that preview   |

**Isolation.** Each provider call runs with a timeout (3 s by default, at most 10 s) and its result is cached for the provider's `ttlMs` (a failure for at most 15 s); after that, the last good result is served, for up to 10 minutes, while one refresh runs. A provider that throws, times out or returns something malformed becomes "Not available" with the reason, in its own entry only; the rest of the page and every other plugin render as usual. A plugin's own panel mounts in the browser inside an error boundary, so a panel that throws is contained too; an installed plugin whose element's bundle fails to load says so in its own place. An installed plugin that cannot be read, is invalid or throws while it loads is listed as failed, with the reason, and the rest load as usual. Providers see copies of the fleet and read only through their context: `readFile` and `listDir` confined to the project clone, the task worktree or the Firstmate home (at most 64 KiB), `exec` in one of those with an argument array, no shell, a minimal environment and bounded time and output (at most 8 MiB), `changedFiles` for the files a task in scope changed against its base branch, `crewStructure` for how a task in scope worked inside it (its worker and helpers, their steps and the skills each used, folded from the worker's transcripts as the task page reads it; see [Crew structure](crew-structure.md)), `loopbackAddresses` for the addresses on this computer Wheelhouse has shown, `reservedPorts` for Wheelhouse's own ports, and `hostedPreviews` for where a hosted dev environment serves this computer's ports (see [Host routes and address rewrites](#host-routes-and-address-rewrites)). There is no way to write, message Firstmate or control workers (an MCP app can only ask to send Firstmate a message, which the captain reads and agrees to first, see [MCP apps](#mcp-apps); and a plugin whose manifest asks for the `feedback` capability can have its element send Firstmate a feedback list about a task, on the captain's click, see [Sending feedback to Firstmate](#sending-feedback-to-firstmate)); the one thing Wheelhouse starts for a plugin is its declared companion service, on the captain's click (see [Companion services](#companion-services)), and the one place a plugin serves anything is a host route it declares. Commands run with your permissions: read-only is the plugin's contract, reviewed in Wheelhouse's own pull requests, not a sandbox.

**Versions.** Every plugin declares the plugin contract it was written against (`apiVersion`, in an installed plugin's manifest `wheelhouse.apiVersion`). Wheelhouse loads the current contract (1) and, once there is a 2, the one before it; it refuses any other, with the reason in `/api/plugins`, and never downgrades silently. Blocks are versioned schemas (`text.v1`, `kv.v1`, `table.v1`, `links.v1`, `image.v1`, `status.v1`, `graph.v1`, the last a nodes-and-links placeholder until a chart renderer lands). A block Wheelhouse does not know renders as a plain fallback, plugin text is always text, and links and images keep only http(s) URLs and same-origin paths.

**Turning plugins on and off.** A plugin is on by default only if it says so: for every project (`enabledByDefault`), or only for projects whose clone has a given file (`enabledWhenFile`). A plugin about Firstmate itself rather than one project can instead be on by default, for the fleet and every project, only while the Firstmate home has a given file (`enabledWhenHomeFile`); its fleet providers then see every task, unassigned ones too. A plugin about the whole of Wheelhouse rather than any project, such as Fleet, can have one switch for everything (`perProject: false`): it is on or off by `enabledByDefault` until the captain turns it the other way, its page shows that one switch and no projects, and its fleet providers see every task. Turn a plugin on or off, for every project or for one, from **Settings → Plugins** (see [The Plugins pages](#the-plugins-pages)); the page writes the choice to `plugins.json` in Wheelhouse's config directory (`$WHEELHOUSE_CONFIG_DIR`, else `$XDG_CONFIG_HOME/wheelhouse`, else `~/.config/wheelhouse`), which you can also edit by hand. A project's setting wins over the plugin's. Wheelhouse re-reads the file when it changes, so a change applies without a restart, and if it is invalid it keeps the defaults and reports why in `/api/plugins`.

```json
{ "plugins": { "project-links": { "enabled": true, "projects": { "firstmate": false } } } }
```

A plugin's `settings` object in the same file is handed to its providers as is (`ctx.settings`); each plugin documents its own. A bundled or installed plugin can also declare them in its manifest: `wheelhouse plugin install` then asks for each and writes the answers there, and the plugin's page in **Settings → Plugins** shows them as a form (see [Settings](#settings)).

## GitHub issues

The GitHub issues plugin (bundled, under [`plugins/github-issues/`](../plugins/github-issues/)) lists the open issues in each project's GitHub repository (its clone's `origin`) that match the captain's watch rule: by default, labelled `ready-for-pr` or assigned to you. It is off until you turn it on in **Settings → Plugins**. It reads with `gh issue list` (one call per label, and one for the assignee) and `gh api user` (for `@me`) in the project clone, asking only for each issue's number, title, URL, labels, assignees and when it changed, never its body. An issue whose URL Firstmate already records, on a backlog row in `data/backlog.md` (or the lines under it) or in a task's `data/<task>/contributions.json`, shows as **In hand** with a link to that task, found with one bounded `grep` in the Firstmate home; the others offer **Hand to Firstmate**, which fills the chat's message box with the issue's URL, repository and title (`/?draft=`) and sends nothing until you do.

- **Issues** (home rail tab): every enabled project's watched issues, the tab counting those not in hand.
- **Issues** (project tab, at `/projects/<id>/github-issues/issues`): the project's repository, its rule and mode, and its watched issues.

Its page in **Settings → Plugins** sets the plugin-wide watch rule and mode: **Labels to watch** (separated by commas; empty for none), **Assigned to** (empty for none) and **When a new issue turns up** (**Just list it**, **Ring the ship’s bell** or **Hand it to Firstmate**), each saved to `plugins.json` and applied without a restart; a label over 50 characters, or an assignee that is not a login, is refused with the reason rather than saved. A project's own rule or mode is set by hand under `settings.projects` in that file, and the page keeps it. The settings, all optional, plugin-wide or under `projects` for one project (a project's own value wins):

```json
{
	"plugins": {
		"github-issues": {
			"enabled": true,
			"settings": {
				"labels": ["ready-for-pr"],
				"assignee": "@me",
				"mode": "list",
				"projects": { "wheelhouse": { "labels": ["ready-for-pr", "bug"], "mode": "auto" } }
			}
		}
	}
}
```

`labels` are the labels to watch (`[]` for none), and `assignee` a GitHub login written without `@` (`octocat`), or `@me` (null for none); a label or assignee it cannot watch makes the plugin use its default rule; an issue matches when it has one of the labels or that assignee. `mode` says what happens when a matching issue is newly seen:

| `mode`           | What Wheelhouse does                                                                                                                                                                         |
| ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `list` (default) | lists it, and nothing else                                                                                                                                                                   |
| `bell`           | rings the ship's bell once (**New issue**), with **Hand to Firstmate**, **Open issue** and **Watched issues**                                                                                |
| `auto`           | hands it to Firstmate once, unless it is already in hand: a note through `fm-inbox.sh note`, like any message, with the issue's URL, repository and title and a request id made from its URL |

Plugins cannot write or ring the bell, and message Firstmate only through the [feedback capability](#sending-feedback-to-firstmate), which this one does not ask for: `bell` and `auto` are Wheelhouse's own issue watcher (`src/lib/server/issues/`), which reads this plugin's `watch` provider once a minute (only the built-in plugin with this id; an installed plugin is never read this way), takes the mode from `plugins.json` itself, and builds every alert and note from the issue's URL, repository, number and title. Issues that already match when a project's `bell` or `auto` watch starts (its first good read, or after its mode, labels or assignee change) are its baseline, not news; a read the plugin made under labels or an assignee other than `plugins.json` now gives decides nothing, and the watcher waits for one made under the new rule. The issues each project has seen are kept in Wheelhouse's state directory (`issue-watch.json`, beside the message store), so a restart rings and sends nothing twice and issues that arrived meanwhile are still news; one that leaves the rule and comes back is not news again, and setting a project back to `list` forgets its record. A handoff waits, and is tried again a minute later, while Firstmate's records cannot be read (so nothing is known to be in hand), messaging is off, or Firstmate refused it; it is never sent a second time once Firstmate has it.

## Vault

The Vault plugin, bundled in the installed-plugin format under `plugins/vault/`, shows what [`wh-vault`](vault.md) holds, by name only: a **Vault** page in the menu, with its own icon (every secret, the projects it is granted to, when it was set and last used, and recent use), a **Secrets** tab on each project that has grants or use, and a **Secrets used** tab on each task that ran a command with `wh-vault run`. It reads by running `wh-vault list --all --json` and `wh-vault audit --json`, neither of which reads a value. It is on by default, and its page shows even while the vault is empty. It runs only the `wh-vault` bundled with Wheelhouse.

The plugin stays read-only. Its Vault page names a compiled-in panel (`vault/overview`, `src/lib/components/wh/vault/`), which only a plugin bundled with Wheelhouse may do. That panel adds a secret, replaces a value, grants, revokes and removes through Wheelhouse itself (`POST /api/vault`, origin and session token checked like every other change), which runs the bundled `wh-vault`. A value typed there, or in the chat's **Add a secret** popup (which stores through the same route), passes through Wheelhouse's process on its way to `wh-vault set`. After each change Wheelhouse drops the plugin's cached answers, so its tabs read the vault afresh. See [The vault](vault.md#in-wheelhouse).

## Fleet

The Fleet plugin, bundled in the installed-plugin format under [`plugins/fleet/`](../plugins/fleet/), is everything beyond this computer: the **Fleet** section of the menu (Comms, Overview, People, Firstmates & machines, Knowledge and Events, each its own page under it) and the **Fleet** chip in the header. It is off by default while it is being built and has one switch for the whole of Wheelhouse (`perProject: false`), in **Settings → Plugins → Fleet** (or `"fleet": { "enabled": true }` under `plugins` in `plugins.json`). Both of its parts are drawn by Wheelhouse's own code, which only a plugin bundled with Wheelhouse may name: its `nav.section` names Wheelhouse's own `fleet/menu` section (`src/lib/nav.ts`, `PLUGIN_SECTIONS`), and its `header.indicator` the `fleet/team-chip` panel.

It asks for the [`cloud` capability](#acting-on-fleetyard): its `fleets` provider reads the captain's fleets on Fleetyard (`GET /v1/fleets`, kept a minute) for the chip and the pages, and the pages make or join a fleet and take one of the captain's machines out of a fleet or put it back, each from the captain's own browser. People, roles and invites beyond the first, someone else's machine, and cloud and event policy stay on Fleetyard: every answer carries that page's address, and the pages link to it (↗).

**Fleet's first version.** Fleet is being rebuilt from a clean start (`FLEET_FIRST_VERSION` in `src/lib/fleet.ts`). While it is, Fleet on is a **Fleet** group in the menu: **Fleet** at `/fleet` (the address Fleetyard's _Open Wheelhouse to connect_ opens), one page for the connection, the crew, remote control and sharing, and **Activity**, marked Soon. Across its top are two instruments. The **Fleet chart** draws This Mac → the gateway → your fleets → the ships of the crew you're looking at, live (green while connected and online, dashed while not connected or a ship is offline, a gold halo on a ship with a task moving, and a spark running to This Mac when a ship reports something; hover a ship to find its tile, click it to open the member), with chips for the **Connection**, **Sharing** and **Fleets** that, once connected, open their tab in the side rail beside the crew: **Ship events**, **Sharing** and **Gateway & fleets** (`?tab=events|share|gateway` opens one). The **Remote control** card beside it is remote access with its map (Browser → the gateway → This Mac, dashed while paused); `?tab=remote` brings it into view. Before this Mac is connected, both show what connecting reaches as a ghost. Fleet is where this Mac connects: _No gateway set_ on a fresh Wheelhouse, with **Use Fleetyard** or your own gateway (and a link to setting one up); _Not connected to the Gateway_ and one **Connect**, which opens the gateway's Connect a computer page (`<gateway>/pair`) in a small window, where you sign in with your passkey and copy a one-time pairing key; _Waiting for your key_, where you paste it, and Wheelhouse redeems it (`POST <gateway>/v1/pair/redeem`) and pins your passkeys once the passkey signature that issued the key checks out; and _Connected to the Gateway_, a green light and the crew of the fleet you're looking at, or _No fleets yet_ with **Create a fleet** and **Join a fleet** on the gateway. **Gateway & fleets** lists the fleets you are in (never a fleet of your own), each with **Show crew**; its **Gateway** card is the one place gateways are added, switched and removed, and **This computer** folds away **Disconnect**. The crew (a chip for each of your team fleets beside its name when you're in more than one, or `?fleet=<slug>`) is a team fleet's crew roster, from the gateway's people and machines (`GET /v1/fleets/<slug>/people` and `…/machines`): the counts across the top (members, ships online, tasks moving, and _Landed today_, the PRs members' ships told the fleet merged today), one tile per member with whether their ship is online, its name and Wheelhouse version, how many tasks it reports moving and the task it moved last, and a side drawer for each with their current tasks (each one's step on its passage, its PR and its screenshots, documents and previews, from `people[].current`) and their ships (Wheelhouse version, Firstmate linked, connected or last seen, when it joined the fleet). Beside it, the rail's **Ship events** shows what members' ships sent (asked for every 15 seconds from the fleet's comms: the snapshot's `ships`, then `GET …/comms?after=`), who joined the fleet and when each ship did, and what changes as the page asks again twice a minute (a ship coming online or going offline, its tasks moving, an update, a person or ship joining or leaving), until **Live events** is paused. A link to a member's own computer (a loopback preview, a screenshot on their Wheelhouse) is shown as _on their computer_, not followed. **Share with your fleets**, the rail's **Sharing** tab while this Mac is connected, is what this ship tells its team fleets about its work (wheelhouse-cloud docs/events.md, "Ships sending events", `POST /v1/fleets/<slug>/comms/ships`): each task dispatched and each step of its passage, its PR raised, merged or closed, and its screenshots, documents and previews as names and links, never a file. One switch covers it all and one each covers tasks and passage, PRs, screenshots, documents and previews, all on until the captain turns them off (`<config>/cloud/ship-events.json`). Events go only while this Mac is paired with a gateway and Fleet is on, a few seconds after they happen, up to 25 at a time; while the gateway can't be reached they wait (an hour at most) and are tried again, backing off. Owners and admins (shown as **Manager**) see the invites waiting and **Invite member** (an email or `@github`; an owner may invite a Manager too), **Cancel invite** on each one waiting, and in a member's drawer **Remove** (a manager removes Members only) and, for an owner, **Make … a Manager** or **a Member**. None of these is done through this Mac's connection: each opens Fleetyard's hand-off page for the fleet (`<gateway>/fleets/<slug>/confirm/invite|cancel|role|remove`, wheelhouse-cloud docs/protocol.md §6.14, "Hand-off links"), which shows exactly what will happen and does it only once you confirm with your passkey, then sends you back to Fleet (`/fleet?fleet=<slug>&fleetyard=done&action=…`, or `fleetyard=cancelled`), which says what was done and asks the gateway again. Fleetyard sends you back only to this computer (`127.0.0.1`, `localhost` or `[::1]`); opened from anywhere else, its page opens in a new tab and you come back yourself. The **Remote control** card is remote access, its devices and keys, with no gateway settings. The header chip mirrors it: _Fleet · not connected_, _Fleet · none yet_, or your fleets' names. Everything else described here (the other pages, reviews by the fleet, the team chip, and the connector's team knowledge and comms) stays in the code but is hidden and does not run; any other `/fleet/…` address opens Fleet: `/fleet/members` (with its `?fleet=` and Fleetyard's answer kept) on that fleet's crew, and `/fleet/remotes` on the Remote control card. `/remotes`, `/settings/remote`, `/settings/fleet`, `/settings/cloud` and `/settings/gateway` go to the Remote control card too.

**Comms** (`/fleet/comms`, the first of its pages) is the fleet's conversations, drawn by Fleetyard's own `<fleet-comms>` element, which the plugin ships unchanged as its UI bundle (`plugins/fleet/wheelhouse/ui/`, pinned by Fleetyard release in its `VENDORED.md`), so it looks and behaves as it does on fleetyard.io: the crew room, PRs asked to be reviewed and questions, each with its unread dot, who is in the fleet and whether each is around, heads down or away (never what they run), and a box to post in. A snapshot, a catch-up, a post and a read go through `/api/fleet/comms`, `/api/fleet/comms/read` and `/api/fleet/comms/heads-down` (captain-only, from the captain's own browser), signed with this Mac's pairing (wheelhouse-cloud `docs/protocol.md` §6.14). The fleet is live on the connection remote access keeps: the connector asks for the `comms` feature (§6.15), catches each fleet up from the last cursor it kept, and writes what it hears to that fleet's log, `<config-dir>/cloud/comms/<slug>.jsonl` (rewritten with its latest 1,000 events once it passes 1 MB); Wheelhouse's server follows those logs and passes each line to the page on `/api/events` (`comms`), and answers a catch-up from the log while it is live. While the connection isn't live (remote access stopped, or the gateway without the feature), the page says so and catches up from Fleetyard every half minute. **Ask the fleet to review**, under a task's pull request on its page, puts the PR to one of the fleets this Mac is in (`POST /api/fleet/comms/reviews`, captain-only; wheelhouse-cloud §6.14 `…/comms/reviews`): Wheelhouse reads its title, size and state with `gh pr view`, and it becomes a review topic everyone in the fleet sees, linked from the task (**Open in Comms**, `/fleet/comms?fleet=<slug>&topic=<id>`). Only the task's own PR goes, never an address the page sends, and nothing else from the task is shared. A project's **Passage** page has **Fleet review**: _Ask the fleet to review PRs from this project_, off unless you turn it on (`POST /api/fleet/comms/reviews/project`); on, each PR its tasks raise from then is put to the fleet chosen once it is ready (not a draft), and the PRs it had are left alone. Each PR put to a fleet is kept in `<config-dir>/cloud/comms/reviews.json`, and once a minute Wheelhouse tells the fleet when it merges (the task's recorded merge, else GitHub) or closes (`…/comms/reviews/state`), so its topic follows. **Ask my first mate to review**, on a PR topic, sends your own Firstmate to it (`POST /api/fleet/comms/ask-review`, captain-only; wheelhouse-cloud §6.14 `…/comms/<topic>/ask`): the fleet hears that your first mate is on it, and Firstmate gets one note with the PR's GitHub address (nothing else another member wrote) and how to answer. Only an open PR topic with a GitHub address is asked about, and only while messages to Firstmate work. Firstmate answers with `wheelhouse fleet verdict <topic> --verdict approve|comments|changes --summary … [--note …]`, the one fleet post an agent makes: its route, `POST /api/fleet/comms/verdict`, takes the agent token and never a page, and only for a topic you asked about from this Wheelhouse, once per ask (`…/comms/<topic>/verdict`, with a client id fixed by the ask, so a retry posts nothing twice). Each ask is kept in `<config-dir>/cloud/comms/mate-reviews.json`. The verdict lands for the whole fleet as a card under the PR; asking again after it is a new ask. Heads down works from Wheelhouse once Fleetyard takes it from a computer; until then the page says to set it on fleetyard.io.

Turned off, there is no Fleet anywhere: no menu section, the Fleet pages answer 404 (`/fleet/**`, saying where to turn it on), the team chip goes, `/api/fleet/knowledge` answers 404, the team knowledge leaves the worker block and Firstmate's session context, the connector stops asking for the fleets' comms, and the `docket-<team>` MCP servers Wheelhouse registered with Claude Code are removed (the access itself is kept, so they come back when it is turned on again, within seconds while `wheelhouse open` runs). Remote access and the pairing with the gateway are the **Remote** tab of its **Fleet** page (`/fleet?tab=remote`); off, they keep running as they are (a started connection stays up, the pairing is kept), and `wheelhouse remote` manages them in a terminal.

## Shared review

The Shared review plugin (bundled, under [`plugins/shared-review/`](../plugins/shared-review/)) shares a prototype or a worker's live app with several people behind sign-in, collects their comments anchored to the spots on the page they mean or about the review as a whole, each under its author's name and with any files or voice notes they attach (which authors can edit or delete, and the captain can delete), and, when the captain closes the review, sends the comment threads the captain ticks (all, unless some are unticked) to Firstmate as one note about the task and takes the link down. Threads not sent stay in the review's bundle on the captain's computer, marked unsent. It is off until you turn it on in **Settings → Plugins**.

It uses only the extension points on this page:

- A **Reviews** page in the menu (`nav.page`), a **Shared review** section on each task with a preview or a review (`task.section`) and **Share for review** on every live preview (`preview.action`), all drawn by its own custom elements. Share for review starts a review of the live app at the preview's address in one click (a local preview first), then shows its link with the passcode in it (**Open**, **Copy link**) and **Go live…** once a review server is set; a preview that already has an open review shows that review instead. Each review is a card with a live thumbnail of the prototype (a sandboxed frame, loaded once it is on screen, that opens the review on a click), its title, task, state, comments and actions. The thumbnail comes from the desk, on loopback, behind a one-time ticket the element asks for with the desk key, so it shows only where Wheelhouse is open on the desk's computer.
- One companion service, the **review desk** (fleet, loopback), which Wheelhouse starts when the captain clicks **Launch**. It runs a review server of its own for local previews (every review starts as one), connects live apps, and reaches the deployed review server with the owner token. When the settings name a review server, Wheelhouse starts the desk under `wh-vault run --only <name>` in the clone of a project the secret is granted to, so the token comes from the vault by name.
- Providers that read the desk's state by running its CLI (`review/main.mjs status`) and hand the elements the desk's address and key, so their buttons (start a local preview, go live, close) reach the desk directly.
- A share link that carries the review's passcode in its fragment (`/_review/<id>#p=<passcode>`): **Copy link** copies it, and the sign-in page takes the passcode out of the address and fills it in, so reviewers add only their name. A fragment never reaches a server's log or a Referer; a link without it still asks for the passcode.
- The [`feedback` capability](#sending-feedback-to-firstmate) for the closing bundle: **Close…** lists the threads with a checkbox each (all ticked, with Select all and Select none), and **Close and send _n_ threads to Firstmate** sends the ticked ones first, on that click, as one list about the task, then takes the link down. With none ticked it sends nothing; **Close without sending** closes the review and keeps every comment in the bundle. The list names each comment's attachments (file names and sizes, voice notes by length) but carries none of their bytes; attachments are deleted from the review server when the review closes.
- [Summarising a list first](#summarising-a-list-before-it-is-sent): **Summarise into points** has the preview helper tidy the ticked threads into clear points, each with a checkbox and its words to edit; **Close and send _n_ points to Firstmate** sends the ticked points in place of the threads' comments. The comments stay in the bundle as they were, with the points sent beside them. When the helper cannot answer, the dialog says why and sends the threads as they are.

Everything about the remote is a setting: the review server's address, how reviewers sign in, who may sign in by email, the SSH host a Docker deploy goes to, the email sender, and the owner token and SMTP address by wh-vault name. Nothing in the plugin names a host, a domain or an account. [Its README](../plugins/shared-review/README.md) has the settings, the commands Firstmate and workers start reviews with, how to deploy a review server (a container image, a Kubernetes manifest, or Docker over SSH, each with placeholders), its security model and its limits.

## Skills

The Skills plugin (bundled, under [`plugins/skills/`](../plugins/skills/)) shows which skills the crew has, which each crew role is given, and which each task's agents used, and when. It is off until you turn it on in **Settings → Plugins**, with one switch for the whole of Wheelhouse (`perProject: false`).

- **Skills** (a page in the menu, `/plugins/skills/skills`) has three tabs. **Catalogue** lists every skill on this computer, from where each harness keeps them: Firstmate's, Wheelhouse's, your own, a project's and the Claude Code plugins'. **Crew roles** holds a skill back from one role. **Usage** shows the last 30 days, with given against used for each role.
- **Skills** (a tab on each task, `task.section`) shows how many of the given skills the worker used, a lane for each agent with a chip where it used a skill, each use under the step it fell in (from the worker's status lines), and the skills used though not given.

A task's uses come from its crew structure, through the provider context's `crewStructure`. Firstmate's own sessions are not a task, so the plugin reads those itself. What each role is given is the plugin's own settings. Its page saves them with the host API's `saveSettings` on the captain's click. They are advisory: Firstmate does not read them yet. [Its README](../plugins/skills/README.md) has the details.

## Improve

[improve](https://github.com/chrisjowen/improve), the captain's harness-improvement plugin for Claude Code, ships its own Wheelhouse plugin in its repository (its **Improvements** page, **Harness** rail tab, header indicator and proposal section); improve's own docs describe them. Install it like any other plugin:

```sh
wheelhouse plugin install chrisjowen/improve
```

While the Firstmate home has improve's `.harness/improve.json` and no plugin with the id `improve` is installed, the Plugins page (and `/plugins/improve/improvements`) shows an **Install the improve plugin** card with that command, and `/api/plugins` lists it under `suggested`.

## Companion services

A plugin can declare the local web UI its pages link to as a companion service (`services` in the manifest), such as improve's review UI. Its `resolve(ctx)` works out, through the same context as a provider, the exact command (an argument array, no shell), the directory it runs in, where it serves and a health check for the fleet or one project (only a 2xx answer counts; an optional `identity` names a JSON field the service's answer must carry, or match a given value, so another server on the port reads as occupied, with no Launch, rather than as this one), plus any setup steps and a command to start it by hand; or says why it cannot run. The command comes from the plugin's own code, never from a repository's files. Wheelhouse shows whether the service answers and, only when the captain clicks **Launch** (a POST to `/api/services` with the session token, never on page load), starts it detached, so it keeps running after Wheelhouse stops, waits until it answers and opens it. It starts only services on this computer that listen on loopback alone (`binds: 'loopback'`); one that listens on every interface shows its status and its command but no Launch. Launch output goes to `services/<plugin>-<service>[-<project>].log` in Wheelhouse's state directory, started afresh at each launch. A resolver gets a stable port of its own from `ctx.servicePort(preferred, avoid)`, which Wheelhouse keeps in its state directory per Firstmate home. Pages show a service with `ServiceLaunch` (`src/lib/components/wh/plugins/`); an installed plugin's custom element starts its own with `this.host.launch` (see [The host API](#the-host-api)).

## MCP apps

A plugin can draw an [MCP app](https://modelcontextprotocol.io/extensions/apps) (the `io.modelcontextprotocol/ui` extension, stable spec 2026-01-26) in any slot but the header and Bridge cards, and under a Firstmate tool call in the chat (see [MCP apps in the chat](#mcp-apps-in-the-chat)): the HTML UI an MCP server offers for one of its tools, the same UI Claude Desktop or ChatGPT draws in a conversation. Wheelhouse is the app's host, with its own MCP client. It connects only to MCP servers that plugins declare, each reached over HTTP on one of the plugin's own companion services, so the server starts with the same **Launch**, on the captain's click, and needs no other consent. It does not reach the captain's Claude Code MCP servers, servers on other computers, servers that need signing in, or servers over stdio.

```js
export default {
	providers: [
		{
			id: 'status-args',
			scope: 'fleet',
			ttlMs: 60_000,
			// The tool's arguments, from the fleet, project or task in scope.
			fetch: async (ctx) => available({ name: `${ctx.tasks.length} tasks` }, 'the fleet')
		}
	],
	contributions: [
		{
			slot: 'nav.page',
			id: 'status',
			title: 'Demo status',
			provider: 'status-args',
			render: { app: { server: 'demo', tool: 'show_status' } }
		}
	],
	services: [{ id: 'mcp', title: 'the demo MCP server', scope: 'fleet', resolve /* … */ }],
	mcpServers: [{ id: 'demo', title: 'Demo server', service: 'mcp', path: '/mcp' }]
};
```

- `mcpServers` lists each server: its `id` and `title`, the `service` it runs on, and `path`, its Streamable HTTP endpoint on that service's address (`/mcp` here), which cannot lead off that address. An installed plugin's manifest lists the same ids with their services, `"mcpServers": [{ "id": "demo", "service": "mcp" }]`, and `wheelhouse plugin install` shows them.
- A contribution with `render: { app: { server, tool } }` draws that tool's app. Its provider returns the tool's arguments, a JSON object. A server on a per-project service fills only project and task slots.

When the entry shows, Wheelhouse connects to the server, advertising the UI extension so that a server that checks for it offers its UI tools; finds the tool's `_meta.ui.resourceUri` and reads that `ui://` resource, which must be `text/html;profile=mcp-app`; calls the tool itself with the provider's arguments (there is no model in between); and draws the app, handing it the arguments and then the result. While the server's service is not running, the entry says so, with a button that starts it, or the command to start it by hand.

**The sandbox.** The app runs in a frame from a Wheelhouse sandbox. Each MCP server (for each project its service runs for) gets a sandbox of its own: a server on loopback with a port the system picks, started the first time one of its apps opens. So an app is on another origin from Wheelhouse's pages and from every other server's apps: it cannot reach the page, its session token, Wheelhouse's API or another server's app, and only Wheelhouse's page may frame it. The apps of one server share its sandbox's origin, so their browser storage is not private from each other. The app's HTML runs under a Content-Security-Policy built from the origins its resource declares (`_meta.ui.csp`): with none, no network at all. Wheelhouse signs that policy with a key only the sandbox holds, kept in memory and never sent to a page, and the sandbox serves no policy it did not sign, so an app cannot load itself again under a wider one. A declared entry must be a plain origin (`https://api.example.com`, `https://*.example.com`, with a port if it needs one), so `*`, a bare scheme or a keyword is dropped; forms post nowhere, and no browser plugins load. Under the app, Wheelhouse says which origins it may reach. Camera, microphone, location and clipboard permissions are never granted.

**Opened from elsewhere.** A page opened through [Gateway remote access](guide.md#gateway-remote-access) frames the sandbox at the gateway's address for its port, as it does a preview (the connector relays to the sandboxes' ports, with the loopback `Host`), and the sandbox lets that page frame it: the page's origin as the connector names it, never one the browser sent. In a [hosted dev environment](guide.md#wheelhouse-in-a-hosted-dev-environment) that serves each port on a host of its own (`{port}` in the pattern's host, as Gitpod and Codespaces do), the page frames it at the environment's URL for the sandbox's port, and the sandbox also answers that URL's host and lets Wheelhouse's page at the environment's URL for Wheelhouse's port frame it. One that serves ports under a path (`{port}` in the pattern's path) would put the sandbox on the page's origin, so there the frame keeps its loopback address. Either way the app is still on an origin of its own, apart from Wheelhouse's page, under the same signed policy and frame `sandbox` attributes, and Wheelhouse still talks to MCP servers only on loopback. A page on this computer frames it exactly as before.

**What an app may ask.** Each request goes through Wheelhouse, which logs every tool call an app makes, and each app's policy when it opens, in its own output:

| Request                                                 | What Wheelhouse does                                                                                                                                                                                                                                      |
| ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tools/call`                                            | Runs only tools on the app's own server whose `_meta.ui.visibility` includes `app` (both `model` and `app` when it says nothing). One marked `readOnlyHint` runs; any other runs only once the captain agrees to that one call, shown with its arguments. |
| `resources/read`                                        | Reads from the app's own server only.                                                                                                                                                                                                                     |
| `ui/message`                                            | Shows it to the captain first; once agreed, sends it to Firstmate as a message from the captain, marked as from the app.                                                                                                                                  |
| `ui/open-link`                                          | Opens http(s) links only, in a new tab.                                                                                                                                                                                                                   |
| `ui/request-display-mode`                               | `inline`, or `fullscreen` when the app declares it; not `pip`.                                                                                                                                                                                            |
| `ui/update-model-context`, `ui/download-file`, sampling | Refuses them: there is no model to give context to, and no downloads in this first slice.                                                                                                                                                                 |

**Theming.** The app learns the theme (`light` or `dark`, and each change) and Wheelhouse's colours under the spec's style variables: `--color-background-primary` is `--background`, `--color-background-secondary` `--card`, `--color-text-primary` `--foreground`, `--color-text-secondary` `--muted-foreground`, `--color-border-primary` `--border`, `--color-text-info` `--sea`, with `--font-sans` and `--border-radius-md` (`--radius`); `src/lib/apps/context.ts` has the rest. Wheelhouse's own fonts do not load in the sandbox, so the app falls back to its own.

### MCP apps in the chat

An MCP app can also show in the chat, under the Firstmate reply whose work called its tool. When Firstmate's transcript shows a finished call to an MCP tool that one plugin's declared server answers to, and that tool has a UI (`_meta.ui.resourceUri`), the reply gets a card naming the tool and its server, which opens expanded and draws the app as a slot would, from the same server's sandbox under the same signed policy, up to 480 pixels tall. **Collapse** takes the app down and **Expand** draws it again; the chat keeps a collapsed card collapsed while it is open. Every other tool call stays text in the reply's activity, as before.

- **Which server.** Claude Code names an MCP server's tools `mcp__<server>__<tool>`, and a server a Claude Code plugin brings `mcp__plugin_<plugin>_<server>__<tool>`. A call counts when `<server>` is a plugin server's `id`, or `plugin_<plugin id>_<server id>`, exactly one plugin's server answers to it, and that plugin is on; so a plugin that wants its app in the chat has Firstmate's Claude Code reach the same server under its `id`. Wheelhouse never reads Claude Code's MCP settings, never reaches a server no plugin declares, and asks about a call only once it has a result. A server on a per-project service is the one for the project the call's `project` argument names (a Firstmate project id); a call without one stays text.
- **What the app gets.** The call's own arguments, and the result Firstmate had, from the transcript: Wheelhouse reads the tool's UI from the server, and does not call the tool again. Claude Code's transcript keeps only a result's text content blocks, never its structured content or images, so a result that is one text block holding a JSON object (as MCP asks a tool with structured content to send) reaches the app with that object as its `structuredContent` too; a result over 2 MiB is not handed over. What the app then asks for (`tools/call`, `resources/read`, `ui/message`) goes through the same checks as in a slot.
- **While its server is stopped.** A call shows its card only if Wheelhouse has seen that tool's UI since it started; the card then offers to start the server, as a slot does.

[`tests/fixtures/mcp-app-demo/`](../tests/fixtures/mcp-app-demo/) is a complete example in the installed-plugin format: a dependency-free MCP server with one app (`mcp/server.mjs`), and the plugin that runs it as its companion service and draws its app on a page of its own. Wheelhouse's tests load it.

**The Plugins page.** **Settings → Plugins** (`/settings/plugins`; `/plugins` leads there) lists every plugin, built in or installed, and where it is on, or why it was refused or failed; see [The Plugins pages](#the-plugins-pages). `GET /api/plugins` has the same.

## Host routes and address rewrites

Wheelhouse shows addresses the crew reports on its own computer: live previews, links in Firstmate's replies, status notes and decision cards, such as `http://localhost:5173/`. When Wheelhouse is opened from somewhere else (a Docker container or a cloud workspace through a forwarded port, or another computer), those addresses point at the viewer's own computer. Two seams let a plugin change that without Wheelhouse knowing how; the [Localhost proxy](https://github.com/chrisjowen/localhost-proxy-wheelhouse) plugin is built on them. Both use a **host template**: a host name ending in `.localhost`, with `{port}` once in its first label, such as `{port}.localhost` or `p{port}.proxy.localhost`. Browsers send any `*.localhost` name to the viewer's own loopback (Chrome, Edge and Firefox do), so a request for one arrives on whichever port the viewer reached Wheelhouse on, and a DNS-rebinding page cannot send one.

```json
"wheelhouse": {
	"addressRewrites": [{ "id": "localhost", "to": "{port}.localhost" }],
	"hostRoutes": [{ "id": "proxy", "host": "{port}.localhost" }]
}
```

**Address rewrites.** While a plugin with an address rewrite is on, every http address on `127.0.0.1` or `localhost` that Wheelhouse shows opens at its template instead, on the port the viewer reached Wheelhouse on: with `{port}.localhost`, `http://localhost:5173/app?x=1` opens as `http://5173.localhost:4310/app?x=1`. That covers a live preview's frame and **Open in new tab**, and every link on the pages (in the chat, status notes, decision cards and plugin panels), rewritten as it is followed, so its text still reads as the crew wrote it. An address on the port the viewer reached Wheelhouse itself on, an `https` address and any other address are left alone. Wheelhouse applies the rule itself, from the manifest: no plugin code runs on its pages for it. When several plugins that are on have one, the first loaded wins. In a [hosted dev environment](guide.md#wheelhouse-in-a-hosted-dev-environment) (a pattern set with `WHEELHOUSE_PREVIEW_URL` or `--preview-url`, Gitpod or GitHub Codespaces), Wheelhouse opens those addresses at the environment's own URL for their port instead, and a plugin's address rewrite is the fallback for when there is none.

**Host routes.** While the plugin is on, requests for its host template on Wheelhouse's port, WebSockets included, go to the server entry's host route of the same id, before Wheelhouse's own pages see them; no other plugin may answer the same template. Wheelhouse first refuses, for it, anything that changes something (any method but GET, HEAD and OPTIONS) and every WebSocket unless it comes from that host's own page (its `Origin`), so another site open in the browser, or another plugin's host, cannot post to it or open a socket on it. With the plugin off, or no route for the name, the host gets the 421 any foreign `Host` gets, exactly as without host routes. The route answers in full, with the request and response (or the upgrade's socket) as Node gives them, and a context:

```js
export default {
	providers: [],
	contributions: [],
	hostRoutes: [
		{
			id: 'proxy',
			request(req, res, ctx) {
				// ctx.host: '5173.localhost:4310'; ctx.origin: 'http://5173.localhost:4310'; ctx.port: 5173
				// ctx.settings; await ctx.loopbackAddresses(); ctx.reservedPorts()
			},
			upgrade(req, socket, head, ctx) {} // optional; without it WebSockets are refused
		}
	]
};
```

A route that throws answers 500, and Wheelhouse logs which plugin it was. A host route is the one exception to read-only plugins: its code serves requests from Wheelhouse's process, with your permissions, as any installed plugin's code runs; `wheelhouse plugin install`, the Plugins page's review and the plugin's page say what it answers (**Answers {port}.localhost on Wheelhouse’s port**) and where it opens addresses. Wheelhouse's session token is never handed to it: the page on that host is not one of Wheelhouse's.

**What a plugin can read for them.** Every provider's, service resolver's and host route's context has `loopbackAddresses()`, the http(s) addresses on `127.0.0.1` or `localhost` Wheelhouse has shown since it started (in a task's preview or status, a decision card or Firstmate's replies, looked through at most every couple of seconds), and `reservedPorts()`, Wheelhouse's own ports (its server and its MCP app sandboxes; for a host route, also the port the request came in on). A proxy uses them to open only ports the crew has reported, and never Wheelhouse's own. `hostedPreviews()` says where a hosted dev environment serves the ports on this computer, as Wheelhouse's pages open them: `{ pattern, source, reserved }`, such as `{ pattern: 'https://{port}-abc.ws-eu45.gitpod.io', source: 'gitpod', reserved: [4310] }` (`source` is `configured`, `proxy`, `gitpod` or `codespaces`; `reserved` the ports left as they are, Wheelhouse's own), or null outside one. A `pattern` may be a path alone, such as `/_p/{port}` (always so for `proxy`, [Wheelhouse's own preview proxy](guide.md#running-in-a-cloud-ide-ona-codespaces)): it is on the origin of the Wheelhouse page that opens it. A proxy can use it to point at the environment's URL for a port, say on a page it shows for a port it will not open, without detecting the environment itself.

[`tests/fixtures/host-route-demo/`](../tests/fixtures/host-route-demo/) is a complete example in the installed-plugin format: an address rewrite, and a host route that answers with what it was asked and echoes WebSocket messages. Wheelhouse's tests load it.

## Pull request review tabs

Wheelhouse has no PR review of its own: a plugin's project tab can review pull requests, and every **Review** link on one opens that tab. A `project.tab` contribution says it opens one pull request with `opensPullRequest`, the query its address takes, `{url}` standing for the pull request's address:

```js
contributions: [
	{
		slot: 'project.tab',
		id: 'review',
		title: 'PR review',
		provider: 'prs',
		render: { element: 'pr-review-tab' },
		opensPullRequest: '?pr={url}'
	}
];
```

While the plugin is on for a project, **Review the pull request** on its task pages, **Review PR** on its task cards, and **Review** on its merge calls' decision cards (in the Decisions page, On deck and the chat) and its live preview cards in the chat open `/projects/<project>/<plugin>/<tab>?pr=<the PR's address, URL-encoded>`; the tab reads the query and shows that pull request. With no such plugin on for the project, the link is the pull request on GitHub. When more than one is on, the first loaded wins (compiled-in, then bundled, then installed). The query must start with `?`, name `{url}` once and have no `#` or spaces; Wheelhouse refuses a plugin whose query does not, or that puts it on any other slot. It is not in the manifest: a Wheelhouse that does not know it ignores it.

## Installed plugins

An installed plugin lives in a repository of its own, laid out like a Claude Code plugin: a manifest in a dot-folder at the root, and its code in conventional folders.

```
<repo>/
  .wheelhouse-plugin/plugin.json   # the manifest
  wheelhouse/server/index.js       # ESM; default-exports the plugin's providers, contributions and services
  wheelhouse/ui/index.js           # optional ESM bundle that defines custom elements for rich panels
```

[`plugins/project-links/`](../plugins/project-links/) is the Project links plugin in this form, and [`plugins/github-issues/`](../plugins/github-issues/) the GitHub issues plugin. Wheelhouse ships the `plugins/` folder in its package and loads each plugin in it at startup through the same loader as an installed plugin (from `$WHEELHOUSE_BUNDLED_PLUGINS_DIR`, which `wheelhouse open` sets to the package's `plugins/`, else `plugins/` in the working directory, as under `npm run dev`); the Plugins page and `/api/plugins` show it as built in, with no repository or commit.

### The manifest

```json
{
	"$schema": "https://raw.githubusercontent.com/chrisjowen/wheelhouse/main/packages/plugin-sdk/plugin.schema.json",
	"name": "project-links",
	"displayName": "Project links",
	"version": "0.2.0",
	"description": "A project's repository, README and pull requests.",
	"author": { "name": "Chris Owen", "url": "https://github.com/chrisjowen" },
	"repository": "https://github.com/chrisjowen/wheelhouse-project-links",
	"license": "MIT",
	"keywords": ["github"],
	"wheelhouse": {
		"apiVersion": 1,
		"server": "wheelhouse/server/index.js",
		"ui": "wheelhouse/ui/index.js",
		"enabledByDefault": false,
		"contributions": [
			{ "id": "links", "slot": "project.tab" },
			{ "id": "summary", "slot": "harbour.card" },
			{ "id": "overview", "slot": "nav.page", "icon": "wheelhouse/icon.svg" }
		],
		"services": [],
		"settings": {
			"board": {
				"title": "Board URL",
				"description": "Where the team's board lives.",
				"required": true
			},
			"timeoutMs": { "title": "Timeout (ms)", "type": "number", "default": 8000 }
		},
		"mcpServers": []
	}
}
```

- `name` is the plugin's id (lower-case letters, digits and dashes) and its install directory; `version` is semver. `displayName`, `description`, `author` (text, or `{ name, email, url }`), `repository`, `homepage`, `license` and `keywords` are optional.
- `wheelhouse.apiVersion` is the plugin contract; a version this Wheelhouse does not load is refused, at install and at startup.
- `wheelhouse.server` (required) and `wheelhouse.ui` (optional) are `.js` or `.mjs` paths inside the repository.
- The enable rule is the manifest's own: `enabledByDefault`, `enabledWhenFile` or `enabledWhenHomeFile`, as in [Turning plugins on and off](#turning-plugins-on-and-off).
- `wheelhouse.contributions` lists every contribution's id and slot, `wheelhouse.services` every companion service's id and scope (`fleet` or `project`), `wheelhouse.mcpServers` every MCP server's id and the service it runs on (see [MCP apps](#mcp-apps)), and `wheelhouse.hostRoutes` every host route's id and host template (see [Host routes and address rewrites](#host-routes-and-address-rewrites)). These are what `wheelhouse plugin install` shows before you agree, so the server entry must contribute exactly these: Wheelhouse refuses a plugin whose code adds, drops or moves one, and a route's host is always the manifest's.
- A `nav.page` contribution may name its `icon` in the menu (optional): an image file inside the repository, `.svg`, `.png`, `.webp` or `.ico`. An SVG is drawn as a stencil in the menu's own ink, like the built-in sections' icons, so it follows the theme and the current page's highlight: draw it as a 24-pixel line icon on a transparent background (a [Lucide](https://lucide.dev) icon's SVG, say), and its colours are ignored. Any other image, such as a favicon, is drawn in its own colours. Without one, the page shows a puzzle piece. Wheelhouse serves only that file (at `/api/plugins/<plugin>/icon/<page><extension>`); one that is missing, or leads outside the plugin, fails the load. Only a `nav.page` has one: the menu is the one place it shows. It is the manifest's alone, like the address rewrites.
- `wheelhouse.addressRewrites` (optional) lists the host templates it shows addresses on this computer at, each `{ "id": "localhost", "to": "{port}.localhost" }`; they are the manifest's alone.
- `wheelhouse.capabilities` (optional) lists what the plugin may do beyond reading. `feedback` lets its elements send Firstmate a feedback list about a task (see [Sending feedback to Firstmate](#sending-feedback-to-firstmate)); `cloud` lets its providers read the captain's fleets on Fleetyard through this Mac's pairing (see [Acting on Fleetyard](#acting-on-fleetyard)). They are the manifest's alone: a server entry that exports its own is ignored.
- `wheelhouse.provides` (optional) lists the parts of Wheelhouse the plugin can take over, each `{ "role": "review.surface" }` (see [The review surface](#the-review-surface)). Install and the Plugins page's review say what each one replaces before anything is installed. They are the manifest's alone, like the capabilities.
- `wheelhouse.settings` (optional) declares what the plugin needs to know, by key (a letter, then letters, digits and underscores; at most 20): each with a `title` for the question (else the key), a `description`, a `type` (`text`, the default, `number`, `boolean` or `list`, a list of short texts), whether it is `required`, a `default` of that type (for a `list`, a list of texts), and for a `text` setting optionally `options`, the values it may take, each `{ "value": "bell", "label": "Ring the ship’s bell" }` (the label is what pages show; the `default` must be one of the values). See [Settings](#settings).

Any other field is refused. The SDK's [`plugin.schema.json`](../packages/plugin-sdk/plugin.schema.json) is the same rules as a JSON Schema, for editors.

### The server entry

`wheelhouse/server/index.js` default-exports `{ providers, contributions, services?, mcpServers?, hostRoutes? }`, exactly as a compiled-in plugin's (see [Writing a plugin](#writing-a-plugin)); its id, name, version, contract and enable rule come from the manifest (if the export repeats `id`, `version` or `apiVersion`, they must agree). Wheelhouse imports it once, when it starts, with `import()`: no build step and no `npm install`, so bundle any dependencies into it (with esbuild, say), the SDK's builders included. It has the same read-only `ctx` and the same timeouts, caching and isolation as a compiled-in provider. A contribution renders `{ blocks: true }`, `{ element: '<id>-<name>' }` or `{ app: { server, tool } }` (see [MCP apps](#mcp-apps)); compiled-in panels (`component`) are for compiled-in plugins and those bundled with Wheelhouse only, never an installed one.

### Custom elements

A contribution with `render: { element: 'project-links-summary' }` is drawn by that custom element, which the plugin's UI bundle defines with `customElements.define`. The tag must start with the plugin's id and a dash. Wheelhouse serves the bundle, and any file beside it (split chunks, a stylesheet, images), from `/api/plugins/<id>/ui/<file>`, only from the directory of the manifest's `ui` entry. When the entry first shows, the page imports the bundle, waits up to 5 s for the tag to be defined, creates the element in the slot and sets three properties: `host`, the [host API](#the-host-api), first; `entry`, the slot entry (`key`, `slot`, `pluginId`, `contributionId`, `title`, `projectId`); and `data`, the provider's value (plain JSON). When the provider's value changes, Wheelhouse sets `data` on the same element again, so a setter can re-render. A bundle that fails to load, or never defines the tag, shows "Not available" with the reason in that place (in the header, nothing).

A `preview.action` element also gets `preview`, set before `entry` and `data`: the preview it is on, as `{ url, taskId, title, projectId, board }`. `url` is the address the captain sees, on this computer (for a remote second mate's preview, the end of the forward Wheelhouse opened for it, which closes once nothing has shown the preview for a few minutes); `taskId`, `title` and `projectId` are the task that reported it, or null for a preview only Firstmate linked; `board` says it is a review board. Wheelhouse shows the element only while the preview answers, and sets `preview` again when it changes. The slot is fleet-wide: one provider value (say, the address of the plugin's own service) serves every preview.

The element sits in the page itself, in light DOM or its own shadow root, and Wheelhouse's CSS variables reach it either way. Use them so it follows the light and dark themes; for example `color: var(--foreground)` and `a { color: var(--sea) }`:

| Variable                                                                     | What it is                               |
| ---------------------------------------------------------------------------- | ---------------------------------------- |
| `--background`, `--foreground`                                               | the page and its text                    |
| `--card`, `--card-foreground`, `--panel`                                     | cards and side panels                    |
| `--muted`, `--muted-foreground`                                              | quiet fills and secondary text           |
| `--accent`, `--accent-foreground`                                            | hover and selected fills                 |
| `--primary`, `--primary-foreground`, `--secondary`, `--secondary-foreground` | buttons                                  |
| `--border`, `--hair`, `--input`, `--ring`                                    | rules, hairlines, inputs and focus rings |
| `--sea`                                                                      | the accent: links and highlights         |
| `--success`, `--warning`, `--danger`, `--destructive`, `--amber`, `--brass`  | tones                                    |
| `--radius`                                                                   | the corner radius                        |
| `--font-sans`, `--font-display`                                              | the body face and the serif heading face |

The bundle runs in Wheelhouse's pages with the page's own permissions, as Wheelhouse's code does. Show plugin text with `textContent`, not `innerHTML`, and keep links to http(s), as the built-in blocks do.

### The host API

`host` is what the page lets an element do: read and start its own plugin's companion services, the same as a compiled-in page's **Launch**, save its own plugin's settings, and, for a plugin with the `feedback` capability, have the preview helper tidy a feedback list and send Firstmate one. It names no plugin: the plugin is the element's own, fixed when the element is made, so an element cannot reach another plugin's services, and the page supplies the session token that starting a service needs, so the element does not handle it. This is a convenience, not a boundary: the element runs with the page's own permissions and could read the token itself.

```js
// in the element, e.g. a Launch button's click handler
const view = await this.host.service('ui'); // { state, url, launchable, reason, hint, … } or null
if (view?.launchable) await this.host.launch('ui', { open: `${view.url}/proposals?p=a.yaml` });
```

- `host.pluginId` is the element's plugin.
- `host.service(service, { project? })` answers whether the service is up, as `GET /api/services` does: a `ServiceView` (`state` is `running`, `stopped`, `starting`, `failed`, `occupied` or `unavailable`, with `url`, `reason`, `launchable` and `hint`, the command to start it by hand), or null when the plugin declares no such service there.
- `host.launch(service, { project?, open? })` starts it, as **Launch** does, and once it answers opens `open` (or the service's own address) in a new tab; it resolves to the service's view after the start. Call it from a click handler only, so the new tab is allowed and the start is the captain's.

- `host.sendFeedback({ task?, subject?, items })` sends Firstmate one feedback list about a task, attributed to the plugin; see [Sending feedback to Firstmate](#sending-feedback-to-firstmate).
- `host.summariseFeedback({ task?, subject?, items })` has the preview helper tidy such a list into points the captain edits and picks before sending; it sends nothing. See [Summarising a list before it is sent](#summarising-a-list-before-it-is-sent).
- `host.saveSettings({ <key>: '<answer>' })` saves some of the element's own plugin's settings: the ones its manifest declares, typed as its page in **Settings → Plugins** takes them (a list with commas between its items, empty to clear). Like that page, it goes to `POST /api/plugins/<id>/config`, and the plugin's providers then read afresh with the new settings. Call it from a click handler, before anything else awaits: it is refused otherwise, and when an answer is not one the setting takes. It resolves to `{ ok: true }` or `{ ok: false, error }`.

`project` defaults to the entry's project (null in a fleet slot); a project-scoped service needs one and a fleet one none. There is no stop: a service Wheelhouse started keeps running after it stops, as one started from a compiled-in page does. The SDK types it as `PluginHost`.

### Acting on Fleetyard

A plugin that asks for the `cloud` capability (`"capabilities": ["cloud"]`; install and the Plugins page say it **Acts on your Fleetyard account through this Mac’s pairing**) gets `ctx.cloud` in its providers: `ctx.cloud.fleets(method, path, body?)` is one request of the gateway's fleets API (`GATEWAY/v1/fleets…`, wheelhouse-cloud's `docs/protocol.md`, §6.14), signed by Wheelhouse with this Mac's device key, which the plugin never sees. It answers `{ ok: true, status, value }`, the gateway's body as it came, or `{ ok: false, status, code, message, manage }`, with the gateway's reason code and, where there is one, the Fleetyard page to do it on. Only §6.14's requests are sent; before this Mac is paired every call answers `409 not_paired`. A provider only reads (`GET`): a change (`POST`) is refused with `403 browser_only`, since the gateway takes a change only when the captain asked for it in their own browser session. Wheelhouse makes those from its own route, `POST /api/fleet/fleets` (`{ path, body }`), which takes the page's session token and never the agent token. Without the capability, `ctx.cloud` is not there. The bundled [Fleet](#fleet) plugin is the one that asks for it.

### Sending feedback to Firstmate

A plugin can let the captain send Firstmate a list of changes about one task, the way a list goes from a task's Preview tab: a plan review that collects notes on a worker's plan, say. It asks for the `feedback` capability in its manifest, so `wheelhouse plugin install`, the Plugins page's review and the plugin's page say it **Sends Firstmate feedback lists about a task, each when you click to send it** before anything is installed:

```json
"wheelhouse": {
	"apiVersion": 1,
	"server": "wheelhouse/server/index.js",
	"ui": "wheelhouse/ui/index.js",
	"contributions": [{ "id": "plan", "slot": "task.section" }],
	"capabilities": ["feedback"]
}
```

Its element then sends the list with `host.sendFeedback`, from the click handler of its own send button:

```js
// in the element: the captain's notes, and a Send to Firstmate button
send.addEventListener('click', async () => {
	const r = await this.host.sendFeedback({
		// task: 'lumen-plan', // the entry's own task in a task slot; name one elsewhere
		subject: 'data/lumen-plan/plan.md: Request changes',
		items: [
			{ text: 'Use a migration, not a raw table', points: '“1. Add the widget table.” (line 5)' },
			{ text: 'Say who owns the rollout' }
		]
	});
	status.textContent = r.ok ? 'Sent to Firstmate.' : r.error;
});
```

- `items` are one change per line (at most 30, each at most 500 characters), each with an optional `points`, what it is about in a few words (at most 200), such as a quote and its line; `subject` (optional, at most 200) says what the whole list is about. Whitespace is folded and empty lines are dropped. The whole message Wheelhouse writes is also limited to Firstmate's note size (16 KiB), so a list within each of these limits can still be too long; it is refused, with the reason.
- `task` is the task the list is about: the entry's own task (`entry.taskId`) in a `task.section` or `step.evidence`, else one the element names. Wheelhouse refuses a task it does not know and one the plugin is off for.
- The send is the captain's: `sendFeedback` is refused unless it is called while the page still counts the captain's click or key press as just made (the browser's transient activation), so call it in the click handler, before anything else awaits. Nothing is sent by itself, and there is no extra confirmation: the button is the send.
- It resolves to `{ ok: true, pending }` once Firstmate's inbox has the list (`pending` while Wheelhouse is still confirming it), or `{ ok: false, error }` with the reason, such as a plugin that does not ask for the capability.

Wheelhouse, not the plugin, writes the message (`POST /api/plugins/<id>/feedback`): the preview list's shape, attributed to the plugin by the name in its manifest, about the task by its id and title, and with the same closing line asking Firstmate to pass it to that task's worker:

```
Feedback for lumen-plan (Plan the share links), sent together from the “Plan review” plugin (plan-review), about data/lumen-plan/plan.md: Request changes:
1. Use a migration, not a raw table
   Points at: “1. Add the widget table.” (line 5)
2. Say who owns the rollout

Firstmate: pass these to this task’s worker, the same task (start no new one). You may add notes of your own, marked as yours.
```

It goes to Firstmate's inbox as one note about the task (`Re: <task-id>`), the way every Wheelhouse message goes, so Firstmate passes it to that task's worker, or starts a new run when the worker is gone. The chat shows it as the captain's card addressed to Firstmate, naming the plugin and what the list is about, with whether Firstmate has it and its reply, and it counts as a change asked on the task (**Plugin feedback**). As with the rest of the host API, this is a convenience, not a boundary: the element runs with the page's permissions.

### Summarising a list before it is sent

A list several people wrote (a shared review's comment threads, say) can be long, repetitive or chatty. Before the captain sends it, the element can have it tidied by the same engine a task's Live preview talks feedback through with, the preview helper (`src/lib/previewhelper.ts`, `src/lib/server/previewhelper.ts`):

```js
// in the element: a Summarise into points button's click handler
const r = await this.host.summariseFeedback({ subject, items }); // the list as it would be sent
if (r.ok)
	showPoints(r.points); // [{ text, points, from: [1, 3] }, …]
else status.textContent = `${r.error} You can still send the list as it is.`;
```

- It takes the same list as `sendFeedback`, checked the same way, with the same capability, task and click rules, and it sends nothing (`POST /api/plugins/<id>/feedback/summary`).
- The helper is one headless run, as for the Live preview, with its own instructions and answer shape, given only the task's id and title, the subject and the numbered items, and no tools. It merges items that ask for the same change, leaves out chat that asks for nothing, and keeps every distinct ask. Claude Code (`claude -p`, `WHEELHOUSE_PREVIEW_CLAUDE`, model `WHEELHOUSE_PREVIEW_MODEL` or sonnet) keeps no session and loads no settings or MCP servers. Grok (checked against 1.0.77; model `WHEELHOUSE_PREVIEW_MODEL` or grok-4.7) runs in a throwaway home that is deleted after the answer, because it has no equivalent of that. A summary allows it no tools either way. Which program runs is `helper` in `harness.json` (`claude` or `grok`, chosen apart from Firstmate's agent). With no field, or any other value, it stays Claude Code.
- It resolves to `{ ok: true, points }`, at most 30 points of at most 500 characters, each with `points` (where it is, at most 200, or null) and `from`, the numbers (from 1) of the items it came from; or `{ ok: false, error }`, such as when that program is not on `PATH` or the run fails or times out (two minutes). Grok's read-only sandbox can still read files outside the task, and an answer is not used when that sandbox is not enforced.
- The points are suggestions: show them for the captain to edit and pick, then send the chosen ones with `sendFeedback` from the send button's click. Keep sending the list as it is possible, so nothing depends on the helper.

### The review surface

A plugin can take over the **review surface**: where the captain reviews what the crew shows them. The built-in one is Firstmate's Lavish boards and Wheelhouse's live preview with its preview helper. A plugin offers to take it over with `"provides": [{ "role": "review.surface" }]` in its manifest, which install shows as **Becomes your review surface: replaces Lavish and the preview helper while on**. Declaring it changes nothing yet: the captain chooses the review surface in **Settings → Plugins**, between the built-in (the default) and each loaded plugin that provides it and is on, and there is one at a time. The choice is kept in `plugins.json` as `"roles": { "review.surface": "<plugin id>" }` and applies without a restart (`POST /api/plugins/roles` with `{ "role": "review.surface", "provider": "<id>" }`, or `null` for the built-in; `GET /api/plugins` lists each role's providers, its choice and who does it now).

While the chosen plugin is on, it is the review surface:

- Wheelhouse leaves out its own preview helper (on a task's Preview tab and in the full-screen preview) and its review-board links (on the task page, the chat's preview cards and decision cards).
- The plugin's `preview.action` comes first on every live preview, as the primary button: its element's `preview` has `primary: true`, so it can draw itself as the main thing to do, and the full-screen preview shows it on its top bar in the helper's place.
- The `wheelhouse-preview` skill Wheelhouse installs for Firstmate names it, and tells Firstmate and its workers to use it instead of Lavish for anything they would show the captain, overriding the Lavish line in scout briefs; the worker rules in Firstmate’s brief include and the session context name it too. Wheelhouse rewrites them whenever the review surface changes: when the captain chooses another, turns the plugin off or removes it.

Turning the plugin off, or removing it (which also clears the choice), brings back the built-in: the preview helper, the board links and the skill's Lavish wording. The Shared review plugin stays the remote, multi-person layer either way.

### Installing and managing plugins

```sh
wheelhouse plugin install chrisjowen/wheelhouse-project-links@v0.2.0   # a tag, branch or commit; the default branch without one
wheelhouse plugin list                     # id, version, on or off, pinned commit, where from
wheelhouse plugin update project-links     # fetch the same ref again (or --ref <ref>) and replace it
wheelhouse plugin disable project-links    # keep it, but do not load it
wheelhouse plugin enable project-links
wheelhouse plugin remove project-links
```

`install` fetches the repository from GitHub with `git` at the ref given (a shallow fetch; a commit GitHub will not fetch shallowly is fetched in full), records the exact commit, drops the git metadata, checks the manifest and that its entries exist, then shows it: name, version, where it came from, the commit, author, contract, slots, services, MCP apps, what it sends to Firstmate, UI bundle and when it is on, and that its code runs with your permissions. Nothing is kept until you agree; `--yes` agrees without asking, for scripts, and without a terminal to ask on it refuses unless given `--yes`. Once you agree, it asks for the settings the plugin declares (see [Settings](#settings)). Installing never runs the plugin's code. `update` shows the same, with the old and new version and commit, asks again, and asks for any setting the new version adds. Nothing updates by itself.

**Restarting to load a change.** Wheelhouse loads plugins once, when it starts, so `install`, `update`, `remove`, `enable` and `disable` each restart every Wheelhouse running from the same plugins directory once they have made their change, and say so (`Restarting Wheelhouse at http://127.0.0.1:4310/ to load project-links.`); with none running, they say the change loads at the next start. `wheelhouse open` runs the server under a small supervisor that starts it again with the same options on the port it first listened on (so `--port 0` keeps its address), without opening another browser tab; pages reconnect by themselves, and Firstmate's session and its crew keep running, since they belong to tmux, not to Wheelhouse.

A restart does stop what that Wheelhouse itself is running: plugin services it is still starting (one already started keeps running), the script runs and Firstmate chat it has in flight, and every open terminal drawer, which reconnects. So when a running Wheelhouse has a service launch in progress, the command lists them and asks before restarting it (the Plugins page lists them in its review); if you say no, it leaves that Wheelhouse running and tells you to restart it to load the change. `--yes` restarts it without asking, still listing what it stops.

#### From the marketplace

**Plugins** in the left-hand menu (`/plugins`; **Find plugins** under **More** on a phone) searches the plugins listed by Wheelhouse's [plugin registries](plugin-registry.md): the official Wheelhouse registry, plus any you add under **Sources** on that page (kept in `plugin-registries.json` in Wheelhouse's config directory). The search box filters by name, id, description and keywords as you type; each result shows its icon, name, description, repository and the registry it is from, with **Install**. Plugins already installed, and those that come with Wheelhouse, are left out (by id, or by repository), with a line saying how many and a link to **Settings → Plugins**. **Install** looks the plugin up exactly as **Install plugin** does (fetching it at the registry's `ref`, else its default branch, and pinning the commit) and opens the same review; **Install and restart** keeps it and restarts Wheelhouse, after which it leaves the list. A registry that cannot be cloned or is not valid says why above the results, and the others still show (while the official registry is not published yet, the page says so in a neutral note instead); entries that break the format are left out and listed under a fold. Wheelhouse keeps a clone of each registry and reads it from there, resyncing it in the background when the page opens and it is an hour old (the page shows **Syncing…** and the clone it has meanwhile, and updates when the resync ends); **Resync** resyncs every registry now, and **Sources** shows when each was last synced and why a resync failed, and adds registries or removes ones you added (to stop reading the official registry, leave it out of `plugin-registries.json`).

#### From the Plugins page

The same can be done on the Plugins page (**Settings → Plugins**, `/settings/plugins`) of a Wheelhouse started by `wheelhouse open`:

- **Install plugin** takes an `org/repo` on GitHub and, optionally, a tag, branch or commit. **Look it up** fetches it as `install` does and shows the same: name, version, where it comes from, the exact commit, author, what it adds and runs, when it is on, that its code runs with your permissions, and what a restart would stop. The settings it declares are a form, each starting from what `plugins.json` already has, else its default; a required one must be filled. **Install and restart** fetches it again and keeps it only if it is still at the commit you were shown (else it asks you to look it up again), writes the settings, records it and restarts Wheelhouse, and the dialog says when it is loaded.
- Each installed plugin's row says whether it has something newer, from one `git ls-remote` of its repository: **New commits** when the branch it was installed from (the default branch without a ref) has moved past its commit; for one installed at a release tag such as `v0.2.0`, **v0.3.0 is out** when the repository has a newer release tag, whose **Move to v0.3.0** updates it to that tag; **Pinned to a commit** for one installed at a commit, which is never checked; **Could not check** with the reason. Wheelhouse checks when the page asks and the last check is more than six hours old; **Check for updates** checks now. **Update** looks the new version up and shows it as above, with the version and commit it has now, a compare link, and only the settings the new version adds, then updates and restarts.

Nothing is installed, updated or restarted until you agree, and nothing updates by itself. One change runs at a time. These requests are refused unless they come from Wheelhouse's own page with its session token, as every change is.

A running Wheelhouse keeps a record of its address and a token made for that start in `.running/<pid>.json` in the plugins directory, readable only by you; asking what it is running (a GET) and restarting it (a POST) both go to `/api/wheelhouse/restart` with that token, which nothing without the file can make.

Installed plugins live in `~/.wheelhouse/plugins/<id>/` (or `$WHEELHOUSE_PLUGINS_DIR`, or `--plugins-dir` on `wheelhouse open` and `wheelhouse plugin`), beside `installed.json`, which records each one's repository, ref, commit, version, install time and whether it is on. Which projects an installed plugin is on for is set on its page in **Settings → Plugins** (or in `plugins.json`), as for any plugin. An installed plugin with the id of a compiled-in or bundled one (such as `project-links`) is refused. Docket's own plugin (`chrisjowen/docket`) is retired: a team's Docket reaches Firstmate and its crews through the fleet ([Fleet → Knowledge](guide.md#gateway-remote-access)), so Wheelhouse removes an install of it when it starts, with its settings, and refuses to install it again.

### The Plugins pages

**Settings → Plugins** (`/settings/plugins`, from the gear in the header or the Logbook's **Plugins** tab) lists every plugin with a switch that turns it on or off for every project, saved to the plugin's `enabled` in `plugins.json`, and in plain words where it is on now. Turning it on or off for every project also removes each project's own choice (`projects`), so it asks first, naming them, whenever there are any, or where that differs from project to project (the switch then sits half-way); **Back to the default** removes `enabled` again and keeps the projects' choices. Each plugin has a page of its own (`/settings/plugins/<id>`):

- **Where it is on**: the same switch, with **Back to the default** (which removes `enabled`) once it has been used, and for each project Wheelhouse knows, **As the plugin**, **On** or **Off** (removing, or setting, `projects.<project>`).
- **Settings**: the settings its manifest declares, as the same form the install and update dialogs show, each starting from what `plugins.json` has, else its default. **Save settings** writes them to the plugin's `settings`, keeping anything else there (such as GitHub issues' per-project rules): an empty text is kept as empty, an empty list as none, and an empty number, yes-or-no or choice is removed so the plugin uses its default. A required setting must be filled.
- **About**: what it adds to the pages, where it comes from, its version and where it is on by default.

All of these apply without a restart, since Wheelhouse re-reads `plugins.json` as it changes; each says so when it is saved. The page writes the file only when you change something: it makes it (and the config directory) when there is none, changes only that plugin's entry and keeps everything else, writes through a temporary file, and makes one change at a time. A file that is not valid is never overwritten: until it is fixed, every plugin keeps its default and the pages change nothing. The requests (`POST /api/plugins/<id>/config` with `{ "enabled": true }`, `{ "project": "<id>", "enabled": null }` or `{ "settings": { "<key>": "<answer>" } }`) need the page's session token, as every change does.

An installed plugin turned off (`wheelhouse plugin disable`) is not loaded at all, since Wheelhouse loads plugins only when it starts, so its page offers **Load and restart**: it turns the plugin back on, as `wheelhouse plugin enable` does, and restarts Wheelhouse to load it (Firstmate and its crew keep running). A Wheelhouse not started by `wheelhouse open` cannot restart itself, so the page says to run `wheelhouse plugin enable <id>` instead.

### Settings

A plugin that needs to know something about your setup (a board's URL, a timeout) declares it in `wheelhouse.settings`, and `wheelhouse plugin install` lists the settings with the rest of the manifest. Once you agree to install, it asks for each in turn, with its description, offering its default in brackets (Enter takes that): a `number` must be one, a `boolean` is yes or no, and a required one with nothing to offer is asked again. It writes the answers to the plugin's `settings` in `plugins.json` in Wheelhouse's config directory (`--config-dir` on `wheelhouse plugin`), keeping everything else in the file, before it keeps the plugin; a plugins file that is not valid is left alone and nothing is installed. Settings already in the file, from an earlier install or set by hand, are kept and not asked again, and removing a plugin leaves its settings there.

```sh
wheelhouse plugin install acme/board --yes --setting board=https://board.acme.test   # for scripts
```

`--setting key=value` (repeatable) answers one up front. With `--yes` nothing is asked: each setting keeps its value, else takes its default, and a required one with neither refuses the install, naming the `--setting` to pass. To change a setting later, use the plugin's page in **Settings → Plugins**, or edit `plugins.json`; Wheelhouse re-reads it as it changes, so new settings reach the plugin's providers without a restart. A `list` setting is typed with commas between its items (`--setting labels=bug,ready-for-pr`), and one with `options` takes a value or its label. Settings are kept as plain JSON, so do not use them for secrets you would not keep in a file.

**Trust.** An installed plugin's server code runs inside Wheelhouse, and its UI bundle in Wheelhouse's pages, with your permissions. Wheelhouse hands it only read-only helpers and checks what it returns, but it does not sandbox it: install plugins you would run yourself, at a commit you have looked at.

### The SDK

[`packages/plugin-sdk`](../packages/plugin-sdk/) is `@chrisjowen/wheelhouse-plugin-sdk`: the contract's types (`WheelhousePlugin`, `ProviderContext`, `Block`, `PluginElement` and the rest), `PLUGIN_API_VERSION` and `SLOTS`, builders for blocks (`text`, `kv`, `table`, `links`, `image`, `status`, `graph`) and results (`available`, `unavailable`), `definePlugin` for editor types, and `plugin.schema.json`. It is plain ESM with no dependencies and no build step, kept in this repository so it changes with the contract; a test checks its types and values against Wheelhouse's own.

```js
import { available, definePlugin, text, unavailable } from '@chrisjowen/wheelhouse-plugin-sdk';

export default definePlugin({
	providers: [
		{
			id: 'readme',
			scope: 'project',
			ttlMs: 60_000,
			async fetch(ctx) {
				const readme = await ctx.readFile('README.md', { root: 'project', maxBytes: 8192 });
				if (readme === null) return unavailable('No README in the clone.');
				return available([text(readme.split('\n')[0])], 'the README');
			}
		}
	],
	contributions: [
		{
			slot: 'project.tab',
			id: 'readme',
			title: 'README',
			provider: 'readme',
			render: { blocks: true }
		}
	]
});
```

## Writing a plugin

These steps are for a compiled-in plugin; an installed plugin's server entry exports the same providers, contributions and services (see [Installed plugins](#installed-plugins)).

1. Make `src/lib/plugins/<id>/plugin.server.ts` exporting a `WheelhousePlugin` (`src/lib/server/plugins/types.ts`), and add it to `BUILTIN_PLUGINS` in `src/lib/server/plugins/builtin.ts`.

   ```ts
   export const myPlugin: WheelhousePlugin = {
   	apiVersion: PLUGIN_API_VERSION,
   	id: 'my-plugin', // lower-case letters, digits and dashes
   	name: 'My plugin',
   	version: '0.1.0',
   	providers: [
   		{
   			id: 'summary',
   			scope: 'project', // fleet | project | task: no wider than the slots it fills
   			ttlMs: 30_000,
   			async fetch(ctx) {
   				const readme = await ctx.readFile('README.md', { root: 'project', maxBytes: 8192 });
   				if (readme === null) return { available: false, reason: 'No README in the clone.' };
   				const blocks = [{ block: 'text.v1', text: readme.split('\n')[0] }];
   				return { available: true, value: blocks, source: 'the README', observedAt: null };
   			}
   		}
   	],
   	contributions: [
   		{
   			slot: 'project.tab',
   			id: 'readme',
   			title: 'README',
   			provider: 'summary',
   			render: { blocks: true }
   		}
   	]
   };
   ```

2. Read through the context only: `ctx.readFile`, `ctx.exec`, `ctx.changedFiles` and your `ctx.settings` (`src/lib/server/plugins/types.ts`). Return blocks (`render: { blocks: true }`; a `bridge.card` returns cards: `{ key, title, mentions: [url], blocks }`), or give the contribution `render: { component: '<id>/<panel>' }` and register a Svelte panel under that name in `src/lib/plugins/panels.ts`; it receives the provider's value as `data`. Keep provider values to plain JSON.
3. Use `when: 'provider-available'` to hide an entry quietly while its provider has nothing to show, and `badge(value)` to give it a count where the host shows one (a home.card's rail tab).
4. Test the provider through `PluginRegistry`, as `src/lib/server/plugins/bundled.test.ts` does for the bundled Project links, loaded through the loader. `src/lib/server/plugins/builtin.test.ts` checks that every compiled-in plugin loads and that its panels exist.
