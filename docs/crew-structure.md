# Crew structure

How a task's crew worked inside the task: who joined (the worker and the helpers it brought in), what each took on, the steps each started and finished, what they handed to each other and sent back, and the skills they used. Wheelhouse draws it in the task's Timeline as the **Crew** lanes ([guide](guide.md)).

It is one small, versioned event stream per task, `wheelhouse-crew-structure.v1`, described by [`crew-structure.schema.json`](crew-structure.schema.json). Any crew model (a solo worker, a swarm of helpers, a lead with peers) is told with the same seven kinds, and the Timeline draws them the same way: it never branches on the model.

## Where the events come from

Today there is one source: the **Claude Code transcript adapter** (`src/lib/server/crewstructure/claude.ts`). It reads what Claude Code already writes, so nothing changes in the harness or in Firstmate:

- The worker's session, `~/.claude/projects/<worktree>/<session>.jsonl`. Each Agent call (Task, before Claude Code 2.1.63) brings in a helper: a handoff, its join, and its step. The call's result, or, for a helper in the background, its task notification, says how it ended.
- Each helper's own transcript, `<session>/subagents/agent-<id>.jsonl`, and its sidecar `agent-<id>.meta.json` (its type, description, the call that started it and, two levels down, its parent). A helper can bring in helpers of its own.
- A skill counts as used when it is invoked (a Skill call) or when its `SKILL.md` is read.

Only the task's records count. A worktree is pooled, so its folder also holds earlier tasks' sessions. A session counts when it started in the task's worktree (or inside it; the worker may move elsewhere later, and its helpers with it) and Claude Code does not say it was launched for another task: its first records include an `environment` attachment whose `additionalWorkingDirectories` are the folders Firstmate gave the worker, `<home>/state/<task>.inbox` and `<home>/data/<task>`. A record in it counts when it is on the task's branch (or on none, as a worker starts on a detached HEAD and a scout never branches) and falls between the task's dispatch and its cleanup (five minutes' slack each side).

Firstmate forgets a worker's worktree when it cleans the task up. For a task that has landed, Wheelhouse finds the worktree from the sessions instead: among those made in the task's window, the one whose `environment` attachment names the task's folders, and where it started. When none is found, the endpoint says so, and looks again a few minutes later.

Each agent's **activity** (tool calls, commands and their failures, edits and the files they touched, MCP calls by server, tokens in and out) is counted from its own records when they are read. It is not part of the event stream.

Workers on other harnesses, and second mates' tasks, are not read yet: the endpoint says so.

## The events

One JSON object per line. Every event has:

| Field    | Type                                             | Notes                                                                                                        |
| -------- | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `v`      | `1`                                              | A reader ignores a line with a `v` it does not know.                                                         |
| `id`     | string, 8–64 of `[A-Za-z0-9_-]`                  | The writer's own id. The same happening keeps the same id, so a replay dedupes.                              |
| `at`     | number                                           | When it happened, epoch milliseconds.                                                                        |
| `task`   | string                                           | The Firstmate task id.                                                                                       |
| `agent`  | string                                           | The agent it is about, unique within the task. The worker's own session is `main`.                           |
| `kind`   | one of the seven below                           | A reader ignores a kind it does not know, so v1 readers survive v1.x additions.                              |
| `source` | `{ type: "plugin" \| "adapter", name, version }` | Who wrote it, such as `{ "type": "adapter", "name": "claude-transcript", "version": "1" }`.                  |
| `crew`   | string, optional                                 | The crew model the writer declares (`solo`, `swarm`, `lead-peer`), on main's `agent.joined`. A caption only. |

| `kind`          | Fields (bold: required)                                                                                           | Meaning                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `agent.joined`  | `parent`, `name`, `type`, `harness`, `model`                                                                      | An agent exists. A helper's `parent` makes the tree.                              |
| `agent.role`    | **`role`**, `responsibility`, `owns` (paths or topics), `skills` (given; advisory, never enforced)                | It took a role. Sent again when it changes; the latest wins.                      |
| `step.started`  | **`step`** (unique per agent), `title`                                                                            | It started a unit of work.                                                        |
| `step.finished` | **`step`**, **`outcome`** `ok` \| `failed` \| `skipped`, `summary`                                                | It finished it. A step with no finish runs until the agent leaves.                |
| `message`       | **`to`** (an agent or `*`), **`intent`** `ask` \| `tell` \| `handoff` \| `result`, `summary`, `step`, `artifacts` | One agent to another. `handoff` moves work to `to`; `result` is work coming back. |
| `skill.used`    | **`skill`**, `step`, `via` `invoked` \| `read`                                                                    | It used a skill.                                                                  |
| `agent.left`    | **`outcome`** `done` \| `failed` \| `stopped` \| `unknown`, `summary`                                             | It ended. `main` leaving means the crew is done.                                  |

```json
{"v":1,"id":"cc-handoff-toolu01","at":1797266400000,"task":"lumen-dark-mode","agent":"main","kind":"message","to":"a91f2c","intent":"handoff","step":"run","source":{"type":"adapter","name":"claude-transcript","version":"1"}}
{"v":1,"id":"cc-joined-toolu01","at":1797266400001,"task":"lumen-dark-mode","agent":"a91f2c","kind":"agent.joined","parent":"main","type":"Explore","name":"Find themed components","source":{"type":"adapter","name":"claude-transcript","version":"1"}}
```

Summaries, responsibilities and names are short plain text: a reader cuts summaries at 200 characters. Events carry names, paths and counts, never prompts, tool output or message bodies.

## How they are folded

`foldCrew` (`src/lib/crewstructure.ts`) turns the events into what the lanes draw. It orders them by `at` (never by arrival), dedupes on `id`, and tolerates missing pairs: a finish with no start, or an agent that never joined, which then hangs under `main`. It keeps the newest 5,000 events of a task and says how many it left out, and an agent tree deeper than four levels folds the rest into its deepest lane.

`GET /api/tasks/:id/crew-structure` returns the fold (a plugin's provider reads the same through its context's `crewStructure`, as the bundled Skills plugin does), each agent's activity, whether the worker is still at it, and the right edge of the lanes (now while it works, else its last event). The task page reads it again every few seconds while the worker is at it.

## Versioning

Adding an optional field or a new kind keeps `v: 1`; readers ignore what they do not know. A change that breaks readers is `v: 2`, and Wheelhouse then reads the current and the previous version.
