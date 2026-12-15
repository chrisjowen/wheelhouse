import { readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:net';
import { Bridge } from './bridge';
import { BridgeClient, serveSocket } from './socket';
import { BridgeStore, pidPath, socketPath } from './store';

/**
 * The running bridge: one per bridge directory, started by the person (`wheelhouse
 * fleet-bridge start`, or `run` in the foreground), never by Infinitary, whose command refuses
 * programs it started. It ticks, and answers its door (socket.ts) for the command line.
 */

type P = Record<string, unknown>;

/** Each request the door answers, by name. */
export function handlerFor(bridge: Bridge) {
	return async (method: string, params: unknown): Promise<unknown> => {
		const p = (typeof params === 'object' && params !== null ? params : {}) as P;
		switch (method) {
			case 'status':
				return bridge.status();
			case 'connect':
				return bridge.connect(p as { gateway?: string; key?: string });
			case 'cancelPairing':
				return bridge.cancelPairing();
			case 'fleets':
				return bridge.fleetsList();
			case 'setup':
				return bridge.setup(p as Parameters<Bridge['setup']>[0]);
			case 'useInfinitary':
				return bridge.useInfinitary(p as { axi?: string; data?: string });
			case 'sync':
				return bridge.sync();
			case 'disconnect':
				return bridge.disconnect();
			default:
				throw new Error(`The bridge has no request called ${method}.`);
		}
	};
}

/** Whether a bridge already answers at `dir`'s door. */
export async function answering(dir: string): Promise<boolean> {
	const c = new BridgeClient(socketPath(dir));
	try {
		await c.request('status', {}, 3000);
		return true;
	} catch {
		return false;
	} finally {
		c.close();
	}
}

/** Runs the bridge until a signal stops it. */
export async function runDaemon(opts: {
	dir: string;
	version: string;
	log: (line: string) => void;
}): Promise<{ server: Server; bridge: Bridge; stop: () => Promise<void> }> {
	if (await answering(opts.dir))
		throw new Error(`A Fleet bridge is already running for ${opts.dir}.`);
	const store = new BridgeStore(opts.dir);
	const bridge = new Bridge({ store, version: opts.version, log: opts.log });
	await bridge.load();
	const server = await serveSocket(socketPath(opts.dir), handlerFor(bridge));
	await writeFile(pidPath(opts.dir), String(process.pid) + '\n', { mode: 0o600 });
	bridge.start();
	opts.log(`fleet bridge ${opts.version} running, door ${socketPath(opts.dir)}`);
	const stop = async () => {
		bridge.stop();
		await new Promise<void>((r) => server.close(() => r()));
		const pid = await readFile(pidPath(opts.dir), 'utf8').catch(() => '');
		if (pid.trim() === String(process.pid)) await rm(pidPath(opts.dir), { force: true });
		await rm(socketPath(opts.dir), { force: true });
	};
	return { server, bridge, stop };
}
