# Crew Dispatcher and Firstmate worker placement proposal

This document describes the Gateway-side single-worker lease API and the Firstmate changes needed to consume it safely. The Gateway can allocate a configured target slot and return a connection. It does **not** own a Firstmate task backlog, create worktrees, run arbitrary commands, or decide whether work is complete. Whole second-mate homes remain a different product and lifecycle.

## Gateway contract

Enable the `crew-dispatcher` module and configure one or more already-reachable targets. Each target has a stable lowercase id, a connection transport (`ssh` or `gateway`), a credential-free endpoint, an optional SSH host-key value, and a capacity. The endpoint is routing information, not an authorization token. Put the API bearer token in the environment variable named by `crewDispatcher.tokenEnv`; never put it in the JSON config or a URL. Use HTTPS for non-loopback deployments.

```json
{
  "version": 1,
  "publicUrl": "https://gateway.example.net",
  "listen": { "host": "0.0.0.0", "port": 8787 },
  "storage": { "kind": "postgres" },
  "modules": ["remote-access", "crew-dispatcher"],
  "crewDispatcher": {
    "tokenEnv": "WHC_CREW_DISPATCHER_TOKEN",
    "leaseDurationMs": 3600000,
    "targets": [
      {
        "id": "worker-east",
        "transport": "gateway",
        "endpoint": "wss://worker-east.example.net/connect",
        "capacity": 4
      }
    ]
  }
}
```

The current target list is static configuration: targets must already be provisioned and reachable. GCloud and Kubernetes provisioners provide whole-target lifecycle separately; this initial dispatcher does not silently create cloud resources. The Gateway serializes lease operations within its process and stores leases in its configured database. Keep one active Gateway replica for now: connector socket state and this lease admission path are not a distributed coordinator.

### API

All routes require `Authorization: Bearer <token>`. The token must be at least 32 characters and is compared without logging or echoing it. Request bodies are limited to 16 KiB.

- `POST /v1/crew/leases` with `Idempotency-Key: <stable-key>` and `{"workerId":"<durable-firstmate-worker-id>","targetId":"worker-east"}`. `targetId` is optional for automatic selection. Returns `201` with a lease id, target, expiry and connection. Repeating the same request with the same key returns the same active lease. Reusing a key for different worker/target input is rejected.
- `GET /v1/crew/leases/<lease-id>` returns the current lease; released or expired leases return `410` with their terminal state.
- `POST /v1/crew/leases/<lease-id>/renew` extends an active lease by the configured duration. Firstmate must renew well before expiry; an expired lease cannot be revived.
- `DELETE /v1/crew/leases/<lease-id>` releases the slot. Repeating release is safe.

The API returns only a transport, endpoint, target id and configured host-key value. It accepts no shell strings, command payloads, repository contents, Vault values, or arbitrary task context. A target that needs task material should receive the narrow manifest from Firstmate through its separately trusted placement channel.

## Proposed Firstmate-side placement contract

Firstmate is a separate upstream project and was not changed here. Add a placement backend alongside existing local and whole-secondmate-home execution, rather than routing an individual worker through a remote home's general shell:

```text
WorkerPlacement = local | secondmate-home | gateway-target
```

A durable Firstmate worker record should keep, at minimum:

- the stable worker/task id and request id;
- target id, Gateway lease id and lease expiry;
- delivery branch and leased worktree identity;
- the remote connection descriptor (with private credentials kept in the platform secret store, not the record/transcript);
- last acknowledged state cursor, current lifecycle state, and reconciliation/error reason.

A Gateway-target placement adapter should perform these steps:

1. Admit capacity and validate the task/project charter locally before requesting a lease. Use a stable idempotency key derived from the durable worker request id.
2. Request a slot. Verify the returned transport and target match the selected policy, and verify or pin the SSH host identity through the existing Firstmate SSH policy. A `gateway` endpoint must be bound to a device/target identity already approved by Wheelhouse; it is not trusted merely because the Gateway returned it.
3. Stage only the worker's delivery branch, project manifest and explicitly allowed configuration/material. Clone a validated origin on the target where possible; do not copy a primary checkout, arbitrary home directory, conversation history, local environment, SSH private keys, or the whole Vault.
4. Invoke a fixed worker-start capability, not a generic arbitrary-command endpoint. The target reports a signed/typed receipt with worker id, target id and request id before Firstmate marks the worker `starting` or `running`.
5. Renew the lease during work and persist acknowledgements/state cursors. Deliver output, status, handoff and reply through Firstmate's existing event/reply path. The Gateway is transport/provisioning, not the source of truth for task completion.
6. On completion, cancel, or failed admission, stop only that worker through the fixed target capability, collect the final receipt, preserve/commit or back up the worktree according to existing delivery rules, then release the lease. Reconcile idempotently after crashes.

## Failure, drain and security semantics

- A network timeout or lost response means **unknown**, not dead. Query the idempotent lease and target receipt before retrying. Never start a duplicate local worker just because the Gateway cannot be reached.
- Expired leases free admission capacity but do not prove that a remote process stopped. Firstmate must reconcile the worker process before reusing its target slot; if target state is unavailable, mark it unknown and quarantine the slot rather than run overlapping work.
- Draining a whole machine requires Firstmate to report no working worker, validation/no-mistakes run, pending reply/handoff, or uncheckpointed work. A provider stop/delete must be refused while that result is missing or unknown. Lease release alone is not a drain receipt.
- Use an authenticated, TLS-protected Firstmate-to-Gateway channel. The initial API uses an operator-issued bearer credential from an environment/secret store; a future multi-tenant deployment should replace the shared token with scoped, revocable client identity (potentially mTLS) and per-worker authorization. mTLS authenticates the transport peer; it does not replace target-side signatures or encrypt payloads from a Gateway that terminates TLS.
- Do not send Vault values, user login tokens, transcripts or arbitrary files through a Gateway-readable channel. If a worker needs selected secrets, require explicit grants and end-to-end encryption to a verified target key; a normal database row or Kubernetes Secret is not end-to-end encryption.
- Separate OS users/containers and resource limits are required before claiming hostile-worker isolation. A worktree or Vault grant alone is not a sandbox.

## Scope and follow-up

This Gateway implementation provides authenticated allocation/release, bounded/idempotent HTTP requests, expiry/renewal and configured endpoint return. It deliberately does not alter Firstmate's worker records, worktree leasing, no-mistakes lifecycle, event/reply routing, task queue, target-side worker start protocol, or safe whole-home drain. Those are upstream Firstmate design and implementation work and must be reviewed there before individual worker placement is advertised as production-ready.
