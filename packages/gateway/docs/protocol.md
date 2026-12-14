# Connector ↔ gateway protocol, versions 2 and 3

This is the contract between the **connector** (inside Wheelhouse, on the user's machine) and the
**gateway** (this repository, at `https://gateway.example.net`). Sections 1–10 describe the v2 compatibility
contract; §11 adds protocol v3 target-key-bound end-to-end relay encryption and optional native mTLS;
§12 specifies machine-terminated origins, where the machine itself is the browser's TLS endpoint.
It is complete enough to build a connector without reading the gateway's code. [design.md](design.md) explains the reasons.

In this document **MUST**, **SHOULD** and **MAY** have their RFC 2119 meanings.

Conventions:

- `b64u(x)` is base64url without padding.
- Times are Unix milliseconds.
- `GATEWAY` is the configured gateway origin. Examples use `https://gateway.example.net`.
  Loopback development can use `http://127.0.0.1:<port>`.
- All JSON is UTF-8.

## 1. Versioning

- The protocol version is an integer. Version 2 adds **connector-verified sessions**: the machine pins the user's passkeys at pairing (§3.1, §3.2) and serves only relay sessions one of them signed (§6.6). Version 3 adds a device-key-signed connector encryption key and sealed HTTP/WebSocket relay routes (§11), and the optional `sealed-origin` feature, where the machine terminates the browser's TLS itself (§12).
- The connector sends the highest version it speaks (`protocol`) in `pair/start` and in `auth`.
  The gateway answers with the version it will use (`ready.protocol`), which is never higher than
  the connector's. If the gateway can't speak any version the connector supports, it answers HTTP
  `426` (pairing) or closes with `4426` (socket). The connector then stops and tells the user to
  update Wheelhouse.
- The gateway speaks versions 1, 2 and 3. A version-1 connector gets `ready.protocol` 1 and none of the version-2/3 behavior; a version-2 connector keeps its existing passkey-verified plaintext relay; a version-3 connector requires sealed application relay and refuses plaintext `req`/`ws` controls by default. A v3 connector talking to a v1/v2 gateway MUST NOT silently downgrade its application relay.
- **No silent downgrade.** A connector that has pinned passkeys MUST refuse every relayed stream unless a pinned passkey signed its session (§6.6). A v3 connector MUST additionally refuse plaintext application relay whenever `ready.protocol` is below 3; it SHOULD tell the user that trusted-client E2E is unavailable. A gateway that answers `ready.protocol` 1 cannot have sessions signed, so pinned connectors refuse all sessions.
- Within a version:
  - fields may be **added**, so receivers MUST ignore unknown JSON fields;
  - control messages may be added, so receivers MUST ignore an unknown `t`;
  - optional behaviour is negotiated with `features` lists (§4);
  - anything that changes the meaning of an existing message bumps the version.
- An unknown binary frame kind (§5) is a protocol error **for that stream only**: reset it with `protocol`. Frame kind `0x04` is reserved for v3 opaque E2E WebSocket envelopes.

## 2. Device keys

- Each machine has one **Ed25519** key pair, made by the connector at pairing time. The private
  key never leaves the machine. Store it with mode 0600, or in the OS keychain.
- The **public key** goes on the wire as `b64u(raw 32 bytes)`. In Node:
  ```js
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const raw = publicKey.export({ format: 'der', type: 'spki' }).subarray(12); // the SPKI prefix is 302a300506032b6570032100
  ```
- **Signatures** are `b64u(crypto.sign(null, Buffer.from(message, 'utf8'), privateKey))`, which
  is 64 bytes. Every signed message starts with a fixed context string and fields separated by
  `\n`, so a signature made for one purpose can't be replayed for another.
- The **fingerprint** shown to people is the first 10 bytes of `SHA-256(raw public key)`, in
  base32 (RFC 4648 alphabet, uppercase, no padding), grouped in fours:
  `ABCD-EFGH-IJKL-MNOP`. The connector shows it; the approval page shows the same value.

### 2.1 Passkeys and assertions (version 2)

The machine checks the user's passkeys itself, so it needs their public keys and the rules for
checking a signature. A **passkey**, as the gateway hands it to the connector to pin:

```json
{ "id": "<credential id, b64u>", "publicKey": "<b64u SPKI DER>", "alg": -7, "name": "MacBook Touch ID" }
```

- `alg` is the COSE algorithm: `-7` (ES256: ECDSA on P-256 with SHA-256), `-8` (EdDSA: Ed25519) or
  `-257` (RS256: RSASSA-PKCS1-v1_5 with SHA-256). A connector MAY refuse a list with any other.
- `name` is the user's name for the passkey, at most 60 characters, for showing only.
- A list of passkeys has 1 to 20 entries.
- The **passkey fingerprint** is the first 10 bytes of `SHA-256(SPKI DER)`, formatted like a device
  fingerprint (§2): `ABCD-EFGH-IJKL-MNOP`. The connector MUST show the fingerprints of the passkeys
  it pins, with their names, wherever it shows its pairing (Wheelhouse's Remotes page and
  `wheelhouse remote status`). The gateway's Account page shows the same values.

An **assertion** is the browser's answer to `navigator.credentials.get()`, as JSON:

```json
{ "id": "<credential id>", "type": "public-key",
  "response": { "clientDataJSON": "<b64u>", "authenticatorData": "<b64u>",
                "signature": "<b64u>", "userHandle": "<b64u, optional>" } }
```

The connector checks an assertion against a **challenge** it issued itself and a list of passkeys.
Every challenge says what it is for: it is `b64u(tag ‖ 32 random bytes)`, where `tag` is the UTF-8
of one of these (`\n` is the single byte `0x0A`):

| Purpose | Tag | Challenge bytes |
|---|---|---|
| Pairing approval (`pair/start` `pin.challenge`, §3.1) | `whc-pair-v2\n` | 44 |
| Opening a session (`session.challenge`, §6.6) | `whc-session-v2\n` | 47 |
| Opening a session bound to a client key (version 3, §11.2) | `whc-session-v3\n` | 47 |
| Changing pins (`pins.challenge`, §6.6) | `whc-pins-v2\n` | 44 |
| Approving a mate list (§6.8) | `whc-mates-v2\n` | 45 |
| Signing in on a machine's own origin (§12.5) | `whc-origin-session-v3\n` | 54 |
| Making a one-time pairing key (§3.7) | `whc-pair-key-v2\n` | 48 |

It MUST refuse the assertion unless:

1. `id` is the id of one of the passkeys in the list;
2. `clientDataJSON` is JSON whose `type` is `"webauthn.get"`, whose `challenge` carries the tag of
   the purpose being checked (otherwise the reason is `"signed a challenge for another purpose"`) and
   equals the challenge (b64u), whose `origin` equals GATEWAY (the machine's own app origin for a
   machine sign-in, §12.5), and whose `crossOrigin` is absent or
   false;
3. `authenticatorData` is at least 37 bytes, its first 32 bytes equal `SHA-256` of the RP ID, which
   is GATEWAY's host name (`gateway.example.net`), and its flags byte (byte 32) has both UP
   (`0x01`) and UV (`0x04`) set;
4. `signature` verifies over `authenticatorData ‖ SHA-256(clientDataJSON)` with that passkey's
   public key and `alg`. ES256 signatures are DER-encoded.

A mate list's challenge is the exception: its 32 bytes are not random but `SHA-256` of the list's
exact content, so the signature covers that list, and the list's `version` stops an old one being
replayed (§6.8). A pairing key's 32 bytes are `SHA-256` of the key, so only a machine holding the key
can match the signature, and the key itself works once (§3.7). A bound session's 32 bytes are `SHA-256` of the machine's `whc-session-v2` challenge
and the client's key (§11.2), so it is still good once. Otherwise each challenge is good **once**. The connector forgets it at the first check, whether it passes or
not, and after 6 minutes unused (the passkey prompt's 5, and one more), so a replayed signature is
refused. Each challenge also belongs to one purpose and one session or update: a signature made for
one can't be used for another, and its tag says so in the signed data itself. Signature counters are not checked: synced passkeys keep theirs at 0,
and single-use challenges already stop replays.

## 3. Pairing

Pairing works like the OAuth device-authorization flow (§3.1, §3.2), or with a one-time pairing key
the user makes on the gateway and pastes into the machine (§3.7). Every call is JSON over HTTPS and
needs no cookies.

### 3.1 `POST GATEWAY/v1/pair/start`

The connector sends:

```json
{
  "protocol": 2,
  "publicKey": "<b64u 32 bytes>",
  "name": "Chris's MacBook Pro",
  "platform": "darwin-arm64",
  "agent": { "name": "wheelhouse", "version": "0.42.0" },
  "pin": { "challenge": "<b64u of whc-pair-v2\n and 32 random bytes>" }
}
```

- `name` is 1–60 characters and suggests a name; the user can change it.
- `platform` is at most 40 characters.
- `agent.version` is at most 40 characters.
- `pin` (version 2) carries the challenge the approval signs (§3.2), tagged for pairing (§2.1).
  The connector makes it fresh for each pairing and keeps it until the pairing ends. The gateway
  answers `400` when it isn't `whc-pair-v2\n` and 32 bytes. A gateway that speaks only version 1
  ignores it.

On success the gateway answers `201`:

```json
{
  "pairingId": "<uuid>",
  "userCode": "WXVZ-2345",
  "verificationUri": "https://gateway.example.net/pair",
  "fingerprint": "ABCD-EFGH-IJKL-MNOP",
  "expiresIn": 600,
  "interval": 3
}
```

The connector shows `verificationUri` and the `userCode`, and MUST show the `fingerprint`
prominently next to the code. There is no clickable approval link: the user types the code. The
connector SHOULD check that the fingerprint matches the one it computes itself.

`userCode` is 8 characters from `23456789BCDFGHJKLMNPQRSTVWXZ`, shown as `XXXX-XXXX`. Matching is
case-insensitive and ignores the hyphen.

Errors:

| Status | Meaning |
|---|---|
| `400` | `{"error":"invalid_request","message":…}` |
| `426` | unsupported protocol |
| `429` | `{"error":"slow_down","retryAfter":<s>}`. Limit: 10 starts per IP per hour, and 3 pending pairings per public key. |

### 3.2 `POST GATEWAY/v1/pair/poll`

The connector proves that it holds the key:

```json
{ "pairingId": "<uuid>", "sig": "<sign('whc-pair-poll-v1\n' + pairingId)>" }
```

| Status | Body | Connector action |
|---|---|---|
| `200` | `{"status":"pending"}` | Poll again after `interval` seconds. |
| `200` | `{"status":"approved","deviceId":"<uuid>","name":"<final name>","user":{"name":"<display name>"},"fleets":[{"slug":"…","name":"…"}]}` | Save `deviceId` with the key. Pairing is done; connect (§4). |
| `200` | `{"status":"denied"}` | Stop and say so. Discard the key. |
| `410` | `{"status":"expired"}` | Stop. Discard the key, or start again with it. |
| `429` | `{"error":"slow_down","retryAfter":<s>}` | Polled faster than `interval`. Wait and add 5 s to the interval. |
| `401` | bad signature or unknown pairing | Stop. |

An approved result is returned to **every** correctly signed poll until the pairing expires, so a
lost response can be retried safely.

`fleets` lists the organisation fleets the machine is in now, as the approver ticked them under
**Connect it to** (design.md, "Machines as grants"); it may be empty. It is for telling the user, never
for deciding anything: the fleet document (§6.11) is where a connector reads them from then on. A
gateway from before grants leaves it out.

**Pins (version 2).** When `pair/start` carried `pin`, the approved result also carries:

```json
"pins": {
  "passkeys": [ { "id": "…", "publicKey": "…", "alg": -7, "name": "MacBook Touch ID" } ],
  "assertion": { "id": "…", "type": "public-key", "response": { … } }
}
```

- `passkeys` are all of the approving user's passkeys (§2.1).
- `assertion` is the approver's passkey signing `pin.challenge`. The approval page always asks for
  it, however recently the user signed in, and the gateway checks it too as the approval's step-up.

The connector checks `assertion` against `pin.challenge` and `passkeys` (§2.1). If it passes, the
connector pins `passkeys` and shows their names and fingerprints. If it fails, the connector MUST NOT
keep the device: it unpairs (§3.4), discards the key and tells the user. An approved result without
`pins` comes from a gateway that speaks only version 1: the machine is paired without pins and
serves sessions as in version 1, and the connector SHOULD say that it doesn't check sessions itself.

Pinning trusts the gateway at approval, while the user is at the machine typing its code. From then
on the pins change only when a passkey the machine already trusts signs the change **and** the user
approves it on the machine itself (§6.6). That approval is a trust-on-first-use event like pairing:
the signature doesn't cover the new list, so the machine trusts whatever fingerprints it shows when
the user approves, and a compromised gateway can choose them. Re-pairing is the way to start again.

### 3.3 What the user does (gateway side, for context)

The user opens `/pair` themselves, signs in and types the code shown on the machine. `/pair` takes
no code in the query string. The page shows the machine name (editable), platform, Wheelhouse
version, the IP it started from, and the time. When that IP differs from the approver's, it shows
a prominent warning saying whether it is also a different /24 (IPv4) or /48 (IPv6) network, or,
when one IP is IPv4 and the other IPv6, that the networks can't be compared. It shows the
requesting IP and a rough location (country and city from GeoIP when available, otherwise just
the IP).

The page then shows four fingerprints in random order, the real one and three decoys, and the
user picks the one their machine displays. A wrong pick denies the pairing (the next poll returns
`denied`). Only the right pick enables Approve. Approving or denying needs a passkey sign-in from
the last 15 minutes. When the pairing carries `pin`, the page lists the passkeys the machine will
pin, with their fingerprints, and Approve always signs `pin.challenge` with the passkey. The audit
event records both the requesting and the approver's IP. An approved pairing becomes a **device**
owned by that user.

### 3.4 Revocation and unpairing

- **From the gateway.** When the user removes the machine, the gateway closes its socket with
  `4403`, and every later `auth` from that device gets `4403`. On `4403` the connector MUST delete
  the key and device id, stop reconnecting, and tell the user the machine was removed (they can
  pair again).
- **From the machine.** `POST GATEWAY/v1/device/unpair` with
  `{"deviceId": "...", "ts": <ms>, "sig": "<sign('whc-unpair-v1\n' + deviceId + '\n' + ts)>"}`.
  The `ts` must be within 5 minutes of the gateway's clock. The gateway answers `204`, revokes the
  device and closes its socket. The connector deletes its key either way, even when it is
  offline: an unused key does no harm, and the user can remove the machine from My machines.

### 3.5 Pairing from a terminal

- Print `verificationUri` and `userCode` on their own lines, plus the fingerprint and the minutes
  left. A QR code of `verificationUri` is optional.
- Never open a browser when there is no TTY.
- Poll at `interval` and honour `slow_down`.
- Ctrl-C just abandons the pairing; it expires after 10 minutes.
- Headless `run` mode with no saved credential starts pairing and writes one log line containing
  `verificationUri`, `userCode` and `fingerprint` (there is no clickable approval link: the user
  types the code). It keeps polling, connects once approved, and starts a new pairing, with
  backoff, when one expires. With a saved credential it connects straight away.

### 3.6 `POST GATEWAY/v1/pair/provision` (hosted machines)

A machine the gateway created itself (hosted.md) pairs with the one-time token its user data
carries, instead of a code typed by a person:

```json
{
  "protocol": 2,
  "token": "<the provisioning token>",
  "publicKey": "<b64u 32 bytes>",
  "sig": "<sign('whc-provision-v1\n' + token)>",
  "platform": "linux-x64",
  "agent": { "name": "whc-connector", "version": "0.1.0" },
  "providerIdentity": { "document": "<raw AWS identity document>", "signature": "<base64 RSA signature>" }
}
```

`sig` proves the connector holds the key it names. For AWS, the connector retrieves the instance
identity document and raw base64 RSA signature from IMDSv2; the gateway verifies the regional AWS
certificate plus the expected account, instance id, image and region. If that proof is absent or
cannot be verified, the request enters an explicit fingerprint fallback instead of being accepted.
The token works once, for 60 minutes from when the machine was created. A verified AWS identity
plus the token and device proof of possession automatically trusts that key. Missing or unverifiable
AWS proof stages the Ed25519 key and returns `202` with `status:"pending-trust"`,
`trustMode:"fingerprint-fallback"` and its fingerprint; the key is not registered and the token is not
consumed. An administrator checks the fingerprint and instance id directly in AWS, then confirms
with a fresh passkey step-up and an explicit fallback checkbox. Once trusted, the gateway answers
`201` with the same body as an approved poll, without `pins`:
`{"status":"approved","deviceId":"<uuid>","name":"<name>","user":{"name":"…"}}`.
The key becomes a device of the machine's owner, named as the machine is.

| Status | Meaning | Connector action |
|---|---|---|
| `201` | paired | Save the key and `deviceId`, delete the token, connect (§4). |
| `202` | waiting for local confirmation; `trustMode` indicates provider verification or explicit fingerprint fallback | Keep the same key and token, show the fingerprint in the local console, and retry. Do not accept or pin passkeys yet. |
| `400` / `426` | malformed request, unsupported protocol | Stop. |
| `401` | bad device-key signature, or a token that is unknown, used, expired or whose machine is being deleted | Stop and delete the token: trying again can't help. |
| `429` | `{"error":"slow_down","retryAfter":<s>}`: this IP's starts and provisionings together exceed 10 an hour | Wait and try again. |

A connector started for a hosted machine never falls back to pairing with a code.

The user data that carries the token also carries the machine's id, provider kind and the owner's
passkeys (§2.1) as of its creation. The connector holds those pins until the provider identity and
local device-key ceremony complete; only then does it accept them, as an approved pairing's `pins`
would be pinned (§3.2). The Gateway does not claim that user data alone proves first-boot trust.

### 3.7 `POST GATEWAY/v1/pair/redeem` (a one-time pairing key)

Instead of typing a code on the gateway, the user signs in there, makes a **pairing key** with their
passkey on **Connect a computer** (`/pair`), copies it, and pastes it into Wheelhouse on the machine
they are connecting. The machine redeems it:

```json
{
  "protocol": 2,
  "key": "whpk_<32 characters, b64u of 24 random bytes>",
  "publicKey": "<b64u 32 bytes>",
  "sig": "<sign('whc-pair-redeem-v1\n' + key)>",
  "name": "Chris's MacBook Pro",
  "platform": "darwin-arm64",
  "agent": { "name": "wheelhouse", "version": "0.42.0" }
}
```

`name`, `platform` and `agent` are as in §3.1. `sig` proves the machine holds the key it names. The
connector trims whitespace around a pasted key; anything not matching `whpk_` and 32 b64u characters
is `400`.

A key:

- is made only after the user signs a challenge with their passkey on the gateway, and belongs to
  that user's account: the machine that redeems it becomes a device of theirs, and nobody else's;
- works **once**, and for 10 minutes from when it is made;
- can be cancelled on the page that shows it, and making a new key cancels the user's keys not used
  yet;
- is kept by the gateway only as its SHA-256, and never written to a log or the audit trail, which
  name the key by an id instead.

The page tells the user to paste it only into their own Wheelhouse and never to send it to anyone,
since whoever holds it can connect a machine as them. Once a machine redeems it, the page shows that
machine (its name, platform, address and device-key fingerprint) with a Disconnect button, and the
gateway mails the user, when it can, with where to disconnect it.

On success the gateway answers `201` with the body of an approved poll (§3.2), including `pins` for a
connector that speaks version 2:

```json
{ "status": "approved", "deviceId": "<uuid>", "name": "<name>", "user": { "name": "<display name>" }, "fleets": [], "pins": { "passkeys": [ … ], "assertion": { … } } }
```

`pins.assertion` is the user's passkey signing the key's challenge when the key was made:
`b64u('whc-pair-key-v2\n' ‖ SHA-256(key))` (§2.1). The connector works that challenge out from the key
it was given and checks the assertion against it with purpose `pairKey`, exactly as it checks an
approval's against `pin.challenge` (§3.2): if it fails, it MUST NOT keep the device. An account with
no passkey the machine can pin gets no `pins`.

The same machine (same `publicKey`) redeeming the same key again before it would have run out gets
the same answer with `200`, so a lost response can be retried; the approved pairing also answers
`/v1/pair/poll` like any other.

| Status | Body | Connector action |
|---|---|---|
| `201` / `200` | approved, as above | Check `pins`, save `deviceId` with the key, connect (§4). |
| `400` | `{"error":"invalid_request",…}` | Stop; the key or the request is malformed. |
| `401` | `{"error":"invalid_key"}` or `{"error":"unauthorized"}` | No such key, or `sig` is wrong. Ask for the key again. |
| `410` | `{"error":"key_used"}`, `{"error":"key_expired"}` or `{"error":"key_cancelled"}` | Say so; the user makes a new key. |
| `403` / `429` | `{"error":"remotes_off"\|"too_many_machines","message":…}` | Show `message`; the key is not used up. |
| `426` | unsupported protocol | Stop. |
| `429` | `{"error":"slow_down","retryAfter":<s>}`: this IP's starts, redeems and provisionings together exceed 10 an hour | Wait and try again. |

A Wheelhouse from before keeps pairing with a code (§3.1–§3.3): the gateway's `/pair` page still
takes one, under **Wheelhouse showing a code instead?**, and opens it when Wheelhouse sends its code
along.

## 4. The connection

`GET wss://<GATEWAY host>/v1/connect` (`ws://` for an `http://` GATEWAY in tests). The connector
sends `X-WHC-Protocol: 2` (the highest version it speaks) on the upgrade. It needs no other headers and no cookies.

The handshake is three text frames, each a JSON message (§5):

1. Gateway → connector: `{"t":"hello","protocol":2,"nonce":"<b64u 32 random bytes>","server":"wheelhouse-cloud/0.1.0"}`
2. Connector → gateway, within 10 s:
   ```json
   { "t": "auth", "protocol": 2, "deviceId": "<uuid>",
     "sig": "<sign('whc-connect-v1\n' + nonce + '\n' + deviceId)>",
     "agent": { "name": "wheelhouse", "version": "0.42.0" },
     "features": [], "pins": ["<credential id>"] }
   ```
   `pins` (version 2) lists the credential ids of the passkeys the machine has pinned, `[]` for
   none. The gateway offers only those passkeys when it has a session signed, and shows the user when
   they differ from the account's. `features` lists optional connector capabilities: `"github"`
   (§6.7), `"ssh"` (§6.8), `"pins-add"` (§6.6), `"home-lifecycle"` for typed whole-home commands,
   `"fleet"` to be told when its fleet changes (§6.11), `"knowledge"` to be given its person's teams'
   MCP endpoints and the tokens for them (§6.13), `"comms"` to hear its fleets' comms (§6.15),
   `"session-bind"` at version 3 to take only
   sessions bound to the client's session key (§11.2), `"sealed-origin"` to be the TLS endpoint for
   its own web origin (§12), and `"launch-envelope"` for target-key-bound
   encryption. The latter is advertised only with
   `targetId`, an X25519 `targetEncryptionKey`, and `targetEncryptionKeySig` in `auth`; the
   Ed25519 device key signs `whc-target-encryption-key-v1\n<targetId>\n<targetEncryptionKey>`.
   The gateway ignores unknown features and strips `launch-envelope` if this key binding fails.

   `serve` is optional and defaults to `true`. A ship that has joined a fleet but isn't serving
   remotes (Wheelhouse with Remotes stopped) sends `"serve": false`, so it stays connected to hear
   `fleet.changed` (§6.11) without carrying relay streams. The gateway then treats the device as
   offline for everything it would otherwise ask of it: it opens no stream to it and sends it no
   session, pins, GitHub or mate-list message; Open says the machine isn't serving remotes; and its relay
   sessions end after the offline grace period (§7), as for a machine that went offline. To start
   serving, the connector opens a new socket without `serve: false`, closing its own old one first
   (one socket per device, below). A gateway that predates `serve` ignores it, so a connector that
   sent it MUST still refuse every relayed stream itself (§6.4); `ready.serve` tells it the gateway
   understood.

   A connector that announces `protocol` 3 or higher MUST also sign that announced value: `auth`
   carries `protocolSig`, the device key's signature over
   `whc-connect-v2\n<nonce>\n<deviceId>\n<protocol>`. This binds the negotiated protocol into the
   device's connect proof, so a party able to tamper with the pre-auth handshake cannot force a v3
   connector down to plaintext relay by rewriting an unsigned `protocol` field. The gateway refuses
   (4400) any connect whose `protocolSig` fails to verify over the announced `protocol`, and any
   `protocol >= 3` connect that omits it. Once a device has connected with a protocol and
   `protocolSig` the gateway accepted this way, the gateway remembers it and refuses that device's
   later connects that announce a lower protocol or omit `protocolSig` — even if it also still holds
   a valid v1 `sig`. A device that has never sent a valid `protocolSig` keeps connecting at v1/v2
   exactly as before.
3. Gateway → connector:
   ```json
   { "t": "ready", "protocol": 2, "deviceId": "<uuid>", "heartbeatMs": 20000,
     "limits": { "maxStreams": 256, "window": 262144, "maxFrame": 65536,
                 "maxBody": 33554432, "maxWsMessage": 4194304 },
     "features": [] }
   ```
   `features` lists the connector's features the gateway takes and will act on: `"e2e"` at version
   3 (§11), `"fleet"` when this gateway answers `/v1/fleet` (§6.11), `"knowledge"` when it has
   Docket connected and gives ships knowledge access (§6.13), and `"sealed-origin"` when
   this gateway routes browsers' TLS to machines (§12.7); a gateway without fleets (a self-hosted
   one, today) leaves `"fleet"` out. `ready` carries `"serve": false` when the
   connector asked not to serve and the gateway will hold it to that; it leaves `serve` out otherwise.

The connector is **online** only after `ready`. It MUST NOT send anything except `auth` before
`ready`.

**One socket per device.** If a device connects while it already has a socket, the new socket
wins and the old one is closed with `4409`. On `4409` the connector MUST NOT reconnect by itself:
another process is using the same key, and two would fight. It logs that and stops until the
user restarts it. When the connector replaces its own socket (for example on a network change), it
MUST close or abandon the old socket before opening the new one, and ignore `4409` on a socket it
has already abandoned.

### 4.1 Heartbeats

- The gateway sends `{"t":"ping","ts":<ms>}` every `heartbeatMs`. The connector answers
  `{"t":"pong","ts":<same>}` at once.
- With no pong for `2.5 × heartbeatMs`, the gateway closes the socket with `4408`.
- If the connector receives **no frame at all** for `3 × heartbeatMs`, it treats the socket as
  dead, terminates it and reconnects.
- The connector MAY also send `ping`; the gateway answers with `pong`.
- WebSocket-level ping/pong frames are allowed but not required.

### 4.2 Close codes and reconnecting

| Code | Meaning | Connector action |
|---|---|---|
| `1000`, `1001`, `1012`, `1013` | normal close, server going away, restart, try again later | reconnect with backoff |
| `1006` (no close frame), any network error | connection lost | reconnect with backoff |
| `1011` | gateway internal error | reconnect with backoff |
| `4400` | protocol error (bad frame or message before `ready`) | reconnect with backoff; log it, it is a connector bug |
| `4401` | unknown device or bad signature | stop; ask the user to pair again |
| `4403` | device revoked | delete the credential and stop (§3.4) |
| `4408` | auth or heartbeat timeout | reconnect with backoff |
| `4409` | replaced by a newer socket for this device | stop (§4) |
| `4426` | unsupported protocol | stop; ask the user to update |
| `4429` | too many connects | reconnect with backoff, waiting at least 60 s |

**Backoff** uses full jitter: `delay = random(0, min(60 s, 1 s × 2^attempt))`. Reset `attempt`
to 0 once a socket has stayed `ready` for 60 s. A connector SHOULD also reconnect at once when
the OS reports that the network changed.

The gateway allows each device 30 connects per 10 minutes; beyond that it closes with `4429`.

### 4.3 Activity reports

A connector MAY report how busy its machine is, so the gateway leaves a hosted machine running
while it works with no one watching (hosted.md, *Stopping when idle*). Once `ready`, about once a
minute:

```json
{ "t": "activity", "cpu": 0.12, "tasks": 3, "homes": [{ "name": "firstmate", "tasks": 1 }, { "name": "fm-home", "tasks": 2 }] }
```

- `cpu`: the fraction (0–1) of all cores busy since the last report;
- `tasks`: the sum of Firstmate tasks in flight across the reported homes;
- `homes`: optional per-home task counts. Each entry contains only a home directory name and a
  count, never task names or content. A name is 1–100 of `A–Z a–z 0–9 . _ -` and does not start
  with `.`. Older connectors may omit `homes` and report only `tasks`.

The gateway keeps the last report of each connected device, in memory, clamps `cpu` to 0–1 and each
count to 0–1000, drops `homes` entries with other names, and counts the larger of `tasks` and the
sum of `homes`. It never answers one. A
gateway that doesn't know the message ignores it (§1), so a connector needs no version check to send
it. The reference connector sends it only with `--report-activity`, as a hosted machine's does.

## 5. Framing

The socket carries two kinds of WebSocket frame.

- **Text frames** carry exactly one JSON control message, an object with a string `t`. At most
  256 KiB.
- **Binary frames** carry stream data:

  ```
  byte 0      kind   0x01 = HTTP body bytes, or a byte stream's bytes (§6.8)
                     0x02 = WebSocket text message (payload is UTF-8)
                     0x03 = WebSocket binary message
  bytes 1–4   stream id, uint32 big-endian
  bytes 5…    payload
  ```

  For kind `0x01` the payload is at most `limits.maxFrame` (64 KiB); the sender splits larger
  bodies. For `0x02` and `0x03` the payload is one complete WebSocket message of at most
  `limits.maxWsMessage` (4 MiB). The direction comes from the stream: `0x01` from the gateway is
  request body, and from the connector it is response body; on a `tcp` stream it is bytes each way.

**Streams.** The gateway opens every stream and picks its id: a uint32 starting at 1, increasing,
never reused on the same socket. The connector never opens streams. A message about an unknown
or finished id is ignored, but a late `credit` or `reset` for a recently closed id is not an
error.

**Reset.** Either side can cancel a stream at any time with
`{"t":"reset","id":N,"code":"<code>","message":"<optional, ≤200 chars, no secrets>"}`. After a
reset neither side sends anything more for that id.

| Code | Sent by | Gateway answers the browser with |
|---|---|---|
| `refused` | connector: target or path not allowed (§6.4) | `403` |
| `unreachable` | connector: nothing listening on the local target, or it closed | `502` |
| `timeout` | either side | `504` |
| `too_large` | either side: body or message over the limits | `413` |
| `limit` | connector: too many streams | `503` |
| `cancelled` | gateway: the browser went away; connector: the local side aborted | (nothing) |
| `session_ended` | gateway: the relay session ended or the device was revoked | (nothing; the browser socket is closed) |
| `protocol` | either side: a malformed frame or message for this stream | `502` |
| `internal` | either side | `502` |

## 6. Relaying

### 6.1 Flow control

Every stream has a **credit window** in each direction, starting at `limits.window` (256 KiB).

- A sender keeps track of the payload bytes it has sent and that have not been credited back. It
  MAY send a binary frame only while that count is below the window. One frame may take it over
  the window, so one large WebSocket message can't deadlock.
- The receiver answers with `{"t":"credit","id":N,"bytes":k}` after it has passed `k` bytes on.
  "Passed on" means the local server has accepted them (connector), or the browser socket or
  response has accepted them (gateway), for example once a write callback fires or `drain` is
  emitted.
- A receiver SHOULD batch credits, sending one per 64 KiB passed on or whenever its queue drains.
- Data that breaks the window is a protocol error for that stream.

Only binary payload bytes count toward the window. Control messages don't.

### 6.2 The relay context

Every `req` and `ws` message carries a `relay` object. The connector uses it to label requests
for Wheelhouse and for its local log:

```json
"relay": {
  "sessionId": "<uuid>",
  "user": { "id": "<uuid>", "name": "<display name>" },
  "origin": "https://k7d2mq…x4.gateway.example.net",
  "previewOrigin": "https://k7d2mq…x4-p{port}.gateway.example.net"
}
```

- `origin` is the browser-facing origin of the Wheelhouse app.
- `previewOrigin` is the template for preview hosts; `{port}` is replaced with a local port
  number.

### 6.3 HTTP

The gateway sends:

```json
{ "t": "req", "id": 7, "target": { "kind": "app" },
  "method": "POST", "path": "/api/firstmate/uploads?name=a.png",
  "headers": [["content-type","image/png"],["content-length","48213"],["origin","https://k7d2mq…x4.gateway.example.net"]],
  "body": true, "originChecked": true, "relay": { … } }
```

**`target`** is one of:

- `{"kind":"app"}`: the local Wheelhouse server.
- `{"kind":"port","port":5173}`: a local preview port. The browser reached
  `<label>-p5173.<domain>`.

**`path`** is the request target from the browser: an absolute path with an optional query
string, at most 8 KiB. Paths under `/__whc/` belong to the gateway (entering relay and preview
hosts, and coming back to an ended session: design.md "Sessions") and are never relayed.

**`headers`** is the browser's header list as `[name, value]` pairs, with lowercase names and
order kept. It is at most 64 KiB and 200 entries. The gateway has already removed:

- hop-by-hop headers (`connection`, `keep-alive`, `proxy-*`, `te`, `trailer`,
  `transfer-encoding`, `upgrade`);
- `host`;
- `forwarded`, `x-forwarded-*` and `x-real-ip`;
- every `x-wheelhouse-remote*` header;
- its own `__Host-whc_*` cookies, taken out of `cookie`.

**`body`**: when it is `true`, body bytes follow as `0x01` frames, then `{"t":"req.end","id":7}`.
When it is `false`, the request has no body and no `req.end` follows.

**`originChecked`** is `true` when the browser sent an `Origin` and the gateway checked that it
equals the origin of the host the request came in on. For non-GET/HEAD/OPTIONS requests the
gateway refuses with `403` before relaying when `Origin` is present and doesn't match, or when it
is absent and `Sec-Fetch-Site` is present and not `same-origin`. A relayed unsafe request
therefore either has a checked `Origin` or has none. A GET with a foreign `Origin` is relayed
with `originChecked: false`, so the connector drops its `Origin`.

**Before calling the local server, the connector MUST:**

1. Set `Host` to the local target (`127.0.0.1:<wheelhouse port>` for `app`, `localhost:<port>` for
   `port`).
2. If `originChecked` is `true`, replace `Origin` with the local origin, `http://` + the Host from
   step 1. Without it, drop any `Origin`.
3. Remove any incoming `x-wheelhouse-remote*` headers, then add:
   - `X-Wheelhouse-Remote: 1`
   - `X-Wheelhouse-Remote-User: <relay.user.id>`
   - `X-Wheelhouse-Remote-Session: <relay.sessionId>`
   - `X-Wheelhouse-Remote-Origin: <relay.origin>`
   - `X-Wheelhouse-Remote-Preview: <relay.previewOrigin>`

   Wheelhouse uses these to know a request came through the cloud, and to map preview URLs
   (design.md, "Wheelhouse-side requirements").
4. Stream the body as it arrives, giving credit as the local server reads it (§6.1).

**The connector answers:**

```json
{ "t": "res", "id": 7, "status": 200, "headers": [["content-type","text/event-stream"],["cache-control","no-cache"]] }
```

- The response headers are at most 64 KiB and 200 entries.
- Then come the body bytes as `0x01` frames as they arrive (no buffering, so SSE works), then
  `{"t":"res.end","id":7}`.
- For a HEAD request, or a `204` or `304` response, `res.end` follows `res` directly.
- The connector SHOULD drop hop-by-hop headers.
- If the response's `Location` is an absolute URL pointing at the stream's own local target, the
  connector SHOULD make it path-relative (`/path?q`), so redirects stay on the relay host.

**The gateway then:**

- removes hop-by-hop headers;
- removes `Domain=` from every `Set-Cookie`, and drops any `Set-Cookie` that names a
  `__Host-whc_` cookie;
- passes everything else through.

**Timeouts:**

- If no `res` arrives within 60 s of the `req`, the gateway resets the stream with `timeout` and
  answers `504`.
- After `res`, a stream with no data in either direction for 5 minutes is reset with `timeout`.
  The SSE keep-alive comments every 15 s count as data.

### 6.4 What the connector must refuse

The connector is the last line of defence on the machine. It MUST reset with `refused` when:

- `target.kind` is `port` and the port is not one Wheelhouse currently reports as a preview (a
  task preview or a forwarded second-mate preview), or is the Wheelhouse port itself;
- the path, case-insensitive and percent-decoded, starts with `/api/wheelhouse/restart`;
- the cloud is turned off locally, or it connected with `serve: false` (§4);
- (version 2) it has pinned passkeys and `relay.sessionId` is not a session it verified (§6.6), or
  is one it verified more than 30 days ago, one with no stream for 12 hours, or one that ended.

It SHOULD keep a local log, without bodies or header values, of each relay session it sees: the
session id, user, first and last request time, and the number of requests. Wheelhouse SHOULD show
the active relay sessions and an off switch.

### 6.5 WebSocket

When a browser asks to upgrade, the gateway checks:

- that `Origin` equals the relay host's own origin (otherwise `403`, nothing relayed);
- that the relay cookie is valid.

It then sends:

```json
{ "t": "ws", "id": 9, "target": { "kind": "app" },
  "path": "/api/firstmate/terminal?cols=120&rows=40",
  "headers": [["origin","https://k7d2mq…x4.gateway.example.net"],["user-agent","…"]],
  "protocols": ["wheelhouse.terminal.v1","wheelhouse.token.…"],
  "originChecked": true, "relay": { … } }
```

`headers` has had the same headers removed as in §6.3, and also every `sec-websocket-*` header.
`protocols` is the browser's requested subprotocol list, in order.

The connector opens a WebSocket to the local target with the same Host, Origin and
`X-Wheelhouse-Remote*` rules as §6.3, and with exactly those subprotocols and no per-message
deflate. It then answers:

- on success, `{"t":"ws.accept","id":9,"protocol":"wheelhouse.terminal.v1"}`, where `protocol` is
  the subprotocol the local server chose, or `null`;
- on failure, `{"t":"reset","id":9,"code":"refused" | "unreachable" | "timeout"}`. When the local
  server answered the upgrade with an HTTP status, it SHOULD add `"status":<that code>`; the
  gateway passes it to the browser.

The gateway completes the browser's upgrade only after `ws.accept`, so the browser sees the real
subprotocol or the real failure. If no answer comes within 15 s, the gateway resets the stream
with `timeout` and answers the browser `504`.

After that:

- Messages travel in both directions as `0x02` (text) or `0x03` (binary) frames, one WebSocket
  message per frame, under flow control (§6.1).
- Either side ends the stream with `{"t":"ws.close","id":9,"code":1000,"reason":""}`, using the
  close code and reason (at most 123 bytes) from its side. The other side closes its socket with
  the same code. `1005` and `1006` are sent as `1000` and `1011`. After `ws.close` neither side
  sends more for that id, and no reply is needed.
- WebSocket streams have no idle timeout. They end with the socket, the relay session or the
  device's connection.

### 6.6 Verified sessions (version 2)

A connector with pinned passkeys checks each relay session itself before it serves anything for
it, so the gateway can't open a session on its own. The gateway sends these messages only once
`ready.protocol` is 2, and only to a connector whose `auth.pins` named at least one passkey; to any
other it opens sessions as in version 1.

**Opening a session.** When the user opens the machine:

1. Gateway → connector: `{"t":"session.challenge","sessionId":"<uuid>"}`, with the id the relay
   session will have.
2. Connector → gateway: `{"t":"session.challenge","sessionId":"<uuid>","challenge":"<b64u whc-session-v2 challenge>","credentials":["<pinned credential id>",…]}`.
   A connector with no pins answers `"challenge":null` and an `"error"` saying why. The gateway
   relays only a challenge tagged for sessions (§2.1).
3. The gateway has the browser sign `challenge` with a passkey: RP ID GATEWAY's host name,
   `userVerification: "required"`, and `allowCredentials` the user's passkeys among `credentials`.
   The gateway checks the signature too, as the step-up for opening.
4. Gateway → connector: `{"t":"session.verify","sessionId":"<uuid>","assertion":{…}}`. At version 3
   the browser signs a challenge bound to the client's session key instead, and `session.verify`
   carries that key (§11.2).
5. The connector checks `assertion` (§2.1) against the challenge it issued for that `sessionId` and
   its pins, and answers `{"t":"session.verified","sessionId":"<uuid>","ok":true}`, or
   `{"t":"session.verified","sessionId":"<uuid>","ok":false,"reason":"<≤200 chars>"}`. Only after
   `ok: true` does the gateway create the relay session, under that `sessionId`.
6. Gateway → connector: `{"t":"session.end","sessionId":"<uuid>"}` when the relay session ends.
   The connector forgets the session.

Every `req` and `ws` of the session carries its `sessionId` in `relay` (§6.2). A connector with
pins MUST reset with `refused` any stream whose session it has not verified (§6.4). It MUST stop
serving a verified session 30 days after verifying it, or once 12 hours have passed without a
stream of it, whatever the gateway says; each stream it serves restarts that 12 hours. Verified
sessions survive a reconnect, as relay sessions do (§7), but not a restart of the connector.

**A session the machine no longer serves.** When a connector with pins refuses a stream because
its session isn't one it serves (never verified, forgotten in a restart, or past the limits above),
it SHOULD, after the `reset`, send once per session
`{"t":"session.expired","sessionId":"<uuid>"}`. The gateway ends that relay session if it belongs to
this device (`machine_expired`), and the browser's next request finds it ended and offers Sign in
again (design.md, "Coming back to a session"), instead of the machine refusing every request of a
session the gateway still thinks is live. A gateway that doesn't know the message ignores it
(§1); a connector that doesn't send it leaves the session to end at the gateway on its own.

**Changing pins.** When the user adds or removes a passkey, the machine keeps trusting the passkeys
it pinned. A change needs two things: a passkey the machine already trusts signs it, and the user
approves it **locally on the machine**, which shows the new fingerprints. The signing code comes from
the gateway, so a compromised gateway could pass a pins challenge off as any passkey prompt the user
completes. The local approval means a borrowed signature alone can't change what a machine trusts:
a change the user didn't start stops there. It doesn't make a re-pin the user starts safe from the
gateway. The signature covers only the challenge, not `passkeys`, so a re-pin is a trust-on-first-use
event like pairing: approving trusts whatever fingerprints the machine shows, and a compromised
gateway can choose that list. The user must check them against the passkey or authenticator itself,
or a device they trust, never against a page the gateway serves.

1. Gateway → connector: `{"t":"pins.challenge","ref":"<uuid>"}`.
2. Connector → gateway: `{"t":"pins.challenge","ref":"<uuid>","challenge":"<b64u whc-pins-v2 challenge>","credentials":[…]}`,
   as for a session. The gateway relays only a challenge tagged for pins.
3. The browser signs `challenge` with one of `credentials`. The gateway does not check this
   signature: the passkey may be one the user has since removed from the account.
4. Gateway → connector: `{"t":"pins.update","ref":"<uuid>","passkeys":[…],"assertion":{…}}`, where
   `passkeys` is the account's whole new list (§2.1).
5. The connector checks `assertion` against the `whc-pins-v2` challenge for `ref` and its
   **current** pins, not the new list, and checks `passkeys`. If either fails it answers
   `{"t":"pins.updated","ref":"<uuid>","ok":false,"reason":"…"}`, and nothing changes or waits.
   If both pass, it **does not change its pins yet**. It keeps the change as its one **pending pin
   change** `{ref, passkeys, requestedAt}`, replacing any earlier one (which is then decided as
   `"replaced"`). It answers `{"t":"pins.updated","ref":"<uuid>","ok":true,"pending":true}`, and
   keeps checking sessions against its current pins.
6. **Local approval.** The connector MUST show the pending change wherever it shows its pairing
   (Wheelhouse's Remotes page, Settings → Cloud and `wheelhouse remote status`):
   - the passkeys it trusts now and the ones it would trust instead, each with name and passkey
     fingerprint;
   - which are added and which are removed;
   - when the change was asked for;
   - **Approve** and **Reject**.

   These controls are local only: never reachable through the gateway, like the rest of the
   Remotes API. Approve replaces the pins with the change's `passkeys` and keeps them with the
   device record. Reject drops the change. A change nobody decides on **expires after 1 hour** and is
   dropped as rejected. A connector MAY keep a pending change across a restart, with its
   `requestedAt` so the hour still counts; otherwise a restart drops it.
7. Connector → gateway, once the change is decided (approved, rejected, expired or replaced):
   `{"t":"pins.decided","ref":"<uuid>","approved":true,"pins":["<credential id>",…]}`, or
   `{"t":"pins.decided","ref":"<uuid>","approved":false,"reason":"rejected" | "expired" | "replaced","pins":[…]}`.
   `pins` is always the machine's pins after the decision. If the socket is down then, the connector
   sends it after its next `ready`. In any case `auth.pins` on the next connection tells the gateway
   the truth.
8. The gateway, on `pins.decided`, sets the device's pins to `pins`, stops showing the change as
   waiting, shows the outcome, and audits it. While a change waits, My machines says it is
   **waiting for approval on the machine**.

**Adding a passkey to a hosted machine (`pins-add`).** A hosted machine has no one at it to approve a
change. When its connector says `"pins-add"`, the gateway has the browser sign, instead of the
challenge itself, `b64u("whc-pins-v2\n" ‖ SHA-256(challenge + "\n" + JSON.stringify(passkeys.map(p => [p.id, p.alg, p.publicKey]))))`,
binding the signature to the `passkeys` it then sends. If that checks against the machine's current
pins and `passkeys` keeps every passkey it trusts now (same id, algorithm and key), the connector
pins `passkeys` at once, drops any pending change as `"replaced"`, and answers
`{"t":"pins.updated","ref":"<uuid>","ok":true,"pending":false,"pins":["<credential id>",…]}`; the
gateway sets the device's pins to `pins` and hands the machine its mate list again (§6.8), which it
may have refused for want of that passkey. A bound change that drops a passkey waits for local
approval as above. Adding a passkey this way lets in nothing the signer couldn't already let in,
but the signing page comes from the gateway, as for a mate list.

When none of the passkeys a machine trusts can sign any more, the way back is to pair the machine
again, at the machine.

The connector keeps at most 16 challenges waiting (dropping the oldest) and remembers at most 64
verified sessions (forgetting the oldest).

### 6.7 GitHub credentials (hosted machines)

A hosted machine's crew works on GitHub as its owner (hosted.md, "GitHub on the machine"). The
gateway hands the connector the owner's GitHub token over this socket, never anywhere else, and
only when `auth.features` had `"github"` and the device is a hosted machine's:

1. Gateway → connector, when the connector comes online and again whenever the owner signs in
   with a new token:
   `{"t":"github.token","ref":"<uuid>","token":"<GitHub OAuth token>","login":"<GitHub login>","id":<GitHub user id>,"name":"<display name>"}`.
2. The connector signs its machine's tools in with it (`gh auth login --with-token` with the token on
   standard input, then `gh auth setup-git`), never writing the token to a log, and answers
   `{"t":"github.stored","ref":"<uuid>","ok":true}`, or `{"t":"github.stored","ref":"<uuid>","ok":false,"reason":"<why, ≤ 200 chars>"}`.
   A connector without the feature answers `ok: false`.
3. Gateway → connector, before the machine is deleted: `{"t":"github.forget","ref":"<uuid>"}`. The
   connector signs its tools out (`gh auth logout`) and answers `{"t":"github.forgotten","ref":"<uuid>"}`.

The gateway waits 90 s for `github.stored` and 15 s for `github.forgotten`. It keeps no token in its
audit trail: only the login and the machine.

### 6.8 SSH to a machine (feature `ssh`)

A connector that says `"ssh"` in `auth.features` carries raw byte streams to its machine's own SSH
server, `127.0.0.1:22`, for the computers its owner approved. This is how a Firstmate on the owner's
computer reaches a hosted machine as a remote second mate (`ssh fy-<machine>`), though the machine
has no inbound port. SSH runs end to end inside the stream, so the gateway carries only ciphertext;
and the machine decides who may come in, from what the owner's passkey signed, so the gateway can't
let anyone in on its own. Only a connector run with the feature on (the reference connector's
`--ssh`, which a hosted machine's has) does any of this; any other resets a `tcp` with `refused`.

**Mate lists.** Each machine has its own **mate list**, the computers allowed into it, which a
passkey that machine pinned signs as a whole:

```json
{ "v": 1, "machine": "<the hosted machine's id>", "version": 3,
  "computers": [ { "id": "<device id>", "name": "MacBook", "key": "<b64u raw Ed25519 device key>",
                   "ssh": "ssh-ed25519 AAAA…" } ] }
```

- `computers` has at most 20 entries; `ssh` is an OpenSSH public key without a comment: ed25519,
  ECDSA, a security key (`sk-…`), or RSA of at least 3072 bits.
- The signed bytes are the JSON exactly as sent (`content`, a string), never re-serialized. The
  challenge (§2.1) is `b64u("whc-mates-v2\n" ‖ SHA-256(content))`.
- `machine` names the one machine the list is for, so a list signed for one machine can't be handed
  to another. `version` goes up by one with each list the owner signs for that machine. The gateway
  keeps the latest for each machine.
- The owner approves or removes a computer **machine by machine**: the gateway offers only the
  passkeys of theirs that machine pinned (as its connector last reported them, or as it was made
  with). A machine that is failed or being deleted, whose connector doesn't carry SSH, or that
  trusts none of the account's passkeys ("needs passkey update") is skipped and shown so; it never
  holds up the others. A list signed for a stopped machine is handed to it when it starts.

1. Gateway → connector, whenever the connector comes online and whenever the list changes:
   `{"t":"mates.update","ref":"<uuid>","content":"<the list's JSON>","assertion":{…},"forget":["<device id>",…]}`.
2. The connector takes `content` only if its `machine` is its own id, its `version` is higher than the list it has, and
   `assertion` checks out (§2.1) against the challenge computed from `content` and its **current
   pins**. A list with the same `version` as its own leaves it as it is; an older one, or one that
   fails the check, is refused and changes nothing. A connector without pins takes no list.
3. `forget` names computers taken off since the list was signed (their computer was removed, or
   its key replaced). It needs no signature, because it can only take computers away: the connector
   drops them from the list it holds, until a newer signed list. This is all the gateway can do on
   its own, and it can always refuse to relay anyway.
4. The connector makes the remaining computers' `ssh` keys the only ones in its own block of the
   SSH user's `~/.ssh/authorized_keys` (lines outside the block are the user's and stay), with
   `no-agent-forwarding,no-X11-forwarding`, and keeps the list across restarts. It answers
   `{"t":"mates.updated","ref":"<uuid>","ok":true,"version":3,"hostKeys":["ssh-ed25519 AAAA…",…],"hostKeysSig":"<b64u>"}`, with
   at most 8 of the SSH server's public host keys and its device key's signature over
   `"whc-host-keys-v1\n" + machineId + "\n" + hostKeys.join("\n")`, which a computer checks before it
   trusts them (the gateway keeps the signature only if it checks), or `{"t":"mates.updated","ref":"<uuid>","ok":false,"reason":"…","version":<the one it has>}`.
   The gateway shows a refusal (`ok:false`) with its reason (§6.10 `matesRefused`, and Account); no
   answer within 30 s only means the machine isn't ready yet, and it is tried again when it reconnects.

**Byte streams.** For a dial (§6.9) the gateway opens a stream:

```json
{ "t": "tcp", "id": 12, "target": { "kind": "ssh" },
  "auth": { "deviceId": "<computer's device id>", "ts": 1763190000000, "nonce": "<16–64 b64u chars>", "sig": "<b64u>" } }
```

`auth` is the dialling computer's own signature,
`sign('whc-mate-dial-v1\n' + machineId + '\n' + deviceId + '\n' + ts + '\n' + nonce)` with its
device key (§2), where `machineId` is the machine's id at the gateway, which the connector learned
with its provisioning token (§3.6). The connector resets the stream with `refused` (and a
`message`) unless `deviceId` is a computer on its list, `ts` is within 5 minutes of its clock,
`nonce` was not used in that time, and `sig` verifies with that computer's `key`. Otherwise it
connects to `127.0.0.1:22` and answers `{"t":"tcp.accept","id":12}`, or resets with `unreachable`
when nothing answers within 10 s. The gateway resets a stream with `timeout` when no answer comes in
15 s.

After `tcp.accept` the bytes travel both ways as `0x01` frames (§5) under flow control (§6.1).
Either side half-closes with `{"t":"tcp.end","id":12}`: it sends nothing more, and the other side
passes the end on to its socket. The stream is done once both sides have ended, or at once on a
`reset`. Byte streams have no idle timeout; they end with their sockets or the connection.

### 6.9 `GET wss://<GATEWAY host>/v1/dial` (a paired computer)

A computer its owner paired with a code and a passkey (§3) dials one of their hosted machines. The
reference connector's `whc-connector dial` does this as an OpenSSH `ProxyCommand`.

1. Gateway → computer: `{"t":"hello","nonce":"<b64u 32 random bytes>"}`.
2. Computer → gateway, within 10 s:
   `{"t":"dial","deviceId":"<uuid>","machine":"<machine id>","sig":"<sign('whc-dial-v1\n' + nonce + '\n' + deviceId + '\n' + machine)>","machineAuth":{"ts":…,"nonce":"…","sig":"…"}}`,
   where `machineAuth` is the signature for the machine itself (§6.8).
3. The gateway checks the signature, that the device is not removed, is not a hosted machine's own
   connector, and that its owner's account is not disabled; that the machine is the same owner's,
   running and connected with `ssh`; and that the machine's latest mate list names the computer. Then it opens a
   `tcp` stream (§6.8) and, once the machine accepts, answers `{"t":"open","machine":{"id":…,"name":…}}`.
4. Bytes travel as binary messages, at most 64 KiB each, in both directions. `{"t":"end"}`
   half-closes, as `tcp.end` does. The gateway closes with `1000` once both sides have ended.

When it can't, the gateway sends `{"t":"refused","code":"<code>","message":"…","state":"<machine state>"}` and
closes:

| Code | Close | Why |
|---|---|---|
| `bad_request` | `4400` | not a dial, or bytes before `open` |
| `unknown_device` | `4401` | no such device, or a bad signature |
| `not_allowed` | `4403` | removed, a hosted machine's own key, or a disabled account |
| `no_machine` | `4404` | the owner has no such hosted machine |
| `not_approved` | `4407` | the computer is not on that machine's mate list (§6.8) |
| `not_running` | `4409` | the machine is not running, or its connector not online (`state` says which) |
| `no_ssh` | `4412` | its connector does not carry SSH |
| `rate_limited` | `4429` | over 120 dials in 10 minutes, or 32 open at once, from this computer |
| `machine_refused` | `4502` | the machine refused the stream (§6.8), or its SSH server didn't answer |

A dial that ends after `open` closes with `1012` when the machine went offline, `4403` when the
computer was removed meanwhile, and `1011` otherwise. The gateway pings each dial socket every 30 s
and drops one that missed a pong. It audits each dial once it ends (`mate.dial`: the computer, the
machine, bytes each way, seconds, how it ended) and each refusal (`mate.dial_refused`), never the
bytes themselves.

### 6.10 `POST GATEWAY/v1/machines` (a paired computer)

A computer lists, wakes and stops its owner's hosted machines, and offers its SSH key, with
requests it signs:

```json
{ "deviceId": "<uuid>", "request": "<JSON string>", "sig": "<sign('whc-machines-v1\n' + request)>" }
```

`request` is `{"action":…,"ts":<ms>,"nonce":"<16–64 b64u chars>",…}`; `ts` must be within 5
minutes of the gateway's clock and `nonce` new. The same checks as for a dial apply to the device,
and 300 requests in 10 minutes. `machine` is a machine's id, its name, or its alias (`fy-<name>`).

| Action | Fields | Answer |
|---|---|---|
| `list` | | `{"machines":[<machine>,…]}` |
| `status` | `machine` | `{"machine":<machine>}` |
| `start` | `machine` | starts it if stopped (`409` while it is stopping) |
| `stop` | `machine` | stops it if running, only after the drain guard passes (hosted.md, *How a real machine pairs itself*) |
| `home.events` | optional `after` cursor | returns ordered machine/home state events; without a usable cursor includes a fresh snapshot and `snapshotRequired:true` |
| `home.launch` | `machine`, `intent`, `intentSignature` | sends a client-signed whole-home launch intent and optional target-sealed credential envelope to the target |
| `home.drain` | `machine`, `intent`, `intentSignature` | requests a target-side drain report for the named home |
| `home.stop` | `machine`, `intent`, `intentSignature` | target checks a fresh drain report before stopping the home; unsafe or unknown state is refused |
| `ssh-key` | `publicKey` | `{"key":{"id","fingerprint","approved"},"changed","approve":"<page>"}`: offers this computer's SSH key, replacing any it had. It counts for a machine only once the owner approves it for that machine on `approve` with a passkey, which signs that machine's new mate list (§6.8). `approved`: whether the latest list of at least one of the owner's machines (not deleted) names this key. |
| `ssh-key.remove` | | `{"removed":<n>}`: takes it off (the machines forget the computer) |
| `mate.machine` | `requestId`, `name`, `charter`, optional `projects`, `size`, `region`, optional `plan`/`agent`/`pay`, `publicKey`, optional `fleet` (a fleet's slug: launched for it, only as its cloud policy allows, §6.14) and `ephemeral` (deleted rather than stopped once idle; the fleet's default when `fleet` is given, otherwise false); never `machine` | `{"launch":{"id","requestId","state","phase","expiresAt","message"},"approve":"<page>"\|null,"machine":<machine>\|null,"mate":{…}\|null,"ssh":{"alias","user"}\|null}`: asks for a second mate on a new machine of its own. Nothing is created until the owner approves it on `approve` with a passkey, which launches a room and signs its first mate list naming this computer and key. The same `requestId` again reports progress (gateway-contracts.md, *New mate machine*). |
| `mate.register` | `machine`, `name`, `home`, optional `charter` | records a label for a second mate running on that machine. `home` may be its path or directory name; Fleetyard stores only its final directory name. The signing computer is the parent. This grants Fleetyard no way to start, stop or reach the machine. |
| `mate.retire` | `machine`, `home` | retires the registration owned by the signing computer for that home on that machine; it does not control the mate or machine. |

Each event includes `cursor`, `machine_id`, nullable `home_id`, `state`, `reachable` and `at`. A launch intent is an exact JSON object with `action:"launch"`, `targetId`, `homeId`, `allowedProjectRefs`, `runtime:{harness,agent,model,effort,provider}`, `selectedSecretNames` (up to 50 unique uppercase Vault identifiers), `targetFingerprint`, `expiresAt` and UUID `requestId`, with optional `credentialEnvelope`. Its separate `intentSignature` signs `whc-home-intent-v1\n` followed by the exact `JSON.stringify(intent)` bytes, including the complete envelope. A non-empty Vault-name list requires an envelope. Drain and stop intents contain only `action`, `targetId`, `homeId`, `targetFingerprint`, `expiresAt` and `requestId`. The target verifies the client device key against its latest passkey-signed mate list, the target id/fingerprint, signature, expiry and request id. If present, the envelope must be sealed to the target's currently advertised device-key-signed X25519 key and carry a payload bound to that exact target, home, request id and selected Vault-name list. The Gateway relays and may persist only ciphertext, never decrypted sign-ins or Vault values. Envelopes carry up to 128 KiB plaintext; target bootstrap installs runtime auth JSON at allowlisted native paths and supplies selected Vault values to the local worker environment. Request ids are idempotency keys; an identical retry returns the prior receipt, while reusing one with changed intent is rejected.

A safe drain receipt is target-signed over its target id, request id and exact report. It must be fresh and report zero in-flight work, open worker endpoints, pending remote replies, uncommitted worktrees and unbacked-up worktrees. A missing or unsafe receipt prevents `home.stop`; it prevents machine Stop and Delete only when the connector is reachable and advertises `home-lifecycle` (hosted.md, *How a real machine pairs itself*).

A `<machine>` is `{"id","name","slug","state","phase","reachable","ssh","keysReady","matesRefused","hostKeys","hostKeysSig","deviceKey","targetEncryptionKey","targetEncryptionKeySig","targetEncryptionKeyFingerprint","plan","size","region"}`:
`ssh` whether its connector carries SSH (`null` while offline), `keysReady` whether it took the
latest list and that names this computer, `matesRefused` why it refused the latest list (`null`
unless it did), `hostKeys` its SSH host keys, `hostKeysSig` its device key's signature over them
(§6.8; `null` when it gave none that checks), `deviceKey` that device key, and the optional
X25519 target encryption key plus its device-key signature and fingerprint. `phase` is
`provisioning`, `connecting` or `reachable` for a live target. A `machine` that is no id or name and
whose alias two machines share is refused (`no_machine`), never guessed. Errors are
`{"error":"<code>","message":"…"}` with the codes of §6.9 (`400`, `401`, `403`, `404`, `409`, `429`).

### 6.11 `GET GATEWAY/v1/fleet` (a ship's fleet and entitlements)

A paired ship, a computer or a hosted machine, asks which fleet it is in and what its person may use
there, so Wheelhouse shows and hides features from one document (design.md, "Entitlements"). The
request carries no body; four headers sign it with the device key (§2):

```
X-WHC-Device: <deviceId>
X-WHC-Ts: <ms>
X-WHC-Nonce: <16–64 b64u chars>
X-WHC-Sig: <sign('whc-fleet-v1\n' + deviceId + '\n' + ts + '\n' + nonce)>
```

`ts` must be within 5 minutes of the gateway's clock, and `nonce` new in that time. Each ship may
make 120 requests in 10 minutes. The gateway answers only for the ship whose key signed: its own fleet,
its own person's role and teams there.

| Status | Body |
|---|---|
| `200` | the fleet document, below |
| `400` | `{"error":"bad_request","message":…}`: missing or malformed headers, a `ts` too far out, a nonce already used |
| `401` | `{"error":"unknown_device",…}`: no such device, or a bad signature. Pair again. |
| `403` | `{"error":"not_allowed",…}`: the device was removed, or its account is disabled |
| `405` | not a `GET` |
| `429` | `{"error":"rate_limited",…}` |

A gateway that answers `404` has no fleets: the connector behaves as before fleets.

**The document** never carries secrets, keys or tokens:

```json
{
  "schema": "fleetyard-fleet.v1",
  "version": "q3Tz0kVd8bWw1n6YxH2aLm",
  "issued_at": 1764075600000,
  "refresh_after_s": 900,
  "gateway": { "url": "https://gateway.example.net", "modules": ["remote-access", "second-mate-ssh-tunnel"] },
  "org": { "id": "<uuid>", "slug": "larkspur", "name": "Larkspur Market", "kind": "company", "plan": "beta" },
  "me": { "id": "<uuid>", "name": "Priya", "login": "priya", "org_role": "member",
          "teams": [{ "slug": "payments", "name": "Payments squad", "role": "member" }] },
  "ship": { "id": "<deviceId>", "name": "priya-mbp", "kind": "computer" },
  "fleets": [{ "id": "<uuid>", "slug": "larkspur", "name": "Larkspur Market", "role": "member" }],
  "features": {
    "remotes": { "on": true, "limits": { "devices": 10, "relay_sessions": 10 } },
    "cloud_second_mates": { "on": false, "reason": "off_by_org", "by": "Dev Kapoor",
                            "why": "Larkspur uses machines in its own AWS account.", "limits": { … } },
    "knowledge": { "on": true, "limits": { "documents": null, "ask_ai_cap": null }, "teams": ["payments"] },
    …
  }
}
```

- `version` is opaque. It changes when anything else in the document except `issued_at` does, and
  only then. Compare it for equality; don't order it.
- `org.kind` is `personal` (everyone's own fleet of one) or `company`. `org_role` is `owner`, `admin`,
  `billing` or `member`, or `null` when the person is no longer a member. `ship.kind` is `computer` or
  `hosted`.
- `fleets` are the organisation fleets this ship is connected to (design.md, "Machines as grants"),
  with the person's role in each, by name. A ship is paired once and each fleet holds a grant on it:
  a fleet drops out of the list when it removes the ship, the ship's owner switches it off, or the
  person leaves the fleet, and the ship is told at once with `fleet.changed`. A fleet listed here sees
  the ship's Firstmate status and gives it its knowledge and events; none of them can open the
  machine, which stays its owner's. Its personal fleet (`org`) is not listed: it has every machine of
  its owner's. A gateway from before grants leaves `fleets` out; a connector reads its absence as
  "not known", not as "in none".
- `features` has every key in the gateway's catalogue (design.md, "Entitlements"). A connector MUST
  ignore keys it doesn't know. Each feature has:
  - `on`, and when it is off, `reason`: the first layer that said no, one of `not_on_this_gateway`,
    `suspended`, `not_in_plan`, `invite_only`, `off_by_org`, `off_by_team`, `not_switched_on` or
    `needs_role`;
  - `by`, the name of the person who switched it off, for `off_by_org` and `off_by_team` (`null` if
    unknown), and `why`, their reason or the operator's;
  - `limits`, by limit name: a count, a list of allowed values, or `null` for no limit
    (`monthly_spend` is a count of US cents);
  - for a feature a team sets for itself, `teams`: the slugs of the person's teams in this fleet where
    it is on. A team admin can switch a feature on for their team when the fleet has it off, so
    `on: false` with a non-empty `teams` means "for those teams only".
- The document is for showing and hiding. The gateway checks every call that uses a feature again,
  whatever the ship holds, so a stale or edited copy can only mislead its own display.

**`fleet.changed`.** A connector whose `auth.features` had `"fleet"`, and whose `ready.features`
confirms it, is sent

```json
{ "t": "fleet.changed", "version": "<the document's version now>" }
```

once right after `ready`, and again whenever its document's version moves: at once when the
operator's overrides or the org's or team's own feature settings change or the ship joins or leaves a
fleet, and within a minute for
anything else (its plan, or a person joining or leaving a team, say). It is sent only to ships of the
fleet whose document changed. The connector fetches `/v1/fleet` when `version` differs from the
document it holds, and needs no answer. It SHOULD also fetch every `refresh_after_s`, and keep showing
the last document it fetched while the gateway is unreachable. A connector that didn't ask for
`fleet` never sees the message.

### 6.12 `GATEWAY/v1/portal` (a ship's teams' dev portals)

A paired ship reads its person's teams' dev portals, its crews file facts into them, and its crews and
person ask each other for reviews ([teams.md](teams.md), "Crews filing facts", "Wheelhouse's API" and
"Reviews between ships"). Every request is signed with the
ship's device key, over the method, the path with its query, and the SHA-256 of the body (empty for a
GET), so a signature can't be lifted onto another request:

```
X-WHC-Device: <deviceId>
X-WHC-Ts: <ms since epoch>
X-WHC-Nonce: <16-64 base64url characters, never reused>
X-WHC-Sig: <sign('whc-portal-v1\n' + deviceId + '\n' + ts + '\n' + nonce + '\n' + METHOD + '\n'
               + pathAndQuery + '\n' + b64u(sha256(body)))>
```

`ts` must be within 5 minutes of the gateway's clock, a nonce is accepted once, and one ship may make
300 requests in 10 minutes. Refusals are `{ "error", "message" }`: `400 bad_request`,
`401 unknown_device` (the signature doesn't verify, for this request), `403 not_allowed` (the ship was
removed or its account disabled), `404 not_found` (no such team, or one the person may not read: the
same answer), `429 rate_limited`, `409 no_docket` (the team has no Docket yet) and `502 docket_error`.

| Request | Answers |
|---|---|
| `GET /v1/portal` | `{ schema: "fleetyard-portal.v1", teams: [{ slug, name, access, docket, mayFile, reviews, portal }] }`: the person's teams in fleets this ship is connected to (`access` is their role; design.md, "Machines as grants") and, as `viewer`, every team of a company at their verified email domain that they aren't on. A team of the person's in a fleet that removed this ship is not there for it, here or on any call below (`404`). `mayFile` says whether their crews may file there now, and `reviews` whether they may use reviews between its ships. |
| `GET /v1/portal/teams/<slug>` | The team's basics: `you` (the person record matched by GitHub login, and what it owns), `latest` facts with their evidence, `notKnown` gaps, counts by type, and the full portal's address. |
| `GET /v1/portal/teams/<slug>/records/<id>` | One record's basics: `title`, `summary`, `attributes` (secret and variable lists as names only, `hidden` counting what was left out), `evidence`, `owners`, `environments` (for a service), `links` in and out with evidence, `touchesYou` (`youOwn`, `yoursCallIt`, `itCallsYours`), `confirmed` (facts confirmed against the code, of all), `notKnown`, and `fullPage` on Fleetyard. `404 not_recorded` for an id the team's Docket has no record of. |
| `GET /v1/portal/teams/<slug>/ask?q=` | `docket_search` on the team's Docket: `matches` with their summary, owners and full page, or `notRecorded: true`. No model writes the answer. |
| `POST /v1/portal/teams/<slug>/facts` | Files facts: `{ schema?: "fleetyard-facts.v1", writer, facts: [...] }`, at most 50 facts and 512 KB. Members only (`403 members_only` for a Viewer), and only where the team has `knowledge.write` (`403 not_entitled`). |
| `GET /v1/portal/teams/<slug>/reviews` | Reviews between ships ([teams.md](teams.md), "Reviews between ships"): `{ schema: "fleetyard-reviews.v1", counts, open, yours, done, steps, page }`. `open` is other ships' open PRs, those for the person first; `yours` their own ships'; `done` merged or closed lately, or reviewed by them. |
| `POST /v1/portal/teams/<slug>/reviews` | A crew asks its team to review a PR, or updates its request: `{ schema?: "fleetyard-reviews.v1", writer, pr: { repo, number, url, title, summary?, state? }, touches: [record ids], checks: [{ name, state, url?, detail? }] }`. One request per team and PR, kept by the person whose ship first asked (`409 not_yours` for anyone else's). `422 invalid_review` with `problems: [{ field, message }]` writes nothing. Answers `{ review, opened }`. |
| `GET /v1/portal/teams/<slug>/reviews/<id>` | One PR: `{ review }`, as on the board. |
| `POST /v1/portal/teams/<slug>/reviews/<id>/take` | `{ mode: "crew" \| "myself" }`: take it, the person's crew doing a first pass or not. Never the PR's author (`403 own_pr`), never once it is merged or closed (`409 closed`). |
| `POST /v1/portal/teams/<slug>/reviews/<id>/state` | `{ state: "reviewing" \| "first_pass" \| "approved" \| "changes_requested" }`: where the reviewer is (`409 not_reviewing` before taking it). Nothing posts to GitHub. |
| `POST /v1/portal/teams/<slug>/reviews/<id>/release` | Stop reviewing it. |
| `POST /v1/portal/teams/<slug>/reviews/<id>/suggest` | `{ login, note? }`: suggest a teammate review it (`404 not_a_member`, `409 own_pr` for its author). |
| `GET /v1/portal/teams/<slug>/passage` | The must-have steps shown and checked on the team's PRs: the company's first, then the team's own, `{ steps: [{ id, scope: "company" \| "team", label, check, about, blocksMerge, position }] }`. |

Every review call is for the team's members only (`403 members_only` for a Viewer) and needs the
team's `reviews` (`403 not_entitled`). A review on the board is `{ id, pr, author: { login, name },
askedBy, openedAt, updatedAt, closedAt, touches: [{ id, title, type, recorded, fullPage }], forYou,
why: [{ kind: "owner" | "consumer", record, yours, via?, evidence }], mustHave: [{ scope: "company" |
"team", label, check, about, blocksMerge, state: "passed" | "failed" | "pending" | "not_reported",
url?, detail? }], held,
heldBy, checks, reviewers: [{ login, name, mode, state, since, you }], suggested: [{ login, name, by,
note, at, you }], you: { author, reviewing, suggestedBy }, page }`.

Each observation in an answer is `{ source, repository?, path?, lines?, commit?, sourceRef?, urls?,
note?, observedAt?, filedBy, for, relayed, confirmed }`: `filedBy` the crew, `for` the person it acted
for, `relayed` when it came through this push path, and `confirmed` when it was seen in a repository
at a path, pinned to a commit.

A push is checked whole before anything is written: `422 invalid_facts` with `problems: [{ fact, id,
field, message }]` writes nothing. Then each fact goes to the team's Docket in order; the answer is
`{ schema, filed: [{ id, warnings }], refused?: { id, message } }`, where `refused` is the first fact
Docket itself refused, and nothing after it was written. If instead something else goes wrong writing
a fact (a transient Docket error, say), the push stops the same way but answers `502 docket_error`
with `{ filed, failed: { id, message } }`, so what filed before the failure is still known. The
gateway stamps who filed each observation from the ship's key; evidence that names its own
`observedBy`, `principal` or `reportedBy` is refused.

### 6.13 Knowledge access (feature `knowledge`)

A paired ship uses each of its person's teams' Docket ([teams.md](teams.md), "A ship's knowledge
access") as an MCP server, through the gateway: the gateway gives it, over this socket and nowhere
else, the team's MCP endpoint here and a short-lived bearer token for it. The endpoint relays to the
team's Docket with the team's own keys, so the ship never holds a Docket key, and it checks every call
against the person's role and the team's entitlements at that moment. Wheelhouse registers each grant
as an MCP server for its crews.

**Who gets what.** A grant is for one ship, one person and one team. A ship is given one for each team
its person is a member of (owner, admin or member; never a company Viewer), in a fleet the ship is
connected to (§6.11 `fleets`), whose Docket is ready, that has `knowledge` (§6.11), and from which no
owner or admin has taken the ship's access away. When a fleet removes the ship, its tokens on the
fleet's teams are revoked at once and it is sent a `knowledge.access` without them. Its
`scopes` say what its crews may do:

| Scope | What | Who |
|---|---|---|
| `knowledge:read` | `docket_search`, `docket_get`, `docket_ontology` | every member |
| `knowledge:write` | `docket_remember` | every member, where the team has `knowledge.write` |
| `ontology:propose` | `docket_propose_ontology_change`, `docket_ontology_proposals` | every member, where the team has `knowledge.propose` |
| `ontology:publish` | `docket_publish_ontology_change` | owners and admins, where the team has `knowledge.publish` |

**`knowledge.access`.** Gateway → connector, right after `ready`, whenever what the ship may use
changes (at once for an entitlement change and when an owner or admin takes the ship's access away
or gives it back, within a minute for anything else: a person joining or leaving a team, a role
change), when its tokens are due to be replaced or one was revoked, and in answer to
`knowledge.refresh` (taken at most every 10 s):

```json
{ "t": "knowledge.access", "ref": "<uuid>", "schema": "fleetyard-knowledge.v1",
  "grants": [{
    "team": { "slug": "payments", "name": "Payments squad", "role": "member" },
    "mcp": { "url": "https://gateway.example.net/v1/knowledge/mcp/payments", "transport": "streamable-http",
             "headers": { "authorization": "Bearer whk_<43 base64url characters>" } },
    "tokenId": "<uuid>",
    "scopes": ["knowledge:read", "knowledge:write", "ontology:propose"],
    "issuedAt": 1764075600000, "expiresAt": 1764079200000, "refreshAt": 1764077400000
  }] }
```

- `grants` is **the whole set**: a team that was in the last message and is not in this one is
  withdrawn, and its token already revoked. An empty list withdraws everything. The connector MUST
  replace what it holds with this set, and SHOULD remove the MCP servers of withdrawn teams.
- Every message carries a fresh token for every team. A token lasts an hour (`expiresAt`); the gateway
  sends fresh ones at `refreshAt`, half way, while the ship is connected.
- The token is a credential. The connector MUST keep it only where its crews' MCP client reads it
  (in memory, or a file of mode 0600), MUST NOT log it, and MUST send it only to `mcp.url`.
- The connector answers `{"t":"knowledge.stored","ref":"<same>","ok":true}` once it holds the new
  set, or `ok: false` with a `reason` (≤ 200 characters). On `ok: true` the gateway revokes every
  token of the ship's that the message replaced. Without an answer within 30 s the old tokens are left
  to expire on their own, and new tokens sent to a socket that closed are revoked.

**`knowledge.refresh`.** Connector → gateway, `{"t":"knowledge.refresh"}`: send a fresh
`knowledge.access` now. A connector sends it when an MCP call is refused with `401`, and SHOULD NOT
send it more than once a minute otherwise.

**The MCP endpoint.** `POST GATEWAY/v1/knowledge/mcp/<team slug>`, with `Authorization: Bearer
<token>`: MCP's Streamable HTTP transport, one JSON-RPC 2.0 message per request, answered with
`application/json` (never an event stream; batches are refused). It speaks MCP `2025-06-18`,
`2025-03-26` and `2024-11-05`, and answers `initialize`, `ping`, `tools/list` and `tools/call`;
notifications get `202` and no body; any other method is JSON-RPC error `-32601`. `GET` and
`DELETE` get `405`: there are no server-sent events and no sessions to end.

| Status | When |
|---|---|
| `200` | a JSON-RPC answer, a tool's refusal among them (`result.isError: true`, with a text saying why) |
| `202` | a notification |
| `400` | not one JSON-RPC 2.0 message |
| `401` | no token, or one that is unknown, expired or revoked: `WWW-Authenticate: Bearer realm="knowledge", error="invalid_token"`. Send `knowledge.refresh`. |
| `403` | `{"error":"withdrawn"}`: the ship's access to this team went (its person left the team, the fleet removed the ship, the team lost `knowledge`, the ship was blocked). The token is revoked with this answer. |
| `404` | no such team, or a token for another team: the same answer |
| `405` | not a `POST` |
| `413` | a message over 256 KB |
| `429` | more than 600 calls from one ship in 10 minutes, every team together |

`tools/list` lists only the tools the token's scopes allow now: the scopes it was issued with,
narrowed to what the person's role and the team's entitlements allow at the call. A call to a tool
outside them answers `isError` saying why.

- **Reads** go to the team's Docket with its read key, and answer as Docket answered, except that any
  run of text shaped like a credential (as the push path refuses one, §6.12) is replaced.
- **`docket_remember`** takes one fact as `POST .../facts` does (§6.12), with an optional `writer`
  (`"wheelhouse (mcp)"` when absent), checked the same way against the team's ontology and written
  with the team's write key, stamped with the ship's person. Evidence naming its own `observedBy`,
  `principal` or `reportedBy` is refused.
- **`docket_propose_ontology_change`** `{ yaml, message }` keeps a whole new ontology for the team's
  owners or admins; `docket_ontology_proposals` `{ id? }` lists those waiting, or gives one's YAML.
  **`docket_publish_ontology_change`** `{ proposal | yaml, message }` publishes one, through Docket's
  org admin API: Docket checks it, refusing a breaking or narrowing change. From then on the team's
  facts are checked against its own ontology, and the gateway never puts the seed back over it.

The gateway keeps each token's SHA-256, never the token, and audits which teams and scopes a ship was
given (`knowledge.access.sent`), never a token.

### 6.14 `GATEWAY/v1/fleets` (a person's fleets, from their computer)

Wheelhouse's Fleet plugin makes or joins a fleet for the ship's person, lists a fleet's people and its
machines, and takes the person's own machine out of a fleet or puts it back, through the paired
connection (design.md, "Fleets from Wheelhouse"). Every request is signed as a dev portal request is
(§6.12), under its own context, so a signature for one can't be replayed as the other:

```
X-WHC-Sig: <sign('whc-fleets-v1\n' + deviceId + '\n' + ts + '\n' + nonce + '\n' + METHOD + '\n'
               + pathAndQuery + '\n' + b64u(sha256(body)))>
```

with `X-WHC-Device`, `X-WHC-Ts` and `X-WHC-Nonce` as there. `ts` must be within 5 minutes of the
gateway's clock, a nonce is accepted once, a body is at most 16 KB, and one ship may make 120 requests
in 10 minutes. The gateway acts for the ship's person, within their role in each fleet, and for no one
else. Refusals are `{ "error", "message" }`: `400 bad_request`, `401 unknown_device`, `403 not_allowed`
(the ship was removed, its account disabled, or it is a hosted machine asking for a change), `404
not_found` (no such fleet, or one the person isn't in: the same answer), `405`, `409`, `410`, `413` and
`429 rate_limited`, with the codes below.

**Who may change what.** A connector **MUST** send `POST`s here only when its person asked for that
change themselves, in Wheelhouse with their own browser session, never for an agent or a crew on the
machine. A hosted machine's connector is the machine, not its owner: it may read, and every `POST` from
it is refused (`403 not_allowed`). What an owner or admin does to other people (inviting beyond the
first invites, changing roles, removing someone else's machine, cloud and event policy) stays on
Fleetyard behind its own passkey session; answers carry `manage`, that page's address, to link to.
Inviting, cancelling an invite, changing a role and removing someone can also start in Wheelhouse, as a
hand-off link that Fleetyard confirms with the passkey (*Hand-off links*, below).
Nothing here opens a machine: remote access stays with each machine's owner, whatever fleets it is in.

| Request | Answers |
|---|---|
| `GET /v1/fleets` | `{ schema: "fleetyard-fleets.v1", ship: { id, name, kind }, fleets: [{ id, slug, name, kind, role, thisShip, manage }], waiting: [{ id, fleet: { slug, name }, role, inviter, expiresAt }], canCreate: { team, personal }, console }`: the fleets the person is in (`kind` `company`, or `personal` once they chose **Just me**), whether this ship is in each (always, for a personal fleet), invites waiting for their verified emails or GitHub login, and whether they may make a team fleet or choose **Just me**. |
| `POST /v1/fleets` | `{ kind: "team", name, slug?, invites?: [email] }` makes a team fleet, the person its Owner, with its home team and Docket (design.md, "Fleets first"), and mails each address (at most 20) an invite as a Member; `{ kind: "personal" }` chooses **Just me**. Answers `201 { fleet: { id, slug, name, kind, role }, thisShip: true, invited: [{ address, mailed }], manage }`: this ship's machine (with its Firstmate link) is connected to the new fleet. An invite's link is never in an answer: one that wasn't mailed waits on Fleetyard's People. `409 taken` for an address in use, `409 exists` for a second **Just me**, `403 not_entitled` where making team fleets is off, `403 limit` past the person's quota. |
| `POST /v1/fleets/invite` | `{ invite }`, a pasted invite link (or its token), or `{ inviteId }`, one of `waiting`: what it is for, without using it: `{ invite: { fleet: { slug, name }, role, inviter, expiresAt, already } }`. `410 invite_not_valid` when it expired, was cancelled or used; `403 not_your_invite` for one named for another GitHub account; `403 teams_off`. |
| `POST /v1/fleets/join` | The same body: joins with it, as accepting it on Fleetyard does, and connects this ship's machine to the fleet. `{ fleet, already, thisShip: true, manage }`; `already` when the person was in it already, which uses nothing. The same refusals. |
| `GET /v1/fleets/<slug>/people` | `{ fleet, people: [{ id, name, login, role, joinedAt, online, machines, tasks }], waiting?, manage }`: everyone in the fleet, whether any of their machines in it is connected now, how many machines they have in it and how many Firstmate tasks those report (§4.3). `current`, where the person has fleet comms, is each one's latest tasks from their ships' events ([events.md](events.md), "Ships sending events"). `waiting`, only for its owners and admins, is the invites waiting: `{ id, kind, address, role, createdAt, expiresAt }`, never their links. |
| `GET /v1/fleets/<slug>/machines` | `{ fleet, machines: [<machine>], yoursOutside: [<machine>], manage }`: every machine in the fleet, a computer and its Firstmate link as one; and the person's own machines not in it, for an organisation fleet. A `<machine>` is `{ id, ids, name, kind: "computer" \| "hosted", platform, agentVersion, firstmateLink, owner: { id, name, login }, yours, thisShip, status: { word, tone, tasks? }, lastSeenAt, since }`; `status` is `Online`, `Working` or `Offline`, never what it is doing. |
| `POST /v1/fleets/<slug>/machines/<id>/remove` | Takes a machine of the person's own (`id` any of its `ids`) out of an organisation fleet: that fleet's grant ends, with everything §6.11 and §6.13 say follows; the pairing and their membership stay. `{ fleet, machine: <machine> + { inFleet }, changed: [deviceId] }`. `403 not_yours` for someone else's machine in the fleet (with `manage`), `404` for one that isn't theirs, `409 personal_fleet` for a personal fleet, which has every machine of its owner's. |
| `POST /v1/fleets/<slug>/machines/<id>/connect` | Puts a machine of the person's own back in an organisation fleet. The same answer and refusals. |
| `GET /v1/fleets/<slug>/cloud` | `{ fleet, policy: { on, who, capCents, spentCents, ephemeralDefault }, canLaunch, why, machines: [<cloud machine>], manage }`: the fleet's cloud policy (set on its Permissions page: whether cloud machines are on, `who` may launch one, `everyone`, `admins` or `owners`, the monthly cap in cents on what is launched for it, or `null`, and whether a new one starts ephemeral), what was launched for it this month, whether the person may launch one now and `why` not, and their own cloud machines launched for it (in their personal fleet, theirs from before too). A `<cloud machine>` is `{ id, name, size, region, crew: "firstmate" \| "second-mate", state, reachable, ephemeral, launchedFor, createdAt, runningSince, stopReason }`. A machine is launched with §6.10's `mate.machine` and `fleet`, approved with a passkey on Fleetyard as before. |
| `POST /v1/fleets/<slug>/cloud/<id>/ephemeral` | `{ on }`: one of those deleted when it goes idle (`true`), or stopped as before. `{ fleet, machine: <cloud machine> }`. `404` for a machine that isn't one of theirs in the fleet. |
| `POST /v1/fleets/<slug>/cloud/<id>/delete` | `{ confirm }`, its name typed: deletes it, after the same drain guard as Fleetyard's Delete, with its disk. `400` when the name doesn't match, `409 not_done` when it can't be deleted yet. |
| `GET /v1/fleets/<slug>/events` | `{ fleet, on, why, delivering, sources: [{ id, name, preset, paused, route }], feed: [{ id, at, source: { id, name }, kind, outcome, route }], manage }`: the fleet's sources and its latest receipts ([events.md](events.md)), never a body or a delivery id, each with where it reaches the person (`route`: `firstmate`, `brief` or `off`; `firstmate` until they choose). `on: false` with `why` where the gateway or the fleet has no events. `delivering` is false until delivery to ships lands: the routes are kept for it. |
| `POST /v1/fleets/<slug>/events/routes` | `{ source, route }`: where that source's events reach the person, for them alone. Answers as the `GET`. Sources and their secrets are set on Fleetyard. |
| `GET /v1/fleets/<slug>/comms?after=<cursor>&limit=<n>` | The fleet's comms after `cursor` (design.md, "Fleet comms"), oldest first, at most `limit` (200 by default and at most): `{ schema: "fleetyard-comms.v1", events: [<event>], cursor, more, snapshotRequired }`. `snapshotRequired` (with no events) when `after` is missing, ahead of the fleet's newest cursor, or behind what retention dropped: read the snapshot, then carry on from its `cursor`. `more` when there are more after these. An `<event>` is `{ cursor, topic, kind, at, actor: { id, name, login, mate } \| null, body, clientId? }`; `kind` is `topic.opened`, `topic.state`, `post`, `review.requested`, `review.asked`, `review.verdict`, `knowledge.saved`, `member.joined`, `member.left`, `post.hidden`, or a `ship.*` kind in the fleet's ships topic ([events.md](events.md), "Ships sending events"), and `clientId` is only on the person's own. A `post` an owner or admin hid has `hidden: true` and an empty `body`. `member.joined` and `member.left` are in the crew room, from the person who joined or left (`body.removed` when someone else took them out); `post.hidden` is in the hidden post's topic, `body.cursor` naming it. `403 not_entitled` where the fleet has no `fleet_chat`. |
| `GET /v1/fleets/<slug>/comms/snapshot` | `{ schema, fleet: { id, slug, name, role }, cursor, people: [{ id, name, login, role, presence, mateAboard }], topics: [{ id, kind, title, state, createdBy, createdAt, lastCursor, lastAt, read, unread, pr? }], events: [<event>] }`: the fleet's comms from scratch. `kind` is `crew_room` (first, always there), `review` or `question`; `state` `open`, `merged`, `closed` or `answered`; `read` how far the person has read it; `pr` a review's PR (`{ url, repo, number, title, add, del, files }`). `events` are each topic's latest 50 and the crew room's latest 100. The fleet's ships topic is in neither: `ships` is its latest 100 events ([events.md](events.md), "Ships sending events"). A person's `presence` is `around`, `heads_down` or `away`, and `mateAboard` whether one of their own computers is connected (design.md, "Fleet comms"); people carry no tasks, machines or projects. |
| `POST /v1/fleets/<slug>/comms` | `{ text, topic?, answer?, clientId? }`: a message from the person, in the crew room or `topic` (an open one of the fleet's), `answer` marking an answer to a question. Text is at most 4,000 characters; `clientId` (8 to 64 letters, digits, `-` or `_`) makes a retry answer the first. `{ event, replay }`; the topic is read up to it. `400`, `404` for a topic that isn't the fleet's, `409 closed` for one that is done with, `413` past 16 KB. |
| `POST /v1/fleets/<slug>/comms/read` | `{ topic, cursor }`: how far the person has read a topic, never past its latest and never back. `{ topic }`. |
| `POST /v1/fleets/<slug>/comms/reviews` | `{ pr: { repo, number, url, title, summary?, add?, del?, files? } }`: the person asks the fleet to review their PR (a click in Wheelhouse, or their own per-project opt-in). The PR is checked as a review request is (§6.12): `repo` as `owner/name` (kept lowercase), an http(s) `url`, a title, no secrets; `add`, `del` and `files` whole numbers. It becomes a review request in the fleet's home team (docs/teams.md, "Reviews between ships"; one per PR, kept by whoever asked first) and a `review` topic backed by it, opened with `topic.opened` then `review.requested` (`{ url, repo, number, title, summary?, add?, del?, files? }`). `{ topic, event?, opened, review }`: asking again answers with the same topic and no `event`; asking again for a closed PR opens it again. `409 not_yours` when someone else in the fleet asked for this PR, `409 closed` when it is merged, `422 invalid_review` with `problems`. |
| `POST /v1/fleets/<slug>/comms/reviews/state` | `{ repo, number, state }`: the person's PR is `open`, `merged` or `closed` (from what their Wheelhouse sees on GitHub). Its review request takes the state and its topic follows with `topic.state` (`{ state }`), once: saying the same state again changes nothing. `{ topic, changed, review }`. Only by whoever asked: `403 not_yours`; `404` for a PR the fleet wasn't asked to review; `409 closed` to reopen a merged one. A request's state changed any other way (a crew's `POST /v1/portal/teams/<slug>/reviews`, §6.12) moves the topic the same way. |
| `POST /v1/fleets/<slug>/comms/<topic>/ask` | `{}`: the person sends their own first mate to review an open `review` topic (from their Wheelhouse, which tells their Firstmate). Anyone in the fleet may ask; nothing is assigned. A `review.asked` (`{}`) lands and the person is on the PR's review request as reviewing with their crew (`team_reviewers`, state `reviewing`). `{ topic, event, opened, review }`: asking again while their first mate hasn't answered answers with that ask (`opened: false`) and lands nothing; asking after it has is a new ask. `404` for a topic that isn't one of the fleet's PR reviews, `409 closed` for a merged or closed PR. |
| `POST /v1/fleets/<slug>/comms/questions` | `{ title, text?, clientId? }`: the person asks the fleet a question (at most 200 characters, spaces collapsed): a `question` topic titled by it, opened with `topic.opened` (`{ kind: "question", title }`), with `text` (more detail, at most 4,000 characters) as its first `post`. `{ topic, event, replay }`, `event` the `topic.opened`; the same `clientId` again answers the first (`replay: true`) and posts nothing. `400`. |
| `POST /v1/fleets/<slug>/comms/<topic>/knowledge` | `{ answer }`: saves a reply in an open `question` topic (`answer` is the reply's `post` cursor) to the fleet's knowledge: Fleetyard files it into the fleet's home team's Docket through the facts path (§6.12; design.md, "Fleet comms") as a `faq` (or a `doc` where the team's own ontology has no `faq`) titled by the question, the reply as its body, and `person` evidence linking back to the question, stamped as filed by the person with writer `fleetyard (fleet comms)`. Then `knowledge.saved` (`{ fact, title, team, answer, from }`) and `topic.state` (`{ state: "answered" }`) land. `{ topic, event, state, fact, team: { id, slug, name }, warnings }`. For whoever asked, whoever wrote the reply, or a fleet owner or admin (`403 not_yours`), where the home team lets its people file knowledge (`403 not_entitled`). Saved once: `409 closed` once the question is answered. `404` for a topic that isn't one of the fleet's questions, or an `answer` that isn't a reply in it; `409 no_docket` where the team has no Docket; `409 hidden` for a reply an owner or admin hid; `422 looks_secret`, `invalid_facts` (with `problems`) or `docket_refused`; `502 docket_error`. |
| `POST /v1/fleets/<slug>/comms/hide` | `{ cursor }`: a fleet owner or admin hides a `post` (any member's, in any topic): it keeps its place in the log, read from then on with `hidden: true` and no text, and `post.hidden` (`{ cursor }`) lands in its topic so readers who have it drop its text. `{ event, post, replay }`, `post` the hidden post as readers now see it; hiding it again answers the first (`replay: true`). Audited as `fleet.comms.post_hidden`. `403 not_yours` for anyone else; `404` for a cursor that isn't one of the fleet's posts. |
| `POST /v1/fleets/<slug>/comms/ships` | `{ events: [...] }`, 1 to 25: what this ship's Firstmate did (a task dispatched, a passage step, a PR raised, merged or closed, a screenshot, document or preview), each landing as a `ship.*` `<event>` in the fleet's ships topic, from the person with `actor.mate` true. The kinds, their shapes and limits are in [events.md](events.md), "Ships sending events". `{ schema, accepted, events: [{ id, outcome, cursor?, error?, message? }] }`, `outcome` `accepted`, `replay`, `refused` or `limited` for each. `403 not_allowed` from a ship not connected to the fleet. |
| `POST /v1/fleets/<slug>/comms/<topic>/verdict` | `{ verdict, summary, notes?, clientId? }`: the person's first mate answers their open ask with `verdict` `approve`, `comments` or `changes`, a one-line `summary` (at most 300 characters) and at most 5 `notes` (400 each), no secrets. It lands as `review.verdict` (`{ verdict, summary, notes, ask }`, `ask` the cursor of the `review.asked` it answers) with `actor.mate` true, and moves the person's reviewer state to `approved`, `first_pass` (comments) or `changes_requested`. `{ topic, event, replay, review }`. Once per ask: a second is `409 not_asked`, as is one from a member who has no open ask there; the same `clientId` again answers the first (`replay: true`). `400`, `422 looks_secret`, `404` for a topic that isn't one of the fleet's PR reviews, `409 closed` for a merged or closed PR. |
| `GET /v1/fleets/<slug>/notifications?after=<seq>` | The person's notifications in the fleet ([notifications.md](notifications.md)) changed after `seq`, oldest change first: `{ schema: "fleetyard-notifications.v1", notifications: [<notification>], seq, more }`, at most 200, `seq` where to ask from next. Without `after`, every one still open, then those changed in the last 3 days. Any ship of theirs, a cloud machine too. |
| `POST /v1/fleets/<slug>/notifications` | `{ clientId?, kind, to, title, body?, about?, actions?, source: { via, event?: { id, kind }, rule?: { id, name } }, re? }`: the person sends one. `kind` is `review`, `question`, `waiting`, `alert`, `fyi` or `note`; `to` is `{ fleet: true }`, `{ people: [<login>] }` or `{ team: <slug> }`, reaching those of the fleet with fleet chat but never the sender; `via` is `manual`, `slash`, `rule`, `default` or `passage`. Fleetyard sets `id`, `source.member`, `source.ship` (this ship), `source.type` and `expiresAt`, and finds `source.event.cursor` among the person's own ship events (`404 not_found` for one that isn't theirs). `{ schema, notification, recipients, replay }`; the same `clientId` again answers the first. From the person's own computer only (`403 not_allowed` from a cloud machine), and for `rule`, `default` and `passage` from a ship connected to the fleet. `400`, `404` for an `re` that isn't one of theirs, `422 bad_recipients` (with `problems`), `422 looks_secret`, `429 limited` (30 an hour, 5 of them to the fleet). Audited as `fleet.notification.sent` with its kind, recipients' count and `via`, never its body. |
| `GET /v1/fleets/<slug>/notifications/sent` | `{ schema, sent: [{ id, kind, title, source, about, to, at, recipients: [{ id, name, login, handed }] }] }`: what the person sent lately, and for each recipient only whether they handed it to their Firstmate. |
| `POST /v1/fleets/<slug>/notifications/<id>/state` | `{ state: "open" \| "dismissed" \| "handed_to_firstmate", task?: { id, title } }`: the person's own copy (Undo, Dismiss, Hand to Firstmate with the task it started). `{ schema, notification }`. `404` for one that isn't theirs, `409 expired`. |
| `POST /v1/fleets/<slug>/notifications/clear` | `{ upTo: <seq> }`: dismisses the person's open notifications up to it; one that came after stays open. `{ schema, cleared }`. |

A connector sends comms `POST`s, like every other, only when its person wrote or read them in their own
browser session, with two exceptions: `…/verdict`, which the person's own Firstmate sends through their
Wheelhouse's one agent route (`wheelhouse fleet verdict`) to answer an ask the person made, and Fleetyard takes
only from the asking member's own computer, once per open ask; and `…/ships`, which Wheelhouse sends for
its own Firstmate while its person has that switched on. Each change is audited as Fleetyard's own pages audit it (`fleet.created`, `fleet.joined`,
`fleet.machine.removed`, `fleet.machine.connected`, `hosted.ephemeral_changed`, `hosted.deleted`;
comms' own `fleet.review.requested`, `fleet.review.pr_state`, `fleet.review.asked`, `fleet.review.verdict`, and
`team.facts.filed` for an answer saved as knowledge), with the
ship that asked and `via: "wheelhouse"`.
**Hand-off links.** Wheelhouse asks for a change to a fleet's people by opening a page on Fleetyard in
the person's browser, never through the signed requests above, so a computer's connection alone can't
add or take out anyone. On Fleetyard v1 (design.md, "Fleetyard v1"):

```
GATEWAY/fleets/<slug>/confirm/invite?address=<email | @login>&role=<member | manager>&return=<url>
GATEWAY/fleets/<slug>/confirm/cancel?invite=<invite id>&return=<url>
GATEWAY/fleets/<slug>/confirm/role?person=<user id>&role=<member | manager>&return=<url>
GATEWAY/fleets/<slug>/confirm/remove?person=<user id>&return=<url>
```

`invite` is one of `GET /v1/fleets/<slug>/people`'s `waiting[].id`, `person` one of its `people[].id`;
`role` is left out for a Member invite. The link only shows exactly what will happen; nothing is done
until the person confirms it with their passkey (a sign-in confirmed with it in the last 15 minutes
counts, as for every change on Fleetyard). Someone signed out signs in first and comes back to it. Each
is refused, saying why and with nothing done, as Fleetyard's own fleet page refuses it: only an owner
or admin invites, cancels and removes (an admin invites and removes Members only), only an owner changes
a role, never their own or an owner's, and nobody removes themselves. `return` is where to go
afterwards: an `http` or `https` address on `127.0.0.1`, `localhost` or `[::1]` (Wheelhouse on the
person's own computer), with no user name; any other is refused with nothing done, so a link is never an
open redirect. Once done, Fleetyard sends the person to `return` with `fleetyard=done` and
`action=<invite | cancel | role | remove>` added to its query; Cancel sends them there with
`fleetyard=cancelled`. Since the confirm form's answer is that redirect, the hand-off's pages (and the
passkey's page when it asks again) add exactly `return`'s origin to their `form-action`; every other page
keeps `form-action` as it is. Without `return` they stay on the fleet's page. An invite's link never goes back
to Wheelhouse: it is mailed to an email address, and waits on the invitee's Fleets page either way.
Each change is audited as on the fleet page (`fleet.invite.created`, `fleet.invite.revoked`,
`fleet.role.changed`, `fleet.member.removed`).

A gateway without fleets, or one holding them back as coming soon, answers `404` for all of it: the
connector behaves as before.

### 6.15 Fleet comms on the socket (feature `comms`)

A connector that says `comms` in `auth` hears its fleets' comms (§6.14, design.md "Fleet comms") on this
socket, so Wheelhouse shows them live without a second connection. The gateway takes `comms` only where
it has fleet comms, and says so in `ready.features`; a connector that isn't told `comms` there reads
§6.14 instead. The socket only listens: a message or a read is still the signed `POST`, sent
only from the person's own browser session (§6.14). Every message below carries the fleet's `slug` as
`fleet`; an `<event>` is §6.14's, with `clientId` only on the person's own. This is comms version `1`
(`v`); a later version comes as a new feature name, so a connector never meets a shape it doesn't know.

**`comms.fleets`.** Gateway → connector, right after `ready` and whenever the list changes:

```json
{ "t": "comms.fleets", "v": 1, "fleets": [{ "id": "<uuid>", "slug": "larkspur", "name": "Larkspur Market", "role": "member" }] }
```

The whole set of fleets this ship may follow: the organisation fleets it is connected to (§6.11
`fleets`) that have `fleet_chat` for its person. A fleet that leaves the list hears nothing more, at once
when the fleet removes the ship or fleet chat is switched off, within a minute when the person leaves the
fleet; the connector SHOULD stop showing it. An empty list is a ship that follows none.

**`comms.since`.** Connector → gateway, for each listed fleet, after `comms.fleets` and after every
reconnect: `{"t":"comms.since","fleet":"larkspur","after":<the last cursor it kept>,"ref":"<optional>"}`,
`after` left out when it keeps none. Nothing of a fleet is pushed until the connector has asked. The
gateway answers with one page:

```json
{ "t": "comms.batch", "fleet": "larkspur", "ref": "<same>", "v": 1, "schema": "fleetyard-comms.v1",
  "events": [<event>], "cursor": 4127, "more": false, "snapshotRequired": false }
```

as §6.14's `GET …/comms` answers (200 events at most, oldest first). With `more`, the connector asks
again from `cursor`; with `snapshotRequired` (no `after`, one ahead of the fleet's newest cursor, or behind
what retention dropped), it reads `GET /v1/fleets/<slug>/comms/snapshot` and asks again from the
snapshot's `cursor`. Only once a page answers with neither is the fleet live for the socket. A request
the gateway can't take is answered `{ "t": "comms.batch", "fleet", "ref", "error", "message" }`:
`not_found` (a fleet this ship doesn't follow), `bad_request` (an `after` that isn't a cursor),
`rate_limited` (more than 120 in a minute, every fleet together) or `internal` (ask again).

**Live.** Once a fleet is live, gateway → connector:

- `{ "t": "comms.event", "fleet", "event": <event> }` for each event as it commits, in cursor order, each
  once and only after the cursor it caught up to. Cursors are one gateway-wide sequence, so they rise but
  skip numbers; the connector keeps the last one it saw and asks `comms.since` from it after a reconnect.
- `{ "t": "comms.read", "fleet", "topic", "cursor" }` when the person read further into a topic, in
  Wheelhouse or on Fleetyard, so each shows the same unread dots.
- `{ "t": "comms.presence", "fleet", "people": [{ id, name, login, role, presence, mateAboard }] }` when
  someone in the fleet may be around, heads down or away now: the snapshot's `people`, never tasks,
  machines or projects.

**Notifications (feature `notify`).** A connector that says `notify` as well as `comms` in `auth`, and is
told `notify` in `ready.features`, hears its person's notifications in each fleet of `comms.fleets` on
this socket too ([notifications.md](notifications.md), "Delivery"); comms version `1` is unchanged. For each
fleet, after `comms.fleets` and after every reconnect, it asks
`{"t":"notify.since","fleet":"larkspur","after":<the last seq it kept>,"ref":"<optional>"}` (`after` left
out when it keeps none) and is answered with one page, as `GET …/notifications` answers:

```json
{ "t": "notify.batch", "fleet": "larkspur", "ref": "<same>", "v": 1, "schema": "fleetyard-notifications.v1",
  "notifications": [<notification>], "seq": 912, "more": false }
```

With `more`, it asks again from `seq`. Once a page answers without it, the gateway sends
`{ "t": "notify.changed", "fleet", "notification": <notification> }` for each new notification or change of
state of the person's, in `seq` order, each once: a dismissal on one device clears the card on every
other. Errors are answered as `comms.batch`'s are, as `notify.batch`.

## 7. When the device socket drops

When the device socket closes, every open stream on it is gone:

- the gateway answers pending browser requests with `502` and closes browser WebSockets with
  `1012`;
- the connector aborts its local requests and sockets.

Streams are never resumed. The browser retries; Wheelhouse's SSE reconnects by itself.

Relay sessions survive an outage of up to 30 minutes, such as the machine sleeping or losing its
network; meanwhile the relay's offline page reloads itself. If the device stays offline longer, its
relay sessions end, and Sign in again opens the machine again once it is back.

## 8. Limits

| Limit | Value | Enforced by | On breach |
|---|---|---|---|
| Concurrent streams per socket | 256 | gateway | browser gets `503` |
| Control message size | 256 KiB | both | close `4400` |
| Binary HTTP body frame | 64 KiB payload | both | stream `protocol` |
| WebSocket message | 4 MiB | both | stream `too_large` |
| Request body | 32 MiB | gateway (and connector MAY) | `413` |
| Response body | unlimited, flow-controlled | | |
| Header block | 64 KiB, 200 entries | both | `431` from gateway, stream `protocol` from connector |
| Request path | 8 KiB | gateway | `414` |
| Time to `res` | 60 s | gateway | `504` |
| HTTP idle after `res` | 5 min | both | stream `timeout` |
| Time to `ws.accept` | 15 s | gateway | `504` |
| Auth after `hello` | 10 s | gateway | close `4408` |
| Heartbeat | 20 s ping, 50 s dead | both | close `4408` |
| Connects per device | 30 per 10 min | gateway | close `4429` |
| Pairing starts | 10 per IP per hour, 3 pending per key | gateway | `429` |
| Pairing lifetime | 10 min | gateway | `410` |
| Answer to `session.challenge` or `pins.challenge` | 10 s | gateway | the user sees an error |
| Answer to `session.verify` or `pins.update` | 15 s | gateway | the session is not opened, or the pins not changed |
| Answer to `github.token` / `github.forget` | 90 s / 15 s | gateway | tried again in 2 min / the machine is deleted anyway |
| Challenge lifetime (§2.1) | 6 min, single use | connector | refused |
| Verified session | 30 days after signing, 12 h without a stream | connector | stream `refused`, then `session.expired` |
| Pending pin change, waiting for local approval | 1 h, at most one | connector | dropped as `expired` |
| Answer to `tcp` / `mates.update` | 15 s / 30 s | gateway | the dial is refused / tried again when the machine reconnects |
| Mate dial `ts` | 5 min, nonce once | connector | stream `refused` |
| Dials per computer | 120 per 10 min, 32 open | gateway | `rate_limited` |
| Machines API requests per computer | 300 per 10 min | gateway | `429` |
| Fleet requests per ship | 120 per 10 min | gateway | `429` |
| Ship events per ship ([events.md](events.md)) | 600 per 10 min, 25 a request | gateway | `limited` |
| Fleet request `ts` | 5 min, nonce once | gateway | `400` |
| Knowledge token (§6.13) | 1 h, replaced at 30 min | gateway | `401` |
| Answer to `knowledge.access` | 30 s | gateway | the tokens it replaces expire on their own |
| Knowledge MCP calls per ship | 600 per 10 min, 256 KB a message | gateway | `429`, `413` |
| Event delivery body ([events.md](events.md)) | 1 MiB, or the source's own lower limit | gateway | `413`, counted |
| Event deliveries per source | 600 per min, bursts of 100, or the source's own lower rate | gateway | `202`, counted as limited |
| Event signature `t` | 5 min; an event id once in 24 h | gateway | `200`, counted as a replay |

Limits for machine-terminated origins are in §12.10.

The gateway may change these values. A connector MUST take them from `ready.limits` where they
are listed there, and otherwise treat them as fixed for this version.

## 9. What the gateway keeps

For each device the gateway keeps:

- the public key, name, platform and agent version;
- when it was paired;
- when it was last connected and last seen.

For each pairing it keeps the connector's pin challenge and, once approved, the passkeys it handed
over and the approver's signature (§3.2), so a lost poll can be answered again. None of these is
secret. For each one-time pairing key it keeps only its SHA-256, never the key itself (§3.7). While a device is connected the gateway also holds the credential ids it pinned (§4), whether
it serves relay streams (§4), the fleet version it last told it (§6.11) and its last activity report
(§4.3), in memory only.

For each knowledge token it keeps the SHA-256 of the token, the ship, person and team it is for, its
scopes, and when it was issued, expires and was revoked (§6.13); and the ships a team's owners or admins
took knowledge access from. For each team, the ontology changes its crews proposed.

For each user it keeps their computers' SSH public keys, and for each hosted machine the latest
mate list their passkey signed for it with its signature (§6.8), the credential ids of the passkeys
it pinned, and its SSH host keys with its signature over them. It also keeps second-mate labels
registered by paired computers, including which hosted machine they run on and which computer's
Firstmate they work for; these labels carry no command or control path to a machine.

For each event source a fleet sets up ([events.md](events.md)) it keeps the source's secret, sealed
with a key only the gateway holds, and for each delivery to it a receipt: when, the sender's event
id, the kind, the outcome and the size, kept for as long as that fleet's `retention_days` allows
([events.md](events.md)). It never keeps a delivery's body.

It keeps an audit trail of connects and disconnects (with the IP), of relay sessions opened (and
whether the machine verified them), refused by the machine, and ended, with counts and byte totals
only, of pins changed or refused, and of dials (§6.9) and mate lists, with byte totals only. It
never stores or logs request or response bodies, header values, paths, query strings, WebSocket
messages or the bytes of a byte stream.

## 10. A complete example

```
connector                                   gateway
POST /v1/pair/start {publicKey,…}     ──▶
                                      ◀──   201 {pairingId, userCode:"WXVZ-2345", …}
(shows https://cloud…/pair, WXVZ-2345 and fingerprint)
POST /v1/pair/poll {pairingId,sig}    ──▶
                                      ◀──   {"status":"pending"}       … user approves …
POST /v1/pair/poll                    ──▶
                                      ◀──   {"status":"approved","deviceId":"d1","pins":{…}}
(checks the approval's signature, pins the passkeys and shows their fingerprints)
GET /v1/connect (upgrade)             ──▶
                                      ◀──   {"t":"hello","nonce":"n"}
{"t":"auth","deviceId":"d1","sig":…,"pins":["k1"]} ──▶
                                      ◀──   {"t":"ready","protocol":2,…}
                                      ◀──   {"t":"session.challenge","sessionId":"s1"}   … user opens …
{"t":"session.challenge","sessionId":"s1","challenge":"c (whc-session-v2…)","credentials":["k1"]} ──▶
                                            (the browser signs c with passkey k1)
                                      ◀──   {"t":"session.verify","sessionId":"s1","assertion":{…}}
{"t":"session.verified","sessionId":"s1","ok":true} ──▶
                                      ◀──   {"t":"req","id":1,"method":"GET","path":"/", "body":false,"relay":{"sessionId":"s1",…},…}
{"t":"res","id":1,"status":200,…}     ──▶
[0x01|id=1|<html…>]                   ──▶
{"t":"res.end","id":1}                ──▶
                                      ◀──   {"t":"credit","id":1,"bytes":5120}
                                      ◀──   {"t":"ws","id":2,"path":"/api/firstmate/terminal…",…}
{"t":"ws.accept","id":2,"protocol":"wheelhouse.terminal.v1"} ──▶
                                      ◀──   [0x02|id=2|{"type":"input",…}]
[0x03|id=2|<terminal bytes>]          ──▶
                                      ◀──   {"t":"ping","ts":…}
{"t":"pong","ts":…}                   ──▶
```

## 11. Protocol v3: sealed relay and optional native mTLS

The reference connector command uses browser-compatible v2 by default. `run --sealed-relay`
explicitly selects v3 for installations with a trusted installed client. Hosted machines use
the browser-compatible default, so launching and opening one needs no local installation.
The Connector library still defaults to v3; embedders choose their intended transport explicitly.

Protocol v3 keeps the v2 device key, pairing and passkey-verified session checks. It adds an independent X25519 encryption key for browser-to-Wheelhouse application sessions. mTLS is an optional native transport identity and does not replace payload encryption, the device signature or the passkey check.

A v3-capable connector signs the protocol version it announces (§4, `protocolSig`), not just its device identity, so the sealed-relay guarantee this section describes cannot be undone by tampering with the unsigned `protocol` field on the wire. Once a device has proven this signed v3 connect, the gateway holds it to v3 going forward.

### 11.1 Target key binding and rotation

- On every connector WSS connection, the target generates a fresh X25519 key pair in memory. The private encryption key is separate from the long-term Ed25519 device key and is never sent to the gateway or persisted by the reference connector.
- V3 `auth` contains `e2eKey`:

  ```json
  {"version":1,"deviceId":"<device UUID>","keyId":"<UUID>","publicKey":"<b64u raw X25519 key>","createdAt":1730000000000,"signature":"<b64u Ed25519 signature>"}
  ```

  The signature covers the UTF-8 string `wheelhouse-e2e-key-v1\n<deviceId>\n<keyId>\n<publicKey>\n<createdAt>`. The gateway verifies it using the device's enrolled Ed25519 public key. The client MUST independently verify it against the device key it already pinned; the key fetched from the gateway is not itself a trust anchor.
- An authenticated owner fetches the current binding at `GET /v1/e2e/devices/<deviceId>/key`. The response includes the enrolled `devicePublicKey` for convenience, but a client MUST compare that value with its locally pinned key before trusting `binding`.
- Reconnect rotates the X25519 key and `keyId`. An envelope for an old key is refused; existing streams are lost on reconnect and the client fetches a fresh binding. Implementations SHOULD also fetch a fresh binding before starting a new relay stream.

### 11.2 Envelope cryptography and context

A trusted local/installed Wheelhouse client (never JavaScript served by the gateway) creates one X25519 **session key** when it opens a relay session, and seals every stream of that session with it. It performs Diffie–Hellman with the bound target key, then derives a separate AES-256 key per stream and direction using HKDF-SHA-256. The HKDF info and AES-GCM additional authenticated data bind the protocol label, device id, relay-session id, stream id, direction, target `keyId` and monotonically increasing sequence number. The envelope is:

```json
{"version":1,"keyId":"<target key id>","clientKey":"<b64u raw X25519 session key>","sequence":0,"nonce":"<b64u 12-byte random nonce>","ciphertext":"<b64u AES-256-GCM ciphertext || 16-byte tag>"}
```

Directions are exactly `client-to-target` and `target-to-client`. Each direction has its own derived key. The client and connector MUST reject a changed context, wrong key id, invalid tag, repeated/out-of-order sequence, or oversized frame. The connector keeps bounded per-device/session/stream/direction replay state for up to eight hours and clears a session's entries on `session.end`. Clients MUST do the same for target responses. HTTP request/response headers and bodies are inside ciphertext; no values, paths or query strings are placed in the outer gateway request.

**Binding the session to its client.** The passkey that opens a v3 session signs the client's session key, so a party holding only what the gateway holds (the device key, the target key binding and the relay session id) cannot seal into a session the user opened. A connector at version 3 says `"session-bind"` in `auth` (§4), and on a pinned machine:

1. The client sends its session key's public half, b64u of the raw 32 bytes, as `clientKey` when it asks to open (`POST GATEWAY/machines/<deviceId>/open/options`). The gateway refuses an Open of a `session-bind` machine without one.
2. The gateway gets the machine's `whc-session-v2` challenge as in §6.6, and has the passkey sign `b64u("whc-session-v3\n" ‖ SHA-256(challenge + "\n" + clientKey))` instead. It returns the machine's `challenge` beside the options, and the client MUST check that the challenge it signs is exactly this value for its own key before it asks for the passkey. Otherwise a gateway could have the user sign a key of its choosing.
3. `session.verify` carries `"clientKey"`. The connector checks the assertion against the bound challenge, with the `whc-session-v3` tag, and keeps `clientKey` with the verified session. Without a valid `clientKey` it refuses the session (`"the session is not bound to a client key"`).
4. The connector serves a sealed HTTP or WebSocket stream only when the envelope's `clientKey` is the session's bound key, and the stream's `sessionId` is the session in its `relay`. Any other stream is reset `refused` before it is decrypted. Because the key is X25519, only the holder of its private key can produce an envelope that decrypts under it.

The binding uses one key per session rather than one per stream. Each stream still has its own AES keys, because HKDF binds the stream id. A connector that predates `session-bind` takes v3 sessions without it, as before, and gets no protection against injection. An unpinned connector checks no session at all (§6.6). Connectors at version 2 or lower, and v3 connectors negotiated down to version 2, sign and check `whc-session-v2` challenges exactly as before.

The reference API `E2EClientSession` in `src/e2e.ts` implements binding verification, X25519/HKDF/AES-GCM and the context format; give it the session key from `createE2ESessionKey`. `sessionBindingChallenge` in `src/protocol.ts` computes the bound challenge. `E2EReplayGuard` implements the bounded sequence check. Consumers MUST keep the device signing key pinned independently and MUST NOT treat the fetched public key response as proof of identity.

`E2EReplayGuard` is the only replay check on an unpinned connector (`pins.length === 0`): certificate/passkey pinning is a separate, independent gate that an unpinned connector does not run, so once its bounded state clears on `session.end` or expires after eight hours, a captured sealed frame for that connector could be replayed until a new connector connection regenerates its E2E key. Persisting replay state across connector restarts, or requiring certificate/passkey pinning, would close this gap and are the two follow-up options. The guard also caps live entries at 100k and fails closed: once full, it refuses new device/session/stream/direction streams until existing entries expire, which is an availability trade-off against unbounded memory growth.

### 11.3 Sealed HTTP relay

A client opens a passkey-authorized relay session bound to its session key (§11.2), then sends one encrypted Wheelhouse HTTP request per stream:

```http
POST /__whc/e2e/http
Content-Type: application/vnd.wheelhouse.e2e+json
Cookie: <relay cookie>

{"streamId":"<random 16–64 character id>","envelope":{...}}
```

The client encrypts JSON containing `{method,path,headers,body,originChecked}` (body is base64url; `originChecked` is a boolean set only after same-origin request checks) in `client-to-target` sequence 0. The outer POST must carry `Origin` exactly equal to the relay host origin. The gateway only checks the outer envelope shape, session, target key id and size before relaying `{deviceId,sessionId,streamId,envelope}` over the connector socket. The connector decrypts and validates method/path/headers/body, enforces the app/allowlisted preview target and refuses unsafe control paths, makes the local HTTP request, then encrypts `{status,headers,body}` as `target-to-client` sequence 0. The response is the same outer `{streamId,envelope}` shape. The sealed HTTP request and response body limit is 20 MiB to account for base64 and envelope overhead. The gateway never sees app headers, cookies, request/response bodies, paths or query strings.

### 11.4 Sealed WebSocket relay

The installed client connects to the relay host's fixed `/__whc/e2e/ws` path with the `wheelhouse.e2e.v1` WebSocket subprotocol. It sends an encrypted initialization record (sequence 0) containing `{path,headers,protocols,originChecked}`. The gateway forwards the opaque envelope; the connector decrypts it and opens the local WebSocket. The gateway sends the transport-only `{"t":"ready"}` marker after the local socket opens.

After readiness, every client message is a binary WebSocket message containing a JSON envelope. Its decrypted JSON is `{binary,data}` with base64url message bytes; client-to-target sequence starts at 1. The connector returns the same encrypted representation for each local Wheelhouse message with target-to-client sequence starting at 0. The sealed WebSocket application payload limit is 2 MiB before envelope encoding. The gateway forwards these frames without decrypting; it can observe host/session, frame sizes, counts and timing. WebSocket close code is transport metadata; application close reasons are not relayed.

V3 plain HTTP or WebSocket app relay on the old paths is refused with 426. The connector also refuses plaintext `req`/`ws` controls even if it negotiated down to a v1/v2 gateway. V1/v2 connectors and their previously paired sessions continue using the original routes; users explicitly opting into a legacy v2 connector do not receive the v3 E2E guarantee.

### 11.5 Optional mTLS for native clients/connectors

mTLS is disabled unless explicitly configured. Bootstrap a self-hosted CA with:

```sh
wheelhouse-gateway start --init-ca --ca-dir ./gateway-ca
```

The command creates a ten-year root and a path-length-zero online intermediate, protects private files with mode `0600`, and prints the root SHA-256 fingerprint once. Verify/pin that fingerprint out of band. After the intermediate is signed, keep `root.key` offline; the running gateway needs the root certificate and online intermediate key/certificate. For a larger installation, keep the root offline and use a KMS/HSM-backed signer.

The separate native listener requires a server certificate/key and is enabled with a config like:

```json
{
  "version": 1,
  "publicUrl": "https://gateway.example.net",
  "listen": { "host": "127.0.0.1", "port": 8787 },
  "modules": ["remote-access"],
  "nativeMtls": {
    "enabled": true,
    "caDirectory": "./gateway-ca",
    "listen": { "host": "0.0.0.0", "port": 3443 },
    "serverCertificate": "./native-fullchain.pem",
    "serverKey": "./native-key.pem"
  }
}
```

The full gateway reads the same settings from `WHC_NATIVE_MTLS_CA_DIR`, `WHC_NATIVE_MTLS_CERT_FILE`, `WHC_NATIVE_MTLS_KEY_FILE` and optional `WHC_NATIVE_MTLS_PORT` and `WHC_NATIVE_MTLS_HOST`; the Helm chart and `compose.mtls.yaml` package them ([deploy](deploy.md#native-mtls)).

A native client generates its private key locally and sends a CSR only after its device is paired and the owner has completed a recent passkey step-up. `POST /v1/mtls/enroll` requires the signed-in user's session, device id, CSR, and an Ed25519 device signature over `wheelhouse-mtls-csr-v1\n<deviceId>\n<SHA-256 of exact CSR bytes>`. The request also names role `wheelhouse-client` or `machine-connector`; the gateway verifies CSR proof-of-possession, user ownership, device signature and passkey step-up before issuing a 24-hour certificate with `clientAuth` EKU and both `URI:urn:wheelhouse:device:<uuid>` and `URI:urn:wheelhouse:role:<role>` SANs. Supplying the owned `previousSerial` for the same role rotates and immediately revokes the old certificate. `POST /v1/mtls/revoke` requires passkey step-up; it denies future handshakes and immediately closes live TLS sockets. A revoked device also revokes its certificates. Renew before expiration; never send the private key to the gateway.

The TLS listener validates the certificate chain against this Gateway's CA and checks both SANs, role, issued record, expiry and revocation status on each request/upgrade. The `machine-connector` role is restricted to `/v1/connect` (and health checks); its certificate device id must match the Ed25519-signed `auth.deviceId`. The `wheelhouse-client` role can access the signed-in owner's control/relay routes but cannot open the connector socket. The reference connector accepts `nativeGateway` plus a local `mtls: {cert,key,ca?}` option to use the separate WSS endpoint; its regular pairing and polling requests remain on `gateway`. A certificate proves transport identity only; it does not authorize a machine action or replace passkey verification.

**Traefik caveat:** the current k3s deployment terminates public TLS at Traefik and forwards HTTP to the pod. Do not route the native mTLS listener through that ordinary HTTP router: TLS client identity would be lost. Expose the native port directly or configure a separate TCP/TLS-passthrough route so the Gateway sees and validates the client certificate. This release does not trust client identity forwarding headers from a TLS-terminating proxy. Browser clients remain on the ordinary listener and do not need a client certificate.

## 12. Machine-terminated origins (feature `sealed-origin`)

This section is a specification ahead of most of its implementation. So far the gateway (when its
composition turns the feature on) and the reference connector implement the handshake, the `tls`
byte stream and the no-downgrade record (§12.3, §12.7), the machine label in `ready` (§12.1, §12.7),
and certificates (§12.2); the gateway implements its TLS listener, with §12.10's limits and §12.9's
audit row per `tls` stream; and the reference connector implements the Certificate Transparency
watch (§12.8) and, given an origin certificate in its `sealedOrigin` option, the machine's origin
server, sign-in, CSRF check and preview grants (§12.4–§12.6); and Open on the gateway sends the
browser to the app origin (§12.7). Not built yet: a command-line switch that turns the reference
connector's sealed origin on. It is how an ordinary browser, on a phone with nothing installed, gets
an end-to-end encrypted Wheelhouse session that the gateway only relays.

Under §6 the gateway terminates the browser's TLS, so it can read every relayed byte, inject
requests, and serve the page that asks for the passkey. §11's sealed relay protects only a client
trusted independently of the gateway, which a browser loading pages from the gateway is not:
whoever serves a page's code can change it. Here the **machine** is the TLS server for its own web
origin. The gateway reads only the server name in the browser's ClientHello and carries the TLS
records, unchanged, over a byte stream like §6.8's. Pages, scripts, SSE, WebSockets, uploads and
previews all come from the machine over the browser's own TLS, and the machine signs the user in
itself.

The §6 relay and the §11 sealed relay are unchanged for connectors without this feature.

### 12.1 Names

- The **machine domain** is `m.<GATEWAY host>`, for example `m.gateway.example.net`, where
  `<GATEWAY host>` is the host component of GATEWAY itself (defined at the top of this document),
  not wherever ordinary relay sessions (§6) happen to be hosted. Each device that takes the feature
  has a **machine label**: 20 random base32 characters (`a-z2-7`), like a relay label (design.md,
  "Why one origin per relay session"), drawn by the gateway once, kept with the device for as long
  as it is paired, and never reused for another device.
- The machine's **app origin** is `https://<mlabel>.m.<GATEWAY host>`. A **preview origin** is
  `https://p<port>.<mlabel>.m.<GATEWAY host>`, where `<port>` is a decimal number from 1 to 65535
  with no leading zero. These are the only names under the machine's label.
- The gateway hands the label over in `ready` (§12.7). The connector keeps the first label it is
  given with its device record and MUST refuse to serve any other: a different label needs pairing
  again. A stable name is what the user bookmarks and what the machine watches in CT (§12.8).
- The machine's passkey sign-in (§12.5) uses the passkeys it already pinned, whose RP ID is
  GATEWAY's host name. A browser allows that only on a host under the RP ID, so the machine domain
  MUST be under GATEWAY's host name, and neither the machine domain nor anything between it and
  GATEWAY's host may be on the Public Suffix List. Anchoring the machine domain to `<GATEWAY host>`
  directly, rather than to wherever ordinary relay sessions live, keeps this true even once those
  sessions move to their own registrable domain on the Public Suffix List (design.md, "Why one
  origin per relay session", Phase 2): the machine domain never moves with them.
- The gateway MUST NOT use `m` as a relay label, and MUST NOT hold, or present, a certificate that
  covers any name under the machine domain: not `*.m.<GATEWAY host>`, not a machine's name, not a
  wildcard under it. Browsers reuse an HTTP/2 connection for every name its certificate covers, so
  such a certificate would quietly move machine traffic onto a connection the gateway terminates.
  Any wildcard the gateway holds for `<GATEWAY host>` itself covers one label only, so it doesn't
  cover machine names, whether or not ordinary relay sessions still share `<GATEWAY host>` or have
  moved to their own registrable domain.

### 12.2 Certificates (`cert.request`, `cert.issued`)

The machine makes its TLS key and keeps it. The gateway gets the certificate from a public CA with
ACME DNS-01, the only challenge that issues a wildcard, because it controls the machine domain's
DNS.

1. The connector makes an ECDSA P-256 key pair. The private key never leaves the machine: store it
   with mode 0600, or in the OS keychain, as the device key (§2). The connector SHOULD make a new
   key for every certificate.
2. Connector → gateway, once `ready` carried `sealed-origin`:
   ```json
   { "t": "cert.request", "ref": "<uuid>", "csr": "<PEM PKCS#10>",
     "sig": "<sign('whc-cert-request-v1\n' + deviceId + '\n' + b64u(SHA-256(CSR DER)))>" }
   ```
   The CSR's subject alternative names are exactly the DNS names `<mlabel>.m.<GATEWAY host>` and
   `*.<mlabel>.m.<GATEWAY host>`, and nothing else.
3. The gateway refuses unless `sig` verifies with the device key, the CSR's own signature verifies
   (proof that the requester holds the key), its key is ECDSA P-256, its names are exactly those two
   for **this device's** label, and the device's owner has the `remotes.sealed` entitlement. It
   then orders the certificate, writing only `_acme-challenge.<mlabel>.m.<GATEWAY host>` TXT
   records, and removes them afterwards.
4. Gateway → connector:
   `{"t":"cert.issued","ref":"<uuid>","ok":true,"chain":"<PEM leaf then intermediates>"}`, or
   `{"t":"cert.issued","ref":"<uuid>","ok":false,"reason":"<≤200 chars>"}` (`"rate_limited"` past
   §12.10's limit).
5. The connector uses the chain only if the leaf's public key is its CSR key, the leaf's names are
   exactly its two names, it is valid now, it chains to the connector's trust store, it has
   `serverAuth` in its extended key usage, and it carries at least two embedded signed certificate
   timestamps (SCTs; §12.8). Otherwise it keeps its current certificate, if any, and asks again
   later with backoff.

The connector renews once two thirds of the certificate's lifetime have passed. A request whose
answer is lost to a dropped socket is asked again after the next `ready`. Until it holds a valid
certificate, the machine serves nothing under §12, and it says so wherever it shows its pairing.

The gateway SHOULD run the ACME and DNS writer as a component separate from the relay runtime,
with DNS credentials scoped to `_acme-challenge` records under the machine domain, so a compromise
of the relay runtime alone can't get a certificate for a machine.

### 12.3 The `tls` byte stream

The gateway listens for the browser's TLS connections to the machine domain (in a cluster, a TCP
route with TLS passthrough; see deploy.md, *Machine origins*). It does not terminate TLS there and
holds no key for these names. Behind a TCP passthrough that sends a PROXY protocol header (version 1
or 2) first, the gateway takes the browser's address from it, and then closes, sending nothing, a
connection that doesn't start with one.

1. It reads the first TLS record, the ClientHello, without decrypting anything, and takes only the
   `server_name` (SNI). It closes the connection, sending nothing, when there is no ClientHello
   within 10 s, the first record exceeds 16 KiB, the SNI is missing or isn't a machine app or
   preview name (§12.1), the label belongs to no device, or that device isn't online, serving,
   connected with `sealed-origin` in `ready.features`, and entitled to `remotes.sealed`.
2. Gateway → connector:
   ```json
   { "t": "tcp", "id": 21, "target": { "kind": "tls", "host": "p5173.<mlabel>.m.gateway.example.net" },
     "client": { "ip": "203.0.113.7" } }
   ```
   `host` is the SNI, lowercased. `client.ip` is the browser's address as the gateway saw it, for
   the machine's own rate limits and log; the machine MUST NOT treat it as authentication.
3. The connector resets with `refused` unless it has the feature on (§12.7), holds a valid
   certificate, and `host` is its own app name or a preview name under its label. Otherwise it
   answers `{"t":"tcp.accept","id":21}` and feeds the stream to its TLS server (§12.4).
4. The gateway sends the bytes it already read, unchanged, first, and then everything else in both
   directions, as `0x01` frames under flow control, with `tcp.end` and `reset`, exactly as §6.8.

A `tls` stream's credit window is `ready.limits.tlsWindow` (1 MiB when absent) rather than
`limits.window`, because one stream carries a whole HTTP/2 connection. `tls` streams count toward
`maxStreams`. The gateway MAY reset a `tls` stream that has carried no bytes in either direction for
5 minutes with `timeout`; HTTP/2 PING frames and the SSE keep-alives count as bytes.

The gateway can't answer on these names: when the machine is offline or refuses, the browser sees
a closed connection, not a page. A service worker served by the machine can show its own offline
page (design.md, "Encryption").

### 12.4 The machine's origin server

The connector terminates TLS for each `tls` stream in its own process (for example by emitting the
stream as a connection on an `http2.createSecureServer` with `allowHTTP1: true`); it opens no
listening port. It MUST use TLS 1.3 or 1.2 with forward-secret AEAD suites only, and SHOULD offer
ALPN `h2`: over HTTP/1.1 the browser's six-connections-per-host limit stalls Wheelhouse, which keeps
several SSE streams open per tab.

Paths under `/__whm/` belong to the connector and are never passed to the local server. Before the
user has signed in (§12.5), the connector serves only its own sign-in page and `/__whm/` endpoints:
nothing of Wheelhouse is reachable. Its sign-in page is static and bundled with the connector, with
`Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; connect-src
'self'; img-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'self' GATEWAY`.

Once signed in, each request is proxied to the local target, the app on the app host and port N on
`p<N>`, under §6.3 and §6.5's rules, with these differences:

- `originChecked` is the connector's own CSRF check (§12.6), not the gateway's.
- The connector removes its own `__Host-whm_*` cookies from `cookie`, and drops any `Set-Cookie`
  from the local server that names one.
- The `X-Wheelhouse-Remote*` headers are: `-User` the credential id of the passkey that signed the
  session in; `-Session` the machine session's id; `-Origin` the app origin; `-Preview`
  `https://p{port}.<mlabel>.m.<GATEWAY host>`.
- Everything in §6.4 still applies: a port that isn't a current preview, or is the Wheelhouse port,
  is refused, and so is `/api/wheelhouse/restart`.

There are no gateway relay limits on these requests (§8's body, header and timing limits are the
gateway's); the connector MAY apply its own.

### 12.5 Machine sign-in

The machine signs the user in with a passkey it pinned, signed on the machine's own origin. This is
the one passkey prompt for opening a machine with a sealed origin; Open on the gateway only wakes the
machine and sends the browser to the app origin.

| Purpose | Tag | Challenge bytes |
|---|---|---|
| Signing in on a machine's own origin | `whc-origin-session-v3\n` | 54 |

1. A request on the app host without a valid session gets the sign-in page (a GET navigation) or
   `401` (anything else). A request on a preview host without one follows §12.6.
2. `POST /__whm/challenge` (exact-origin, §12.6) answers
   `{"challenge":"<b64u whc-origin-session-v3 challenge>","credentials":["<pinned credential id>",…],"rpId":"<GATEWAY host>"}`
   and sets `__Host-whm_pre` (HttpOnly, Secure, SameSite=Strict, Path=/, 6 minutes), a random
   token the challenge is bound to.
3. The page calls `navigator.credentials.get()` with that challenge, `rpId`, `allowCredentials`
   the pinned credentials, and `userVerification: "required"`.
4. `POST /__whm/signin` with `{"assertion":{…}}` and the `__Host-whm_pre` cookie.
5. The connector checks the assertion as §2.1 does, against the challenge bound to that cookie and
   its **current** pins, except that `clientDataJSON.origin` MUST equal its own app origin exactly.
   The RP ID hash is still that of GATEWAY's host. A signature made on GATEWAY's origin, on a
   preview origin, or on any other host is refused.
6. On success it sets `__Host-whm_session` (HttpOnly, Secure, SameSite=Lax, Path=/), a token of
   32 random bytes of which it keeps only the SHA-256, and clears `__Host-whm_pre`. A machine
   session lasts 30 days from sign-in and ends after 12 hours unused, as a verified session does
   (§6.6). The connector SHOULD rotate the token once it is an hour old, as the gateway's relay
   cookie does (design.md, "Sessions").

A machine session ends when the user signs out (`POST /__whm/signout`), when its time is up, when an
approved pins change removes the passkey that signed it in, when the cloud is turned off locally,
when the machine is paired again, and when the device is revoked. The connector shows its machine
sessions, with the passkey's name, as it shows relay sessions (§6.4), with a way to end each one.
`GET /__whm/session` answers `{"live":true,"expiresAt":…}` or `{"live":false}` (`no-store`, not
counted as use) so Wheelhouse can sign the user in again in place.

**Purposes kept apart.** A machine with a sealed origin MUST refuse a `whc-session-v2` assertion
(§6.6) and a `whc-session-v3` assertion bound to a client key (§11.2) for sign-in, and MUST NOT
accept a `whc-origin-session-v3` assertion through `session.verify`. The tag and the signed origin
both say which one an assertion is. The v3 client binding (§11.2) ties a sealed relay session to a
client session key the gateway can't forge. A machine session needs no such key: its cookie is set and presented only
inside TLS the machine terminates, which the gateway can't read or write.

**Why the gateway can't sign in.** The gateway can serve a look-alike page on a host of its own and
have the user sign there, but the assertion then names that host as its origin, and the machine
refuses it. It can't serve a page on the machine's origin without a certificate for it, and getting
one is public (§12.8).

### 12.6 CSRF, previews and framing

**CSRF.** GATEWAY's pages and the machine's are the same site, so SameSite cookies don't separate
them. The connector refuses with `403` every WebSocket upgrade whose `Origin` isn't exactly the
host's own origin, and every other request that isn't GET, HEAD or OPTIONS when `Origin` is present
and isn't the host's own origin, or is absent and `Sec-Fetch-Site` isn't `same-origin`. It sets
`originChecked` (§6.3) only on a request that passed this with an `Origin`.

**Previews.** A preview host gets its session from the app host, never from the gateway:

1. A GET navigation to `p<N>.<mlabel>…` without a valid session is redirected to
   `https://<mlabel>…/__whm/preview?port=N&next=<safe path>`. Any other request without one gets
   `401`.
2. The app host checks its session and that `N` is a current preview (§6.4), then mints a grant:
   HMAC-SHA256, with a key the connector makes and never sends anywhere, over the machine session
   id, the preview host, `next`, an expiry 60 s ahead and a random nonce. It redirects to
   `https://p<N>.<mlabel>…/__whm/enter?grant=…&next=…`.
3. The preview host checks the grant as the gateway's relay checks its own (design.md, "Entering a
   preview host": signature, host, `next`, expiry, the session still live, the nonce unused), then sets its own `__Host-whm_session`, which ends with the app host's session,
   and redirects to `next`.

`next` is a safe path as design.md defines it.

**Framing.** The connector sends `frame-ancestors 'self' GATEWAY` on its own pages, adds it to a
proxied app response that has no `frame-ancestors` of its own, and lets the app host frame preview
hosts. The control plane SHOULD open a machine with a top-level navigation; a framing parent could
lay a clickjacking layer over the app. The reference control plane frames the app origin only in its
installed app, which has no browser bar to leave it for, on a page that may frame that origin alone
and delegates the passkey prompt (`publickey-credentials-get`) to it alone.

### 12.7 Turning it on, and no downgrade

- A connector that speaks protocol 3, signs it (`protocolSig`, §4), and supports this section sends
  `"sealed-origin"` in `auth.features`. A gateway that takes it echoes it in `ready.features` and
  adds `"origin":{"label":"<mlabel>","domain":"m.<GATEWAY host>"}` to `ready`.
- Whether the sealed origin is **on** is the machine's own setting, changed only locally (the
  Remotes page, `wheelhouse remote`, or the reference connector's start options), never through the
  gateway. Hosted machines are meant to have it on by default once the rest is built. The connector
  records when it turned it on.
- While it is on, the machine is **sealed**: it resets every `req` and `ws` (§6.3, §6.5) with
  `refused`, and answers every `session.challenge` with `"challenge":null` and an `"error"` naming
  its app origin. It MAY keep serving §11's sealed relay to trusted installed clients. If `ready`
  lacks `sealed-origin`, it stays sealed and serves nothing, and says the gateway doesn't support
  sealed origins: it never falls back to the plaintext relay by itself. Turning it off is a local
  action that shows the user they are going back to a relay the gateway can read.
- The gateway records when a device first connected with `sealed-origin` and from then on opens no
  §6 relay session to it, and sends Open to its app origin. `auth.features` isn't signed, so this
  record is for an honest gateway; the machine's own refusal above is what holds against a
  dishonest one.
- That Open asks for no passkey on the gateway: the machine's sign-in (§12.5) is the one prompt. It
  needs the owner's `remotes` and `remotes.sealed` entitlements and the machine connected with its
  label, and it wakes a stopped hosted machine first, then sends the browser on once it is back. The
  gateway keeps an `origin.opened` audit row for each, with no session of its own.

### 12.8 Certificate Transparency duty

The operator controls the machine domain's DNS, so it can get a publicly trusted certificate for a
machine's names with a key of its own and sit in the middle. Browsers accept a certificate only
with SCTs from public CT logs, so such a certificate is public. The machine's duty is to look.

- Every certificate the connector uses MUST carry at least two embedded SCTs (§12.2).
- The connector keeps the SHA-256 of the SubjectPublicKeyInfo of each key it made for its names,
  from the CSR until 30 days after the last certificate for that key expires.
- At least every 6 hours, and soon after each certificate it is issued, it searches a CT monitor
  (for example SSLMate's Cert Spotter API, with crt.sh as a fallback) for every certificate and
  precertificate that covers its app name, any name under its label, or the machine domain's
  wildcard `*.m.<GATEWAY host>`.
- Any such certificate whose key isn't one of its own raises an **alarm**: shown wherever it shows
  its pairing (the Remotes page, Settings → Cloud, `wheelhouse remote status`) and in its log, with
  the certificate's names, issuer, serial, validity and a link to it, until the user acknowledges it
  locally. A `*.m.<GATEWAY host>` certificate is always an alarm.
- A monitor that can't be reached for 24 hours is shown as a warning, not an alarm.
- The search runs from the machine to the monitor directly, never through the gateway.

CT makes an active attack by the operator public; it doesn't prevent it. A native client can do
better by pinning the device key and using §11.

### 12.9 What the gateway sees and keeps

For a `tls` stream the gateway sees the browser's IP address, the SNI (so the machine and whether a
preview is open), when it opens and ends, and the sizes and timing of the records. It never sees
paths, headers, cookies, bodies or which user is signed in, and it holds no key or session token for
the machine's origins.

It keeps an audit row per `tls` stream (`origin.tls`) with the device, the client IP, start,
duration, byte totals each way and how it ended, and a row per certificate issued with its names, serial, validity and the SHA-256 of its
public key. A machine's label and the number of machines with a sealed origin are public in CT logs.

### 12.10 Limits

| Limit | Value | Enforced by | On breach |
|---|---|---|---|
| ClientHello | first record within 10 s, at most 16 KiB | gateway | connection closed |
| New `tls` connections | 120 per client IP and 600 per machine per minute | gateway | connection closed |
| Answer to `tcp` (`tls`) | 15 s | gateway | connection closed |
| `tls` credit window | `ready.limits.tlsWindow`, 1 MiB when absent | both | stream `protocol` |
| `tls` idle | 5 min with no bytes | gateway (MAY) | stream `timeout` |
| Answer to `cert.request` | 10 min | connector | asked again with backoff |
| `cert.request` | 5 per device per 7 days | gateway | `cert.issued` `ok:false`, `rate_limited` |
| Sign-in challenges | 30 per client IP per 10 min, 16 waiting, 6 min each, single use | connector | `429` |
| Machine session | 30 days after sign-in, 12 h unused | connector | sign-in page or `401` |
| Preview grant | 60 s, one use, one host | connector | `403` |
| CT search | at least every 6 h | connector | warning after 24 h without one |
