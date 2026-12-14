// A small ACME client (RFC 8555) for one job: order a certificate for a machine's origin names
// (protocol.md §12.2) with DNS-01, from a request the machine signed with a key the gateway never sees.
import crypto from 'node:crypto';
import https from 'node:https';
import http from 'node:http';
import { b64u } from '../protocol.js';

/** Writes and removes the TXT records a DNS-01 challenge needs. */
export interface DnsAdapter {
	/** Publishes exactly these values as `name`'s TXT record, and resolves once the DNS serves them. */
	present(name: string, values: string[]): Promise<void>;
	/** Removes what `present` published for `name`. */
	cleanup(name: string, values: string[]): Promise<void>;
}

export interface AcmeOptions {
	/** The CA's directory URL, e.g. https://acme-v02.api.letsencrypt.org/directory. */
	directory: string;
	/** The ACME account key, ECDSA P-256; kept by the operator so the account survives restarts. */
	accountKey: crypto.KeyObject;
	/** Contact for the account, e.g. mailto:ops@example.net. */
	contact?: string[];
	/** Extra trusted roots for the CA's own HTTPS (a test CA such as Pebble). */
	ca?: string | Buffer;
	/** How long to wait for a challenge or an order before giving up. */
	timeoutMs?: number;
	pollMs?: number;
}

interface Response {
	status: number;
	headers: http.IncomingHttpHeaders;
	body: Buffer;
}

interface Authorization {
	status: string;
	identifier: { type: string; value: string };
	challenges: { type: string; url: string; token: string; status: string }[];
}

interface Order {
	status: string;
	authorizations: string[];
	finalize: string;
	certificate?: string;
	error?: { detail?: string };
}

export class AcmeError extends Error {
	constructor(message: string, readonly type?: string) {
		super(message);
	}
}

export class AcmeClient {
	private dir?: Record<string, string>;
	private nonce?: string;
	private kid?: string;
	private readonly jwk: Record<string, string>;
	private readonly thumbprint: string;

	constructor(private readonly o: AcmeOptions) {
		const { crv, kty, x, y } = crypto.createPublicKey(o.accountKey).export({ format: 'jwk' }) as Record<string, string>;
		if (kty !== 'EC' || crv !== 'P-256') throw new Error('the ACME account key must be ECDSA P-256');
		this.jwk = { crv, kty, x: x!, y: y! };
		// RFC 7638: the members in lexicographic order, no whitespace.
		this.thumbprint = b64u(crypto.createHash('sha256').update(JSON.stringify({ crv, kty, x, y })).digest());
	}

	/**
	 * Orders a certificate for `names` with the DER request `csr`, proving control of each with
	 * DNS-01 through `dns`, and resolves with the PEM chain (leaf first). Every TXT record it
	 * published is removed before it resolves or rejects.
	 */
	async order(names: string[], csr: Buffer, dns: DnsAdapter): Promise<string> {
		await this.account();
		const created = await this.post(this.url('newOrder'), { identifiers: names.map((value) => ({ type: 'dns', value })) });
		if (created.status !== 201) throw this.failure('newOrder', created);
		const orderUrl = String(created.headers.location ?? '');
		let order = json<Order>(created);

		const pending: { authz: string; challenge: string; name: string; value: string }[] = [];
		for (const url of order.authorizations) {
			const authz = json<Authorization>(await this.post(url, ''));
			if (authz.status === 'valid') continue;
			const challenge = authz.challenges.find((c) => c.type === 'dns-01');
			if (authz.status !== 'pending' || !challenge) throw new AcmeError(`authorization for ${authz.identifier.value} is ${authz.status}`);
			// A wildcard's identifier is its base name (RFC 8555 §7.1.4), so both names share one TXT name.
			const value = b64u(crypto.createHash('sha256').update(`${challenge.token}.${this.thumbprint}`).digest());
			pending.push({ authz: url, challenge: challenge.url, name: `_acme-challenge.${authz.identifier.value}`, value });
		}
		const records = new Map<string, string[]>();
		for (const p of pending) records.set(p.name, [...(records.get(p.name) ?? []), p.value]);
		try {
			for (const [name, values] of records) await dns.present(name, values);
			for (const p of pending) {
				const r = await this.post(p.challenge, {});
				if (r.status !== 200) throw this.failure('challenge', r);
			}
			for (const p of pending) {
				const authz = await this.poll<Authorization>(p.authz, (a) => a.status !== 'pending' && a.status !== 'processing');
				if (authz.status !== 'valid') throw new AcmeError(`authorization for ${authz.identifier.value} is ${authz.status}`);
			}
		} finally {
			for (const [name, values] of records) await dns.cleanup(name, values).catch(() => {});
		}

		order = await this.poll<Order>(orderUrl, (o) => o.status !== 'pending');
		if (order.status === 'ready') {
			const finalized = await this.post(order.finalize, { csr: b64u(csr) });
			if (finalized.status !== 200) throw this.failure('finalize', finalized);
			order = await this.poll<Order>(orderUrl, (o) => o.status !== 'processing' && o.status !== 'ready');
		}
		if (order.status !== 'valid' || !order.certificate) throw new AcmeError(`order is ${order.status}${order.error?.detail ? `: ${order.error.detail}` : ''}`);
		const cert = await this.post(order.certificate, '', { accept: 'application/pem-certificate-chain' });
		if (cert.status !== 200) throw this.failure('certificate', cert);
		return cert.body.toString('utf8');
	}

	private async account(): Promise<void> {
		if (this.kid) return;
		const r = await this.post(this.url('newAccount', await this.directory()), { termsOfServiceAgreed: true, ...(this.o.contact ? { contact: this.o.contact } : {}) }, {}, true);
		if (r.status !== 200 && r.status !== 201) throw this.failure('newAccount', r);
		this.kid = String(r.headers.location ?? '');
	}

	private async directory(): Promise<Record<string, string>> {
		if (!this.dir) {
			const r = await this.request('GET', this.o.directory);
			if (r.status !== 200) throw this.failure('directory', r);
			this.dir = json<Record<string, string>>(r);
		}
		return this.dir;
	}

	private url(name: string, dir = this.dir): string {
		const url = dir?.[name];
		if (typeof url !== 'string') throw new AcmeError(`the ACME directory has no ${name}`);
		return url;
	}

	/** POSTs a JWS (RFC 8555 §6.2); `''` is POST-as-GET. Retries a rejected nonce, as §6.5 asks. */
	private async post(url: string, payload: unknown, headers: Record<string, string> = {}, withJwk = false): Promise<Response> {
		for (let attempt = 0; ; attempt++) {
			const nonce = this.nonce ?? (await this.newNonce());
			this.nonce = undefined;
			const header = { alg: 'ES256', nonce, url, ...(withJwk || !this.kid ? { jwk: this.jwk } : { kid: this.kid }) };
			const protectedB64 = b64u(Buffer.from(JSON.stringify(header)));
			const payloadB64 = payload === '' ? '' : b64u(Buffer.from(JSON.stringify(payload)));
			const signature = b64u(crypto.sign('sha256', Buffer.from(`${protectedB64}.${payloadB64}`), { key: this.o.accountKey, dsaEncoding: 'ieee-p1363' }));
			const r = await this.request('POST', url, JSON.stringify({ protected: protectedB64, payload: payloadB64, signature }), { 'content-type': 'application/jose+json', ...headers });
			if (r.status === 400 && attempt < 5 && problemType(r) === 'urn:ietf:params:acme:error:badNonce') continue;
			return r;
		}
	}

	private async newNonce(): Promise<string> {
		const r = await this.request('HEAD', this.url('newNonce', await this.directory()));
		const nonce = r.headers['replay-nonce'];
		if (typeof nonce !== 'string') throw new AcmeError('the CA gave no nonce');
		return nonce;
	}

	/** POST-as-GETs `url` until `done` says so, or the timeout passes. */
	private async poll<T>(url: string, done: (v: T) => boolean): Promise<T> {
		const until = Date.now() + (this.o.timeoutMs ?? 5 * 60_000);
		for (;;) {
			const r = await this.post(url, '');
			if (r.status !== 200) throw this.failure('poll', r);
			const v = json<T>(r);
			if (done(v)) return v;
			if (Date.now() > until) throw new AcmeError('timed out waiting for the CA');
			const retry = Number(r.headers['retry-after']);
			await new Promise((resolve) => setTimeout(resolve, Number.isFinite(retry) && retry > 0 ? Math.min(retry * 1000, 10_000) : (this.o.pollMs ?? 1000)));
		}
	}

	private request(method: string, url: string, body?: string, headers: Record<string, string> = {}): Promise<Response> {
		return new Promise((resolve, reject) => {
			const u = new URL(url);
			const lib = u.protocol === 'https:' ? https : http;
			const req = lib.request(u, { method, headers: { 'user-agent': 'wheelhouse-cloud-acme', ...headers }, ...(this.o.ca ? { ca: this.o.ca } : {}), timeout: 30_000 }, (res) => {
				const chunks: Buffer[] = [];
				res.on('data', (c: Buffer) => chunks.push(c));
				res.on('end', () => {
					const nonce = res.headers['replay-nonce'];
					if (typeof nonce === 'string') this.nonce = nonce;
					resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
				});
				res.on('error', reject);
			});
			req.on('timeout', () => req.destroy(new Error('ACME request timed out')));
			req.on('error', reject);
			req.end(body);
		});
	}

	private failure(step: string, r: Response): AcmeError {
		let detail = '';
		try {
			detail = String((JSON.parse(r.body.toString('utf8')) as { detail?: unknown }).detail ?? '');
		} catch {
			// not a problem document
		}
		return new AcmeError(`ACME ${step} failed (${r.status})${detail ? `: ${detail}` : ''}`, problemType(r));
	}
}

function json<T>(r: Response): T {
	return JSON.parse(r.body.toString('utf8')) as T;
}

function problemType(r: Response): string | undefined {
	try {
		const type = (JSON.parse(r.body.toString('utf8')) as { type?: unknown }).type;
		return typeof type === 'string' ? type : undefined;
	} catch {
		return undefined;
	}
}
