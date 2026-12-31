// A Fleet preview against a gateway of its own: `npm run preview:fleet` starts the gateway
// (packages/gateway, built here) on this computer with its demo (WHC_DEMO: the Larkspur
// Market teams, their Knowledge, reviews and remotes), pairs a demo Wheelhouse home with it as
// one of the demo's people (Dev Kapoor unless WHEELHOUSE_PREVIEW_FLEET_AS names another), and
// serves that Wheelhouse with Fleet on, ready to click through.
// `npm run preview:fleet:stop` stops all of it and deletes its directory. Nothing here touches
// the captain's own Wheelhouse, its config or Keychain, fleetyard.io, or this computer's Fleetyard
// connector pairing (~/.config/whc-connector): the gateway, its database, the demo home, the
// Wheelhouse's config, state and tmux server, and a connector directory of its own
// (WHC_CONNECTOR_DIR) all live in one directory (docs/development.md, "Previewing Fleet").
import { spawn, spawnSync } from 'node:child_process';
import {
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { homedir, tmpdir, userInfo } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const port = Number(env.WHEELHOUSE_PREVIEW_PORT || 4390);
const gatewayPort = Number(env.WHEELHOUSE_PREVIEW_GATEWAY_PORT || 8811);
const dir = path.resolve(
	env.WHEELHOUSE_PREVIEW_FLEET_DIR || path.join(tmpdir(), `wheelhouse-preview-fleet-${port}`)
);
/** Another gateway checkout to run as it is, instead of this repository's packages/gateway. */
const ownSource = env.WHEELHOUSE_PREVIEW_GATEWAY_SRC;
const gatewaySource = path.resolve(ownSource || path.join(root, 'packages', 'gateway'));
const MARKER = '.wheelhouse-preview-fleet';
/**
 * The demo's people (packages/gateway/src/teams/demo.ts), in its order: the demo gives the n-th
 * the GitHub id 970000000 + n. Dev Kapoor owns the Payments squad and is on both teams.
 */
const PEOPLE = [
	['dev-kapoor', 'Dev Kapoor'],
	['tom-okafor', 'Tom Okafor'],
	['priya-nair', 'Priya Nair'],
	['marcus-bell', 'Marcus Bell'],
	['sofia-reyes', 'Sofia Reyes'],
	['hannah-lee', 'Hannah Lee'],
	['george-mwangi', 'George Mwangi'],
	// In no fleet yet, with an invite to Larkspur Market waiting: the Fleet journey from its start.
	['sam-rivera', 'Sam Rivera']
];
const LOGIN = env.WHEELHOUSE_PREVIEW_FLEET_AS || 'dev-kapoor';
const SHIP = 'Preview ship';
/**
 * A teammate's Wheelhouse beside the captain's, paired with the same gateway as another demo
 * person (WHEELHOUSE_PREVIEW_FLEET_CREW, such as priya-nair), for what goes between two people:
 * served on WHEELHOUSE_PREVIEW_CREW_PORT (the preview's port + 1), everything of its own under
 * <dir>/crew.
 */
const CREW = env.WHEELHOUSE_PREVIEW_FLEET_CREW || '';
const crewPort = Number(env.WHEELHOUSE_PREVIEW_CREW_PORT || port + 1);
/** Settings → Experimental switches each preview Wheelhouse starts with on (WHEELHOUSE_PREVIEW_FEATURES). */
const FEATURES = (env.WHEELHOUSE_PREVIEW_FEATURES || '')
	.split(',')
	.map((f) => f.trim())
	.filter(Boolean);
/** The gateway's feature switches (Admin → feature switches) the preview turns on for everyone. */
const SWITCHES = (env.WHEELHOUSE_PREVIEW_GATEWAY_SWITCHES || '')
	.split(',')
	.map((f) => f.trim())
	.filter(Boolean);

const wheelhouse = `http://127.0.0.1:${port}`;
const crewWheelhouse = `http://127.0.0.1:${crewPort}`;
// localhost, not 127.0.0.1: a browser makes passkeys only for a domain name, never an address.
const gateway = `http://localhost:${gatewayPort}`;
const at = (...p) => path.join(dir, ...p);
const PIDS = ['wheelhouse', 'relay', 'gateway', ...(CREW ? ['crew-wheelhouse', 'crew-relay'] : [])];
/** Where one preview Wheelhouse keeps its own: the captain's at the top, a teammate's under crew/. */
const homeOf = (crew) => (crew ? (...p) => at('crew', ...p) : at);
/**
 * Fleetyard's connector (`whc-connector`) keeps this computer's pairing in $WHC_CONNECTOR_DIR, or
 * ~/.config/whc-connector without it. Everything the preview starts gets this one instead, so
 * a connector run or paired against the preview's gateway never replaces the captain's pairing.
 */
const connectorDir = at('whc-connector');

function say(line) {
	console.log(`preview:fleet: ${line}`);
}

/** Ends the run with `line`, after start has stopped whatever it started. */
class Failed extends Error {}
function fail(line) {
	throw new Failed(line);
}

function alive(pid) {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

function pidOf(name) {
	try {
		const pid = Number(readFileSync(at(`${name}.pid`), 'utf8'));
		return pid > 0 && alive(pid) ? pid : null;
	} catch {
		return null;
	}
}

function run(cmd, args, opts = {}) {
	const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
	if (r.status !== 0) fail(`${cmd} ${args.join(' ')} failed (exit ${r.status ?? r.signal})`);
}

function portFree(p) {
	return new Promise((resolve) => {
		const s = createServer();
		s.once('error', () => resolve(false));
		s.listen(p, '127.0.0.1', () => s.close(() => resolve(true)));
	});
}

/** Starts `cmd` in a process group of its own, logging to <name>.log; keeps its pid. */
function background(name, cmd, args, opts) {
	const log = openSync(at(`${name}.log`), 'a');
	const child = spawn(cmd, args, { ...opts, detached: true, stdio: ['ignore', log, log] });
	child.unref();
	writeFileSync(at(`${name}.pid`), `${child.pid}\n`);
	return child.pid;
}

async function waitFor(name, url, ok = (r) => r.status === 200, seconds = 120) {
	const until = Date.now() + seconds * 1000;
	while (Date.now() < until) {
		if (!pidOf(name)) break;
		try {
			if (ok(await fetch(url, { redirect: 'manual' }))) return;
		} catch {
			// not up yet
		}
		await new Promise((r) => setTimeout(r, 500));
	}
	let tail = '';
	try {
		tail = readFileSync(at(`${name}.log`), 'utf8')
			.split('\n')
			.slice(-30)
			.join('\n');
	} catch {
		// no log
	}
	fail(`${name} did not come up at ${url}. Its log ends:\n${tail}`);
}

/**
 * The gateway's source: this repository's packages/gateway, built each start (its packages are its
 * own, installed when its lockfile is newer than them), or the checkout named, built once.
 */
function gatewayCheckout() {
	if (ownSource && !existsSync(path.join(gatewaySource, 'package.json')))
		fail(`WHEELHOUSE_PREVIEW_GATEWAY_SRC=${ownSource} is not a gateway checkout`);
	const head = spawnSync('git', ['-C', gatewaySource, 'rev-parse', 'HEAD'], { encoding: 'utf8' });
	const commit = head.stdout?.trim() || 'unknown';
	const main = path.join(gatewaySource, 'dist', 'main.js');
	if (!ownSource) {
		const installed = path.join(gatewaySource, 'node_modules', '.package-lock.json');
		const lock = path.join(gatewaySource, 'package-lock.json');
		if (!existsSync(installed) || statSync(lock).mtimeMs > statSync(installed).mtimeMs) {
			say("installing the gateway's packages (packages/gateway)");
			run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: gatewaySource });
		}
		say('building the gateway (packages/gateway)');
		run('npm', ['run', 'build'], { cwd: gatewaySource });
	} else if (!existsSync(main)) {
		say(`building the gateway at ${commit.slice(0, 7)}`);
		run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: gatewaySource });
		run('npm', ['run', 'build'], { cwd: gatewaySource });
	}
	return { main, commit };
}

/** This file's helper (tests/helpers/preview-fleet.ts), bundled where its packages resolve. */
async function helper() {
	const out = path.join(root, 'node_modules', '.cache', `preview-fleet-${port}.mjs`);
	await build({
		entryPoints: [path.join(root, 'tests', 'helpers', 'preview-fleet.ts')],
		bundle: true,
		platform: 'node',
		format: 'esm',
		target: 'node22',
		packages: 'external',
		outfile: out,
		logLevel: 'warning'
	});
	return out;
}

/**
 * The demo owner, made before the gateway's first start (its demo then finds them by their GitHub
 * id, as it would on a later start) with a passkey only this preview holds: the demo's people
 * have none, and approving a pairing takes one.
 */
async function seedOwner(gatewayDir, run) {
	for (const [login, name] of [
		['WHEELHOUSE_PREVIEW_FLEET_AS', LOGIN],
		['WHEELHOUSE_PREVIEW_FLEET_CREW', CREW]
	])
		if (name && !PEOPLE.some(([l]) => l === name))
			fail(`${login}=${name} is not a demo person: ${PEOPLE.map(([l]) => l).join(', ')}`);
	if (CREW && CREW === LOGIN) fail('WHEELHOUSE_PREVIEW_FLEET_CREW is the captain themselves');
	const { openPglite } = await import(pathToFileURL(path.join(gatewayDir, 'dist', 'db.js')).href);
	const { Store } = await import(pathToFileURL(path.join(gatewayDir, 'dist', 'store.js')).href);
	const db = await openPglite(at('gateway-db'));
	try {
		const store = new Store(db);
		const owner = await seedPerson(store, run, LOGIN, at);
		if (CREW) await seedPerson(store, run, CREW, homeOf(true), false);
		for (const feature of SWITCHES)
			// A gateway that has no such switch (or no switches) refuses it: then it stays off.
			await db
				.query(
					'insert into feature_switches (feature, everyone, set_by, set_at) values ($1, true, $2, $3) on conflict (feature) do update set everyone = true',
					[feature, owner.id, Date.now()]
				)
				.then(() => say(`the gateway's ${feature} switch is on for everyone`))
				.catch((e) => say(`the gateway's ${feature} switch could not be set: ${e.message}`));
	} finally {
		await db.close();
	}
}

/** One demo person, found or made, with a passkey only this preview holds (in their home's passkey.json). */
async function seedPerson(store, run, login, home, recovery = true) {
	{
		const index = PEOPLE.findIndex(([l]) => l === login);
		let user = await store.getUserByGithubId(970_000_000 + index);
		if (!user) {
			user = await store.createUser(PEOPLE[index][1], false);
			await store.linkGithub(user.id, { id: 970_000_000 + index, login }, '');
		}
		const key = JSON.parse(
			run(['passkey', home('passkey.json'), 'localhost', user.webauthn_user_id]).trim()
		);
		await store.addPasskey({
			id: key.id,
			user_id: user.id,
			public_key: key.publicKey,
			counter: 0,
			transports: 'internal',
			name: 'Fleet preview'
		});
		// And one for the captain's own browser, for what the gateway asks a passkey for there
		// (launching a second mate, opening the ship): a recovery invite adds one to this account.
		if (recovery) {
			const { token } = await store.createInvite({
				kind: 'recovery',
				userId: user.id,
				note: 'npm run preview:fleet'
			});
			writeFileSync(at('passkey-invite'), `/invite/${token}\n`, { mode: 0o600 });
		}
		return user;
	}
}

function wheelhouseEnv(crew = false) {
	const at = homeOf(crew);
	const bin = at('bin');
	return {
		PATH: [
			bin,
			path.dirname(process.execPath),
			'/opt/homebrew/bin',
			'/usr/local/bin',
			'/usr/bin',
			'/bin'
		].join(path.delimiter),
		HOME: at('home'),
		LANG: env.LANG || 'en_US.UTF-8',
		TERM: 'xterm-256color',
		// Any tmux call stays on the preview's own server.
		TMUX: '',
		TMUX_TMPDIR: at('tmux'),
		WHEELHOUSE_TMUX_SOCKET: `wh-preview-fleet-${crew ? crewPort : port}`,
		WHEELHOUSE_FIRSTMATE_DIR: at('firstmate'),
		WHEELHOUSE_HOME: at('firstmate'),
		WHEELHOUSE_CONFIG_DIR: at('wh-config'),
		WHEELHOUSE_STATE_DIR: at('wh-state'),
		WHEELHOUSE_PLUGINS_DIR: at('plugins'),
		WHEELHOUSE_NM_EVIDENCE_DIR: at('none'),
		WHEELHOUSE_NM_LOGS_DIR: at('none'),
		WHEELHOUSE_NO_GH: '1',
		WHEELHOUSE_NO_USAGE: '1',
		CLAUDE_CONFIG_DIR: at('claude'),
		WHC_CONNECTOR_DIR: at('whc-connector'),
		// For the preview's stand-in agents (`vite dev` only; src/hooks.server.ts): <home>/agent-token.
		WHEELHOUSE_DEV_AGENT_TOKEN: readFileSync(at('agent-token'), 'utf8').trim()
	};
}

/** `p` with every link resolved, for a path that may not exist yet. */
function canonical(p) {
	const rest = [];
	let cur = path.resolve(p);
	while (!existsSync(cur) && path.dirname(cur) !== cur) {
		rest.unshift(path.basename(cur));
		cur = path.dirname(cur);
	}
	return path.join(realpathSync(cur), ...rest);
}

/** Refuses to go on when the preview's connector directory is this computer's real one. */
function guardConnectorDir() {
	const own = canonical(connectorDir);
	for (const home of new Set([homedir(), userInfo().homedir]))
		if (own === canonical(path.join(home, '.config', 'whc-connector')))
			fail(
				`the preview's connector directory ${connectorDir} is this computer's own Fleetyard pairing; set WHEELHOUSE_PREVIEW_FLEET_DIR to somewhere else.`
			);
}

/**
 * ssh reads ~/.ssh/config from the account's home, never $HOME, so the preview's Wheelhouse would
 * otherwise dial the captain's own Fleetyard aliases. This stand-in, first on its PATH, keeps it
 * to the preview's own ~/.ssh/config, whose ProxyCommand lines (`whc-connector ssh-setup --write`)
 * carry the preview's WHC_CONNECTOR_DIR.
 */
function sshStandIn(at) {
	const real = [
		path.dirname(process.execPath),
		'/opt/homebrew/bin',
		'/usr/local/bin',
		'/usr/bin',
		'/bin'
	]
		.map((d) => path.join(d, 'ssh'))
		.find((f) => existsSync(f));
	if (!real) fail('no ssh on this computer');
	const config = at('home', '.ssh', 'config');
	writeFileSync(config, `UserKnownHostsFile "${at('home', '.ssh', 'known_hosts')}"\n`, {
		mode: 0o600
	});
	const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
	writeFileSync(at('bin', 'ssh'), `#!/bin/sh\nexec ${q(real)} -F ${q(config)} "$@"\n`, {
		mode: 0o755
	});
}

function stopAll() {
	for (const name of PIDS) {
		const pid = pidOf(name);
		if (!pid) continue;
		try {
			process.kill(-pid, 'SIGTERM');
		} catch {
			process.kill(pid, 'SIGTERM');
		}
	}
	for (const [home, p] of [
		[at, port],
		[homeOf(true), crewPort]
	])
		if (existsSync(home('tmux')))
			spawnSync('tmux', ['-L', `wh-preview-fleet-${p}`, 'kill-server'], {
				env: { ...env, TMUX: '', TMUX_TMPDIR: home('tmux') },
				stdio: 'ignore'
			});
}

/**
 * The gateway's main.js listens on every interface; its demo signs anyone in with one click, so
 * this preload, run before it, keeps every listener it opens on this computer only.
 */
const LOOPBACK = `import net from 'node:net';
const listen = net.Server.prototype.listen;
const open = (h) => !h || h === '0.0.0.0' || h === '::';
net.Server.prototype.listen = function (...args) {
	if (typeof args[0] === 'number' || /^\\d+$/.test(String(args[0]))) {
		if (typeof args[1] !== 'string') args.splice(1, 0, '127.0.0.1');
		else if (open(args[1])) args[1] = '127.0.0.1';
	} else if (args[0] && typeof args[0] === 'object' && 'port' in args[0] && open(args[0].host)) {
		args[0] = { ...args[0], host: '127.0.0.1' };
	}
	return listen.apply(this, args);
};
`;

function ready() {
	const name = PEOPLE.find(([login]) => login === LOGIN)?.[1] ?? LOGIN;
	let invite = '';
	try {
		invite = readFileSync(at('passkey-invite'), 'utf8').trim();
	} catch {
		// an older preview's directory
	}
	say('ready.');
	console.log(`
  Wheelhouse   ${wheelhouse}/fleet${
		CREW
			? `
  Teammate     ${crewWheelhouse}/fleet  (${PEOPLE.find(([l]) => l === CREW)?.[1] ?? CREW}'s Wheelhouse)`
			: ''
	}
  Gateway      ${gateway}/demo  (one-click sign-in as any demo person; the ship is paired as ${name})${
		invite
			? `
  Your passkey ${gateway}/demo?next=${encodeURIComponent(invite)}
               (sign in as ${name}, then make a passkey in this browser, for what the gateway
               confirms with one: launching a second mate, opening the ship)`
			: ''
	}

  Everything lives in ${dir}.
  Stop it with: npm run preview:fleet:stop`);
}

/** One preview Wheelhouse's own directories and files, before it starts. */
function homeDirs(at) {
	for (const d of [
		'bin',
		'home',
		'tmux',
		'wh-config',
		'wh-state',
		'plugins',
		'none',
		'claude',
		'whc-connector'
	])
		mkdirSync(at(d), { recursive: true });
	// Fleet is off by default: the preview's own plugins file turns it on.
	writeFileSync(
		at('wh-config', 'plugins.json'),
		JSON.stringify({ plugins: { fleet: { enabled: true } } }, null, '\t') + '\n'
	);
	// Settings → Experimental, as WHEELHOUSE_PREVIEW_FEATURES asks.
	if (FEATURES.length)
		writeFileSync(
			at('wh-config', 'features.json'),
			JSON.stringify(Object.fromEntries(FEATURES.map((f) => [f, true])), null, 2) + '\n'
		);
	writeFileSync(at('agent-token'), `${randomBytes(24).toString('base64url')}\n`, { mode: 0o600 });
	// A `claude` on PATH, as the captain has, so the session is judged on the demo home's lock
	// alone: it is held, so Wheelhouse never starts a Firstmate session here.
	writeFileSync(at('bin', 'claude'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
	// The key a cloud second mate's launch links to its machine, in the preview's own ~/.ssh.
	mkdirSync(at('home', '.ssh'), { mode: 0o700 });
	run('ssh-keygen', [
		'-q',
		'-t',
		'ed25519',
		'-N',
		'',
		'-C',
		'preview-fleet',
		'-f',
		at('home', '.ssh', 'id_ed25519')
	]);
	sshStandIn(at);
}

/** Pairs one preview Wheelhouse as its demo person, serves it with `vite dev`, and runs its connector. */
async function serve(crew, bundle, runHelper) {
	const home = homeOf(crew);
	const login = crew ? CREW : LOGIN;
	const p = crew ? crewPort : port;
	const url = crew ? crewWheelhouse : wheelhouse;
	const name = crew ? 'crew-' : '';
	runHelper(['home', home('firstmate')]);
	say(`pairing the ${crew ? 'teammate’s ' : ''}demo Wheelhouse with the gateway as ${login}`);
	runHelper(
		['pair', home('wh-config'), gateway, home('passkey.json'), login, crew ? 'Crew ship' : SHIP],
		home('whc-connector')
	);
	say(`starting ${crew ? 'the teammate’s ' : ''}Wheelhouse on ${url} (Fleet on)`);
	background(
		`${name}wheelhouse`,
		path.join(root, 'node_modules', '.bin', 'vite'),
		['dev', '--host', '127.0.0.1', '--port', String(p), '--strictPort'],
		{ cwd: root, env: wheelhouseEnv(crew) }
	);
	await waitFor(`${name}wheelhouse`, `${url}/fleet`, (r) => r.status < 500);
	// The connector `wheelhouse open` runs, so the ship shows online and hears its fleet change.
	background(`${name}relay`, process.execPath, [bundle, 'relay', home('wh-config'), String(p)], {
		cwd: root,
		env: wheelhouseEnv(crew)
	});
}

async function start() {
	if (PIDS.every((name) => pidOf(name))) return ready();
	if (PIDS.some((name) => pidOf(name))) {
		say('part of an earlier preview is still running; stopping it first');
		stopAll();
	}
	for (const p of [port, gatewayPort, ...(CREW ? [crewPort] : [])])
		if (!(await portFree(p)))
			fail(
				`port ${p} is taken. Stop whatever holds it, or set WHEELHOUSE_PREVIEW_PORT / WHEELHOUSE_PREVIEW_GATEWAY_PORT / WHEELHOUSE_PREVIEW_CREW_PORT.`
			);
	guardConnectorDir();
	if (existsSync(dir) && !existsSync(at(MARKER)))
		fail(`${dir} exists and is not a Fleet preview's directory; set WHEELHOUSE_PREVIEW_FLEET_DIR.`);
	rmSync(dir, { recursive: true, force: true });
	mkdirSync(at('gateway-home'), { recursive: true });
	writeFileSync(
		at(MARKER),
		'Made by npm run preview:fleet; npm run preview:fleet:stop deletes it.\n'
	);
	homeDirs(at);
	if (CREW) homeDirs(homeOf(true));

	const { main, commit } = gatewayCheckout();
	const bundle = await helper();
	const runHelper = (args, connector = connectorDir) => {
		const r = spawnSync(process.execPath, [bundle, ...args], {
			encoding: 'utf8',
			cwd: root,
			env: { ...env, WHC_CONNECTOR_DIR: connector }
		});
		if (r.status !== 0) fail(`helper ${args[0]} failed:\n${r.stderr || r.stdout}`);
		return r.stdout;
	};
	try {
		await seedOwner(gatewaySource, runHelper);

		say(`starting the gateway (${commit.slice(0, 7)}) on ${gateway}`);
		writeFileSync(at('loopback.mjs'), LOOPBACK);
		background(
			'gateway',
			process.execPath,
			['--import', pathToFileURL(at('loopback.mjs')).href, main],
			{
				cwd: gatewaySource,
				env: {
					PATH: env.PATH,
					HOME: at('gateway-home'),
					PORT: String(gatewayPort),
					WHC_PUBLIC_URL: gateway,
					WHC_PGLITE_DIR: at('gateway-db'),
					WHC_CONNECTOR_DIR: connectorDir,
					WHC_DOCKET: 'local',
					WHC_DEMO: '1',
					WHC_PROVISIONER: 'local',
					// Fleetyard v1's console (dev.fleetyard.io's), with its hand-off pages, when asked for.
					...(env.WHEELHOUSE_PREVIEW_GATEWAY_CONSOLE
						? { WHC_CONSOLE: env.WHEELHOUSE_PREVIEW_GATEWAY_CONSOLE }
						: {}),
					// A capture host, so the demo fleet has events (packages/gateway/docs/events.md). The seal
					// key guards only this throwaway database's demo sources.
					WHC_HOOKS_HOST: 'hooks.localhost',
					WHC_HOOKS_SEAL_KEY: 'wheelhouse-preview-fleet-demo-hooks-seal-key',
					// The preview Wheelhouse, and the captain's own on its usual port, which shows it.
					WHC_DEV_FRAME_ANCESTORS: `${wheelhouse} http://localhost:${port}${CREW ? ` ${crewWheelhouse} http://localhost:${crewPort}` : ''} http://127.0.0.1:4310 http://localhost:4310`
				}
			}
		);
		await waitFor('gateway', `${gateway}/demo`);

		await serve(false, bundle, runHelper);
		if (CREW) await serve(true, bundle, runHelper);
		ready();
	} catch (e) {
		stopAll();
		throw e;
	}
}

function stop() {
	if (!existsSync(at(MARKER))) return say(`nothing to stop (no preview at ${dir})`);
	stopAll();
	rmSync(dir, { recursive: true, force: true });
	say('stopped, and its directory deleted.');
}

function status() {
	if (!existsSync(at(MARKER))) return say(`not running (no preview at ${dir})`);
	for (const name of PIDS)
		say(`${name}: ${pidOf(name) ? `running (pid ${pidOf(name)})` : 'stopped'}`);
	if (PIDS.every((name) => pidOf(name))) ready();
}

/**
 * Confirms a gateway page that asks for a passkey (a second mate's launch: the "Approve on
 * Fleetyard" link) with the preview's own, for a worker checking the flow without a browser.
 */
async function approve(url) {
	if (!pidOf('gateway')) fail('the preview is not running: npm run preview:fleet');
	if (!url?.startsWith(`${gateway}/`)) fail(`approve takes an address on ${gateway}`);
	const r = spawnSync(
		process.execPath,
		[await helper(), 'approve', url, at('passkey.json'), LOGIN],
		{ encoding: 'utf8', cwd: root, env: { ...env, WHC_CONNECTOR_DIR: connectorDir } }
	);
	if (r.status !== 0) fail(`approving ${url} failed:\n${r.stderr || r.stdout}`);
	process.stdout.write(r.stdout);
}

const command = process.argv[2] ?? 'start';
try {
	if (command === 'start') await start();
	else if (command === 'stop') stop();
	else if (command === 'status') status();
	else if (command === 'approve') await approve(process.argv[3]);
	else fail(`unknown command ${command}: use start, stop, status or approve <url>`);
} catch (e) {
	if (!(e instanceof Failed)) throw e;
	console.error(`preview:fleet: ${e.message}`);
	process.exitCode = 1;
}
