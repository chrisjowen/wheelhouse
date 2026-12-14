# `<fleet-comms>`: one view of a fleet's comms, for Fleetyard and Wheelhouse

A fleet's comms (design.md, "Fleet comms") look and behave the same on fleetyard.io and in Wheelhouse
because both draw them with one custom element, owned here:

| File | What |
|---|---|
| `static/fleet-comms.js` | The element, `<fleet-comms>`, and Fleetyard's own transport. One ES module, no framework, no build step, no imports. |
| `static/fleet-comms.css` | Its styles, all under `.fc`, drawn with the design tokens both apps define on `:root`. |

Fleetyard serves both at `/static/fleet-comms.js` and `/static/fleet-comms.css`. Its fleet page is drawn
on the server (`src/control/comms-page.ts`) and works without a script; the element takes it over and
draws the same markup (`test/fleet-comms-element.test.ts` holds the two to it).

## Vendoring it into Wheelhouse

Wheelhouse copies both files, unchanged, from a Fleetyard release, and records which:
`FLEET_COMMS_VERSION`, exported by the module, says which element it is. The Fleet plugin ships the
script as its `ui` bundle, with the stylesheet beside it, and renders the element with `render.element`
(the tag is `fleet-comms`, the Fleet plugin's `comms` element). The element links `fleet-comms.css` from
beside its own script (`import.meta.url`) unless the page already has a stylesheet of that name.

The styles use only these tokens, which Wheelhouse's `src/app.css` and Fleetyard's `static/app.css` both
define, in light and dark: `--background`, `--foreground`, `--card`, `--muted`, `--muted-foreground`,
`--border`, `--input`, `--ring`, `--danger`, `--nav`, `--gold`, `--teal`, `--working`, `--hair`,
`--radius`, `--font-sans`, `--font-title` and `--font-mono`. The element draws into its own light DOM, so
the host's tokens and fonts reach it.

## Using it

```js
import { FleetComms } from './fleet-comms.js'; // defines <fleet-comms> once
const el = document.createElement('fleet-comms');
el.transport = myTransport; // or el.data = { transport: myTransport }
host.append(el);
```

It starts when it is in the page and has a transport, and stops (closing its subscription) when it
leaves. Attributes:

- `data-topic` and `data-picked="true"`: the topic to open first, and whether a narrow screen shows it
  rather than the list.
- `sync-url`: keep `?topic=` in the address bar, with Back and Forward.
- `title-unread`: show the number of unread topics in the tab's title while it is in the background.
- `data-base` (Fleetyard only): the fleet's address, `/fleets/<slug>`. Without a transport set, the
  element then uses `fleetyardTransport` itself, with `data-me` and `data-start`.

It fires `fleet-comms:topic` (`detail.topic`) when the person opens a topic.

## The transport

Everything the element knows comes through its transport, so each host decides how it reaches the
gateway. Fleetyard's is `fleetyardTransport({ base, me })`: the session's JSON routes and the fleet's
live socket (design.md, "Live on Fleetyard"). Wheelhouse's goes through its own server: the signed
`/v1/fleets/<slug>/comms` API (protocol.md §6.14) and the connector's `comms` feature (§6.15), relayed to
the browser on its event stream.

| Member | What the element expects |
|---|---|
| `me` | The person's user id. |
| `snapshot()` | A promise of §6.14's snapshot: `{ fleet, cursor, people, topics, events }`. |
| `since(cursor)` | A promise of §6.14's catch-up: `{ events, cursor, more, snapshotRequired }`. The element asks it after a `stale` message, page by page. |
| `subscribe(from, fn)` | Starts live delivery from cursor `from` and returns a function that stops it. Calls `fn` with each message below. |
| `post({ topic?, text, answer?, clientId })` | Posts a message (no `topic`: the crew room), resolving to `{ event }` once the gateway has it; rejects with an `Error` whose message the composer shows. |
| `markRead(topic, cursor)` | How far the person has read a topic. |
| `headsDown(on)` | Turns Heads down on or off: `{ headsDown, people }`. |
| `askMate(topic)` *(optional)* | Asks the person's own first mate to review a PR topic (in Wheelhouse, its `…/comms/<topic>/ask` and a note to their Firstmate). Only Wheelhouse can: without it the button shows disabled, beside `askMateHint`. The button shows "Your first mate is on it" while the person's ask has no verdict, and "Ask my first mate again" once it has one. Each first mate's `review.verdict` is drawn as a card in the topic, and its latest answer as a pill on the PR. |
| `askMateHint` *(optional)* | Why asking isn't offered here. |
| `askQuestion({ title, text?, clientId })` *(optional)* | Asks the fleet a question (§6.14's `…/comms/questions`), resolving to `{ topic, event }`; the element opens the new question. Without it, the Questions list has no box to ask in. |
| `saveKnowledge(topic, answer)` *(optional)* | Saves a reply (`answer`, its cursor) in an open question to the fleet's knowledge (§6.14's `…/comms/<topic>/knowledge`), resolving to `{ event, state }`. The element offers *Save as knowledge* on a question's replies (those marked answers, and any not by whoever asked) to whoever asked, whoever wrote the reply, and the fleet's owners and admins, until the question is answered; without it, it offers none. A question's composer has an *Answer* box that posts with `answer: true`. |
| `hidePost(cursor)` *(optional)* | Hides a post from the whole fleet (§6.14's `…/comms/hide`), resolving to `{ event }`, the `post.hidden`. The element offers *Hide* on each message to the fleet's owners and admins, after a confirm; without it, it offers none. A hidden post (`hidden: true`, or once its `post.hidden` lands) is drawn as a line saying it was hidden, without its text. |
| `startHref` *(optional)* | The fleet's getting-started page, linked from the header. |

The messages `subscribe` passes to `fn`:

| Message | When |
|---|---|
| `{ t: 'event', event }`, `{ t: 'events', events }` | Events after the cursor, each once, in order. One of a topic the element hasn't heard of makes it read a fresh snapshot. |
| `{ t: 'snapshot', snapshot }` | Start again from this (a reconnect from a cursor too old). |
| `{ t: 'presence', people }` | Who is around, heads down or away now. |
| `{ t: 'read', topic, cursor }` | The person read further somewhere else. |
| `{ t: 'status', state, text }` | `live`, `retry` or `off`, with the words to show beside the fleet's name. |
| `{ t: 'stale' }` | The stream may have missed something: the element catches up with `since`. |

Every value from the fleet (names, titles, messages, PR details) is set as text, never as HTML; only
`` `code` `` in a message is kept as code.
