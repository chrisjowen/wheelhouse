import { createHash, createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { version } from '../../package.json';
import { localPreviewPorts, localReviewGrants } from '../../cli/remote';
import { keepDevice, pollPairing, startPairing } from '../../src/lib/server/cloud/pairing';
import { fingerprint, newDeviceKey } from '../../src/lib/server/cloud/protocol';
import { KnowledgeBridge } from '../../src/lib/server/cloud/knowledge-bridge';
import { appendUsage } from '../../src/lib/server/cloud/knowledge-usage';
import { KnowledgeStore } from '../../src/lib/server/cloud/knowledge';
import { CloudService } from '../../src/lib/server/cloud/service';
import { CloudSettings, cloudDir } from '../../src/lib/server/cloud/settings';
import { fleetSwitchedOn } from '../../src/lib/server/plugins/fleet';
import { which } from '../../src/lib/server/sessions/tmux';
import { createFakeFirstmate, snapshotFixture } from './fake-firstmate';

/**
 * The Wheelhouse half of `npm run preview:fleet` (scripts/preview-fleet.mjs), which bundles this
 * file and runs it: a demo Firstmate home for the preview Wheelhouse, a software passkey for the
 * local gateway's demo owner, and the pairing of the preview Wheelhouse with that gateway, approved
 * the way the captain approves one on the gateway's pages, with that passkey. Nothing here reaches
 * the captain's own Wheelhouse: every path comes from the preview's own directory, and the device
 * key goes to the preview's config directory, never the Keychain.
 *
 *   home <root>                         a demo Firstmate home at <root>
 *   passkey <file> <rpId> <userHandle>  a new passkey, kept in <file>; prints its id and COSE key
 *   pair <configDir> <gateway> <passkeyFile> <login> <name>
 *   relay <configDir> <port>            the connector `wheelhouse open` runs, until stopped, with
 *                                       its teams' Docket registered with the preview's Claude Code
 *   knowledge-mcp <configDir> <team>    a team's Docket as an MCP server, as `wheelhouse knowledge mcp`
 *   approve <url> <passkeyFile> <login> a gateway page that asks for a passkey (a second mate's
 *                                       launch), confirmed with the preview's own
 */

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest();
const b64u = (b: Buffer) => b.toString('base64url');

/** CBOR, only as far as a COSE key needs it. */
function cbor(v: number | Buffer | Map<number, number | Buffer>): Buffer {
	const head = (major: number, n: number) =>
		n < 24
			? Buffer.from([(major << 5) | n])
			: n < 256
				? Buffer.from([(major << 5) | 24, n])
				: Buffer.from([(major << 5) | 25, n >> 8, n & 255]);
	if (typeof v === 'number') return v >= 0 ? head(0, v) : head(1, -1 - v);
	if (Buffer.isBuffer(v)) return Buffer.concat([head(2, v.length), v]);
	return Buffer.concat([head(5, v.size), ...[...v].flatMap(([k, x]) => [cbor(k), cbor(x)])]);
}

interface Passkey {
	id: string;
	privateKey: string;
	rpId: string;
	userHandle: string;
	counter: number;
}

function newPasskey(file: string, rpId: string, userHandle: string) {
	const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
	const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
	const cose = cbor(
		new Map<number, number | Buffer>([
			[1, 2],
			[3, -7],
			[-1, 1],
			[-2, Buffer.from(jwk.x, 'base64url')],
			[-3, Buffer.from(jwk.y, 'base64url')]
		])
	);
	const key: Passkey = {
		id: b64u(randomBytes(16)),
		privateKey: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
		rpId,
		userHandle,
		counter: 0
	};
	writeFileSync(file, JSON.stringify(key, null, '\t') + '\n', { mode: 0o600 });
	return { id: key.id, publicKey: b64u(cose) };
}

/** Signs a WebAuthn assertion for `challenge` with the kept passkey, as a browser would at `origin`. */
function assert(file: string, origin: string, challenge: string) {
	const key = JSON.parse(readFileSync(file, 'utf8')) as Passkey;
	key.counter++;
	writeFileSync(file, JSON.stringify(key, null, '\t') + '\n', { mode: 0o600 });
	const counter = Buffer.alloc(4);
	counter.writeUInt32BE(key.counter);
	// User present and verified.
	const authData = Buffer.concat([sha256(key.rpId), Buffer.from([0x05]), counter]);
	const clientData = Buffer.from(
		JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false })
	);
	const signature = sign(
		'sha256',
		Buffer.concat([authData, sha256(clientData)]),
		createPrivateKey(key.privateKey)
	);
	return {
		id: key.id,
		rawId: key.id,
		type: 'public-key',
		authenticatorAttachment: 'platform',
		clientExtensionResults: {},
		response: {
			clientDataJSON: b64u(clientData),
			authenticatorData: b64u(authData),
			signature: b64u(signature),
			userHandle: key.userHandle
		}
	};
}

/** A browser for the gateway's own pages: one cookie jar, and the Origin header its forms check. */
function gatewayBrowser(gateway: string) {
	const jar = new Map<string, string>();
	return async (pathname: string, init: { form?: Record<string, string>; json?: unknown } = {}) => {
		const headers: Record<string, string> = {};
		let body: string | undefined;
		if (init.form) {
			body = new URLSearchParams(init.form).toString();
			headers['content-type'] = 'application/x-www-form-urlencoded';
		} else if (init.json !== undefined) {
			body = JSON.stringify(init.json);
			headers['content-type'] = 'application/json';
		}
		if (body !== undefined) headers.origin = gateway;
		if (jar.size) headers.cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
		const r = await fetch(`${gateway}${pathname}`, {
			method: body === undefined ? 'GET' : 'POST',
			headers,
			body,
			redirect: 'manual'
		});
		for (const line of r.headers.getSetCookie()) {
			const [pair] = line.split(';');
			const i = pair.indexOf('=');
			const value = pair.slice(i + 1).trim();
			if (value) jar.set(pair.slice(0, i).trim(), value);
			else jar.delete(pair.slice(0, i).trim());
		}
		return { status: r.status, location: r.headers.get('location'), text: await r.text() };
	};
}

async function pair(
	configDir: string,
	gateway: string,
	passkeyFile: string,
	login: string,
	name: string
) {
	const settings = new CloudSettings(cloudDir(configDir), null);
	const key = newDeviceKey();
	const machine = { name, platform: `${process.platform}-${process.arch}`, version };
	const started = await startPairing(gateway, key, machine);
	if (!started.ok) throw new Error(started.error);
	const p = started.start;

	const browser = gatewayBrowser(gateway);
	const signedIn = await browser('/demo/signin', { form: { login, next: '/machines' } });
	if (signedIn.status !== 303) throw new Error(`demo sign-in as ${login}: ${signedIn.status}`);
	const lookup = await browser('/pair', { form: { code: p.userCode.toLowerCase() } });
	const approval = lookup.location && new URL(lookup.location, gateway).pathname;
	if (!approval?.startsWith('/pair/'))
		throw new Error(`the gateway did not find code ${p.userCode}`);
	const page = await browser(approval);
	if (!page.text.includes('data-sign-pairing'))
		throw new Error('the gateway did not ask to sign this pairing with a passkey');
	const opts = await browser(`${approval}/options`, { json: {} });
	if (opts.status !== 200) throw new Error(`pairing options: ${opts.status} ${opts.text}`);
	const { ceremonyId, options } = JSON.parse(opts.text) as {
		ceremonyId: string;
		options: { challenge: string };
	};
	// The fleets the page ticks, as the captain leaves them: a gateway that grants each fleet its
	// machines (wheelhouse-cloud #76) grants none that is left unticked.
	const fleets = Object.fromEntries(
		[
			...page.text.matchAll(/<input type="checkbox" name="(fleet_[0-9a-f-]+)" value="1" checked>/g)
		].map((m) => [m[1], '1'])
	);
	const approved = await browser(`${approval}/approve`, {
		form: {
			name,
			fingerprint: fingerprint(key.publicKey),
			pin: JSON.stringify({
				ceremonyId,
				response: assert(passkeyFile, gateway, options.challenge)
			}),
			...fleets
		}
	});
	if (approved.status !== 200 || !approved.text.includes('is paired'))
		throw new Error(`approving the pairing: ${approved.status}`);

	const outcome = await pollPairing(gateway, key, p, { sleep: (ms) => sleep(Math.min(ms, 1000)) });
	if (outcome.status !== 'approved') throw new Error(outcome.reason);
	await keepDevice(settings, gateway, key, name, outcome.device, { start: true });
	console.log(`paired ${name} as ${outcome.device.user ?? login} (${outcome.device.deviceId})`);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The fake Firstmate the tests use, at a fixed place, with its lock held so no session starts. */
function home(root: string) {
	const fake = createFakeFirstmate();
	mkdirSync(path.dirname(root), { recursive: true });
	cpSync(fake.root, root, { recursive: true });
	fake.cleanup();
	writeFileSync(path.join(root, 'snapshot.json'), JSON.stringify(snapshotFixture({}, root)));
}

/**
 * Confirms what a gateway page at `url` asks a passkey for, as its script does: options, then the
 * signed answer. For a second mate's launch (/mates/launch/<id>), whose page Wheelhouse links to.
 */
async function approve(url: string, passkeyFile: string, login: string) {
	const u = new URL(url);
	const browser = gatewayBrowser(u.origin);
	const signedIn = await browser('/demo/signin', { form: { login, next: '/machines' } });
	if (signedIn.status !== 303) throw new Error(`demo sign-in as ${login}: ${signedIn.status}`);
	const opts = await browser(`${u.pathname}/options`, { json: {} });
	if (opts.status !== 200) throw new Error(`${u.pathname}/options: ${opts.status} ${opts.text}`);
	const { ceremonyId, options } = JSON.parse(opts.text) as {
		ceremonyId: string;
		options: { challenge: string };
	};
	const done = await browser(`${u.pathname}/verify`, {
		json: { ceremonyId, response: assert(passkeyFile, u.origin, options.challenge) }
	});
	if (done.status !== 200) throw new Error(`${u.pathname}/verify: ${done.status} ${done.text}`);
	console.log(`approved ${u.pathname}`);
}

/** The `claude` on PATH but for the preview's own stand-in in <dir>/bin (which only fails), or null. */
function realClaude(configDir: string): string | null {
	const stub = path.join(path.dirname(path.resolve(configDir)), 'bin');
	const dirs = (process.env.PATH ?? '')
		.split(path.delimiter)
		.filter((d) => path.resolve(d) !== stub);
	return which('claude', dirs.join(path.delimiter));
}

/** What `wheelhouse remote run` does, with the key read from the preview's config directory only. */
async function relay(configDir: string, port: number) {
	const service = new CloudService({
		settings: new CloudSettings(cloudDir(configDir), null),
		version,
		startedOnly: false,
		appPort: () => port,
		previewPorts: localPreviewPorts(() => port),
		// Fleet members' reviews of a preview shared from here (lib/fleetreview.ts), as `wheelhouse open`.
		reviews: localReviewGrants(() => port),
		// Claude Code runs this helper for a team's Docket, registered in the preview's own
		// CLAUDE_CONFIG_DIR by the real `claude` (the preview's PATH starts with a stand-in that fails).
		knowledge: {
			command: (slug) => ({
				command: process.execPath,
				args: [path.resolve(process.argv[1]), 'knowledge-mcp', configDir, slug]
			}),
			registrar: { claude: realClaude(configDir) },
			// As `wheelhouse open`: no team's server while the Fleet plugin is off in the preview.
			switchedOn: () => fleetSwitchedOn({ ...process.env, WHEELHOUSE_CONFIG_DIR: configDir })
		},
		comms: {
			switchedOn: () => fleetSwitchedOn({ ...process.env, WHEELHOUSE_CONFIG_DIR: configDir })
		},
		log: (line) => console.log(line)
	});
	await service.start();
	console.log(`Relaying to http://127.0.0.1:${port}/.`);
	await new Promise<void>((resolve) => {
		process.once('SIGTERM', resolve);
		process.once('SIGINT', resolve);
	});
	await service.stop();
}

const [command, ...args] = process.argv.slice(2);
if (command === 'home') home(args[0]);
else if (command === 'passkey') console.log(JSON.stringify(newPasskey(args[0], args[1], args[2])));
else if (command === 'pair') await pair(args[0], args[1], args[2], args[3], args[4]);
else if (command === 'relay') await relay(args[0], Number(args[1]));
else if (command === 'approve') await approve(args[0], args[1], args[2]);
else if (command === 'knowledge-mcp')
	await new KnowledgeBridge({
		store: new KnowledgeStore(cloudDir(args[0]), null),
		team: args[1],
		stdin: process.stdin,
		stdout: process.stdout,
		log: (line) => console.error(line),
		// Counted as `wheelhouse knowledge mcp` counts, for Fleet → Knowledge's usage.
		usage: (e) => appendUsage(cloudDir(args[0]), e)
	}).serve();
else throw new Error(`unknown command ${command ?? '(none)'}`);
