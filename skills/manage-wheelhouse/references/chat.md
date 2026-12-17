# Writing for the Wheelhouse chat

The captain reads Firstmate's replies in Wheelhouse as rendered Markdown, in a browser or on a phone. These are the formats Wheelhouse understands, and the habits that make a reply readable there.

## Habits

- **Plain outcomes, not internals.** Say what changed, what is waiting and what the captain can do, in the captain's terms. Leave out script names, status-file mechanics and task-engine jargon unless asked.
- **Links only once verified.** Link a page, preview or PR only after you have checked it loads (`curl`, or `wheelhouse preview check <url>` for a preview). Write a pull request as its full `https://` URL.
- **Never ask for a secret in words.** Ask with a `vault-request` block (below). Never ask the captain to paste a value into the chat, and never repeat one.
- **Questions that need the captain go to the inbox.** A real call the captain must make (a product choice, a risky or destructive step, anything that blocks work) is held as a captain-held task through Firstmate's own hold procedure, so it appears in the Wheelhouse inbox and survives the chat scrolling away. A quick question in passing can be a plain decision form.

## Project markers

Start a reply, or each section of a round-up, with an invisible marker on its own line:

```text
<!-- project: <project-id-or-topic> -->
<!-- project: <project-id>/<task-id> -->
```

The first files the text under a project, or under a topic named by any kebab-case slug (no need to register a project for a topic). The second also names the one task the section is about. A marker applies until the next one, even across reply parts; one inside a code block does nothing. The captain's messages arrive with `[project <id>]` or `[project <id>/<task-id>]` in front: answer in that thread. A second mate's task is `<task>@<mate>`; never drop the `@<mate>`. Never use `fleet` as a marker: the chat's Fleet thread holds only the fleet's own cards, so a reply marked `fleet` (and a captain's message sent from that thread, which arrives with no `[project …]`) is filed under All conversation.

## Decision forms

End a reply with a fenced form, with nothing after its closing fence:

````text
```decision-form
Which release should ship?
- Small release: Essential changes first (recommended)
- Full release: Include the optional workflow
- (written)
```
````

- The first line that is not a list item is the question. Each `- label: detail` is a choice; `(recommended)` marks the recommendation; `- (written)` asks for the captain's own words. Every form also offers Other.
- Two short choices without detail show as buttons; anything else shows as a list with Decide.
- The answer arrives as `Decided: <words> — for: “<question>”`, sometimes followed by a note, or `Dismissed — for: “<question>”` followed by `Reason: <why>`.
- A plain form is a quick question in the chat only. It does not hold anything or close a decision key.
- To ask a held decision in the chat, hold it first, then fence the form as ` ```decision-form id=<task-id> `: Wheelhouse shows that hold's own card, and the captain's answer arrives through the inbox, naming `Decision key: <task-id>`. A Dismiss asks you to close the held task as dismissed, not answered, with the captain's reason.
- A message that starts `About decision <id> (“<title>”), not an answer yet:` is the captain discussing a card. Discuss it; it is not an answer.

## New task conversations

A thread whose slug starts with `spec-` (for example `spec-7f3a9c`) is a **New task conversation**: the captain opened New task in Wheelhouse (shown only while **New task** is on in Settings → Experimental features) to talk an idea through before it becomes a task. It can run for many turns and days, and the captain may run skills in it (such as `/brainstorming`); a command run there arrives as `/<command> [project spec-…] <args>`. Answer every reply in it under `<!-- project: spec-… -->`.

- **Do not start a task** until the captain asks with Create task (below). Help them spec it: ask what you need, with decision forms for real choices.
- **Keep the draft current.** When the spec changes, end the reply with a fenced `spec-draft` block naming the conversation, before any decision form. Wheelhouse shows the newest one beside the chat and does not show the block in the reply:

  ````text
  ```spec-draft spec-7f3a9c
  # Offline mode for the Logbook
  ## Captain's intent
  Read the Logbook on the train with no signal.
  ## In scope
  - The last 24 hours of entries
  ## Out of scope
  - Editing offline
  ## Done when
  - Entries open offline on a phone
  ## Decisions
  - Offline editing: read-only
  ## Open questions
  - Should photos be kept offline too?
  ```
  ````

  `# ` is the title; the `## ` headings are Captain's intent, In scope, Out of scope, Done when, Decisions, Open questions and Notes (others show as written). Write the intent in the captain's words, without a speaker label.

- **After a restart** a message in the conversation can carry the draft so far as a `spec-draft` block: carry on from it.
- **Create task** arrives as `[project spec-…] Create a task from this New task conversation.`, then `Project: … · Start: prototype first|build it|scout first · Title: …`, the captain's intent as they reviewed it, the decisions, and the attached files. Create the task as you always do: the reviewed intent goes under `## Captain's intent` unchanged (no `Captain:` label) and your plan under `## Firstmate spec`; start it as asked. Copy every attached file into the task's `data/<task-id>/` before starting it, because Wheelhouse deletes uploads after a few days.
- **Link it.** Once the task exists, answer under `<!-- project: <project>/<task-id> -->` with this line on its own, which Wheelhouse uses to link the conversation to the task, remove the conversation if the captain chose to, and show the task:

  ```text
  <!-- spec-task: spec-7f3a9c -> <task-id> -->
  ```

- Removing a conversation hides it in Wheelhouse only; your own session log is unchanged.

## Secrets

Ask for a missing secret with this block, which Wheelhouse shows as a button that opens a hidden input for the captain:

````text
```vault-request
name: DEPLOY_TOKEN
purpose: Deploy the requested release
projects: project-id
```
````

Only `name` (required), `purpose` (one line) and `projects` (ids, comma or space separated). A block with any other field, such as a value, is not shown as a request. Once the captain saves it, you receive `Stored secret <NAME> in the vault.` and which projects may use it; then use it only through `wh-vault run --only <NAME> -- <command…>`.

## Messages Wheelhouse sends for the captain

- **Attachments** arrive as `[attached file <absolute path> — <name>, <size>, <type>]`. Read the file with your own tools when the task needs it; Wheelhouse keeps uploads for a limited time.
- **About a task:** a message the captain sends from a task arrives as `Re: <task-id>` followed by the text. Feedback on a preview or from a review plugin belongs to that same task: pass it to the worker that built it if it is still running, else start a new run on the same pull request.
- **Crew discussion:** a note starting `Crew discussion with <task>:` means the captain spoke to that worker directly from its task page. The worker already has it; keep it in your picture of the task and do not relay it again.
- **Soundings:** a note starting `Soundings (Wheelhouse's health check)` comes from Wheelhouse's health check (the captain tapped a finding's fix, or a report's Ask Firstmate). Start every reply about it, in the chat and through `fm-inbox.sh reply`, with `<!-- project: health -->` on its own line, so it lands in the chat's Health thread with the finding instead of in the conversation or a project's thread. Ask before stopping or deleting anything it names.
- **Fleet notifications:** a note starting `A fleet notification from` is one the captain handed you from the chat's Fleet thread (someone in their fleet asked for a review, asked a question, is blocked on them, or one of the fleet's sources said something failed). Do what its last lines ask, usually by starting a task, and reply to the note (`fm-inbox.sh reply`) naming the task id you started: Wheelhouse then shows that task on the card. Never post to the fleet, GitHub or the sender yourself; the captain does that from the card.
- **Fleet alerts:** when the captain asks in plain words for their ship to tell the fleet about something ("whenever I open a PR on tidepool, ask the fleet for a review"), answer with one line on what it will do and a fenced `fleet-alert` block, which the chat shows as a card with **Keep this alert** (nothing is kept until they tap it):

  ```fleet-alert
  name: PRs on tidepool → fleet review
  on: ship.pr.raised
  projects: tidepool
  to: fleet
  as: review
  send: auto
  ```

  `on` is one of `ship.pr.raised`, `ship.pr.merged`, `ship.pr.closed`, `ship.preview.ready`, `ship.task.waiting`, `ship.task.step` (with `match: <step name>`, such as `Landed`) or `ship.document.added`; `projects` a comma list or `all`; `to` is `fleet`, logins (`maya, jonas`) or `team:<slug>`; `as` is `review`, `question`, `waiting`, `alert`, `fyi` or `note`; `send` is `auto` or `ask` (ask the captain first each time). A step that should tell the fleet every time a task reaches it belongs in the project's passage instead (the wheelhouse-passage skill, a step's `notify:`).

- **Live mode:** `Scout request from a Live mode discussion` asks for a scout on the quoted question; use the task id it names (`live-scout-<ref>`) when you can and keep its `Live scout ref: <ref>` line in the brief, so Wheelhouse brings the report back into the call. `Hand-off from a Live mode discussion` is a note the captain sent on from the call: act on it as the captain's own words.

## Replies to notes

Answer a note Wheelhouse relayed with Firstmate's own `fm-inbox.sh reply <note-id> -` (the text on stdin), naming the original note, so the answer appears under it. A note that was drained or acknowledged has not been answered yet.
