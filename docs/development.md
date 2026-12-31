# Developing Wheelhouse

## Run from a clone

```bash
git clone https://github.com/chrisjowen/wheelhouse.git
cd wheelhouse
npm ci
npm run build
npm link          # puts your local `wheelhouse` on your PATH
```

To bring a clone up to date later, run `wheelhouse upgrade` (or use the header's update menu); see [Keeping Wheelhouse up to date](guide.md#keeping-wheelhouse-up-to-date) for how it behaves.

For live reloading while you work on the UI:

```bash
npm ci
WHEELHOUSE_FIRSTMATE_DIR=~/firstmate WHEELHOUSE_HOME=~/crew npm run dev
```

In development Wheelhouse starts (or shows) the Firstmate session the same way, on its first request.

To try the [setup wizard](guide.md#setting-up-firstmate) without touching your own setup, give it a home, config and state of its own, and dry-run the installs (they only say what they would run; cloning still clones, into the folder you pick):

```bash
export HOME=$(mktemp -d) WHEELHOUSE_SETUP_DRY_RUN=1
cd "$HOME" && wheelhouse open --port 0
```

`WHEELHOUSE_SETUP_REPOSITORY` clones another repository instead of Firstmate's (the tests clone a local one).

| Script                       | Does                                                                                                                                                                                                                                                                                          |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run build`              | Builds the web app (`build/`) and the CLIs (`dist/cli.js`, `dist/wh-vault.js`) and Soundings' probe (`dist/soundings-probe.js`)                                                                                                                                                               |
| `npm run build:gateway`      | Installs the gateway's own packages and builds it (`packages/gateway/dist`), for `wheelhouse gateway start` from a clone; `npm run build` leaves it out, and the published package's `prepack` runs both                                                                                      |
| `npm run check`              | Type-checks the app (svelte-check) and the CLI (tsc)                                                                                                                                                                                                                                          |
| `npm run lint`               | Prettier and ESLint                                                                                                                                                                                                                                                                           |
| `npm run format`             | Formats everything with Prettier                                                                                                                                                                                                                                                              |
| `npm test`                   | The fast unit tests, the same as `npm run test:unit`: run these while you work                                                                                                                                                                                                                |
| `npm run test:unit`          | Unit tests: adapter, store, messenger, security, collector, plugins, the Firstmate session and chat; `*.dom.test.ts` files mount components in a simulated browser (happy-dom). No real git history, tmux servers or child services                                                           |
| `npm run test:integration`   | `*.integration.test.ts` files, which build real git repositories, start real tmux or herdr servers or run child services (passages, upgrades, `wheelhouse plugin`, the diff readers), then the smoke test. Run them when a change touches what they cover; CI runs them on every pull request |
| `npm run test:smoke`         | Builds, then starts the CLI against a fake Firstmate home                                                                                                                                                                                                                                     |
| `npm run preview:fleet`      | Starts a local gateway and a demo Wheelhouse paired with it, for trying Fleet ([below](#previewing-fleet))                                                                                                                                                                                    |
| `npm run preview:fleet:stop` | Stops that preview and deletes its directory                                                                                                                                                                                                                                                  |

While fixing a failure, re-run the affected file first (`npx vitest run src/lib/server/store/store.test.ts`), then `npm test` once at the end. Vitest keeps transformed modules in `node_modules/.vitest-cache`, so a re-run is quicker than the first; `npx vitest --clearCache` empties it.

The herdr session backend's integration test (`src/lib/server/sessions/herdr.integration.test.ts`) runs only when herdr 0.7.4 or newer is installed (`herdr` on `PATH`), and is skipped otherwise, as it is in CI, which does not install herdr. It starts its own herdr server in a throwaway session, with `HOME` and the XDG directories pointed at a temporary directory, so it cannot see or reach your herdr sessions; it checks that before starting anything, and stops and deletes only its own session. To run it against a herdr session you already have instead, set `WHEELHOUSE_TEST_HERDR_SESSION=<name>`: it then never starts, stops or deletes a herdr server or session, and skips its restart check. `WHEELHOUSE_TEST_HERDR` names the herdr executable to use (default: `herdr` on `PATH`).

The code is laid out as the spec describes: `src/routes` (UI and API), `src/lib/components`, `src/lib/server/firstmate` (the script adapter and data-source rules), `src/lib/server/collector` (polling and SSE), `src/lib/bell.ts` and `src/lib/server/bell` (the ship's bell's alerts; `src/lib/client/bell.svelte.ts` rings them in the browser), `src/lib/server/store` (message request ids and receipts), `src/lib/server/issues` (the issue watcher: what Wheelhouse rings or sends on its own for newly seen GitHub issues), `src/lib/server/sessions` (the Firstmate session, its transcript and terminal), `src/lib/server/chatarchive` (the chat history: every Firstmate session's chat records, kept once each in Wheelhouse's state directory, read back a page at a time, searched and pruned to the retention set in Settings), `src/lib/server/setup` (the setup wizard: where Firstmate goes and the never-overwrite rule, reading Firstmate's bootstrap check, Claude Code, its sign-in terminal, the plugins step and the remembered Firstmate; `src/lib/setup.ts` holds its steps, shared with the page), `src/lib/server/material` (the agent skills Wheelhouse installs for Firstmate and its crew: the bundle and where each harness reads skills, the manifest of what was installed, the three-way sync that replaces only unchanged copies, managed blocks inside files Wheelhouse does not own such as the worker block in Firstmate's brief include, the session context the Firstmate session's start hook prints, Settings → Agent material, and the operations behind `wheelhouse skills`, whose commands are in `cli/skills.ts`), `src/lib/server/insights` (decisions made for you, where time went and the work-time estimate, Claude usage), `src/lib/server/soundings` (Soundings, the experimental health check: the probe that scans the computer in a low-priority process of its own (`probe.ts`, built to `dist/soundings-probe.js` from `probe-main.ts`), the readers of each tool's output (`parse.ts`, tested on saved output in `fixtures/`), secret masking, the rules, the AI report, Wheelhouse's own vitals and the service that runs them; `src/lib/soundings.ts` holds what the Health page shares, and `src/lib/client/beacon.ts` the pages' trouble reports, which reuse the live review recorder's capture in `src/lib/trouble.js`), `src/lib/server/monitor` (the Monitor at the top of the Health page, read-only: the readers of `ps`, tmux and Claude's session files in `parse.ts` and the pure snapshot in `snapshot.ts`, tested on saved output in `fixtures/` and the strict command-line masking in `redact.ts`, `collect.ts` for what it reads and `service.ts` for the short cache and the environment `ps` and `tmux` run with; `src/lib/monitor.ts` holds what the server and the page share, including the Join commands, and `src/lib/components/wh/monitor/` draws it), `src/lib/server/buildlog` (what a task's build looks like from the inside: the conversation, what each check found, the docs it read or changed), `src/lib/server/crewstructure` (how a task's crew worked inside it, for the Timeline's crew lanes: the Claude Code transcript adapter and the reader behind `/api/tasks/:id/crew-structure`; `src/lib/crewstructure.ts` holds the event shape and the fold, [crew-structure.md](crew-structure.md)), `src/lib/server/documents` (the Documents page: task records and prototypes read from the home's `data/` folders and backlog rows in `records.ts` and `backlog.ts`, the git library in `library.ts`, both served by `service.ts`; `src/lib/documents.ts` holds what the pages share, such as the mentions that become link chips, and `src/lib/docsearch.ts` the search box's `#tag` and `key:value` parser), `src/lib/server/files` (the Markdown files Firstmate names, read only from inside the allowed folders, for the reader at `/files`; `src/lib/docpath.ts` finds those paths in text and links them), `src/lib/chat` (how the transcript reads as a chat, including the lines that name attached files; `src/lib/server/uploads.ts` saves, serves and cleans up those files), `src/lib/voice` (dictation and its speech engine), `src/lib/server/upgrade` (checking and upgrading the clone or published npm package Wheelhouse runs from, switching the update source, checking installed plugins for updates, and the service behind the header's update menu and the Plugins page's install and update; `src/lib/updates.ts` holds what the pages and the server share), `cli/index.ts` (the Commander program, which `cli/main.ts` runs as `dist/cli.js`; `cli/supervise.ts` is the watcher that restarts the server when it dies or when `wheelhouse plugin` or `wheelhouse upgrade` asks it to, through `cli/running.ts`, or a page's upgrade or plugin change does, through `src/lib/server/restart.ts`, and restarts it from another install when a source switch leaves a handoff in `<config-dir>/update/next-install`; `wheelhouse upgrade` is in `cli/upgrade.ts`), and `cli/vault` (`wh-vault`: its commands, the backends behind the backend interface (the macOS Keychain, the Linux Secret Service through `secret-tool`, and the opt-in env file, picked in `select.ts`), output masking and the usage log; its tests never touch a real Keychain or keyring). The Vault page's changes, and the chat's Add a secret popup, are `src/lib/server/vault.ts` and `src/routes/api/vault`, which run the bundled `wh-vault` (their tests stub it with a script), drawn by `src/lib/components/wh/vault/` and `src/lib/components/firstmate/VaultAdd.svelte`; `src/lib/chat/vaultrequest.ts` reads the `vault-request` blocks Firstmate asks for a secret with. Plugins live in `src/lib/plugins` (the slot and block contract, panels, custom elements, host templates and address rewrites in `addresses.ts`, while `src/lib/hosted.ts` detects a hosted dev environment's preview URLs and `src/lib/client/addresses.svelte.ts` applies them before a plugin's rewrite, where pull requests open for review in `pullrequests.ts`, and each compiled-in plugin), `src/lib/server/hostroutes` (handing `*.localhost` requests to a plugin's host route, and the addresses on this computer Wheelhouse has shown) and `src/lib/server/plugins` (the registry and enablement, the marketplace that reads plugin registries in `marketplace.ts`, from the clones of them `registry-clones.ts` keeps, and for installed plugins the manifest, the startup loader and `wheelhouse plugin`, whose commands are in `cli/plugin.ts`); `packages/plugin-sdk` is the plugin SDK and `plugins/` holds the plugins bundled with Wheelhouse in the installed-plugin format (Project links, GitHub issues, Vault, Skills and Fleet), which the server loads at startup through the same loader.

## Previewing Fleet

Fleet's pages (Fleet itself, with its crew and Remote control card, and the dormant Second mates, Knowledge and Events) talk to the gateway the ship is paired with. To try them without pairing your own Wheelhouse with fleetyard.io, run a gateway of your own:

```bash
npm ci
npm run preview:fleet        # http://127.0.0.1:4390/fleet
npm run preview:fleet:stop   # stops it and deletes its directory
```

`scripts/preview-fleet.mjs` (with its Wheelhouse half in `tests/helpers/preview-fleet.ts`):

1. Builds the gateway in [`packages/gateway`](../packages/gateway), installing its own packages there first (`npm ci`) the first time and whenever its lockfile changes.
2. Starts it on `http://localhost:8811` with its demo (`WHC_DEMO`): Larkspur Market, a made-up company, with a Payments squad and a Data platform team whose Knowledge is already filed, reviews between their ships, remotes and cloud second mates on the gateway's local provisioner, which stands machines in on this computer. Its database is new each start. It listens on this computer only, since its demo signs anyone in with one click.
3. Makes a demo Firstmate home (the tests' fake Firstmate, its session lock held, so no session starts), and pairs that home's Wheelhouse with the gateway as the demo's Dev Kapoor, approving the pairing with a passkey the preview made for him, as you would on the gateway's pages.
4. Serves that Wheelhouse with `vite dev` on `127.0.0.1:4390`, and runs the connector `wheelhouse open` would, so the ship shows online. The gateway gives it Dev Kapoor's teams' knowledge (Payments squad, Data platform), which Fleet → Knowledge shows; the connector registers each team with the real `claude` in the preview's own `CLAUDE_CONFIG_DIR` (never yours), as the helper's own `knowledge-mcp` command, so `CLAUDE_CONFIG_DIR=<preview>/claude claude mcp list` there shows them connected.

Everything lives in one directory, `$TMPDIR/wheelhouse-preview-fleet-4390`: the gateway's database, the demo home, and the preview Wheelhouse's config, state, `HOME` and tmux server. The device key stays in a file there, never the Keychain, and nothing reads or changes your own Wheelhouse or its config. Every process it starts gets the preview's own `WHC_CONNECTOR_DIR` (`<dir>/whc-connector`), and its `ssh` reads only the preview's `~/.ssh/config`, so nothing reads or replaces this computer's Fleetyard pairing in `~/.config/whc-connector`; the script refuses to start if its connector directory would be that one. A second start while one runs only prints its addresses again.

The gateway asks for a passkey on its own pages, for example to approve opening the ship. The ready message has a **Your passkey** link: sign in there as Dev Kapoor and make a passkey in your browser (the gateway is on `localhost` because browsers make passkeys only for a domain name). Without a browser, `node scripts/preview-fleet.mjs approve <url>` confirms such a page with the preview's own passkey. Fleet → Firstmates & machines → New cloud machine launches a second mate for the fleet once an owner turns cloud machines on in the fleet's Permissions on the gateway; Fleet → Events shows the fleet's events when the gateway has a capture host (`WHC_HOOKS_HOST`). Fleet → Comms shows the demo fleet's comms, live, beside the same fleet on the gateway's own page (`/fleets/larkspur`). Reviews show as coming soon.

| Variable                              | Default                                   | Sets                                                                                                                                    |
| ------------------------------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `WHEELHOUSE_PREVIEW_PORT`             | `4390`                                    | The preview Wheelhouse's port (never 4310, your own Wheelhouse's)                                                                       |
| `WHEELHOUSE_PREVIEW_GATEWAY_PORT`     | `8811`                                    | The gateway's port                                                                                                                      |
| `WHEELHOUSE_PREVIEW_FLEET_DIR`        | `$TMPDIR/wheelhouse-preview-fleet-<port>` | Where the preview lives                                                                                                                 |
| `WHEELHOUSE_PREVIEW_FLEET_AS`         | `dev-kapoor`                              | The demo person the ship is paired as, such as `marcus-bell`, or `sam-rivera` (in no fleet yet)                                         |
| `WHEELHOUSE_PREVIEW_GATEWAY_SRC`      | none                                      | Another gateway checkout to run as it is, built once, instead of `packages/gateway`                                                     |
| `WHEELHOUSE_PREVIEW_GATEWAY_CONSOLE`  | none                                      | The gateway's console (`WHC_CONSOLE`): `v1` for Fleetyard v1, as dev.fleetyard.io runs, with the hand-off pages Fleet's crew opens      |
| `WHEELHOUSE_PREVIEW_FLEET_CREW`       | none                                      | A second demo person, such as `priya-nair`: a teammate's Wheelhouse beside yours, on the same gateway, for what goes between two people |
| `WHEELHOUSE_PREVIEW_CREW_PORT`        | the preview's port + 1                    | The teammate's Wheelhouse's port                                                                                                        |
| `WHEELHOUSE_PREVIEW_FEATURES`         | none                                      | Settings → Experimental switches each preview Wheelhouse starts with on, such as `reviewLoop`                                           |
| `WHEELHOUSE_PREVIEW_GATEWAY_SWITCHES` | none                                      | The gateway's feature switches turned on for everyone, such as `review_loop` (one the gateway doesn't have stays off)                   |

Two previews can run side by side with different ports. `node scripts/preview-fleet.mjs status` says what is running.

Each preview Wheelhouse gets an agent token of its own in `<its directory>/agent-token` (`WHEELHOUSE_DEV_AGENT_TOKEN`, which only `vite dev` reads), so a stand-in for its first mate can answer through the agent routes, as `wheelhouse fleet first-pass` would. To try the fleet review loop between two people:

```bash
WHEELHOUSE_PREVIEW_FLEET_CREW=priya-nair WHEELHOUSE_PREVIEW_FEATURES=reviewLoop \
  WHEELHOUSE_PREVIEW_GATEWAY_SWITCHES=review_loop npm run preview:fleet
```

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request and every push to `dev` and `main`, in three parallel jobs. One runs `npm ci`, `npm run check` and `npm run lint` (ESLint keeps its cache in `node_modules/.cache/eslint`, which CI restores between runs). One runs `npm run test:unit` and keeps Vitest’s transformed modules (`node_modules/.vitest-cache`). The third builds once: it packs the package into a temporary directory (its `prepack` step runs `npm run build` and `npm run build:gateway`, so a broken build fails CI), installs the tarball globally into a temporary prefix and runs `wheelhouse --help` and `wheelhouse --version`, so a package that builds but fails to start fails CI, then runs the integration and smoke tests against that same build. All three cache npm downloads between runs. The gateway's jobs (Gateway (sqlite), (postgres) and (pglite): its type-check, its own suite on each store and its passkey test in Chrome) run only when a change touches the gateway: `node scripts/gateway-changed.mjs` lists the paths that count (`packages/gateway/` and the few files that decide how its checks run), and the What changed job runs it against the pull request's base branch, or the commit before a push. Wheelhouse's own tests never run the gateway's suite.

## Releasing

Work lands on `dev`, the default branch, by squash pull request. `main` moves only by promotion or by a hotfix, and releases are tagged on `main`.

`.github/workflows/release.yml` publishes `@chrisjowen/wheelhouse` to npm in two ways, each once CI has passed on the commit (it does not re-run the tests; CI already type-checks, lints, tests and installs the packed tarball):

- **Every push to `dev`** publishes a pre-release of the next minor version, `0.42.0-next.<run>` when `package.json` says `0.41.0`, under the `next` dist-tag. Install it with `npm install -g @chrisjowen/wheelhouse@next`. Wheelhouse's own update check reads `latest` only, so an install that follows `next` updates by running that command again.
- **A `vX.Y.Z` tag** publishes that version. The tag must match the version in `package.json`. It goes to `latest`, or to `next` for a pre-release such as `1.2.0-beta.1`.

Both run `npm publish --provenance --access public`, and a version already on npm is skipped.

The package ships only `build/` (the web app), `dist/cli.js` (the CLI), `dist/wh-vault.js` (the vault helper), `dist/soundings-probe.js` (Soundings' scan), the bundled `plugins/`, the agent skills in `skills/`, the README and the licence, without source maps. `npm pack --dry-run` lists exactly what would be published.

`skills/manage-wheelhouse/references/operations.md` is generated: `npm run gen:operations` (`scripts/gen-operations.mjs`, from `cli/operations.ts`) writes every command's `--help` and every route under `src/routes` with who may call it. `prepack` runs it, so the package always carries its own version's reference, and the drift test (`cli/operations.test.ts`) fails when the committed copy differs from what it would write, including its version line. Run it after changing a command, a flag or a route, and after bumping the version.

To release a version:

1. Bump `version` in `package.json` (and `package-lock.json`, for example with `npm version 0.2.0 --no-git-tag-version`), run `npm run gen:operations`, and merge it into `dev` in a pull request.
2. Promote that commit to `main` with `scripts/promote.sh <sha>` (`--dry-run` shows what would go). It fast-forwards `main` to the exact `dev` commit once CI has passed on it, so `main` stays linear and shares `dev`'s history; without a commit it takes dev's newest one that has passed. It pushes with your own credentials. Promotion happens weekly, and whenever the captain says "ship it".
3. Tag that commit on `main` and push the tag (`git tag v0.2.0 && git push origin v0.2.0`).
4. Publish its GitHub release once the tag's Release run has put the version on npm: `gh release create v0.2.0 --verify-tag --title v0.2.0 --notes "<release notes>"`. The built-in **Released** step of a project's [passage](passages.md#released-and-on-npm) reads GitHub releases, not bare tags. Publishing the release does not start the workflow again.

**A hotfix** branches from `main` and goes into `main` by squash pull request, then is released from `main` as above. Afterwards merge `main` back into `dev` with a merge commit (a pull request from `main` into `dev`, merged with "Create a merge commit", never squashed), so `dev` contains `main` again and the next promotion is still a fast-forward. `scripts/promote.sh` refuses to promote until it has.

### One-time npm setup

The release workflow authenticates in one of two ways:

- **Trusted publishing (preferred).** On npmjs.com, open the package's settings, add a trusted publisher for GitHub Actions with owner `chrisjowen`, repository `wheelhouse` and workflow `release.yml` (no environment). The workflow then publishes through GitHub's OIDC token, with no secret to manage, and npm shows a provenance attestation for each version. At the time of writing npm only lets you add a trusted publisher to a package that already exists, so the very first version has to be published with the token below (or once by hand with `npm publish --access public`).
- **`NPM_TOKEN` secret (fallback).** Create an npm granular access token with read and write access to the package (to all of your packages, before the first publish) that may publish without a 2FA prompt, and add it to the repository as the Actions secret `NPM_TOKEN`. Once trusted publishing is set up, npm uses that instead and the secret can be deleted.

## Stack choice: SvelteKit 2

Wheelhouse uses SvelteKit 2 with Svelte 5, Vite 7, Tailwind 4 and shadcn-svelte. The UI prototype ran on SvelteKit 3 and needed workarounds for shadcn-svelte: `#lib` aliases, a crash on `extends: "$app/tsconfig"`, and patched component state attributes. SvelteKit 2 works with shadcn-svelte's standard `$lib` aliases and components as generated, so this build pins it. Moving to SvelteKit 3 is a later, separate change once shadcn-svelte supports it cleanly.
