// The local provisioner: hosted machines stood in on this computer, for development and tests.
// Nothing leaves this process. An instance is a record that walks EC2's states on a timer, and a
// running one is a real connector dialling in to this gateway, in front of a small page that says
// which machine it is, so Open goes through the relay exactly as it will for a real machine. It
// takes its owner's GitHub credentials as a real one does, but only notes whose they are: signing
// this computer's own gh in with them would replace the developer's.
import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Connector, newKeyPair, publicKeyB64u } from '../connector/connector.js';
import type { PinnedPasskey } from '../protocol.js';
import { BRAND } from '../brand.js';
import { answersWords, type SetupAnswers } from './agents.js';
import { SIZES, type Size } from './catalog.js';
import type { InstanceSpec, InstanceState, Provisioner } from './provisioner.js';

export interface LocalTimings {
	/** A new instance, pending to running. */
	bootMs: number;
	/** A stopped instance started again, pending to running. */
	wakeMs: number;
	/** Stopping to stopped, and shutting down to terminated. */
	haltMs: number;
}

/** Roughly a tenth of what the research measured on EC2 (72 s new, 28 s wake), so a demo moves. */
export const LOCAL_TIMINGS: LocalTimings = { bootMs: 12_000, wakeMs: 5_000, haltMs: 3_000 };

interface Instance {
	spec: InstanceSpec;
	state: InstanceState;
	/** Where the current transition ends, and when. */
	next?: { state: InstanceState; at: number };
}

export class LocalProvisioner implements Provisioner {
	readonly kind = 'local';
	private instances = new Map<string, Instance>();

	constructor(
		private timings: LocalTimings = LOCAL_TIMINGS,
		private now: () => number = Date.now
	) {}

	get expected() {
		return { createMs: this.timings.bootMs, startMs: this.timings.wakeMs };
	}

	private move(i: Instance, through: InstanceState, to: InstanceState, ms: number) {
		i.state = through;
		i.next = { state: to, at: this.now() + ms };
	}

	private get(id: string): Instance | undefined {
		const i = this.instances.get(id);
		if (i?.next && this.now() >= i.next.at) {
			i.state = i.next.state;
			i.next = undefined;
		}
		return i;
	}

	async create(spec: InstanceSpec): Promise<string> {
		const id = `local-${crypto.randomBytes(6).toString('hex')}`;
		const i: Instance = { spec, state: 'pending' };
		this.move(i, 'pending', 'running', this.timings.bootMs);
		this.instances.set(id, i);
		return id;
	}

	async start(id: string) {
		const i = this.adopt(id);
		if (i.state === 'stopped') this.move(i, 'pending', 'running', this.timings.wakeMs);
	}

	async stop(id: string) {
		const i = this.adopt(id);
		if (i.state === 'running' || i.state === 'pending') this.move(i, 'stopping', 'stopped', this.timings.haltMs);
	}

	async destroy(id: string) {
		const i = this.adopt(id);
		if (i.state !== 'terminated') this.move(i, 'shutting-down', 'terminated', this.timings.haltMs);
	}

	async state(id: string): Promise<InstanceState | undefined> {
		return this.adopt(id).state;
	}

	/**
	 * Instances live only in this process. After a restart the gateway still lists the machines it
	 * made, so each comes back stopped, as a real one would be after a while unused.
	 */
	private adopt(id: string): Instance {
		const known = this.get(id);
		if (known) return known;
		const i: Instance = { spec: { machineId: '', userId: '', name: id, size: 'small', region: '', token: '', answers: null, pins: [] }, state: 'stopped' };
		this.instances.set(id, i);
		return i;
	}
}

export interface StandInOptions {
	/** The gateway's own origin, which the stand-in's connector dials. */
	gateway: string;
	/**
	 * Makes the stand-in's key a device of the machine's owner, as the provisioning token will for a
	 * real machine, and returns the device's id and the owner's passkeys it pins, as a real machine's
	 * user data hands them over.
	 */
	register(machineId: string, publicKey: string): Promise<{ deviceId: string; pins: PinnedPasskey[] }>;
	lookup?: http.RequestOptions['lookup'];
	log?: (line: string) => void;
}

interface StandIn {
	connector: Connector;
	server: http.Server;
	deviceId: string;
	/** The GitHub login it was handed credentials for, if any. */
	github: { login?: string };
}

interface StandInMachine {
	id: string;
	name: string;
	size: Size;
	answers: SetupAnswers | null;
}

/** The software side of local instances: a connector and a page per running machine. */
export class StandIns {
	private up = new Map<string, StandIn>();
	private starting = new Map<string, Promise<void>>();

	constructor(private o: StandInOptions) {}

	isUp(machineId: string) {
		return this.up.has(machineId);
	}

	/** The GitHub login a running stand-in holds credentials for. */
	githubLogin(machineId: string): string | undefined {
		return this.up.get(machineId)?.github.login;
	}

	/** Brings the machine's connector up, once. */
	start(m: StandInMachine): Promise<void> {
		if (this.up.has(m.id)) return Promise.resolve();
		let p = this.starting.get(m.id);
		if (!p) {
			p = this.bringUp(m).finally(() => this.starting.delete(m.id));
			this.starting.set(m.id, p);
		}
		return p;
	}

	private async bringUp(m: StandInMachine) {
		const github: StandIn['github'] = {};
		const server = http.createServer((req, res) => {
			res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
			res.end(standInPage(m, req.url ?? '/', github.login));
		});
		await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
		const app = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		// A fresh key each time it comes up: a real machine's key lives on its disk, a stand-in's only
		// in this process.
		const { privateKey } = newKeyPair();
		let deviceId: string;
		let pins: PinnedPasskey[];
		try {
			({ deviceId, pins } = await this.o.register(m.id, publicKeyB64u(privateKey)));
		} catch (err) {
			server.close();
			throw err;
		}
		const connector = new Connector({
			gateway: this.o.gateway,
			app,
			privateKey,
			deviceId,
			pins,
			machineId: m.id,
			name: m.name,
			platform: 'Local stand-in',
			protocol: 2,
			agent: { name: BRAND.app, version: 'local' },
			activity: () => ({ cpu: 0, tasks: 0, homes: [] }),
			lookup: this.o.lookup,
			log: this.o.log,
			github: {
				store: async (g) => {
					github.login = g.login;
				},
				forget: async () => {
					github.login = undefined;
				}
			}
		});
		this.up.set(m.id, { connector, server, deviceId, github });
		void connector.run().catch((err) => this.o.log?.(`stand-in ${m.name}: ${(err as Error).message}`));
	}

	/** Takes the machine's connector down, as stopping the instance does. */
	async stop(machineId: string) {
		await this.starting.get(machineId)?.catch(() => {});
		const s = this.up.get(machineId);
		if (!s) return;
		this.up.delete(machineId);
		s.connector.stop();
		s.server.closeAllConnections();
		await new Promise<void>((r) => s.server.close(() => r()));
	}

	async close() {
		await Promise.all([...this.up.keys()].map((id) => this.stop(id)));
	}
}

/** What opening a stand-in shows: which machine it is, and that it stands in for the real one. */
function standInPage(m: StandInMachine, path: string, githubLogin: string | undefined): string {
	const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
	const { name } = m;
	const s = SIZES[m.size];
	const setup = m.answers
		? `<p>On the real machine, ${BRAND.app}'s setup opens here first, already set to <strong>${esc(answersWords(m.answers))}</strong>, and asks only for the sign-in.</p>`
		: '';
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(name)} · ${BRAND.app}</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1118;color:#eef1f3;font:16px/1.6 ui-sans-serif,system-ui,sans-serif}
main{max-width:34rem;padding:2rem;border:1px solid #1b2633;border-radius:.5rem;background:#111b26}
h1{font:400 2rem/1.1 Georgia,serif;margin:0 0 .5rem}em{color:#e8b04a}p{color:#8e9aa6}code{color:#3cc6a8}</style></head>
<body><main><h1><em>${esc(name)}</em></h1>
<p>A local stand-in for a ${s.label.toLowerCase()} hosted machine (${s.vcpu} vCPU, ${s.memoryGb} GB). You reached it through the gateway's relay, the way you will reach the real one; there, ${BRAND.app} loads here.</p>${setup}
<p data-github>${githubLogin ? `GitHub: <strong>signed in as ${esc(githubLogin)}</strong>. On the real machine, <code>gh</code> and git are signed in with your GitHub account.` : 'GitHub: not signed in yet.'}</p>
<p>Path: <code>${esc(path)}</code></p></main></body></html>`;
}
