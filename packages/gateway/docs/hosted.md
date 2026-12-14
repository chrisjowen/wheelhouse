# Hosted machines and second mates

The control plane can now also run machines for a user, not only reach their own. A **hosted
machine** is a VM we run with Firstmate, Wheelhouse and its agent on it. Its connector dials out
to the gateway exactly as a machine of your own does, so Open, the relay and the security model in
[design.md](design.md) are unchanged. Nothing listens for inbound connections on it. These screens
sit next to the existing ones, in Wheelhouse's own look:

| Page | What it does |
|---|---|
| `/machines` | Every machine: hosted ones (state, plan, this month's hours and cost, the mates on it) and your own. |
| `/start` | Where an account with no machine lands after signing in: two equal choices, launch a Firstmate in the cloud (`/launch`) or use your own computer (`/local`). See [First run](#first-run). |
| `/launch`, `/machines/new` | Moved to Wheelhouse: redirect to `/moved?from=cloud`. Launching or adding a cloud machine now happens in Wheelhouse's Fleet plugin ([design.md](design.md#fleets-from-wheelhouse)); `POST /hosted` (below) is unchanged for Wheelhouse to call. |
| `/local` | How to install Wheelhouse on your own computer, set it up there and pair it here. |
| `/hosted/new` | Redirects to `/moved?from=cloud`, as `/launch` does. |
| `/hosted/:id` | One machine: provisioning/connecting/reachable progress, Open, Stop, Start, the idle warning, its mates, size and plan, and Delete (type its name, then a passkey step-up). Stop is hidden while pairing or while the gateway already knows the drain guard would refuse it. Size changes only on the `local` provisioner: an EC2 instance keeps the type it was launched with, so on `aws` a machine changes size by being deleted and created again. |
| `/mates`, `/mates/new` | Moved to Wheelhouse: redirect to `/moved?from=mates`. Adding a second mate now happens there. |
| `/mates/launch/:id`, `/mates/:id/hand` | Approve a planned mate's launch with one passkey, hand it to its Firstmate, or retire it; still on Fleetyard since Wheelhouse only asks for the mate. See [gateway-contracts.md](gateway-contracts.md#new-mate-machine). |
| `/billing` | Running hours and cost per hosted machine this month. Display only: nothing is charged. |
| Admin → Hosted machines | Everyone's hosted machines. An admin's launch is an operator's (`Hosted.create` with `by: 'operator'`): it may make a machine for an account whose fleet has the machines only by invite, within that account's quotas; every other launch needs the owner's own entitlement, checked in `Hosted.create` whatever page or API asks. Creation remains admin-only for any account (size, name and agent; default auto-stop, in the configured region, with its own Firstmate). Stop and Delete actions are drain-guarded; Delete and first-boot fingerprint confirmation need a fresh passkey step-up. |

## The provisioner

`src/hosted/provisioner.ts` is Fleetyard's hosted-machine specialization of the generic
`TargetProvisioner` seam the gateway runtime defines (`docs/gateway-contracts.md`). The gateway
asks it to `create`, `start`, `stop` and `destroy` an instance and reads back the instance's
`state`, named as EC2 names them (`pending`, `running`, `stopping`, `stopped`, `shutting-down`,
`terminated`). A provisioner that can also hibernate says whether an instance can (`canHibernate`)
and does it (`hibernate`); `aws` can, `local` can't. It never learns more than that.

`WHC_PROVISIONER` picks one:

- unset: hosted machines are off, and the pages say hosted machines aren't available yet.
- `local`: `src/hosted/local.ts` stands machines in on this computer for development and tests.
  An instance walks EC2's states on a timer (about a tenth of the measured real times). When it
  runs, a real connector dials in to this gateway in front of a small page that names the machine,
  so Open goes through the relay just as it will for a real machine. Instances live only in the
  process: after a restart every machine comes back stopped.
- `aws`: `src/hosted/aws.ts` runs each machine as an EC2 instance from the golden image, through
  the tag-scoped provisioner role (see [AWS](#aws)).

A machine's connector has to become a device of its owner. The local stand-in does this by
calling `Hosted.linkDevice` with a device the gateway makes for its key. A real machine pairs
itself with a one-time **provisioning token** in its user data, described next.

## How a real machine pairs itself

```
 owner or admin ── Create ──▶ gateway ──RunInstances (provisioner role)──▶ EC2
                                │                                          │ boots the golden image
                                │◀── provider identity + device key ───── whc-connector
                                │── local fingerprint check ─────────────▶ admin
                                │◀── POST /v1/pair/provision (token) ───── whc-connector
                                │◀════ connector socket (outbound) ═══════ whc-connector ──▶ Wheelhouse :4310
 owner ── Machines ── Open ────▶│
```

1. The gateway records the machine and a **provisioning token**: 32 random bytes, stored only as
   its SHA-256, good once and for 60 minutes. It launches the VM from the golden image with user
   data that writes `{gateway, token, name, machineId, provider, pins}` to `/var/lib/whc-hosted/provision.json`
   (readable by the `captain` user only) and turns on `whc-connector.service`. `pins` are the
   owner's passkeys (their public keys); an account with none a machine can check can't launch one.
2. The connector makes and persists an Ed25519 device key, retrieves the AWS instance identity
   document and base64 RSA signature from IMDSv2, and presents both with proof of possession of the
   device key. The gateway checks the regional AWS signature and expected account, instance, image
   and region. With a valid provisioning token and device proof of possession, a verified AWS
   identity automatically trusts that device key and accepts the owner's pins.
3. If the provider proof is unavailable or unverifiable, the gateway stages the key in explicit
   fingerprint-fallback mode. An administrator checks the instance id and device-key fingerprint
   directly in AWS, then confirms that exact fingerprint with a fresh passkey step-up and the
   fallback checkbox. A changed key or expired token remains untrusted. Once trusted, the connector
   redeems its token, pins the owner's passkeys, saves its key and deletes the token file.
4. **Start** and **Stop** start and stop the VM. A stopped VM costs only its disk. Stop by hand is
   always a plain stop; only an idle stop hibernates (see [Stopping when idle](#stopping-when-idle)). **Delete**
   terminates it (its disk goes with it), then revokes its device and ends its sessions. Stop and
   Delete are refused while a reachable connector reports a mate with work in flight. When the
   connector is reachable and advertises `home-lifecycle`, they also need its activity report, no
   open worker endpoint, and a fresh signed target-side drain report covering pending replies and
   worktree commit/backup state; if any of these is missing, stale or unsafe, the gateway refuses
   the action. An unreachable or failed machine, or one whose connector lacks `home-lifecycle`,
   needs no drain receipt (`drainBlocker` and `requireDrained` in `src/hosted/hosted.ts`). A machine can't be stopped while it is unpaired and its token is still unused and good:
   the token lasts an hour and user data runs only at first boot, so one stopped then could never
   pair. If the token runs out before the machine pairs, the sweep stops its VM, so it no longer
   bills, and marks it *Failed* (*failed to pair*); its pages offer Delete: it can't be used, so
   delete it and create a new one.

A launch the provider refuses leaves the machine *Failed*. The pages say only that it could not be
created; what the provider said goes to the gateway's log.

## States

`src/hosted/hosted.ts` keeps each machine's record in step with its instance. `/hosted/status.json`
and a sweep every 2 seconds (every minute for running machines) refresh it.

```
provisioning ─▶ running ─▶ stopping ─▶ stopped ─▶ starting ─▶ running
                   └──────────────────────────────▶ deleting ─▶ deleted
```

A running machine is **reachable** once its connector is online; until then the pages say
*Connecting* and Open waits. The launch surface reports the durable progression *Provisioning* →
*Connecting* → *Reachable*; clients may resume events from their acknowledged cursor or request a
fresh snapshot. **Open** on a stopped machine wakes it: it asks for the passkey step-up
there and then (while someone is at the button), starts the instance and follows it on its page
until it is reachable again (about 30 s on EC2). A hosted machine trusts its owner's passkeys (it
checks each session itself, protocol.md §6.6), so it then shows *Ready* and needs one Open press:
browsers ask for a passkey only on a press. (A machine made before machines pinned passkeys opens
by itself, with no second prompt.) **Start** only starts it. A machine whose instance disappears shows as *Failed*.
EC2 may not list an instance for a few seconds after launching it, so an instance missing in the
first 10 minutes after its machine was created is taken as still appearing, not gone. Likewise, for a
minute after a start or stop EC2 may still report the state before it (a just-started instance as
stopped), so the machine stays *Waking* or *Stopping* until EC2 catches up.

## Stopping when idle

An auto-stop machine stops when nothing has used it for 4 hours. "Used" means any of:

- started, or kept running by hand;
- relay traffic to it: someone in its Wheelhouse;
- its connector reporting work with no one watching (protocol.md §4.3): a Firstmate task in flight
  (a status file in `~/firstmate/state` whose last line is `working` or `paused`), or its CPU at
  least 5% busy over the last minute (`IDLE_CPU` in `src/hosted/catalog.ts`).

The hosted connector runs with `--report-activity --firstmate /home/captain/firstmate`
(`whc-connector.service`); a machine whose connector doesn't report is judged on the first two
alone. The sweep keeps the time of the last report that showed work, so it still counts after the
gateway restarts. Its card warns 15 minutes before, with **Keep running**. An idle stop goes through
the same drain guard as **Stop** (see *How a real machine pairs itself*); a refused one is retried on the next sweep and
audited at most once an hour per machine. Always-on machines never stop on their own.

### Ephemeral machines

A machine launched from Wheelhouse for a fleet starts **ephemeral** unless its owner says otherwise, or
the fleet's cloud policy says new ones aren't (its Permissions page). An ephemeral machine is
**deleted** when it goes idle, instead of stopping or hibernating, after the same drain guard as
**Delete**; it costs nothing after. Its owner switches it per machine in Wheelhouse (Fleet → Firstmates
& machines), through protocol.md §6.14. Machines from before, and any launched without a fleet, are not
ephemeral. The audit says `hosted.ephemeral_deleted`, or `hosted.idle_delete_refused` (at most hourly)
while the drain guard holds it.

A fleet's own monthly cap, on its Permissions page, covers what was launched for it from Wheelhouse,
whoever's machines they are: past it, those machines stop as at a spend cap, and nobody launches another
for it until next month.

### Hibernating instead of stopping

An idle stop **hibernates** the machine when its instance can: EC2 writes its memory to its
encrypted root disk and stops it, and Start (or Open) resumes it where it left off, with Firstmate's
tmux session, its workers' processes and their worktrees as they were. Its card says *Hibernated*;
it is billed like a stopped machine (its disk only). EC2 reports a hibernated instance as `stopped`
too, so the record keeps `hibernated_at` (cleared once it runs again) and the audit says
`hosted.idle_hibernated` rather than `hosted.idle_stopped`. Nothing is lost to a hibernation, so it
needs no drain receipt; it still waits while a mate reports work in flight or a worker endpoint is
open, since a paused timer or socket can fail a job that resumes.

- **Launch.** `aws` launches every machine with an encrypted root. Where the instance type can
  hibernate (EC2's `HibernationSupported`, under 150 GiB of memory; every size's `t3` type can) it
  also sets `HibernationOptions.Configured` and makes the root the catalogue's disk plus the
  memory (small 44 GB, medium 76 GB, large 112 GB), because hibernation reserves room for the
  memory there. Hibernation can only be configured at launch.
- **Falling back to a plain stop.** An instance launched before this (or on a type that can't),
  or one EC2 refuses to hibernate, gets a plain stop instead, with its full drain guard. A
  hibernation the guest fails to resume boots afresh, as after a plain stop: the disk is kept,
  the processes are not.
- **The 60-day limit.** EC2 doesn't support keeping an instance hibernated for more than 60 days,
  so the sweep starts a machine hibernated for 50 (`HIBERNATE_REFRESH` in
  `src/hosted/hosted.ts`, audited `hosted.hibernation_refreshed`); it hibernates again once idle.
- **The image.** AWS's [hibernation prerequisites](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/hibernating-prerequisites.html)
  list Ubuntu up to 22.04, not the image's 24.04 ("support for other versions of Ubuntu ... is
  coming soon"). It works because Canonical ships the guest side for 24.04: the `ec2-hibinit-agent`
  package (1.0.0-0ubuntu16.24.04.1 in `noble-updates`), already in Canonical's 24.04 AMI and
  installed and checked by `install.sh`, makes a swap file the size of memory on each machine's first
  boot and points the kernel's resume at it. Canonical released and regression-tested that version
  for 24.04 on amd64 ([LP #2066999](https://bugs.launchpad.net/ubuntu/+source/ec2-hibinit-agent/+bug/2066999)).
  On a real machine from the current golden image the agent logs `Running: swapoff /swap-hibinit`,
  the success line AWS's troubleshooting guide names. AWS also recommends `nokaslr` for Ubuntu
  hibernation; the image keeps KASLR, so a resume that fails falls back to a fresh boot, as above.

## Metering and prices

Each machine meters its running time per calendar month (UTC), from when its instance runs to when
it stops. Prices are in `src/hosted/catalog.ts`. A machine's monthly price counts only for the part
of the month it exists, from when it is made to when it is deleted (or fails): one deleted after ten
minutes costs ten minutes' worth, and one there all month its whole price. An auto-stop machine's
extra hours past the included 200 count in full.

| Size | vCPU / memory / disk | Stop when idle | Always on |
|---|---|---|---|
| Small | 2 / 4 GB / 40 GB | $19 a month, 200 h, then $0.08/h | $49 a month |
| Medium | 4 / 8 GB / 60 GB | $59 a month, 200 h, then $0.25/h | $129 a month |
| Large | 8 / 16 GB / 80 GB | $119 a month, 200 h, then $0.50/h | $249 a month |

A gateway manages new instances in its configured AWS region. Displayed estimates refer to the gateway's built-in usage catalog.

### Gateway limits

The operator's circuit breaker caps every fleet's machines together, before any fleet's own plan,
overrides or quotas are looked at. Each setting is optional; unset is no limit.

| Setting | What it limits |
|---|---|
| `WHC_HOSTED_MAX_MACHINES` | Machines running or on their way up (provisioning, starting) at once, across all fleets. |
| `WHC_HOSTED_MONTHLY_BUDGET` | US dollars this month at the catalog's prices: every machine that still exists, plus those deleted this month, each for the part of the month it exists. |

At either limit, launching a machine and starting a stopped one (Start, Open on a stopped machine,
the machine API) are refused for everyone, operators included, with *Hosted machines are paused on
this gateway for now*. A launch is also refused when the month would pass the budget by its end: every
machine there now kept to the end of the month, plus the new one's price for the rest of it. Each refusal is audited as `hosted.gateway_limit`. Running machines keep running, and
the sweep still wakes a [long-hibernated](#hibernating-instead-of-stopping) machine so it does not
lose what it hibernated with. The admin page shows how close the gateway is to each limit, and
warns once hosted machines are paused. Raising a limit takes a restart with the new value.

The breaker counts before it launches rather than reserving a place, so launches that race may pass a
limit by the few that were in flight together.

### Monthly spend cap

Each fleet's hosted machines together have a monthly spend cap: the `monthly_spend` limit of the
hosted-machine features it holds (`cloud_firstmate`, `cloud_second_mates`; the lower of the two when
they differ), in US cents at the catalog's prices. It is checked after the gateway limits and the
fleet's other rules.

| Where it comes from | Value |
|---|---|
| The plan's ceiling (beta) | $500 |
| Where a beta fleet starts, until its own setting says otherwise | $25 |
| An operator override naming `monthly_spend` | Replaces the ceiling, above it too |
| The org's own setting (`org_features`) | Narrows it, up to the ceiling |

A fleet the operator has said anything about for a feature (an override: switched on, as for each
admin, or limits alone) starts at the ceiling rather than at $25. There is no cap on a gateway that
runs machines at no cost to itself (a `local` provisioner) or on the `self_hosted` plan, where the
operator caps spend with `WHC_HOSTED_MONTHLY_BUDGET`.

The month's spend counts every machine of the fleet that still exists, plus those deleted this month,
each at its size and plan's monthly price for the part of the month it exists (see
[Metering and prices](#metering-and-prices)), plus any extra hours. A machine made and deleted the
same day adds cents, not a month. The checks look ahead to the end of the month, counting every
machine the fleet has now as kept until then:

- **Launching** (and a mate's new machine): refused when its price for the rest of the month would
  take the fleet's month past the cap.
- **Growing** a machine, or **switching it to always on**: refused when the difference over the month
  would take it past the cap. Shrinking it, or switching back to auto-stop, always goes through.
- **Starting** a stopped machine (Start, Open on a stopped machine, the machine API): refused once the
  spend has passed the cap.

Each refusal is audited as `hosted.spend_limit`. Every minute the sweep adds up each fleet's month.
Once it reaches 80% of the cap, the fleet's billing contacts (its owners and Billing members) get a
notice: a `hosted.spend_warning` row in their Activity and a warning on Machines and Billing. Once it
passes the cap, they get `hosted.spend_capped` and every running machine of the fleet stops, audited
as `hosted.capped` with its stop reason `cap`. It hibernates where its instance can, even with work in
flight, since the cap is a hard stop; otherwise it is a plain stop, which waits for a clean drain
(`hosted.cap_stop_refused`, at most hourly) and is tried again each minute. Disks are kept. Each
notice goes out once a month (`spend_notices`). Billing shows the month against the cap. Machines
can start again next month, or once the cap goes up or the spend comes down (a machine shrunk or
switched back to auto-stop).

## First run

An account with no machine, hosted or its own, lands on `/start` after signing in (and after
accepting its invite), with two choices. While hosted machines are coming soon to it, its own
computer comes first and the cloud is marked *Coming soon*:

- **Launch in the cloud** (`/launch`, now Wheelhouse's Fleet plugin — see the page table above): size, then the agent Firstmate runs in, then who pays:

  | Agent | Ready | Coming soon |
  |---|---|---|
  | Claude Code | My Claude subscription | My Anthropic API key |
  | Codex | My ChatGPT subscription, My OpenAI API key | |
  | Pi | My ChatGPT subscription, My OpenAI API key, My Anthropic API key | My Claude subscription |
  | any | | Yours (we pay) |

  Every hosted machine gets setup answers: one made without a choice (an admin's create, an older
  request) is set up for Claude Code with a Claude subscription. Without answers the machine's
  Wheelhouse would run its normal local setup instead (Claude Code, and Firstmate started before
  anyone signed in).

  The choices are kept with the machine (`agent`, `auth`, `provider`) and handed to it at creation
  as Wheelhouse's **setup answers** (`src/hosted/agents.ts`): the user data writes
  `/home/captain/.config/wheelhouse/setup-answers.json`
  (`{"schema":"wheelhouse-setup-answers.v1","agent":…,"auth":…,"provider":…,"fleetyardUrl":…}`;
  `fleetyardUrl` is this gateway's address, for the machine's Wheelhouse to link back to), removes the fixed
  agent an older image set, and restarts Wheelhouse, which then runs Firstmate in that agent and
  opens its setup wizard as the cloud setup, pre-filled, at the agent's sign-in. No key or token is
  ever asked for or kept here: an API key is typed into the machine's own wizard, which keeps it in
  the machine's vault. The first open of such a machine goes to its `/setup`: the machine's page,
  which launching leads to, shows *Ready* and *Open setup* as soon as it is up, and one press signs
  the session with the passkey. After that, Open goes to its home page.

  A second mate's machine (`crew: room`, launched only through a mate launch; see
  [gateway-contracts.md](gateway-contracts.md#new-mate-machine)) also gets these in its user data, once
  its connector has started:
  * a link from Firstmate's `fm-remote-entrypoint.sh` to `/usr/local/bin`, on sshd's non-interactive `PATH`;
  * Herdr in `captain`'s `~/.local/bin`, from Firstmate's own pinned, checksum-verified
    `fm-install-herdr.sh`;
  * `fm-remote-ready.service`, a oneshot that runs Firstmate's `fm-remote-doctor.sh --fix --automatic`
    as `captain` at every boot. A room auto-stops when idle and wakes later, so this runs each time it
    comes back. It leaves the Firstmate remote job worker and the `fm-remote` Herdr server running
    (`KillMode=process`).

  Asked to repair a Linux host over SSH, that doctor starts those processes as children of the SSH
  session, and the session then never closes; doing the repair on the machine itself avoids that.

  Its parent Firstmate then seeds the mate's home there over SSH. If either step fails, the machine is
  still usable, and the parent's remote readiness check names what is missing.
- **Use my own computer** (`/local`): `npm i -g @chrisjowen/wheelhouse`, `wheelhouse open` and its
  own setup wizard (the normal one: no setup answers on your own computer), then **Remotes** (or
  `wheelhouse remote connect --gateway <this gateway>`) and the code on `/pair`.

Once an account has a machine, `/` opens Machines.

## GitHub on the machine

Signing in to the gateway is with GitHub ([design.md](design.md), "Accounts and sign-in"), and a
token from it is also the user's GitHub credentials on every hosted machine of theirs, so the
crew can clone, push and open pull requests without anyone running `gh auth login` there. Setup's
tool list then shows `gh` signed in from the first open.

- **Scopes**: `repo` (clone and push private repositories, open pull requests and issues),
  `read:org` (`gh auth login` refuses a token without it) and `workflow` (GitHub refuses a push that
  changes `.github/workflows` without it), with sign-in's `user:email`. Nothing else: no `admin:*`,
  `delete_repo` or `user`.
- **Asked for at the first launch, not at sign-in**: a plain sign-in asks only for `user:email`,
  so someone who never launches a machine never grants repository access. Launching a machine with
  no token a machine can use (`/hosted`) goes by GitHub once on the way to its page, with
  `?for=machines`, and GitHub asks the user to allow the scopes that adds. Only a token GitHub
  granted all three is kept; a plain sign-in's token reads the verified emails, then is revoked,
  and the token kept from before stays on the user's machines. Tokens kept before this (every
  sign-in used to ask for all of them) keep working.
- **Delivery**: never in user data, instance tags or logs. When a hosted machine's connector comes
  online (it was just made, or it woke), the gateway sends the token over that connector's
  authenticated link (`github.token`, protocol.md §6.7), and again to each running machine when its
  owner signs in with a new one. The connector, run as `captain`, gives it to
  `gh auth login --with-token` on standard input (plain-text storage, `~/.config/gh/hosts.yml`, mode
  0600: a headless server has no keyring), runs `gh auth setup-git` so git uses it for github.com,
  and sets git's `user.name` and `user.email` (the account's `…@users.noreply.github.com`) only
  where none is set. A machine's page shows whether it is signed in; one that couldn't take the token
  is tried again every 2 minutes.
- **Only hosted machines.** The connector takes credentials only when it paired with a provisioning
  token (`provisioned` in its state.json), and says so in `auth` (`features: ["github"]`). A machine
  of your own, paired with a code, never does: it keeps the GitHub sign-in you gave it.
- **Storage on the gateway**: the latest token a machine can use, per user, in `users.github_token`, sealed with
  AES-256-GCM under a key derived (HKDF-SHA256) from the OAuth App's client secret; a machine row
  keeps only a 16-hex-digit hash of the token it holds (`github_sent`). A new client secret leaves
  the old seals unreadable; each user's next sign-in for machines stores a new token.
- **Rotation**: every sign-in for machines gets a new token from GitHub. The gateway keeps the new one, revokes
  the one it replaced at GitHub, and hands the new one to the user's running machines; a stopped
  machine gets it when it wakes.
- **Revocation on delete**: deleting a hosted machine first has its connector run
  `gh auth logout` (when it is up), then deletes the VM with its disk. All of a user's machines
  share one token, and a stopped one still needs it when it wakes, so once the user has no other
  hosted machine the gateway revokes it at GitHub (`DELETE /applications/{client_id}/token`) and
  forgets it. The same happens when a machine is found terminated at the provider without being
  deleted here (say, in the AWS console). Launching a machine after that goes by GitHub for a new token on the way to its page
  (GitHub sends an app the user already authorized straight back); a machine left without one says
  so on its page, with a link to sign in again. Revoking the OAuth App in GitHub's
  settings, or the token being revoked, cuts every machine off at once; the next sign-in for machines hands out a
  new one.
- **What it means**: anyone using the machine (its crew, or anyone with its `captain` user's sudo)
  can act on GitHub as its owner, within those scopes, as with a `gh auth login` done by hand.

## Mates

A second mate is a Firstmate with its own home and charter that works for one of your Firstmates
and shows in its Wheelhouse; it has no Wheelhouse of its own. `/mates/new` takes the Firstmate it
works for, its name, charter and projects. It runs on its Firstmate's machine; a machine of its own
shows as *coming soon*, since a cloud machine only dials out and a mate elsewhere needs a link to
its Firstmate first.

The gateway keeps the plan and hands it to the Firstmate, which starts the mate itself:
`/mates/:id/hand` opens the Firstmate's machine (with the usual passkey) at its chat with the
request already typed in (`/?draft=…`: "Please set up a secondmate on this machine, working for
you", its name, charter and projects; a charter too long for a link is cut short there, and the
hand page shows the request in full), for you to read and send. Deleting a hosted machine, or
removing one of your own, retires the mates planned on it, or under its Firstmate.

Hosted machines don't count toward the limit of 10 paired machines of your own.

## Try it locally

```sh
# with a GitHub OAuth App whose callback is http://cloud.localhost:8787/auth/github/callback
WHC_GITHUB_CLIENT_ID=… WHC_GITHUB_CLIENT_SECRET=… npm run dev
# WHC_PROVISIONER=local; open http://cloud.localhost:8787, sign in with GitHub, then use the printed invite
```

Create a hosted machine, watch it set up, open it through the relay, stop it, wake it, plan a
second mate on it, and delete it. To add a machine of your own, run the reference connector
against the dev gateway (`npm run connector -- run --gateway http://cloud.localhost:8787 --app
http://127.0.0.1:4310`) and type its code on `/pair`.

To try a real VM in the dev account, see [Trying AWS locally](#trying-aws-locally).

## The VM

| | |
|---|---|
| Image | The golden image from `deploy/hosted/build-image.sh`: Ubuntu 24.04 amd64, Node 22, tmux, git, gh, Wheelhouse (the build's release; each start upgrades it to at least the version in the gateway upgrade manifest), the agents its setup offers (Claude Code, Codex and Pi, none signed in; `WHC_IMAGE_CLAUDE_CODE=0` leaves Claude Code out), every tool Firstmate's own bootstrap check asks for (treehouse, no-mistakes, gh-axi, chrome-devtools-axi with Google Chrome, tasks-axi, quota-axi, lavish-axi, with their agent hooks), Firstmate at `/home/captain/firstmate`, the reference connector at `/opt/whc-connector`. The image build fails if that check still wants a tool or does not run, so the setup's Tools step shows all ticks; only signing in to `gh` is left. Which agent Firstmate runs in is the machine's setup answers' choice. Claude Code already trusts the Firstmate home and the setup's sign-in folder. |
| Instance types | small `t3.medium` (2 vCPU, 4 GiB), medium `t3.xlarge` (4 vCPU, 16 GiB), large `t3.2xlarge` (8 vCPU, 32 GiB), each at least what the catalogue shows, with the catalogue's disk plus room for its memory, encrypted, launched able to hibernate (`INSTANCE_TYPES` and `rootVolume` in `src/hosted/aws.ts`; [Hibernating instead of stopping](#hibernating-instead-of-stopping)). x86 because the image is; Arm (t4g, c7g) is cheaper but needs an arm64 image and a check of node-pty on arm64 first. |
| Network | Default VPC, the shared security group `wh-hosted-machines` with **no inbound rules**. Outbound is open: the crew needs npm, GitHub and the model APIs. |
| The customer's machine | It is theirs: `captain` (the user Wheelhouse and Firstmate run as) has passwordless `sudo`, so the customer has root on it, and normal outbound internet for packages, npm, GitHub and the model APIs. Its npm global folder is its own (`~/.npm-global`), so Wheelhouse's one-click installs work without sudo. Wheelhouse itself is installed there (its only copy) and `wheelhouse.service` starts that copy, so upgrading it with `npm i -g` as `captain` takes effect on the next restart. The crew runs as `captain` too, so with that sudo it can read the connector's key and token as well as the customer can; file permissions no longer keep them from it. |
| Credentials on it | None of ours: no instance role, IMDSv2 only (hop limit 1), no SSH key (unless `WHC_HOSTED_SSH_KEY` names one for debugging). The provisioning token in user data is used up within seconds of the gateway being reachable. |
| Services | Before starting Wheelhouse, `wheelhouse.service` checks the gateway in its provisioning record for the expected connector artifact and Wheelhouse version. Downloads use the provisioned HTTPS origin or the npm registry and are checked against SHA-256 or the gateway's SHA-512 integrity; each request and install has a timeout. A failure is logged as `whc-hosted-upgrade: FAILED` and the installed version is still started. A newer Wheelhouse is not downgraded. Wheelhouse serves `127.0.0.1:4310` and starts Firstmate's tmux session; `whc-connector.service` dials in only once it answers (exit 3 = removed, exit 4 = never provisioned; neither restarts). |
| Signing in | The owner opens the machine and signs its agent in, in Wheelhouse's setup. Their agent tokens and keys stay on the VM's disk; the gateway never sees them. `gh` and git are already signed in with the owner's GitHub account ([GitHub on the machine](#github-on-the-machine)). |

## Who can reach a hosted machine

The aim: the gateway (that is, we, or anyone who takes over the gateway) can never reach a
customer's machine on its own. What the machine acts on has to carry its owner's signature, which
the machine checks itself.

- **Sessions.** A hosted machine pins its owner's passkeys from first boot (protocol.md §3.6) and
  serves only relay sessions one of them signed (§6.6): the gateway alone can't open its Wheelhouse,
  so it can't reach the terminal, the files or the chat, where an agent takes commands.
- **SSH.** A computer reaches the machine over SSH only once the owner approved it for that machine
  with a passkey the machine pinned, which signs the machine's whole list of computers allowed in;
  the machine checks that signature, and each
  dial carries the computer's own signature, which the machine checks too (§6.8). SSH itself runs
  end to end, so the gateway carries only ciphertext. On its own the gateway can only take a
  computer off the list, or refuse to relay.
- **Mates and setup.** A second mate is set up by handing its Firstmate the request in a session
  the owner signed (*Mates*); setup answers come only in the user data at creation.
- **What the gateway still hands the machine on its own.** The owner's GitHub token (*GitHub on the
  machine*): it gives the machine access to GitHub, not the gateway access to the machine.

**What this does not cover.**

- **Creating the machine.** The image, the user data and the passkeys pinned in it come from
  whoever runs the gateway and the cloud account. A machine is only as trustworthy as that first
  boot; from then on, what is above holds. Running the gateway yourself (self-hosting) removes
  that trust in us.
- **Pages the gateway serves.** The approval and Open pages, and the script that asks the passkey to
  sign, come from the gateway. A passkey prompt doesn't show what it signs, so a gateway serving a
  malicious page *at the moment the owner presses* could swap what gets signed. It can't do it
  without that press.
- **A session's contents.** A relay session is still encrypted only hop by hop: the gateway sees the
  bytes of a session the owner opened, and could inject into it (design.md, "Encryption"). End-to-end
  encryption of browser sessions is the next piece of work.
- **Changing pins** after a passkey is added: a hosted machine trusts a new passkey at once when a
  passkey it already trusts signs the new list itself and the list only adds to what it trusts
  (**Update trusted passkeys** on Machines; protocol.md §6.6, `pins-add`). That is nothing the signer
  couldn't already do, but, as for a mate list, a gateway serving a malicious page at the moment of
  the press could add a passkey of its own. Any other change (one that drops a passkey) waits for the
  owner to approve it on the machine itself (`whc-connector pins approve`).
- **The machine's device key, the first time.** `ssh-setup` checks the machine's SSH host keys
  against its device key's signature (protocol.md §6.8), but learns that device key from the gateway
  the first time it sets the machine up, and holds the machine to it from then on
  (`machineKeys` in `~/.config/whc-connector/state.json`). A gateway already compromised at that
  first `ssh-setup` could name a key of its own; it prints the key's fingerprint, which the machine's
  page on Machines shows too (also served by the gateway).

## AWS

The full control plane provisions Linux guests on EC2 in one AWS region. Create the role, account,
subnet and security group in your own AWS installation. The gateway assumes the role through the
AWS SDK credential chain. Give the calling identity only permission to assume that role and let
the role manage only the resources required for provisioning. Prefer workload identity or renewable
short-lived credentials.

- Give the guest subnet outbound access to the gateway over HTTPS/WSS. Use a security group
  with no inbound rules and the `wh-managed=true` tag.
- Review [the example policy](../deploy/hosted/aws/provisioner-policy.json) before use. Its ARN
  examples use `us-east-1`. Scope them to your chosen region, AMIs, subnet and security group,
  and restrict role trust to your gateway's deployment identity.
- For signing verification in regions other than `us-east-1`, mount the AWS public RSA PEM for
  the region into the gateway and supply the PEM to the image builder. Use the RSA certificate
  for the base64 signature from the AWS documentation.
  [EC2 instance identity certificates](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/regions-certs.html)
- Set the provider and role, region, AMI, subnet, security group and certificate path as described
  in [the installation guide](deploy.md#enable-ec2-provisioning). Keep the AWS region and account
  stable while the gateway manages existing instances.

## Building the image

Run the recipe with access to an operator-owned AWS account and build subnet. It prints the AMI ID
when the image is available.

```sh
AWS_PROFILE=gateway-image-builder AWS_REGION=us-east-1 \
  WHC_IMAGE_SUBNET=subnet-0123456789abcdef0 \
  WHC_FIRSTMATE_REPOSITORY=https://github.com/kunchenguid/firstmate \
  WHC_FIRSTMATE_REF=main \
  deploy/hosted/build-image.sh
```

Set `WHC_FIRSTMATE_REF` to your reviewed release tag when building a release image. The recipe
accepts `WHC_IMAGE_BASE_AMI` for a specific Ubuntu 24.04 amd64 image. It uses Canonical's current
public image for that release when the variable is absent. It builds the connector from this
checkout and installs a pinned Wheelhouse npm version. Supply `WHC_WHEELHOUSE_PACKAGE`,
`WHC_WHEELHOUSE_VERSION` and `WHC_WHEELHOUSE_REGISTRY` to change the release source.
`WHEELHOUSE_PACKAGE` accepts a local, previously reviewed npm archive for image building.
The package must expose the compatible `wheelhouse` command. Set `WHC_IMAGE_CLAUDE_CODE=0` to
leave Claude Code out. Codex and Pi remain installed and users sign in separately.

The recipe creates a temporary VM, key pair and security group limited to SSH from the builder's
IP. It checks the Wheelhouse service, Firstmate bootstrap and the regional AWS instance signature.
It cleans the build credentials and machine identifiers before taking the AMI and removes
temporary resources on exit. Build credentials need permissions to create and tag those temporary
resources in addition to the runtime permissions. They are supplied to the local AWS CLI.

The guest's Wheelhouse service checks the gateway's upgrade manifest before starting. It verifies
the connector archive and Wheelhouse SHA-512 digest and accepts only the registry and package
pinned by the guest image. For a custom release, build the guest using the same registry and
package the gateway serves. Create a new image when moving to a different registry or package.

## SSH from your computer

A Firstmate on your own computer can use a hosted machine as a remote second mate: Firstmate and
Wheelhouse treat a remote mate as an SSH alias, and `ssh fy-<machine>` works through the gateway
though the machine has no inbound port (protocol.md §6.8–§6.10). The machine's connector runs with
`--ssh` (`whc-connector.service`); SSH logs in as `captain`.

```sh
whc-connector pair                              # once: this computer becomes a device of yours (code and passkey)
whc-connector ssh-setup "Mate box" --write      # offers ~/.ssh/fy-mates (made if missing), waits for you to approve it
                                                # on Account with your passkey, saves the host keys, adds Host fy-mate-box
ssh fy-mate-box true
whc-connector machine start fy-mate-box --wait  # wake a stopped machine before ssh; `machine stop` stops it
```

- **Approving** happens on `/account/mate-keys/<id>` (linked from Account): the page shows the
  computer and its SSH key's fingerprint, which `ssh-setup` prints too, and each of your machines
  with **Approve** or **Remove**. Approval is per machine: the passkey signs that machine's new list
  of computers allowed in, the page offers only the passkeys that machine trusts, and the machine
  checks the signature. A stopped machine takes it when it starts ("will apply when started"). A
  machine that trusts none of your passkeys shows **needs passkey update** (fix it with **Update
  trusted passkeys** on Machines); a failed machine, or one whose connector doesn't carry SSH, is
  skipped; neither holds up the others. A machine that refuses a list anyway says why on Account, on
  the key's page, in `whc-connector machines`, and in `machine start --wait`, `dial --wake` and
  `ssh-setup`, which stop waiting; one that is merely slow to answer is just not ready yet.
  **Remove** signs that machine's list without it and closes the computer's open connections to
  that machine; removing the computer on Machines takes it off
  at once too, and `whc-connector ssh-key remove` takes it off from the computer itself (for a key
  you think was copied), with no passkey needed, since it can only take a computer away.
- **Host keys** come signed by the machine's device key, and `ssh-setup` writes them only once that
  signature checks, so the gateway can't swap them (see *What this does not cover* for the first time).
- **Names.** No two of your machines may share an SSH name (`Mate box` and `mate-box` would both be
  `fy-mate-box`); a name that could mean two machines acts on neither, so use the id.
- **The alias** uses `ProxyCommand … whc-connector dial %h`, `StrictHostKeyChecking yes` against the
  host keys the machine reported (`~/.config/whc-connector/known_hosts`), and `ControlPersist 10m`,
  so later commands reuse one connection (about one round trip each from Europe or Asia to
  us-east-1, instead of a fresh SSH handshake).
- **Waking.** A connection doesn't start a stopped machine unless the caller opts into `--wake`:
  Firstmate polls its mates about once a minute, and a poll that woke the machine would keep it
  running for good. Connections don't count as use for *Stopping when idle*. The connector reports
  counts for every Firstmate home beneath `captain`; their summed in-flight tasks keep the machine up.
- **Limits**: 120 dials in 10 minutes and 32 open at once per computer; every dial is audited with
  byte counts only.

## The API

`gateway.hosted` (a `Hosted`, [src/hosted/hosted.ts](../src/hosted/hosted.ts)) is what the pages
use. Besides `create`, `start`, `stop`, `remove`, `keep`, `setPlan` and `resize`, it answers:

| Call | Does |
|---|---|
| `status(id)` | one machine, brought in line with its instance; undefined once deleted |
| `list(userId?)` | every machine not deleted (or one user's), oldest first, each brought in line with its instance |
| `githubOn(machine)` | whether it holds its owner's GitHub token: `signed-in`, `waiting`, `failed`, `none` (the gateway has none) or `unsupported` (an older connector) |

## Not built yet

- **Hosted mode in Wheelhouse**: setup through the relay, and the Wheelhouse-side connector taking
  over from the reference one.
- **End-to-end encryption** of browser sessions, so the gateway can't read or inject into a
  session the owner opened.
- **Mates on hosted machines from Wheelhouse**: one click that wakes a machine, sets up its SSH
  alias and launches a second mate there (the gateway side is below, *SSH from your computer*).
- **Backups (snapshots) and per-user disk keys.**

## Naming

Set `WHC_BRAND_NAME` to display the gateway's name on the control plane, the installed web app
and passkey prompts. Wheelhouse is the UI running on each paired machine.
