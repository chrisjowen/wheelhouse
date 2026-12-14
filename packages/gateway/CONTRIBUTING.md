# Contributing

Wheelhouse Gateway is licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
Contributions are accepted under the same licence. There is no contributor licence agreement.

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

- Run `npm run check`, `npm test` and `npm run test:browser` before opening a pull request.
- After changing dependencies, run `node scripts/third-party-notices.mjs` and commit
  `THIRD_PARTY_NOTICES.txt`.
- After changing `deploy/helm`, run `deploy/helm/test/render-check.sh`, and
  `deploy/helm/test/kind-smoke.sh` when you change how the chart installs or upgrades.
- Keep credentials, hostnames and account identifiers of real deployments out of code, docs and tests.
  Use `example.net` names and obviously fake values.
- The workflows run on a self-hosted runner labelled `fm-ci`: Linux x64 with Docker (buildx and
  compose), Google Chrome, git, gh, jq, yq, shellcheck and passwordless sudo. Pull requests from
  forks do not run CI on this runner; a maintainer re-runs the checks from a branch in this
  repository instead.

Report security problems privately to the maintainers rather than in a public issue.
