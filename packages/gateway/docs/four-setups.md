# Independent cloud and local setups

A cloud Firstmate is a Wheelhouse installation on its own machine. Launching and opening it
must not require another computer running Wheelhouse. The same applies to a cloud machine
used for a second mate. Only a user who chooses to link a local Wheelhouse pairs that local
installation.

| Setup | Where Wheelhouse runs | Local installation required |
| --- | --- | --- |
| Cloud Firstmate | Hosted machine, opened from Fleetyard | No |
| Cloud second mate | Hosted machine | No |
| Cloud second mate for a cloud Firstmate | Both installations in the cloud | No |
| Cloud second mate for local Wheelhouse | Second mate in the cloud; parent on the user's computer | Yes, the user's own installation |

A cloud second mate always runs on a new machine launched for it, never on a machine that exists. A
local Wheelhouse asks for one with the machines API's `mate.machine`, and Fleetyard's own *New second
mate* page asks the same way. Either way, one passkey approval on Fleetyard launches it and links the
asking computer. See [gateway-contracts.md](gateway-contracts.md#new-mate-machine).

## Linking a second mate's machine

The parent Wheelhouse, wherever it runs, reaches the second mate's machine as a paired computer
([hosted.md](hosted.md#ssh-from-your-computer)): it pairs once with a code and the owner's
passkey, then offers its SSH key with `ssh-setup`, which the owner approves per machine.

* **Local parent.** Run `whc-connector pair` and `whc-connector ssh-setup MACHINE --write` on
  the user's own computer.
* **Cloud parent.** Run the same commands on the cloud Firstmate's machine, as `captain`, with
  a client state directory of its own, for example
  `WHC_CONNECTOR_DIR=~/.config/whc-mates`. The machine's hosted connector key in
  `~/.config/whc-connector` is refused by the machines API, so it cannot be used to reach other
  machines. The separate client identity is the owner's explicit choice and can be removed on
  Machines or with `whc-connector unpair` in that directory.

## Gateway regression audit

Compared with pre-Gateway main (`08f1c5f`), the Gateway phases introduced these gates:

* AWS provisioning stages a device key and verifies provider identity. Originally even valid
  identity required an administrator fingerprint ceremony. The automatic enrollment fix now
  accepts verified provider identity with the one-use provisioning token, retaining explicit
  fingerprint fallback if proof fails. No local pairing is involved.
* Protocol v3 refuses ordinary browser HTTP and WebSocket relay and requires an installed
  trusted client. Making it the reference command's default blocked browser Open independently
  of AWS trust. The command now uses browser-compatible v2 by default. `run --sealed-relay`
  explicitly selects v3, retaining its encryption and refusal to downgrade to plaintext relay.
* Native mTLS enrollment requires device proof and passkey confirmation. It remains optional;
  the browser launch path does not enroll a native certificate.
* Typed whole-home commands require caller signatures, target fingerprints, scoped approval
  and signed receipts. Those checks belong to remote home management, not standalone cloud
  machine provisioning. They must not introduce a local-computer prerequisite.
* Stop and delete require a safe drain receipt from reachable connectors advertising
  `home-lifecycle`, and refuse reported work in flight. These safeguards protect existing work
  without adding a launch or pairing ceremony.

Account passkeys, launch step-up, machine-verified browser session assertions, explicit local
pairing and per-target signed mate-key approval predate the Gateway phases. They remain in
place. The existing ban on using a hosted machine's connector key as a client for another
machine also predates those phases: cloud linking needs a distinct approved Wheelhouse client
identity, rather than granting every hosted connector account-wide access.

The live launch check also exposed an updater failure before enrollment: its installed connector
directory retained private staging permissions after becoming root-owned. The captain service
could not load the connector. The updater now publishes a readable, traversable code directory;
first-boot provisioning also repairs that directory after the older updater in existing images
runs. Provisioning tokens and device keys retain their private permissions.

Browser-compatible v2 uses TLS on each leg and machine-verified owner passkeys, but the gateway
can read application traffic. Sealed v3 is available for installations with a trusted client;
it does not silently fall back when browser access is attempted. See [connector.md](connector.md)
and [protocol.md](protocol.md#11-protocol-v3-sealed-relay-and-optional-native-mtls).
