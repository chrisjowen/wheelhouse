import { spawn } from 'node:child_process';
import { closeSync, existsSync, openSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Command } from 'commander';
import { version } from '../../package.json';
import type { Status } from './bridge';
import { answering, runDaemon } from './daemon';
import { serveMcp } from './mcp';
import { BridgeClient } from './socket';
import { BRIDGE_DIR_ENV, BridgeStore, bridgeDir, logPath, pidPath, socketPath } from './store';

/**
 * `wheelhouse fleet-bridge …`: the Fleet bridge, which joins Infinitary to a Wheelhouse fleet
 * (docs/infinitary.md). `start` runs it in the background from the person's own terminal,
 * `run` in the foreground; `mcp` is the connection Infinitary runs; the rest ask the running
 * bridge, the same requests the Infinitary Fleet panel makes.
 */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The Infinitary Fleet panel's folder, beside dist/ in the package and in a checkout. */
export function panelFolder(): string | null {
	const here = path.dirname(fileURLToPath(import.meta.url));
	for (const up of ['..', path.join('..', '..')]) {
		const dir = path.resolve(here, up, 'infinitary', 'fleet-panel');
		if (existsSync(path.join(dir, 'manifest.json'))) return dir;
	}
	return null;
}

/** The line Infinitary's MCP form takes in "What it runs": this Node, this Wheelhouse, this directory. */
export function mcpLine(dir: string, env: NodeJS.ProcessEnv = process.env): string {
	const q = (s: string) => (/[\s"'\\]/.test(s) ? `"${s.replace(/(["\\])/g, '\\$1')}"` : s);
	const cli = process.argv[1] ? path.resolve(process.argv[1]) : 'wheelhouse';
	const own = dir === bridgeDir({ ...env, [BRIDGE_DIR_ENV]: undefined }) ? '' : ` --dir ${q(dir)}`;
	return `${q(process.execPath)} ${q(cli)} fleet-bridge${own} mcp`;
}

function describe(s: Status, line: (l: string) => void) {
	line(`running      yes (Wheelhouse ${s.version})`);
	line(
		`paired       ${s.paired ? `${s.paired.gateway} as ${s.paired.ship}${s.paired.user ? `, approved by ${s.paired.user}` : ''}` : 'no'}`
	);
	if (s.pairing)
		line(
			`pairing      open ${s.pairing.verificationUri}, type ${s.pairing.code}, pick ${s.pairing.fingerprint}`
		);
	if (s.pairingError) line(`pairing      ${s.pairingError}`);
	line(`fleet        ${s.fleet ? `${s.fleet.name} (${s.fleet.slug})` : 'none yet'}`);
	line(
		`each way     share ${s.settings.share ? 'on' : 'off'} · notifications ${s.settings.inbound ? 'on' : 'off'}${s.settings.autoHand ? ' · hands each to the first mate' : ''}`
	);
	line(
		`infinitary   ${s.infinitary.ok ? `answers (views ${s.infinitary.views})` : (s.infinitary.message ?? 'not checked yet')}`
	);
	line(`last sync    ${s.lastSync ? new Date(s.lastSync).toLocaleTimeString() : 'not yet'}`);
	for (const p of s.problems) line(`problem      ${p}`);
}

export function fleetBridgeCommand(): Command {
	const cmd = new Command('fleet-bridge')
		.description(
			'The Fleet bridge: joins Infinitary to a Wheelhouse fleet. Pairs as a ship of its own, shares what Infinitary’s first mate does, and brings the fleet’s feed, people, notifications and reviews to the Infinitary Fleet panel (docs/infinitary.md).'
		)
		.option(
			'--dir <dir>',
			`the bridge's directory (default: $${BRIDGE_DIR_ENV}, else ~/.wheelhouse/fleet-bridge)`
		);
	const dirOf = (c: Command) => {
		const d = c.optsWithGlobals().dir as string | undefined;
		return d ? path.resolve(d) : bridgeDir();
	};
	const fail = (line: string) => {
		console.error(`wheelhouse: ${line}`);
		process.exitCode = 1;
	};
	/** One request to the running bridge, or why not. */
	const ask = async <T>(dir: string, method: string, params: unknown = {}): Promise<T | null> => {
		const c = new BridgeClient(socketPath(dir));
		try {
			return await c.request<T>(method, params);
		} catch (e) {
			const err = e as NodeJS.ErrnoException;
			fail(
				err.code === 'ENOENT' || err.code === 'ECONNREFUSED'
					? 'the Fleet bridge is not running. Start it: wheelhouse fleet-bridge start'
					: err.message
			);
			return null;
		} finally {
			c.close();
		}
	};

	cmd
		.command('start')
		.description(
			'Start the bridge in the background, from your own terminal, and wait until it answers.'
		)
		.action(async (_o, c: Command) => {
			const dir = dirOf(c);
			if (await answering(dir)) return console.log(`The Fleet bridge is already running (${dir}).`);
			await new BridgeStore(dir).ensure();
			const fd = openSync(logPath(dir), 'a', 0o600);
			const child = spawn(
				process.execPath,
				[...process.execArgv, process.argv[1]!, 'fleet-bridge', '--dir', dir, 'run'],
				{ detached: true, stdio: ['ignore', fd, fd], env: process.env }
			);
			child.unref();
			closeSync(fd);
			for (let i = 0; i < 40; i++) {
				await sleep(250);
				if (await answering(dir)) {
					console.log(`The Fleet bridge is running (pid ${child.pid}, ${dir}).`);
					console.log(`Its log: ${logPath(dir)}`);
					console.log(`Infinitary's MCP connection "Fleet bridge" runs: ${mcpLine(dir)}`);
					return;
				}
			}
			fail(`the Fleet bridge did not start; see ${logPath(dir)}`);
		});

	cmd
		.command('run')
		.description('Run the bridge in the foreground until Ctrl-C.')
		.action(async (_o, c: Command) => {
			const dir = dirOf(c);
			const log = (l: string) => console.log(`${new Date().toISOString()} ${l}`);
			const { stop } = await runDaemon({ dir, version, log });
			const end = () => {
				log('stopping');
				void stop().then(() => process.exit(0));
			};
			process.on('SIGINT', end);
			process.on('SIGTERM', end);
		});

	cmd
		.command('stop')
		.description('Stop the bridge that start ran.')
		.action(async (_o, c: Command) => {
			const dir = dirOf(c);
			const pid = Number((await readFile(pidPath(dir), 'utf8').catch(() => '')).trim());
			if (!pid || !(await answering(dir))) return console.log('The Fleet bridge is not running.');
			process.kill(pid, 'SIGTERM');
			for (let i = 0; i < 40; i++) {
				await sleep(250);
				if (!(await answering(dir))) return console.log('The Fleet bridge stopped.');
			}
			fail(`the Fleet bridge (pid ${pid}) did not stop`);
		});

	cmd
		.command('status')
		.description('Where the bridge stands: its pairing, its fleet, Infinitary, and any problem.')
		.action(async (_o, c: Command) => {
			const dir = dirOf(c);
			if (!(await answering(dir))) {
				console.log('running      no (start it: wheelhouse fleet-bridge start)');
				return;
			}
			const s = await ask<Status>(dir, 'status');
			if (s) describe(s, console.log);
			console.log(`mcp          ${mcpLine(dir)}`);
		});

	cmd
		.command('pair')
		.description(
			'Pair the bridge with a gateway as a ship of its own: Fleetyard by default, or --gateway <address>, or at once with a one-time --key whpk_…'
		)
		.option('--gateway <address>', 'the gateway: fleetyard, or your team’s https address')
		.option('--key <whpk>', 'a one-time pairing key made on the gateway’s /pair page')
		.action(async (o: { gateway?: string; key?: string }, c: Command) => {
			const dir = dirOf(c);
			let s = await ask<Status>(dir, 'connect', o);
			if (!s) return;
			if (s.pairing) {
				console.log(`Open ${s.pairing.verificationUri}, signed in, and type this code:`);
				console.log(`  code         ${s.pairing.code}`);
				console.log(`  fingerprint  ${s.pairing.fingerprint}  (pick this one)`);
				console.log('Waiting for your approval…');
			}
			while (s && s.pairing) {
				await sleep(3000);
				s = await ask<Status>(dir, 'status');
			}
			if (s?.paired) console.log(`Paired with ${s.paired.gateway} as ${s.paired.ship}.`);
			else if (s?.pairingError) fail(s.pairingError);
		});

	cmd
		.command('fleets')
		.description('The fleets you are in, and whether the bridge is in each.')
		.action(async (_o, c: Command) => {
			const list = await ask<{
				fleets: { slug: string; name: string; kind: string; thisShip: boolean }[];
			}>(dirOf(c), 'fleets');
			for (const f of list?.fleets ?? [])
				console.log(
					`${f.slug.padEnd(24)} ${f.name}${f.kind === 'personal' ? ' (just you)' : ''}${f.thisShip ? '' : ' · the bridge is not in it yet'}`
				);
		});

	cmd
		.command('use')
		.argument('[fleet]', 'the fleet, by its slug')
		.description('Pick the fleet, and what goes each way.')
		.option('--invite <link>', 'join a fleet with an invite link')
		.option('--share', 'share what Infinitary’s first mate does, as ship events (the default)')
		.option('--no-share', 'share nothing')
		.option('--inbound', 'bring fleet notifications to Infinitary (the default)')
		.option('--no-inbound', 'bring none')
		.option('--auto-hand', 'hand each new notification that asks something to the first mate')
		.option('--no-auto-hand', 'hand one only when you click (the default)')
		.action(async (fleet: string | undefined, o: Record<string, unknown>, c: Command) => {
			const params: Record<string, unknown> = { fleet, invite: o.invite };
			const given = (name: string) => c.getOptionValueSource(name) === 'cli';
			if (given('share')) params.share = o.share;
			if (given('inbound')) params.inbound = o.inbound;
			if (given('autoHand')) params.autoHand = o.autoHand;
			const s = await ask<Status>(dirOf(c), 'setup', params);
			if (s) describe(s, console.log);
		});

	cmd
		.command('infinitary')
		.description(
			'Where Infinitary’s command is, when the bridge does not find it, and its data folder for a copy that is not the release’s own.'
		)
		.option('--axi <path>', 'the infinitary-axi command ("" to look for it again)')
		.option('--data <dir>', 'Infinitary’s data folder ("" for the release’s own)')
		.action(async (o: { axi?: string; data?: string }, c: Command) => {
			const s = await ask<Status>(dirOf(c), 'useInfinitary', o);
			if (s) describe(s, console.log);
		});

	cmd
		.command('sync')
		.description('Read the fleet again now.')
		.action(async (_o, c: Command) => {
			const s = await ask<Status>(dirOf(c), 'sync');
			if (s) describe(s, console.log);
		});

	cmd
		.command('unpair')
		.description('Forget the pairing here, and ask the gateway to forget the bridge too.')
		.action(async (_o, c: Command) => {
			const r = await ask<{ revoked: boolean; error: string | null }>(dirOf(c), 'disconnect');
			if (r)
				console.log(
					r.revoked ? 'Unpaired.' : `Forgotten here; the gateway said: ${r.error ?? 'nothing'}`
				);
		});

	cmd
		.command('mcp')
		.description(
			'The bridge’s MCP face over stdio: what Infinitary runs as the "Fleet bridge" connection.'
		)
		.action(async (_o, c: Command) => {
			await serveMcp(socketPath(dirOf(c)), version);
		});

	cmd
		.command('panel')
		.description(
			'Where the Infinitary Fleet panel’s folder is, to add it in Infinitary; --copy puts a copy somewhere.'
		)
		.option('--copy <dir>', 'copy the panel folder here')
		.action(async (o: { copy?: string }) => {
			const dir = panelFolder();
			if (!dir) return fail('the Fleet panel’s folder is not in this Wheelhouse');
			if (!o.copy) return console.log(dir);
			const to = path.resolve(o.copy);
			await cp(dir, to, { recursive: true });
			console.log(to);
		});

	return cmd;
}
