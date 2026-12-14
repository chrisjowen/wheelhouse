# Install Wheelhouse Gateway

The full gateway serves the web control plane, administrator tools, connectors, browser relay, teams
and optional EC2 machines. It uses your own domain, PostgreSQL database and a GitHub OAuth App, your
own OpenID Connect provider, or both.
Docket and EC2 each use credentials you supply if you enable that integration.

## Configure the origin and database

1. Choose a stable HTTPS origin such as `https://gateway.example.net`. Point this hostname and
   `*.gateway.example.net` at your HTTPS reverse proxy. Install a certificate covering both names.
   If you set `WHC_RELAY_DOMAIN`, point the wildcard for that domain at the proxy and cover it
   with a certificate too. Keep control and browser relay hosts same-site for the installed app.
2. Configure the proxy to send both hosts to one gateway instance. Preserve the original
   `Host`, including any explicit port, and support HTTP streaming and WebSocket upgrades.
   With `WHC_TRUST_PROXY=1`, allow access to the HTTP listener only from the proxy and have it set
   the final `X-Forwarded-For` entry to the actual client address.
3. Create a private PostgreSQL database and user. PostgreSQL 17 is the deployment baseline.
   The app runs schema migrations on startup, so its database user needs to own the schema.
   Protect database traffic as appropriate to your network. Plan for backups of both PostgreSQL
   and the deployment secrets, including the keys used to seal stored credentials.

Create a GitHub OAuth App under your account or organization. Set its homepage to the gateway
origin and its callback to `https://gateway.example.net/auth/github/callback`. Supply both
credentials, then issue sign-up invites to control registration. `WHC_SIGNUP` sets who may enroll
without one: `invite` (the self-hosted default), `allowlist` (the GitHub logins listed in
`WHC_GITHUB_ALLOW`, the default when that is set) or `open` (anyone with a verified GitHub email,
rate-limited; the managed default). Keep the origin stable after
enrollment. Passkeys are bound to the relying-party hostname and a new host requires enrollment.

### Sign-in methods

Each way of signing in is on when its settings are set, and any number can be on at once. To choose
exactly which, set `WHC_SIGNIN` to their names, separated by commas, such as
`WHC_SIGNIN=github,password,magic-link`. Only the methods it lists are on, and the settings of the
others are not read. A listed method whose settings are missing stays off and the gateway logs a
warning at startup, so a gateway still starts before its SMTP relay is set up. Unset, every method
whose settings are present is on (email and password with `WHC_PASSWORD_SIGNIN=1`), and the email
link is off.

The sign-in page offers each method that is on, GitHub first. Whichever way someone signs in,
`WHC_SIGNUP`, invites and `WHC_SIGNUP_DOMAINS` decide whether they get an account, and the account
still needs a passkey to approve what happens on a machine.

| Method (`WHC_SIGNIN` name) | What it needs | Redirect URI to register |
|---|---|---|
| GitHub (`github`) | `WHC_GITHUB_CLIENT_ID`, `WHC_GITHUB_CLIENT_SECRET` (above) | `https://gateway.example.net/auth/github/callback` |
| Google (`google`) | `WHC_GOOGLE_CLIENT_ID`, `WHC_GOOGLE_CLIENT_SECRET` ([Google](#google)) | `https://gateway.example.net/auth/google/callback` |
| Your OpenID Connect provider (`oidc`) | `WHC_OIDC_ISSUER`, `WHC_OIDC_CLIENT_ID` ([Single sign-on](#single-sign-on)); self-hosted only | `https://gateway.example.net/auth/oidc/callback` |
| Email and password (`password`) | A way to send mail ([Email and password](#email-and-password)); without `WHC_SIGNIN`, also `WHC_PASSWORD_SIGNIN=1` | none |
| Email link (`magic-link`) | A way to send mail ([Email link](#email-link)) | none |

With none of them on, the gateway starts but warns that nobody can sign in.

### Single sign-on

People can also sign in with your organization's OpenID Connect provider, beside GitHub or instead
of it. Register the gateway with the provider as a web application using the authorization code
flow. Set its redirect URI to `https://gateway.example.net/auth/oidc/callback` and allow the
`openid`, `email` and `profile` scopes. Then set:

| Setting | |
|---|---|
| `WHC_OIDC_ISSUER` | The issuer URL, exactly as the provider's ID tokens give it in `iss`, such as `https://login.example.net/realms/engineering`. The gateway reads `/.well-known/openid-configuration` under it. HTTPS is required, except plain HTTP on a loopback host for development. |
| `WHC_OIDC_CLIENT_ID` | The client ID the provider gave the gateway. |
| `WHC_OIDC_CLIENT_SECRET` | The client secret, for a confidential client. The gateway sends it with HTTP Basic, or in the form when the provider supports only that. Leave it unset for a public client: PKCE then protects the code. |
| `WHC_OIDC_NAME` | Optional. The button says "Sign in with" this name. The default is `SSO`. |

A person's account is tied to the provider's subject (`sub`), never to an email address, so a
renamed address keeps its account. The gateway keeps the email the provider reports only when the
provider also says `email_verified`. A company's Viewers and sign-up domains use those verified
emails. Restrict who may use the client in the provider itself as well. Single sign-on is not
available on the managed deployment.

Registration stays invite-only by default, as with GitHub. To let people at your company enroll
without an invite, set `WHC_SIGNUP_DOMAINS` to their email domains, separated by commas. For
example, `WHC_SIGNUP_DOMAINS=example.net` lets anyone whose verified email is `@example.net`
create an account with a passkey. The match is exact, so subdomains such as `dev.example.net` need
their own entry. The setting applies to GitHub sign-ins too, using the verified emails GitHub
reports. Accounts made this way are never administrators.

A single sign-on account that launches a hosted machine on AWS still needs a GitHub account for
the machine's `gh` and git. Launching asks for GitHub once and links it to the signed-in account.
Configure the GitHub OAuth App as well if your users will launch hosted machines. The same goes for
accounts that sign in with Google or with an email and password.

### Google

In the Google Cloud console, under **Google Auth Platform**, configure the consent screen, then
create an OAuth client of type **Web application**. Add
`https://gateway.example.net/auth/google/callback` as an authorized redirect URI. Then set:

| Setting | |
|---|---|
| `WHC_GOOGLE_CLIENT_ID` | The client ID, ending in `.apps.googleusercontent.com`. |
| `WHC_GOOGLE_CLIENT_SECRET` | The client secret. Keep it with the gateway's other secrets. |

The gateway asks Google for `openid email profile` and nothing else. It works the same way as
single sign-on: the account is tied to Google's subject, and Google's email counts only when Google
says it is verified. With an external consent screen in testing mode, only the test users you list
there can sign in. An account has one OpenID Connect identity, so a person who signs in with Google
can't also link your own provider. Google sign-in works on the managed deployment too. Don't set
`WHC_OIDC_ISSUER` to Google's issuer; use these settings instead.

### Email and password

`WHC_PASSWORD_SIGNIN=1`, or `password` in `WHC_SIGNIN`, lets people sign in with an email address and a password. Anyone can
register an address at `/auth/password/new`. The gateway mails a link to confirm the address, and
the link asks for the password again before it confirms anything. Forgot your password mails a link
to choose a new one, which signs that account out everywhere. Only a salted scrypt hash of each
password is stored. Sign-in tries and mailed links are rate-limited per client address and per email.

A confirmed address is a verified email, like GitHub's or Google's, so `WHC_SIGNUP=open` makes an
account for it and `WHC_SIGNUP_DOMAINS` matches it. With `WHC_SIGNUP=invite`, a person registers
and confirms their address, then opens the invite link to make the account. Registering is open in
every mode, since an invite needs an identity to make the account for. The rate limits stop it
from being used to flood inboxes.

Email sign-in needs a way to send mail:

| Setting | |
|---|---|
| `WHC_SMTP_HOST` | The SMTP relay, such as `email-smtp.us-east-1.amazonaws.com`. |
| `WHC_SMTP_PORT` | Optional. The default is `587`, with STARTTLS required. `465` uses TLS from the start. |
| `WHC_SMTP_TLS` | Optional. `1` forces TLS from the start and `0` forces STARTTLS, whatever the port. |
| `WHC_SMTP_USER`, `WHC_SMTP_PASSWORD` | The relay's credentials. Set both or neither. |
| `WHC_MAIL_FROM` | The sender, such as `Wheelhouse Gateway <no-reply@example.net>`. The relay must be allowed to send as it. |

Allow outbound traffic from the gateway to the relay's port, since many network policies allow only
HTTPS. For a local preview only (`http://localhost`), `WHC_MAIL=log` prints each message instead of
sending it, and `/dev/mail` shows what would have been sent. It is refused on any other origin,
because the messages hold sign-in links.

### Email link

`magic-link` in `WHC_SIGNIN` lets people sign in by entering their email address and opening the
link the gateway mails to it. The link works once, for 15 minutes, and asking for a new one stops
the last one working. Opening it shows a button that signs in, so a mail scanner that fetches the
link doesn't use it up. Links are rate-limited per client address and per email, sharing their
limits with email and password sign-in.

An address signed in this way is a verified email, as with email and password, and it is the same
identity: with both on, someone can sign in with either, and choose a password later from Forgot
your password. Signing in with a link drops any password set for the address before it was
confirmed, since whoever chose it may not own the address. It needs the same mail settings as
[Email and password](#email-and-password).

Someone already signed in as another account who opens a link, or signs in with an email and
password, is asked whether to switch to that email or add it to the account they're in. Switching
signs them out, then signs the email in or makes its account as any sign-in would. Adding asks for
their passkey, and is offered only while no account has the email and theirs has none. Nothing is
used up until they choose, and the choice is audited.

### Passkeys

`WHC_PASSKEYS` says whether what confirms a machine action needs a passkey. `required`, the default
(also when it is unset), keeps it as [design.md](design.md) describes: approving a pairing, opening a
machine, making a pairing key, launching a machine, a fleet hand-off and the rest each need a passkey
from the last 15 minutes, and every account makes one.

`optional` lets signing in within the last 15 minutes, with any way of signing in, confirm them too,
and lets an account be made from an invite or the sign-up rules without a passkey. Past that, the
gateway asks the person to sign in again (which signs them out first, then returns them to the
page). A person with a passkey still uses it, and pairing with one still pins it, so that machine
checks every session itself. A machine paired by someone without one pins nothing and checks no
sessions itself (protocol version 1's behaviour). A hosted machine and a second mate's launch still
need a passkey, since the machine checks its owner's passkey itself.

It is weaker: a stolen sign-in session can then approve computers and open remote access. The gateway
logs a startup warning saying so, and **Account** and **Admin** show it. Keep it `required` on a
gateway other people reach; Fleetyard runs with it `required`.

## Install with Docker Compose

Use Docker Compose 2.30 or later. From the checkout, create a directory outside the source for the
database password and gateway environment. Run these commands in the shell you will use for Compose.

```sh
umask 077
install_dir="$HOME/.config/wheelhouse-gateway"
install -d -m 700 "$install_dir"
openssl rand -hex 32 > "$install_dir/postgres-password"
cp deploy/gateway.env.example "$install_dir/gateway.env"
export WHC_GATEWAY_ENV_FILE="$install_dir/gateway.env"
export WHC_POSTGRES_PASSWORD_FILE="$install_dir/postgres-password"
```

Run the password generation once for a fresh database. Edit `gateway.env` with the public HTTPS
origin, OAuth App settings and the generated password in the database URL. Compose reads this file
as raw `KEY=value` lines. Keep the files readable only by the operator and limit access to the
Docker daemon. The PostgreSQL container reads its password from the mounted file during database
initialization. To rotate a password on an existing volume, change the database role password and
update both files before recreating the gateway container.

```sh
docker compose up -d --build --wait
curl -fsS https://gateway.example.net/healthz
```

Compose builds the gateway, starts PostgreSQL 17 on a private network and stores the database in
the `postgres_data` named volume. The gateway runs migrations and listens on host loopback port 3000.
Set `WHC_GATEWAY_PORT` before running Compose to select another port. Keep one gateway replica so
connector and relay sessions share one process.

### HTTPS and WSS

For example, add the following NGINX configuration on the Docker host. Use a certificate covering
the gateway and its wildcard. A public wildcard certificate normally requires DNS validation.
The `map` belongs in the NGINX `http` context.

```nginx
map $http_upgrade $wheelhouse_connection {
    default upgrade;
    ''      close;
}

server {
    listen 443 ssl;
    server_name gateway.example.net *.gateway.example.net;
    ssl_certificate /path/to/fullchain.pem;
    ssl_certificate_key /path/to/privkey.pem;
    access_log off;
    error_log /var/log/nginx/wheelhouse-error.log crit;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Host $http_host;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection $wheelhouse_connection;
        proxy_buffering off;
        proxy_buffer_size 32k;
        proxy_buffers 8 32k;
        proxy_request_buffering off;
        proxy_read_timeout 3600s;
        client_max_body_size 45m;
    }
}
```

Use the same WebSocket and streaming settings with another proxy. Allow room for Wheelhouse's
asset preload headers. Keep proxy logs private and exclude invite URLs, OAuth callbacks and relay
entry tickets from access logs. For a private CA, install its root certificate in the browsers and
connector environments that use the gateway.

### Bootstrap the first admin and pair a machine

From the trusted Docker host, generate a single-use, 72-hour invite bound to your GitHub login.
Keep the link out of shared logs and open it in your browser. Sign in as that GitHub account and
register a passkey. Use **Admin** to invite other people or revoke unused invites. With single
sign-on only, leave out `--github-login` and sign in with your provider when you open the link.

```sh
docker compose exec gateway node dist/cli.js invite --admin --github-login YOUR_GITHUB_LOGIN
```

Start the [reference connector](connector.md) beside your Wheelhouse with
`--gateway https://gateway.example.net`. In **Pair a machine** (`/pair`), enter the pairing code,
compare the fingerprint and approve with your passkey. Open the machine from **Machines** and
check that its page and interactive WebSockets work through the wildcard host.

### Upgrade and restore

Use the same Compose project name and PostgreSQL volume for upgrades. Save your current image tag,
the database dump and the exact deployment configuration before changing releases. Shut down the
gateway and pause Docket writes while taking coordinated backups if the teams integration is in use.
Keep dumps and secrets in protected storage.

```sh
umask 077
docker compose stop gateway
docker compose exec -T postgres pg_dump -U gateway -d gateway -Fc > "$install_dir/gateway.dump"
# Check out the reviewed release, then build and recreate the gateway.
docker compose up -d --build --wait
curl -fsS https://gateway.example.net/healthz
```

For a rollback or recovery drill, use a fresh Compose project and volume with the matching gateway
revision and recovered settings. Start only PostgreSQL, restore into its empty database, then start
the gateway. Give the drill its own loopback port and keep the original public hostname for existing
passkeys and connector settings when testing a cutover.

```sh
export WHC_GATEWAY_PORT=3001
docker compose -p wheelhouse-restore up -d --wait postgres
docker compose -p wheelhouse-restore exec -T postgres \
  pg_restore --exit-on-error --single-transaction -U gateway -d gateway < "$install_dir/gateway.dump"
docker compose -p wheelhouse-restore up -d --build --wait
```

Check that users, paired machines and teams appear after restore. Point the test reverse proxy at
the restored gateway and reconnect a connector. Keep PostgreSQL on major version 17 for these
commands. A PostgreSQL major upgrade needs its own migration or dump and restore into a new volume.

## Install with Helm

The chart in `deploy/helm/wheelhouse-gateway` runs the same gateway on Kubernetes 1.27 or later and
reads the same `gateway.env` as the Compose install. It runs one gateway replica, a PostgreSQL 17
StatefulSet unless you supply your own database, and optional ingress, native mTLS and machine
origins. Create the
two files as in [Install with Docker Compose](#install-with-docker-compose), then store them in
Secrets. The password must stay URL-safe, as the hex password above is.

```sh
kubectl create namespace wheelhouse
kubectl -n wheelhouse create secret generic wheelhouse-gateway-env --from-env-file="$install_dir/gateway.env"
kubectl -n wheelhouse create secret generic wheelhouse-gateway-postgres \
  --from-literal=postgres-password="$(cat "$install_dir/postgres-password")"
```

With the bundled database the chart sets `DATABASE_URL` itself, so the value in `gateway.env` is
ignored. To use an existing PostgreSQL, set `postgresql.enabled=false` and keep its URL in
`gateway.env`. Install a release image by digest and route your gateway host and its wildcard to it.

```sh
helm upgrade --install gateway deploy/helm/wheelhouse-gateway --namespace wheelhouse --wait \
  --set image.repository=REGISTRY/wheelhouse-gateway --set image.digest=sha256:RELEASE_DIGEST \
  --set gateway.existingSecret=wheelhouse-gateway-env \
  --set postgresql.auth.existingSecret=wheelhouse-gateway-postgres \
  --set ingress.enabled=true --set ingress.className=nginx --set ingress.host=gateway.example.net \
  --set ingress.tls.secretName=gateway-example-net-tls
helm test gateway --namespace wheelhouse
kubectl -n wheelhouse exec deployment/gateway-wheelhouse-gateway -- \
  node dist/cli.js invite --admin --github-login YOUR_GITHUB_LOGIN
```

The ingress routes `ingress.host` and `*.relayDomain`, which defaults to the host. Keep both in step
with `WHC_PUBLIC_URL` and `WHC_RELAY_DOMAIN`, and give the proxy the WebSocket, streaming and
timeout settings listed in the chart's `values.yaml`. Set `WHC_TRUST_PROXY=1` only when the
gateway is reachable through the ingress controller alone. Restart the deployment after changing a
Secret. To upgrade, run the same `helm upgrade` with the new digest after taking a `pg_dump` from the
PostgreSQL pod. The database's PersistentVolumeClaim outlives `helm uninstall`; delete it yourself
when you mean to remove the data.

`gateway.extraEnv`, `gateway.extraVolumes` and `gateway.extraVolumeMounts` supply files such as a
private CA bundle for `NODE_EXTRA_CA_CERTS` or `WHC_HOSTED_IDENTITY_CERT_FILE`. For EC2
provisioning, annotate `serviceAccount` for your cluster's workload identity rather than storing
AWS keys in the Secret.

## Native mTLS

The optional native mTLS listener ([protocol](protocol.md#115-optional-mtls-for-native-clientsconnectors))
serves enrolled native clients on a separate port, 3443 by default. The image includes OpenSSL for
the gateway's certificate authority. Create the authority on a trusted machine with the release image,
record the printed root fingerprint, and keep `root.key` offline.

```sh
install -d -m 700 "$install_dir/ca-init"
docker run --rm -u "$(id -u)" -v "$install_dir/ca-init:/work" REGISTRY/wheelhouse-gateway@sha256:RELEASE_DIGEST \
  node dist/gateway/cli.js start --init-ca --ca-dir /work/ca
```

The listener also needs a server certificate and key for the hostname native clients use. Clients
must reach the gateway directly or through TCP passthrough so it sees their certificates.

With Helm, store the authority without its root key and the server certificate in Secrets, then
enable the listener. The chart copies the authority to a PersistentVolumeClaim, which also keeps the
issued-certificate records, and exposes it through a separate LoadBalancer Service.

```sh
kubectl -n wheelhouse create secret generic wheelhouse-gateway-mtls-ca \
  --from-file="$install_dir/ca-init/ca/root.crt" --from-file="$install_dir/ca-init/ca/intermediate.crt" \
  --from-file="$install_dir/ca-init/ca/intermediate.key"
kubectl -n wheelhouse create secret tls wheelhouse-gateway-native-tls --cert=native-fullchain.pem --key=native-key.pem
helm upgrade gateway deploy/helm/wheelhouse-gateway --namespace wheelhouse --reuse-values --wait \
  --set nativeMtls.enabled=true --set nativeMtls.caSecret=wheelhouse-gateway-mtls-ca \
  --set nativeMtls.serverTlsSecret=wheelhouse-gateway-native-tls
```

With Compose, move `root.key` out of the directory to offline storage, give the remaining directory
to uid 1000, and add `compose.mtls.yaml`. Give uid 1000 read access to the server key as well.

```sh
sudo chown -R 1000:1000 "$install_dir/ca-init/ca"
export WHC_MTLS_CA_DIR="$install_dir/ca-init/ca"
export WHC_NATIVE_TLS_CERT_FILE=/path/to/native-fullchain.pem WHC_NATIVE_TLS_KEY_FILE=/path/to/native-key.pem
docker compose -f compose.yaml -f compose.mtls.yaml up -d --wait
```

Outside these installs, set `WHC_NATIVE_MTLS_CA_DIR`, `WHC_NATIVE_MTLS_CERT_FILE` and
`WHC_NATIVE_MTLS_KEY_FILE`, plus optional `WHC_NATIVE_MTLS_PORT` and `WHC_NATIVE_MTLS_HOST`.
The gateway refuses to start with only some of them.

## Machine origin certificates

A machine with a sealed origin ([protocol](protocol.md#12-machine-terminated-origins-feature-sealed-origin))
is the TLS endpoint for `<label>.m.<gateway host>`. The machine makes the key, and the gateway gets
the certificate from a public CA with ACME DNS-01, so it needs to write TXT records in the zone that
holds `m.<gateway host>`. The gateway takes the `sealed-origin` feature only when these settings are
present, and refuses to start with only some of them:

| Setting | Value |
| --- | --- |
| `WHC_ACME_DIRECTORY` | The CA's ACME directory, e.g. `https://acme-v02.api.letsencrypt.org/directory` |
| `WHC_ACME_ACCOUNT_KEY_FILE` | The ACME account key (ECDSA P-256, PEM). The gateway creates it with mode 0600 if it is missing. Keep it across restarts |
| `WHC_ROUTE53_ZONE_ID` | The Route 53 hosted zone for `m.<gateway host>` |
| `WHC_ACME_CONTACT` | Optional account contact, e.g. `mailto:ops@example.net` |

The gateway uses the AWS SDK's credential chain for Route 53. Give it only these rights, limited to
the machines' challenge records:

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": "route53:ChangeResourceRecordSets",
      "Resource": "arn:aws:route53:::hostedzone/ZONE_ID",
      "Condition": {
        "ForAllValues:StringLike": { "route53:ChangeResourceRecordSetsNormalizedRecordNames": ["_acme-challenge.*.m.gateway.example.net"] },
        "ForAllValues:StringEquals": { "route53:ChangeResourceRecordSetsRecordTypes": ["TXT"] }
      }
    },
    { "Effect": "Allow", "Action": "route53:GetChange", "Resource": "arn:aws:route53:::change/*" }
  ]
}
```

Never give the gateway a certificate that covers a name under `m.<gateway host>`, such as
`*.m.<gateway host>`: browsers would then send machine traffic over a connection the gateway
terminates. Each device may ask for 5 certificates a week. Ask your CA for a higher rate limit
before you have many machines.

## Machine origins

With the certificate settings above, the gateway also runs a TLS listener for machines' own names,
`<label>.m.<gateway host>` and `p<port>.<label>.m.<gateway host>`
([protocol](protocol.md#123-the-tls-byte-stream)). It reads only the server name from each
connection and passes the TLS through to the machine, unopened; it holds no key for these names.
**Open** on a machine with a sealed origin then sends the browser to that machine's own address,
where the machine signs the user in with their passkey. The gateway asks for no passkey of its own
and opens no relay session to it. Users need the `remotes.sealed` entitlement.

| Setting | Value |
| --- | --- |
| `WHC_SEALED_ORIGIN_PORT` | The listener's port, 8443 by default. It must differ from `PORT` and the native mTLS port |
| `WHC_SEALED_ORIGIN_HOST` | The listener's address, 0.0.0.0 by default |
| `WHC_SEALED_ORIGIN_PUBLIC_PORT` | The port browsers reach machine names on, 443 by default |
| `WHC_SEALED_ORIGIN_PROXY_PROTOCOL` | `1` when the passthrough in front sends a PROXY protocol header (version 1 or 2). The listener then closes any connection without one |

Browsers reach these names on port 443, so the proxy in front must route by server name: machine
names to the listener as a TCP passthrough, and everything else to the gateway's HTTPS proxy as
before. Turn on the PROXY protocol on that passthrough. Without it, every browser looks like the
proxy to the per-IP limits and to the machines' own sign-in limits. Point a wildcard DNS record for
`*.m.gateway.example.net` at the proxy. While a certificate is being issued, its challenge record
briefly hides that machine's names from the wildcard. Renewals start well before expiry, so this is
rarely noticed.

Create the ACME account key yourself for these installs, and keep it:

```sh
umask 077
openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:P-256 -out "$install_dir/acme-account.key"
```

With Helm, store the key in a Secret and turn the feature on. Put `WHC_ACME_DIRECTORY` and
`WHC_ROUTE53_ZONE_ID` in the gateway Secret, and give the service account the Route 53 rights above
through your cluster's workload identity.

```sh
kubectl -n wheelhouse create secret generic wheelhouse-gateway-acme --from-file=account.key="$install_dir/acme-account.key"
helm upgrade gateway deploy/helm/wheelhouse-gateway --namespace wheelhouse --reuse-values --wait \
  --set sealedOrigin.enabled=true --set sealedOrigin.acmeAccountKeySecret=wheelhouse-gateway-acme
```

The chart adds the listener to the gateway Service as port `origin`. For Traefik v3 it also adds an
IngressRouteTCP on the `websecure` entry point that passes machine names through with a PROXY
protocol version 2 header. It uses `ingress.host`, or `sealedOrigin.ingressRouteTCP.host`. With
another proxy, set `sealedOrigin.ingressRouteTCP.enabled=false` and route the names to the `origin`
port yourself.

With Compose, give uid 1000 read access to the key and add `compose.sealed.yaml`, which publishes the
listener on host loopback port 8443 with the PROXY protocol on:

```sh
sudo chown 1000 "$install_dir/acme-account.key"
export WHC_ACME_KEY_FILE="$install_dir/acme-account.key"
docker compose -f compose.yaml -f compose.sealed.yaml up -d --wait
```

With NGINX, move the HTTPS `server` from [HTTPS and WSS](#https-and-wss) off port 443 and onto
loopback behind a `stream` block that routes by server name. The `stream` block belongs at the top
level of `nginx.conf` and needs the `ssl_preread` module. Every connection then arrives with a PROXY
protocol header, so the HTTPS server takes the browser's address from it:

```nginx
stream {
    map $ssl_preread_server_name $wheelhouse_upstream {
        ~^(p[1-9][0-9]{0,4}\.)?[a-z2-7]{20}\.m\.gateway\.example\.net$ 127.0.0.1:8443;
        default 127.0.0.1:8444;
    }
    server {
        listen 443;
        ssl_preread on;
        proxy_protocol on;
        proxy_pass $wheelhouse_upstream;
    }
}
```

In the HTTPS `server`, use `listen 127.0.0.1:8444 ssl proxy_protocol;` and
`proxy_set_header X-Forwarded-For $proxy_protocol_addr;`. Its certificate still covers only the
gateway and its one-level wildcard, never the machine names.

## Hold areas back as coming soon

`WHC_COMING_SOON` names parts of the control plane to show as coming soon to everyone but the
gateway's admins, separated by commas or spaces: `teams` (teams, with their knowledge, dev portal,
reviews and chat, and fleets with joining one, which are made of teams), `events` and `billing`.
Their pages then say what each will be and do nothing else, the menu marks them *Soon*, and a form
posted to one is refused. Unset, none are held back.

## Fleetyard v1's console

`WHC_CONSOLE=v1` gives the control plane Fleetyard v1's console ([design.md](design.md), "Fleetyard
v1"): Account, Fleets and Admin, with Admin's feature switches, and every other page sent to Account.
Unset (or `classic`), the console is as it was. The signed APIs and the relay are the same either
way; v1's `/pair` makes a one-time pairing key instead of taking a typed code (design.md, protocol.md
§3.7), though it still takes a code from a Wheelhouse from before.

## Take in events

A gateway takes events in on a capture host of its own ([events.md](events.md)). Set both of these
to switch it on. Without them, the gateway offers no events, and the Events pages aren't there.

| Setting | Value |
| --- | --- |
| `WHC_HOOKS_HOST` | The capture host's name, such as `hooks.gateway.example.net`. It must differ from the `WHC_PUBLIC_URL` host. |
| `WHC_HOOKS_SEAL_KEY` | At least 32 random characters, such as `openssl rand -hex 32`. Keep it with the gateway's other secrets. |

The gateway seals each event source's secret with a key derived from `WHC_HOOKS_SEAL_KEY`. If the
key changes, every source's secret stops opening, and each source must be rotated. The gateway
never prints the key.

Point the capture host's DNS name at the gateway, and give it a TLS certificate, as you did for the
`WHC_PUBLIC_URL` host. Then route that host's traffic to the gateway unchanged, keeping its `Host`
header. The gateway answers the capture host only with JSON, never sets a cookie on it, and refuses
WebSocket upgrades there. Keep request bodies up to 1 MiB on that route.

## Source code link

The gateway is licensed under FSL-1.1-MIT, like the rest of Wheelhouse. Every page links to `/source`, which redirects to
`WHC_SOURCE_URL`. Release images set it to the exact commit they were built from. If you build from
a checkout or change the code, set `WHC_SOURCE_URL` in `gateway.env` to where your users can get
that exact source. The gateway warns at startup while it is unset.

## Run with an existing PostgreSQL service

Put deployment settings in your service manager or a restricted environment file outside the
source checkout. The example below shows the required keys and where the values come from.

```dotenv
WHC_DEPLOYMENT_MODE=self-hosted
WHC_PUBLIC_URL=https://gateway.example.net
WHC_BRAND_NAME=Example Gateway
WHC_TRUST_PROXY=1
DATABASE_URL=postgresql://gateway:REPLACE_DB_PASSWORD@postgres.example.net:5432/gateway
WHC_GITHUB_CLIENT_ID=REPLACE_OAUTH_CLIENT_ID
WHC_GITHUB_CLIENT_SECRET=REPLACE_OAUTH_CLIENT_SECRET
```

Set `PORT` to change the internal HTTP port from 3000. The gateway derives its relay domain from the
public hostname unless you specify `WHC_RELAY_DOMAIN` and derives the relying-party ID from
`WHC_PUBLIC_URL`. `WHC_BRAND_NAME` changes the visible name and passkey display name. If you use
a compatible GitHub Enterprise installation, `WHC_GITHUB_URL` and `WHC_GITHUB_API` select its web
and API origins. Configure the callback on that installation.

Build the image from the source checkout and start it with the environment file.

```sh
docker build -t wheelhouse-gateway:local .
docker run -d --name wheelhouse-gateway --restart unless-stopped \
  --env-file /path/to/gateway.env -p 127.0.0.1:3000:3000 wheelhouse-gateway:local
curl -fsS https://gateway.example.net/healthz
docker exec wheelhouse-gateway node dist/cli.js invite --admin --github-login YOUR_GITHUB_LOGIN
```

The database address must be reachable from the gateway container. Use the published loopback port
for a host-local proxy, or put the gateway on the proxy's private container network and omit the
published port. Run one gateway instance to keep connector and relay state together.

Share the single-use admin invite privately. Open it and sign in with GitHub, then enroll a passkey.
Use **Admin** to issue ordinary user invites. If someone loses their passkeys, run
`docker exec wheelhouse-gateway node dist/cli.js recovery 'Display Name'` and share the recovery
link with the verified account owner. Use `node dist/cli.js users` in the container to find the
display name.

On a machine with Wheelhouse, use the [reference connector](connector.md) with
`--gateway https://gateway.example.net`. Approve it at `/pair`, then open it from **Machines**.
The machine connects out over HTTPS/WSS. Use the actual origin in place of the example everywhere.

For a source installation, build with Node 22 or newer using `npm ci` and `npm run build`. Run
`node dist/main.js` under a service manager with the same settings and `NODE_ENV=production`.
Use the image for the packaged connector upgrade artifact served to EC2 guests. See the repository
README for the local PGlite development command.

## Connect Docket for teams

1. Deploy the [open-source Docket multi-tenant server](https://github.com/chrisjowen/docket/blob/main/docs/deploy.md#multi-tenant-installs)
   with `docket serve` and a server configuration containing `mode: multi-tenant`. Its org admin
   API provisions one Docket per Wheelhouse team. Use Docket’s bundled evaluation profile for a
   drill, and follow its production store and TLS instructions for a durable installation. Enable its
   worker and search stores for portal search.
2. Give Docket an HTTPS origin reachable from the gateway container, such as
   `https://docket.example.net`. For a private CA, mount the trust bundle in the gateway container
   and set `NODE_EXTRA_CA_CERTS` to its in-container path. Check Docket's `/readyz` before continuing.
3. Sign in to Docket and create a dedicated account with a slug such as `wheelhouse`. On the
   Docket Docker host, mint an org key using the operator tool shipped with the multi-tenant image.
   Use the Docket request role’s `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, and
   `PGSSLROOTCERT` settings from a protected operator environment file. Run it on a network that
   can reach the request database.

   ```sh
   umask 077
   docker run --rm --network YOUR_DOCKET_NETWORK --env-file /path/to/docket-operator.env \
     --entrypoint /nodejs/bin/node YOUR_DOCKET_IMAGE \
     /opt/docket/platform/node_modules/@docket/server-worker/dist/master-keys.js \
     mint wheelhouse --by YOUR_OPERATOR_NAME > "$install_dir/docket-org-key"
   ```

   Mount the PostgreSQL CA bundle in the operator container if the request database uses a private
   CA. Docket’s single-tenant workspace tokens are for existing workspaces. Use the org key for
   provisioning.
4. Set `WHC_DOCKET_URL` to the Docket origin, `WHC_DOCKET_ORG=wheelhouse` to match the account
   slug and `WHC_DOCKET_MASTER_KEY` to the minted key in `gateway.env`. Apply the configuration with
   `docker compose up -d --wait`. In **Teams**, make a team, verify the Docket becomes ready and
   open its dev portal. A Docket created this way gets its own read-only key for the portal.
   For an existing team, open **Members** and use **Try again** to provision its Docket.

With Docket omitted, teams work without the Docket-backed portal. See [Teams](teams.md).

The current release derives encryption keys for stored GitHub machine tokens and Docket team
read keys from `WHC_GITHUB_CLIENT_SECRET` and `WHC_DOCKET_MASTER_KEY`, respectively. Back up those
secrets alongside the gateway database and back up the Docket deployment and its encryption key
as well. After replacing the OAuth client secret, users need to
authorize GitHub on their hosted machines again. Plan Docket key rotation with a database backup
and a way to reissue team read keys before retiring the old key.

## Enable EC2 provisioning

Use a dedicated AWS identity that can assume your EC2 provisioner role. Run the
[portable image recipe](hosted.md#building-the-image) in your AWS account, or supply a compatible
operator-built image. Configure these values before starting the gateway:

| Setting | Value |
| --- | --- |
| `WHC_PROVISIONER` | `aws` |
| `WHC_HOSTED_ROLE_ARN` | Full ARN of your provisioner role, including its path if it has one |
| `WHC_HOSTED_IMAGE` | AMI ID accessible to the role in the selected AWS region |
| `WHC_HOSTED_REGION` | AWS region for all instances, default `us-east-1` |
| `WHC_HOSTED_SUBNET` | Guest subnet with outbound access to the gateway |
| `WHC_HOSTED_SECURITY_GROUP` | Group in that subnet's VPC, tagged `wh-managed=true`, with no inbound rules |
| `WHC_HOSTED_IDENTITY_CERT_FILE` | Mounted public AWS RSA certificate for automatic guest verification outside `us-east-1` |
| `WHC_HOSTED_PROFILE` | Optional local AWS profile for the caller. Unset uses the SDK credential chain |
| `WHC_HOSTED_SSH_KEY` | Optional EC2 key-pair name for debugging. Unset creates guests without one |
| `WHC_HOSTED_MAX_MACHINES` | Optional ceiling on machines running at once across every fleet. Unset is no limit ([hosted.md](hosted.md#gateway-limits)) |
| `WHC_HOSTED_MONTHLY_BUDGET` | Optional ceiling in US dollars on this month's machine cost across every fleet. Unset is no limit |

When configuring a different pinned Wheelhouse release, set `WHC_WHEELHOUSE_VERSION` and
`WHC_WHEELHOUSE_INTEGRITY` together. The latter is the npm release's `sha512-…` integrity value.
Optional `WHC_WHEELHOUSE_REGISTRY` and `WHC_WHEELHOUSE_PACKAGE` select the registry and package
also pinned in the guest image. The guest fetches the archive from that HTTPS registry and verifies
the digest before installation. Users supply any GitHub and agent accounts they choose to use.

Self-hosted users can provision against the AWS account you configure, subject to your fleet policy.
To operate with paired machines, omit `WHC_PROVISIONER`. The separate
[headless Gateway](gateway-contracts.md) uses JSON configuration and has its own local, GCloud and
Kubernetes target adapters.
