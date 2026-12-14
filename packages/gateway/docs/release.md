# Releasing Wheelhouse Gateway

A release is one tagged commit. Everything published for it is built from that commit: the image,
the Helm chart, the SBOMs and the source link the running gateway offers its users.

## What a release publishes

| Artifact | Where | Built by |
| --- | --- | --- |
| Gateway image for `linux/amd64` and `linux/arm64` | `ghcr.io/OWNER/wheelhouse-gateway:VERSION`, pinned by digest | `.github/workflows/release.yml` |
| Image SBOM and build provenance | Registry attestations, plus `wheelhouse-gateway-image.spdx.json` on the release | BuildKit, `anchore/sbom-action`, `actions/attest-build-provenance` |
| Source SBOM | `wheelhouse-gateway-source.cdx.json` on the release | `npm sbom --omit dev` |
| Helm chart, values pinned to the image digest | `oci://ghcr.io/OWNER/charts/wheelhouse-gateway` and the release | `helm package` |
| Licence and third-party notices | `LICENSE`, `THIRD_PARTY_NOTICES.txt` in the image and on the release | `scripts/third-party-notices.mjs` |

The image sets `WHC_SOURCE_URL` to `https://github.com/OWNER/REPO/tree/COMMIT`, so `/source` on an
unmodified gateway leads to the exact source it runs. The image's `org.opencontainers.image.revision`
label names the same commit. The workflow refuses to publish from a private repository.

## Before tagging

1. Set the same version in `package.json` (and `package-lock.json`), `VERSION` in `src/config.ts`,
   and `version` and `appVersion` in `deploy/helm/wheelhouse-gateway/Chart.yaml`. The workflow
   checks that they match the tag.
2. Regenerate the notices after any dependency change and commit the result:
   `npm ci && node scripts/third-party-notices.mjs`.
3. To move the base images, update the `NODE_IMAGE` digest in `Dockerfile` and the PostgreSQL tag and
   digest in `compose.yaml` and the chart's `values.yaml`. Resolve the multi-architecture index
   digest with `docker buildx imagetools inspect IMAGE:TAG`.
4. Run the checks the CI workflow runs: `npm run check`, `npm test`, `npm run test:browser`,
   `node scripts/third-party-notices.mjs --check`, `deploy/helm/test/render-check.sh` and
   `deploy/helm/test/kind-smoke.sh`. The kind test installs the chart on a new cluster, upgrades it
   to a second build with native mTLS enabled, and checks the database, `/source` and the
   certificate records survive.
5. Scan the tree for secrets, for example with `gitleaks dir .`.

## Tag and verify

```sh
git tag -s vVERSION -m vVERSION
git push origin vVERSION
```

After the workflow finishes, check the published image against its commit.

```sh
digest=$(cat image-digest.txt)            # from the release assets
docker buildx imagetools inspect "$digest" --format '{{ json .Provenance }}' | head
docker run --rm "$digest" node -p process.env.WHC_SOURCE_URL
gh attestation verify "oci://$digest" --owner OWNER
```

The source URL must name the tagged commit. Install the published chart on a scratch cluster with
`helm install --version VERSION` and check that `/source` on the running gateway redirects to it.

## Corresponding Source for operators

An operator who modifies the gateway must offer users the modified source (AGPL-3.0 section 13).
Set `WHC_SOURCE_URL` to that source, such as a public fork at the deployed commit. The image also
contains Alpine Linux packages such as BusyBox and OpenSSL under their own licences. The image SBOM
lists them, and their sources are published by the Alpine Linux project for the pinned release.
