import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import type { KnowledgeUsageEvent } from '../../knowledge';
import type { KnowledgeGrant, KnowledgeStore } from './knowledge';
import { classifyCall } from './knowledge-usage';

/**
 * `wheelhouse knowledge mcp <team>`: the MCP server Claude Code starts for a
 * team's Docket (registered as `docket-<team>`, knowledge.ts). It speaks MCP's
 * stdio transport to Claude Code, one JSON-RPC message a line, and passes each
 * message to the team's endpoint on the gateway (Streamable HTTP, one message
 * a POST, answered with JSON: wheelhouse-cloud docs/protocol.md §6.13), with
 * the team's current token, read from the connector's store at the call. The
 * token goes to that endpoint only, and never to Claude Code, stdout or stderr.
 *
 * A token the endpoint refuses (401) is read again, in case the gateway has
 * replaced it since; if it has not, the bridge asks the connector's process
 * for fresh ones and waits a little for them. Access that went (403), or a
 * team the gateway does not know, answers the call with an error saying so.
 *
 * Each tool call it passes on is counted through `usage` (knowledge-usage.ts):
 * the kind of call and whether it found or filed anything, never its content.
 */

export interface BridgeOptions {
	store: KnowledgeStore;
	team: string;
	stdin: Readable;
	stdout: Writable;
	/** Lines for the captain, never with a token in them. */
	log?: (line: string) => void;
	fetch?: typeof fetch;
	/** How long to wait for a fresh token after asking for one. */
	refreshWaitMs?: number;
	/** How often to look for it meanwhile. */
	refreshPollMs?: number;
	/** How long one call may take. */
	callTimeoutMs?: number;
	now?: () => number;
	/** Counts a tool call it passed on; a failure to count never fails the call. */
	usage?: (e: KnowledgeUsageEvent) => Promise<void> | void;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** JSON-RPC's error for a call this bridge could not pass on. */
const UNAVAILABLE = -32000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class KnowledgeBridge {
	private cached: { tokenId: string; token: string } | null = null;
	/** The protocol version the session settled on, sent with every later call. */
	private protocol: string | null = null;
	private readonly fetch: typeof fetch;

	constructor(private o: BridgeOptions) {
		this.fetch = o.fetch ?? fetch;
	}

	private log(line: string) {
		this.o.log?.(`docket-${this.o.team}: ${line}`);
	}

	private async grant(): Promise<KnowledgeGrant | null> {
		const r = await this.o.store.read();
		return r.grants.find((g) => g.team.slug === this.o.team) ?? null;
	}

	/** The team's grant and token, read again when the grant's token changed. */
	private async credential(
		fresh = false
	): Promise<{ grant: KnowledgeGrant; token: string } | null> {
		const grant = await this.grant();
		if (!grant) return null;
		if (!fresh && this.cached?.tokenId === grant.tokenId)
			return { grant, token: this.cached.token };
		const token = await this.o.store.token(this.o.team);
		if (!token) return null;
		this.cached = { tokenId: grant.tokenId, token };
		return { grant, token };
	}

	/** After a 401: a token the gateway has sent since, else one asked for and waited on. */
	private async replaced(
		refused: string
	): Promise<{ grant: KnowledgeGrant; token: string } | null> {
		const now = await this.credential(true);
		if (now && now.grant.tokenId !== refused) return now;
		await this.o.store.askRefresh(this.o.team).catch(() => {});
		const wait = this.o.refreshWaitMs ?? 15_000;
		const step = this.o.refreshPollMs ?? 500;
		for (let waited = 0; waited < wait; waited += step) {
			await sleep(step);
			const c = await this.credential(true);
			if (!c) return null;
			if (c.grant.tokenId !== refused) return c;
		}
		return null;
	}

	private post(url: string, token: string, body: string): Promise<Response> {
		return this.fetch(url, {
			method: 'POST',
			headers: {
				authorization: `Bearer ${token}`,
				'content-type': 'application/json',
				accept: 'application/json, text/event-stream',
				...(this.protocol ? { 'mcp-protocol-version': this.protocol } : {})
			},
			body,
			redirect: 'error',
			signal: AbortSignal.timeout(this.o.callTimeoutMs ?? 60_000)
		});
	}

	/** One message from Claude Code: its answers, if any, to write back. */
	async handle(message: Obj): Promise<Obj[]> {
		const id = message.id;
		const isRequest = id !== undefined && id !== null && typeof message.method === 'string';
		const fail = (text: string): Obj[] =>
			isRequest ? [{ jsonrpc: '2.0', id, error: { code: UNAVAILABLE, message: text } }] : [];
		let cred = await this.credential();
		if (!cred) {
			return fail(
				`Wheelhouse has no access to team ${this.o.team}’s knowledge now. See Fleet → Knowledge in Wheelhouse.`
			);
		}
		const body = JSON.stringify(message);
		let res: Response;
		try {
			res = await this.post(cred.grant.url, cred.token, body);
			if (res.status === 401) {
				await res.body?.cancel();
				this.log('its token was refused; asking Wheelhouse for a fresh one.');
				cred = await this.replaced(cred.grant.tokenId);
				if (!cred) {
					return fail(
						'The team’s knowledge refused this ship’s token, and no fresh one came. Is Wheelhouse connected to its fleet? See Fleet → Knowledge.'
					);
				}
				res = await this.post(cred.grant.url, cred.token, body);
			}
		} catch (e) {
			const why = (e as Error).name === 'TimeoutError' ? 'it took too long' : (e as Error).message;
			return fail(`Could not reach the team’s knowledge on the gateway: ${why}.`);
		}
		if (res.status === 202) return [];
		if (res.status !== 200) {
			const text = await res.text().catch(() => '');
			const said = res.status === 403 && /withdrawn/.test(text);
			const why =
				res.status === 401
					? 'the gateway refused this ship’s token'
					: said
						? `this ship’s access to team ${this.o.team} was taken away`
						: res.status === 404
							? `the gateway has no team ${this.o.team} for this ship`
							: res.status === 413
								? 'the message is over the gateway’s 256 KB'
								: res.status === 429
									? 'this ship made too many knowledge calls; try again in a few minutes'
									: `the gateway answered ${res.status}`;
			return fail(`The team’s knowledge could not take this call: ${why}.`);
		}
		const type = res.headers.get('content-type') ?? '';
		const text = await res.text();
		const answers: Obj[] = [];
		const take = (raw: string) => {
			try {
				const v: unknown = JSON.parse(raw);
				for (const m of Array.isArray(v) ? v : [v]) if (isObj(m)) answers.push(m);
			} catch {
				/* not JSON: nothing to pass on */
			}
		};
		if (type.includes('text/event-stream')) {
			for (const line of text.split(/\r?\n/))
				if (line.startsWith('data:')) take(line.slice(5).trim());
		} else take(text);
		if (message.method === 'initialize') {
			const answer = answers.find((a) => a.id === id);
			const v = isObj(answer?.result) ? answer.result.protocolVersion : null;
			if (typeof v === 'string' && v.length <= 40) this.protocol = v;
		}
		if (!answers.length)
			return fail('The team’s knowledge answered with nothing this bridge could read.');
		return answers;
	}

	/** Counts one call and its answers, when it is a tool call worth counting. */
	private count(message: Obj, answers: Obj[]) {
		if (!this.o.usage) return;
		const e = classifyCall(this.o.team, message, answers, new Date(this.o.now?.() ?? Date.now()));
		if (!e) return;
		try {
			void Promise.resolve(this.o.usage(e)).catch(() => {});
		} catch {
			/* counting is best effort */
		}
	}

	/** Serve Claude Code until its end of stdin closes. */
	async serve(): Promise<void> {
		const lines = createInterface({ input: this.o.stdin, crlfDelay: Infinity });
		const pending = new Set<Promise<void>>();
		const write = (m: Obj) => this.o.stdout.write(JSON.stringify(m) + '\n');
		for await (const line of lines) {
			if (!line.trim()) continue;
			let parsed: unknown;
			try {
				parsed = JSON.parse(line);
			} catch {
				write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
				continue;
			}
			for (const m of Array.isArray(parsed) ? parsed : [parsed]) {
				if (!isObj(m)) continue;
				// Calls run side by side, as Claude Code may send them; each answer is one line.
				const p = this.handle(m)
					.then((out) => {
						out.forEach(write);
						this.count(m, out);
					})
					.catch((e: unknown) => this.log(`a call failed: ${(e as Error).message}`))
					.finally(() => pending.delete(p));
				pending.add(p);
			}
		}
		await Promise.all(pending);
	}
}
