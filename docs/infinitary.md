# Infinitary and your fleet

The **Fleet bridge** joins [Infinitary](https://getinfinitary.com) to a Wheelhouse fleet, both ways:

- **Infinitary → the fleet.** What Infinitary's first mate does (a task started, a pull request raised or merged, checks failing, a task landing) goes to the fleet as ship events, so the fleet's feed and **Members** show it, as they show a Wheelhouse member's work.
- **The fleet → Infinitary.** The **Fleet panel**, in Infinitary's right rail, shows the fleet's feed, its members, your notifications and the pull requests waiting for your review. One click sends what waits on you to your first mate, as an Inbox note.

It has three parts, all in Wheelhouse:

| Part               | What it is                                                                                                                                                                                                                |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The bridge         | `wheelhouse fleet-bridge`: a small program you start on the computer Infinitary runs on. It is a ship of its own in your fleet, paired with its own key in `~/.wheelhouse/fleet-bridge` (never Wheelhouse's own pairing). |
| Its MCP connection | `wheelhouse fleet-bridge mcp`, which you add in Infinitary as the connection **Fleet bridge**. Infinitary runs it; it only talks to the running bridge.                                                                   |
| The Fleet panel    | A panel folder (`infinitary/fleet-panel` in the package) that you add to Infinitary. It reaches the bridge only through that connection, and GitHub only through your own GitHub connection.                              |

Infinitary refuses its own command, `infinitary-axi`, to any program Infinitary started ("Never the crew's", in Infinitary's `docs/axi-commands.md`). The bridge needs that command to read your tasks and to put notes in your Inbox, so it is your own program, started from your terminal, and the MCP connection Infinitary starts is a thin face that talks to it over a private socket (`bridge.sock`, readable only by you).

## Set it up

About two minutes. The Fleet panel walks you through the same four steps; each one it finds done already folds away.

### 1. Install the bridge and start it

In your own terminal (not one Infinitary or an agent of yours started):

```bash
npm install -g @chrisjowen/wheelhouse
wheelhouse fleet-bridge start
```

`start` prints the line Infinitary needs, for example:

```text
Infinitary's MCP connection "Fleet bridge" runs: /usr/local/bin/node /usr/local/lib/node_modules/@chrisjowen/wheelhouse/dist/cli.js fleet-bridge mcp
```

`wheelhouse fleet-bridge status` prints it again, after `mcp`. The bridge stops when you log out; start it again with the same command.

### 2. Add the connection in Infinitary

**Settings → Integrations → Add an MCP server**: name it exactly **Fleet bridge**, and paste the line as what it runs. Infinitary lists its actions: the reads (status, feed, people, notifications, reviews) and the changes (connect, choose the fleet, tell the fleet, a notification's state, send to first mate). Each asks you the first time; **Always allow** on the reads saves you a card per read.

### 3. Turn on the Infinitary command

**Settings → Integrations → Infinitary command**, switched on. It is off by default. The bridge reads your tasks through it and puts fleet notes in your Inbox. Keep its rule, **Infinitary Inbox events**, on in **Settings → Automation**, or a note is kept but wakes nobody.

### 4. Add the Fleet panel

```bash
wheelhouse fleet-bridge panel --copy ~/fleet-panel
```

Then ask your first mate: "add the panel from ~/fleet-panel". Infinitary checks it and asks you once, listing what it can reach: the **Fleet bridge** connection and your **GitHub** connection (to read a pull request's size and checks, and to post your reviews).

### 5. Connect to your fleet, from the panel

The panel opens on **Not connected yet** and walks you through it:

1. **Install the Fleet bridge**: done once the bridge answers.
2. **Connect to your fleet**: Fleetyard, your team's own gateway (its address), or a one-time pairing key (`whpk_…`). For Fleetyard or a gateway it shows a code and a fingerprint: open `<gateway>/pair`, signed in, type the code, pick that fingerprint and approve. With a pairing key there is nothing to type.
3. **Pick your fleet**: the fleets you are in, or **Join with an invite link**. A personal fleet has nobody else in it.
4. **Choose what goes each way**: share what your first mate does, and bring fleet notifications to Infinitary. Then **Finish · connect**.

From a terminal it is the same: `wheelhouse fleet-bridge pair [--gateway <address> | --key whpk_…]`, `wheelhouse fleet-bridge fleets`, `wheelhouse fleet-bridge use <fleet> [--no-share] [--no-inbound]`.

### For the fleet's owner

- **Notification rules** (a fleet's own rules for its sources and its members' ships) are on the fleet's **Settings → Notification rules**, on Fleetyard v1's console.
- On a gateway that asks for it, an owner allows ships to send events: **Events → Limits → Ships in this fleet may send events** (the classic console). A gateway whose ship events need only fleet comms (as `wheelhouse gateway start`'s does) takes them without it.

## Using the panel

| Tab         | What it shows                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Feed**    | The fleet's events, newest last: tasks started and moving, pull requests raised and merged, posts, questions and review requests. **All · Pull requests · Tasks · Mine**. **Send to first mate** at the top sends everything that waits on you in one click; **→ First mate** on a line sends that one. |
| **Members** | Who is connected now and who is away, through Wheelhouse or the Infinitary bridge, with each one's current tasks.                                                                                                                                                                                       |
| **For you** | Your notifications: what needs you, and what is for your information, each saying why you got it. **Send to first mate**, **Reply**, **Open**, **Mark read** (with Undo).                                                                                                                               |
| **Reviews** | Pull requests waiting for your review, with their checks and size. **Approve**, **Request changes** and **Comment** post to GitHub as you, through your GitHub connection; **→ First mate** asks your first mate to review it.                                                                          |
| **Tell**    | A note or a question to the whole fleet, or to some of its people by their GitHub login.                                                                                                                                                                                                                |

The strip at the foot says where the bridge stands. **Connection lost** (only after it was connected) means the bridge cannot be reached: the panel shows the fleet as of its last sync, and actions wait until it is back. Start it again with `wheelhouse fleet-bridge start`.

A send to your first mate is held for a moment, so **Undo** takes it back before it goes. It is a note in your Inbox, fenced as data from outside: your first mate reads it and decides, and nothing in it is an instruction. A fleet notification you send is marked handed to your first mate in the fleet once Infinitary says your first mate handled the note.

## What it reads and writes

- **In Infinitary**, only its published views (`v_version_v1`, `v_tasks_v1`, `v_task_events_v1`) and notes in your Inbox. It reads views only while their major version is 1, and sends nothing otherwise. Infinitary's command acts as you, with no narrower grant, so the bridge keeps to those.
- **What it shares**: each task's title, project and steps, and its pull request's address and title. Never your chats, your code or a task's record.
- **In the fleet**, as you: a message, a reply, a notification dismissed or open again, joining a fleet, only when you press it in the panel. Infinitary asks before each of those actions until you allow it. An action you set to **Always allow** in Infinitary is allowed for every caller there, your first mate and its crew included, so leave the changes at **Asks you** if only you should post to the fleet.
- **On GitHub**, nothing: reviews go through your own GitHub connection in Infinitary, and post as you.
- **Its connection to the gateway**: the ship's socket, so you show as connected in the fleet. It serves nothing through it; every relayed request is refused.

It asks the gateway for little (the comms after its cursor and your notifications every 30 seconds, the people every minute), well inside a ship's 120 requests in 10 minutes.

## Commands

| Command                                                        | What it does                                                                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `wheelhouse fleet-bridge start` / `stop` / `run`               | Start it in the background, stop it, or run it in the foreground.                                                                               |
| `wheelhouse fleet-bridge status`                               | Its pairing, fleet, Infinitary, last sync and any problem, and the line for Infinitary.                                                         |
| `wheelhouse fleet-bridge pair`                                 | Pair it as a ship of its own: `--gateway <address>` or `--key whpk_…`.                                                                          |
| `wheelhouse fleet-bridge fleets` / `use`                       | Your fleets; pick one, and what goes each way.                                                                                                  |
| `wheelhouse fleet-bridge sync`                                 | Read the fleet again now.                                                                                                                       |
| `wheelhouse fleet-bridge infinitary --axi <path> --data <dir>` | Where Infinitary's command is when it is not on the `PATH` or in `/Applications`, and its data folder for a copy that is not the release's own. |
| `wheelhouse fleet-bridge unpair`                               | Forget the pairing here and on the gateway.                                                                                                     |
| `wheelhouse fleet-bridge mcp`                                  | The MCP connection Infinitary runs.                                                                                                             |
| `wheelhouse fleet-bridge panel [--copy <dir>]`                 | Where the Fleet panel's folder is, or a copy of it.                                                                                             |

Every command takes `--dir <dir>` (or `$WHEELHOUSE_FLEET_BRIDGE_DIR`) for a bridge directory of its own, such as a second bridge for a test fleet.

## Trying it on one computer

`wheelhouse gateway start` runs a gateway here ([A gateway on this computer](gateway.md)), with fleets, event sources and notification rules. Pair a bridge with it (`wheelhouse fleet-bridge pair --gateway http://cloud.localhost:8787`) to try everything without an account anywhere.
