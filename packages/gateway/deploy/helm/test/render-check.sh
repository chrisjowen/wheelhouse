#!/usr/bin/env bash
# Lints the chart and validates every ci/ values file against several Kubernetes API versions with
# kubeconform (run from its container image), and Traefik's IngressRouteTCP against its published
# CRD schema. Needs helm and docker, and network access for the schemas.
set -euo pipefail

chart=$(cd "$(dirname "$0")/../wheelhouse-gateway" && pwd)
versions=${KUBE_VERSIONS:-"1.27.0 1.30.0 1.33.0"}
kubeconform=${KUBECONFORM_IMAGE:-ghcr.io/yannh/kubeconform:v0.7.0}
crds=${CRD_SCHEMAS:-'https://raw.githubusercontent.com/datreeio/CRDs-catalog/main/{{.Group}}/{{.ResourceKind}}_{{.ResourceAPIVersion}}.json'}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

for values in "$chart"/ci/*-values.yaml; do
	name=$(basename "$values" .yaml)
	helm lint --strict "$chart" -f "$values"
	helm template wheelhouse "$chart" -f "$values" > "$work/$name.yaml"
done
for version in $versions; do
	docker run --rm -v "$work:/manifests:ro" "$kubeconform" -strict -summary -kubernetes-version "$version" \
		-schema-location default -schema-location "$crds" /manifests
done
# A missing required Secret fails rendering with a message naming the setting.
if helm template wheelhouse "$chart" > /dev/null 2> "$work/error"; then
	echo "rendering without gateway.existingSecret should fail" >&2
	exit 1
fi
grep -q existingSecret "$work/error"
# So does turning machine origins on without the ACME account key, or a host to route.
if helm template wheelhouse "$chart" --set gateway.existingSecret=env --set postgresql.auth.existingSecret=pg \
	--set sealedOrigin.enabled=true --set ingress.host=gateway.example.net > /dev/null 2> "$work/error"; then
	echo "rendering sealedOrigin without acmeAccountKeySecret should fail" >&2
	exit 1
fi
grep -q acmeAccountKeySecret "$work/error"
if helm template wheelhouse "$chart" --set gateway.existingSecret=env --set postgresql.auth.existingSecret=pg \
	--set sealedOrigin.enabled=true --set sealedOrigin.acmeAccountKeySecret=acme > /dev/null 2> "$work/error"; then
	echo "rendering the IngressRouteTCP without a host should fail" >&2
	exit 1
fi
grep -q 'ingressRouteTCP.host' "$work/error"
