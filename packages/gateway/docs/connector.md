# Connecting a machine

The real connector is being built into Wheelhouse (`wheelhouse remote connect`, design.md). Until
it ships, the reference connector in this repo does the same job and speaks the same protocol.

## Pair your Mac

From your gateway source checkout on the Mac that runs Wheelhouse:

```sh
npm ci && npm run build
node dist/connector/cli.js pair --gateway https://gateway.example.net --name "MacBook Pro"
```

It prints a code like `WXVZ-2345` and a key fingerprint like `ABCD-EFGH-IJKL-MNOP`. Then:

1. Open `https://gateway.example.net/pair` yourself (there is no link to click), signed in.
2. Type the code from the terminal.
3. Pick the fingerprint the terminal shows (one of four; a wrong pick denies the pairing).
4. Approve with your passkey.

The terminal says it's paired and saves its key in `~/.config/whc-connector/` (mode 0600). It
also lists the passkeys it now trusts, with their fingerprints: the same ones the approval page and
your Account page show. From then on the connector serves only sessions one of those passkeys
signed, so **Open** asks for your passkey every time (protocol.md §6.6).

That directory holds one pairing. Pairing it again with the same gateway replaces its key as
before; pairing it with a different gateway is refused, naming both, so a test gateway never takes
over your real pairing by accident. To pair with another gateway as well, give it a directory of
its own (`WHC_CONNECTOR_DIR=~/.config/whc-test whc-connector pair --gateway …`). To replace the
pairing, pass `--replace`: the old `state.json` and keys are copied into `backup-<UTC time>/` in
that directory first.

## Keep it connected

```sh
node dist/connector/cli.js run                         # relays to Wheelhouse on 127.0.0.1:4310
node dist/connector/cli.js run --allow-port 5173       # also allow a preview on that port
```

Leave it running alongside `wheelhouse open`. On `https://gateway.example.net/machines` the Mac
shows as online; **Open** confirms with your passkey and opens its Wheelhouse in the browser.

The command defaults to protocol v2 so browser **Open** works for hosted and locally installed
Wheelhouse alike. It still checks each session against the owner's pinned passkeys. Application
traffic uses TLS through the gateway; the gateway can read that traffic. Installations with a
trusted E2E client can instead run `whc-connector run --sealed-relay` to require protocol v3.
That mode keeps application traffic encrypted through the gateway and refuses browser **Open**;
it is optional and is not required to launch or use a cloud Firstmate.

Previews are reachable at `https://<label>-p<port>.gateway.example.net/` for ports passed with
`--allow-port`. Wheelhouse doesn't rewrite its preview links for the cloud yet (that comes with the
Wheelhouse-side connector), so a preview iframe inside the relayed app still points at
`localhost`.

Other commands: `status` (shows the pairing, its fingerprint and the passkeys it trusts) and
`unpair` (revokes the machine on the gateway and deletes the key). Removing the machine on My
machines also stops the connector and deletes its key.

After you add or remove a passkey, My machines shows that the machine's trusted passkeys are out of
date. **Update trusted passkeys** has one it already trusts sign a request for the new list. The
connector then logs the passkeys it would trust instead, with their fingerprints, and changes
nothing until you approve it on this machine. Check those fingerprints against the passkey or
authenticator itself, or a device you trust, not against the Account page: the gateway serves that
page and chooses the list, so approving trusts whatever this machine shows, as pairing does.

```sh
node dist/connector/cli.js pins            # show the waiting change
node dist/connector/cli.js pins approve    # or: pins reject
```

The running connector applies the decision within a few seconds. An undecided change expires after
an hour. If none of the trusted passkeys can sign any more, pair the machine again.

Once the machine has a sealed origin of its own (protocol.md §12), the running connector also
watches Certificate Transparency for its names (§12.8): at start, then every 6 hours, it asks
SSLMate's Cert Spotter, or crt.sh when Cert Spotter fails, straight from this machine, never through
the gateway. A certificate for the machine's name, any name under it, or `*.m.<gateway host>` whose
key this machine didn't make is an alarm: someone holding it can read and change sessions on this
machine. The connector logs it on every search, and `status` shows it with its names, issuer,
serial, validity and a link, until you acknowledge it here. When no monitor has answered for 24
hours, `status` shows a warning instead.

```sh
node dist/connector/cli.js ct              # alarms and warnings
node dist/connector/cli.js ct ack ID       # stop showing one alarm (or: ct ack all)
```

## Reach your hosted machines over SSH

The same paired computer can reach your hosted machines over SSH through the gateway, as remote
second mates for a Firstmate here ([hosted.md](hosted.md), "SSH from your computer"):

```sh
node dist/connector/cli.js ssh-setup "Mate box" --write   # then approve this computer on Account with your passkey
ssh fy-mate-box true
node dist/connector/cli.js machines                       # your hosted machines; `machine start|stop NAME --wait`
```

`ssh-setup` offers this computer's SSH key (`~/.ssh/fy-mates`, made if missing), prints the page to
approve it on and the key's fingerprint to check there, waits for the machine to take the list your
passkey signed, saves the machine's SSH host keys in `~/.config/whc-connector/known_hosts` and adds
this to `~/.ssh/config` (it prints the block instead without `--write`):

```text
Host fy-mate-box
  HostName <machine id>
  User captain
  ProxyCommand "<node>" "<…/dist/connector/cli.js>" dial %h
  IdentityFile "~/.ssh/fy-mates"
  IdentitiesOnly yes
  UserKnownHostsFile "~/.config/whc-connector/known_hosts"
  HostKeyAlias fy-mate-box
  StrictHostKeyChecking yes
  ServerAliveInterval 15
  ControlMaster auto
  ControlPath ~/.ssh/fy-%C
  ControlPersist 10m
```

`ssh-setup` writes the host keys only once the machine's own device key's signature over them
checks; it trusts the device key the gateway names the first time and holds the machine to it after
(`machineKeys` in `state.json`), printing its fingerprint.

To take this computer off your machines from the computer itself, for instance if you think its
SSH key was copied, run `node dist/connector/cli.js ssh-key remove`: the machines that are up forget
it at once, the others when they wake. Approving it again takes `ssh-setup` and your passkey.

For Firstmate, add the alias as a remote second mate's `host:` in `data/secondmates.md`.
`whc-connector dial` exits 255 when it can't connect, as `ssh` does, so Firstmate reads it as
"unreachable, try again". It doesn't wake a stopped machine unless run with `--wake`.
