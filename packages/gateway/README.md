# wheelhouse-cloud

Hosted gateway: sign in and reach the Wheelhouse running on your own machines.

- [docs/design.md](docs/design.md): what the gateway is, how sign-in, pairing, sessions and the relay work, and the security model.
- [docs/protocol.md](docs/protocol.md): the connector ↔ gateway protocol (v2 compatibility and v3 sealed relay), including optional native mTLS and the machine-terminated-origins specification.
- [docs/connector.md](docs/connector.md): pairing a machine with the reference connector.
- [docs/deploy.md](docs/deploy.md): installing the gateway with Docker Compose or Helm, an operator-owned domain and provider accounts.
- [docs/hosted.md](docs/hosted.md): hosted machines, second mates, the provisioners they run on (local, AWS), how a VM pairs itself, and the golden image.
- [docs/gateway-contracts.md](docs/gateway-contracts.md): Gateway runtime, provider configuration, adapter and Fleetyard compatibility contracts.
- [docs/crew-dispatcher.md](docs/crew-dispatcher.md): Gateway worker-slot lease API and the Firstmate-side placement proposal.
- [docs/teams.md](docs/teams.md): teams, joining them, each team's dev portal, read from a Docket of its own,
  and reviews between its ships.
- [docs/fleet-comms-element.md](docs/fleet-comms-element.md): the `<fleet-comms>` element Fleetyard and
  Wheelhouse both draw a fleet's comms with, and its transport.
- [docs/release.md](docs/release.md): what a release publishes (image, Helm chart, SBOMs, notices) and how to cut and verify one.

## Develop

This package has its own packages and lockfile, apart from Wheelhouse's: run `npm ci` here, then these
here. From the repository root, `npm run build:gateway` installs and builds it. Wheelhouse builds,
runs and tests without it, and its CI runs these only when a change touches this package.

```sh
npm test            # end to end: gateway (PGlite in memory) + reference connector + fake Wheelhouse
npm run test:browser  # passkeys through the real pages in headless Chrome (virtual authenticator)
npm run check       # types
npm run dev         # http://cloud.localhost:8787, relay hosts on *.cloud.localhost:8787, PGlite in .data/
npm run build && node dist/gateway/cli.js dev  # headless Gateway runtime, local adapter and PGlite
```

The gateway's SQL is Postgres's. It runs on Postgres (`DATABASE_URL`), on SQLite through Node's own
`node:sqlite` (`WHC_SQLITE_FILE`, [src/sqlite.ts](src/sqlite.ts) translates each statement), or on PGlite
(`WHC_PGLITE_DIR`, or in memory). `WHC_TEST_STORE` runs the suite on one of them: `sqlite`, `postgres` (on
the server at `WHC_TEST_DATABASE_URL`, a schema of its own for each database the tests open) or, unset,
PGlite. CI runs all three. Write SQL both Postgres and SQLite run: no data-changing `with`, no
`distinct on`, `lateral` or arrays beyond `= any($n)`.

Signing in is with GitHub: `npm run dev` needs `WHC_GITHUB_CLIENT_ID` and `WHC_GITHUB_CLIENT_SECRET`
from a GitHub OAuth App whose callback is `http://cloud.localhost:8787/auth/github/callback`
([docs/design.md](docs/design.md), "Accounts and sign-in"). The tests use a fake GitHub.

`npm run dev` runs hosted machines on the local provisioner, which stands them in on this computer
([docs/hosted.md](docs/hosted.md)), and teams on a stand-in Docket ([docs/teams.md](docs/teams.md),
which also has the demo with people to sign in as).

The dev control plane is on `cloud.localhost`, not `localhost`. Browsers treat `localhost` and
`<label>.localhost` as different sites, so they would withhold the SameSite=Strict relay cookie on Open.
`cloud.localhost` and `<label>.cloud.localhost` are one site, the same way as in production.

On its first start `npm run dev` prints an admin invite link for the empty local database; open it
and sign in with GitHub to make the first account.

## Code layout

- `src/gateway/` provides the headless runtime and CLI, storage port, module registry and target adapters.
- `src/server.ts` composes the web control plane, GitHub sign-in, hosted machines and admin tools.
- `src/connector/` contains the reference connector and `src/relay/` carries browser sessions.
- `src/hosted/` provisions and manages machines through local and EC2 providers.
- `src/teams/` and `src/control/team-routes.ts` serve team membership and Docket-backed portals;
  `src/portal-api.ts` is the signed API ships read them and file facts through, and `src/reviews-api.ts`
  the one they ask each other for reviews through.
- `test/` covers the product and headless runtime using local stores and test providers.

## Licence

Wheelhouse Gateway is part of Wheelhouse and shares its licence, the
[Functional Source License 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT): use, modify and
self-host it for anything but a competing commercial product or service; each version becomes MIT
two years after its release. `/source` links to the source a build came from
([docs/deploy.md](docs/deploy.md#source-code-link)). Third-party components are listed in
[THIRD_PARTY_NOTICES.txt](THIRD_PARTY_NOTICES.txt). Contributions use a DCO sign-off
([CONTRIBUTING.md](CONTRIBUTING.md)).
