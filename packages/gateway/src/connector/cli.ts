#!/usr/bin/env node
// whc-connector: the reference connector as a command, until Wheelhouse ships its own.
//
//   whc-connector pair   [--gateway URL] [--name NAME]      pair this machine (type the code it shows)
//                        [--replace]                        replace a pairing with a different gateway (backed up first)
//   whc-connector run    [--app URL] [--allow-port N ...]   keep the tunnel up (pairs first if needed)
//                        [--provision-file FILE]            on a hosted machine: pair with the one-time
//                                                           token in FILE ({gateway, token, name}), then delete it.
//                                                           A machine paired that way takes its owner's GitHub
//                                                           credentials from the gateway and signs gh in with them
//                        [--report-activity [--firstmate DIR]]  report CPU use and the Firstmate tasks in DIR in
//                                                           flight, so an idle stop waits for unattended work
//                        [--ssh]                            carry SSH to this machine's own SSH server (127.0.0.1:22)
//                                                           for its owner's paired computers, and keep their mate
//                                                           keys in ~/.ssh/authorized_keys (protocol.md §6.8)
//                        [--sealed-relay]                   require an installed E2E client instead of browser Open
//   whc-connector status                                    show the pairing and the passkeys it trusts
//   whc-connector ct [ack ID|all]                           certificates for this machine's names that it didn't ask
//                                                           for (protocol.md §12.8); ack stops showing one
//   whc-connector pins approve|reject                       decide a waiting change of trusted passkeys
//   whc-connector unpair                                    revoke this machine and delete its key
//
// On a computer you paired, to reach your hosted machines over SSH (docs/connector.md, "Mates on
// hosted machines"):
//   whc-connector machines                                  list your hosted machines
//   whc-connector machine status|start|stop MACHINE [--wait]  one machine; --wait: until it can be reached, or stopped
//   whc-connector ssh-setup MACHINE [--key FILE] [--wake] [--write]
//                                                           hand this computer's SSH key (default ~/.ssh/fy-mates,
//                                                           made if missing) to your machines, save MACHINE's host
//                                                           keys and print its ~/.ssh/config block (--write adds it)
//   whc-connector ssh-key remove                            take this computer's SSH key off your machines
//   whc-connector dial MACHINE [--wake]                     an OpenSSH ProxyCommand: joins standard input and output to
//                                                           MACHINE's SSH server; --wake starts it first if it is stopped
// MACHINE is a hosted machine's id, its name, or its SSH alias (fy-<name>).
//
// On any paired ship, its teams' dev portals (docs/teams.md, "Crews filing facts"), answered as JSON:
//   whc-connector portal                                    your teams' dev portals
//   whc-connector portal show TEAM [RECORD]                 a team's basics, or one record's and how it touches you
//   whc-connector portal ask TEAM QUESTION                  ask a team's dev portal
//   whc-connector portal file TEAM FILE [--writer NAME]     file the facts in FILE (a JSON list, or {writer, facts})
//   whc-connector portal reviews TEAM [ID]                  the team's reviews, for you first, or one PR
//   whc-connector portal review-request TEAM FILE [--writer NAME]  ask the team to review the PR in FILE
//   whc-connector portal take TEAM ID [crew|myself]         take a review (your crew does a first pass, or you alone)
//   whc-connector portal release TEAM ID                    stop reviewing
//   whc-connector portal reviewed TEAM ID STATE             first_pass, approved or changes_requested
//   whc-connector portal suggest TEAM ID LOGIN [NOTE]       suggest a teammate review it
//   whc-connector portal passage TEAM                       must-have steps: the company's, then the team's own
//                                                           with their evidence; NAME is the crew filing them
//
// State lives in $WHC_CONNECTOR_DIR (default ~/.config/whc-connector): key.pem (mode 0600) and
// state.json, which keeps the passkeys this machine trusts to sign its sessions (protocol.md §2.1),
// and known_hosts, the SSH host keys of your hosted machines. With a sealed origin (protocol.md §12),
// state.json also keeps the machine's names, the keys it made for them and what its CT watch found.
// The directory holds one pairing: pairing it with a different gateway is refused without --replace,
// and replacing one first copies its files into backup-<UTC time>/ beside them.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fingerprint, parsePasskeys, parseSshKey, passkeyFingerprint, sshFingerprint, type PinnedPasskey } from '../protocol.js';
import { targetEncryptionKeyPair } from '../hosted/lifecycle.js';
import { awsIdentityProof as fetchAwsIdentityProof } from './aws-identity.js';
import { activityProbe } from './activity.js';
import { CtWatch, certSpotter, crtSh, ctReport, describeAlarm, ownKeysKept, type CtState, type OriginNames, type OwnKey } from './ct-watch.js';
import { Connector, ProvisionPendingTrust, ProvisionRefused, newKeyPair, publicKeyB64u, type MateState, type PendingPins } from './connector.js';
import { ghCredentials } from './gh.js';
import {
	PortalError,
	portalAsk,
	portalFile,
	portalOverview,
	portalPassage,
	portalRecord,
	portalRequestReview,
	portalReview,
	portalReviewAction,
	portalReviews,
	portalTeams
} from './portal.js';
import { portalArgs } from './portal-args.js';
import { backupPairing, checkPairingTarget } from './pairing-guard.js';
import { MateError, checkedHostKeys, dial as dialMachine, listMachines, machineCall, machinesCall, wake, type Computer, type Machine } from './mate.js';
import { sshServer } from './ssh.js';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name: string, fallback?: string) => {
	const i = args.indexOf(name);
	return i >= 0 ? args[i + 1] : fallback;
};
const opts = (name: string) => args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1]!] : []));

const dir = process.env.WHC_CONNECTOR_DIR ?? path.join(os.homedir(), '.config', 'whc-connector');
const keyFile = path.join(dir, 'key.pem');
const envelopeKeyFile = path.join(dir, 'envelope-key.pem');
const stateFile = path.join(dir, 'state.json');
const knownHostsFile = path.join(dir, 'known_hosts');

interface State {
	gateway: string;
	deviceId?: string;
	name?: string;
	pins?: PinnedPasskey[];
	/** A signed change of pins waiting for `pins approve` or `pins reject` here (protocol.md §6.6). */
	pendingPins?: PendingPins;
	/** What `pins approve|reject` decided, for the running connector to apply. */
	pinsDecision?: { ref: string; approved: boolean };
	/**
	 * Paired with a provisioning token: a hosted machine, which takes its owner's GitHub credentials
	 * from the gateway (protocol.md §6.7). A machine paired with a code never does.
	 */
	provisioned?: boolean;
	/** A hosted machine's id at the gateway, which computers sign their SSH dials for (protocol.md §6.8). */
	machineId?: string;
	/** The computers its owner's passkey last let reach it over SSH (protocol.md §6.8). */
	mates?: MateState;
	/** On a computer: each hosted machine's device key, by machine id, as first seen; it signs the machine's SSH host keys. */
	machineKeys?: Record<string, string>;
	/** The machine's label and domain from `ready.origin`, once the gateway gave them (protocol.md §12.1). */
	origin?: OriginNames;
	/** The keys this machine made for its names (protocol.md §12.8). */
	originKeys?: OwnKey[];
	/** What the CT watch found (protocol.md §12.8), written by the running connector. */
	ct?: CtState;
	/** CT alarms acknowledged here, by id: written only by `ct ack`. */
	ctAcknowledged?: string[];
}

function readState(): State | undefined {
	try {
		return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
	} catch {
		return undefined;
	}
}

function writeState(s: State) {
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(stateFile, JSON.stringify(s, null, 2) + '\n', { mode: 0o600 });
}

function forget() {
	fs.rmSync(keyFile, { force: true });
	fs.rmSync(envelopeKeyFile, { force: true });
	fs.rmSync(stateFile, { force: true });
}

function loadKey(): crypto.KeyObject | undefined {
	try {
		return crypto.createPrivateKey(fs.readFileSync(keyFile));
	} catch {
		return undefined;
	}
}

function loadOrCreateEnvelopeKey(): crypto.KeyObject {
	try {
		return crypto.createPrivateKey(fs.readFileSync(envelopeKeyFile));
	} catch {
		const { privateKey } = targetEncryptionKeyPair();
		fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
		fs.writeFileSync(envelopeKeyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
		return privateKey;
	}
}

const log = (line: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${line}`);

/** Pairs until approved. Headless (no TTY): one log line per code, and a new code when one expires. */
async function pair() {
	const gateway = opt('--gateway', process.env.WHC_PUBLIC_URL || readState()?.gateway);
	if (!gateway) throw new Error('Pairing a new connector requires --gateway URL or WHC_PUBLIC_URL.');
	const name = opt('--name', os.hostname().replace(/\.local$/, ''))!;
	const replace = args.includes('--replace');
	checkPairingTarget(dir, gateway, replace);
	const headless = !process.stdout.isTTY;
	for (let attempt = 0; ; attempt++) {
		try {
			return await pairOnce(gateway, name, headless, replace);
		} catch (err) {
			if (!headless || !/expired/.test((err as Error).message)) throw err;
			const delay = Math.min(60_000, 5000 * 2 ** Math.min(attempt, 4));
			log(`pairing expired; starting a new one in ${Math.round(delay / 1000)} s`);
			await new Promise((r) => setTimeout(r, delay));
		}
	}
}

async function pairOnce(gateway: string, name: string, headless: boolean, replace: boolean) {
	const { privateKey } = newKeyPair();
	const connector = new Connector({ gateway, app: 'http://127.0.0.1:4310', privateKey, name, log });
	const start = await connector.startPairing();
	if (headless) {
		log(`pair this machine: open ${start.verificationUri}, type code ${start.userCode}, pick fingerprint ${start.fingerprint} (expires in ${Math.round(start.expiresIn / 60)} min)`);
		return finishPairing(connector, start, privateKey, gateway, name, replace);
	}
	console.log('');
	console.log(`  On ${start.verificationUri}, signed in, type this code:`);
	console.log('');
	console.log(`      ${start.userCode}`);
	console.log('');
	console.log(`  then pick this key fingerprint:  ${start.fingerprint}`);
	console.log('');
	console.log(`  Type the code yourself, from this screen. It expires in ${Math.round(start.expiresIn / 60)} minutes.`);
	console.log('');
	return finishPairing(connector, start, privateKey, gateway, name, replace);
}

async function finishPairing(
	connector: Connector,
	start: Awaited<ReturnType<Connector['startPairing']>>,
	privateKey: crypto.KeyObject,
	gateway: string,
	name: string,
	replace: boolean
) {
	const deviceId = await connector.waitForApproval(start);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const replacing = checkPairingTarget(dir, gateway, replace);
	if (replacing) keepReplacedPairing(replacing);
	fs.writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
	writeState({ gateway, deviceId, name, pins: connector.pins });
	log(`paired as ${deviceId}.`);
	showPins(connector.pins);
}

function keepReplacedPairing(gateway: string) {
	const backup = backupPairing(dir);
	if (backup) log(`replacing the pairing with ${gateway}; its files are kept in ${backup}.`);
}

/**
 * A hosted machine pairs itself: the gateway that created it left a one-time token in FILE. Keeps
 * trying while the gateway can't be reached; deletes the file once the token is used or refused.
 */
async function metadataRequest(method: string, resource: string, token?: string): Promise<string> {
	return new Promise((resolve, reject) => {
		const req = http.request(
			{
				host: '169.254.169.254',
				port: 80,
				path: resource,
				method,
				headers: { ...(token ? { 'X-aws-ec2-metadata-token': token } : {}), ...(method === 'PUT' ? { 'X-aws-ec2-metadata-token-ttl-seconds': '60' } : {}) },
				timeout: 3000
			},
			(res) => {
				const chunks: Buffer[] = [];
				let size = 0;
				res.on('data', (chunk: Buffer) => {
					size += chunk.length;
					if (size > 32 * 1024) req.destroy(new Error('EC2 identity metadata is too large'));
					else chunks.push(chunk);
				});
				res.on('end', () => {
					if (res.statusCode !== 200) return reject(new Error(`EC2 metadata returned ${res.statusCode}`));
					resolve(Buffer.concat(chunks).toString('utf8'));
				});
			}
		);
		req.on('timeout', () => req.destroy(new Error('EC2 metadata timed out')));
		req.on('error', reject);
		req.end();
	});
}


async function provision(file: string) {
	const p = JSON.parse(fs.readFileSync(file, 'utf8')) as { gateway?: string; token?: string; name?: string; machineId?: string; provider?: string; pins?: unknown };
	if (!p.gateway || !p.token) throw new Error(`${file} needs a gateway and a token`);
	const name = (p.name || os.hostname()).slice(0, 60);
	// The owner's passkeys to trust from first boot: only sessions and mate lists they sign (protocol.md §3.6).
	const pins = p.pins === undefined || (Array.isArray(p.pins) && !p.pins.length) ? [] : parsePasskeys(p.pins);
	if (!pins) throw new Error(`${file} names passkeys this machine cannot use`);
	const replace = args.includes('--replace');
	checkPairingTarget(dir, p.gateway, replace);
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	const existingKey = loadKey();
	const privateKey = existingKey ?? newKeyPair().privateKey;
	if (p.machineId) loadOrCreateEnvelopeKey();
	const keyFingerprint = fingerprint(publicKeyB64u(privateKey));
	const connector = new Connector({ gateway: p.gateway, app: 'http://127.0.0.1:4310', privateKey, name, log });
	let announcedTrust = false;
	let deviceId: string | undefined;
	for (let attempt = 0; deviceId === undefined; attempt++) {
		try {
			let providerIdentity: Awaited<ReturnType<typeof fetchAwsIdentityProof>> | undefined;
			if (p.provider === 'aws') {
				try {
					providerIdentity = await fetchAwsIdentityProof(metadataRequest);
					if (!announcedTrust) log(`AWS identity metadata retrieved (signature bytes=${Buffer.from(providerIdentity.signature, 'base64').length}, wrapped=${/\s/.test(providerIdentity.signature)}).`);
				} catch (error) {
					if (!announcedTrust) log(`AWS identity metadata unavailable: ${(error as Error).message}`);
					// The Gateway will require an explicit local fingerprint ceremony when this proof is unavailable.
					providerIdentity = undefined;
				}
			}
			deviceId = await connector.provision(p.token, pins, providerIdentity);
		} catch (err) {
			if (err instanceof ProvisionRefused) {
				fs.rmSync(file, { force: true });
				throw err;
			}
			if (err instanceof ProvisionPendingTrust) {
				if (!announcedTrust) {
					if (err.trustMode === 'provider') {
						log(`AWS identity verified; check device fingerprint ${keyFingerprint} against instance ${p.machineId}'s console, then confirm it in the admin machine list.`);
					} else {
						log(`AWS identity signature could not be verified. Check instance ${p.machineId} and device fingerprint ${keyFingerprint} directly in the AWS console, then explicitly confirm the fingerprint fallback in the admin machine list.`);
					}
					announcedTrust = true;
				}
				await new Promise((r) => setTimeout(r, 10_000));
				continue;
			}
			const delay = Math.min(60_000, 2000 * 2 ** Math.min(attempt, 5));
			log(`could not reach ${p.gateway} (${(err as Error).message}); trying again in ${Math.round(delay / 1000)} s`);
			await new Promise((r) => setTimeout(r, delay));
		}
	}
	const replacing = checkPairingTarget(dir, p.gateway, replace);
	if (replacing) keepReplacedPairing(replacing);
	if (!existingKey) fs.writeFileSync(keyFile, privateKey.export({ format: 'pem', type: 'pkcs8' }), { mode: 0o600 });
	writeState({ gateway: p.gateway, deviceId, name: connector.name, pins: connector.pins, provisioned: true, ...(p.machineId ? { machineId: p.machineId } : {}) });
	fs.rmSync(file, { force: true });
	log(`provisioned as ${deviceId} on ${p.gateway}.`);
}

async function run() {
	const provisionFile = opt('--provision-file', process.env.WHC_PROVISION_FILE);
	if (provisionFile && (!readState()?.deviceId || !loadKey())) {
		// A hosted machine pairs only with its token, never with a code someone could be talked into typing.
		if (!fs.existsSync(provisionFile)) {
			log(`not paired, and there is no provisioning token at ${provisionFile}.`);
			process.exit(4);
		}
		await provision(provisionFile);
	}
	if (!readState()?.deviceId || !loadKey()) await pair();
	const state = readState();
	const privateKey = loadKey();
	if (!state?.deviceId || !privateKey) {
		console.error('Not paired.');
		process.exit(1);
	}
	const app = opt('--app', process.env.WHC_APP ?? 'http://127.0.0.1:4310')!;
	const ports = opts('--allow-port').map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 65536);
	const connector = new Connector({
		gateway: state.gateway,
		// Fleetyard's browser Open is a v2 client. Sealed-only relay is an explicit
		// choice for installations with a trusted native client, not a launch prerequisite.
		protocol: args.includes('--sealed-relay') ? 3 : 2,
		app,
		privateKey,
		deviceId: state.deviceId,
		name: state.name,
		allowedPorts: () => ports,
		log,
		pins: state.pins ?? [],
		onPins: (pins) => writeState({ ...(readState() ?? state), pins }),
		pendingPins: state.pendingPins,
		activity: args.includes('--report-activity') ? activityProbe(opt('--firstmate')) : undefined,
		github: state.provisioned ? ghCredentials(log) : undefined,
		ssh: args.includes('--ssh') ? sshServer() : undefined,
		machineId: state.machineId,
		credentialHome: state.machineId ? os.homedir() : undefined,
		targetEncryptionKey: state.machineId ? loadOrCreateEnvelopeKey() : undefined,
		mates: state.mates,
		onMates: (mates) => writeState({ ...(readState() ?? state), mates }),
		onPinsPending: (pendingPins) => {
			const s = readState() ?? state;
			writeState({ ...s, pendingPins, pinsDecision: pendingPins && s.pinsDecision?.ref === pendingPins.ref ? s.pinsDecision : undefined });
		}
	});
	if (state.pendingPins && !connector.pendingPins) writeState({ ...(readState() ?? state), pendingPins: undefined, pinsDecision: undefined });
	// `whc-connector pins approve|reject`, run from another terminal, leaves its decision in state.json.
	const decisions = setInterval(() => {
		const d = readState()?.pinsDecision;
		if (!d || d.ref !== connector.pendingPins?.ref) return;
		if (d.approved) connector.approvePins(d.ref);
		else connector.rejectPins(d.ref);
	}, 2000);
	decisions.unref();
	const ct = ctWatch();
	log(`connecting ${app} to ${state.gateway} (fingerprint ${fingerprint(publicKeyB64u(privateKey))})${ports.length ? `, previews on ${ports.join(', ')}` : ''}`);
	for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => connector.stop());
	const why = await connector.run();
	ct.stop();
	if (why === 'revoked') {
		forget();
		log('this machine was removed from Wheelhouse Cloud; its key is deleted. Pair again to reconnect.');
		process.exit(3);
	}
	if (why === 'unknown_device') log('the gateway does not know this machine; pair again.');
	if (why === 'replaced') log('another connector with this key connected; stopping this one.');
	if (why === 'unsupported') log('the gateway needs a newer connector.');
	process.exit(why === 'stopped' ? 0 : 2);
}

/**
 * Watches CT for the machine's names (protocol.md §12.8) once it has them, directly from here to the
 * monitors, never through the gateway.
 */
function ctWatch(): { stop(): void } {
	let watch: CtWatch | undefined;
	const begin = () => {
		const s = readState();
		if (watch || !s?.origin) return;
		watch = new CtWatch({
			names: s.origin,
			ownKeys: () => ownKeysKept(readState()?.originKeys ?? []),
			monitors: [certSpotter(), crtSh()],
			state: s.ct,
			onState: (ct) => writeState({ ...(readState() ?? s), ct }),
			acknowledged: () => readState()?.ctAcknowledged ?? [],
			log
		});
		watch.start();
	};
	begin();
	const timer = setInterval(begin, 60_000);
	timer.unref();
	return {
		stop() {
			clearInterval(timer);
			watch?.stop();
		}
	};
}

/** CT alarms and warnings, shown wherever the pairing is. */
function showCt(state: State) {
	if (!state.origin) return;
	console.log(`origin       https://${state.origin.label}.${state.origin.domain}`);
	const report = ctReport(state.ct, state.ctAcknowledged);
	const last = state.ct?.lastOkAt;
	console.log(`ct           ${last ? `a monitor last answered ${new Date(last).toISOString()}` : 'no monitor has answered yet'}`);
	if (report.warning) console.log(`             WARNING: ${report.warning}`);
	for (const a of report.alarms) console.log(`             ALARM: ${describeAlarm(a)}`);
	if (report.alarms.length) console.log('             Anyone holding one of these can read and change sessions on this machine. Then: whc-connector ct ack ID');
}

async function status() {
	const state = readState();
	const key = loadKey();
	if (!state?.deviceId || !key) return console.log('Not paired.');
	console.log(`gateway      ${state.gateway}`);
	console.log(`device       ${state.deviceId}`);
	console.log(`name         ${state.name ?? ''}`);
	console.log(`fingerprint  ${fingerprint(publicKeyB64u(key))}`);
	if (state.provisioned) console.log("github       a hosted machine: gh signs in with its owner's GitHub account, from the gateway");
	showPins(state.pins ?? []);
	showPending(state.pendingPins);
	if (state.pendingPins) showPendingHint();
	showCt(state);
}

/** CT alarms, or acknowledge one (or all) so it is no longer shown. */
async function ct() {
	const state = readState();
	if (!state?.origin) return console.log('No sealed origin: there are no names to watch.');
	if (args[1] !== 'ack') return showCt(state);
	const which = args[2];
	const open = ctReport(state.ct, state.ctAcknowledged).alarms;
	const ids = which === 'all' ? open.map((a) => a.id) : open.filter((a) => a.id === which).map((a) => a.id);
	if (!ids.length) {
		console.error(which ? `No unacknowledged alarm ${which}.` : 'usage: whc-connector ct ack ID|all');
		process.exit(1);
	}
	writeState({ ...state, ctAcknowledged: [...new Set([...(state.ctAcknowledged ?? []), ...ids])] });
	log(`acknowledged ${ids.join(', ')}.`);
}

/** A change of trusted passkeys waiting here, with the fingerprints it would trust. */
function showPending(p: PendingPins | undefined) {
	if (!p) return;
	console.log(`waiting      a change of trusted passkeys, asked for ${new Date(p.requestedAt).toISOString()}. It would trust only:`);
	for (const k of p.passkeys) console.log(`             ${passkeyFingerprint(k.publicKey)}  ${k.name}`);
}

function showPendingHint() {
	console.log('             Check these against the passkey or authenticator itself, or a device you trust, never a page the gateway serves,');
	console.log('             then: whc-connector pins approve (or reject)');
}

/** Approve or reject the change of trusted passkeys waiting here; the running connector applies it. */
async function pins() {
	const verb = args[1];
	const state = readState();
	if (verb !== 'approve' && verb !== 'reject') {
		showPending(state?.pendingPins);
		if (state?.pendingPins) showPendingHint();
		else console.log('No change of trusted passkeys is waiting.');
		return;
	}
	if (!state?.pendingPins) {
		console.log('No change of trusted passkeys is waiting.');
		process.exit(1);
	}
	showPending(state.pendingPins);
	writeState({ ...state, pinsDecision: { ref: state.pendingPins.ref, approved: verb === 'approve' } });
	log(`${verb === 'approve' ? 'approved' : 'rejected'}; the running connector applies it within a few seconds.`);
}

/** The passkeys this machine trusts, as the gateway's Account page shows them. */
function showPins(pins: PinnedPasskey[]) {
	if (!pins.length) {
		console.log('sessions     not checked here: paired without pinned passkeys. Pair again to have this machine check them.');
		return;
	}
	console.log('sessions     checked here: only these passkeys can open one');
	for (const p of pins) console.log(`             ${passkeyFingerprint(p.publicKey)}  ${p.name}`);
}

async function unpair() {
	const state = readState();
	const privateKey = loadKey();
	if (state?.deviceId && privateKey) {
		const connector = new Connector({ gateway: state.gateway, app: 'http://127.0.0.1:4310', privateKey, deviceId: state.deviceId });
		const code = await connector.unpair().catch(() => 0);
		log(code === 204 ? 'revoked on the gateway.' : 'could not reach the gateway; remove the machine on My machines.');
	}
	forget();
	log('local key deleted.');
}

// ---- a computer you paired, reaching your hosted machines (protocol.md §6.9, §6.10) ----

/** This computer as the machines API and dials know it, or exit: it has to be paired first. */
function computer(): Computer {
	const state = readState();
	const privateKey = loadKey();
	if (!state?.deviceId || !privateKey) {
		console.error('whc-connector: this computer is not paired. Run `whc-connector pair --gateway URL` first.');
		process.exit(1);
	}
	if (state.provisioned) {
		console.error('whc-connector: a hosted machine cannot reach other machines.');
		process.exit(1);
	}
	return { gateway: state.gateway, deviceId: state.deviceId, privateKey };
}

/** The positional argument after the command (and its verb, for `machine`). */
const positional = (at: number) => args.filter((a, i) => i > 0 && !a.startsWith('--') && !args[i - 1]!.startsWith('--key'))[at];

function showMachine(m: Machine) {
	const ssh = m.ssh === null ? '' : !m.ssh ? 'no ssh (old connector)' : m.keysReady ? 'ssh ready' : m.matesRefused ? 'ssh: refused your list' : 'ssh: keys on their way';
	console.log(`${m.name.padEnd(24)} ${('fy-' + m.slug).padEnd(26)} ${(m.reachable ? 'reachable' : m.state).padEnd(12)} ${ssh.padEnd(22)} ${m.id}`);
	if (m.matesRefused) console.log(`  ${m.name} refused your latest approval: ${m.matesRefused}`);
}

async function machines() {
	const list = await listMachines(computer());
	if (!list.length) return console.log('No hosted machines.');
	for (const m of list) showMachine(m);
}

async function machine() {
	const verb = args[1];
	const ref = positional(1);
	if ((verb !== 'status' && verb !== 'start' && verb !== 'stop') || !ref) {
		console.error('usage: whc-connector machine status|start|stop MACHINE [--wait]');
		process.exit(2);
	}
	const c = computer();
	const wait = args.includes('--wait');
	if (verb === 'start' && wait) return showMachine(await wake(c, ref, { log }));
	let m = await machineCall(c, verb, ref);
	while (wait && verb === 'stop' && m.state !== 'stopped') {
		await new Promise((r) => setTimeout(r, 3000));
		m = await machineCall(c, 'status', ref);
	}
	showMachine(m);
}

/**
 * The OpenSSH ProxyCommand. Its standard output carries SSH, so everything it says goes to standard
 * error, and it exits 255 (as ssh does for a failed connection) when the link can't be made.
 */
async function dial() {
	const ref = positional(0);
	if (!ref) {
		console.error('usage: whc-connector dial MACHINE [--wake]');
		process.exit(2);
	}
	const c = computer();
	const say = (line: string) => process.stderr.write(`whc-connector: ${line}\n`);
	try {
		if (args.includes('--wake')) await wake(c, ref, { log: say });
		await dialMachine(c, ref, { input: process.stdin, output: process.stdout });
		process.exit(0);
	} catch (err) {
		const e = err as MateError;
		say(e.message + (e.code === 'not_running' && e.state === 'stopped' ? ' (`whc-connector machine start --wait` it, or dial with --wake)' : ''));
		process.exit(255);
	}
}

/** The SSH key this computer reaches its machines with: FILE, or ~/.ssh/fy-mates made now if missing. */
function mateKey(): { file: string; publicKey: string } {
	const given = opt('--key');
	const file = given ? path.resolve(given.replace(/\.pub$/, '')) : path.join(os.homedir(), '.ssh', 'fy-mates');
	if (!fs.existsSync(`${file}.pub`)) {
		if (given) throw new Error(`there is no ${file}.pub`);
		fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
		execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', `fleetyard mate key (${os.hostname().replace(/\.local$/, '')})`, '-f', file], { stdio: 'inherit' });
		log(`made the SSH key ${file}`);
	}
	const publicKey = parseSshKey(fs.readFileSync(`${file}.pub`, 'utf8'));
	if (!publicKey) throw new Error(`${file}.pub is not an SSH key this can use: ed25519, ECDSA, a security key, or RSA of 3072 bits or more`);
	return { file, publicKey };
}

/** known_hosts with `alias`'s lines replaced by these host keys. */
function writeKnownHosts(alias: string, hostKeys: string[]) {
	let lines: string[] = [];
	try {
		lines = fs.readFileSync(knownHostsFile, 'utf8').split('\n').filter((l) => l && l.split(' ', 1)[0] !== alias);
	} catch {
		// none yet
	}
	lines.push(...hostKeys.map((k) => `${alias} ${k}`));
	fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
	fs.writeFileSync(knownHostsFile, lines.join('\n') + '\n', { mode: 0o600 });
}

/** Double-quoted for the shell that runs a ProxyCommand, with `%` doubled so ssh doesn't expand it. */
const quote = (s: string) => `"${s.replace(/(["\\$`])/g, '\\$1').replace(/%/g, '%%')}"`;

/** The ~/.ssh/config block for one machine: `ssh fy-<slug>` then goes through the gateway. */
function configBlock(m: Machine, keyFile: string): string {
	const env = process.env.WHC_CONNECTOR_DIR ? `env WHC_CONNECTOR_DIR=${quote(dir)} ` : '';
	const alias = `fy-${m.slug}`;
	return [
		`# ${m.name}, a hosted machine: SSH through the gateway (whc-connector dial)`,
		`Host ${alias}`,
		`  HostName ${m.id}`,
		'  User captain',
		`  ProxyCommand ${env}${quote(process.execPath)} ${quote(path.resolve(process.argv[1]!))} dial %h`,
		`  IdentityFile ${quote(keyFile)}`,
		'  IdentitiesOnly yes',
		`  UserKnownHostsFile ${quote(knownHostsFile)}`,
		`  HostKeyAlias ${alias}`,
		'  StrictHostKeyChecking yes',
		'  ServerAliveInterval 15',
		'  ControlMaster auto',
		'  ControlPath ~/.ssh/fy-%C',
		'  ControlPersist 10m',
		''
	].join('\n');
}

async function sshSetup() {
	const ref = positional(0);
	if (!ref) {
		console.error('usage: whc-connector ssh-setup MACHINE [--key FILE] [--wake] [--write]');
		process.exit(2);
	}
	const c = computer();
	const key = mateKey();
	const r = await machinesCall(c, 'ssh-key', { publicKey: key.publicKey });
	const offered = r.key as { fingerprint: string };
	let m = await machineCall(c, 'status', ref);
	if (m.keysReady) log(`${offered.fingerprint} is this computer's SSH key, approved for ${m.name}`);
	else {
		// Only the owner's passkey lets a computer into a machine; the machine checks that signature itself.
		console.log('');
		console.log(`  Approve this computer for ${m.name} with your passkey, on ${r.approve}`);
		console.log(`  Check the page shows this computer's SSH key:  ${offered.fingerprint}`);
		console.log('');
	}
	// Waiting for the approval, and (with --wake) for the machine to start, then to take the new list.
	if (args.includes('--wake') || !m.keysReady) {
		if (!m.reachable && !args.includes('--wake')) throw new Error(`${m.name} is ${m.state}; approve this computer, then start it (or run this with --wake)`);
		m = await wake(c, ref, { log, timeoutMs: 15 * 60_000 });
	}
	// The host keys come through the gateway, signed by the machine's device key: checked before they are trusted.
	const trusted = readState()?.machineKeys?.[m.id];
	const hostKeys = checkedHostKeys(m, trusted);
	if (!trusted) {
		const s = readState()!;
		writeState({ ...s, machineKeys: { ...s.machineKeys, [m.id]: m.deviceKey! } });
		log(`${m.name}'s device key is ${fingerprint(m.deviceKey!)}, as the gateway names it; this computer holds it to that from now on`);
	}
	const alias = `fy-${m.slug}`;
	writeKnownHosts(alias, hostKeys);
	for (const k of hostKeys) log(`${alias} host key ${sshFingerprint(k)} (${k.split(' ')[0]}) saved in ${knownHostsFile}`);
	const block = configBlock(m, key.file);
	if (!args.includes('--write')) {
		console.log(`\nAdd this to ~/.ssh/config (or run again with --write):\n\n${block}`);
		return;
	}
	const config = path.join(os.homedir(), '.ssh', 'config');
	const existing = fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
	if (new RegExp(`^Host ${alias}\\s*$`, 'm').test(existing)) {
		log(`${config} already has Host ${alias}; left as it is. The block it would add:\n\n${block}`);
		return;
	}
	fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 });
	fs.appendFileSync(config, `${existing && !existing.endsWith('\n') ? '\n' : ''}\n${block}`, { mode: 0o600 });
	log(`added Host ${alias} to ${config}; try: ssh ${alias} true`);
}

async function sshKey() {
	if (args[1] !== 'remove') {
		console.error('usage: whc-connector ssh-key remove');
		process.exit(2);
	}
	const r = await machinesCall(computer(), 'ssh-key.remove');
	log(r.removed ? "this computer's mate key is off your machines that are up, and off the others when they wake." : 'this computer had no mate key.');
}

// ---- a ship's teams' dev portals (protocol.md §6.12) ----

async function portal() {
	const state = readState();
	const privateKey = loadKey();
	if (!state?.deviceId || !privateKey) {
		console.error('whc-connector: this ship is not paired. Run `whc-connector pair --gateway URL` first.');
		process.exit(1);
	}
	const ship: Computer = { gateway: state.gateway, deviceId: state.deviceId, privateKey };
	const [verb, team, ...rest] = portalArgs(args.slice(1));
	const usage = () => {
		console.error('usage: whc-connector portal | portal show TEAM [RECORD] | portal ask TEAM QUESTION | portal file TEAM FILE [--writer NAME] | portal reviews TEAM [ID] | portal review-request TEAM FILE [--writer NAME] | portal take TEAM ID [crew|myself] | portal release TEAM ID | portal reviewed TEAM ID STATE | portal suggest TEAM ID LOGIN [NOTE] | portal passage TEAM');
		process.exit(2);
	};
	let out: Record<string, unknown>;
	try {
		if (!verb) out = await portalTeams(ship);
		else if (verb === 'show' && team) out = rest[0] ? await portalRecord(ship, team, rest[0]) : await portalOverview(ship, team);
		else if (verb === 'ask' && team && rest.length) out = await portalAsk(ship, team, rest.join(' '));
		else if (verb === 'file' && team && rest[0]) {
			const parsed = JSON.parse(fs.readFileSync(rest[0], 'utf8')) as unknown;
			const facts = Array.isArray(parsed) ? parsed : (parsed as { facts?: unknown[] }).facts;
			const writer = opt('--writer') ?? (Array.isArray(parsed) ? undefined : (parsed as { writer?: string }).writer) ?? 'whc-connector';
			out = await portalFile(ship, team, writer, Array.isArray(facts) ? facts : []);
		} else if (verb === 'reviews' && team) out = rest[0] ? await portalReview(ship, team, rest[0]) : await portalReviews(ship, team);
		else if (verb === 'review-request' && team && rest[0]) {
			const request = JSON.parse(fs.readFileSync(rest[0], 'utf8')) as Record<string, unknown>;
			out = await portalRequestReview(ship, team, { ...request, writer: opt('--writer') ?? request.writer ?? 'whc-connector' });
		} else if (verb === 'take' && team && rest[0]) out = await portalReviewAction(ship, team, rest[0], 'take', { mode: rest[1] ?? 'crew' });
		else if (verb === 'release' && team && rest[0]) out = await portalReviewAction(ship, team, rest[0], 'release');
		else if (verb === 'reviewed' && team && rest[0] && rest[1]) out = await portalReviewAction(ship, team, rest[0], 'state', { state: rest[1] });
		else if (verb === 'suggest' && team && rest[0] && rest[1]) out = await portalReviewAction(ship, team, rest[0], 'suggest', { login: rest[1], note: rest.slice(2).join(' ') });
		else if (verb === 'passage' && team) out = await portalPassage(ship, team);
		else return usage();
	} catch (err) {
		if (!(err instanceof PortalError)) throw err;
		console.error(`whc-connector: ${err.message}`);
		for (const p of err.problems ?? []) console.error(`  ${p.id ?? (p.fact !== undefined ? `fact ${p.fact}` : verb === 'review-request' ? 'request' : 'push')} ${p.field}: ${p.message}`);
		process.exit(1);
	}
	console.log(JSON.stringify(out, null, 2));
}

const commands: Record<string, () => Promise<void>> = { pair, run, status, pins, ct, unpair, machines, machine, dial, 'ssh-setup': sshSetup, 'ssh-key': sshKey, portal };
const fn = cmd ? commands[cmd] : undefined;
if (!fn) {
	console.error('usage: whc-connector pair|run|status|pins [approve|reject]|ct [ack ID|all]|unpair [--gateway URL] [--replace] [--app URL] [--allow-port N] [--name NAME] [--report-activity [--firstmate DIR]] [--ssh] [--sealed-relay]');
	console.error('       whc-connector machines | machine status|start|stop MACHINE [--wait] | ssh-setup MACHINE [--key FILE] [--wake] [--write] | ssh-key remove | dial MACHINE [--wake]');
	console.error('       whc-connector portal | portal show TEAM [RECORD] | portal ask TEAM QUESTION | portal file TEAM FILE [--writer NAME] | portal reviews TEAM [ID] | portal review-request TEAM FILE [--writer NAME] | portal take TEAM ID [crew|myself] | portal release TEAM ID | portal reviewed TEAM ID STATE | portal suggest TEAM ID LOGIN [NOTE] | portal passage TEAM');
	process.exit(2);
}
fn().catch((err) => {
	console.error(`whc-connector: ${(err as Error).message}`);
	process.exit(1);
});
