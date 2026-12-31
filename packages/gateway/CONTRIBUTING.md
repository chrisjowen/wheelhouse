# Contributing

Wheelhouse Gateway is part of Wheelhouse and licensed under the
[Functional Source License 1.1, MIT Future License](LICENSE) (FSL-1.1-MIT).
Contributions are accepted under the same licence.

## Developer Certificate of Origin

Sign off every commit to certify the [Developer Certificate of Origin 1.1](https://developercertificate.org/):
that you wrote the change or otherwise have the right to submit it under this project's licence.

```sh
git commit -s
```

This adds a `Signed-off-by: Your Name <you@example.com>` trailer using your Git name and email.
Pull requests with commits that lack a matching sign-off are not merged. Use a name and email you
are happy to have published in the project history.

## Changes

- Run `npm ci`, `npm run check`, `npm test` and `npm run test:browser` here before opening a pull
  request.
- After changing dependencies, run `node scripts/third-party-notices.mjs` and commit
  `THIRD_PARTY_NOTICES.txt`.
- After changing `deploy/helm`, run `deploy/helm/test/render-check.sh`, and
  `deploy/helm/test/kind-smoke.sh` when you change how the chart installs or upgrades.
- Keep credentials, hostnames and account identifiers of real deployments out of code, docs and tests.
  Use `example.net` names and obviously fake values.
- CI runs the gateway's tests on GitHub-hosted runners (Wheelhouse's `.github/workflows/ci.yml`,
  the Gateway job), against SQLite and Postgres where a store is involved, when a change touches
  this package (Wheelhouse's `scripts/gateway-changed.mjs` lists what counts).

Report security problems privately to the maintainers rather than in a public issue.
