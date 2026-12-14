# wheelhouse-gateway Helm chart

Installs Wheelhouse Gateway: the web control plane, connectors, browser relay, teams and machine
provisioning, with a bundled PostgreSQL 17 or your own database. It reads the same `gateway.env`
settings as the Compose install, from a Secret.

```sh
kubectl -n wheelhouse create secret generic wheelhouse-gateway-env --from-env-file=gateway.env
kubectl -n wheelhouse create secret generic wheelhouse-gateway-postgres \
  --from-literal=postgres-password="$(openssl rand -hex 32)"
helm upgrade --install gateway . --namespace wheelhouse --wait \
  --set gateway.existingSecret=wheelhouse-gateway-env \
  --set postgresql.auth.existingSecret=wheelhouse-gateway-postgres
```

See [docs/deploy.md](../../../docs/deploy.md#install-with-helm) for ingress, upgrades, the first
administrator, native mTLS and machine origins, and `values.yaml` for every setting. The chart runs exactly one
gateway replica, because one process holds every connector and relay session.

`deploy/helm/test/render-check.sh` lints and validates the chart. `deploy/helm/test/kind-smoke.sh`
installs and upgrades it on a new kind cluster.
