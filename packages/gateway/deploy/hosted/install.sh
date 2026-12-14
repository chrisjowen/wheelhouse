#!/bin/bash
# Builds the golden image for hosted machines, on a fresh Ubuntu 24.04 (amd64) VM, as root.
# build-image.sh copies this file, the two units and /tmp/whc-connector.tgz (this repo's built
# connector) to the VM, and /tmp/wheelhouse.tgz when it was given a Wheelhouse package, and runs it.
# The result:
#   - Node 22, tmux, git, gh, Wheelhouse and the agents its setup offers: Claude Code, Codex and Pi
#     (none signed in: the user does that in Wheelhouse's setup); WHC_IMAGE_CLAUDE_CODE=0 leaves
#     Claude Code out. Which one Firstmate runs in is the machine's setup answers' choice.
#   - every tool Firstmate's own bootstrap check asks for (fm-bootstrap.sh: treehouse, no-mistakes,
#     gh-axi, chrome-devtools-axi with Google Chrome, tasks-axi, quota-axi, lavish-axi), so the setup's
#     Tools step is all ticks; signing in to gh is the customer's
#   - user `captain` with a Firstmate checkout at ~/firstmate (state/ made, as the setup wizard does).
#     It is the customer's machine: captain has passwordless sudo and normal outbound internet, and
#     its npm installs go to its own ~/.npm-global, so Wheelhouse's one-click installs work too
#   - Claude Code trusts the Firstmate home and the setup's sign-in folder, so signing in asks once
#   - wheelhouse.service enabled; whc-connector.service installed but off until user data turns it on
#   - EC2 hibernation ready: Canonical's ec2-hibinit-agent, which on each machine's first boot makes
#     the swap file hibernation writes its memory to (docs/hosted.md, "Stopping when idle")
# It prints WHC_IMAGE_READY at the end, after checking that Wheelhouse serves its UI.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
WHEELHOUSE_VERSION="${1:?Wheelhouse version is required}"
WHEELHOUSE_PACKAGE_NAME="${2:?Wheelhouse package name is required}"
WHEELHOUSE_REGISTRY="${3:?Wheelhouse registry is required}"
FIRSTMATE_REPOSITORY="${4:?Firstmate repository is required}"
FIRSTMATE_REF="${5:?Firstmate tag or branch is required}"
WHC_IMAGE_CLAUDE_CODE="${6:-1}"
step() { echo "== $(date -u +%T) $*"; }

step packages
apt-get update -qq
apt-get install -y -qq --no-install-recommends tmux git curl ca-certificates python3 jq unattended-upgrades gnupg build-essential ec2-hibinit-agent >/dev/null
curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg -o /usr/share/keyrings/githubcli-archive-keyring.gpg
echo "deb [arch=$(dpkg --print-architecture) signed-by=/usr/share/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" \
	> /etc/apt/sources.list.d/github-cli.list
curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null
# Google Chrome: the browser chrome-devtools-axi drives.
curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor --yes -o /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
	> /etc/apt/sources.list.d/google-chrome.list
apt-get update -qq
apt-get install -y -qq nodejs gh google-chrome-stable >/dev/null

# The agents Wheelhouse's setup offers, and the axi tools Firstmate's bootstrap check wants.
AXI=(gh-axi chrome-devtools-axi tasks-axi quota-axi lavish-axi)
CLIS=(@openai/codex @earendil-works/pi-coding-agent "${AXI[@]}")
AGENTS=(codex pi)
if [ "$WHC_IMAGE_CLAUDE_CODE" = 1 ]; then CLIS+=(@anthropic-ai/claude-code); AGENTS+=(claude); fi
step "npm: ${CLIS[*]}"
npm install -g --no-fund --no-audit "${CLIS[@]}" >/dev/null

step captain
id captain >/dev/null 2>&1 || useradd -m -s /bin/bash captain
# The customer's own machine: they may install anything, as root too.
echo 'captain ALL=(ALL) NOPASSWD:ALL' >/etc/sudoers.d/90-captain
chmod 0440 /etc/sudoers.d/90-captain
visudo -cf /etc/sudoers.d/90-captain >/dev/null
# Its own npm global folder (Wheelhouse installs there without sudo) and tool folders, first on PATH
# for its shells; wheelhouse.service sets the same PATH.
CAPTAIN_PATH=/home/captain/.local/bin:/home/captain/.npm-global/bin:/home/captain/.no-mistakes/bin
runuser -u captain -- mkdir -p /home/captain/.local/bin /home/captain/.npm-global
runuser -u captain -- npm config set prefix /home/captain/.npm-global
# shellcheck disable=SC2016 # $PATH is expanded by captain's shell, not here
printf '\n# Wheelhouse Cloud: tools installed for this user.\nexport PATH="%s:$PATH"\n' "$CAPTAIN_PATH" >>/home/captain/.profile
# shellcheck disable=SC2016
printf '\n# Wheelhouse Cloud: tools installed for this user.\nexport PATH="%s:$PATH"\n' "$CAPTAIN_PATH" >>/home/captain/.bashrc
# From captain's home: the build runs from a folder captain can't read, which some installers stat.
as_captain() { (cd /home/captain && runuser -u captain -- env HOME=/home/captain PATH="$CAPTAIN_PATH:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin" bash -c "$1"); }

# Wheelhouse in captain's own npm folder, its only copy, so an `npm i -g` upgrade on the machine is
# what wheelhouse.service runs next. A package build-image.sh was given (WHEELHOUSE_PACKAGE), else
# the npm release.
WHEELHOUSE="$WHEELHOUSE_PACKAGE_NAME@$WHEELHOUSE_VERSION"
[ -f /tmp/wheelhouse.tgz ] && { chmod a+r /tmp/wheelhouse.tgz; WHEELHOUSE=/tmp/wheelhouse.tgz; }
step "wheelhouse: $WHEELHOUSE"
wheelhouse_install=$(printf ' %q' "$WHEELHOUSE_REGISTRY" "$WHEELHOUSE")
as_captain "npm install -g --no-fund --no-audit --registry$wheelhouse_install" >/dev/null

step "treehouse and no-mistakes"
as_captain 'curl -fsSL https://kunchenguid.github.io/treehouse/install.sh | sh' >/dev/null
as_captain 'curl -fsSL https://raw.githubusercontent.com/kunchenguid/no-mistakes/main/docs/install.sh | sh' >/dev/null
as_captain 'no-mistakes daemon stop' >/dev/null 2>&1 || true
# The axi tools' agent hooks, for captain's agents.
for t in gh-axi chrome-devtools-axi lavish-axi; do as_captain "$t setup hooks" >/dev/null 2>&1 || echo "$t setup hooks failed (continuing)"; done

step firstmate
runuser -u captain -- git clone -q --depth 1 --branch "$FIRSTMATE_REF" -- "$FIRSTMATE_REPOSITORY" /home/captain/firstmate
# A fresh clone is not an operational home until it has state/ (the setup wizard makes it too).
runuser -u captain -- mkdir -p /home/captain/firstmate/state
# Claude Code asks once per folder whether to trust it: answered for the Firstmate home and the
# folder Wheelhouse's setup signs it in from. Its first-run screens (theme, sign-in) are left as they
# are: the setup's sign-in terminal is that first run.
runuser -u captain -- python3 - <<'PY'
import json
cfg = {"projects": {p: {"hasTrustDialogAccepted": True} for p in ("/home/captain/firstmate", "/home/captain/.local/state/wheelhouse/setup/claude")}}
with open("/home/captain/.claude.json", "w") as f:
    json.dump(cfg, f)
PY

step connector
rm -rf /opt/whc-connector && mkdir -p /opt/whc-connector
tar -xzf /tmp/whc-connector.tgz -C /opt/whc-connector
install -d -m 0755 /etc/whc-hosted
node --input-type=module - "$WHEELHOUSE_REGISTRY" "$WHEELHOUSE_PACKAGE_NAME" > /etc/whc-hosted/wheelhouse-source.json <<'NODE'
import { checkWheelhouseSource } from '/opt/whc-connector/dist/hosted/release.js';
const [, , registry, pkg] = process.argv;
console.log(JSON.stringify(checkWheelhouseSource({ registry, package: pkg })));
NODE
chmod 0644 /etc/whc-hosted/wheelhouse-source.json
(cd /opt/whc-connector && npm ci --omit=dev --ignore-scripts --no-fund --no-audit >/dev/null)
install -m 0644 /tmp/wheelhouse.service /tmp/whc-connector.service /etc/systemd/system/
# No fixed harness: each machine's setup answers (written by its user data) choose the agent.
rm -f /etc/systemd/system/wheelhouse.service.d/harness.conf
systemctl daemon-reload
systemctl enable wheelhouse.service

step check
systemctl start wheelhouse.service
for _ in $(seq 1 60); do curl -fsS -o /dev/null http://127.0.0.1:4310/ && break; sleep 1; done
curl -fsS -o /dev/null http://127.0.0.1:4310/
as_captain "node /opt/whc-connector/dist/connector/cli.js status"
# Exercise the real AWS signing certificate and IMDS wire format, not a generated test key.
node --input-type=module <<'NODE'
import { existsSync, readFileSync } from 'node:fs';
import { awsInstanceIdentityKey, verifyAwsInstanceIdentity } from '/opt/whc-connector/dist/hosted/aws-identity.js';
const base = 'http://169.254.169.254';
const tokenResponse = await fetch(`${base}/latest/api/token`, { method: 'PUT', headers: { 'X-aws-ec2-metadata-token-ttl-seconds': '60' }, signal: AbortSignal.timeout(5000) });
if (!tokenResponse.ok) throw new Error(`IMDS token HTTP ${tokenResponse.status}`);
const token = (await tokenResponse.text()).trim();
async function metadata(path) {
  const response = await fetch(`${base}/latest/dynamic/instance-identity/${path}`, { headers: { 'X-aws-ec2-metadata-token': token }, signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`IMDS ${path} HTTP ${response.status}`);
  return response.text();
}
const [document, signature] = await Promise.all([metadata('document'), metadata('signature')]);
const identity = JSON.parse(document);
const proof = { document, signature: signature.trim() };
console.log(`AWS identity check: signature bytes=${Buffer.from(signature, 'base64').length}, whitespace=${/\s/.test(signature.trim())}, region=${identity.region}`);
const certFile = '/tmp/aws-identity.pem';
const key = existsSync(certFile) ? awsInstanceIdentityKey(readFileSync(certFile)) : undefined;
if (!verifyAwsInstanceIdentity(proof, identity, key)) throw new Error('Real AWS instance identity signature verification failed');
console.log('AWS_INSTANCE_IDENTITY_VERIFIED');
NODE

for agent in "${AGENTS[@]}"; do command -v "$agent" >/dev/null || { echo "the agent $agent is not installed"; exit 1; }; done
# Firstmate's own bootstrap check, as the setup runs it: nothing may be missing but gh's sign-in.
# It reports findings as lines and exits 0; any other exit means the check itself did not run.
BOOT_STATUS=0
BOOT="$(as_captain 'cd /home/captain/firstmate && FM_HOME=/home/captain/firstmate FM_BOOTSTRAP_DETECT_ONLY=1 bash bin/fm-bootstrap.sh' 2>&1)" || BOOT_STATUS=$?
echo "$BOOT" | grep -E '^(MISSING|MISSING_MANUAL|OUTDATED|PRESENTATION_UNAVAILABLE|NEEDS_GH_AUTH)' || true
if [ "$BOOT_STATUS" != 0 ]; then echo "$BOOT"; echo "Firstmate's bootstrap check failed (exit $BOOT_STATUS)"; exit 1; fi
if echo "$BOOT" | grep -qE '^(MISSING|MISSING_MANUAL|OUTDATED|PRESENTATION_UNAVAILABLE)'; then echo "Firstmate's bootstrap check still wants tools"; exit 1; fi
as_captain 'sudo -n true' || { echo "captain has no passwordless sudo"; exit 1; }
systemctl is-enabled --quiet hibinit-agent.service || { echo "the EC2 hibernation agent is not enabled"; exit 1; }
echo "versions: wheelhouse $(/home/captain/.npm-global/bin/wheelhouse --version), $(codex --version | head -1), pi $(pi --version 2>&1 | head -1), $(command -v claude >/dev/null && claude --version | head -1 || echo 'no claude code'), node $(node --version), $(tmux -V), $(gh --version | head -1)"
systemctl stop wheelhouse.service
runuser -u captain -- tmux -L wheelhouse kill-server 2>/dev/null || true

step clean
# Nothing of the build may reach the machines made from this image.
rm -f /tmp/whc-connector.tgz /tmp/wheelhouse.tgz /tmp/wheelhouse.service /tmp/whc-connector.service
rm -f /tmp/aws-identity.pem
rm -f /home/ubuntu/.ssh/authorized_keys /root/.ssh/authorized_keys
rm -f /etc/ssh/ssh_host_*
apt-get clean
cloud-init clean --logs
truncate -s 0 /etc/machine-id
echo WHC_IMAGE_READY
