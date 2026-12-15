---
name: wheelhouse-preview
description: >-
  Show the captain work in Wheelhouse: serve a page, app, prototype or report as a preview, report it on a status line, keep it alive across relaunches, check it embeds, and use the review surface the captain chose. Use before showing the captain anything that runs or is visual, and before writing a brief for visual work or a scout report.
---

# Show the captain work in Wheelhouse

The captain reviews work inside Wheelhouse: a preview of a running page sits on its task, and loopback links in Firstmate's replies become preview boxes in the chat. Wheelhouse embeds only addresses on this computer (`http://127.0.0.1:<port>/…` or `localhost`).

## Serve it

- Give each preview a port of its own on 127.0.0.1, never Wheelhouse's port, and start it in the background so it outlives your command (for example `nohup <server> > <log> 2>&1 &`, saving its PID). A static report or page can be served with any small static server.
- Let Wheelhouse frame it. A server that sends `X-Frame-Options`, or a `Content-Security-Policy` whose `frame-ancestors` leaves out Wheelhouse's address, shows as "refused to connect" in the Preview tab. Remove the header, or add Wheelhouse's origin (`wheelhouse status` shows its address) to `frame-ancestors`.
- Check it before anyone is told: `curl -fsS <url>` shows it serves, and `wheelhouse preview check <url>` says whether Wheelhouse can embed it and, if not, why (exit 1 with the header that blocks it). Only then report or link it.

## Report a preview

- A worker reports it by appending its own status line, with the task's normal status writer and a real epoch:

  ```text
  note [at=<epoch>]: preview http://127.0.0.1:<port>/<path>
  ```

  Use the preview's own port and the deep link worth opening first. `wheelhouse preview check --task <id>` checks what a task reported.

- Firstmate links a preview in a reply as its plain loopback URL, outside code; the chat turns it into a preview box. Name the task id or its full pull request URL in the same reply so the box sits with that task.
- Report it again whenever its address changes.

## Keep it alive

- A preview stays up until the work merges or is closed, or the captain says the review is over.
- After any relaunch (a worker restarted, the computer slept, a crash), start it again on the same port, check it with `curl`, and append the note again.
- Stop only preview servers you started, by their saved PID; never stop Wheelhouse itself.

## Fleet changes to Wheelhouse

A preview of a change to Wheelhouse's Fleet pages (Comms, Overview, People, Firstmates & machines, Knowledge, Events) or Fleet's Remote control card runs against a gateway of its own, never the captain's Wheelhouse or fleetyard.io. From the Wheelhouse checkout, run `npm ci`, then `npm run preview:fleet`: it starts the open-source gateway on this computer with its demo teams, Knowledge and remotes, pairs a demo Wheelhouse with it, and serves that Wheelhouse with Fleet on at `http://127.0.0.1:4390/fleet` (report that, or the page the change is on). `node scripts/preview-fleet.mjs approve <url>` confirms a gateway page that asks for a passkey, such as a second mate's launch. Stop it with `npm run preview:fleet:stop` once the review is over. `docs/development.md` ("Previewing Fleet") has the ports and settings.

## Hosted dev environments

When Wheelhouse runs in a hosted environment (Codespaces, Gitpod, or one set with `wheelhouse open --preview-url <pattern>`), still report the loopback address: Wheelhouse opens it at the environment's own URL for that port.

## Review surface

Read this before showing the captain anything to review, and before writing a brief that says to use Lavish.

<!-- wheelhouse:review-surface -->

## Feedback from the fleet

On any live preview, the captain can use Review ▾ → **Request feedback from fleet** to ask fleet members to review it in Wheelhouse's own live review, relayed through the fleet's gateway (Fleet plugin on and this Mac paired). Their verdict comes back as a card in the Fleet thread, and the captain passes it to you. Starting it is the captain's call.

What the captain passes on is the live review's own feedback note, in the reviewer's name: it starts `Preview feedback for <task> (<title>), from <name> on <fleet>, in a live review relayed through the fleet (<url>):`, and its screenshots and session file are on this computer. Pass it to that task's worker, the same task, as you would the captain's own pack. A fleet member's approval (`Preview approved for <task> … by <name> on <fleet>`) is their verdict for the captain, not the captain's go for the pull request: pass any notes on and wait for the captain.
