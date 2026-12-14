# Notifications

This is the contract for fleet notifications: how what happens on a member's ship becomes a card,
addressed to a person, in that person's Wheelhouse. Fleetyard's side is built (`src/notify/`, and the
GitHub preset in `src/events/github.ts`): the notifications and each recipient's state, the five
requests, `notify` on the socket, the built-in verdict rule, the sweep, `ship.task.waiting`, the fleet's
rules over its sources' and its members' ships' events, and on Fleetyard v1 the fleet's Settings →
Event sources, Notification rules and Routing preview. Wheelhouse's side is not built yet. The builds
start from this doc, and it changes with them.

It adds one thing to what exists. Events are already facts the fleet hears ([events.md](events.md),
"Ships sending events"), and fleet comms are what its people post ([design.md](design.md), "Fleet
comms"). A notification is addressed to someone and asks them for something, or tells them something
they need to know. Each person dismisses it, or hands it to their Firstmate, on their own.

## Three words

| | What it is | Who makes it | Where it is kept |
|---|---|---|---|
| **Event** | A fact: something happened on a ship, or arrived at a fleet's capture address. It is addressed to no one. | A member's Wheelhouse, for what its Firstmate did (`ship.*`), Fleetyard for comms (`review.*`, `post`, …), or a fleet's event source (`github.*`, `custom.*`) | Fleet comms: the ships topic for `ship.*`, a review or question topic for the rest |
| **Rule** | "When *this kind of event* happens *on these projects*, send *this kind of notification* to *these people*", with "send it" or "ask me first" | Its owner: a member for their own ship's events, or an owner or admin for the fleet's | The sender's Wheelhouse, or Fleetyard for the fleet's own (below) |
| **Notification** | A card for one or more people. It has a kind, a title and body, where it came from, actions, and a state for each recipient. | A rule that fired, a member sending one by hand, or a passage's **Notify the fleet** step | Fleetyard (`fleet_notifications`) |

An event can make no notification, one, or several (one per rule that matches). A notification can
come from no event: a note sent by hand. A notification never changes its event, and dismissing it
never touches the fleet's comms.

## The event

These are the existing shapes ([protocol.md](protocol.md) §6.14 `<event>`), and nothing about them
changes:

```json
{ "cursor": 4128, "topic": "<the ships topic>", "kind": "ship.pr.raised", "at": 1797057578000,
  "actor": { "id": "<user>", "name": "Tom Reyes", "login": "tom", "mate": true },
  "body": { "ship": { "id": "<machine>", "name": "tom-mbp" },
            "task": { "id": "tp-share-links", "title": "Shareable album links", "project": "tidepool" },
            "pr": { "url": "https://github.com/example/tidepool/pull/41", "repo": "example/tidepool", "number": 41, "title": "feat: shareable album links" } } }
```

| Field | Meaning |
|---|---|
| who | `actor`: the member; `mate: true` when their Firstmate did it |
| ship | `body.ship`: `{ id, name }` |
| task | `body.task`: `{ id, title, project? }` |
| kind | one of `SHIP_EVENT_KINDS` (`src/comms/ship-events.ts`) or comms' `EVENT_KINDS` (`src/comms/store.ts`) |
| payload | the rest of `body`: `step`/`passage`, `pr`, `item`, or a comms kind's own body |
| time | `at`, on the ship; `cursor` is where it sits in the fleet's log |

These kinds can become notifications:

| Event kind | Exists | Notification kind it usually becomes |
|---|---|---|
| `ship.pr.raised` | yes | `review` |
| `ship.pr.merged`, `ship.pr.closed` | yes | `fyi` |
| `ship.preview.ready`, `ship.document.added` | yes | `fyi` |
| `ship.task.step` (a named step, such as Landed) | yes | `fyi`, or whatever a passage step says |
| `review.requested` | yes | `review` |
| `review.verdict` | yes | `verdict`, to the PR's author, always (built in, below) |
| `topic.opened` for a `question` | yes | `question` |
| `ship.task.waiting` | yes | `waiting`: a task is blocked on someone. Body adds `waiting: { on?: <login>, why }` (`why` at most 300 characters). |
| `github.*`, `custom.*` from an event source | yes | set by the source's rules (External sources, below) |

`ship.task.dispatched`, `ship.screenshot.added` and the other steps become nothing unless a rule names
them. They still show as each member's current tasks (`GET …/people`, `current`).

## The notification

Fleetyard keeps one notification for each send, and one state for each recipient. A recipient reads
it like this:

```json
{
  "id": "ntf_3x8k2m9q4w7e",
  "seq": 912,
  "kind": "review",
  "title": "Tom asks for your review",
  "body": "Shareable album links: adds signed links that expire after 7 days.",
  "source": {
    "type": "ship",
    "member": { "id": "<user>", "name": "Tom Reyes", "login": "tom" },
    "ship": { "id": "<machine>", "name": "tom-mbp" },
    "event": { "id": "fm-1797057578-pr", "kind": "ship.pr.raised", "cursor": 4128 },
    "via": "rule",
    "rule": { "id": "r_7d2k", "name": "PRs on tidepool → fleet review" }
  },
  "about": {
    "task": { "id": "tp-share-links", "title": "Shareable album links", "project": "tidepool" },
    "pr": { "url": "https://github.com/example/tidepool/pull/41", "repo": "example/tidepool", "number": 41, "title": "feat: shareable album links" },
    "topic": "<the PR's review topic, when there is one>",
    "yours": false
  },
  "to": { "fleet": true },
  "actions": [
    { "kind": "hand_to_firstmate", "label": "Hand to Firstmate" },
    { "kind": "open", "label": "Open PR", "href": "https://github.com/example/tidepool/pull/41" },
    { "kind": "reply", "label": "Reply to Tom" }
  ],
  "at": 1797057579000,
  "expiresAt": 1798267179000,
  "state": "open",
  "stateAt": 1797057579000,
  "task": null
}
```

| Field | Rules |
|---|---|
| `id` | `ntf_` and 12 random base32 characters, made by Fleetyard |
| `seq` | This recipient's change counter: it rises each time the notification is sent or its state changes. A reader keeps the highest it has seen (Delivery, below). |
| `kind` | One of the kinds below |
| `title` | At most 120 characters. `body` is at most 1,000 characters of plain text. Neither may look like a secret (`looksSecret`, as for facts). |
| `source.type` | `ship`: a member's Firstmate, through a rule or passage step. `member`: the person themselves, by hand. `source`: a fleet event source, such as a GitHub webhook (`source: { id, name, preset }` in place of `member` and `ship`). `local`: this Wheelhouse itself, never sent (Health, below). |
| `source.event` | The event it came from: the ship's own event `id` and `kind`, and its `cursor` once Fleetyard finds it in the ships topic (`null` if the member doesn't send ship events). `null` for a note sent by hand. |
| `source.via` | `rule`, `default` (the kind's default, below), `passage`, `manual` (Tell the fleet) or `slash` (`/notify`) |
| `about` | What it concerns, each part optional. `yours` is added by the recipient's Wheelhouse, which knows its own tasks and PRs (Fleetyard doesn't): true when the task or PR is one of theirs, and the card is then attached to that task as well. |
| `alsoFrom` | Other sources of the same thing. Fleetyard keeps one open notification per recipient for each `(kind, PR url)`, so a PR asked for review by both a member's ship and GitHub makes one card. |
| `to` | Who it was sent to, as sent: `{ "fleet": true }`, `{ "people": ["maya", "jonas"] }` or `{ "team": "platform" }`, or a source rule's routing (External sources, below) |
| `actions` | Up to 3, the first the main one. Each is `hand_to_firstmate`, `open` (`href`, an http(s) address, or a Wheelhouse path), or `reply`. |
| `state` | This recipient's: `open`, `dismissed`, `handed_to_firstmate` or `expired`. `task` is `{ id, title }` once handed and Firstmate has started one. |

### Kinds

| Kind | For | Default actions | Expires |
|---|---|---|---|
| `review` | Someone asks you to review a PR | Hand to Firstmate, Open PR, Reply | When the PR merges or closes, else in 14 days |
| `verdict` | A first mate's verdict on your PR | Hand to Firstmate (to address it), Open PR | When the PR merges or closes |
| `question` | Someone asks you or the fleet a question | Reply, Hand to Firstmate | When the question is answered, else in 14 days |
| `waiting` | A member's task is blocked on you | Reply, Hand to Firstmate | When that task's next step or `ship.task.waiting` clears it, else in 7 days |
| `alert` | Something failed (from a source) | Hand to Firstmate, Open | 7 days |
| `fyi` | Merged, released, preview ready, landed | Open | 3 days |
| `note` | A note sent by hand, or a reply to a notification | Reply | 14 days |
| `health` | A Soundings finding on your own computer | Ask Firstmate, Open Health | Never sent; held in Wheelhouse (below) |

`fyi` carries no Hand to Firstmate: there is nothing to do. A sender may drop default actions but may
add only `open`.

### Actions

- **`hand_to_firstmate`** happens in the recipient's Wheelhouse. It sends their Firstmate an inbox note
  (the route the bell's `note` actions and Soundings' "Ask Firstmate to look into it" already take), with
  the request id `wh-notify-<notification id>`, so a second tap or another tab sends nothing new. The
  note says who sent it, what about, the PR or task, and the body. When Firstmate starts a task from it,
  Wheelhouse records `handed_to_firstmate` with that task's id (`POST …/notifications/<id>/state`). The
  sender sees which recipients handed it on, never who dismissed it.
- **`open`** opens `href`. A link to the sender's own computer is shown as theirs, as for items
  ([events.md](events.md), `local: true`).
- **`reply`** sends a `note` back to the sender alone, with `re: <notification id>`. Where the
  notification has a `topic`, it posts there instead, as `POST …/comms` with `topic` does.

### States

```
open ──Dismiss / Clear──▶ dismissed ──Undo──▶ open
open ──Hand to Firstmate──▶ handed_to_firstmate (+ task)
open ──expiresAt passes, or its PR/question/task is done──▶ expired
```

Each recipient's state is their own and follows them across every Wheelhouse and Fleetyard they use.
**Clear** on the Fleet thread dismisses every one of the person's open notifications up to the highest
`seq` it shows. A notification that arrives later is still open.

## Rules

```json
{
  "id": "r_7d2k",
  "owner": "tom",
  "name": "PRs on tidepool → fleet review",
  "on": "ship.pr.raised",
  "projects": ["tidepool"],
  "match": null,
  "to": { "fleet": true },
  "as": "review",
  "send": "auto",
  "title": null,
  "enabled": true,
  "made": { "via": "chat", "at": 1797050000000 },
  "fired": 3,
  "lastFiredAt": 1797057579000
}
```

| Field | Meaning |
|---|---|
| `owner` | The member it belongs to. A rule sends only from its owner's own ships. |
| `on` | One event kind |
| `projects` | Task projects it covers; `null` for all |
| `match` | For `ship.task.step`, the step name, such as `"Landed"`; otherwise `null` |
| `to` | `{ fleet }`, `{ people }` or `{ team }`, as on a notification |
| `as` | The notification kind |
| `send` | `auto` sends at once. `ask` puts a **Send this to the fleet?** card in the owner's own chat, with Send, Not this time, Always (the rule becomes `auto`) and Never (`off`). `off` sends nothing. |
| `title` | A title template, or `null` for the kind's own (`"{member} asks for your review"`) |
| `enabled` | Whether it is switched on |
| `made.via` | `chat` (said to Firstmate in plain words, kept after the owner taps **Keep this alert**), `settings`, or `passage` |

The first rule that matches an event wins: a project rule before an all-projects one, then the
newest. An event no rule matches takes its kind's **default**, which the owner sets in Wheelhouse's
settings (Fleet → Alerts):

| Event kind | Default until the owner chooses |
|---|---|
| `ship.pr.raised`, `ship.task.waiting`, `ship.preview.ready` | `ask`, to the fleet, as `review`, `waiting`, `fyi` |
| `ship.pr.merged`, `ship.pr.closed`, `ship.document.added`, `ship.task.step` | `off` |
| `ship.task.dispatched`, `ship.screenshot.added` | `off` (not offered) |

So nothing is sent to anyone until its owner has seen it once. "Ask me first" is the default for
anything that asks something of someone else.

### Where rules live and run

| Rules for | Live in | Run in | Why |
|---|---|---|---|
| A member's own ship's events, and their defaults | Their Wheelhouse's settings | Their Wheelhouse, as each event happens | The events start there. "Ask me first" needs the owner's chat. Nothing a member runs reaches the fleet unless they send it ([design.md](design.md), "Fleet comms", "Only what is posted"). |
| A passage step **Notify the fleet** | The project's passage (the `wheelhouse-passage` skill), as a step with `notify: { to, as }` | Their Wheelhouse, when a task reaches that step | It belongs to the project's way of working. It is a rule with `match` set to the step, `made.via: passage`, always `auto`. |
| A fleet event source's events (GitHub, Custom, …) | The fleet's **Settings → Notification rules** on Fleetyard, under the source (External sources, below) | Fleetyard, when a delivery is accepted | The event arrives at Fleetyard, not at any ship. The owners and admins who manage the source own its rules. |
| The fleet's own rules for its members' ships' events, such as "a blocked task → the managers" | The fleet's **Settings → Notification rules**, under **Members' ships** | Fleetyard, when a ship event lands in the ships topic | The member sent the event to the fleet already. These are the fleet's rules, kept by its owners and admins, beside each member's own in Wheelhouse. They read the same rule shape as a source's (External sources, §3), with `actor` the member whose ship it was. |
| Built in: `review.verdict` → the PR's author, as `verdict` | Fleetyard | Fleetyard, when the verdict lands | The author always wants to know. It can't be switched off, only dismissed. |

Fleetyard never runs a member's rules and never sees them. It sees only what they send. A rule that
names someone outside the fleet sends nothing to that person and says so on the rule.

An event that no rule matches, a member's or the fleet's, shows in the fleet's Activity only: nobody is
notified.

### Sending by hand

- **Tell the fleet**, on a focused task in Wheelhouse: choose the kind, the recipients and a note.
  `source.via: manual`, `about.task` that task.
- **`/notify <fleet | login | team> <message>`** in Firstmate's chat. A message ending in `?` is a
  `question`, and one that says it is blocked is `waiting`. Otherwise it is a `note`. `source.via: slash`.

Both send as the person, from their own browser session, as every other comms `POST` is sent.

## External sources, with GitHub as the example

Not every event comes from a member's ship. A fleet's event sources ([events.md](events.md),
`src/events/sources.ts`) take webhooks at the fleet's capture address. Each source has its own path,
secret, receipts and limits. Today a source counts what it accepts, then drops it. With
notifications, Fleetyard does three more things with an accepted event: it **normalises** it, it
runs the source's **rules**, and it **routes** each notification to fleet members. GitHub is the
first preset after Custom (signed). The **GitHub** tile on Add a source currently says "Later".

### 1. Register the source on Fleetyard

An owner or admin opens the fleet's **Settings → Event sources → Add a source → GitHub**
(`/fleets/<slug>/settings/sources/new/github` on Fleetyard v1), then:

1. **Where it comes from.** A name ("tidepool repo"), and the fleet or one of its teams (`team_id`).
2. **What it accepts.** Tick the kinds below. Each becomes an `accept.kinds` entry, such as
   `github.pull_request.review_requested`.
3. **Who gets it.** Starter rules for the ticked kinds, from the defaults below, each ticked or not,
   and editable afterwards (§3).
4. **Connect.** Fleetyard shows the **Payload URL** (`https://hooks.<GATEWAY host>/f/<capture id>/github-<id>`)
   and the **Secret**, once. It also gives the steps in GitHub: the repo or org's *Settings → Webhooks →
   Add webhook*, with content type `application/json`, the secret pasted in, and *Let me select individual
   events*: Pull requests, Workflow runs, Releases. This is a plain webhook and secret: nothing to
   install. A GitHub App, which could also read authors and teams from GitHub's API, comes later.

GitHub sends `ping` when the webhook is added. Fleetyard takes it as `github.ping`, writes the receipt
`test`, and the source's page says **Connected: GitHub's ping arrived**.

GitHub signs the delivery differently from Custom. The preset checks it like this:

| | Custom (signed) | GitHub |
|---|---|---|
| Signature | `X-Fleetyard-Signature: t=…,v1=…` | `X-Hub-Signature-256: sha256=<hex HMAC-SHA256(secret, raw body)>`, constant time |
| Event id (replay, 24 h) | `X-Fleetyard-Event-Id` | `X-GitHub-Delivery` |
| Freshness | `t` within 5 minutes | No timestamp. The delivery id alone stops a replay. |
| Kind | `custom.` + `kind` | `github.` + `X-GitHub-Event` + `.` + `action` |

Every other step of [events.md](events.md)'s "What happens to one delivery" is the same: size, replay,
accept, limits, receipt.

### 2. The source's event kinds

Fleetyard never keeps a webhook's body ([events.md](events.md), "What the gateway keeps"). For an
accepted delivery it keeps a small **normalised event**, made from named fields only, on the receipt for
the fleet's `retention_days`. The rest of the body is dropped. Every field is cut to its limit and
checked with `looksSecret`.

| Kind | GitHub event, action | Normalised `body` |
|---|---|---|
| `github.pull_request.opened` | `pull_request`, `opened` | `repo`, `pr: { number, title, url, author, draft, base }` |
| `github.pull_request.review_requested` | `pull_request`, `review_requested` | as above, plus `requested: [<login>]` (the one asked in this delivery, `requested_reviewer.login`) and `requestedTeam` (`requested_team.slug`, when a team was asked) |
| `github.pull_request.closed` | `pull_request`, `closed` | as above, plus `merged` |
| `github.workflow_run.completed` | `workflow_run`, `completed` | `repo`, `run: { name, conclusion, url, branch, actor }`, `prs: [<number>]` |
| `github.release.published` | `release`, `published` | `repo`, `release: { tag, name, url, author }` |
| `github.ping` | `ping` | `repo` or `org`, `hookId` |

A normalised event has the same outer shape as every other event:

```json
{ "id": "<X-GitHub-Delivery>", "kind": "github.pull_request.review_requested", "at": 1797057600000,
  "source": { "id": "src_tp41", "name": "tidepool repo", "preset": "github" },
  "actor": { "login": "tom-reyes", "member": "<user id, when a fleet member has this GitHub login>" },
  "body": { … as in the table … } }
```

### 3. Rules that turn a source's event into a notification

A source's rules live on Fleetyard, with the source, and run when a delivery is accepted. Owners and
admins write them in the fleet's **Settings → Notification rules** (`/fleets/<slug>/settings/rules`),
grouped by source, beside the fleet's rules for its members' ships. Every member of the fleet sees them.

```json
{
  "id": "sr_9q2m4k7w",
  "source": "src_tp41",
  "on": "github.pull_request.review_requested",
  "filter": { "repo": ["example/tidepool"], "base": ["main"], "draft": false },
  "as": "review",
  "title": "{actor} asks you to review {repo}#{pr.number}",
  "body": "{pr.title}",
  "to": { "requested_reviewers": true },
  "else": { "team": "platform" },
  "send": "auto",
  "enabled": true,
  "madeBy": "<user id>",
  "fired": 12
}
```

| Field | Meaning |
|---|---|
| `on` | One of the source's kinds |
| `filter` | Each key must match, and lists mean "any of". The keys are `repo`, `base`, `branch`, `draft`, `conclusion` (`failure`, `timed_out`, `cancelled`, `success`) and `workflow`. Nothing else is filterable, so a rule never reads a field Fleetyard doesn't keep. |
| `as` | The notification kind (`review`, `alert`, `fyi`, …) |
| `title`, `body` | Templates over the normalised event's fields in `{…}`, cut to the notification's limits. Without them, the kind's own text is used. |
| `to` | Who it reaches (routing, below) |
| `else` | Where it goes when `to` finds no fleet member, or `null` to drop it |
| `send` | `auto` or `off`. A source has no "ask me first": an event no rule matches shows in Activity only, and its delivery on the source's page shows where it went, with a way to make a rule. |

**Routing.** Fleetyard resolves `to` into fleet members when the rule fires. A member is matched to a
GitHub login by `users.github_login`, case-insensitively, only among the people of the source's fleet
(or of its team, for a team source) who have `fleet_chat`.

| `to` | Reaches |
|---|---|
| `{ "fleet": true }` | Everyone in the fleet (or the source's team) |
| `{ "role": "owner" \| "admin" \| "member" }` | Everyone with that role or higher |
| `{ "team": "<slug>" }` | That team's people |
| `{ "people": ["<fleet login>"] }` | Those members |
| `{ "requested_reviewers": true }` | The logins in `requested`, and the members of `requestedTeam` when a fleet team has that slug |
| `{ "pr_author": true }` | `pr.author` |
| `{ "actor": true }` | Whoever did it on GitHub: the sender, or `run.actor`; for a ship event, the member whose ship it was |

Rules are tried in order: those with more filters first, then the newest. Each person gets at most one
notification for one event, from the first rule that reaches them. The event's own actor is never
reached by the fleet, a role or a team, only by a route that names them (`actor`, `pr_author`, `people`).
`pr_author` for an event that doesn't name the author (a workflow run names only its PR's number) is the
member whose ship raised that PR, else the author an earlier delivery of the fleet's named. GitHub logins that match no member are listed on
the receipt as `unmatched` (logins only), and the notification goes to `else`. A routed event writes the notification ids on its receipt, so Receipts
shows "→ review to Maya". The receipt keeps the rules that matched and who each card reached, by name.

**Defaults** that step 3 of setup fills in:

| Kind | `as` | `to` | `else` |
|---|---|---|---|
| `github.pull_request.opened` | `review` | `{ "team": <the source's team> }`, or the fleet | `null` |
| `github.pull_request.review_requested` | `review` | `{ "requested_reviewers": true }` | the source's team, or `null` |
| `github.workflow_run.completed`, filter `conclusion: failure` | `alert` | `{ "actor": true }` | `{ "role": "admin" }` |
| `github.release.published` | `fyi` | `{ "fleet": true }` | `null` |
| `github.pull_request.closed` | not routed | | |

### 4. Send a sample event

Each source's Setup tab already has **Send a test**. For a GitHub source it becomes **Send a sample
event**, a menu of the source's kinds (PR opened, Review requested, Workflow failed, Release published).
The sample is a canned GitHub payload with this fleet's repo name. It is signed with the source's
secret and goes through the real path: signature, normalising, rules and routing. Its receipt is
`test`, and it counts against no limit. Fleetyard then shows the result on the page:

- the normalised event;
- each rule that matched, who it resolved to and who was `unmatched`;
- the card each recipient would see, drawn as Wheelhouse draws it.

By default the sample reaches no one. **Send it to me as well** delivers that card, to the person
testing alone, as a real notification marked `test: true`, so they can try Hand to Firstmate end to
end. A Custom source's samples are the kinds it accepts, with a `{ "kind": … }` body. The sample names
the fleet's own people by their GitHub logins: whoever tests it opened the PR, and another member is
asked to review it.

**Routing preview** (`/fleets/<slug>/settings/preview`) runs samples through the fleet's rules with the
same code, writing nothing: a review asked of a member and of someone outside the fleet, a workflow
failed and passed, a release, a PR opened, and a member's ship blocked or raising a PR. For each it
shows the rules that matched and the near misses with why ("Filter: conclusion is failure, but it is
success"), who gets what and how they were found, who was skipped and why, and the cards. A delivery on
a source's page shows the same for the event it kept, under the rules as they are now.

### Worked examples

**A. A review requested on GitHub, as a card for Maya.**

GitHub sends (cut down; Fleetyard reads only these fields):

```http
POST /f/k3v9q2m8xa/github-p7t2r4w9m1qa HTTP/1.1
X-GitHub-Event: pull_request
X-GitHub-Delivery: 4c1e8a52-8f0c-11ef-9a6b-1f2e3d4c5b6a
X-Hub-Signature-256: sha256=9f1c…

{ "action": "review_requested",
  "pull_request": { "number": 41, "title": "feat: shareable album links", "draft": false,
                    "html_url": "https://github.com/example/tidepool/pull/41",
                    "user": { "login": "tom-reyes" }, "base": { "ref": "main" } },
  "requested_reviewer": { "login": "maya-chen" },
  "repository": { "full_name": "example/tidepool" },
  "sender": { "login": "tom-reyes" } }
```

The event, kept on the receipt:

```json
{ "id": "4c1e8a52-8f0c-11ef-9a6b-1f2e3d4c5b6a", "kind": "github.pull_request.review_requested", "at": 1797057600000,
  "source": { "id": "src_tp41", "name": "tidepool repo", "preset": "github" },
  "actor": { "login": "tom-reyes", "member": "<Tom's user id>" },
  "body": { "repo": "example/tidepool",
            "pr": { "number": 41, "title": "feat: shareable album links", "url": "https://github.com/example/tidepool/pull/41", "author": "tom-reyes", "draft": false, "base": "main" },
            "requested": ["maya-chen"] } }
```

Rule `sr_9q2m` above matches. `maya-chen` is Maya's `github_login`, so `to` resolves to Maya. The
notification:

```json
{ "id": "ntf_b6w3k9p2r8d4", "kind": "review",
  "title": "tom-reyes asks you to review example/tidepool#41", "body": "feat: shareable album links",
  "source": { "type": "source", "source": { "id": "src_tp41", "name": "tidepool repo", "preset": "github" },
              "event": { "id": "4c1e8a52-8f0c-11ef-9a6b-1f2e3d4c5b6a", "kind": "github.pull_request.review_requested" },
              "via": "rule", "rule": { "id": "sr_9q2m", "name": "Review requested → requested reviewers" } },
  "about": { "pr": { "url": "https://github.com/example/tidepool/pull/41", "repo": "example/tidepool", "number": 41, "title": "feat: shareable album links" } },
  "to": { "requested_reviewers": true },
  "actions": [ { "kind": "hand_to_firstmate", "label": "Hand to Firstmate" },
               { "kind": "open", "label": "Open PR", "href": "https://github.com/example/tidepool/pull/41" } ],
  "state": "open", "expiresAt": 1798267200000 }
```

Maya's Fleet thread:

```
┃ ◆ tidepool repo · GitHub · asks for your review                     2m
┃ tom-reyes asks you to review example/tidepool#41
┃ feat: shareable album links
┃ [ Hand to Firstmate ]  [ Open PR ]                            Dismiss
```

A `source` card has no Reply, because there is no member's ship to reply to. If Tom's own ship also
sent `ship.pr.raised` under a rule, Maya gets one card, with the other source in `alsoFrom`.

**B. A failed workflow, to whoever pushed.**

```json
{ "action": "completed",
  "workflow_run": { "name": "CI", "conclusion": "failure", "head_branch": "share-links",
                    "html_url": "https://github.com/example/tidepool/actions/runs/9182736450",
                    "actor": { "login": "tom-reyes" }, "pull_requests": [{ "number": 41 }] },
  "repository": { "full_name": "example/tidepool" }, "sender": { "login": "tom-reyes" } }
```

```json
{ "kind": "github.workflow_run.completed",
  "body": { "repo": "example/tidepool", "prs": [41],
            "run": { "name": "CI", "conclusion": "failure", "url": "https://github.com/example/tidepool/actions/runs/9182736450", "branch": "share-links", "actor": "tom-reyes" } } }
```

The rule `{ on: "github.workflow_run.completed", filter: { conclusion: ["failure"] }, as: "alert",
title: "{run.name} failed on {run.branch}", to: { actor: true }, else: { role: "admin" } }` resolves to
Tom:

```json
{ "kind": "alert", "title": "CI failed on share-links", "body": "example/tidepool#41",
  "source": { "type": "source", "source": { "id": "src_tp41", "name": "tidepool repo", "preset": "github" }, "event": { "id": "<delivery>", "kind": "github.workflow_run.completed" }, "via": "rule", "rule": { "id": "sr_c4f1", "name": "CI failed → whoever pushed" } },
  "about": { "pr": { "url": "https://github.com/example/tidepool/pull/41", "repo": "example/tidepool", "number": 41 } },
  "actions": [ { "kind": "hand_to_firstmate", "label": "Hand to Firstmate" },
               { "kind": "open", "label": "Open run", "href": "https://github.com/example/tidepool/actions/runs/9182736450" } ] }
```

PR 41 is one of Tom's own tasks' PRs, so Tom's Wheelhouse sets `yours` and also shows the card under
the task "Shareable album links":

```
┃ ▲ tidepool repo · GitHub · something failed                         now
┃ CI failed on share-links
┃ example/tidepool#41
┃ [ Hand to Firstmate ]  [ Open run ]                           Dismiss
```

**C. A release, for the whole fleet.**

```json
{ "action": "published",
  "release": { "tag_name": "v2.4.0", "name": "Tidepool 2.4", "html_url": "https://github.com/example/tidepool/releases/tag/v2.4.0", "author": { "login": "lena-ward" } },
  "repository": { "full_name": "example/tidepool" }, "sender": { "login": "lena-ward" } }
```

```json
{ "kind": "github.release.published",
  "body": { "repo": "example/tidepool", "release": { "tag": "v2.4.0", "name": "Tidepool 2.4", "url": "https://github.com/example/tidepool/releases/tag/v2.4.0", "author": "lena-ward" } } }
```

The default rule `{ as: "fyi", to: { fleet: true } }` gives every member except Lena (the actor) a card that has no Hand to Firstmate and expires in 3 days:

```
┃ ○ tidepool repo · GitHub · for your information                     1h
┃ Tidepool 2.4 (v2.4.0) released by lena-ward
┃ [ Open release ]                                              Dismiss
```

## Fleetyard

### The API

These are added to §6.14 of [protocol.md](protocol.md) when built, signed as `whc-fleets-v1`, for
fleet members with `fleet_chat`:

| Request | Answers |
|---|---|
| `POST /v1/fleets/<slug>/notifications` | `{ clientId, kind, to, title, body?, about?, actions?, source: { via, event?: { id, kind }, rule?: { id, name } }, re? }`. Sends one. Fleetyard sets `id`, `source.member`, `source.ship` (the signing ship), `source.type` and `expiresAt`. It finds `source.event.cursor` among this member's own ship events, and refuses an event id that isn't theirs (`404 not_found`). Answers `{ notification, recipients, replay }`; the same `clientId` again answers the first. `422 bad_recipients` with `problems` for people or a team not in the fleet, `422 looks_secret`, `429 limited`. |
| `GET /v1/fleets/<slug>/notifications?after=<seq>` | The person's notifications changed after `seq`, oldest change first: `{ schema: "fleetyard-notifications.v1", notifications: [<notification>], seq, more }`. Without `after`, it returns every one still open, then those changed in the last 3 days. |
| `GET /v1/fleets/<slug>/notifications/sent` | What the person sent lately, with, for each recipient, whether they handed it to their Firstmate (and nothing else about them). |
| `POST /v1/fleets/<slug>/notifications/<id>/state` | `{ state: "open" \| "dismissed" \| "handed_to_firstmate", task?: { id, title } }`, for the person's own copy. `409 expired`. |
| `POST /v1/fleets/<slug>/notifications/clear` | `{ upTo: <seq> }`. Dismisses the person's open notifications up to it. Answers `{ cleared }`. |

**Who may send what.** As for `…/comms/ships`: `source.via` `rule`, `default` or `passage` is sent by
Wheelhouse for its own Firstmate, only while its person has sending ship events switched on and the
fleet allows ships to send events (`events.send`, [events.md](events.md), "Limits, in layers").
`manual` and `slash` come from the person's own browser session. A cloud machine sends none. Each send
is audited as `fleet.notification.sent`, with its kind, its recipients' count and `via`, never its body.

**Limits.** A member sends at most 30 notifications an hour, and at most 5 an hour to `{ fleet: true }`.
Past either limit, Fleetyard answers `429 limited` and keeps nothing. Each send counts against the
ship's 120 fleet requests in 10 minutes. A person holds at most 500 open notifications per fleet; the
oldest `fyi` go first.

### Storage and retention

- `fleet_notifications`: one row for each send. It holds `id`, the fleet, `kind`, `title`, `body`,
  `source` (the member, the ship, the event id and cursor, `via` and the rule's id and name), `about`,
  `to` as sent, `actions`, `at`, `expires_at` and `re`.
- `fleet_notification_to`: one row for each recipient. It holds the notification, the person, `state`,
  `state_at`, `task`, and `seq` from one gateway-wide sequence, taken again on every change.
- The sweep marks an open notification `expired` when `expires_at` passes or its PR, question or task
  is done with (Fleetyard sees that in comms). It drops a notification once every recipient's copy has
  been dismissed, handed or expired for the fleet's comms retention ([design.md](design.md), "Fleet
  comms", "Retention"). It also drops all of one person's copies when they leave the fleet.
- A member's rules are never stored on Fleetyard; only a source's rules are. Bodies are never logged,
  and a webhook's body is never kept, only its normalised event.

### Delivery

- **Live.** A connector that says `notify` in `auth` (a new feature, so §6.15's comms version `1` is
  unchanged) and is told `notify` in `ready.features` asks `{"t":"notify.since","fleet","after":<seq>}`
  for each fleet in `comms.fleets`. It gets `notify.batch` pages, shaped as the `GET` answer, then
  `{"t":"notify.changed","fleet","notification":<notification>}` for each new notification or state
  change of the person's, in `seq` order. A dismissal on one device clears the card on every other.
- **Catching up.** After a reconnect, the connector asks again from the last `seq` it kept, exactly as
  comms does from its cursor.
- **Mobile.** Notifications are kept on Fleetyard, not on the computer, so a phone shows the same cards
  and states. In the first build, the phone gets them through Wheelhouse Cloud: it opens the person's
  Wheelhouse through the relay, in the installed app ([design.md](design.md), "Installed app"). The Fleet
  thread and its cards work at phone width: one column, actions wrapping below the text, each at least
  44 px tall, and the task rail a drawer. Later, Fleetyard's own fleet page lists them too. There, Hand
  to Firstmate is offered only while one of the person's computers is connected, and it reaches that
  ship as `notify.hand` on its socket.
- **The ship's bell** rings for a new `review`, `verdict`, `question`, `waiting` or `alert` as a new
  `AlertKind`, `fleet`. That gives a browser notification when no Wheelhouse tab is in front. `fyi` and
  `note` don't ring.

## In Wheelhouse

- **Where.** Notifications are cards in a **Fleet** thread, a row on the task rail under Health
  ("4 new · 3 for you · Maya, Tom, Jonas"), drawn as Health's Soundings cards are. They are not toasts.
  A notification with `about.yours` also shows under that task, on its rail row and in its focus view.
- **The card** shows where it came from by `source.type`: a member's face for `member`, their ship for
  `ship` (with the rule's name), the source's name for `source`. It also shows the kind's chip
  ("asks for your review", "is blocked on you"), the title, the body, the PR, and the actions.
  **Dismiss** is on every card. **Clear** is on the thread's bar, and **Show handled** brings the
  dismissed ones back, with Undo.
- **Sending.** Fleet → Alerts lists the person's rules and their defaults, with how often each fired,
  where they are switched off, edited or deleted. "Sent lately" comes from `…/notifications/sent`.

## Health findings in the same shape

Soundings' findings never leave the computer. Wheelhouse draws them with the same card and the same
states, made locally from what it already keeps (`SoundingsCard` and `SoundingsChat` in Wheelhouse's
`src/lib/soundings.ts`):

| Notification | From Soundings |
|---|---|
| `id` | `health:<card id>` |
| `kind` | `health` |
| `source` | `{ type: "local", ship: this computer, event: { id: <report id>, kind: "soundings.report" }, via: "rule" }` |
| `title`, `body` | `headline`; `title`, `cause` and `fix` of the report's first item, with `more` |
| `actions` | Ask Firstmate to look into it (`hand_to_firstmate`, its request id `askId(card)`), and Open Health (`/health?tab=findings`) |
| `state` | `dismissed` when the card's id is in `dismissed`, or it is older than `clearedAt`. `handed_to_firstmate` once its ask is sent. Otherwise `open`. |

The Health row and the Fleet row stay two rows, because Health is about this computer and Fleet is
about the fleet. Both use one card, one Dismiss and one Clear.

## Order of work

1. **Fleetyard.** Add the two tables, the five requests, `notify` on the socket, the built-in verdict
   rule, the sweep, and `ship.task.waiting` in `SHIP_EVENT_KINDS`. *Built.*
2. **Wheelhouse, receiving.** Add the Fleet thread and its card (Health's cards moved onto the same
   card), Hand to Firstmate, Dismiss and Clear, the `fleet` bell kind, and the mobile layout.
3. **Wheelhouse, sending by hand.** Add Tell the fleet and `/notify`.
4. **Rules.** Add Fleet → Alerts, rules from plain words, "Ask me first" cards, defaults, and the
   passage step.
5. **Sources.** Add the GitHub preset, normalised events on receipts, Settings' Event sources,
   Notification rules (the source's and the fleet's for its members' ships) and Routing preview, Send a
   sample event, and the same for `custom.*`. *Built on Fleetyard.* Then Fleetyard's own list for phones.
