// A paired computer's side of mate links (protocol.md §6.9, §6.10): the machines API, signed with
// this computer's device key, and a dial that joins a byte stream to one hosted machine's SSH server
// to a pair of local streams (an OpenSSH ProxyCommand's standard input and output).
import crypto from 'node:crypto';
import type http from 'node:http';
import type { Readable, Writable } from 'node:stream';
import { WebSocket, type RawData } from 'ws';
import { LIMITS, b64u, dialMessage, fingerprint, hostKeysMessage, machinesMessage, mateDialMessage, sign, verify } from '../protocol.js';
import { localhostLookup, postJson } from './connector.js';

/** A computer its owner paired: the gateway it is paired with, and its device key. */
export interface Computer {
	gateway: string;
	deviceId: string;
	privateKey: crypto.KeyObject;
	lookup?: http.RequestOptions['lookup'];
}

/** A hosted machine as the machines API describes it (src/matelink.ts MachineInfo). */
export interface Machine {
	id: string;
	name: string;
	slug: string;
	state: string;
	phase?: string;
	reachable: boolean;
	ssh: boolean | null;
	keysReady: boolean;
	matesRefused: string | null;
	hostKeys: string[];
	hostKeysSig: string | null;
	deviceKey: string | null;
	targetEncryptionKey?: string | null;
	targetEncryptionKeySig?: string | null;
	targetEncryptionKeyFingerprint?: string | null;
	plan: string;
	size: string;
	region: string;
}

/** The gateway said no: `code` says why (protocol.md §6.9), `state` the machine's state when that is why. */
export class MateError extends Error {
	constructor(
		readonly code: string,
		message: string,
		readonly state?: string
	) {
		super(message);
	}
}

/** One signed request to the machines API (§6.10). */
export async function machinesCall(c: Computer, action: string, fields: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
	const request = JSON.stringify({ action, ...fields, ts: Date.now(), nonce: b64u(crypto.randomBytes(18)) });
	const r = await postJson(c.gateway, '/v1/machines', { deviceId: c.deviceId, request, sig: sign(c.privateKey, machinesMessage(request)) }, c.lookup);
	if (r.status !== 200) {
		throw new MateError(String(r.data.error ?? 'error'), String(r.data.message ?? `the gateway answered ${r.status}`), typeof r.data.state === 'string' ? r.data.state : undefined);
	}
	return r.data;
}

export const listMachines = async (c: Computer) => (await machinesCall(c, 'list')).machines as Machine[];
export const machineCall = async (c: Computer, action: 'status' | 'start' | 'stop', machine: string) => (await machinesCall(c, action, { machine })).machine as Machine;

/**
 * Starts a machine if it is stopped and waits until a dial can reach it: running, its connector
 * online, carrying SSH and holding the owner's mate keys. Throws after `timeoutMs`.
 */
export async function wake(c: Computer, machine: string, o: { timeoutMs?: number; intervalMs?: number; log?: (line: string) => void } = {}): Promise<Machine> {
	const deadline = Date.now() + (o.timeoutMs ?? 5 * 60_000);
	let m = await machineCall(c, 'status', machine);
	let asked = false;
	for (;;) {
		if (m.reachable && m.ssh && m.keysReady) return m;
		if (m.state === 'stopped' && !asked) {
			o.log?.(`starting ${m.name}`);
			m = await machineCall(c, 'start', machine);
			asked = true;
			continue;
		}
		if (['deleting', 'deleted', 'failed'].includes(m.state)) throw new MateError('not_running', `${m.name} is ${m.state}.`, m.state);
		if (m.reachable && m.ssh === false) throw new MateError('no_ssh', `${m.name} does not carry SSH: its connector needs updating.`);
		if (m.reachable && m.matesRefused) {
			throw new MateError('mates_refused', `${m.name} refused your latest approval (${m.matesRefused}). If it does not trust the passkey you signed with, update its trusted passkeys on Machines with one it does.`, m.state);
		}
		if (Date.now() > deadline) {
			const why = !m.reachable ? `is still ${m.state}` : m.ssh === null ? 'is still connecting' : 'has not let this computer in: approve it on Account with your passkey';
			throw new MateError('timeout', `${m.name} ${why}; giving up.`, m.state);
		}
		await new Promise((r) => setTimeout(r, o.intervalMs ?? 3000));
		m = await machineCall(c, 'status', machine);
	}
}

/**
 * A machine's SSH host keys, once its own device key's signature over them checks (§6.8): the
 * gateway relays them but can't swap them. `trusted` is the device key this computer saw for it
 * before, if any; the first time, it takes the one the gateway names.
 */
export function checkedHostKeys(m: Machine, trusted?: string): string[] {
	if (!m.hostKeys.length) throw new MateError('no_host_keys', `${m.name} has not reported its SSH host keys; start it (or run this with --wake)`);
	if (!m.deviceKey || !m.hostKeysSig) throw new MateError('unsigned', `${m.name} has not signed its SSH host keys: its connector needs updating.`);
	if (trusted && trusted !== m.deviceKey) {
		throw new MateError('key_changed', `${m.name}'s device key is ${fingerprint(m.deviceKey)}, not ${fingerprint(trusted)} as before. Not saving its SSH host keys.`);
	}
	if (!verify(m.deviceKey, hostKeysMessage(m.id, m.hostKeys), m.hostKeysSig)) throw new MateError('bad_signature', `${m.name}'s SSH host keys are not signed by its device key. Not saving them.`);
	return m.hostKeys;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Dials one of the owner's hosted machines (§6.9) and joins its SSH server to `input` and `output`
 * until either side closes. Resolves on a clean close; throws a MateError when refused or cut off.
 * The dial carries this computer's signature for that machine (§6.8), which the machine checks
 * itself; a name is looked up first, since the machine knows itself by its id.
 */
export async function dial(c: Computer, machine: string, io: { input: Readable; output: Writable }): Promise<void> {
	const id = UUID.test(machine) ? machine : (await machineCall(c, 'status', machine)).id;
	const ts = Date.now();
	const nonce = b64u(crypto.randomBytes(18));
	const machineAuth = { ts, nonce, sig: sign(c.privateKey, mateDialMessage(id, c.deviceId, ts, nonce)) };
	return new Promise((resolve, reject) => {
		const url = new URL('/v1/dial', c.gateway);
		url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
		const ws = new WebSocket(url, {
			perMessageDeflate: false,
			maxPayload: LIMITS.maxWsMessage,
			lookup: c.lookup ?? localhostLookup
		} as unknown as ConstructorParameters<typeof WebSocket>[2]);
		let refusal: MateError | undefined;
		let opened = false;
		let inputEnded = false;
		io.output.on('error', () => ws.close(1000));

		const onInput = (chunk: Buffer) => {
			for (let off = 0; off < chunk.length; off += LIMITS.maxFrame) ws.send(chunk.subarray(off, off + LIMITS.maxFrame), { binary: true }, sent);
			if (ws.bufferedAmount > LIMITS.window) io.input.pause();
		};
		const sent = () => {
			if (ws.bufferedAmount <= LIMITS.window && io.input.isPaused() && !inputEnded) io.input.resume();
		};
		const onInputEnd = () => {
			inputEnded = true;
			if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ t: 'end' }));
		};

		ws.on('message', (data: RawData, isBinary: boolean) => {
			const buf = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
			if (isBinary) {
				if (!opened) return ws.close(4400);
				if (!io.output.write(buf)) {
					ws.pause();
					io.output.once('drain', () => ws.resume());
				}
				return;
			}
			let msg: Record<string, unknown>;
			try {
				msg = JSON.parse(buf.toString('utf8'));
			} catch {
				return ws.close(4400);
			}
			switch (msg.t) {
				case 'hello':
					ws.send(JSON.stringify({ t: 'dial', deviceId: c.deviceId, machine: id, sig: sign(c.privateKey, dialMessage(String(msg.nonce), c.deviceId, id)), machineAuth }));
					return;
				case 'refused':
					refusal = new MateError(String(msg.code ?? 'refused'), String(msg.message ?? 'The gateway refused the connection.'), typeof msg.state === 'string' ? msg.state : undefined);
					return;
				case 'open':
					opened = true;
					io.input.on('data', onInput);
					io.input.once('end', onInputEnd);
					io.input.resume();
					return;
				case 'end':
					io.output.end();
					return;
			}
		});
		ws.on('close', (code: number, reason: Buffer) => {
			io.input.off('data', onInput);
			io.input.off('end', onInputEnd);
			io.input.pause();
			if (code === 1000 && opened) return resolve();
			reject(refusal ?? new MateError(code === 1012 ? 'machine_offline' : 'closed', code === 1012 ? 'The machine went offline.' : `The connection closed (${code}${reason.length ? ` ${reason.toString('utf8')}` : ''}).`));
		});
		ws.on('error', (err) => reject(refusal ?? new MateError('unreachable', `Could not reach ${c.gateway}: ${err.message}`)));
	});
}
