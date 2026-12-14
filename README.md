<p align="center"><a href="https://wheelhouse.chrisjowen.net/">▶ Watch the intro video</a></p>

<img width="1774" height="887" alt="Wheelhouse: your bridge to Firstmate and the whole crew" src="https://github.com/user-attachments/assets/7448e391-c189-4861-ad45-3cb51ceca553" />

# Wheelhouse

**Run a crew of AI coding agents without living in their terminals.** ⚓

One calm page on your own machine to talk to [Firstmate](https://github.com/kunchenguid/firstmate), see what your crew is doing, and review real results.

## 🚀 Getting started

1. Install Wheelhouse:

   ```bash
   npm install -g @chrisjowen/wheelhouse
   ```

2. Open it:

   ```bash
   wheelhouse open
   ```

Fleet (remote access, remote second mates, your teams' knowledge for Firstmate and its crews, and events and reminders) is a plugin bundled with Wheelhouse, off by default while it is being built: turn it on in **Settings → Plugins → Fleet** and it is in the left menu; nothing in it reaches beyond this computer until you join a fleet and start remote access. See [Events](docs/events.md) and the [Gateway remote access guide](docs/guide.md#gateway-remote-access).

Wheelhouse opens in your browser at the local URL it prints. Without Firstmate yet, it opens a setup wizard: it gets [Firstmate](https://github.com/kunchenguid/firstmate) in one click (cloning it to `~/firstmate`, or to a new or empty folder you choose, or using the one you have), checks the tools Firstmate needs with Firstmate's own check and installs the safe ones on your say-so, all at once if you like, lets you choose the agent Firstmate runs in (Claude Code, Codex, Pi or Grok, with your subscription or, for Codex and Pi, an API key), installs it and lets you sign in to it on the page, runs Firstmate's own checks, suggests plugins, and starts Firstmate. It remembers where Firstmate is, so `wheelhouse open` finds it from any folder; run it again from **Settings → Setup**. Already have Firstmate? Run `wheelhouse open` inside it.

The arrow-up icon in the header says when a newer version is out and upgrades and restarts Wheelhouse on a click. **Settings → Update** chooses where updates come from: the published npm release (the default) or a clone from GitHub (see [Keeping Wheelhouse up to date](docs/guide.md#keeping-wheelhouse-up-to-date)).

![Wheelhouse: the bridge down the left, with the main sections and the second mates; On deck beside it with its gauges and the work under way; and the conversation with Firstmate on the right, a long plan set apart as a briefing](docs/screenshots/home.png)

<sub>Screenshots show a demo crew working on made-up projects.</sub>

## ✨ What you get

- 💬 **Talk to Firstmate like a teammate.** Chat, answer with buttons, mention tasks with `#`, run commands with `/`, or just dictate. A live preview shows as a card under the reply about it, and every open call as a card you answer right there, flagged on its task's card beside the chat.

  ![The Firstmate chat: a reply that a pull request is ready, with its live preview as a card underneath, showing the app and links to the pull request and a full-size view](docs/screenshots/chat-preview.png)

  ![A decision in the Firstmate chat: Firstmate's message, then the card asking which onboarding design should ship, with a written answer, a note and Discuss to talk it through](docs/screenshots/chat-decision.png)

- 🧭 **One bridge for every task.** Beside the chat, every task in play as a card with its passage as a bar and a flag for anything stuck or waiting on you. Select one to focus the conversation on it, with its Overview, Timeline, Live preview, Changes, Docs and Screenshots a click away; open a project for all its work.

  ![A project page: lumen's banner with what needs you, a row of tabs for its work, issues, links, secrets and passage, and the tasks waiting on your move](docs/screenshots/project.png)

- 🔔 **The ship's bell.** Rings for green PRs, questions, stuck workers and landed merges.

  ![The ship's bell: a question waiting and a pull request gone green, each with a one-click answer](docs/screenshots/bell.png)

- 🎙️ **Live mode.** Turn on **Live** in the Firstmate chat to talk a decision through out loud with a discussion crew member that knows the fleet, while Firstmate keeps the watch. Push to talk (hold Space for 2 seconds over the chat, or the talk button on a phone) or hands-free, with barge-in; diagrams, charts, task cards and pictures in the chat; a Captain's briefing for Firstmate at the end. Browser voices by default, ElevenLabs optional in **Settings → Voice** (key kept in the vault). [Live mode](docs/guide.md).
- 📲 **Install it as an app.** **Install Wheelhouse** in the menu (Chrome, Edge) or Add to Home Screen on a phone opens it in a window of its own that starts fast and says so when the computer is out of reach. It keeps only the app shell, never your work. [Installing Wheelhouse as an app](docs/guide.md#installing-wheelhouse-as-an-app).
- 🔔 **Events (part of Fleet).** **Fleet → Events** shows what came into your fleet and lets you choose where each source reaches you: your Firstmate, your morning brief, or not at all. Sources are set on Fleetyard. [Events guide](docs/events.md).

- 📜 **The conversation.** Every question a worker asked and how it was answered.

  ![The conversation between a worker and Firstmate: an instruction the worker has read, and the automated review's question with Firstmate's call on it](docs/screenshots/conversation.png)

- 🛠️ **Passage editor.** Add your own steps, like a local deploy after merge.

  ![The passage editor testing a new Deployed locally step on a landed task: where the task would be, and the local deploy's output](docs/screenshots/passage-editor.png)

- 🖥️ **Live preview.** Click around the real app and send feedback to the worker.

  ![A live preview full screen, with the preview helper beside it: the captain points at the expiry menu, the helper answers and suggests a line, and the feedback list waits to be sent to Firstmate](docs/screenshots/preview.png)

- 🤝 **Decided for you.** Every call Firstmate made on your behalf, with its reason.

  ![Decided for you: review questions Firstmate answered on your behalf, grouped by day, with each call and its reason](docs/screenshots/decisions.png)

- ⏱️ **Where time went & Headroom.** Spot the bottleneck and never run out of allowance.

  ![Where time went: each task's time split into building, review, CI and waiting on you](docs/screenshots/time.png)

  ![Headroom: Claude allowance left this session and this week, and each task's share of recent use](docs/screenshots/headroom.png)

- 📈 **Improvements.** Your harness gets better, only with your approval.

  ![Improvements: a harness review is due, proposals waiting for your call and the size of the harness](docs/screenshots/improvements.png)

- 🌙 **Day or night.** Warm paper by day, near-black navy after dark, gold for what needs you.

  ![Wheelhouse in dark mode: the same home page on near-black navy, with gold for what needs you](docs/screenshots/home-dark.png)

## 🔒 Yours, and only yours

- **Runs on your machine.** Wheelhouse serves only your own computer.
- **Firstmate stays in charge.** Close Wheelhouse and your crew keeps working.

## Details

### Requirements

Node.js 22 or newer, a Firstmate home, `tmux` (or herdr 0.7.4 or newer, with the [experimental herdr backend](docs/guide.md#running-the-session-in-herdr-experimental)), and your chosen coding tool on `PATH`. The setup wizard helps find or clone Firstmate, and installs, signs in and tests Claude Code, Codex, Pi or Grok (Grok’s own installer runs in your terminal); OpenCode signs in using its own terminal. Wheelhouse starts Firstmate, or finds the session already running.

### Codex, OpenCode, Pi and Grok

For an existing Firstmate checkout, select the primary harness at launch:

```sh
wheelhouse open --firstmate /path/to/firstmate --harness codex
wheelhouse open --firstmate /path/to/firstmate --harness opencode
wheelhouse open --firstmate /path/to/firstmate --harness pi
wheelhouse open --firstmate /path/to/firstmate --harness grok
```

Without a flag, an interactive first launch offers the installed tools, using `fzf` when available or a numbered prompt. Wheelhouse remembers your choice in its own configuration directory. The precedence is `--harness`, `WHEELHOUSE_HARNESS`, saved choice, then the picker. Noninteractive launches with no selection retain the Claude default. An explicit flag or environment selection also becomes the saved choice.

All five tools use the home page's ordinary chat and composer, with replies and tool activity in the same view. Wheelhouse preserves their native primary sessions and project extensions. Claude Code skips permission prompts by default; Codex bypasses command approvals, sandboxing and hook trust prompts. OpenCode starts with `--auto` to approve permission requests automatically, while explicit deny rules remain enforced. The terminal drawer remains optional for unsupported dialogs, model selection, custom question forms and sign-in. Native slash commands can be typed directly; autocomplete suggestions remain Claude-specific. `--no-skip-permissions` applies to Claude Code only.

Codex starts with `--dangerously-bypass-approvals-and-sandbox` and `--dangerously-bypass-hook-trust`, and adds a SessionStart observer alongside existing hooks. Its receipt identifies the exact session and launch; no newest-conversation guess is used. Recognized numbered dialogs become choice cards. OpenCode uses its TUI's authenticated loopback API for messages and explicit permission replies. Pi starts with `--approve` to trust project-local files for the run; its tools already run without built-in approval prompts or sandboxing. It adds an observer extension and follows the active session branch, excluding abandoned branches. Grok starts as Firstmate's own instructions start it (`grok --trust`), with a conversation id Wheelhouse chooses, so the chat reads exactly that conversation, or one the same Grok has opened since with `/new` or `/clear`; no hook or extension is added. Stopping a turn presses Ctrl+C, Grok's own cancel key, only while a turn is running, and never twice within the second in which Grok would take the second press as a request to quit. Codex, Pi and Grok display message segments when their tools persist them, rather than individual token deltas.

The adapters were checked against Codex 0.167.2's canonical events, OpenCode 1.19.5's native session API, Pi 1.5.2's v3 session files, and Grok 1.0.77's session update log. Older formats are not guaranteed. Claude headroom remains Claude-specific. The preview helper and feedback summaries run on Claude Code or on Grok, chosen apart from the agent Firstmate runs in (checked against Grok 1.0.77). See the [implementation plan and verification](docs/multi-harness-chat.md).

Firstmate's own support for these primary tools must be present in your checkout. Wheelhouse does not modify Firstmate to add support. A running primary is reused, including its original tool, after a Wheelhouse restart. Sessions launched by the earlier terminal-only integration need one restart to install their observer or private API binding. Exit the primary in its drawer, then start it again from Wheelhouse. To switch tools, exit the primary first and relaunch Wheelhouse with the new selection. Closing Wheelhouse leaves the primary running.

There is one primary per Firstmate home. Concurrent workers can use different harnesses through Firstmate's existing crew configuration; `--harness` chooses the primary only. Separate homes need separate Wheelhouse state directories, tmux sockets and ports.

### Privacy and safety

- Wheelhouse listens on `127.0.0.1` only by default and refuses requests from anywhere else; see [Running in a cloud IDE](docs/guide.md#running-in-a-cloud-ide-ona-codespaces) for the opt-in exceptions.
- Reaching Wheelhouse from Docker, a cloud workspace or another computer? A plugin such as [Localhost proxy](https://github.com/chrisjowen/localhost-proxy-wheelhouse) can open the crew's localhost previews and links through Wheelhouse's own port; see [Host routes and address rewrites](docs/plugins.md#host-routes-and-address-rewrites). In a hosted dev environment (Ona/Gitpod, GitHub Codespaces, or any host whose ports have URLs of their own, with `--preview-url`), Wheelhouse opens them at the environment's own URL for their port; see [Wheelhouse in a hosted dev environment](docs/guide.md#wheelhouse-in-a-hosted-dev-environment). In a cloud IDE that forwards only Wheelhouse's own port and frame-blocks the rest (Ona), Wheelhouse can listen on every interface, answer the forward's host and serve previews from its own address; see [Running in a cloud IDE](docs/guide.md#running-in-a-cloud-ide-ona-codespaces).
- Everything you type goes to Firstmate; Wheelhouse never stops, reconfigures or bypasses it.
- Dictation (Ctrl/⌘+Shift+Space, or hold Space for 2 seconds over the chat to talk and send) uses the browser's built-in speech recognition. The microphone is on only while you dictate; in Chrome and Edge your voice goes to the browser maker's speech service (Google, in Chrome). Wheelhouse never records or stores audio, and says so before first use.
- [Gateway remote access](docs/guide.md#gateway-remote-access) is on Fleet's Remote control card, behind the Fleet switch (with Fleet off, a started connection keeps running and `wheelhouse remote` manages it). Access stays off until you press **Start** in Fleet's **Remote control** card or explicitly register with `wheelhouse open --gateway <url>`; the machine dials out, keeps its key, and relays only to Wheelhouse and its previews.
- The Discord messaging integration has been removed. Existing files under `<config-dir>/gateway/` are left untouched (by default `~/.config/wheelhouse/gateway/`, or `$XDG_CONFIG_HOME/wheelhouse/gateway/` when set); existing `wheelhouse-gateway` Keychain items are also left untouched. Wheelhouse no longer reads or uses them.
- Anything Firstmate doesn't record is labelled as unknown, never guessed.

### How the agents run

- **Calls** are answered in the Firstmate chat, where each was asked: every call waiting on you shows there in full, with what it rests on, Firstmate's recommendation and its answers (the options as quick picks, **Other** for your own words, a note with any of them), and its task's card on the task rail carries its flag until you answer it.
- **Preview feedback** is talked through first: on a task's Live preview, a helper that sees only that preview (its page, screenshots, instructions and history) answers, asks and builds a feedback list you edit; **Send to Firstmate** sends the list as one message for the same task, and it shows in the chat.
- **Passage** checks that run a command stay off until you allow exactly those commands.
- **Shared reviews** (a bundled plugin, off until you turn it on) put a prototype or a worker's live app behind sign-in for several people to comment on the spot they mean; closing the review takes the link down and sends the comment threads the captain picks to Firstmate as one note for the task's worker, either as they are or tidied by the preview helper into points the captain edits and picks first (the comments stay in the review's bundle). Reviews start as local previews, and go live only on a review server you deploy and name in its settings; see [Shared review](plugins/shared-review/README.md).
- **Skills** (a bundled plugin, off until you turn it on) lists every skill your crew can reach, wherever each harness keeps it, lets you hold a skill back from a crew role, and shows which skills each task's worker and helpers used, step by step, from their Claude Code transcripts; see [Skills](plugins/skills/README.md).
- **Improvements** needs improve's Wheelhouse plugin: `wheelhouse plugin install chrisjowen/improve`.
- **Secrets** reach the crew by name with `wh-vault`, installed alongside `wheelhouse`: values stay in the macOS login Keychain (on Linux, the login keyring, or an env file you opt in to), and `wh-vault run -- <command>` gives one command its project's granted secrets. The **Vault** page shows names, grants and use, never a value, and is where you add secrets and choose which projects may use each; the key button under the Firstmate chat adds one too. Grants limit accidents and prompt injection, not a worker set on getting a secret.

### Learn more

- [Guide](docs/guide.md): every page in detail, the Firstmate session, options and security. It also documents the retired Discord messaging integration and where its untouched configuration remains.
- [Passage files](docs/passages.md): add steps such as **Deployed**, **Released** or a local deploy.
- [The vault](docs/vault.md): `wh-vault`, secrets by name for the crew, and what it does not protect.
- [Infinitary and your fleet](docs/infinitary.md): `wheelhouse fleet-bridge` joins Infinitary to a fleet both ways, with the Fleet panel in Infinitary's right rail.
- [A gateway on this computer](docs/gateway.md): `wheelhouse gateway start` runs the gateway Fleetyard runs (sign-in, pairing, the relay, fleets) here, with no account anywhere; its settings are in `gateway.yaml`.
- [Plugins](docs/plugins.md): the built-in and bundled plugins, how to write one, and how to install and update one from its own repository (`wheelhouse plugin install org/repo`, **Install plugin** on the Plugins page, or from a result in **Plugins** in the menu, after a review of what it is).
- [Plugin registries](docs/plugin-registry.md): the registry manifest the **Plugins** search reads, and how to run a registry of your own.
- [How Wheelhouse reads Firstmate](docs/architecture.md): its data sources, messaging and HTTP API.
- [Developing Wheelhouse](docs/development.md): running from a clone, tests and releases.
- [MVP spec](docs/spec.md).

## License

Wheelhouse is source-available under the [Functional Source License 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT). You may use, modify and self-host it for any purpose except offering it, or something substantially like it, as a competing commercial product or service. Each version also becomes MIT-licensed two years after it is released. Versions up to 0.58.0 were released under MIT and stay MIT.

The [plugin SDK](packages/plugin-sdk) and the bundled plugins stay MIT, so plugins you build on them carry no such restriction. [NOTICE](NOTICE) has the details.
