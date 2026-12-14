# Events

Events are things that happen elsewhere, such as a deploy finishing or a check failing, that a
fleet wants its ships to hear about. They come into the gateway at a fleet's capture address, from
the sources its owners and admins set up. The gateway checks each one before anything else.

The gateway takes events in, checks them, counts them and keeps a receipt for each. An accepted event
is cut down to a small normalised event, kept on its receipt, and its source's rules turn it into
notifications for the fleet's people ([notifications.md](notifications.md)); the rest of what it
carried is dropped. Custom (signed) and GitHub are the presets so far. Delivery to ships, and the Slack
and Microsoft Teams presets, come in later stages.

An event is a fact addressed to no one. How events become notifications addressed to people (rules,
routing, the GitHub preset worked through, and the cards in Wheelhouse) is in
[notifications.md](notifications.md).

## The capture host

The gateway takes events on a host of its own, `WHC_HOOKS_HOST`, such as `hooks.<GATEWAY host>`
([deploy.md](deploy.md#take-in-events)). It is never the control host, so the control plane's
cookies are never sent to it.

- It answers `POST` to a source's path and nothing else: `405` for any other method there, and
  `404` (as JSON) for any other path, the control plane's pages included.
- It sets no cookies and serves no HTML. Every answer is JSON with `cache-control: no-store`,
  `x-content-type-options: nosniff` and `content-security-policy: default-src 'none'`.
- WebSocket upgrades on it are refused.

Each fleet has one capture address, `<scheme>://<WHC_HOOKS_HOST>/f/<capture id>`. The capture id is
10 random base32 characters, made the first time someone opens the fleet's Events page. Each source
is a path under it, `/<preset>-<12 random base32 characters>`. The ids are hard to guess, but they
aren't the secret: the signature is.

## Sources

A source has a preset, a name, what it accepts, its limits, whether it is paused, and who set it up
and when (`event_sources`). Every source covers the whole fleet for now.

**GitHub** takes a repo's or an organisation's webhook, signed with `X-Hub-Signature-256`; how it is
checked, its kinds and its normalised events are in [notifications.md](notifications.md), "External
sources, with GitHub as the example".

**Custom (signed)** suits anything that can sign a POST: a deploy
script, a CI step, or a bot of your own. A delivery is a JSON body, such as
`{"kind":"deploy.finished","title":"Deployed checkout-service"}`, with these headers:

- `X-Fleetyard-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, t + "." + raw body)>`. Up to
  four `v1` values are checked, so a sender can sign with two secrets while it changes over.
- `X-Fleetyard-Event-Id: <id>`, optional. Up to 128 letters, digits, `.`, `_`, `:` or `-`.

The gateway reads only `kind`, made of dotted lower-case words, and files it under `custom.`. So
`deploy.finished` becomes `custom.deploy.finished`.

### Secrets

- The gateway makes each source's secret (`whsec_` and 32 random bytes) and shows it once, on the
  page that making the source opens. A reload doesn't show it again.
- It seals the secret with AES-256-GCM before storing it. The key is derived from
  `WHC_HOOKS_SEAL_KEY`, and each seal is bound to its source's id, so a sealed secret copied onto
  another source doesn't open.
- **Rotate** makes a new secret and shows it once. The previous one keeps verifying for 24 hours,
  so the sender can be updated without missing events. The sweep then drops it. Only one previous
  secret is kept: rotating again before those 24 hours pass drops it at once instead, so Rotate
  warns of that and asks to confirm it first.
- A secret never appears in a receipt, the audit trail, a log, the fleet document or any page
  other than that one.

### Who may add sources

A fleet's owners and admins add, change, rotate, pause, test and delete its sources and set its
limits. In a fleet of one, that is you. Members see the sources and their receipts read-only, with
the names of the people to ask for one. To anyone outside the fleet, its Events pages answer `404`.

Sources are set up on the gateway only. A ship's Wheelhouse will list them read-only.

## What happens to one delivery

```
POST <WHC_HOOKS_HOST>/f/<capture id>/<preset>-<id>
 1. route: unknown path → 404; paused, or events off for the fleet → 202, nothing kept
 2. body over the source's size limit (1 MiB at most) → 413, receipt too_large
 3. signature on the raw bytes, current or previous secret, constant-time → else 401, receipt bad_signature
 4. replay: t more than 5 minutes off, or this event id seen in 24 hours → 200, receipt replay
 5. kind: not one the source accepts → 202, receipt held_back
 6. limits: the source's rate, the fleet's day quota, the source's share of it → else 202, receipt limited
 7. → 202, receipt accepted
```

A verified sender is told the outcome, as `{"ok":true,"outcome":"accepted"}`. Only a bad
signature (`401`), an oversize body (`413`) and an unknown source (`404`) are errors. Senders such
as GitHub and Slack switch off, or retry hard, webhooks that keep failing, and "we got it and chose
not to use it" isn't a failure.

Each source records refusals (`bad_signature` and `too_large`) only up to its rate. A flood of bad
deliveries is still refused, but can't fill the receipts table.

**Send test**, on the source's Setup page, signs a delivery with the source's own secret and checks
it the same way. It writes a receipt with the outcome `test` and the kind `custom.test`. It doesn't
count against any limit, and does nothing else.

## Who events reach

A fleet's events are for the ships connected to it ([design.md](design.md), "Machines as grants"):
an organisation fleet's are the machines its people connected to it, and a personal fleet's are every
machine of its owner's. A machine removed from the fleet, or whose owner left it, is not one of them,
and its owner's other fleets' events are not affected. The fleet's Events page says how many there are.
Events don't reach ships yet; when they do, they will reach only these.

## Limits, in layers

Each layer can only narrow what the one before it allows.

1. **The plan** (`src/entitlements/plans.ts`). For `events`, a limit a plan leaves out is
   unlimited:

   | Plan | `sources` | `events_per_day` | `retention_days` | `queue_per_ship` |
   |---|---|---|---|---|
   | free | 3 | 1,000 | 3 | 1,000 |
   | team | 25 | 20,000 | 7 | 1,000 |
   | enterprise | 100 | 100,000 | 30 | 5,000 |
   | self_hosted | none | none | 7 | 1,000 |

   Beta has no events yet. `events.send` (ships sending `ship.task.landed`, `ship.waiting` and
   `ship.pr.checks`) is in team, enterprise and self_hosted.
2. **The operator's override**, which may go above the plan.
3. **The fleet's own settings**, on its Limits page. Owners and admins can lower `sources`,
   `events_per_day` and `retention_days`, and allow ships to send events. Ships send nothing
   until an owner or admin allows it.
4. **Each source**: the kinds it accepts, and its own limits. These are deliveries a minute (at most
   600, in bursts of up to 100), its share of the fleet's day (at most 50%), and its largest body
   (at most 1 MiB).

The day is a UTC day, and only `accepted` deliveries count against it. A gateway offers `events`
and `events.send` only when it has a capture host. Without one, both resolve to
`not_on_this_gateway`, and the Events pages and menu item aren't there.

## What the gateway keeps

- Each source, with its sealed secret, and the sealed previous secret for 24 hours after a
  rotation.
- A receipt for each delivery (`event_receipts`): when it came, the source, the sender's event id,
  the kind, the outcome, the body's size and how many ships it went to (none yet). A bad signature
  keeps no kind and no event id. Receipts are kept for the fleet's `retention_days` (its plan's,
  narrowed by the operator or the fleet itself). A suspended fleet, or one an operator has paused
  with an `off` override, is swept on that same schedule, not held onto indefinitely or dropped
  all at once for having none.
- On an accepted delivery's receipt, its small normalised event: named fields only, each cut short and
  dropped when it looks like a secret (a Custom delivery's `title`; a GitHub delivery's repo, PR, run or
  release, as [notifications.md](notifications.md) lists them), and what routing did with it: the rules
  that matched and who each notification reached. Kept as long as the receipt.
- Audit entries for sources made, changed, rotated, paused, resumed and deleted, and for the
  fleet's limits changing. They never hold a secret or anything an event carried.

The gateway never stores or logs a delivery's body, or any header value other than the event id: only
the normalised event cut from it.

## The pages

A fleet's sources are part of its **Permissions** (`/fleets/<fleet>/permissions`), which lists them with
a way to each source's pages below. Each person's feed, and where each source's events reach them (their
Firstmate, their morning brief, or not at all), are in Wheelhouse, under Fleet → Events, through
`/v1/fleets/<fleet>/events` ([protocol.md](protocol.md) §6.14). Fleetyard's menu has no Events of its own.

- **Events** (`/events/<fleet>`) has the capture address, the sources, the fleet's limits as meters,
  and what Fleetyard keeps. For each source it shows its preset, its scope, when it last had a
  delivery, and the last 24 hours' counts: accepted, held back (held back or limited) and refused.
  A source that fails signatures more often than it passes them is flagged. `/events` lists your
  fleets, or opens your only one.
- **Add a source** (`/events/<fleet>/new`) lists the presets, then the Custom (signed) setup:
  1. where it comes from;
  2. what it accepts;
  3. who gets it;
  4. connect.
- **A source** (`/events/<fleet>/s/<id>/…`) has four tabs:
  - **Setup**: the address, the masked secret with Rotate, how it is checked, Send a test, Pause and
    Delete;
  - **What it accepts**;
  - **Limits**;
  - **Receipts**.
- **Limits** (`/events/<fleet>/limits`) covers who may add sources, which presets are allowed, the
  quotas and retention, and whether ships may send events.

To look at all this locally, start the demo with a capture host as well
([teams.md](teams.md#the-demo), with `WHC_HOOKS_HOST=hooks.localhost` and a `WHC_HOOKS_SEAL_KEY`).
Larkspur Market's fleet then has events on, with three sources and a day of receipts.

## Ships sending events

A member's ship tells the rest of their fleet what its Firstmate is doing: a task dispatched, each step
of its passage, a PR raised, merged or closed, and a screenshot, document or preview it made. Wheelhouse
sends them only while it is connected to the gateway and its person has switched this on in its
settings. They land in the fleet's comms ([design.md](design.md), "Fleet comms"), so every Wheelhouse
in the fleet hears them live and catches up on them with the same cursor as the rest of comms
([protocol.md](protocol.md) §6.14, §6.15). Fleet → Members shows each member's current tasks from them.

This is the one list of kinds, for Fleetyard and Wheelhouse both (`SHIP_EVENT_KINDS` in
`src/comms/ship-events.ts`):

| Kind | When | What it carries besides the task |
|---|---|---|
| `ship.task.dispatched` | Firstmate dispatched a task | |
| `ship.task.step` | The task's passage moved to a step: Building, Validating, Pull request, Landed, or any custom step | `step`, and optionally `passage` |
| `ship.task.waiting` | The task is blocked on someone | `waiting`: `why` (at most 300 characters), and optionally `on`, a GitHub login |
| `ship.pr.raised` | The task raised a PR | `pr`: `url`, `repo`, `number`, `title` |
| `ship.pr.merged` | Its PR was merged | `pr`: `url`, `repo`, `number`, optionally `title` |
| `ship.pr.closed` | Its PR was closed without merging | the same |
| `ship.screenshot.added` | It added a screenshot | `item`: `name`, `type`, `url` |
| `ship.document.added` | It added a document | the same |
| `ship.preview.ready` | A preview is ready to look at | the same |

`ship.task.landed`, `ship.waiting` and `ship.pr.checks`, which `events.send` names, are not these: they
are for delivery to ships through the fleet's events, which isn't built yet. The fleet's rules turn any of
these into notifications ([notifications.md](notifications.md)); one no rule reads shows in Activity only.

### Sending them

`POST /v1/fleets/<slug>/comms/ships`, signed as every §6.14 request is, with up to 25 events:

```json
{ "events": [
  { "id": "fm-1797057578-pr", "kind": "ship.pr.raised", "at": 1797057578000,
    "task": { "id": "fy-ship-events", "title": "Emit ship events", "project": "wheelhouse-cloud" },
    "pr": { "url": "https://github.com/example/wheelhouse-cloud/pull/93", "repo": "example/wheelhouse-cloud", "number": 93, "title": "feat: ship events" } }
] }
```

Every event has:

- `id`: the ship's own id for it, 8 to 64 letters, digits, `-` or `_`. The same id again is a retry and
  lands once.
- `kind`: one of the kinds above.
- `at`: when it happened on the ship, in milliseconds. One more than 5 minutes ahead of the gateway's
  clock, or more than a day behind it, is taken as now.
- `task`: `id` (at most 128 characters), `title` (at most 200) and, optionally, `project` (at most 100).

and, by kind:

- `step`: the step's name, at most 40 characters, as the passage names it. `passage`, optionally: the
  whole passage's step names in order, at most 12, so a reader can draw the track.
- `pr`: `url` an http(s) address, `repo` as `owner/name` (kept lowercase), `number` a whole number.
  `title`, at most 200 characters, is required for `ship.pr.raised`.
- `item`: `name` (at most 200 characters), `type` (a media type such as `image/png`, `text/markdown` or
  `text/html`, at most 100) and `url`, an http(s) address. Only the link is sent, never the file. A
  link to the member's own computer (`localhost`, a `.localhost` name, `127.0.0.0/8` or `::1`) is kept
  with `local: true`: it opens only there, so others are shown it as on their computer.

Text that looks like a secret is refused. The answer says what became of each event, in order:

```json
{ "schema": "fleetyard-comms.v1", "accepted": 1,
  "events": [{ "id": "fm-1797057578-pr", "outcome": "accepted", "cursor": 4128 }] }
```

`outcome` is `accepted`, `replay` (sent already: `cursor` is the first), `refused` (with `error` and
`message`; nothing else in the batch is affected) or `limited`. A body that isn't a list of 1 to 25
events is `400`.

**Who may send.** A member's ship sends for its own person, to an organisation fleet it is connected to
(§6.11 `fleets`), where the person has fleet comms (`fleet_chat`); anything else is §6.14's `404` or
`403 not_entitled`. A cloud machine is a ship too, and may send its own. Wheelhouse sends nothing unless
its person switched it on, and only what its own Firstmate did.

**Limits.** Each request counts against the ship's 120 fleet requests in 10 minutes, so a ship batches
what happened in the last few seconds. Each ship may send 600 events in 10 minutes; past that, events
are `limited` and kept nowhere.

### What the fleet hears

Each lands as a comms `<event>` (§6.14) in the fleet's ships topic, from the member (`actor`, with
`mate: true`: their Firstmate sent it), at the ship's `at`, its body what was sent plus the ship:

```json
{ "cursor": 4128, "topic": "<the ships topic>", "kind": "ship.pr.raised", "at": 1797057578000,
  "actor": { "id": "<user>", "name": "Ada Lovelace", "login": "ada", "mate": true },
  "body": { "ship": { "id": "<machine>", "name": "ada-mbp" },
            "task": { "id": "fy-ship-events", "title": "Emit ship events", "project": "wheelhouse-cloud" },
            "pr": { "url": "https://github.com/example/wheelhouse-cloud/pull/93", "repo": "example/wheelhouse-cloud", "number": 93, "title": "feat: ship events" } } }
```

- **Live and catching up.** They come with the rest of comms: `GET …/comms?after=`, `comms.batch` and
  `comms.event`. A reader knows them by their `kind`, which starts `ship.`.
- **The snapshot** keeps them apart: the ships topic is not in `topics` and its events are not in
  `events`. `ships` is its latest 100 events, oldest first, so a reader that knows nothing of them
  still draws comms as before.
- **Members' current tasks.** `GET /v1/fleets/<slug>/people` gives each person `current`, for a
  member with fleet comms: their 10 latest tasks, latest activity first, each
  `{ task, ship, step, passage?, pr?, items, dispatchedAt, at }`. `step` is the latest step (or null),
  `pr` the latest PR raised with its `state`, `open`, `merged` or `closed`, and `items` the task's
  screenshots, documents and previews (`{ kind, name, type, url, local, at }`, the latest 10).
- **Kept** as crew-room messages are: for the fleet's comms retention, then swept.

## Rolling back

A gateway from before events never reads the new tables or the `organizations.hook_id` column, so
rolling back needs nothing. To remove them afterwards, run `EVENTS_DOWN` from `src/db.ts` by hand.
A gateway that has events adds them again when it starts, and each fleet gets a new capture id.
Senders then need the new address.
