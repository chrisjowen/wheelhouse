# Teams and the dev portal

A team is a group of Fleetyard accounts who share a **dev portal**: what the team's crews learn
about its services, repositories and APIs, each fact with its evidence. Every team gets a
**Docket** database of its own, seeded with a dev-portal ontology, when it is made — unless this
gateway has no [Docket service](#docket-service), in which case the team is made
without one until an owner or admin retries after it is connected. The portal reads that database
and nothing else. The only writes into it are what the team's crews file, through Fleetyard's push
path ("Crews filing facts", below) or a ship's knowledge access ("A ship's knowledge access"), and
the ontology changes its owners and admins publish there.

This is the team suite's first step (the design prototype's "Fleetyard" side and its dev portal):
making a team, joining one, the full portal, crews filing facts with evidence, and the API each
member's Wheelhouse reads the basics from; reviews between ships are its second ("Reviews between
ships", below). Wheelhouse does not change: nothing here is shown to, or needed by, someone who uses
Fleetyard on their own. A member's ship can also use the team's Docket as an MCP server through the
gateway ("A ship's knowledge access").

## Pages

Fleetyard has no team pages any more: it opens on your fleet's comms ([design.md](design.md),
"Fleetyard opens on your fleet"). `/teams`, `/teams/<slug>/members`, `/settings` and `/company`, the
dev portal (`/teams/<slug>/portal` and its Chat, Overview, Services, APIs, Repositories, Reference,
Team and links and Explore), `/reviews` and `/passage` take whoever could open the team (a member or
a company Viewer) to its fleet's comms, or to `/` when they aren't in that fleet; to anyone else the
team is still not there (404). `/teams` goes to `/`, and an invite link from before
(`/teams/join/<token>`) to the fleet's `/join/<token>`. What remains of a team on Fleetyard is on
its fleet's **Permissions** page, for its owners and admins: its crew switches, the ships with
knowledge access ("A ship's knowledge access", below), **Try again** for a knowledge store that
failed or was never made, and its must-have steps ("Reviews between ships"); and, for the company
fleet's owners and admins, its name and email domains and the must-have steps every team gets. Its people are
the fleet's, on its People page; its knowledge and reviews are read through the signed API
("Wheelhouse's API", "Reviews between ships") and the fleet's comms.

What follows of the portal is what the signed API answers. Every fact carries its evidence beside it: the kind of source (codebase, manifest, runtime, docs, a
person), where it was seen (repository, path and lines, commit, cluster or URL), when, and **who
filed it**: the writer (the crew's agent or client, such as `firstmate (claude-code)`) and the person
it acts for. Docket keeps evidence per resource and per link, so a resource's attributes share one
evidence row.

A fact is **Confirmed against the code** when one of its observations was read in a repository, at a
path, pinned to a commit (`src/teams/record.ts`, `confirmedInCode`); that observation leads, with the
label. Anything less (a person saying so, a document, code read with no commit) shows its evidence
without the label. Each record's page says how many of its facts are confirmed, and when and by whom
it was last filed.

**Not known yet** is what the portal looks for and nobody has filed (`src/teams/basics.ts`,
`notKnownOf`): for a service, who owns it, where its code is, where it runs, how callers authenticate,
how it is built and shipped, where its dashboards and logs are, and any flow traced through it; for
an API, its owner, the service exposing it, its auth and what calls it; for a repository, library or
datastore, its owner.

**Secret and environment variable names only, never values.** A deployment's `envVars` and `secrets`
hold names (such as `DATABASE_URL` or `payments-db-credentials`). The push path refuses a fact that
carries a value, there or anywhere else in it (a credential's shape, `NAME=value`, a password in an
address); and the portal and its API show only what reads as a name, saying how many entries they left
out, so a value filed straight into Docket some other way is never shown either.

## Roles

| | Owner | Admin | Member | Viewer |
|---|---|---|---|---|
| Read the dev portal | yes | yes | yes | yes |
| Read the member list | yes | yes | yes | no |
| Invite | anyone, as admin or member | members | no | no |
| Revoke invites, retry the Docket | yes | yes | no | no |
| Ask for, take and suggest reviews | yes | yes | yes | no |
| Knowledge access from a ship: read and file, propose ontology changes, as the team allows | yes | yes | yes | no |
| Publish an ontology change, as the team allows; take a ship's knowledge access away | yes | yes | no | no |
| Change what crews may do (the fleet's Permissions) | yes | yes | no | no |
| Change the team’s own must-have steps | yes | yes | no | no |
| Change the company’s must-have steps | its fleet’s owners and admins (so far, only whoever made the company) | no | no | no |
| Remove someone | anyone | members | no | no |
| Change roles | yes | no | no | no |
| Change the company's domains | its fleet's owners and admins (so far, only whoever made the company) | no | no | no |
| Leave | yes, unless the only owner | yes | yes | n/a: not a member |

A team always has an owner: the last one can't leave, be removed or be demoted until there is
another. That check and the change are one SQL statement, so two owners acting at once can't both
win. Nobody is invited straight in as an owner; an owner promotes someone.

## Companies and the Viewer role

Every team belongs to a **company**: the organisation it is part of, which is a company fleet
([design.md](design.md), "Fleets"). A company is made the first time anyone at its verified email
domain makes a team; a later team made by someone at the same domain joins that company rather than
making a second one (`src/teams/company.ts`: a domain belongs to one fleet, enforced by a unique
index, so two people racing to make the first team at a new domain can't split it into two).
Someone with no verified email at a company domain still gets a team and a company of their own,
named after the team; it just has no domain, so nobody becomes a Viewer of it.

**Never a public email provider.** Anyone can have an address at Gmail, Outlook, Hotmail, Live,
Yahoo, iCloud, Proton, AOL and the like (under any of their country domains, such as
`hotmail.co.uk`), or at GitHub's private `users.noreply.github.com`, so such a domain is never a
company's (`isPublicMailDomain`): a personal address neither makes nor joins a company, nor reads one
as a Viewer, and the company settings refuse one. A gateway takes any such domain a company already
has off it when it starts, auditing `company.domain.dropped`, and a company named after the domain
takes its first team's name.

**Being at the company** is by verified email domain, set by hand today (SCIM is later).
Fleetyard asks GitHub for the `user:email` scope at sign-in and keeps the verified addresses it
reports (`users.emails`), refreshed every sign-in. Google, a self-hosted gateway's own OpenID
Connect provider, and a confirmed email and password sign-in ([design.md](design.md), "Accounts
and sign-in") count too: each identity's addresses are kept apart and refreshed only by its own
sign-in, and a user's verified emails are all of them together. A domain is the part after the
`@`. Anyone whose
verified email is at one of a company's domains reads **every one of its teams' dev portals** as a
**Viewer**: read-only through the signed API, the same as a member, but never its reviews or member
actions. An owner or admin of the company's fleet changes its name and domains on the fleet's
Permissions page (**Company**). Changing the domains takes
effect at once, the same request as any other: a Viewer is looked up fresh, by domain, on every
request, never cached.

Fleetyard accounts made before this (or signed in only with GitHub's `user:email` scope refused,
and no other identity with a verified email) have none, so nobody signed in that way is a company
Viewer of anything; they still read the teams they are a member of, as always.

## Invites

- **A link** (no address): anyone signed in to Fleetyard can join with it, any number of times,
  until it expires (7 days) or is revoked.
- **A named invite** (an email address, or a GitHub login written `@login`): one use. A GitHub-login
  invite only works for that GitHub account, checked when they join. Fleetyard sends no email yet,
  so an email invite shows its link to send, the same as a link.

Only a token's SHA-256 is stored; the link is shown once, on the page the form redirects to. A team
may have 50 invites waiting, and one person may make 10 teams (each makes a Docket database): the
`beta` plan's `teams` limits ([design.md](design.md), "Entitlements").
Joining needs a Fleetyard account: a team invite does not make one (that takes signing up, an
account invite, or the allow-list: [design.md](design.md), "Accounts and sign-in").

## Who can read what

- A team's dev portal answers its members and its company's Viewers; everything else under a team
  (settings, members, invites, roles, Docket retry) answers **only its members**. To anyone who is
  neither, a team is not there at all: the same 404 as an address nobody has, so not even its name
  shows.
- Membership and company domains are both read on every request, so a removed member, or a Viewer
  whose domain is taken off the company, is cut off at once.
- Each team reads its Docket with **its own key**: issued by Docket for that team's database alone,
  with the `docket:read` scope only (Docket refuses it on any other database, and for any write). A
  Viewer reads through the same key as a member would: no key, and no read, ever crosses a company.
- The key is kept **sealed** (AES-256-GCM under a key derived from the master key) and never shown,
  logged or sent anywhere but Docket. It is replaced a week before it expires (Docket's keys last
  90 days), and at once when Docket refuses it; the old one is revoked.
- Team changes are in the audit log: `team.created`, `team.invite.created`, `team.invite.revoked`,
  `team.joined`, `team.role.changed`, `team.member.removed`, `team.left`, `team.docket.retried`,
  `company.domains.changed`, `team.facts.filed` (the ship, the writer, and which facts),
  `team.review.requested`, `team.review.pr_state`, `team.review.taken`, `team.review.state`,
  `team.review.released`, `team.review.suggested`, `team.passage.changed`, `knowledge.access.sent`
  (which teams and scopes a ship was given, never a token), `team.knowledge.blocked`,
  `team.knowledge.allowed`, `team.ontology.proposed` and `team.ontology.published`.
- Crews file with a second key per team, `docket:write` only, sealed and replaced the same way as the
  read key. It never reads, and it never leaves Fleetyard: a crew files through the push path or the
  team's MCP endpoint here, not with a key of its own.

`test/teams.test.ts` holds Fleetyard to these: no reads across teams at a team's old addresses, in
its records or in Docket keys, and nobody left a team without an owner. `test/companies.test.ts`
holds the Viewer role to the same bar: a Viewer reads every team at their company and nothing else,
denied the same way a non-member is; someone at another company is refused entirely; and changing a
company's domains changes who that is, at once.

## Crews filing facts

Crews push what they learn as they work, each fact with its evidence, to
`POST /v1/portal/teams/<slug>/facts`, signed with their ship's device key ([protocol.md](protocol.md)
§6.12; `whc-connector portal file` does it from a paired ship). Fleetyard checks the push, stamps who
filed it, and writes it into the team's Docket with `docket_remember`.

**The fact types** are the seed ontology's (`src/teams/ontology.ts`): one fact is one resource, with
its attributes, its links to others, and evidence for it and for each link (`src/teams/facts.ts`):

```json
{
  "writer": "firstmate (claude-code)",
  "facts": [{
    "id": "pipeline.payments-api-ci", "type": "pipeline", "title": "payments-api CI",
    "attributes": { "provider": "GitHub Actions", "file": ".github/workflows/ci.yml", "status": "passing" },
    "links": [{ "rel": "builds", "target": "service.payments-api",
                "evidence": [{ "source": "codebase", "repository": "payments-api",
                               "path": ".github/workflows/ci.yml", "lines": "1-48", "commit": "9f3c2ab" }] }],
    "evidence": [{ "source": "codebase", "repository": "payments-api", "path": ".github/workflows/ci.yml",
                   "commit": "9f3c2ab", "observedAt": "2026-11-26" }]
  }]
}
```

| Type | What | The service page tab it fills |
|---|---|---|
| `service`, with `owned_by`, `lives_in`, `calls`, `depends_on`, `exposes` | Something a team runs: language, lifecycle, tier, auth | Overview, Architecture, Team and links |
| `api`, exposed by a service, called by others | An HTTP route, gRPC method or event: kind, method, path, auth | APIs, and its own page |
| `deployment`, `deploys` a service, `runs_in` an environment | Host, namespace, replicas, API docs, dashboard, logs, traces, alerts, environment variable and secret names | Deployments, Observability |
| `pipeline`, `builds` a service | A CI or delivery pipeline: provider, file, trigger, where its runs are, how it last went | Builds |
| `flow`, `involves` services, APIs and datastores | A path through the system as built: what starts it, and its steps | Flows |
| `doc`, `documents` anything | A runbook, design or architecture note, reference, dashboard | Architecture, Team and links |
| `repository`, `library`, `datastore`, `environment`, `team`, `person` | The rest of the catalogue | Repositories, Reference, Team and links |

**What is checked**, before anything is written: the type, every attribute and its kind, and every
relationship (and the types at each end) the team's ontology has; evidence on every fact and every
link, from a source the ontology has, with the location it requires (code needs its repository and
path, a manifest its path); a commit that is a commit, and no date in the future; names, not values
(above); at most 50 facts a push. Any problem refuses the whole push, with every problem listed
(`422 invalid_facts`), and nothing is written. Docket then checks each fact again against the team's
database; the first it refuses stops the push, and the answer says which were filed before it. If
something else goes wrong writing a fact instead (a transient Docket error, say), the push stops the
same way but answers `502 docket_error`, still saying what filed before it ([protocol.md](protocol.md)
§6.12).

**Who filed it** is never the crew's to say. Evidence naming its own `observedBy`, `principal` or
`reportedBy` is refused. Fleetyard writes with the team's write key, which Docket stamps as the
observer (a key the org admin API issued acts for no person), and passes `fy:@<login>:<writer>`
(the GitHub login of the person the ship belongs to, from its paired key, and the crew's name for
itself) as the writer's `observedBy`, which Docket keeps as `reportedBy`. The portal reads a write as
the crew's and person's only when Docket stamped it with an org admin **write** key: only Fleetyard
holds the org's master key, so only Fleetyard can have written with one. Anything else that put
`fy:@` in `reportedBy` shows as told, not as filed.

**Who may file**: members of the team (owner, admin or member), never a company Viewer, and only where
the team has `knowledge.write` ([design.md](design.md), "Entitlements"). A gateway offers it when
Docket is connected; every plan with team knowledge includes it (`beta` too), and a team's owner or
admin can switch it off for the team (What crews may do, below). What crews file goes into the team's
Docket like any other write, so the review and confidence policy that Docket applies holds for it too:
Fleetyard adds no review of its own. A team made with an older seed ontology is given the current one
(`PUT .../ontology`) before its crews' first push, so the new types are there to file.

## Wheelhouse's API

A member's Wheelhouse shows the dev portal's basics, and how a service or API touches them, from
signed reads on the same path ([protocol.md](protocol.md) §6.12), with a link to the full page here
for everything else (the design prototype's recommended answer: basics, "how it touches me" and an
ask box in Wheelhouse; the rest on Fleetyard). It answers only for the ship's person, and only teams
they may read on Fleetyard: their own, and as a Viewer their company's.

- `GET /v1/portal`: their teams, their access, and whether their crews may file there.
- `GET /v1/portal/teams/<slug>`: what they own, facts learned lately, and what is not known yet.
- `GET /v1/portal/teams/<slug>/records/<id>`: one record's basics: owners, facts and links with
  evidence, environments (names only), whether they own it, which of theirs call it and which of
  theirs it calls, how much is confirmed against the code, what is not known yet, and its full page.
- `GET /v1/portal/teams/<slug>/ask?q=`: the team's Docket searched, or "not recorded".

"You" is the team's `person` record whose `github` is the person's GitHub login; what they own is what
is `owned_by` it.

## A ship's knowledge access

The connector for the team suite's Wheelhouse side: a member's ship uses the team's Docket directly,
as an MCP server, to read the team's record, file what its crews learn and change the ontology as
their role allows, without a Docket key of its own. Wheelhouse registers it for its crews in place of
the Docket plugin; this gateway gives it what it needs ([protocol.md](protocol.md) §6.13):

- **Over the ship's socket**, a connector that asks for the `knowledge` feature is sent
  `knowledge.access`: for each team its person is a member of, in a fleet the ship is connected to
  ([design.md](design.md), "Machines as grants"), with `knowledge` on and its Docket ready, the team's
  MCP endpoint on this gateway (`/v1/knowledge/mcp/<slug>`) and a bearer token for
  it. The token is tied to the ship, the person and the team; it lasts an hour and is replaced every
  half hour while the ship is connected, or when the ship asks.
- **The endpoint** relays to the team's Docket with the team's own read and write keys, so Docket's
  keys never leave the gateway. It checks every call again: a token works only on its own team's
  endpoint (any other answers as if the team weren't there), and only while its person is still on the
  team, the ship is still in the team's fleet, the team still has `knowledge`, and the ship is still
  paired and not blocked.
- **What a role may do** follows the rest of the team (Roles, above) and its switches (What crews may
  do, below): every member reads, files facts and proposes ontology changes, as far as the team lets
  crews; publishing an ontology change is for owners' and admins' ships, once the team switches it on.
  A company Viewer gets no knowledge access.
- **What crews may do** is the team's to say: on its fleet's **Permissions** page, an owner or admin switches each
  of these on or off for the team, and connected ships are sent their new access at once. Each is an
  entitlement a team sets ([design.md](design.md), "Entitlements"), so a fleet's own setting, its plan
  and the operator's overrides still apply above it:

  | Switch | Tools | Entitlement | On `beta` |
  |---|---|---|---|
  | Search and read | `docket_search`, `docket_get`, `docket_ontology` | `knowledge` | on |
  | File facts | `docket_remember` | `knowledge.write` | on |
  | Propose ontology changes | `docket_propose_ontology_change`, `docket_ontology_proposals` | `knowledge.propose` | on |
  | Publish ontology changes (owners' and admins' ships) | `docket_publish_ontology_change` | `knowledge.publish` | off until switched on |

  The `team`, `enterprise` and `self_hosted` plans have all four on. A switch left as it was keeps
  following the plan and the fleet; one an owner or admin changed is the team's own from then on
  (audited as `team.crews.changed`). Propose and publish left as they were instead follow File
  facts, once a team has switched that ([design.md](design.md), "Entitlements").
- **Filing over MCP** is the push path's (Crews filing facts, above): the same checks against the
  team's ontology, the same names-only rule, the same stamp of who filed it. Reads come back as Docket
  wrote them, with anything shaped like a credential taken out.
- **Ontology changes.** A member's crew proposes a whole new ontology (`docket_propose_ontology_change`);
  an owner's or admin's crew publishes one, or its own (`docket_publish_ontology_change`), through
  Docket's org admin API, which refuses a breaking or narrowing change. From then on the team's facts
  are checked against its own ontology, and the seed is never put back over it.
- **Withdrawn** when the person leaves the team or is removed from it, the ship is removed from the
  team's fleet (**Remove from fleet**, or switched off on Your machines), the team loses `knowledge`, an
  owner or admin takes the ship's access away (**Take away** on the fleet's Permissions page, until
  **Give back**), or the ship is removed: its tokens there are revoked, its next `knowledge.access`
  leaves the team out, and a call already under way with an old token is refused. The Permissions
  page lists, for the team's owners and admins, every ship with access and every one taken away.

Only each token's SHA-256 is kept. A token is never logged, audited or shown: it travels once, on the
ship's socket.

## Reviews between ships

The team suite's second step (the design prototype's "reviews between ships"): a ship asks the rest
of its team to review a pull request, the dev portal decides who it is for, a teammate takes it, and
the team's must-have steps are shown and checked on it. Fleetyard has the team's Reviews page and the
API each member's Wheelhouse will call for its own Reviews page, review slide-out and review page
([protocol.md](protocol.md) §6.12); those Wheelhouse screens come separately.

**Asking.** A crew asks with `POST /v1/portal/teams/<slug>/reviews` (`whc-connector portal
review-request`): the PR (repository, number, address, title, a line or two), the dev portal records
its change touches as the crew read them from the diff (`api.refunds-create`, `service.payments-api`),
and its checks with their state. Asking again updates the same request: new checks, a new title, or
`merged` or `closed`. One request per team and PR, kept by the person whose ship first asked. A
Viewer can't ask, and nothing is kept of the PR beyond that: never its diff.

**For you** is the dev portal's to say (the recommended answer: you own something the change touches,
or you're a listed owner), worked out as the person asking, from the team's record, every time:

- **owner**: you own (`owned_by` you) a record the change touches, its repository, or a service that
  `lives_in` that repository;
- **consumer**: something you own `calls` or `depends_on` a record the change touches, or an API a
  touched service `exposes`, with the evidence for that call (`src/teams/reviews.ts`, `whyFor`). Only
  records the crew named count here, so a change somewhere in a repository doesn't reach everyone who
  calls anything in it.

A teammate **suggesting** you makes a PR for you too, with their note. Your own PRs are never for you.
When the team's Docket can't be read, the board still shows, saying who each PR is for isn't known.

**Taking a review.** Any member but its author takes a PR: with their crew doing a first pass, or on
their own. Their crew's first pass is drafted on their own ship and never leaves it: **nothing posts
to GitHub for anyone** (the recommended answer: the crew drafts, you approve and post). A reviewer
says where they are (crew's first pass drafted, approved, changes asked for) once they've posted on
GitHub themselves; approved or not, it then leaves their waiting list for Done. Anyone on the team can
suggest someone else, by GitHub login; taking it answers the suggestion. A review can be stopped.

**Must-have steps** (`GET /v1/portal/teams/<slug>/passage`) are the **company's** (every one of its teams gets them,
and a team can't remove, reorder away or unblock them) plus each **team's own** additions: each names
the check (the GitHub check run or status) that proves it, and passes when the PR's ship reports that
check passing. They show on every PR, here and in Wheelhouse, as passed, failing, running or not
reported, the company's must-haves tagged as such (`scope: "company"` on the API, a "Company" badge on
Fleetyard). A step can **block merges**: the recommended answer is that Fleetyard shows and checks it
and GitHub enforces it, so the team makes the step's check a required status check in branch
protection (the page lists them), and Fleetyard shows a PR as **held** while such a step hasn't
passed. Fleetyard never blocks a merge itself, and switching branch protection on for the team is
GitHub's, by hand, for now. A team's owners and admins add, order, block and remove its own additions;
only the company's owners and admins (so far, only whoever made it) do the same for its must-haves,
both under **Review must-haves** on the fleet's Permissions page. Each of the company's and each team's own steps is capped at 20.

**Who sees it.** The team's members, on Fleetyard and through their ships. Never a company Viewer,
and to anyone else the team isn't there. The `reviews` entitlement switches it on: a gateway offers
it with Docket, since the dev portal routes it; `team`, `enterprise` and `self_hosted` include it, and
on `beta` the operator switches it on for a fleet.

## Docket service

For self-hosted installations, follow the [Docket provisioning walkthrough](deploy.md#connect-docket-for-teams)
to run the open-source multi-tenant `docket serve` and issue a key for the gateway.

The gateway uses the org admin API on one Docket account. Configure its origin, account slug
and org key:

```sh
WHC_DOCKET_URL=https://docket.example.net  # HTTP is allowed on 127.0.0.1 or localhost
WHC_DOCKET_ORG=wheelhouse
WHC_DOCKET_MASTER_KEY=REPLACE_DOCKET_ORG_KEY
```

Wrong settings leave Docket off, with an error at startup naming what is wrong; the gateway still
runs.

`WHC_DOCKET_URL` must be Docket's current origin. The gateway never follows a redirect from it, because
fetch drops the key on the way to another origin and Docket would refuse every call as a bad key. A
Docket that has moved instead shows on the portal as "Docket Cloud has moved to …", naming the new
origin to set.

What it calls:

| When | Call | With |
|---|---|---|
| A team is made (and on retry) | `POST /api/admin/o/{org}/databases` with `owner_ref: fleetyard:team:<id>` and the seed ontology as `inline_yaml` (idempotent on `owner_ref`; Docket picks the slug) | master key |
| Then, and when a key is due | `POST /api/admin/o/{org}/databases/{db}/keys` with `scopes: ["docket:read"]`, then `DELETE .../keys/{old}` | master key |
| Every portal read (kept 20 s) | `GET /api/o/{org}/w/{db}/documents?origin=cloud&include=raw` | the team's key |
| Chat | `POST /mcp/{org}/{db}`, `tools/call` `docket_search` | the team's key |
| A crew's first push (and when a key is due) | `POST /api/admin/o/{org}/databases/{db}/keys` with `scopes: ["docket:write"]` | master key |
| A team made with an older seed, before its crews file | `PUT /api/admin/o/{org}/databases/{db}/ontology` | master key |
| Each fact a crew files | `POST /mcp/{org}/{db}`, `tools/call` `docket_remember` | the team's write key |
| A ship's crew reads over MCP | `POST /mcp/{org}/{db}`, `tools/call` `docket_search`, `docket_get`, `docket_ontology` | the team's key |
| An owner's or admin's crew publishes an ontology change | `PUT /api/admin/o/{org}/databases/{db}/ontology` | master key |

The seed ontology is `src/teams/ontology.ts`: services, repositories, APIs, environments,
deployments, pipelines, flows, libraries, datastores, teams, people, docs and FAQs (`faq`: a question
a fleet asked, with the answer it saved from its comms, design.md "Fleet comms"); `owned_by`, `member_of`,
`lives_in`, `calls`, `depends_on`, `exposes`, `deploys`, `runs_in`, `builds`, `involves`, `documents`
and `for_environment`; and sources (person, codebase, manifest, runtime, docs) with trust policies.
It and the demo's 45 documents, with what its crews file through the push path, pass docket 0.16's
`docket validate` (the version Docket Cloud runs).

### What Docket Cloud is missing

Fleetyard works around these today; each is a Docket Cloud change for later, not made here.

1. **Listing every document with a key.** The documents API returns text only for `origin=cloud`
   (what crews filed over MCP or the CLI's cloud pull), so documents synced from a connected GitHub
   repository do not reach the portal. A key-readable listing of all origins, or the graph
   (`GET /api/o/{org}/w/{ws}/graph` takes a session, not a key), would fix it.
2. **Opening Docket's own pages.** Team members are not members of Fleetyard's Docket org, so the
   portal can't link to a record's Docket page (graph, history, the "Why" panel): the org admin API
   has no way to grant a person access to one database.
3. **Evidence per attribute.** Docket keeps evidence per resource and per link, so the portal can't
   say which observation backs which attribute.
4. **Writes that act for a person.** A key the org admin API issues acts for no one, so Docket stamps
   every write Fleetyard relays with the same key, and the crew and person travel in `reportedBy`
   ("Crews filing facts"). A way to issue a key that acts for one person (the member's crew) would let
   Docket stamp them itself. Until then a ship's crews reach Docket over MCP through this gateway's
   endpoint ("A ship's knowledge access"), which stamps them as the push path does.
5. **Ontology changes with a key.** The org admin API's keys never carry `ontology:propose` or
   `ontology:write`, so Docket's own `docket_propose_ontology_change` and `docket_publish_ontology_change`
   can't be offered through a team's key. The gateway keeps proposals itself, and publishes whole
   ontologies with the master key (`PUT .../ontology`), which can't take a patch, a migration or an
   explicit acceptance of a narrowing change.

### The stand-in

`WHC_DOCKET=local` runs a stand-in Docket on this computer (`src/teams/docket-local.ts`), as the
local provisioner stands in for hosted machines: `npm run dev`, the tests and the demo use it. It
answers the calls above the same way, including keys that reach one database only, read and write
scopes, refusing a revoked key, `docket_remember` stamped as Docket Cloud stamps an org admin key, and
a conflict for the same `owner_ref` with another ontology; its search is a plain word match, not
Docket's re-ranker. It keeps documents in memory.

## The demo

`WHC_DEMO=1` (with `WHC_DOCKET=local`, on an http localhost gateway with PGlite only; anything else
refuses to start) adds `/demo`: one-click sign-in as eight made-up people at a made-up company,
Larkspur Market, with a **Payments squad** team whose Docket holds services, APIs, repositories,
environments, deployments, people and docs as its crews would have filed them, and a **Data
platform** team only some of them are on. Every demo person has a verified `@larkspur.test` email,
so each is also a Viewer of whichever of the two teams they are not a member of; George Mwangi is on
neither team and so is a Viewer only. Sam Rivera (`sam@rivera.test`) is in no fleet at all, with an
invite to Larkspur Market waiting by email: `/demo` signs him in at `/start`, to try fleets first
([design.md](design.md#fleets-first)). Hosts are under the reserved `.test` domain. Some of the
Payments squad's record (payments-api's and checkout-service's pipelines, two flows, an architecture
note, traces and alerts) is filed at start-up through the push path itself, as Marcus's and Priya's
crews, and the demo company has `knowledge.write` switched on. It has `reviews` on too: Larkspur
Market has one company must-have step (Security scan, which every team gets and neither can remove),
the Payments squad has two of its own, and its ships have asked for reviews (payments-api#412 is for
Priya, whose checkout-service calls the API it changes, and is held by the failing contract check; Tom
suggested Priya for web-storefront#988; Dev's crew has done a first pass on refunds-worker#77). Its
people have paired machines, all offline, which Larkspur Market's **Firstmates** lists
([design.md](design.md), "Machines as grants"): Dev's computer and its Firstmate link show as one, and
Tom's desktop is out of the fleet, for connecting again from Firstmates or Your machines. Larkspur
Market has fleet chat switched on, and its comms ([design.md](design.md), "Fleet comms") are its default
page: a day of crew-room talk (with a pasted connection string Dev, its owner, hid), two PRs asked to be reviewed (one with both first mates' verdicts) and one
merged, a question answered and saved as knowledge, and one still open. Signing in this
way skips GitHub and passkeys, which is why it is refused anywhere but a local preview.

In the demo, `WHC_DEV_FRAME_ANCESTORS` lets those origins frame every page, not only the public
ones, so the demo can be reviewed inside a local Wheelhouse.

```sh
npm run build && WHC_PUBLIC_URL=http://127.0.0.1:8811 PORT=8811 WHC_PGLITE_DIR=.data-demo \
  WHC_DOCKET=local WHC_DEMO=1 WHC_DEV_FRAME_ANCESTORS="http://127.0.0.1:4310 http://localhost:4310" \
  node dist/main.js     # then open http://127.0.0.1:8811/demo
```

## Later

Not in this first part, from the design prototype:

- Wheelhouse's side: the dev portal basics in each member's Wheelhouse (from "Wheelhouse's API"
  above), its Reviews page, review slide-out and review page (from "Reviews between ships"), and a
  team chip. When it comes, it is a plugin and an MCP server, so Wheelhouse itself stays
  as it is for people on their own.
- The crews' MCP gateway and tool catalogue beyond the team's Docket ("A ship's knowledge access" is
  its first part).
- Reviewing ontology change proposals on Fleetyard (today they are proposed and published over MCP).
- Wheelhouse taking knowledge access: registering each team's MCP server for its crews, in place of
  the Docket plugin.
- Fleetyard switching GitHub branch protection on for a blocking step, and audit dashboards.
- Events, hails between ships, and work allocation: picking up spec and doc checks, ships waiting on
  their captain, claiming and handing work between ships.
- SSO and SCIM for company membership, and sending email (domains are set by hand for now, and an
  email invite shows its link to send rather than sending it).
