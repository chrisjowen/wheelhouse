#!/usr/bin/env bash
# Installs the chart on a fresh kind cluster with the bundled PostgreSQL, checks the gateway, then
# upgrades it to a second image build with native mTLS on and checks the database and certificate
# records survive. Last it installs Traefik and turns machine origins on, and checks Traefik passes
# machine names' TLS through to the gateway unopened. Needs docker, kind, kubectl, helm, openssl and
# curl, and network access for Traefik's chart.
#
#   deploy/helm/test/kind-smoke.sh
#
# KEEP_CLUSTER=1 keeps the cluster afterwards; set SMOKE_KUBECONFIG to a file to keep its credentials.
set -euo pipefail

root=$(cd "$(dirname "$0")/../../.." && pwd)
chart="$root/deploy/helm/wheelhouse-gateway"
cluster=${KIND_CLUSTER:-wheelhouse-gateway-smoke}
traefik_chart=${TRAEFIK_CHART_VERSION:-43.0.0}
ns=wheelhouse
release=gw
deployment=gw-wheelhouse-gateway
host=gateway.example.net
revision=$(git -C "$root" rev-parse HEAD)
work=$(mktemp -d)
pids=()
# The cluster's credentials stay in this kubeconfig, leaving your current kubectl context alone.
export KUBECONFIG=${SMOKE_KUBECONFIG:-$work/kubeconfig}

cleanup() {
	for pid in "${pids[@]}"; do kill "$pid" 2>/dev/null || true; done
	[ "${KEEP_CLUSTER:-0}" = 1 ] || kind delete cluster --name "$cluster" >/dev/null 2>&1 || true
	rm -rf "$work"
}
trap cleanup EXIT
step() { printf '\n== %s\n' "$*"; }
fail() { echo "FAIL: $*" >&2; exit 1; }
# No --logs: the test pod is deleted once it succeeds, and helm then fails reading its logs. A failed
# pod is kept, so its logs are printed from it instead.
helm_test() {
	helm test "$release" --namespace "$ns" >"$work/helm-test.log" 2>&1 || {
		cat "$work/helm-test.log" >&2
		kubectl -n "$ns" logs "pod/$deployment-test" >&2 || true
		fail "helm test $1"
	}
}

build() {
	docker build -q -t "wheelhouse-gateway:$1" \
		--build-arg WHC_SOURCE_URL="$2" --build-arg WHC_SOURCE_REVISION="$revision" "$root" >/dev/null
	kind load docker-image "wheelhouse-gateway:$1" --name "$cluster" >/dev/null
}

forward() {
	local local_port=$1 target=$2 mapping=$3 namespace=${4:-$ns}
	kubectl -n "$namespace" port-forward "$target" "$mapping" >"$work/forward-$local_port.log" 2>&1 &
	pids+=($!)
	for _ in $(seq 1 50); do
		grep -q Forwarding "$work/forward-$local_port.log" 2>/dev/null && break
		sleep 0.2
	done
	grep -q Forwarding "$work/forward-$local_port.log" 2>/dev/null || fail "port-forward to $target did not start"
	# "Forwarding" means kubectl's local listener is bound, but the tunnel behind it can take an
	# extra moment to actually pass traffic; wait until it accepts a connection before trusting it.
	for _ in $(seq 1 50); do
		(: <"/dev/tcp/127.0.0.1/$local_port") 2>/dev/null && return 0
		sleep 0.2
	done
	fail "port-forward to $target did not accept connections"
}

http() { curl -sS -o "$work/body" -w '%{http_code} %{redirect_url}' -H "Host: $host" "http://127.0.0.1:18080$1"; }

step "cluster"
kind create cluster --name "$cluster" --wait 120s >/dev/null 2>&1
kubectl create namespace "$ns" >/dev/null

step "image builds"
source_1="https://source.example.net/wheelhouse-gateway/tree/$revision"
source_2="https://source.example.net/wheelhouse-gateway/tree/$revision?build=2"
build smoke-1 "$source_1"
build smoke-2 "$source_2"

step "secrets, the same files as the Compose install"
(
	umask 077
	openssl rand -hex 32 > "$work/postgres-password"
	sed -e 's#^DATABASE_URL=.*#DATABASE_URL=postgresql://ignored@postgres:5432/gateway#' \
		-e 's#REPLACE_OAUTH_CLIENT_ID#smoke-client#' -e 's#REPLACE_OAUTH_CLIENT_SECRET#smoke-oauth#' \
		"$root/deploy/gateway.env.example" > "$work/gateway.env"
)
kubectl -n "$ns" create secret generic wheelhouse-gateway-env --from-env-file="$work/gateway.env" >/dev/null
kubectl -n "$ns" create secret generic wheelhouse-gateway-postgres \
	--from-literal=postgres-password="$(cat "$work/postgres-password")" >/dev/null

step "install"
common=(--namespace "$ns" --wait --timeout 6m
	--set gateway.existingSecret=wheelhouse-gateway-env
	--set postgresql.auth.existingSecret=wheelhouse-gateway-postgres
	--set image.pullPolicy=Never)
helm upgrade --install "$release" "$chart" "${common[@]}" --set image.tag=smoke-1 >/dev/null
helm_test "after install"
forward 18080 "svc/$deployment" 18080:80

[ "$(http /healthz)" = "200 " ] || fail "/healthz after install"
[ "$(http /source)" = "302 $source_1" ] || fail "/source after install: $(http /source)"
[ "$(http /)" = "200 " ] || fail "sign-in page"
grep -q 'href="/source"' "$work/body" || fail "sign-in page has no source link"
invites() {
	kubectl -n "$ns" exec "statefulset/$deployment-postgresql" -- 		psql -U gateway -d gateway -tAc "select count(*) from invites where note = 'smoke'"
}
kubectl -n "$ns" exec "deploy/$deployment" -- node dist/cli.js invite --note smoke | grep -q "^https://$host/invite/" 	|| fail "invite CLI did not print an invite for $host"
[ "$(invites)" = 1 ] || fail "invite not stored in PostgreSQL"
kubectl -n "$ns" exec "deploy/$deployment" -- sh -c 'test "$(id -u)" = 1000 && ! touch /app/x 2>/dev/null' \
	|| fail "gateway is not running as uid 1000 with a read-only root filesystem"

step "native mTLS CA from the image (root.key stays here)"
docker run --rm -u "$(id -u)" -v "$work:/work" wheelhouse-gateway:smoke-2 \
	node dist/gateway/cli.js start --init-ca --ca-dir /work/ca >/dev/null
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=native.$host" \
	-addext "subjectAltName=DNS:native.$host" -keyout "$work/native.key" -out "$work/native.crt" 2>/dev/null
kubectl -n "$ns" create secret generic wheelhouse-gateway-mtls-ca --from-file="$work/ca/root.crt" \
	--from-file="$work/ca/intermediate.crt" --from-file="$work/ca/intermediate.key" >/dev/null
kubectl -n "$ns" create secret tls wheelhouse-gateway-native-tls --cert="$work/native.crt" --key="$work/native.key" >/dev/null

step "upgrade to the second build with native mTLS"
kill "${pids[@]}" 2>/dev/null || true
pids=()
helm upgrade "$release" "$chart" "${common[@]}" --set image.tag=smoke-2 \
	--set nativeMtls.enabled=true --set nativeMtls.caSecret=wheelhouse-gateway-mtls-ca \
	--set nativeMtls.serverTlsSecret=wheelhouse-gateway-native-tls --set nativeMtls.service.type=ClusterIP >/dev/null
helm_test "after upgrade"
forward 18080 "svc/$deployment" 18080:80
[ "$(http /source)" = "302 $source_2" ] || fail "/source after upgrade: $(http /source)"
[ "$(invites)" = 1 ] || fail "invite lost across the upgrade"

step "native mTLS listener"
forward 18443 "svc/$deployment-native" 18443:443
native() { curl -sS -o "$work/native-body" -w '%{http_code}' --cacert "$work/native.crt" --resolve "native.$host:18443:127.0.0.1" "$@" "https://native.$host:18443/healthz"; }
! native >/dev/null 2>&1 || fail "native listener accepted a client without a certificate"
# kubectl port-forward exits once the far end resets a connection, as the refused handshake above
# does, so the certificate checks below get a fresh forward.
kill "${pids[${#pids[@]}-1]}" 2>/dev/null || true
wait "${pids[${#pids[@]}-1]}" 2>/dev/null || true
forward 18443 "svc/$deployment-native" 18443:443
# Issue a certificate inside the pod with its OpenSSL and the mounted CA, as enrollment does.
kubectl -n "$ns" exec "deploy/$deployment" -- sh -ec '
	cd /tmp && openssl req -new -newkey rsa:2048 -nodes -keyout client.key -out client.csr -subj /CN=smoke 2>/dev/null
	node --input-type=module -e "
		import { readFileSync } from \"node:fs\";
		import { MtlsAuthority } from \"/app/dist/gateway/mtls.js\";
		const ca = await MtlsAuthority.open(process.env.WHC_NATIVE_MTLS_CA_DIR);
		const issued = await ca.issue(readFileSync(\"client.csr\", \"utf8\"), crypto.randomUUID(), crypto.randomUUID(), \"wheelhouse-client\");
		process.stdout.write(issued.certificate);
	" > client.crt
	cat client.crt client.key; rm -f client.crt client.key client.csr' > "$work/client.pem"
[ "$(native --cert "$work/client.pem")" = 200 ] || fail "issued client certificate refused"

step "certificate records and the database survive restarts"
kubectl -n "$ns" rollout restart "deploy/$deployment" >/dev/null
kubectl -n "$ns" rollout status "deploy/$deployment" --timeout 3m >/dev/null
kill "${pids[@]}" 2>/dev/null || true
pids=()
forward 18443 "svc/$deployment-native" 18443:443
[ "$(native --cert "$work/client.pem")" = 200 ] || fail "issued certificate forgotten after restart"
kubectl -n "$ns" delete pod "$deployment-postgresql-0" --wait >/dev/null
kubectl -n "$ns" rollout status "statefulset/$deployment-postgresql" --timeout 3m >/dev/null
kubectl -n "$ns" wait --for=condition=Ready "pod/$deployment-postgresql-0" --timeout 3m >/dev/null
[ "$(invites)" = 1 ] || fail "database lost when PostgreSQL restarted"

step "machine origins through Traefik's TCP passthrough"
helm upgrade --install traefik traefik --repo https://traefik.github.io/charts --version "$traefik_chart" \
	--namespace traefik --create-namespace --wait --timeout 5m --set service.spec.type=ClusterIP >/dev/null
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$work/acme-account.key" 2>/dev/null
kubectl -n "$ns" create secret generic wheelhouse-gateway-acme --from-file=account.key="$work/acme-account.key" >/dev/null
kill "${pids[@]}" 2>/dev/null || true
pids=()
# The ACME CA and Route 53 are reached only when a machine asks for a certificate, so fakes do here.
helm upgrade "$release" "$chart" --reuse-values --namespace "$ns" --wait --timeout 6m \
	--set sealedOrigin.enabled=true --set sealedOrigin.acmeAccountKeySecret=wheelhouse-gateway-acme \
	--set sealedOrigin.ingressRouteTCP.host="$host" \
	--set 'gateway.extraEnv[0].name=WHC_ACME_DIRECTORY' --set 'gateway.extraEnv[0].value=https://acme.example.net/directory' \
	--set 'gateway.extraEnv[1].name=WHC_ROUTE53_ZONE_ID' --set 'gateway.extraEnv[1].value=ZSMOKE' >/dev/null
helm_test "with machine origins"
kubectl -n "$ns" get ingressroutetcp "$deployment-origins" >/dev/null || fail "no IngressRouteTCP"
forward 18444 svc/traefik 18444:443 traefik
hello() { openssl s_client -connect 127.0.0.1:18444 -servername "$1" </dev/null 2>&1 || true; }
# Traefik terminates TLS for any other name with its own certificate...
hello "$host" | grep -q 'BEGIN CERTIFICATE' || fail "Traefik did not answer for $host"
# ...but passes a machine name through to the gateway, which knows no such machine and closes it
# without a word: no certificate came back from anyone.
machine_name="$(printf 'a%.0s' $(seq 1 20)).m.$host"
out=$(hello "$machine_name")
echo "$out" | grep -q 'no peer certificate available' || { echo "$out" >&2; fail "Traefik terminated TLS for $machine_name"; }
kubectl -n "$ns" logs "deploy/$deployment" | grep -q 'listening on' || fail "gateway did not start with machine origins on"

echo
echo "PASS: install, helm test, /healthz, /source, upgrade, persisted database, native mTLS and machine origins on kind ($cluster)"
