# Skills

The Skills plugin, bundled with Wheelhouse in the installed-plugin format. It shows which skills the crew has, which each crew role is given, and which each task's agents used, and when. Wheelhouse ships this folder in its package and loads it at startup through the same loader as an installed plugin, shown as built in. It is off until you turn it on in **Settings → Plugins → Skills**. It has one switch for the whole of Wheelhouse.

```
.wheelhouse-plugin/plugin.json   the manifest: id, version, contract, entries, settings
wheelhouse/server/index.js       providers and contributions (ESM, no dependencies)
wheelhouse/server/catalogue.js   the skill folders each harness reads
wheelhouse/server/transcripts.js uses in Firstmate's own Claude Code sessions
wheelhouse/ui/index.js           <skills-page> and <skills-task>
```

## What it adds

**Skills** is a page in the menu's Plugins group (`/plugins/skills/skills`) with three tabs. `?tab=roles` or `?tab=usage` opens a tab, and `?skill=<name>` opens one skill.

- **Catalogue** lists every skill on this computer, grouped by where it came from:
  - **Firstmate**: its `.agents/skills`, which Claude Code sees through `.claude/skills`.
  - **Wheelhouse**: a folder with Wheelhouse's `.wheelhouse-managed.json` receipt.
  - **Yours**: `~/.claude/skills`, `~/.agents/skills`, `~/.codex/skills`, `~/.pi/agent/skills` and `~/.config/opencode/skills`.
  - **Project**: a clone's `.claude/skills` or `.agents/skills`.
  - **Plugin**: a Claude Code plugin installed for you or for Firstmate's checkout, named `plugin:skill`, and marked when `enabledPlugins` has the plugin off.

  Each row shows the skill's description, which harnesses load it, how many roles are given it, a 12-week sparkline, its uses in the last 30 days, and a switch that turns it off for the whole crew. Search and filters narrow the list. A row opens the skill's sheet, which shows who gets it (a switch per role), its uses and the tasks that used it, where it lives, and the start of its SKILL.md.

- **Crew roles** has a card for each role (Firstmate, Second mate, Worker · ship and Worker · scout) and a skill-by-role grid. On a narrow screen the grid becomes a role picker. A role is given every skill that is on, unless you hold that skill back from it.
- **Usage** covers the last 30 days: the most-used skills, split into seen and inferred uses, given against used for each role, the skills a role used though it was not given them (with **Give it**), the skills that are on but nobody used, and how each harness is counted.

**Skills** on a task is a tab in the task's panel. It appears in the right-hand panel beside the chat on the home page, and among the tabs on the task's own page. It shows:

- how many skills the worker used, of those its role is given;
- a lane for each agent (the worker and each helper it started) with a chip where it used a skill, over the task's steps;
- each use, under the step it fell in, with the time, the agent and how it was counted;
- the skills used though not given, and those given but not used.

A task's steps are the phases its worker reported on its status lines (`working [at=…]: setup done`). Notes are not steps.

## How a use is counted

A task's uses come from its crew structure, which Wheelhouse reads from the worker's Claude Code transcripts for the task's crew lanes ([docs/crew-structure.md](../../docs/crew-structure.md)). The plugin asks for it through the provider context's `crewStructure`. That covers the worker's own session and each helper it brought in, matched on the task's worktree, branch and window. A skill counts as used when it is invoked (a `Skill` call, **seen**) or when its SKILL.md is read (**inferred**).

Firstmate's own sessions are not a task, so the plugin reads those itself: the sessions in Firstmate's home under `~/.claude/projects/` (or `$CLAUDE_CONFIG_DIR/projects/`) from the last 30 days, and their helpers' files. Each file is searched for a few markers. Only the lines that hold one are parsed, and each file is read once and then only for what was appended since. A typed `/name` counts there too (**seen**), when it names a skill on this computer.

The plugin keeps only the skill's name, the time, the agent and how the use was counted, never what an agent wrote. The Usage tab reads the 30 most recent tasks. Workers on other harnesses (Codex, Pi, OpenCode) are not read yet, and their task tab says so.

## Settings

What each role is given is this plugin's own record. It is kept in its settings in `plugins.json` and saved from the page, on your click, with the host API's `saveSettings` (see [docs/plugins.md](../../docs/plugins.md#the-host-api)). The same settings are a form on the plugin's page in **Settings → Plugins**.

| Setting         | What it holds                                 |
| --------------- | --------------------------------------------- |
| `off`           | skills turned off for the whole crew          |
| `notFirstmate`  | skills held back from Firstmate's own session |
| `notSecondmate` | skills held back from second mates            |
| `notShip`       | skills held back from workers that ship       |
| `notScout`      | skills held back from scouts                  |

These lists are advisory for now. Wheelhouse uses them to measure given against used. Firstmate does not read them yet, so they change nothing a worker is launched with.

The plugin is otherwise read-only. It reads skill folders and Firstmate's sessions with Node's file reads, and tasks' records and crews through the provider context.

See [docs/plugins.md](../../docs/plugins.md#skills) for where it fits and [docs/plugins.md](../../docs/plugins.md#installed-plugins) for the format.
