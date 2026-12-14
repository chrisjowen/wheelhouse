# Wheelhouse Cloud: design

Wheelhouse Cloud is a hosted **gateway** to the Wheelhouse running on your own machines. Wheelhouse
keeps running locally: its server still reads Firstmate, runs the terminals and serves the files.
An opt-in **connector** inside open-source Wheelhouse dials out to the gateway. You sign in to
`https://gateway.example.net`, pick one of your machines, and use that machine's Wheelhouse
(the app, task previews, second-mate views) in the browser, relayed through the gateway.

The gateway does not run your code or store your data. It authenticates people and machines,
pairs them, and moves bytes between a browser and a connector. Later the same gateway can front
paid cloud workspaces. A workspace is just a machine whose connector runs in a VM we host, so the
protocol stays the same; [hosted.md](hosted.md) is the first piece of that.

Security is the main concern. Whoever can open a relay session to a machine can use its
terminals, which means they can run commands on it. Every decision below follows from that.

## Pieces

```
 browser ──TLS──▶ reverse proxy ──▶ gateway (this repo) ◀──TLS, WebSocket── connector ──▶ local Wheelhouse
                                    ├─ control plane    (outbound only)    (in Wheelhouse)   127.0.0.1:4310
                               │  gateway.example.net                                  + preview ports
                               ├─ relay            <label>.gateway.example.net
                               │                   <label>-p<port>.gateway.example.net
                               └─ Postgres (accounts, devices, sessions, audit; never payloads)
```

- **Control plane** (`gateway.example.net`): sign-in, My machines, pairing approval, activity,
  admin invites. A small Node server that renders HTML on the server, with a little client
  script for WebAuthn.
- **Connector endpoint** (`wss://gateway.example.net/v1/connect`, plus the `/v1/pair/*` HTTP
  calls): one long-lived WebSocket per paired machine. Defined in [protocol.md](protocol.md).
- **Relay** (`*.gateway.example.net`): each relay session gets its own random origin. Browser
  requests to it are multiplexed over that machine's connector socket.
- **Connector** (lives in the Wheelhouse repo and is built by another worker): pairs the machine,
  holds the device key, keeps the socket up, and replays relayed requests against the local
  Wheelhouse and the preview ports Wheelhouse allows. This repo carries a reference connector
  (`src/connector/`) for its tests, which also works on its own until Wheelhouse ships one
  ([connector.md](connector.md)).

## Why one origin per relay session

The relayed Wheelhouse is a full web app with its own scripts, and it shows previews of arbitrary
dev servers. If it shared an origin with the control plane, any script in it could call the
gateway's API using the user's session. So each relay session is served from its own random
subdomain:

- the Wheelhouse app: `https://<label>.gateway.example.net/`
- a preview on local port N: `https://<label>-p<N>.gateway.example.net/`

Here `<label>` is 20 random base32 characters (`a-z2-7`), drawn fresh for each relay session.
It is unguessable, contains no hyphen (so `-p<N>` is unambiguous), and is never reused. Each host
gets its own host-only cookie. Closing a session leaves nothing usable behind on that origin.

Configure wildcard DNS and a matching TLS certificate for the relay hosts. The operator supplies
both through their proxy or ingress. See [the deployment guide](deploy.md).

**Known residual risk:** the relay hosts and the control plane share the registrable domain
`gateway.example.net`, so they count as *same-site*. Two consequences:

- SameSite cookies do not separate them. Every state-changing control-plane request therefore
  needs an exact `Origin` match, not just a same-site one.
- Relayed pages can "toss" cookies at `Domain=gateway.example.net`. All gateway cookies use the
  `__Host-` prefix, which can't be set from another host, and the relay strips `Domain=` from
  relayed `Set-Cookie` headers. Script on the page can still set them through `document.cookie`.

Phase 2 moves the relay to its own registrable domain on the Public Suffix List (as
githubusercontent.com does), which removes this risk entirely. Machine-terminated origins
("Encryption", Phase 4) can't move with it: a machine signs the user in with passkeys whose RP ID is
`gateway.example.net`, so the machine domain has to stay under that host and off the list.

## Landing and sign-in

The neutral landing page at `/` links to GitHub sign-in, and on a self-hosted gateway to its own
single sign-on provider too. Who may make an account without an invite depends on `WHC_SIGNUP`
(below): anyone on the managed service, invited people only on a self-hosted gateway by default.
Signed-in users go to their fleet's comms ("Fleetyard opens on your fleet", below); where fleets are
held back as coming soon, to their machines or to onboarding.
The managed deployment can supply its own public site and contact form via the optional site overlay.

## Accounts and sign-in

- **Sign in with GitHub, before anything else.** The landing and sign-in pages, `/auth/github` and its callback are served
  until GitHub has said who you are (static files, the app manifest and worker, `/healthz` and the
  connector's `/v1/` endpoints aside). Any other page sends you to sign in and back. It is a GitHub **OAuth App**'s web flow (`src/github.ts`): `state`
  bound to the browser by the `__Host-whc_github` cookie (SameSite=Lax, 15 min) and good once, and
  PKCE (S256). Signing in asks only for `user:email` (who you are needs no scope). Launching a
  hosted machine asks once more, for `repo read:org workflow` too, because that token is also the
  user's GitHub credentials on their hosted machines ([hosted.md](hosted.md), "GitHub on the
  machine"). An OAuth
  App, not a GitHub App: a GitHub App's user token reaches only the repositories the app is
  installed on and expires every 8 hours, so it would need refreshing and re-delivering to every
  machine; an OAuth App's token is what `gh auth login` itself makes, and works for everything `gh`
  and git do as that user. Signing in again in the same browser before GitHub has sent it back
  (another tab, or Back and Sign in again) uses the sign-in already under way, with the same
  `state`, so whichever tab comes back first finishes it; a tab that comes back after that, its
  `state` spent, goes where the first one went instead of saying the sign-in expired. Its code is
  never exchanged. In any other browser that callback is still refused.
- **Several ways at once.** GitHub, Google, the gateway's own OpenID Connect provider and an email
  address with a password are each on when their settings are set, in any combination
  ([deploy.md](deploy.md#sign-in-methods)). The sign-in page offers each one that is, GitHub first,
  then Google, the provider and email; the public pages' Sign in goes straight to GitHub only when
  GitHub is the only way. Each one only says who you are: making the account is the same for all
  of them (`WHC_SIGNUP` below, invites, a passkey), and so are recovery, step-up and disabling.
  A sign-in alone never counts as a passkey: what needs one still asks.
- **Google.** `WHC_GOOGLE_CLIENT_ID` and `WHC_GOOGLE_CLIENT_SECRET` sign people in with Google:
  OpenID Connect at `https://accounts.google.com`, exactly as single sign-on below, at
  `/auth/google` and its own callback. Google's ID tokens may name their issuer
  `accounts.google.com` without the scheme, and both are accepted. It works on the managed
  deployment too. An account has one OpenID Connect identity, Google's or the gateway's own
  provider's, beside GitHub and an email.
- **Single sign-on (self-hosted only).** A self-hosted gateway may also sign people in with its own
  OpenID Connect provider (Okta, Entra ID, Keycloak and the like): `WHC_OIDC_ISSUER`,
  `WHC_OIDC_CLIENT_ID`, optionally `WHC_OIDC_CLIENT_SECRET` and `WHC_OIDC_NAME` for the button
  ([deploy.md](deploy.md#single-sign-on)). It is the authorization code flow with PKCE (S256), a
  `state` bound to the browser by the `__Host-whc_oidc` cookie and good once, and a `nonce` in the
  ID token (`src/oidc.ts`). It asks for `openid email profile`. The ID token must be signed with an
  asymmetric key the provider publishes (never `none` or an HMAC), name the configured issuer and this
  client, be in date and carry the nonce. An account is linked to the provider's `sub`, unique with
  its issuer, never to an email, and the provider's email counts as verified only when it says
  `email_verified`. GitHub's verified emails and the provider's are kept apart, each refreshed only
  by its own sign-in, so linking or signing in with one never drops the other's; Admin > Users shows
  each account's identities with what each verified. Everything else works as with GitHub: invites,
  recovery, passkeys, disabling.
  The managed deployment refuses these settings; it signs in with GitHub, Google and email. GitHub
  sign-in can run beside it. An account that signed up with single sign-on links a GitHub account the first
  time something needs one, such as launching a hosted machine. It must have used its passkey in the
  last 15 minutes, as a launch has.
- **Email and password.** `WHC_PASSWORD_SIGNIN=1` (or `password` in `WHC_SIGNIN`), with a way to send mail
  ([deploy.md](deploy.md#email-and-password)), signs people in with an email address and a password
  at `/auth/password` (`src/control/password-routes.ts`). Registering keeps the address, lower-case,
  and a salted scrypt hash of the password (N=2^15, r=8, p=1; `src/password.ts`), never the password,
  and mails a link to confirm the address (good once, for a day). The link asks for the password
  again, so an address someone else registered can't be confirmed by its owner clicking a link they
  never asked for and then signed in to with the registrant's password. Registering an address
  nobody has confirmed yet replaces its password and its link; registering one already confirmed
  says the same as any other and mails its owner instead, so the page never says whether an address
  has an account. A password is 12 to 256 characters, not the address and not one character over
  and over. Signing in with a confirmed address and its password signs its user in, or, with no
  account yet, holds it for 15 minutes (`__Host-whc_password`, as GitHub's) while its owner makes
  one or links one from before with a passkey. A wrong address and a wrong password say the same
  and take as long (a hash is checked either way). Forgot your password mails a link to choose a
  new one (good once, for an hour) only to a confirmed address, and the page says the same either
  way; a new password signs the account out everywhere. Limits, counted in memory per gateway
  (`PASSWORD_LIMITS`): 30 tries from one address and 10 wrong passwords for one email in 15
  minutes, past which even the right one waits; and 10 mailed links an hour from one address, 3 to
  one email, 2,000 a day overall. The confirmed address counts as a verified email for sign-up
  domains, open sign-up and company Viewers.
- **Email link.** `magic-link` in `WHC_SIGNIN`, with a way to send mail
  ([deploy.md](deploy.md#email-link)), signs people in with a link mailed to their address at
  `/auth/email-link` (`src/control/email-link-routes.ts`). It is the same email identity as email and
  password: asking for a link to an address with none makes one with no password (nothing matches
  it), and the link (kind `signin` in `password_tokens`, stored hashed) works once, for 15 minutes,
  replacing any before it. Every address gets a link, so the page never says whether one has an
  account. Opening the link only shows a button that posts it, so a mail scanner's fetch doesn't
  spend it. Using it confirms the address; one never confirmed before has its password, and its
  links to confirm, dropped, so a password someone else registered for the address can't sign in to
  it after its owner does. Then, as with a password, it signs its user in or holds it while they
  make an account. Its mailed links count against the same limits as email and password's. Someone
  already signed in as another account who opens a link, or signs in with an email and password, is
  asked instead whether to switch to that email or add it to the account they're in (`choicePage`,
  `useEmailSignin` in `src/control/password-routes.ts`), with a fresh sign-in token (`CHOICE_TTL`, 15
  minutes) that keeps the choice open. Switching signs them out and signs the email in as any sign-in
  would; adding confirms with a step-up passkey and is offered only while no account has the email and
  theirs has none. Either way is audited (`account.email_choice`), and nothing is spent until they
  choose.
- **Which of these are on: `WHC_SIGNIN`.** Unset, each is on when its settings are. Set, only the
  ones it lists (`github`, `google`, `oidc`, `password`, `magic-link`), and one listed without its
  settings is off with a startup warning rather than stopping the gateway (`src/config.ts`).
- **Who may make an account: `WHC_SIGNUP`.** A GitHub account (or Google, single sign-on or confirmed email identity) with no
  account here makes one with an admin's one-time invite link (valid 72 h, stored hashed), which
  works for any account whatever the setting. An invite made for a GitHub login works only for that
  GitHub account. Without an invite, `WHC_SIGNUP` decides:
  - `open` (the managed default): anyone signed in with a verified email address, from GitHub,
    Google, the single sign-on provider or a confirmed email sign-in. The sign-up page reads the verified emails with the sign-in's
    token when it shows and again when the account is made; with none, it says so (and for GitHub,
    links to its email settings). Open sign-up makes at most 5 accounts a day from one address and
    1,000 a day from everyone (`SIGNUP_LIMITS`, `src/control/access.ts`, counted in memory per
    gateway); past either it answers 429 and says when to try again. Accounts cost nothing until a
    machine runs, and machines have their own gate ("Entitlements" below).
  - `allowlist`: a GitHub login in `WHC_GITHUB_ALLOW` (a comma-separated list, matched ignoring
    case) or a verified email at a domain in `WHC_SIGNUP_DOMAINS` (comma-separated, matched
    exactly, so not its subdomains; that is GitHub's verified emails or the single sign-on
    provider's). With `open`, an allow-listed login or domain skips the open checks.
  - `invite` (the self-hosted default, unless `WHC_GITHUB_ALLOW` or `WHC_SIGNUP_DOMAINS` is set,
    which keeps the allow-list working as before): nobody; the allow-list and sign-up domains are
    ignored, and the gateway warns at startup if either is set.

  Either way: pick a display name, then create a passkey. An account made without an invite is
  never an admin; an invite says whether its account is. A local demo (`WHC_DEMO`, loopback http
  only) can also make it without a passkey, which a loopback IP address can't have, as its demo
  people have none; the same checks apply. `account.created` audits how it was made
  (`by`: `invite`, `allow-list`, `domain` or `open`). Anyone else is told it is invite-only, and
  **Use another account** forgets them (and revokes the token GitHub gave).
- **Passkeys confirm.** A passkey no longer signs anyone in on its own; it confirms what you do to a
  machine (the step-up below, and signing sessions a machine checks itself). Passkeys use
  discoverable credentials and `userVerification: required`. You can add more, rename them and
  remove them, but never the last one.
- **Accounts from before GitHub sign-in** link once: signed in to GitHub with an account that has no
  account here, **Confirm with passkey** on that page signs in with the old account's passkey and
  links the GitHub account to it. An account already linked to another GitHub account refuses. A
  control session such an account had from before no longer counts. Single sign-on links to an
  existing account the same way, refused when that account already has another identity from the
  provider.
- **Recovery** is an admin-issued recovery invite for an existing account: signed in with that
  account's GitHub account, it adds a new passkey. There are no passwords and no email.
- **Disabled** accounts are turned away at the callback (GitHub's or the provider's), and the token
  GitHub just gave is revoked.
- **Bootstrap.** `node dist/cli.js invite --admin` prints a single admin invite link for the
  first user. Run it once with `kubectl exec`; [deploy.md](deploy.md) gives the exact steps.

## Fleets

A fleet is an organization: who a ship (a paired device), a hosted machine or a mate belongs to,
and the company a team belongs to. What a fleet may use comes from its plan ("Entitlements", below).

- **Everyone has a personal fleet**, a fleet of one, made with their account (`organizations`,
  kind `personal`, `personal_of` them). They are its only member, as its Owner
  (`org_members`), and it goes when the account does. Its slug is their GitHub login, lower-case,
  once they link one and while no other fleet has it (the earliest account wins); until then it is
  `user_<their id>`. A later GitHub rename doesn't change it.
- **What you pair, launch or plan joins your personal fleet**: `devices`, `hosted_machines` and
  `mates` each carry an `org_id`. `user_id` stays their owner, and every check still goes by it.
- **A company is a company fleet** (kind `company`), with the id the company had. Whoever made it is
  its Owner; everyone on one of its teams is a Member (whatever their team role), and stops being one
  when they leave the last of its teams. `teams.org_id` is the fleet a team belongs to, and the
  company's domains are the fleet's (`org_domains`). Its slug is the first of its domains,
  alphabetically, while no other fleet has it, else `org_<its id>`. Being in a company fleet gives
  nobody anything new yet: Viewers and who changes the domains work exactly as before
  ([teams.md](teams.md), "Companies and the Viewer role").
- **Org roles** are Owner, Admin, Billing and Member, one each. A Viewer isn't stored: it comes from a
  verified email at one of the fleet's domains (`org_domains`).
- **Every fleet is on the `beta` plan**, which is exactly what everyone could do before fleets
  ("Entitlements", below).
- **From before fleets.** `Store.backfillOrgs`, at every gateway start-up, gives each account
  without one its personal fleet and fills `org_id` on any row without one. `org_id` stays
  nullable because a gateway from before fleets, still running during a rollout or after a
  rollback, writes rows without it; the next start-up fills them in.
- **From before company fleets.** `Teams.backfillCompanies`, also at every start-up, makes each
  company without a fleet into one, with its domains, its teams and their members, fills
  `teams.org_id` on any team without one, and keeps every company fleet's name and domains in step
  with its company row, added, renamed or removed, not just a newly-made fleet's, so an edit a
  gateway from before company fleets makes meanwhile, including during a rollback, carries over on
  the next start-up. Nothing reads `companies`, `company_domains` or `teams.company_id` any more,
  but they are still written alongside, so a gateway from before company fleets, after a rollback,
  sees every team and domain as it is.

### Fleets first

What someone sees is the fleets they made or joined; nothing makes one for them silently.

- **A new account is in no fleet.** Its personal fleet is still made with it (machines belong to it,
  above), but it shows nowhere until its owner picks **Just me**: `organizations.set_up_at` is null
  until then. Every fleet from before this column has it set (to 0), so nobody's personal fleet
  disappears. A company fleet always shows. `/start` for someone in no fleet offers **Create a fleet**
  and **Join with an invite** (with how many invites are waiting for them); once they are in one, it
  is the machines start page it always was.
- **A fleet is a team.** **A team** on `/fleets/new` makes a company fleet (no email domain: being at
  a domain makes nobody part of it), its maker its Owner, and its **home team** with the same name
  and address, whose Docket is the fleet's knowledge. Up to 20 email addresses typed there are
  invited as Members, by email. Making one counts against the same quota as making a team. A company
  fleet from before, with several teams, keeps them all; the earliest is its home team, and its home
  page lists the ones you can open.
- **Its people** (`/fleets/<address>/people`) are its `org_members`. An invite is a team invite on its
  home team (one link, a week, once for a named person), mailed when it names an email address and
  the gateway can send mail; accepting it, from the link (`/join/<token>`) or from `/join`, where
  invites waiting for your verified emails or GitHub login are listed, puts you on that team and in
  the fleet with the invite's role. Owners change roles, on the fleet and each of its teams you are
  on; Owners remove anyone else, Admins remove Members; removing someone takes them off every one of
  its teams. Both are refused, with nothing changed, while they are the fleet's last Owner, or the
  only owner of one of its teams that has other members.
- **The fleet picker** in the header, as Docket Cloud's account switcher, lists the fleets you are
  in with your role in each, then **New fleet** and **Join with an invite**. It is the only way
  between fleets. `/fleets` opens your first fleet, or `/start` with none.
- **Held back with teams.** Fleets are made of teams, so where teams are coming soon
  (`WHC_COMING_SOON=teams`), so are `/fleets` and `/join`; the console keeps its left-hand menu, whose
  Fleet is marked Soon, with no fleet picker; signing in lands on the machines; and `/start` is the
  machines start page.
- **Not yet.** Cloud machines, events' sources and shared previews are still the personal fleet's.

### Fleetyard opens on your fleet

Fleetyard is one fleet at a time: pick a fleet, see who is connected, and share knowledge and tasks
there ("Fleet comms", below).

- **Signing in lands on the fleet's comms** (`/` for someone signed in): the fleet they last opened
  (`__Host-whc_fleet`, set when they open a fleet's comms, and only followed while they are still in
  it), else their first organisation fleet with comms, else their first fleet, else `/start` to make
  or join one.
- **The header is the menu**: the fleet picker, **Comms** (the fleet's page) and **Settings**, and
  your name for your account. Settings is a short menu of its own beside each of its pages: the
  fleet's **People & invites** (organisation fleets) and **Permissions**, then your **Account** (with
  the audit log), **Your machines** and **Plan & billing**, and **Admin** for the gateway's admins.
- **No team pages.** `/teams`, each team's dev portal (Chat, Overview, Services, Repositories,
  Reference, Explore), its Reviews and must-have steps, and its members and settings pages are gone
  ([teams.md](teams.md), "Pages"): their addresses take whoever could open the team to its fleet's
  comms, `/teams` to `/`, and an invite link from before (`/teams/join/<token>`) to `/join/<token>`.
  A fleet's team, its knowledge and its reviews stay, for its crews and Wheelhouse through the signed
  API. What there was to change about them is on the fleet's Permissions page, one compact section
  each, for owners and admins only: crew switches, the ships with knowledge access (and **Try again**
  for a knowledge store that failed), the review must-have steps, and the company's name and domains.

### Fleetyard v1

A gateway with `WHC_CONSOLE=v1` (dev.fleetyard.io) starts the console again from a first version: the
Fleetyard side of connecting your computer to the Gateway and of managing fleets, and nothing else.
`src/control/v1-routes.ts` and `src/control/v1.ts`.

- **No menu across the top.** The header has where you are (Fleets / a fleet) and your name, top
  right, with a green light while a computer of yours is on the Gateway. Your name opens the menu:
  your login and email, which computer is connected, **Fleets** (where Admin's Fleets switch is on for
  you), **Account & connection**, **Admin** for the gateway's admins, and **Sign out**. Signing in
  lands on Fleets, or on Account where Fleets is off. Every other page (the classic fleet picker,
  machines and launching, permissions, billing, knowledge, events, teams, the audit log) goes to
  Account, and a form posted to one is refused; a fleet's old pages (people, permissions, Firstmates,
  getting started) go to the fleet's Overview. Every page a signed-in person sees, an invite link's
  too, has this header, never the classic menu.
- **Account** shows your name, login and email, then **Connection**: two boxes. *Your local
  Wheelhouse* is your computer on the Gateway (one per person in v1: the one online now, else the one
  seen last), with **Open** (the passkey Open of My machines) and **Disconnect** (removing it). With
  none, the page asks the browser whether Wheelhouse answers on `http://127.0.0.1:4310` (a `no-cors`
  request, `static/app.js`; the browser may ask first to let the site reach the local network): if it
  does, **Open Wheelhouse to connect** goes to Wheelhouse's Fleet page; if not, where it starts, it
  says no Wheelhouse was found and how to install it. *Run Wheelhouse Cloud* is greyed out, *Coming
  soon*, unless Admin switched it on for you; starting one comes after v1. Then your details: your
  name can be changed; your email and GitHub login come from how you sign in.
- **Connecting starts in Wheelhouse.** Wheelhouse's Connect opens `/pair`, *Connect a computer*:
  **Make a pairing key** asks for your passkey and shows a one-time key to copy into Wheelhouse
  (protocol.md §3.7), saying to paste it only into your own Wheelhouse. The page follows the key until
  a computer uses it, then shows that computer with **Disconnect it**; the key can be cancelled while
  it waits. A Wheelhouse from before shows a code instead: `/pair` still takes it under *Wheelhouse
  showing a code instead?* (a code Wheelhouse sends along with `?code=` is filled in and that part
  opened, never looked up by itself), then its approval page, *Connect this computer?*, which shows the
  code Wheelhouse is showing, the fingerprint pick and the passkey, then *Connected* with the way back
  to Wheelhouse. It ticks no fleets.
- **Fleets**: invites waiting for you (Accept, Decline), then the organisation fleets you are in as
  cards: your role, how many members, their avatars with a green dot for each connected now, who is
  connected, and the fleet's latest activity. A dashed **+ Fleet** card ends the grid and turns into a
  name form (its address is made from the name). Owners and admins are *Managers*; everyone else is a
  *Member*. **Nobody makes or joins a fleet before a computer of theirs is connected**: + Fleet is
  greyed out, and Create and Accept are refused until then, and so is an invite link.
- **A fleet** (`/fleets/<slug>`) has its own menu down the left: the fleet switcher on top (each fleet
  you are in with how many are connected, keeping you on the same item, then All fleets and New
  fleet), then **Overview**, **Activity** (`/activity`), **Members** (`/members`) and **Settings**
  (`/settings`), and **Comms** where Admin's Comms switch is on for you. Everything else is on the
  right.
  - **Overview**: Members (with invites waiting), Connected now, Tasks in flight (a member's task
    heard of this week that hasn't landed and whose PR isn't merged or closed, from their ships'
    events) and PRs merged in the last 7 days; **Who's connected**, each with their computer and the
    task and passage step they are on, and who isn't; and the latest 7 events of Activity.
  - **Activity**: the fleet's ships' events (docs/events.md, "Ships sending events": tasks
    dispatched, passage steps, PRs raised, merged or closed, screenshots, documents and previews) and
    people joining or leaving, newest first by UTC day, the latest 200. Filters by kind (All, Tasks,
    Pull requests, Screenshots, docs & previews, Members, each with its count) and by member. A link
    to a member's own computer (`local`) is a link only for them; others see its name, as on their
    computer.
  - **Members**: **Invite someone** (an email or @GitHub login, as Member, or as Manager by an owner)
    for Managers; each person *on the Gateway* (with the computer), *connected · offline* (seen when)
    or *not connected yet*, with the task they are on; Managers change a Member's or Manager's role
    (never their own), only an owner changes another owner's, and nobody can demote the fleet's last
    owner; Managers remove people as hand-offs do; then the invites waiting, which Managers cancel.
  - **Settings**: the fleet's name (Managers rename it, and its home team with it; its address
    stays), how long it keeps comms and activity (below), Leave, which an owner can't, and, for
    Managers, Delete fleet (type the name to confirm, with a fresh passkey): it takes the fleet's
    team, people, invites, comms and activity with it. Read-only for non-managers.
- **Changes handed over from Wheelhouse.** Wheelhouse's Fleet → Members invites, cancels an invite,
  changes a role or removes someone by opening `/fleets/<slug>/confirm/…` here (protocol.md §6.14,
  *Hand-off links*): a page that says exactly what will happen, confirmed with the passkey, which then
  sends the person back to Wheelhouse on their own computer. The link alone changes nothing.
- **Admin's feature switches** (`src/control/features.ts`, tables `feature_switches` and
  `feature_accounts`): **Fleets** (on for everyone at first), **Wheelhouse Cloud**, **Comms** and
  **Fleet knowledge** (off). Each is on for everyone or not, and on for the accounts named besides (an
  @GitHub login or a verified email). With Comms on, a fleet's menu has Comms and the comms pages and
  live socket answer; with Wheelhouse Cloud on, the cloud machines' pages answer. The switches decide
  what Fleetyard's pages show, and Fleet knowledge whether fleets get a knowledge store; the signed
  APIs Wheelhouse and connectors use, pairing and the relay are otherwise the same with v1 or without.
- **Fleet knowledge.** A new fleet, made here or from Wheelhouse (`POST /v1/fleets`), gets its
  knowledge store (its home team's Docket) only while Fleet knowledge is on for its maker, and its
  plan has knowledge; otherwise its Docket is `off` and none is made. Switching Fleet knowledge on
  makes one at that moment for each fleet it now covers that has none (or whose making failed): every
  fleet, when on for everyone; the fleets the account owns, when on for one account. Switching it off
  makes no new ones and keeps the ones there are. Fleetyard's pages don't show knowledge yet.
- **Comms retention.** A fleet's Settings shows how long its comms and activity are kept: its
  Managers pick 30, 90 or 365 days or Forever, up to Admin's limit, and Members see it. Admin sets the
  longest for every fleet, and for fleets it names by address besides ("Fleet comms", Retention).

### Machines as grants

A machine is paired once, to its owner; each organisation fleet it serves holds a grant on it
(`fleet_devices`). A grant is the fleet's access to the machine's Firstmate, never to the machine.

- **What a grant gives.** The fleet's members see the machine's Firstmate on the fleet's
  **Firstmates** page (`/fleets/<address>/firstmates`): its name, its owner, whether it is online and
  how many Firstmate tasks it reports in flight (protocol.md §4.3), never what they are. The ship
  reaches the fleet's knowledge (protocol.md §6.13, §6.12) and its events reach the ship
  ([events.md](events.md), "Who events reach"). **Remote access is never shared**: only the machine's
  owner opens it, from Machines, whatever fleets it is in.
- **Live** while the grant isn't removed, the machine is still paired, and its owner is still in the
  fleet. A personal fleet needs no grant: every machine of its owner's is in it, and its Firstmates
  page lists them all.
- **Pairing.** The approval page (`/pair/<id>`) asks which of the approver's organisation fleets the
  machine is to **Connect it to**. The fleet it is being connected for (`/pair?fleet=<address>`, from a
  fleet's **Connect a machine**) is ticked, or with none named, the only one there is; ticking none
  pairs a machine that is its owner's alone. Where fleets are held back, there is no choice and it joins
  every fleet its owner is in, as before. A hosted machine joins every fleet its owner is in.
- **One machine, two identities.** A computer paired as "<name>" and its Firstmate link paired as
  "<name> (Firstmate)" show as one machine on Firstmates and Your machines, as on Machines; removing,
  connecting or switching it acts on both.
- **Remove from fleet**, on Firstmates, is for the machine's owner and the fleet's owners and admins.
  It ends that fleet's grant only: the machine stays paired, its owner stays a member, and its other
  fleets keep it. At once, its knowledge tokens on the fleet's teams are revoked and it is sent its new
  `knowledge.access`, a call with an old token is refused, its portal no longer lists the fleet's
  teams, its fleet document (protocol.md §6.11) leaves the fleet out, and the fleet's events no longer
  reach it. Its owner connects it again from Firstmates (**Yours, not in this fleet**) or Your machines.
- **Your machines** (`/account/machines`) lists each machine of yours against each of your
  organisation fleets, a switch for each. Off is Remove from fleet; on connects it again. Renaming and
  unpairing stay on Machines; unpairing ends every fleet's grant with the pairing.
- **Leaving a fleet**, or being removed from it, ends its grants on all that person's machines.
  Joining one connects none of them: its owner chooses.
- **From before grants.** At start-up, `FleetGrants.backfill` grants every paired machine whose grants
  were never decided (`devices.grants_at` null) every organisation fleet its owner is in, which is
  every fleet it served until then, and marks them decided. That covers machines from before grants and
  any a gateway from before them pairs during a rollout or after a rollback. A grant removed, or a
  machine paired into no fleet, stays so whatever start-up runs.
- **Audited** as `fleet.machine.removed` and `fleet.machine.connected`, with who did it; approving a
  pairing records the fleets it joined.

### Fleets from Wheelhouse

Day to day, a person works with their fleets in Wheelhouse, through its Fleet plugin; Fleetyard is
where a fleet is configured. The plugin acts through the paired connection, with requests its computer
signs (protocol.md §6.14, `src/fleets-api.ts`), so it needs the machine connected first: **connect this
Mac, then create or join**.

- **What Wheelhouse does.** Make a fleet (a team, with up to 20 email invites, or **Just me**), or join
  one with an invite link or an invite waiting for you; this computer joins it as it is made or joined.
  List a fleet's people (whether they're on, their machines, their Firstmates' tasks) and its machines
  with their Firstmates' status. Take a machine of your own out of a fleet, or put it back.
- **What stays on Fleetyard**, behind its passkey session: removing someone else's machine, cloud and
  event policy, billing and audit, and your own sign-in and paired machines. Inviting people beyond
  those first invites, cancelling an invite, changing roles and removing someone hand off from
  Wheelhouse's Fleet → Members to Fleetyard's passkey confirm instead ("Changes handed over from
  Wheelhouse", above).
- **Only the person, never an agent.** The gateway acts for the ship's person within their role. The
  connector sends a change only when its person asked for it in their own browser session, never for an
  agent or crew on the machine; a hosted machine's connector may read but never change its owner's
  fleets. Invite links never travel to the machine. The one exception is a first mate's verdict on a PR
  its person asked it to review ("Fleet comms").
- **Remote access is never in it**: each machine stays its owner's to open, whatever fleets it is in.

### Fleet comms

A fleet's people know who is in it and what happens between them: open talk, PRs asked to be reviewed,
questions and what the fleet saves as knowledge (`src/comms/`). It is the fleet's default page on
Fleetyard (`/fleets/<slug>`, its topics on the left and the one open on the right; getting started moved
to `/fleets/<slug>/start`), and Wheelhouse reads and posts it through §6.14 of protocol.md and hears it
live on its connector socket (§6.15). Both draw it with one element, `<fleet-comms>`
([fleet-comms-element.md](fleet-comms-element.md)).

- **Only what is posted.** Nothing a member or their Firstmate runs reaches comms unless they post it,
  or switch on their ship sending what its Firstmate did, to the fleet's ships topic
  ([events.md](events.md), "Ships sending events"); its people list is who, what role and whether they
  are around, never tasks, machines or projects.
- **One log per fleet.** `fleet_comms` is append-only, ordered by one bigserial cursor; each fleet's
  appends go through one queue and, on Postgres, one transaction holding the fleet's advisory lock
  (`Db.locked`), so its cursors commit in order whichever replica appends, and a reader that keeps "the
  last cursor I saw" never skips one. Each event names its topic (`fleet_topics`: the fleet's one crew
  room, a PR review, a question), which it moves on in the same statement. A sender's `clientId` makes
  a retry land once.
- **Catching up.** A reader asks for what came after its cursor and gets `{ events, cursor, more,
  snapshotRequired }`; with no cursor, one from the future, or one behind what retention dropped, it
  starts again from a snapshot: the people, the topics with how far this person read each, each topic's
  latest 50 events and the crew room's latest 100.
- **Reads** (`fleet_comms_reads`) are kept per person and topic, so unread marks follow them between
  Wheelhouse and Fleetyard. Posting reads your own message; opening a topic on Fleetyard reads it.
- **Live on Fleetyard** (`src/comms/live.ts`). The page opens a WebSocket to
  `/fleets/<slug>/comms/live?after=<cursor>`, checked like any page (the session cookie, and an `Origin`
  of exactly Fleetyard's, since a socket isn't held to the same-origin policy), then as a fleet member with
  `fleet_chat`. It catches up from the cursor (`events` pages, or a `snapshot` when the cursor is missing,
  too old or too far behind), says `live`, then sends each `event` as it commits: the store tells the
  `CommsBus` once each append has committed, inside the fleet's append queue, so events arrive in cursor
  order, and the socket never sends a cursor twice. It also sends `presence` when someone's changes and
  `read` when the person read further in another window. The browser only listens and posts by `POST
  /fleets/<slug>/comms` (`/read`, `/heads-down`; JSON from the script, or the plain form). The page is
  drawn on the server and works without its script; with it, `<fleet-comms>` takes the view over from
  `GET /fleets/<slug>/comms/snapshot` (and `/comms?after=<cursor>`), the same markup, and applies each
  event as it lands rather than redrawing the page. It pings every 25 s; the page treats a minute of
  silence as a drop and reconnects from its last cursor with backoff and jitter, and every minute the
  socket checks the session, membership and plan still hold (`4401`, `4404`, `4403`).
- **Between replicas** (`src/comms/bus.ts`). On PGlite the bus is in memory. On Postgres it is
  `PgCommsBus`, on `LISTEN/NOTIFY` (channel `fleet_comms`, a connection of its own, opened again when it
  drops): an append notifies every replica of the fleet and cursor, and each replica reads the fleet's
  events after the newest it has handed its own sockets, from the log, in order, one fleet at a time, so
  crossed notifications or a dropped listener never reorder or skip one. Reads and presence changes go
  whole in the notification. A socket subscribes, waits for the bus to be ready for its fleet, then
  catches up, so nothing lands between the two. Presence is still each replica's own (the sockets and
  Heads down it holds), and the relay keeps the gateway to one replica (see "Relay").
- **Live in Wheelhouse** (`src/comms/wire.ts`, protocol.md §6.15). A connector that says `comms` hears
  the same bus on the socket it already holds: `comms.fleets` names the fleets its ship may follow (the
  organisation fleets it is connected to, with `fleet_chat` for its person), it asks `comms.since` from
  the cursor it kept, gets `comms.batch` pages (or "start from a snapshot", read with the signed API), and
  then each `comms.event` once, in order, with `comms.read` and `comms.presence`. A grant removed or
  fleet chat switched off takes the fleet off the list at once; leaving the fleet, within a minute.
  Posting stays the signed `POST`, from the person's own browser session.
- **Presence** (`src/comms/presence.ts`) is never written down. *Around* while any of the person's own
  computers (not a cloud machine) is connected to the gateway or they have the fleet open on Fleetyard;
  *Away* otherwise; *Heads down* while they say so, held in memory for 12 hours at most. `mateAboard` is
  whether one of their computers is connected.
- **Retention.** Crew-room messages, ships' events, and everything in a topic that is done with (merged,
  closed, answered), are dropped after the fleet's retention by the gateway's sweep, then the done-with
  topics left empty. Open topics keep everything. `fleet_comms_sweeps` keeps the newest cursor dropped.
  Saved knowledge lives in the fleet's Docket and outlives the chat. Retention is 90 days unless the
  fleet's managers chose 30, 90 or 365 days or forever (Fleetyard v1's fleet Settings), held to the
  longest Admin allows: for every fleet (365 days at first) or for a fleet it names
  (`src/comms/retention.ts`; tables `fleet_comms_retention`, `fleet_comms_retention_limits` and
  `fleet_comms_retention_all`). A shorter retention drops older messages at the next sweep.
- **Who.** A fleet's members (any role) read and post, on a plan with `fleet_chat` (the team, enterprise
  and self-hosted plans; the operator can switch it on for others); to anyone else the fleet is not there.
  A cloud machine reads but never posts.
- **Fleet life.** Joining an organisation fleet (an invite, or being put on one of its teams) and leaving
  it (leaving, or being taken off its last team or out of the fleet) land `member.joined` and
  `member.left` in its crew room, from the person (`removed` when someone else took them out), told by
  the shared `TeamStore.onFleetMember`; the people list on every open socket follows. Fleet activity shows
  them. Making a fleet lands nothing.
- **Hiding a post.** A fleet owner or admin hides any member's post (`…/comms/hide`, or *Hide* on the
  message on Fleetyard's page): `fleet_comms.hidden_at` and `hidden_by` are set on it, so it keeps its
  place but is read from then on without its text, and `post.hidden` (naming its cursor) lands in its
  topic, so whoever has it open drops the text too. A hidden reply can't be saved as knowledge. Audited as
  `fleet.comms.post_hidden`.
- **PR review requests.** A member asks the fleet to review their PR from Wheelhouse (`POST
  /v1/fleets/<slug>/comms/reviews`, a click or their own per-project opt-in; nothing they run is shared
  otherwise). Its `review` topic is backed by a review request in the fleet's home team (`team_reviews`,
  docs/teams.md "Reviews between ships"; `fleet_topics.review_id`, one topic per request), so Fleetyard
  keeps one record of the PR, and opens with `topic.opened` then `review.requested`. Whoever asked says
  when it merges or closes (`…/comms/reviews/state`, from their Wheelhouse's view of GitHub); every write
  to the request (`ReviewStore.onPr`) moves the topic to the PR's state with `topic.state`, so a done
  topic takes no more posts and the retention sweep can drop it.
- **First mates' verdicts.** Any member sends their own first mate to an open PR topic from their
  Wheelhouse (`…/comms/<topic>/ask`: `review.asked`, and they are on the review request as reviewing with
  their crew, `team_reviewers`). Nothing is assigned. Their Firstmate reviews and answers with `wheelhouse
  fleet verdict`, which signs `…/comms/<topic>/verdict`: `approve`, `comments` or `changes`, a summary and
  at most five notes, posted as `review.verdict` by their first mate. It is the one post an agent makes
  (the exception to "Only the person, never an agent" in "Fleets from Wheelhouse"), so Fleetyard takes it
  only from the asking member's own computer (never a cloud machine), only while they have an ask open on
  that topic, and only once per ask: an ask is open from their `review.asked` to their next
  `review.verdict`, checked and written in the fleet's queue. The verdict moves their reviewer state
  (`approved`, `first_pass`, `changes_requested`); asking again is a new ask. A merged or closed PR takes
  neither.
- **Questions, saved as knowledge.** A member asks the fleet a question (`…/comms/questions`, from
  Wheelhouse or Fleetyard's page): a `question` topic titled by it, with any detail as its first post.
  Anyone replies, marking a reply an answer if they like. Whoever asked, whoever wrote the reply, or a
  fleet owner or admin saves a reply to the fleet's knowledge (`…/comms/<topic>/knowledge`, `{ answer:
  <its cursor> }`), where the fleet's home team lets its people file (`knowledge.write`). Fleetyard
  builds the fact itself and files it through the same path a crew's facts take (docs/teams.md, "Crews
  filing facts"): the team's ontology, the secret guard, and its stamp of who filed it (the person who
  saved it, writer `fleetyard (fleet comms)`). It is a `faq` (a `doc` in a team ontology of its own
  without one), titled by the question, the reply as its body, with `person` evidence linking back to
  the question; its id is `faq.<the question, slugged>-<the topic's first 8>`. Then `knowledge.saved`
  (`{ fact, title, team, answer, from }`) and `topic.state` answered land, in the fleet's queue, so a
  question is saved once and takes no more posts. The saved answer is in the team's Docket, so
  `docket_search` and Wheelhouse's Fleet → Knowledge find it, and it outlives the chat.
- `COMMS_DOWN` in `src/db.ts` removes the tables by hand; a gateway from before them never reads them.

## Entitlements

An entitlement is a feature, with optional limits, that a fleet, a team in it or a person may use.
Every quota and the hosted-machine check ask the resolver; nothing else decides.

- **The catalogue** (`src/entitlements/catalogue.ts`) names each feature by a key that never changes:
  `remotes`, `remotes.sealed`, `cloud_firstmate`, `cloud_second_mates`, `ssh_second_mates`,
  `own_cloud_machines`, `teams`, `knowledge`, `knowledge.write`, `knowledge.propose`,
  `knowledge.publish`, `reviews`, `events`, `events.send`,
  `fleet_chat`, `gateway_tools`, `audit`, `audit.export` and `sso`, with the limits each can carry: a count (at most
  this many) or a list (only these sizes, regions or ways of running, say). A key or limit the gateway
  doesn't know is ignored wherever it turns up.
- **Plans are code** (`src/entitlements/plans.ts`): what each includes, with its limits.
  Managed gateways use `organizations.plan`, which defaults to `beta`. Beta includes remotes with
  10 ships and 10 relay sessions, sealed remotes, teams with 10 per person and 50 pending invites per
  team, Docket knowledge with crews filing facts and proposing ontology changes (publishing one is
  opt-in: off until a team's owner or admin switches it on), and an audit log with no retention limit. Hosted machines (a cloud Firstmate
  and cloud second mates) are coming soon to customers: invite-only on every provisioner, with 5
  machines per person, 30 second mates and 10 mate keys for a fleet the operator invites. No other
  managed plan includes them. An unknown managed plan includes no features.
  Self-hosted gateways apply `self_hosted` to new and existing fleets at request time. The database
  keeps the stored plan for managed deployments. Org and team settings, suspension, overrides and
  role checks still apply.
- **The resolver** (`src/entitlements/resolve.ts`) is pure. For each feature, the first layer that
  says no gives the reason:
  1. *This gateway runs it* (`not_on_this_gateway`): remotes with its `remote-access` module on,
     sealed remotes with v3 support, teams, fleet chat and audit with the web control plane, hosted machines
     with a provisioner, and team knowledge (reading it, and crews filing into it) and reviews
     between ships (which the dev portal routes) with Docket, and events (and ships sending them)
     with a capture host ([events.md](events.md)).
     Planned catalogue entries remain off.
  2. *The fleet isn't suspended*, and *the operator hasn't taken it away* (`suspended`).
  3. *The plan includes it* (`not_in_plan`), or the operator's override switches it on anyway.
  4. *It isn't invite-only* (`invite_only`): the plan has it by invite, and the operator hasn't
     invited this fleet. That holds on a gateway that runs it at no cost to itself too (a `local`
     provisioner's stand-ins), which only lifts the spend cap.
  5. *The org hasn't switched it off* (`off_by_org`), or, for a feature a team sets, *the team
     hasn't* (`off_by_team`). A team's own setting replaces its org's for that team, on or off, so a
     team admin can switch on for their team what the org switched off, but never beyond the plan and
     the operator. `knowledge.propose` and `knowledge.publish`, split off `knowledge.write`, follow a
     team's own `knowledge.write` setting until the team gives either its own, so a team that had
     already locked crew writes down stays locked down.
  6. *It is switched on, where the plan has it opt-in* (`not_switched_on`): an org's or team's own
     setting, or the operator's override, switches it on; on beta, publishing ontology changes.
  7. *The person's org role allows it* (`needs_role`): the audit log and SSO are for owners and admins.

  Limits come from the plan, replaced name by name by the operator's override (which can go above the
  plan), then narrowed, never widened, by the org's or team's own setting: the smaller count, the
  values both lists allow. A plan can also say where a fleet starts within a limit (`starts`) until
  its own setting says otherwise, for a fleet the operator has said nothing about: on beta, a fleet's
  monthly spend cap starts at $25 within the plan's $500 ([hosted.md](hosted.md#monthly-spend-cap)).
  A limit in cents (`monthly_spend`) is none at all where the gateway runs the feature at no cost to
  itself. Limits hold whether or not the feature is on, so an admin can still make a
  machine for someone within that person's quota (`Hosted.create` allows this only for an
  operator's launch, `by: 'operator'`); when the plan doesn't include a feature, or the
  operator took it away, every limit is zero.
- **Where it lives:** `operator_overrides` (state `on`, `off`, or none for limits alone, and a reason),
  `org_features` and `team_features` (enabled, limits, why, and who set it). Limits are JSON by limit
  name. `Entitlements.setOverride`, `setOrgFeature` and `setTeamFeature` write them and tell whoever
  listens which fleet changed. Only the start-up backfill and a fleet's event limits
  ([events.md](events.md#limits-in-layers)) call them yet; the other org pages and the operator's
  come later.
- **Admins from before plans.** On beta, hosted machines are by invite, and admins could always make
  them on AWS. `Store.backfillAdminMachines`, at every gateway start-up and when an admin's account is
  made, gives each admin's personal fleet an override switching both hosted-machine features on. It
  keeps any override already there, so one the operator sets later stands.
- **Who it is for.** Ships, hosted machines, mates and the teams someone makes count against their
  personal fleet's entitlements; a team's invites against its own fleet's, with its team settings.
- **What a ship is told** (`src/fleet.ts`, protocol.md §6.11). `GET /v1/fleet`, signed with the
  ship's device key, answers its fleet, its person's role and teams there, and every feature resolved
  for that person, with the reason, who switched it off (by name) and why. For a feature a team sets,
  it also lists the person's teams where it is on. The document carries no secrets and is only for
  showing: every call that uses a feature is checked again. Its `version` is a digest of what it says,
  so it moves exactly when something a ship would show changed. A connector that says `fleet` is sent
  `fleet.changed` with that version once it is ready, again at once when a setting above changes for
  its fleet, and within a minute for anything else (the sweep rechecks every connected ship: a person
  joining a team, say). Wheelhouse also fetches every `refresh_after_s`. A ship that has joined a fleet
  but isn't serving remotes connects with `serve: false`: it hears `fleet.changed`, and the gateway
  treats it as offline for relaying (My machines says *Remotes off*).

## Sessions

| Session | Cookie | Lifetime | Ends when |
|---|---|---|---|
| Control | `__Host-whc_session` on `gateway.example.net`: HttpOnly, Secure, SameSite=Lax, Path=/ | 30 days absolute, 7 days idle; using any of its relay sessions counts as use | sign out, sign out everywhere, admin disables the user |
| GitHub sign-in | `__Host-whc_github`: HttpOnly, Secure, SameSite=Lax, Path=/ | 15 min | the callback signs in, or the account is made or linked |
| Relay | `__Host-whc_relay` on each relay host: HttpOnly, Secure, SameSite=Strict, Path=/ | the smaller of 30 days or the control session's absolute end; 12 h idle | its control session ends, the user ends it, Sign in again replaces it, the machine is revoked, goes offline for more than 30 min, or says it no longer serves it (protocol.md §6.6) |

All tokens are 32 random bytes. Only their SHA-256 hashes are stored.

**Sliding, not fixed.** A session lasts while it is used, up to its absolute end: each use moves
its idle clock on. Before this, a control session ended after 12 h whatever happened, idled out
after 2 h even while its relay session was busy (relay traffic didn't count), and took every relay
session with it; a relay session ended after 8 h or 30 min unused, and when its machine was
offline for 2 min. That is what kept sending people back to My machines.

**Rotation.** A control or relay cookie in use gets a new token once its current one is an hour
old, on the next response (a relayed response that carries it is marked `no-store`). The token it
replaces keeps working until the new one is first used, then for one minute more, for requests
already on their way: a new cookie that never reached the browser doesn't sign it out, and the next
rotation replaces the unused one. Of several requests racing on the same token, only one rotates it.
Renewal and rotation only ever follow a request with a valid token, and every way a session ends
(above) ends it at once, whatever token it is on. No token ever travels in a URL except the
single-use entry ticket and preview grant below, and none is kept in local storage.

**Step-up before opening a machine.** Creating a relay session or approving a pairing needs a
passkey confirmation from the last 15 minutes. Signing in with GitHub is not one, so the first
machine action after it asks for the passkey. A stolen control cookie alone can't open a machine.
A gateway may make passkeys optional (`WHC_PASSKEYS=optional`, [deploy.md](deploy.md), "Passkeys"):
then signing in within the last 15 minutes counts as the confirmation too, and a stolen control
cookie that fresh can open a machine; past that, the gateway asks for a new sign-in. Previews inside an open
session need no new step-up (below). A machine that checks sessions itself asks for more: every
session to it is signed with the passkey, and so is the approval that pairs it ("Encryption",
Phase 2).

**Entering a relay host.** A relay host's cookie can only be set by that host. "Open machine"
creates the relay session and a one-time ticket (60 s, single use, bound to the host), then
redirects to `https://<host>/__whc/enter?ticket=…` (in the installed app it gets there through
the app's frame; see "Installed app"). The relay checks the ticket, sets the relay
cookie, and redirects to the path the user asked for.

**Entering a preview host.** Preview hosts get their cookie from the relay session itself, never
from the control plane, so this works inside Wheelhouse's preview iframe with no new step-up:

1. A GET navigation to `<label>-p<N>` with no valid relay cookie is redirected to the app host,
   `https://<label>.gateway.example.net/__whc/preview?port=N&next=…`. Any other request without
   the cookie gets `401` and no redirect.
2. The app host checks its own relay cookie and that the relay session is live. It refuses with
   `400` when `port` isn't a number from 1 to 65535, or when `next` isn't a safe path (below);
   and with `403` when the cookie is missing or the session has ended (the page offers Sign in
   again; see "Coming back to a session"). The gateway doesn't know the Wheelhouse port; the connector
   refuses it (protocol.md §6.4). Otherwise the app host mints a **preview grant**: signed by the
   gateway (HMAC-SHA256) over the relay session id, the preview host `<label>-p<N>`, `next`, an
   expiry 60 s ahead and a random nonce. It redirects to
   `https://<label>-p<N>.gateway.example.net/__whc/enter?grant=…&next=…`.
3. The preview host checks the signature, that the grant names this host and this `next`, that
   `next` is a safe path, that it hasn't expired, that the relay session is still live, and that
   the nonce hasn't been used, then records the nonce. On any failure it answers `403` and sets
   no cookie. On success it sets its own `__Host-whc_relay` cookie, which ends with the relay
   session, and redirects to `next`.

A **safe path** matches `^/(?![/\\])[^\\]*$` and has no control characters: it starts with a
single `/`, does not start with `//` or `/\`, and has no backslash anywhere.

A grant is good for one host, one use and 60 s. A stolen control cookie can't mint one; only a
live relay cookie for the app host can, and that already reaches the machine. `/__whc/` paths are
handled by the gateway and never relayed (protocol.md §6.3).

**Coming back to a session.** When a relay session has ended, nobody has to go back to My machines
and open the machine again:

- Every answer the relay gives for an ended session (or no cookie) is `401` (`403` on
  `/__whc/preview`) with `x-whc-session: ended`, including a refused WebSocket upgrade. Its page
  offers **Sign in again**, a link to `https://gateway.example.net/resume/<label>?next=<path>`, where
  `<path>` is the page asked for on the app host (`/` from a preview host). A page loaded as its
  own document goes there by itself (a `refresh` meta tag); inside the installed app's frame the
  link targets `_top`, so the press moves the whole app.
- `/resume/<label>` (signed in with GitHub first if that session has ended too, as anywhere) takes
  only a relay session of the signed-in user, whose machine is still theirs; anything else goes to
  My machines. It shows that machine's usual Open form, labelled Sign in again, carrying `next` and
  the old label. The passkey step-up or session signature is exactly Open's: a stolen control
  cookie still can't open a machine. With a fresh step-up and a machine that doesn't sign sessions
  it goes on by itself, unless another site sent the browser there (`Sec-Fetch-Site: cross-site`).
  The new session has a new label, so a new origin, and enters straight at `next`; the old one ends
  (`replaced`) if it hadn't. `/app/<label>` for an ended session of the user's goes here too.
- Two `/__whc/` paths on the relay host let the relayed page's own script help, since the gateway
  never changes relayed pages. `GET /__whc/session` answers
  `{"live":true,"machine":"online"|"offline","expiresAt":…,"resume":"https://gateway.example.net/resume/<label>"}`
  or `{"live":false,"resume":…}` (`no-store`, and not counted as use), so the page can tell an
  ended session from a machine that is offline. `GET /__whc/resume?next=<path>` sends the browser
  back to `next` while the session lives, and otherwise answers as an ended session does.
- When the machine is offline, its relay page says so and reloads itself every 5 s, so it comes
  back by itself when the machine does.

**CSRF.** The control plane refuses any non-GET request whose `Origin` isn't exactly
`https://gateway.example.net`; with no `Origin`, it refuses unless `Sec-Fetch-Site` is
`same-origin`. The relay refuses WebSocket upgrades unless the `Origin` is exactly that relay
host's own origin. For other requests that aren't GET, HEAD or OPTIONS, it refuses when `Origin`
is present and isn't that origin, or when `Origin` is absent and `Sec-Fetch-Site` is present and
not `same-origin` (protocol.md §6.3). The connector then rewrites a
checked Origin to the local one (protocol.md §6.3), so Wheelhouse's own exact-Origin check
passes. A request with no Origin is forwarded with no Origin, and Wheelhouse refuses it as it
does today.

## Machines (devices)

- **Pairing** works like the OAuth device flow. The connector makes an Ed25519 key pair and sends
  the public key to the gateway. It gets back a short code, and shows it together with
  `https://gateway.example.net/pair` and, prominently, its key fingerprint. There is no clickable
  approval link: the user opens the gateway themselves, signs in and types the code shown on the
  machine's own screen or terminal. The approval page shows a prominent warning when the pairing
  request came from a different IP than the approver's, saying whether it is also a different
  /24 (IPv4) or /48 (IPv6) network, or, when one IP is IPv4 and the other IPv6, that the networks
  can't be compared. It shows the requesting IP and a rough location (country and city from
  GeoIP when available, otherwise just the IP). The user must then pick the machine's
  fingerprint from four shown in random order (the real one and three decoys). A wrong pick
  denies the pairing; only the right one enables Approve, which still needs a fresh passkey
  (protocol.md §3.3). The device's credential is its private key, which never leaves the
  machine. The gateway stores only the public key, so a database leak can't be used to
  impersonate a machine.
- **My machines** lists each device with its name, platform, Wheelhouse version, online/offline
  status, connected since, last seen, whether the machine checks sessions itself, and its active
  relay sessions. When the passkeys a machine trusts differ from the account's, its card says how
  and offers **Update trusted passkeys** ("Encryption", Phase 2). Actions:
  - **Open**: creates a relay session.
  - **End sessions**: closes every relay session to that machine.
  - **Rename**.
  - **Remove**: revokes the device, and with it every fleet's grant on it ("Machines as grants").
    Its socket closes at once with `4403`, and the connector deletes its key.
- **Sign out everywhere** ends every control session and every relay session.
- On the machine itself, the connector's off switch, unpair command and log are the local
  controls (connector-side, specified in protocol.md).

**Tests the gateway must have for pairing:**

- the `pair/start` response has no approval link field;
- approval needs the code typed at `/pair`, which takes no code in the query string;
- the mismatched-network warning is shown when the start IP differs from the approver's;
- a wrong fingerprint pick denies the pairing (the connector's poll returns `denied`);
- the right pick plus a fresh passkey approves it.

**Tests the gateway must have for preview entry:**

- a preview host with no cookie redirects a GET navigation to the app host's `/__whc/preview`,
  and answers other requests `401`;
- `/__whc/preview` mints a grant with a valid app-host relay cookie and no step-up, and refuses
  without one, for an ended session, a port outside 1–65535 or a non-numeric one, and an unsafe
  `next` such as `//x`, `/\x`, `/a\b`, `https://x` or one with a control character;
- a control cookie alone can't get a grant;
- a grant is refused when reused, expired, tampered with, presented to another host, presented
  with a different or unsafe `next`, or after its relay session ended;
- a valid grant sets the preview host's cookie and redirects to its signed `next`.

**Tests the gateway must have for sessions the machine checks** (with the reference connector):

- pairing pins the approver's passkeys, and an approval naming a passkey that didn't sign is
  refused by the machine;
- a session the gateway opens on its own, with no valid signature, is refused by the machine;
- a session signed with a pinned passkey works;
- a replayed challenge is refused, as are a signature for another session or origin, one from a
  passkey the machine doesn't trust, and one without user verification;
- a machine with pins refuses every session from a gateway that speaks only version 1;
- a pins update signed by a passkey the machine trusts only waits for approval on the machine:
  until then the pins don't change, and they change only once it is approved there (to the list the
  machine shows, which the signature doesn't cover); an update
  signed by any other passkey is refused, and so is a session signature offered as a pins one;
- an older connector, and a connector paired through a version-1 gateway, still work as before.

## Relay

- The gateway runs as one replica. It keeps an in-memory registry of `deviceId → connector
  socket` and a short cache of relay-session validity (5 s, cleared right away when this process
  ends or revokes something). Scaling out later means routing relay hosts to the replica that
  holds the device's socket, for example through a sticky hash on device id or a small
  pub/sub hop. That's out of scope for the POC.
- Browser HTTP requests become `req` streams, and WebSocket upgrades become `ws` streams, on the
  device's socket. Flow is controlled per stream, so a large download can't fill the gateway's
  memory or block other streams.
- **What the gateway never stores or logs:** request or response bodies, header values, URLs,
  query strings, or WebSocket messages. This includes Wheelhouse's `x-wheelhouse-session` token
  and its `wheelhouse.token.*` WebSocket subprotocol. Bytes go only through memory buffers bounded
  by the flow-control windows.
- **What the audit log records:**
  - for accounts: sign-in (with GitHub, and the login), account made, GitHub account linked,
    sign-out, passkey added or removed, invite created, used or revoked, user disabled, GitHub token
    revoked;
  - for devices: pairing started, approved, denied (including a wrong fingerprint pick) or
    expired, with both the requesting and the approver's IP; device connected or disconnected
    (with duration); renamed; revoked;
  - for relay sessions: opened (machine, IP, user agent), entered per host, ended (reason,
    duration, number of requests and sockets, bytes each way);
  - for hosted machines ([hosted.md](hosted.md)): created (size, and which admin if one made it) or failed to
    launch (and why), provisioned (fingerprint, IP), a refused provisioning token (IP), started,
    stopped (an idle stop also says whether it hibernated), an idle stop refused (why; at most
    hourly per machine), a hibernation refreshed before its 60-day limit, deleted.

  Users see their own activity. Admins see everyone's.

- **Connected now.** Admin > Connected now shows admins, across the whole gateway, how many people
  have a relay session open right now, how many machines are online (connected and serving), and how
  many relay sessions are open, with a short list of each: account, machine, online since, sessions
  and last activity. It reads only the gateway's live relay sessions and its machines' sockets, never
  what passes through them, and shows no addresses. Read-only. A disabled account's still-open session
  still counts, flagged as "(disabled)" in the people list, since disabling an account does not itself
  close its sockets.

## Wheelhouse-side requirements (for the connector worker)

These came from reading Wheelhouse (`cli/index.ts`, `src/hooks.server.ts`,
`src/lib/server/session.ts`, `src/lib/preview.ts`).

1. Wheelhouse accepts only a loopback `Host`, and for writes and WebSockets an `Origin` exactly
   equal to `http://<Host>`. The connector sets `Host` to the local target and rewrites a present
   `Origin` to the local origin. The gateway has already checked it against the relay origin
   (protocol.md §6.3). The `x-wheelhouse-session` token flow doesn't change: the page gets the
   token from its own layout data.
2. Previews are reported as `http://localhost:<port>/…` and shown in an iframe as-is. Over the
   relay those URLs would point at the viewer's own machine. The connector passes
   `X-Wheelhouse-Remote-Preview: https://<label>-p{port}.gateway.example.net`. Wheelhouse must
   expose it to the client, and in remote mode map `http://localhost:<port>/path` and
   `http://<port>.localhost:<whport>/path` to that template. Only ports Wheelhouse knows as
   previews (task previews, forwarded second-mate previews) may be reached. The connector
   enforces that list, not the gateway.
3. The terminal WebSocket sends its token as a subprotocol (`wheelhouse.token.<t>`). The
   `ws` message carries subprotocols through unchanged.
4. SSE (`/api/events`, `/api/firstmate/chat`) and uploads (25 MiB) fit the protocol limits.
5. The connector must refuse `/api/wheelhouse/restart` over the relay.
6. Recommendation: run the connector in the `wheelhouse open` watcher process, not the forked
   server child. The tunnel then survives server restarts (the per-process session token
   changes, and pages reload as they already do).
7. Not in phase 1: MCP app sandboxes (ephemeral loopback servers that require `?host=` to be a
   loopback origin) and the shared-review plugin's loopback-only peek. Through the relay they
   show as unavailable.
8. CLI shape: `wheelhouse remote connect` (starts pairing, prints the short code, the pairing
   URL and the fingerprint, and polls until approved), `wheelhouse remote status`,
   `wheelhouse remote disconnect` (unpairs via `/v1/device/unpair` and deletes the key) and
   `wheelhouse remote run` (headless mode for servers), plus a settings toggle in the Wheelhouse
   UI (protocol.md §3.5). Configuration goes under `$WHEELHOUSE_CONFIG_DIR/cloud/`. The private key is a 0600 file
   there, or in the macOS Keychain (service `wheelhouse-cloud`) as the Discord gateway token
   already is.
9. Protocol version 2 (protocol.md §2.1, §3.2, §6.6): pin the passkeys an approval names after
   checking its signature, show their names and fingerprints next to the machine's own, issue and
   check a purpose-tagged challenge for every session and pins update, and refuse every stream of a
   session that no pinned passkey signed. Keep the pins with the device record, so only re-pairing,
   or a signed update the user approves on the machine, changes them. Show a waiting pins change on
   the Remotes page, in Settings → Cloud and in `wheelhouse remote status`: the trusted and proposed
   fingerprints, with **Approve** and **Reject**. These are local only, refused over the relay.

## Installed app

The control plane is a web app people can install: on a phone it puts a gateway icon on the
home screen that opens on My machines. The relayed Wheelhouse can't be the installed app, because
its address is new for every relay session and stops working when the session ends.

- `/manifest.webmanifest`: named for the service (`BRAND.name`, see hosted.md "Naming"),
  `start_url` `/machines`, scope `/`, standalone, and the icons in `static/` (the gateway mark).
  Pages link it and carry the iOS
  home-screen tags.
- `/sw.js`, the service worker, keeps only the static shell: the files in its `SHELL` list and the
  `/offline` page, fetched without cookies when it installs. Every other same-origin GET page goes
  to the network and, if the network fails, gets the offline page; nothing it returns is stored.
  It doesn't touch anything else: POSTs (passkey ceremonies, forms), `/v1/` (the connector's
  pairing API), `status.json` polls, and every other origin, relay and preview hosts included.
  The gateway fills in a hash of `static/` as the worker's version, so a deploy that changes the
  shell replaces the cache.
- The CSP adds only `manifest-src 'self'` and `worker-src 'self'` (and `media-src 'self'` for the
  homepage's videos).
- **A machine opens inside the app.** The relay host is another origin, so navigating the app to
  it would leave the app's scope: Android shows out-of-scope pages under a bar with the address,
  and an iPhone home-screen app shows its own browser bar. So in the app (`display-mode:
  standalone`, or `navigator.standalone` on iPhone), `pwa.js` marks the Open form `view=app`.
  Open then redirects to `/app/<label>#ticket=…` instead of the relay host. That page frames
  the relay host full screen, so the app's window stays on the control plane. Its script loads
  the frame from `https://<label>.gateway.example.net/__whc/enter?ticket=…`, the usual
  single-use ticket hand-off, then removes the ticket from the address. A reload loads the relay
  host's root and gets in with the relay cookie. The ticket travels in the fragment, so it never
  reaches the control plane's logs. `/app/<label>` serves only a live relay session of the
  signed-in user; anything else redirects to My machines. Outside the app, Open goes to the
  relay host as before.
- The relay keeps its own origin and cookie, so isolation is unchanged: the frame is
  cross-origin to the control plane, and neither can read the other. The relay cookie is
  SameSite=Strict, and the browser still sends it inside the frame, because the control plane
  and the relay host are the same site. The frame page's CSP adds `frame-src` for that one relay
  host. Its Permissions-Policy allows the microphone for the page itself and that relay host
  only (a page can delegate only what it has; Wheelhouse's dictation needs it), and the frame is
  allowed the clipboard, fullscreen and Web Share. Relayed responses pass through unchanged. The
  gateway's own relay pages ("This session has ended" and the like) allow framing by the
  control plane as well as `'self'`, so they still show inside the app; their links target
  `_top`.
- Two other ways were considered. Manifest `scope_extensions` ships only on desktop Chrome:
  Android and iOS ignore it. It also takes a fixed list of origins, while relay hosts are random
  for each session. A path on the control plane's own origin would put relayed pages on the
  gateway's origin, where their scripts could use the user's control session, so it was ruled
  out.
- Sign-in is unchanged. An iPhone home-screen app has its own cookies, separate from Safari, so
  the first launch signs in with GitHub once. After that the app opens signed in for as long
  as the control session lasts (30 days absolute, 7 days idle; see "Sessions").
- My machines shows a dismissible "Add to home screen" hint to phones not running the app:
  the Share steps on iPhone, an Install button on Android when the browser offers its prompt.

## Encryption

**Phase 1 (this POC):** TLS from the browser to the gateway and from the connector to the
gateway. The gateway decrypts and relays in memory and never stores or logs payloads. The trust
assumption, stated plainly: someone who controls the gateway can read relayed traffic and inject
requests into open sessions. To limit that:

- device keys are never on the server;
- the connector shows every relay session locally and can turn the cloud off;
- the connector refuses targets outside its preview allow-list;
- the gateway runs with restricted pod security, no service-account token, and a default-deny
  NetworkPolicy.

**Phase 2, connector-verified users (protocol version 2):** the machine checks each session
itself, so the gateway is no longer the only thing standing between the internet and a terminal.
A compromised gateway can no longer open sessions by itself. It can still read and inject into
traffic of sessions the user opens. The protocol is in [protocol.md](protocol.md) §2.1, §3.2 and
§6.6.

- **Pinning.** Pairing asks the connector for a fresh challenge, and approving signs it with the
  user's passkey, however recently they signed in. The connector checks that signature and pins all
  of the user's passkey public keys, and Wheelhouse shows their names and fingerprints. The approval
  page and the Account page show the same fingerprints. Pinning trusts the gateway once, at the
  approval, while the user is at the machine typing its code.
- **Opening.** When the user opens the machine, the connector issues a challenge for the new
  session. The browser signs it with the passkey (RP ID `gateway.example.net`), and the connector
  checks the signature itself: a pinned key, this challenge, the gateway's origin and RP ID, and the
  user verified. Only then does the gateway create the relay session. The same signature is the
  gateway's step-up, so opening takes one passkey prompt, every time. The connector refuses every
  stream of a session it didn't verify, and stops serving a verified one 30 days after it was signed,
  or once it has gone 12 hours without a stream, whatever the gateway says. Those limits used to be
  a flat 8 hours: the longer one means a compromised gateway could keep using a session the user
  opened for longer, as long as it keeps it busy. When the machine stops serving a session, it tells
  the gateway (`session.expired`), which ends it so Sign in again can open a new one. Each
  challenge works once, so a replayed signature is refused. Each one also starts with a tag naming
  its purpose (pairing, session or pins), so a signature made for one purpose never counts for
  another.
- **Rotation.** Adding or removing a passkey on the account doesn't change what a machine trusts.
  My machines shows the difference, and **Update trusted passkeys** has a passkey the machine already
  trusts sign a request for the account's new list. The machine then holds the change until the user **approves
  it on the machine itself**, in Wheelhouse, which shows the new fingerprints; it expires after an
  hour. Meanwhile My machines says it is waiting for approval on the machine, then shows the
  outcome. A new passkey can't add itself, and a change the user didn't start stops at the machine's
  own approval screen. But a re-pin is a trust-on-first-use event, like pairing: the signature
  doesn't cover the list, so when the user starts one and approves it, the machine trusts whatever
  fingerprints it shows at that moment, and a compromised gateway can choose that list. So check the
  new fingerprints against the passkey or authenticator itself, or a device you trust, never against
  a page the gateway serves. A removed passkey stays trusted until that update is approved, so
  remove a lost passkey, then update and approve on every machine. When no trusted passkey can sign
  any more, pair the machine again.
- **Hosted machines** pin their owner's passkeys from first boot, from the user data that also
  carries their provisioning token, so the gateway that made a machine is trusted at its creation and
  not after ([hosted.md](hosted.md), "Who can reach a hosted machine"). The computers that may reach
  one over SSH are a list the owner's passkey signs, which the machine checks; the signature covers
  the list itself, and each list is numbered, so an old one can't come back (protocol.md §6.8).
- **No silent downgrade.** A machine with pinned passkeys refuses every session that wasn't signed,
  including every session from a gateway that speaks only version 1. A machine paired before
  version 2, or through a version-1 gateway, has no pins. It serves sessions as before, and both
  Wheelhouse and My machines say so; pairing it again turns checking on.
- **What stays trusted.** The browser code that does the signing comes from the gateway. A
  compromised gateway could therefore show a passkey prompt the user doesn't expect, for example in
  place of a sign-in, and use that signature to open one session. It can't do this without the user
  completing a passkey prompt. A borrowed signature alone can't change what a machine trusts, because
  a pins change also needs the user's approval on the machine. That approval only stops changes the
  user didn't start: a re-pin the user starts and approves trusts the fingerprints the machine shows,
  which a compromised gateway can choose, just as at pairing. Protocol v3 requires a Wheelhouse client trusted independently of the gateway; until that client is installed and using the sealed routes, ordinary browser sessions remain readable and injectable by the gateway.

**Phase 3, protocol v3:** the connector advertises a fresh X25519 target key signed by its pinned Ed25519 device key. A trusted local/installed Wheelhouse client creates one X25519 session key per relay session, has the opening passkey signature bind it to that session, and seals HTTP and WebSocket application payloads with AES-GCM keys derived per stream, binding device/session/stream/direction/sequence in authenticated data (protocol.md §11.2). The Gateway forwards ciphertext only. The current runtime exposes the sealed HTTP/WebSocket routes and client crypto API, blocks v3 plaintext relay, and keeps v1/v2 compatibility. The Wheelhouse UI/client must consume this API from a trust path independent of gateway-served code before ordinary browser sessions can claim E2E; the gateway repo does not ship that UI integration.

**Phase 4, machine-terminated origins (in progress; see protocol.md §12 for build status):** the goal is that
the gateway can neither read nor change what passes between a browser and a machine, holds nothing
that lets it drive a session, and can attack one only by an action that leaves a public record.

- *What is at stake.* The terminal, which is a shell on the machine; the agent chat, which takes
  commands; files, Vault values shown in the UI, uploads and previews; Wheelhouse's own session
  token; and starting, stopping and launching work.
- *Who it is against.*

  | | Adversary | What Phase 4 does |
  |---|---|---|
  | T1 | Someone inside the running gateway: the pod, the database, the ingress | Prevents reading and injecting: the gateway holds no key or session token for a machine's origin |
  | T2 | A malicious or coerced operator, who also controls DNS, certificate issuance, the hosted image and releases | Makes an attack on a session need a publicly trusted certificate, which is logged in CT and which the machine looks for |
  | T3 | A network attacker on either leg | Unchanged: TLS on both legs, now end to end |
  | T4 | Look-alike and phishing hosts | A passkey signed on any host but the machine's own origin is refused by the machine |
  | T5 | Anyone on the internet who reaches a machine's sign-in | A small static pre-sign-in surface, rate-limited at the gateway and the machine |

- *Where Phases 2 and 3 leave a browser.* The gateway can't open a session or change pins or mate
  lists by itself, but it reads every byte of a session the user opens, can inject requests into
  it, and serves the script that asks for the passkey. Protocol v3's sealed relay hides traffic only
  from a client trusted independently of the gateway. It binds that client's session key into the
  session's passkey signature (`whc-session-v3`, protocol.md §11.2), so that the gateway's state alone
  can't seal requests into the session, but the client has to be one installed outside the gateway's
  reach: a browser page isn't. Encryption in a page the gateway
  serves protects nothing against the gateway, which can change the page.
- *How.* Each machine has a stable origin, `https://<mlabel>.m.gateway.example.net`, with previews
  on `p<port>.<mlabel>.m.gateway.example.net`. The machine makes that origin's TLS key and keeps it;
  the gateway gets it a certificate from the machine's CSR and then only reads the ClientHello's
  server name and pipes the encrypted bytes to the machine over the connector socket. The machine
  serves its own passkey sign-in, which checks that the passkey signed on the machine's own origin,
  and owns the session cookie, the CSRF check and the preview grants. The gateway can't sign in by
  relaying the user's prompt, because the signature names the origin it was made on. Once a machine
  turns this on, it refuses the plaintext relay itself, whatever the gateway says.
- *The gap left, made visible.* Whoever controls DNS can get a trusted certificate for a machine's
  name with a key of its own and sit in the middle. Browsers accept only certificates logged in
  public Certificate Transparency logs, and each machine watches those logs for its own names and
  raises an alarm on the machine at a key it didn't make. That makes such an attack public and
  detectable rather than silent; it doesn't prevent it. A native client can pin the device key and
  use the sealed relay instead.
- *What the gateway still sees.* The user's IP address, which machine (the server name), when, and
  how much: not paths, headers, cookies, bodies or which user is signed in. Machine labels, and how
  many machines use this, become public in CT logs.
- *Not covered.* A compromised browser or machine; a malicious Wheelhouse or connector release
  (that needs signed, reproducible releases); a hosted machine's first boot, whose image and pinned
  passkeys come from the operator (hosted.md, "Who can reach a hosted machine"); and whoever holds
  the hosted machine's cloud account, who can read its disk.
- *What changes for users.* Opening a machine takes one passkey prompt, on the machine's own page;
  Open on the gateway only wakes the machine and goes there. The machine's address no longer changes
  for each session, so it can be bookmarked and installed as an app ("Installed app"). When the
  machine is offline the browser sees a failed connection, not the gateway's offline page, unless
  the machine's own service worker shows one.

**Optional native mTLS:** `wheelhouse-gateway start --init-ca` bootstraps a root and constrained online intermediate. A separate configured native TLS listener issues 24-hour device-bound client certificates only after device-key CSR proof and passkey step-up; rotation/revocation closes live sockets. mTLS identifies the transport peer and is orthogonal to E2E. It is off by default. The current k3s/Traefik HTTP-termination route cannot carry client cert identity; expose the native listener directly or use TLS passthrough.

## Limits (POC)

- Each user can have up to 10 devices and 10 active relay sessions, the `beta` plan's `remotes`
  limits ("Entitlements").
- Per connection: 256 concurrent streams, 32 MiB request body, 60 s to response headers, 5 min
  idle on HTTP streams.
- All other limits are listed in protocol.md §8.

## Build and stack

TypeScript, Node 22, `node:http`, `ws` and `@simplewebauthn/server`. Postgres runs through `pg`
in production and PGlite (in-process) in tests, so `npm test` needs no services. Pages are
rendered on the server without a framework, behind a strict CSP and with only `self` scripts. It
stays a small Node server rather than SvelteKit because the relay needs raw upgrade and streaming
control on the same listener. See the [installation guide](deploy.md) for deployment.

## Order of work

1. This design and [protocol.md](protocol.md), as a small PR, so the connector work in Wheelhouse
   can start.
2. The gateway: accounts, passkeys, invites, pairing, My machines, relay, audit, admin.
3. The reference connector stub, plus an end-to-end test (stub connector + fake local server,
   HTTP and WebSocket through the relay).
4. The k3s deploy (`deploy/`, docs/deploy.md).

On the Wheelhouse side, the connector worker can start after step 1, in parallel. The pending
`wheelhouse open` setup change goes first, because the connector hooks into that command.
