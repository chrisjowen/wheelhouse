# Infinitary and your fleet

[Infinitary](https://getinfinitary.com) joins a Wheelhouse fleet through the fleet's **MCP server**, which Fleetyard (or your team's own gateway) runs. You add it in Infinitary once and sign in with your Fleetyard account. Then:

- **The Fleet panel**, in Infinitary's right rail, shows the fleet's feed, its members, your notifications and the pull requests waiting for your review. One click sends what waits on you to your first mate.
- **Your first mate hears the fleet.** An Automation rule on the connection wakes it when a fleet notification arrives, and one click in the panel hands it what waits on you.
- **The fleet hears your first mate.** It reports its own task milestones (a task started, a pull request raised or merged, checks failing) through the server's `report_ship_event`, so the fleet's feed and **Members** show your work as they show a Wheelhouse member's.

Nothing runs on your computer for any of that. The **Fleet bridge** (`wheelhouse fleet-bridge`) is optional: it shares every task step from Infinitary's own task history as it happens, without your first mate reporting it ([below](#optional-the-fleet-bridge)).

| Part                        | What it is                                                                                                                                                                           |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The fleet MCP server        | `https://fleetyard.io/v1/mcp`, or `<your gateway>/v1/mcp`. You add it in Infinitary as the connection **Fleetyard** and sign in there. You choose which of your fleets it may reach. |
| The Fleet panel             | A panel folder (`infinitary/fleet-panel` in the Wheelhouse package) that you add to Infinitary. It reaches the fleet only through that connection, and GitHub only through your own. |
| The Fleet bridge (optional) | `wheelhouse fleet-bridge`: a small program you start on the computer Infinitary runs on. It is a ship of its own in your fleet, with its own key in `~/.wheelhouse/fleet-bridge`.    |

## Set it up

About two minutes. The Fleet panel walks you through the same steps; each one it finds done already folds away.

### 1. Add the fleet's MCP server in Infinitary

**Settings → Integrations → Add an MCP server**:

- Name it exactly **Fleetyard** (the panel asks for it by that name).
- Its address: `https://fleetyard.io/v1/mcp` for Fleetyard, or `https://<your gateway>/v1/mcp` for your team's own gateway.
- **Connect** opens Fleetyard's sign-in in your browser. Sign in, pick the fleets Infinitary may reach (all of yours, or some), and allow it. Infinitary keeps the sign-in in its Secrets and renews it by itself.

Infinitary lists the server's actions: the reads (your fleets, the feed, the people, your notifications, the reviews waiting for you) and the changes (tell the fleet, a notification's state, send to your first mate, report a ship event). Each asks you the first time; **Always allow** on the reads saves you a card per read.

You can see and end the connection in **Fleetyard → Account**. Ending it there signs Infinitary out at once.

### 2. Add the Fleet panel

```bash
npx @chrisjowen/wheelhouse fleet-panel --copy ~/fleet-panel
```

(or `wheelhouse fleet-panel --copy ~/fleet-panel` with Wheelhouse installed). Then ask your first mate: "add the panel from ~/fleet-panel". Infinitary checks it and asks you once, listing what it can reach: the **Fleetyard** connection and your **GitHub** connection (to read a pull request's size and checks, and to post your reviews).

### 3. Pick your fleet, from the panel

The panel opens on **Not connected yet**. Once Fleetyard answers it lists the fleets you allowed: pick one. A personal fleet has nobody else in it.

### 4. Your first mate and the fleet

The panel's last step offers each of these; none is required.

- **Wake your first mate on fleet notifications.** In **Settings → Automation**, add a rule on the Fleetyard connection's **A resource changed**. Review asks, alerts and questions for you then reach your first mate at once. The panel's **Open Automation** goes there.
- **Have your first mate report its work.** **Ask my first mate** puts the words in your next message for you to send: report task milestones to your fleet with Fleetyard's `report_ship_event`, titles and links only. Your first mate remembers it like any instruction you give it.
- **Or share every task without asking**: the [Fleet bridge](#optional-the-fleet-bridge).

Then **Finish · connect**.

### For the fleet's owner

- **Notification rules** (a fleet's own rules for its sources and its members' ships) are on the fleet's **Settings → Notification rules**, on Fleetyard v1's console.
- On a gateway that asks for it, an owner allows ships to send events: **Events → Limits → Ships in this fleet may send events** (the classic console). A gateway whose ship events need only fleet comms (as `wheelhouse gateway start`'s does) takes them without it. A member's own reports through the MCP server follow the same rule.

## Using the panel

| Tab         | What it shows                                                                                                                                                                                                                                                                                           |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Feed**    | The fleet's events, newest last: tasks started and moving, pull requests raised and merged, posts, questions and review requests. **All · Pull requests · Tasks · Mine**. **Send to first mate** at the top sends everything that waits on you in one click; **→ First mate** on a line sends that one. |
| **Members** | Who is connected now and who is away, through Wheelhouse or Infinitary, with each one's current tasks.                                                                                                                                                                                                  |
| **For you** | Your notifications: what needs you, and what is for your information, each saying why you got it. **Send to first mate**, **Reply**, **Open**, **Mark read** (with Undo).                                                                                                                               |
| **Reviews** | Pull requests waiting for your review, with their checks and size. **Approve**, **Request changes** and **Comment** post to GitHub as you, through your GitHub connection; **→ First mate** asks your first mate to review it.                                                                          |
| **Tell**    | A note or a question to the whole fleet, or to some of its people by their GitHub login.                                                                                                                                                                                                                |

The strip at the foot says where Fleetyard stands. **Connection lost** (only after it was connected) means Fleetyard cannot be reached, or needs you to sign in again (its row in Settings → Integrations says so, with **Sign in again**). The panel shows the fleet as of its last read, and actions wait until it is back.

A send to your first mate is held for a moment, so **Undo** takes it back before it goes. Where the server offers a hand-over (`send_to_first_mate`), Fleetyard keeps it for you alone and the change wakes your first mate through your Automation rule. Otherwise the panel puts it in your next message to your first mate, naming each item and its link, for you to send. What reaches your first mate from the fleet is data from outside: it reads it and decides, and nothing in it is an instruction.

## What it reads and writes

- **In Infinitary**, nothing of its own: the panel draws what the Fleetyard connection answers, keeps its own few settings (the fleet you picked, what you sent), and writes nothing else.
- **In the fleet**, as you, and only what your sign-in allowed: a message, a reply, a notification marked read or open again, an item sent to your first mate, only when you press it in the panel; your first mate's own reports, when it makes them. Infinitary asks before each of those actions until you allow it. An action you set to **Always allow** in Infinitary is allowed for every caller there, your first mate and its crew included, so leave the changes you want to make yourself at **Asks you**.
- **What your first mate's reports share**: a task's title, project and steps, and its pull request's address and title. Never your chats, your code or a task's record.
- **On GitHub**, nothing through Fleetyard: reviews go through your own GitHub connection in Infinitary, and post as you.

## Optional: the Fleet bridge

Your first mate reports what it remembers to report. The Fleet bridge shares every step without asking it: it reads Infinitary's task history and sends each step to the fleet as a ship event, as it happens.

It is the one part that has to run on your computer. Infinitary's task history sits behind its own local door, which it opens only to your own programs: Infinitary refuses its command, `infinitary-axi`, to any program Infinitary started ("Never the crew's", in Infinitary's `docs/axi-commands.md`). So the bridge is your own program, started from your terminal, and it is a ship of its own in your fleet, paired with its own key (never Wheelhouse's own pairing).

In your own terminal (not one Infinitary or an agent of yours started):

```bash
npm install -g @chrisjowen/wheelhouse
wheelhouse fleet-bridge start
wheelhouse fleet-bridge pair                 # Fleetyard; or --gateway <address>, or --key whpk_…
wheelhouse fleet-bridge use <your fleet>
```

`pair` shows a code and a fingerprint: open `<gateway>/pair`, signed in, type the code, pick that fingerprint and approve. With a pairing key there is nothing to type. Then turn on **Settings → Integrations → Infinitary command** in Infinitary (it is off by default): the bridge reads your tasks through it. The bridge stops when you log out; start it again with the same command.

What it reads and sends:

- **In Infinitary**, only its published views (`v_version_v1`, `v_tasks_v1`, `v_task_events_v1`). It reads them only while their major version is 1, and sends nothing otherwise. Infinitary's command acts as you, with no narrower grant, so the bridge keeps to those reads.
- **To the fleet**: each task's title, project and steps, and its pull request's address and title, as ship events. Never your chats, your code or a task's record. Nothing else: it reads nothing from the fleet.
- **Its connection to the gateway**: the ship's socket, so you show as connected in the fleet. It serves nothing through it; every relayed request is refused.

If you run the bridge, your first mate need not report its work too; both together send each step twice, under two names.

## Commands

| Command                                                        | What it does                                                                                                                                    |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `wheelhouse fleet-panel [--copy <dir>]`                        | Where the Fleet panel's folder is, or a copy of it to add in Infinitary.                                                                        |
| `wheelhouse fleet-bridge start` / `stop` / `run`               | Start the bridge in the background, stop it, or run it in the foreground.                                                                       |
| `wheelhouse fleet-bridge status`                               | Its pairing, fleet, Infinitary, last share and any problem.                                                                                     |
| `wheelhouse fleet-bridge pair`                                 | Pair it as a ship of its own: `--gateway <address>` or `--key whpk_…`.                                                                          |
| `wheelhouse fleet-bridge fleets` / `use`                       | Your fleets; pick one, and whether to share (`--no-share` pauses it).                                                                           |
| `wheelhouse fleet-bridge sync`                                 | Share what is new in Infinitary now.                                                                                                            |
| `wheelhouse fleet-bridge infinitary --axi <path> --data <dir>` | Where Infinitary's command is when it is not on the `PATH` or in `/Applications`, and its data folder for a copy that is not the release's own. |
| `wheelhouse fleet-bridge unpair`                               | Forget the pairing here and on the gateway.                                                                                                     |

Every `fleet-bridge` command takes `--dir <dir>` (or `$WHEELHOUSE_FLEET_BRIDGE_DIR`) for a bridge directory of its own, such as a second bridge for a test fleet.

## Trying it on one computer

`wheelhouse gateway start` runs a gateway here ([A gateway on this computer](gateway.md)), with fleets, event sources, notification rules and the fleet MCP server. Add `http://cloud.localhost:8787/v1/mcp` in Infinitary as **Fleetyard** (plain http is allowed for a server on this computer), and pair a bridge with it if you like (`wheelhouse fleet-bridge pair --gateway http://cloud.localhost:8787`), to try everything without an account anywhere.
