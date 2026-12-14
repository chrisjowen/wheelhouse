# A gateway on this computer

A gateway is what lets you reach a Wheelhouse from anywhere: you sign in on it with a passkey, it pairs your machines, and it relays your browser to the Wheelhouse running on them. [Fleetyard](https://fleetyard.io) runs one for you. Wheelhouse carries the same gateway (its code is [`packages/gateway`](../packages/gateway)), and `wheelhouse gateway start` runs it on this computer, with no account anywhere.

```sh
wheelhouse gateway start     # starts it in the background and saves it on Fleet → Remotes
wheelhouse gateway status    # whether it is up, its store, where its files are
wheelhouse gateway logs      # the end of its log (-n <lines>)
wheelhouse gateway stop      # stops the process start ran, and nothing else
```

`start` runs it at `http://cloud.localhost:8787`, on 127.0.0.1 only. Machines you open through it get addresses like `http://<label>.cloud.localhost:8787`, on the same site as the gateway. Chrome and Firefox resolve names under `localhost` to this computer themselves, and Wheelhouse does too. It saves the gateway on **Fleet → Remotes** as **This computer**; switch to it there and **Join** to pair, or pass `--use` to switch at once.

## First steps

1. `wheelhouse gateway start`. The first time, it prints an invite for the first account, which is the gateway's admin.
2. Open the invite. Make an account with an email and a password. The gateway sends no mail: the confirmation link is on its outbox page, `http://cloud.localhost:8787/dev/mail` (and in `wheelhouse gateway logs`). Open it, then make a passkey; it confirms everything you do to a machine. With `auth.passkeys: optional` (below), you can continue without one.
3. In Wheelhouse, **Fleet → Remotes**: switch to **This computer** and **Join** (or run `wheelhouse remote connect --gateway http://cloud.localhost:8787`). Type the code on the gateway's **Pair a machine** page, pick the fingerprint Wheelhouse shows, and approve with your passkey.
4. On the gateway's **Your machines**, **Open** the machine: its Wheelhouse opens at `http://<label>.cloud.localhost:8787`, through the relay.

More people sign up only with an invite, which an admin makes on the gateway's **Admin** page.

It is for trying remote access and fleets, and for developing them. From a phone or another computer you need an HTTPS address for it (passkeys and the relay's cookie require one), which is a deployment of your own: see the gateway's [deployment guide](../packages/gateway/docs/deploy.md).

## Settings: gateway.yaml

The gateway's settings are in `gateway.yaml` in the Wheelhouse config directory (`~/.config/wheelhouse`, or `$WHEELHOUSE_CONFIG_DIR`, or `--config-dir`). `start` writes it the first time, with every setting at its default and a comment saying what each does. After a change, run `wheelhouse gateway stop` and `wheelhouse gateway start`.

```yaml
port: 8787 # on 127.0.0.1; browsers reach it at http://cloud.localhost:<port>
store:
  kind: sqlite # sqlite, postgres or pglite
  # urlEnv: DATABASE_URL
auth:
  passkeys: required # required or optional
fleets:
  console: v1 # v1 or classic
  events: on # on or off
```

| Setting          | Default        | What it does                                                                                                        |
| ---------------- | -------------- | ------------------------------------------------------------------------------------------------------------------- |
| `port`           | `8787`         | The port it listens on, on 127.0.0.1 only.                                                                          |
| `store.kind`     | `sqlite`       | Where it keeps accounts, passkeys, pairings and fleets (below).                                                     |
| `store.urlEnv`   | `DATABASE_URL` | For `postgres`: the environment variable holding the connection URL. The URL itself is never read from the file.    |
| `auth.passkeys`  | `required`     | Whether what you do to a machine needs a passkey, or a recent sign-in does (below).                                 |
| `fleets.console` | `v1`           | `v1` is Fleetyard v1's console, where a fleet's notification rules and event sources are; `classic` the one before. |
| `fleets.events`  | `on`           | A capture host for the fleets' event sources (below); `off` takes no events.                                        |

### Stores

- **`sqlite`** (the default): one file in the gateway's directory, through the SQLite built into Node (Node 22.16 or later). Nothing to install.
- **`postgres`**: an existing PostgreSQL database, as Fleetyard uses. Its connection URL holds a password, so it comes from the environment variable `store.urlEnv` names, never from `gateway.yaml`. To keep it in [the vault](vault.md) instead of your shell: `wh-vault run --only DATABASE_URL -- wheelhouse gateway start`.
- **`pglite`**: PostgreSQL compiled to WebAssembly, in the gateway's own process. Wheelhouse does not install it (it is about 26 MB); install `@electric-sql/pglite` yourself to use it.

### Passkeys

By default (`auth.passkeys: required`) a passkey confirms everything you do to a machine: approving a computer, opening remote access, launching a machine, and the rest. Signing in alone doesn't.

With `auth.passkeys: optional`, signing in within the last 15 minutes, with an email and a password or a link the gateway mails, confirms them too, and an account can be made without a passkey (**Continue without a passkey**). Once your sign-in is older than that, the gateway asks you to **Sign in again**, then brings you back. Someone who has a passkey can still use it, and a computer they pair with it checks every session itself; a computer paired without one doesn't, so only the gateway's sign-in guards it.

This is weaker: anyone with a stolen sign-in session can approve computers and open remote access too. The gateway says so in its log when it starts, and on **Account** and **Admin**. A hosted machine and a second mate's launch still need a passkey, because the machine checks its owner's passkey itself. Fleetyard keeps passkeys required.

### Fleet events and notifications

With `fleets.events: on`, the gateway takes events at `http://hooks.cloud.localhost:<port>`, its capture host: a fleet's sources (GitHub, or a Custom signed source) post there, and the fleet's notification rules (**Fleets → the fleet → Settings → Notification rules**, on the `v1` console) turn them into notifications for its people. Each source's secret is sealed with a key the gateway makes the first time and keeps in its directory (`hooks-seal.key`). A fleet takes ships' own events only once an owner ticks **Ships in this fleet may send events** in its **Events → Limits**.

## Where things are

Everything the gateway keeps is in `~/.wheelhouse/gateway` (or `$WHEELHOUSE_GATEWAY_DIR`), readable only by you:

| File             | What it is                                                                   |
| ---------------- | ---------------------------------------------------------------------------- |
| `gateway.pid`    | The process `start` ran, so `status` and `stop` find it (and only it).       |
| `gateway.log`    | What it printed.                                                             |
| `data/`          | The store, for `sqlite` and `pglite`.                                        |
| `hooks-seal.key` | The key event sources' secrets are sealed with, while `fleets.events` is on. |

`start` gives the gateway its settings through its environment: self-hosted, listening on 127.0.0.1, email sign-in with mail kept on the outbox page, sign-up by invite, and the store, passkeys (`WHC_PASSKEYS`), console (`WHC_CONSOLE`) and capture host (`WHC_HOOKS_HOST`, `WHC_HOOKS_SEAL_KEY`) settings from `gateway.yaml`. A `DATABASE_URL` in your own environment is not passed on unless `store.urlEnv` names it.

## Licence

The gateway is part of Wheelhouse and shares its licence, [FSL-1.1-MIT](../LICENSE): use it, change it and run it for yourself or your company; don't offer it as a competing commercial service. Each version becomes MIT two years after its release.
