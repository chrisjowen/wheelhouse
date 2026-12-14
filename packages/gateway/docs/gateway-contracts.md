# Gateway compatibility and runtime contracts

This document records the phase-0 compatibility behavior, the phase-1a `wheelhouse-gateway` runtime boundary, and its GCloud/Kubernetes target adapters and Crew Dispatcher module. The headless runtime entry point is `src/gateway/index.ts`; the existing `src/server.ts` is the Fleetyard compatibility composition that adds control pages, GitHub sign-in and hosted-machine product behavior. Fleetyard's listener, database schema and routes remain unchanged.

Build the runtime with `npm run build`, then start its API entry point with `node dist/gateway/cli.js start --config <file>` (or the installed `wheelhouse-gateway start --config <file>` command). `wheelhouse-gateway dev` binds to loopback, uses PGlite and selects the local target provisioner. A runtime config is version 1 JSON with a public HTTPS origin, an optional listen address, PGlite or Postgres storage, enabled module ids, optional target-adapter settings, and optional authentication-provider selection. Loopback HTTP is permitted only for development; Postgres and provider credentials, plus local-owner passwords, are read from environment variables, credential files or platform identity and are not stored in the config. Optional `trustProxy` defaults to `false`; enable it only when a trusted reverse proxy terminates TLS and sets the forwarded client address, so pairing rate limits and audit rows see real client IPs. Startup failures print the cause with any URL credentials redacted. The CLI does not mount Fleetyard pages. The headless runtime can select local, GCloud Compute Engine or Kubernetes provisioners; the existing Fleetyard compatibility composition retains its AWS adapter and product APIs.

The runtime module registry contains `remote-access`, `second-mate-ssh-tunnel`, `scheduler-event-bridge` and `crew-dispatcher`. Remote access is ready; the headless runtime marks second-mate SSH as a stub until a product adapter supplies its machine routes, while the Fleetyard compatibility composition marks its existing SSH module ready. The scheduler/event bridge remains a stub. Crew Dispatcher is enabled only when configured with an API token and target slots; it leases a configured slot and returns its connection, but it does not provision a worker process or implement Firstmate's task/worktree lifecycle. Disabled modules do not handle their routes. The scheduler stub does not introduce another event model.

`home.launch` can transfer selected runtime sign-ins and Vault values in a client-sealed credential envelope. The client seals directly to the target's device-key-signed X25519 key; the Gateway validates and relays the envelope as ciphertext, and persists no decrypted value. This credential path is separate from browser-session encryption: protocol v3 adds sealed HTTP/WebSocket relay routes for a trusted installed Wheelhouse client, and the client must use those routes before claiming its session contents are private from the Gateway. Existing product flows remain behind their current compatibility boundaries.

The headless runtime's local sign-in is a single configured owner for Gateway pairing, not a general-purpose account system; it does not add Vault-value synchronization. The owner must register a passkey before pairing, and each pairing decision is confirmed with that passkey. The v2 pairing signature still lets the Wheelhouse verify the approved passkeys itself. The existing GitHub OAuth sign-in remains available in the Fleetyard compatibility composition; the local provider does not replace it. The existing device signatures and target-side passkey checks remain the compatibility baseline.

A production-shaped config contains no credentials:

```json
{
  "version": 1,
  "publicUrl": "https://gateway.example.net",
  "listen": { "host": "0.0.0.0", "port": 8787 },
  "storage": { "kind": "postgres" },
  "modules": ["remote-access"]
}
```

Postgres reads its URL from `DATABASE_URL` by default, or from the environment variable named by `storage.databaseUrlEnv`. A local-only config can use `"publicUrl": "http://cloud.localhost:8787"`, PGlite storage and `"targetProvisioner": { "kind": "local" }`; `wheelhouse-gateway dev` supplies that configuration directly. Optional native mTLS is separate from the ordinary listener and defaults off. Bootstrap its CA with `wheelhouse-gateway start --init-ca --ca-dir ./gateway-ca`, pin the printed root fingerprint out of band, then configure `nativeMtls.enabled`, CA directory, native port, and native server certificate/key. Native mTLS certificates last 24 hours. Expiry is checked when a native request or WebSocket upgrade arrives; an already-upgraded socket is not closed at expiry, and only revocation closes live native sockets immediately. See `docs/protocol.md` §11.5 for passkey enrollment, rotation, revocation and the Traefik TLS-termination caveat.

## GCloud, Kubernetes and Crew Dispatcher configuration

Configure a target adapter under the JSON `targetProvisioner` object. GCloud uses Application Default Credentials: a service-account credential file selected by `GOOGLE_APPLICATION_CREDENTIALS`, or the attached service identity when the Gateway itself runs on Google Cloud. Use a dedicated project/service identity with only the Compute Engine permissions this adapter needs; the adapter checks its `wh-managed=true` ownership label before lifecycle operations but a label is not an IAM boundary. It sends a first-boot startup script through instance metadata and writes the one-time bootstrap payload to `/var/lib/whc-hosted/provision.json`; the image then enables `whc-connector.service`, as the existing AWS image does.

```json
{
  "targetProvisioner": {
    "kind": "gcloud",
    "project": "wheelhouse-workers",
    "zone": "us-central1-a",
    "machineType": "e2-standard-2",
    "image": "projects/wheelhouse-workers/global/images/wheelhouse-worker",
    "diskGb": 40
  }
}
```

Local sign-in is opt-in and requires an owner name and password from an environment variable. This example uses loopback HTTP for development:

```json
{
  "version": 1,
  "publicUrl": "http://cloud.localhost:8787",
  "listen": { "host": "127.0.0.1", "port": 8787 },
  "storage": { "kind": "pglite", "directory": ".data/wheelhouse-gateway" },
  "modules": ["remote-access"],
  "auth": {
    "provider": "local",
    "username": "owner",
    "passwordEnv": "WHC_LOCAL_PASSWORD"
  }
}
```

Single sign-on with an OpenID Connect provider is the other opt-in sign-in. It suits a Gateway shared by a team. Its client secret comes from an environment variable too:

```json
{
  "version": 1,
  "publicUrl": "https://gateway.example.net",
  "storage": { "kind": "postgres" },
  "modules": ["remote-access"],
  "auth": {
    "provider": "oidc",
    "issuer": "https://login.example.net/realms/engineering",
    "clientId": "wheelhouse-gateway",
    "clientSecretEnv": "WHC_OIDC_CLIENT_SECRET",
    "name": "Example SSO",
    "signupDomains": ["example.net"]
  }
}
```

`"provider": "google"` is the same at Google's issuer, `https://accounts.google.com`: give `clientId`, `signupDomains` or `allowAnyAccount`, and the client secret in `clientSecretEnv` (default `WHC_GOOGLE_CLIENT_SECRET`, required, since a Google web client always has one). Leave out `issuer` and `name`. Register `/auth/oidc/callback` as the client's redirect URI, as for any provider.

Kubernetes uses a StatefulSet with a persistent volume claim. Stop scales the StatefulSet to zero and keeps its home volume; start scales it back to one; destroy removes the StatefulSet, its claims and bootstrap Secret. Configure an API server origin, namespace and image. The Gateway reads its bearer credential from `tokenEnv` (default `KUBERNETES_SERVICE_ACCOUNT_TOKEN`) or `tokenFile`; `caFile` is optional for a private CA. The container image must run as UID/GID 1000, consume the mounted bootstrap at `WHC_BOOTSTRAP_PATH`, and establish its outbound connector itself. The pod does not receive a Kubernetes service-account token and is restricted by a non-root, no-privilege-escalation security context.

```json
{
  "targetProvisioner": {
    "kind": "kubernetes",
    "apiServer": "https://kubernetes.example.net:6443",
    "namespace": "wheelhouse-workers",
    "image": "registry.example.net/wheelhouse-worker:stable",
    "tokenEnv": "WHC_KUBERNETES_TOKEN",
    "caFile": "/etc/wheelhouse/kubernetes-ca.crt",
    "storageClass": "fast-ssd",
    "storageSize": "20Gi"
  }
}
```

Both adapters pass only the caller-provided first-boot bootstrap data and do not print it. GCloud startup metadata and Kubernetes Secrets are not end-to-end encrypted: the provider/control-plane operator can read them. Treat bootstrap content as the same narrow, one-use enrollment material used by the existing AWS path, keep the API/cluster tightly authorized, enable Kubernetes Secret encryption at rest, and do not put long-lived credentials in it. The target still has to verify its device identity and passkey-signed authorization; transport TLS or a Kubernetes Secret is not that authorization. The provider tests use injected fakes and make no real cloud calls.

Crew Dispatcher is configured with the module enabled, a token environment-variable name, and credential-free target endpoints/capacities. Its API and the Firstmate placement proposal are documented in [crew-dispatcher.md](crew-dispatcher.md). The API has no user-facing sign-in yet; protect it behind TLS and a secret manager, and do not expose the shared bearer token to browser clients.

Set `WHC_LOCAL_PASSWORD` to at least 12 characters, then start with `WHC_LOCAL_PASSWORD='a-long-local-secret' wheelhouse-gateway start --config gateway.json`. The password is not written to the JSON file. With the local provider selected, the listener defaults to `127.0.0.1`; both the configured public origin and listener must be loopback unless `"allowRemote": true` is explicitly set. Remote use requires an HTTPS public origin. Set `allowRemote` only when the Gateway is intentionally exposed and protected by the deployment's network controls. The first owner sign-in opens `/pair`; register a passkey there before approving a Wheelhouse pairing. Pairing approval and denial both require a fresh passkey assertion. Omitting `auth` leaves the local sign-in and pairing pages disabled. GitHub OAuth continues to be served by the existing Fleetyard compatibility server; the headless CLI does not silently infer or enable it.

With `"provider": "oidc"`, `/pair` sends a signed-out browser to `/auth/oidc`. That redirects to the provider's authorization endpoint with PKCE (S256), a state and a nonce. The `whc_oidc_signin` cookie binds the sign-in to the browser. The provider sends the browser back to `/auth/oidc/callback`, which must be registered as the client's redirect URI. The Gateway checks the ID token, signed with a published asymmetric key and naming the issuer and client, in date and with the nonce. It then signs the browser in with a `whc_oidc_session` cookie (SameSite=Lax, 12 hours). An account is tied to the provider's `sub` with its issuer. A first sign-in makes an account only when the provider's verified email is at one of `signupDomains`. With `"allowAnyAccount": true` it makes one for anyone the provider signs in; use that only when the provider itself limits who may use the client. One of the two is required. Every account may pair its own machines, at most 10, with the same passkey enrollment and passkey-confirmed approval as the local owner. A disabled account is refused at sign-in and its session stops working. The issuer must be HTTPS (plain HTTP only on loopback), and so must `publicUrl` unless it is loopback. `clientSecretEnv` defaults to `WHC_OIDC_CLIENT_SECRET`; without a secret the Gateway is a public client. Signing out (`POST /auth/oidc/logout`) shows a signed-out page rather than returning to the provider, whose own session would sign the browser straight back in.

Contract coverage lives in the existing integration suites, which exercise `createGateway` over HTTP/WebSocket with PGlite and local fakes, plus `test/gateway-contract.test.ts` for the exact connector handshake and persisted columns:

- pairing and the v1/v2 browser relay: `test/e2e.test.ts`;
- local-owner authentication and passkey-gated pairing approval: `test/gateway-local-auth.test.ts`;
- single sign-on: the ID token checks in `test/oidc.test.ts`, the headless provider and its pairing in `test/gateway-oidc-auth.test.ts`, and the control plane's sign-in, sign-up domains and linking in `test/oidc-signin.test.ts`; Google beside it, and email and password sign-in, in `test/password-signin.test.ts`;
- protocol-v3 sealed HTTP/WebSocket relay and tamper/replay checks: `test/e2e-relay.test.ts`, `test/e2e.test.ts`;
- a v3 session bound to its client's key, and refusal of a forged or replayed-elsewhere binding: `test/e2e-session-binding.test.ts`;
- sealed origins (protocol.md §12): the `tls` byte stream and no-downgrade record in `test/tls-stream.test.ts`, and the gateway's TLS listener (SNI routing without a key, closing what it can't route, per-IP and per-machine limits, the `origin.tls` audit) in `test/tls-router.test.ts`;
- Open on a machine with a sealed origin (to the app origin with no gateway passkey or relay session, in the installed app's frame, the `remotes.sealed` refusal, waking a stopped hosted machine first): `test/sealed-open.test.ts`; the listener behind a PROXY protocol passthrough in `test/tls-router.test.ts`, and its settings in `test/release-config.test.ts`;
- machine origin certificates (`sealed-origin`, `cert.request`): `test/origin-certs.test.ts`, and against Pebble (Let's Encrypt's test CA, when installed) `test/origin-certs-pebble.test.ts`;
- a machine's own origin server behind the TLS listener (TLS it terminates, sign-in signed on its own origin, CSRF, preview grants, SSE, uploads, the terminal WebSocket, cookie rotation and the sign-in limits): `test/origin-server.test.ts`, and its sign-in page in a real browser in `test/browser.test.ts`;
- optional CA bootstrap, passkey-gated enrollment, TLS listener validation and live socket revocation: `test/mtls.test.ts`, `test/mtls-enrollment.test.ts`, `test/mtls-runtime.test.ts`;
- passkey-pinned connector sessions: `test/verified.test.ts`;
- mate links, SSH authorization, `/v1/dial` and `/v1/machines`: `test/matelink.test.ts`;
- a ship's fleet and entitlements (`/v1/fleet`, `fleet.changed`, `serve: false`): `test/fleet.test.ts`;
- a person's fleets from their computer (`/v1/fleets`): `test/fleets-api.test.ts`;
- a ship's knowledge access (`knowledge.access`, `knowledge.refresh`, the `/v1/knowledge/mcp/<slug>` endpoint, ontology proposals): `test/knowledge.test.ts`;
- a second mate on a new machine of its own (`mate.machine`, `/mates/launch/<id>`): `test/mate-launch.test.ts`, with Fleetyard's page in `test/hosted.test.ts` and `test/onboarding.test.ts`;
- hosted-machine lifecycle: `test/hosted.test.ts` and `test/hosted-provision.test.ts`.

## HTTP and WebSocket surface

All `/v1` routes below are on the control host. JSON responses are `no-store`. Protocol v1, v2 and v3 are accepted where noted; current connector maximum is v3.

| Surface | Current contract |
|---|---|
| `GET /source` (and `HEAD`) | AGPL-3.0 §13 source link, served by both the headless Gateway and the Fleetyard compatibility composition. Redirects 302 to `WHC_SOURCE_URL` with `cache-control: no-store` when set; 404 when unset. See [deploy](deploy.md#source-code-link). |
| `POST /v1/pair/start` | Starts a user-approved connector pairing. The connector supplies its protocol, Ed25519 public key, displayed name/platform and agent metadata; v2 also supplies a purpose-tagged passkey-pin challenge. Returns pairing id, typed user code, verification URL, key fingerprint, expiry and poll interval. Invalid input returns 400, unsupported version 426, rate limits 429. |
| `POST /v1/pair/poll` | Connector proves possession of the pairing key by signing the pairing id. Returns `pending`, `approved` (device id/name/user, the organisation fleets it was connected to, and for v2, the signed pins result), or `denied`; expired pending pairings return 410. Poll rate limiting returns 429. |
| `POST /v1/pair/redeem` | Fleetyard v1 only: redeems a one-time pairing key made on the gateway with a passkey. The connector signs the key's challenge with its device key. Returns 201 (200 on retry) approved, as `/v1/pair/poll`; 401 unknown key or bad signature; 410 the key was used, expired or cancelled; 400 malformed, 426 unsupported protocol, 403/429 remotes off or too many machines. See `docs/protocol.md` §3.7. |
| `POST /v1/pair/provision` | Hosted connector proves possession of its new device key while redeeming the machine's one-use provisioning token. Non-AWS development targets retain the direct path. AWS targets provide a region-specific, provider-signed instance identity matching the expected account, instance, image and region when verification succeeds. Missing or unverifiable proof enters an explicit fingerprint fallback. Verified AWS identity plus the provisioning token and device proof of possession automatically trusts the key and returns 201. The fallback stages the key and returns 202 until an administrator checks the instance and fingerprint directly in AWS and confirms with a passkey and explicit fallback consent. Invalid device signatures, used or expired tokens, and mismatched keys return 401. Protocols below v1 return 426. |
| `POST /v1/device/unpair` | Device-key signature over device id and timestamp revokes that device; successful handling returns 204. |
| `GET /v1/connect` (WSS; WS for loopback HTTP development) | One outbound connector socket per device. V3 auth includes the device-key-signed E2E key binding. |
| `GET /v1/e2e/devices/<deviceId>/key` | Signed-in owner gets the current public E2E binding; clients must verify it against their locally pinned device key. |
| `POST /v1/mtls/enroll` / `POST /v1/mtls/revoke` | Optional native mTLS certificate lifecycle. Product Control enroll and rotation: owner session + recent passkey step-up + device-key signature over the exact CSR. Headless `wheelhouse-gateway start` (native mTLS enabled) serves only `POST /v1/mtls/revoke`, authorized by a device-key signature over the serial; a device can revoke only its own certificates. Headless enroll and rotate are not served because there is no passkey surface, so headless issuance is absent. |
| `POST <relay-host>/__whc/e2e/http` / `WSS <relay-host>/__whc/e2e/ws` | V3-only sealed app relay; gateway forwards ciphertext and refuses legacy plaintext app paths for v3 devices. |
| `GET /v1/dial` (WSS) | Paired computer to its owner's hosted machine SSH stream. Performs caller, owner, machine state, connector capability, and signed mate-list checks before opening a machine-checked TCP stream. |
| `POST /v1/machines` | Paired computer's device-key-signed JSON request. `request` is the exact JSON string covered by the signature and contains action, timestamp and one-use nonce. Actions: `list`, `status`, `start`, `stop`, `home.events`, `home.launch`, `home.drain`, `home.stop`, `ssh-key`, `ssh-key.remove`, `mate.machine`, `mate.register`, `mate.retire`. Whole-home operations also carry a separately client-signed, target-bound intent; the connector independently verifies it against its signed mate list. |
| `GET /v1/fleet` | Fleetyard only. A paired ship's fleet document: its org, its person's role and teams there, the organisation fleets it is connected to, and every entitlement resolved with the reason it is off. Signed with the device key in `X-WHC-Device`, `X-WHC-Ts`, `X-WHC-Nonce` and `X-WHC-Sig` over `whc-fleet-v1\n<deviceId>\n<ts>\n<nonce>`; fresh, one-use, 120 per ship per 10 minutes. 400 malformed or replayed, 401 unknown device or bad signature, 403 removed device or disabled account. See `docs/protocol.md` §6.11. |
| `GET/POST /v1/fleets/**` | Fleetyard only. A paired computer's person's fleets, for Wheelhouse's Fleet plugin: list them, make one, look up or join with an invite, a fleet's people and machines, and take their own machine out of a fleet or put it back. Signed as `/v1/portal` is, over `whc-fleets-v1\n<deviceId>\n<ts>\n<nonce>\n<METHOD>\n<pathAndQuery>\n<b64u sha256(body)>`; fresh, one-use, 120 per ship per 10 minutes; a hosted machine's connector may only read. See `docs/protocol.md` §6.14. |
| `POST /v1/crew/leases`, `GET/DELETE /v1/crew/leases/{id}`, `POST /v1/crew/leases/{id}/renew` | Crew Dispatcher routes, only when configured/enabled. Require its configured bearer token, an idempotency key for creation, and use bounded request bodies. See [crew-dispatcher.md](crew-dispatcher.md). |
| `POST /v1/knowledge/mcp/<team slug>` | Fleetyard only. A ship's knowledge access to one team's Docket as an MCP server, bearer-authorized with a token handed out over the connector socket. See `docs/protocol.md` §6.13. |

### Connector handshake and version rules

The connector exchange is three JSON text messages (v1-v3):

1. Gateway → connector: `hello` with `protocol`, a fresh base64url nonce encoding 32 random bytes, and server version.
2. Connector → gateway within 10 seconds: `auth` with its highest supported protocol, device id, Ed25519 signature over `whc-connect-v1\n<nonce>\n<deviceId>`, agent metadata and advertised features. V2 includes the credential ids of pinned passkeys.
3. Gateway → connector: `ready` with the negotiated protocol, device id, heartbeat interval, stream/body/frame limits and gateway-supported features.

Negotiation is `min(connector protocol, gateway protocol)`; the supported range is v1–v3. No compatible version yields close code 4426. V2 adds machine-verified passkey sessions; v3 adds a target-key binding and E2E relay. A pinned connector that negotiates v1 refuses relayed sessions, and a v3 connector refuses plaintext app relay after downgrade. Unknown additive JSON fields and unknown control-message types are ignored within a protocol version.

The supported range is v1–v3. V2 adds machine-verified passkey sessions; v3 adds a device-key-signed online X25519 key binding and sealed relay support. A v3 `auth` includes `e2eKey`; the gateway verifies its signature against the enrolled Ed25519 key and exposes the current public binding only to the device owner at `GET /v1/e2e/devices/<deviceId>/key`. A reconnect rotates the online X25519 key and invalidates prior E2E envelopes. V3 requests to ordinary plaintext relay paths are refused with 426; v2 continues to use its prior relay path. Separately, hosted connectors may add `targetId`, a dedicated X25519 `targetEncryptionKey`, and `targetEncryptionKeySig` to `auth`; the Ed25519 device key signs the target id and exact encryption key. The gateway advertises `launch-envelope` only when the key binding verifies for that hosted machine. A connector may also ask for `fleet`; a gateway that answers `/v1/fleet` echoes it in `ready.features` and sends `{t:"fleet.changed",version}` after `ready` and whenever that ship's fleet document changes, and a headless gateway without fleets leaves it out. It may likewise ask for `knowledge`; a gateway with Docket connected echoes it and keeps the ship's MCP credentials for its person's teams current over the socket (`docs/protocol.md` §6.13), and a gateway without Docket leaves it out. `auth.serve: false` keeps a ship connected for `fleet.changed` without serving relay streams: the gateway echoes `ready.serve: false` and treats the device as offline for relaying. Clients must still check the Ed25519 device-key fingerprint locally. The default application heartbeat interval is 20 seconds. The gateway sends `{t:"ping",ts}` and expects `{t:"pong",ts}`; no pong for 2.5 intervals closes the socket with 4408. One active socket per device: a newer authenticated socket replaces the prior one with 4409. Current connector close codes include 4400 (malformed or unexpected control), 4401 (unknown device/bad signature), 4403 (revoked), 4408 (auth/heartbeat timeout), 4409 (replaced), 4426 (unsupported version) and 4429 (connect rate limit). Pairing and security details are in `docs/protocol.md` §§1–4 and 11. The bounded E2E replay guard is the only replay check on an unpinned connector and fails closed at its 100k-entry cap; see `docs/protocol.md` §11.2 for its scope, the resulting availability trade-off, and the persistence/pinning follow-up options.

### Dial, machine API and SSH authorization

`/v1/dial` begins with `hello`/nonce, then a device-key-signed `dial` naming the caller device and machine (id, full name or unambiguous `fy-<slug>`). `machineAuth` separately proves the caller signed for that machine. The gateway checks the paired, enabled, non-revoked caller; excludes hosted-machine connector identities; requires same-owner machine, running state, online connector with `ssh`, and latest owner-signed mate list naming the caller. The connector checks the machine-bound signature, timestamp and replay nonce itself. On acceptance the gateway sends `open`; raw SSH bytes then pass in binary frames, with `end` half-close. Refusals report stable string codes and close codes: bad request 4400, unknown device 4401, not allowed 4403, no machine 4404, not approved 4407, not running 4409, no SSH 4412, rate-limited 4429, and machine refused 4502. The gateway audits dial metadata and byte counts, not SSH bytes.

`home.launch`, `home.drain` and `home.stop` require an intent with exact `targetId`, `homeId`, expiry, request id and the target device-key fingerprint. Launch also carries the bounded project-reference list and typed harness/agent/model/effort/provider choices. `selectedSecretNames` is a unique list of at most 50 uppercase Vault identifiers. When it is non-empty, `credentialEnvelope` is required; an envelope may also carry runtime sign-ins when the Vault list is empty. The optional envelope is part of the signed launch intent, so a retry or changed envelope cannot be detached from the request. The client device key signs the exact intent bytes; the Gateway checks that key against the owner's latest passkey-signed mate list, verifies the envelope fingerprint against the target's currently advertised device-key-signed X25519 key, then relays the original intent and ciphertext. The target checks the signed intent, opens the envelope with its private target key, validates that its target/home/request and selected Vault names match, then passes credentials only to its local launch handler. `home.stop` invokes a fresh target-side drain check and refuses stop unless the signed report is recent and has zero in-flight work, open worker endpoints, pending replies, uncommitted worktrees and unbacked-up worktrees. The request id is the idempotency key; replays with changed payloads are rejected and identical retries reuse the stored receipt.

#### Wheelhouse `home.launch` credential contract

For a launch, the Wheelhouse client calls the existing signed `POST /v1/machines` API with this inner request (the outer `{deviceId, request, sig}` envelope remains unchanged):

```json
{
  "action": "home.launch",
  "machine": "<target UUID>",
  "intent": {
    "action": "launch",
    "targetId": "<target UUID>",
    "homeId": "<home identifier>",
    "allowedProjectRefs": ["<project ref>"],
    "runtime": {"harness":"firstmate","agent":"codex","model":"gpt-5","effort":"high","provider":"openai"},
    "selectedSecretNames": ["OPENAI_API_KEY"],
    "credentialEnvelope": {
      "version": 1,
      "targetId": "<target UUID>",
      "targetKeyFingerprint": "<uppercase SHA-256 fingerprint, eight groups of four hex digits>",
      "ephemeralPublicKey": "<base64url X25519 SPKI DER>",
      "nonce": "<base64url 12-byte nonce>",
      "ciphertext": "<base64url AES-256-GCM ciphertext>",
      "tag": "<base64url 16-byte GCM tag>"
    },
    "targetFingerprint": "<existing device-key fingerprint>",
    "expiresAt": 1790000000000,
    "requestId": "<UUID>"
  },
  "intentSignature": "<device-key signature over whc-home-intent-v1\\n + JSON.stringify(intent)>"
}
```

`intentSignature` signs the complete `intent`, including the envelope, in the exact property order shown by the object supplied to `JSON.stringify`. The outer machine request is then JSON-stringified and signed as for every `/v1/machines` call. Before sealing, Wheelhouse MUST verify the existing target `deviceKey` by the phase-3 trust flow, verify `targetEncryptionKeySig` over `whc-target-encryption-key-v1\n<targetId>\n<targetEncryptionKey>` using that key, and check the advertised target-key fingerprint. Seal with a fresh ephemeral X25519 key, HKDF-SHA256 (`targetId` salt; `whc-launch-envelope-v1\n<targetKeyFingerprint>` info), and AES-256-GCM with AAD `whc-launch-envelope-v1\n<targetId>\n<targetKeyFingerprint>`. The exported `sealToVerifiedTargetKey` helper implements that wire format.

The decrypted UTF-8 JSON payload is exactly:

```json
{
  "version": 1,
  "targetId": "<target UUID>",
  "homeId": "<same home identifier>",
  "requestId": "<same request UUID>",
  "selectedSecretNames": ["OPENAI_API_KEY"],
  "runtimeAuth": {"codex": {"access_token":"<native Codex auth JSON>"}},
  "vaultEntries": {"OPENAI_API_KEY":"<selected secret value>"}
}
```

`runtimeAuth` keys are limited to `claude`, `codex`, `pi` and `opencode`; each value is the JSON object to write as that runtime's native auth file. Target bootstrap maps these to `~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.pi/agent/auth.json` and `~/.local/share/opencode/auth.json`, respectively, using owner-only file and directory permissions. The local launch handler receives `vaultEntries` as environment values to supply to the worker process; the connector helper does not persist those values. The Vault object must contain exactly the names in `selectedSecretNames`, with string values (including empty strings where intentionally selected). Either a caller may send an envelope with `runtimeAuth` and empty Vault maps/lists, or send no envelope and `selectedSecretNames: []` for a credential-free launch. Plaintext is capped at 128 KiB so the signed API request and relayed connector control message stay within their bounds. The Gateway's durable command row may contain the signed intent and ciphertext envelope, never plaintext. The target does not return credential values in its result or errors.

`home.events` takes an acknowledged numeric cursor and returns sequence-ordered machine and home state events. When the cursor is absent, negative or ahead of the current cursor, it returns a fresh machine snapshot and marks `snapshotRequired`; otherwise the caller receives events after that cursor. The normalized phase is `provisioning`, `connecting` or `reachable`, separate from provider-specific state.

`/v1/machines` requires the same caller identity checks and a signed, fresh, one-use request. `list` and `status` return the caller's own machines; `start` starts stopped machines, `stop` stops running/starting/provisioning machines after the drain guard; `home.events` resumes from a cursor or returns a fresh snapshot; `home.launch`, `home.drain` and `home.stop` relay a separately signed typed intent to the target. `ssh-key` registers or replaces that computer's public key but does not grant access; the owner must approve it per machine with a passkey-signed mate list. `ssh-key.remove` revokes the key. `mate.machine` asks for a second mate on a new machine of its own (see "New mate machine" below). `mate.register` and `mate.retire` record a remote second-mate label/home only and do not let Fleetyard start, stop or reach it. Errors retain their existing HTTP status and `{error,message}` response. Full SSH action payloads and limits are in `docs/protocol.md` §§6.8–6.10.

### Passkey-signed sessions and mate lists

On a v2 pairing, the approval is bound to the connector's `whc-pair-v2` challenge and includes the passkeys it should pin. The connector verifies that signature itself. For a relay session, the machine issues a fresh `whc-session-v2` challenge; a WebAuthn assertion must have the right origin/RP id, nonce, purpose, user verification and a signature by a pinned credential. The gateway relays the assertion but cannot manufacture it. Each accepted session is limited by the machine to 30 days and to 12 hours without a stream, and the machine forgets it on `session.end`. A machine that refuses a session it no longer serves says `session.expired`, and the gateway ends that relay session only when it belongs to that machine.

A mate list is exact JSON content naming one machine, an increasing version, and the complete set of approved computers plus their device and SSH public keys. Its `whc-mates-v2` assertion signs the hash of those exact bytes. A machine accepts only a newer list for itself signed by one of its pinned passkeys. Gateway `forget` updates can remove a computer but cannot add one. SSH host keys are signed by the machine's device key and checked by the caller. These behaviors are covered end-to-end in `test/verified.test.ts` and `test/matelink.test.ts`.

### New mate machine

A second mate always gets a new hosted machine of its own: a `crew: room` machine, which runs no Firstmate of its own. Neither Fleetyard's page nor the machines API places a mate on a machine that exists. The same core (`src/hosted/mate-launch.ts`) serves both:

1. **Ask.** A paired computer sends `mate.machine` with `requestId` (a lower-case UUID it keeps), the mate's `name` (`^[a-z0-9][a-z0-9-]{0,39}$`, which also names its machine and its home `/home/captain/<name>`), `charter` (1–1000 characters), optional `projects` (up to 20 `repo` or `owner/repo`), `size`, an open `region`, optional `plan` (default `auto`), optional `agent`/`pay` setup answers and its `publicKey`. A `machine` field is refused. The key is registered as `ssh-key` would. Fleetyard's `/mates/new` form asks the same, with the chosen Firstmate as parent; for a parent that is one of the owner's computers, its live mate key stands in for `publicKey`. The ask is checked against the account's limits (a mate or machine with that name, 5 hosted machines, 30 mates, a passkey a machine can pin) and recorded in `mate_launches` with a reserved machine id. **Nothing is created.**
2. **Approve.** The owner opens `/mates/launch/<id>` (the `approve` URL), which shows the mate, the machine and its price, and the asking computer with its SSH short code. One passkey assertion does all of the following, refused unless the launch is the owner's own, still pending and under 30 minutes old:
   * It is the step-up. It is bound to the control session and the launch.
   * It signs the new machine's first mate list (version 1, naming that computer and key) when there is a key. Without a key it is a plain challenge.
   * The gateway then creates the room with the reserved id. That id is also its provider idempotency key, never one the asker chose.
   * It keeps the signed list and records the mate (`parent_ref` = the asking computer or the chosen Firstmate, `machine_ref` = the new machine, `home` = its name).
   * The launch is claimed once: a replayed approval launches nothing more.
3. **Progress.** The same `mate.machine` request id reports `launch.state` (`pending`, `launching`, `launched`, `failed`) and `launch.phase`:
   * `approve` and `expired`, before approval;
   * `failed`;
   * `provisioning` and `connecting`, while the machine comes up;
   * `link`, when the asking computer is not yet `keysReady`;
   * `seed`, when the machine is reachable over SSH;
   * `running`, when its connector reports the mate's home;
   * `stopped` and `gone`.

   A changed field under the same id is refused (409). Once launched, the answer carries `machine` (as `status` returns it), `mate` and `ssh: {alias: "fy-<slug>", user: "captain"}`.
4. **Seed and start.** The parent Firstmate seeds and starts the mate's home itself over SSH (`ssh fy-<slug>`), through Firstmate's remote second-mate path. A cloud parent first pairs a client identity of its own, as in [four-setups.md](four-setups.md#linking-a-second-mates-machine). Fleetyard runs nothing on the machine. Production connectors do not install a whole-home lifecycle handler, so `home.launch` is not the seeding path for hosted machines. After the connector starts, a room's first boot:

* links Firstmate's `fm-remote-entrypoint.sh` onto sshd's `PATH`;
* installs Firstmate's pinned Herdr;
* enables a boot-time oneshot that runs Firstmate's own remote doctor repair, which leaves its job worker and Herdr server running.

The parent's readiness check then passes without a repair over SSH. Proven on real AWS: Firstmate's `fm-remote-home-seed.sh` seeded a launched room in about 8 s. A later `mate.register` for that machine and home returns the recorded mate rather than adding another.

Security properties: a stolen device key can only *ask*; launching a billable machine and letting any computer reach it still take the owner's passkey on Fleetyard. That passkey is verified by the gateway, and its mate-list signature is verified again by the machine, which pins the owner's passkeys at first boot. Trust in the new machine's own identity is the existing AWS instance-identity enrollment. Asks and launches are audited (`mate.launch_asked`, `hosted.created` with `crew`, `mate.launched`).

### Relay and preview-grant rules

The relay is selected by the request Host (`<session-label>.<relay-domain>`); control-host requests route to Fleetyard. HTTP and WebSocket relay access requires the session's host-only relay cookie. A newly opened relay session is bound to the control session, device and user, and is subject to expiry, idle/revocation checks and audit/meter updates; its use keeps the control session alive. Control and relay cookies rotate in use, the replaced token working until the new one is used and a minute after. An ended session answers `401` with `x-whc-session: ended` and offers Sign in again (`/resume/<label>` on the control host); `/__whc/session` and `/__whc/resume` on the relay host are reserved for that. `test/sessions.test.ts` covers lifetimes, rotation, revocation and coming back. Same-origin POSTs are forwarded with rewritten Host/Origin and remote headers; cross-origin writes are rejected before reaching the machine. Relay responses strip cookie Domain attributes and gateway-owned relay cookies. Connector-side restrictions reject unsafe control paths and non-allowlisted preview ports.

A preview is entered through a short-lived, single-use grant minted from the live app relay host. The grant binds the session, port, destination host and safe next path; tampered, expired, replayed, cross-host or unsafe-next grants fail. Preview hosts do not accept writes without their own grant-derived relay cookie. `/__whc/` paths are reserved except for `/__whc/e2e/http` and `/__whc/e2e/ws`, which accept ciphertext envelopes only. `test/e2e.test.ts` exercises legacy v1/v2 relay rules; `test/e2e-relay.test.ts` verifies v3 HTTP and WebSocket payload confidentiality and session/sequence binding.

## Hosted machine state and provisioner boundary

The persisted state enum is `provisioning`, `starting`, `running`, `stopping`, `stopped`, `deleting`, `deleted`, `failed`. Normal transitions are `provisioning → running`, `running → stopping → stopped → starting → running`, and `running/stopped/failed → deleting → deleted`; provider errors, missing instances and unpaired-token expiry can produce `failed`. Provider state is reconciled by the hosted service; an online connector is separately required for `reachable`. A machine whose one-use provisioning token expires before pairing is stopped and marked failed-to-pair. Deletion revokes its connector device and ends relay sessions. Local and fake provisioners exercise the lifecycle without cloud calls; AWS construction is covered through the injected provisioner fake.

The current `Provisioner` surface is `create(InstanceSpec, idempotencyKey?) → instanceId`, `start(instanceId)`, `stop(instanceId)`, `destroy(instanceId)`, `state(instanceId) → InstanceState | undefined`, with optional `close()`, `canHibernate(instanceId) → boolean` and `hibernate(instanceId)` (hosted.md, "Stopping when idle"). AWS provider states remain distinct from the persisted gateway machine states.

## Persisted tables and row fields

The following column lists are the current PGlite/Postgres row shapes. Token columns store hashes where the protocol hands out a bearer token; signed mate-list `content` and `assertion` are retained exactly. `hosted_machines` additionally stores a launch idempotency key and the staged/confirmed first-boot device fingerprint. `home_commands` stores signed metadata, the optional ciphertext envelope and result receipts, never decrypted credential values. `hosted_events` is the durable state cursor. `test/gateway-contract.test.ts` checks the current ordered columns; behavior suites exercise the reads and writes.

| Table | Current columns |
|---|---|
| `users` | `id`, `name`, `is_admin`, `webauthn_user_id`, `created_at`, `disabled_at`, `github_id`, `github_login`, `github_token`, `github_token_at` |
| `passkeys` | `id`, `user_id`, `public_key`, `counter`, `transports`, `name`, `created_at`, `last_used_at` |
| `invites` | `id`, `token_hash`, `kind`, `is_admin`, `user_id`, `note`, `created_by`, `created_at`, `expires_at`, `used_at`, `used_by`, `revoked_at` |
| `sessions` | `id`, `token_hash`, `user_id`, `created_at`, `last_seen_at`, `expires_at`, `stepup_at`, `ended_at`, `ip`, `user_agent`, `github`, `prev_token_hash`, `prev_until`, `rotated_at` |
| `devices` | `id`, `user_id`, `public_key`, `fingerprint`, `name`, `platform`, `agent_version`, `paired_at`, `last_connected_at`, `last_seen_at`, `revoked_at`, `org_id`, `signed_v3_at`, `sealed_origin_at`, `machine_label`, `grants_at` |
| `pairings` | `id`, `public_key`, `fingerprint`, `user_code`, `name`, `platform`, `agent_name`, `agent_version`, `ip`, `choices`, `created_at`, `expires_at`, `status`, `user_id`, `device_id`, `decided_at`, `pin_challenge`, `pin_result` |
| `pairing_keys` | `id`, `user_id`, `key_hash`, `ip`, `pins`, `created_at`, `expires_at`, `used_at`, `pairing_id`, `cancelled_at` |
| `relay_sessions` | `id`, `label`, `user_id`, `device_id`, `control_session_id`, `created_at`, `expires_at`, `last_seen_at`, `ended_at`, `end_reason`, `ip`, `user_agent`, `requests`, `sockets`, `bytes_in`, `bytes_out` |
| `relay_entries` | `token_hash`, `session_id`, `port`, `created_at`, `prev_token_hash`, `prev_until`, `rotated_at` |
| `audit` | `id`, `at`, `user_id`, `device_id`, `kind`, `ip`, `detail` |
| `hosted_machines` | `id`, `user_id`, `name`, `size`, `region`, `plan`, `crew`, `state`, `state_at`, `stop_reason`, `provisioner`, `instance_id`, `device_id`, `created_at`, `deleted_at`, `running_since`, `active_at`, `meter_month`, `meter_ms`, `token_hash`, `token_expires_at`, `token_used_at`, `agent`, `auth`, `provider`, `opened_at`, `github_sent`, `ssh_host_keys`, `ssh_host_keys_sig`, `pins`, `org_id`, `create_request_id`, `pending_device_key`, `pending_trust_mode`, `provider_identity_at`, `trusted_device_fingerprint`, `trusted_device_at`, `trust_confirmed_by`, `drain_verified_at`, `hibernated_at`, `ephemeral`, `launched_for` |
| `mates` | `id`, `user_id`, `name`, `charter`, `parent_ref`, `machine_ref`, `projects`, `home`, `created_at`, `retired_at`, `org_id` |
| `github_signins` | `id`, `token_hash`, `state`, `verifier`, `next`, `created_at`, `expires_at`, `github_id`, `github_login`, `github_name`, `github_token`, `github_scopes` |
| `access_requests` | `id`, `kind`, `contact`, `note`, `ip`, `created_at`, `invited_at`, `invite_id`, `dismissed_at`, `handled_by` |
| `ssh_keys` | `id`, `user_id`, `device_id`, `public_key`, `fingerprint`, `created_at`, `revoked_at` |
| `machine_mate_lists` | `machine_id`, `user_id`, `version`, `content`, `assertion`, `signed_at` |
| `mate_launches` | `id`, `user_id`, `request_id`, `device_id`, `parent_ref`, `name`, `charter`, `projects`, `size`, `region`, `plan`, `agent`, `auth`, `provider`, `ssh_key_id`, `machine_id`, `mate_id`, `state`, `message`, `created_at`, `expires_at`, `decided_at`, `ephemeral`, `launched_for` |
| `home_commands` | `request_id`, `user_id`, `machine_id`, `intent_hash`, `intent`, `intent_signature`, `signer_device_id`, `status`, `result`, `created_at`, `updated_at` |
| `hosted_events` | `cursor`, `machine_id`, `home_id`, `user_id`, `state`, `reachable`, `at` |
| `hosted_reservations` | `user_id`, `slot`, `request_id`, `machine_id`, `created_at` |
| `organizations` | `id`, `slug`, `name`, `kind`, `plan`, `personal_of`, `created_by`, `created_at`, `suspended_at`, `docket_binding` |
| `org_members` | `org_id`, `user_id`, `role`, `joined_at` |
| `org_domains` | `domain`, `org_id` |
| `operator_overrides` | `org_id`, `feature`, `state`, `limits`, `reason`, `set_by`, `set_at` |
| `org_features` | `org_id`, `feature`, `enabled`, `limits`, `why`, `set_by`, `set_at` |
| `team_features` | `team_id`, `feature`, `enabled`, `limits`, `why`, `set_by`, `set_at` |
| `spend_notices` | `org_id`, `month`, `level`, `spent`, `cap`, `at` |
| `fleet_devices` | `org_id`, `device_id`, `granted_by`, `granted_at`, `removed_at`, `removed_by` |

## Versioned adapter interfaces

The runtime exports these contracts from `src/gateway/spi.ts`; `GATEWAY_SPI_VERSION` is currently 1. Product policy remains distinct from identity. The generic interfaces do not name Fleetyard setup answers, account columns or routes. The legacy Fleetyard `Provisioner` specializes `TargetProvisioner` with its hosted-machine input type outside the generic SPI; its AWS and local providers continue to be constructed by the compatibility composition. The headless Gateway separately exports provider-neutral GCloud and Kubernetes target adapters; their typed first-boot specs are provider adapter inputs, not Fleetyard account records.

```ts
interface StoragePort {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

interface AuthProvider {
  readonly spiVersion: 1;
  authenticate(request: Request): Promise<Principal | undefined>;
  begin?(request: Request): Promise<AuthChallenge>;
  complete?(request: Request, challenge: AuthChallenge): Promise<Principal>;
  revoke?(principal: Principal): Promise<void>;
}

interface AuthorizationPolicy {
  readonly spiVersion: 1;
  authorize(principal: Principal, action: GatewayAction, resource: GatewayResource): Promise<AuthorizationDecision>;
}

interface TargetProvisioner<TargetSpec, TargetRef = string, ProviderState = unknown> {
  readonly spiVersion?: 1; // legacy Fleetyard provisioners omit this during the compatibility transition
  create(spec: TargetSpec, idempotencyKey?: string): Promise<TargetRef>;
  start(target: TargetRef): Promise<void>;
  stop(target: TargetRef): Promise<void>;
  destroy(target: TargetRef): Promise<void>;
  state(target: TargetRef): Promise<ProviderState | undefined>;
  close?(): Promise<void>;
}

interface Scheduler<Event> {
  readonly spiVersion: 1;
  schedule(at: number, event: Event, idempotencyKey: string): Promise<void>;
  cancel(idempotencyKey: string): Promise<void>;
}

interface EventSource<Cursor, Event> {
  readonly spiVersion: 1;
  subscribe(after: Cursor | undefined, deliver: (event: Event, cursor: Cursor) => Promise<void>): Promise<() => void>;
}

interface RemoteAccessTransport<Session, Request, Response> {
  readonly spiVersion: 1;
  open(session: Session): Promise<RemoteAccessConnection<Request, Response>>;
}
```

`AuthProvider` establishes a principal; `AuthorizationPolicy` decides whether that principal may perform an action. The headless local provider implements that SPI, and its single-owner pairing policy is a separate `AuthorizationPolicy`; knowing the configured local credentials does not itself define permission to other Gateway actions. The local provider is selected only by `auth.provider: "local"` in the runtime config, and the OpenID Connect provider (`OidcAuthProvider`) only by `auth.provider: "oidc"`. With it, `AccountPairingPolicy` lets any signed-in, enabled account decide pairings into its own account. The same OpenID Connect relying party (`src/oidc.ts`) signs people in to the Fleetyard compatibility composition on a self-hosted gateway (`WHC_OIDC_*`, [deploy.md](deploy.md#single-sign-on)). GitHub OAuth remains in the Fleetyard compatibility composition rather than being inferred by the headless CLI. `TargetProvisioner` owns provider lifecycle only, and its generic type parameter keeps provider-specific requests outside the Gateway SPI. Hosted create requests reserve one of five per-user machine slots and an idempotency key before provider launch; AWS passes the key as EC2's `ClientToken`, while current legacy hosted adapters accept an optional idempotency key during migration. The AWS first-boot verifier uses the region's RSA-2048 instance-identity certificate and checks the expected account, instance id, AMI and region. The supported open region is us-east-1. A target connector installs `HomeLifecycleHandler` to execute typed whole-home commands and provide durable request receipts plus a fresh drain inspection; stop/delete require that signed receipt only from a reachable connector advertising the capability, and otherwise keep only the reported in-flight-work guard. The FleetYard create path self-serves within the owner's own entitlements, with an operator's launch (`by: 'operator'`) only for an invite-only fleet; billing stays display-only, the default plan remains auto-stop, and spend is capped twice: by the operator's gateway-wide circuit breaker (`WHC_HOSTED_MAX_MACHINES`, `WHC_HOSTED_MONTHLY_BUDGET`; [hosted.md](hosted.md#gateway-limits)), then by each fleet's own `monthly_spend` limit ([hosted.md](hosted.md#monthly-spend-cap)). `Scheduler` and `EventSource` define the future timer/event seam; the configured module is currently a stub, not an installed scheduler. `RemoteAccessTransport` defines an authorized-session adapter seam; the runtime's relay is not yet adapted to this separate interface. The Gateway Crew Dispatcher exposes configured slot leasing, but durable Firstmate task/worktree placement, target-side start receipts, state reconciliation, no-mistakes integration and safe teardown remain Firstmate-owned work; see [crew-dispatcher.md](crew-dispatcher.md). `CrewPlacement` remains a future Firstmate-owned capability and is not implied by today's whole-machine provisioner.
