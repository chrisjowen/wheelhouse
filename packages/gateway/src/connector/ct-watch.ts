// The machine's Certificate Transparency duty (protocol.md §12.8). The operator controls the machine
// domain's DNS, so it could get a publicly trusted certificate for a machine's names with a key of its
// own. Browsers accept only certificates logged in CT, so the machine searches a CT monitor for every
// certificate covering its names and raises an alarm for any whose key it didn't make. The search goes
// from the machine to the monitor directly, never through the gateway.
import crypto from 'node:crypto';

/** How often the machine searches CT at least. */
export const CT_SEARCH_MS = 6 * 60 * 60 * 1000;
/** A monitor unreachable this long is shown as a warning. */
export const CT_WARN_MS = 24 * 60 * 60 * 1000;
/** An own key is kept this long after the last certificate for it expires. */
export const OWN_KEY_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
/** How soon after a certificate is issued the machine looks for it, and anything beside it. */
export const CT_AFTER_ISSUE_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 30_000;
/** Pages of one search before it stops and carries on from there next time. */
const MAX_PAGES = 20;

/** The machine's names (protocol.md §12.1): its label under the machine domain `m.<GATEWAY host>`. */
export interface OriginNames {
	label: string;
	domain: string;
}

/** A certificate or precertificate a CT monitor found for the machine's names. */
export interface CtCertificate {
	/** The same for a certificate and its precertificate, whichever monitor found it: the SHA-256 of issuer and serial. */
	id: string;
	names: string[];
	issuer: string;
	/** Hex, lower case; empty when the monitor gave no certificate to read it from. */
	serial: string;
	notBefore: string;
	notAfter: string;
	/** Hex SHA-256 of the DER SubjectPublicKeyInfo. */
	spkiSha256: string;
	link: string;
}

export interface CtAlarm extends CtCertificate {
	raisedAt: number;
	/** `key`: a key the machine didn't make; `domain`: a wildcard for the whole machine domain, always an alarm. */
	why: 'key' | 'domain';
}

/** What the watcher keeps across restarts. */
export interface CtState {
	alarms: CtAlarm[];
	/** Where each monitor's next search starts. */
	cursors: Record<string, string>;
	lastSearchAt?: number;
	/** The last search a monitor answered. */
	lastOkAt?: number;
	/** No monitor has answered since. */
	failingSince?: number;
	lastError?: string;
}

/** A key the machine made for its names, kept from the CSR until 30 days after its last certificate expires. */
export interface OwnKey {
	spkiSha256: string;
	madeAt: number;
	/** When the last certificate issued for this key expires. */
	expiresAt?: number;
}

export interface CtMonitor {
	name: string;
	/** Certificates covering the machine's names found after `cursor`, and where the next search starts. */
	search(names: OriginNames, cursor?: string): Promise<{ certificates: CtCertificate[]; cursor?: string }>;
}

type Fetch = typeof globalThis.fetch;

export const appName = (o: OriginNames) => `${o.label}.${o.domain}`.toLowerCase();

/** Whether a DNS name is the app name, a name under its label, or the machine domain's wildcard. */
export function coversMachine(name: string, o: OriginNames): boolean {
	const n = name.toLowerCase();
	const app = appName(o);
	return n === app || n.endsWith(`.${app}`) || n === `*.${o.domain.toLowerCase()}`;
}

export function spkiSha256(key: crypto.KeyObject | crypto.X509Certificate): string {
	const pub = key instanceof crypto.X509Certificate ? key.publicKey : key.type === 'private' ? crypto.createPublicKey(key) : key;
	return crypto.createHash('sha256').update(pub.export({ type: 'spki', format: 'der' })).digest('hex');
}

/** The machine made a key for its names (its CSR): keep it as one of its own. */
export function addOwnKey(keys: OwnKey[], spki: string, now = Date.now()): OwnKey[] {
	if (keys.some((k) => k.spkiSha256 === spki)) return keys;
	return [...keys, { spkiSha256: spki, madeAt: now }];
}

/** A certificate was issued for one of its keys: keep the key until 30 days after it expires. */
export function ownKeyCertified(keys: OwnKey[], spki: string, notAfter: number): OwnKey[] {
	return keys.map((k) => (k.spkiSha256 === spki ? { ...k, expiresAt: Math.max(k.expiresAt ?? 0, notAfter) } : k));
}

/** The own keys still kept: 30 days past the later of when each was made and its last certificate's expiry. */
export function ownKeysKept(keys: OwnKey[], now = Date.now()): OwnKey[] {
	return keys.filter((k) => Math.max(k.madeAt, k.expiresAt ?? 0) + OWN_KEY_KEEP_MS > now);
}

const certId = (issuer: string, serial: string, fallback: string) =>
	crypto.createHash('sha256').update(serial ? `${issuer}\n${serial}` : fallback).digest('hex').slice(0, 16);

/** DNS names a certificate is valid for: its SANs, or its CN when it has none. */
function certNames(cert: crypto.X509Certificate): string[] {
	const san = cert.subjectAltName;
	if (san) return san.split(', ').filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4).toLowerCase());
	const cn = /(?:^|\n)CN=([^\n]+)/.exec(cert.subject)?.[1];
	return cn ? [cn.toLowerCase()] : [];
}

/** Reads a certificate or precertificate (DER or PEM). */
export function readCertificate(raw: Buffer | string, link: string): CtCertificate {
	const cert = new crypto.X509Certificate(raw);
	const issuer = cert.issuer.split('\n').join(', ');
	const serial = cert.serialNumber.toLowerCase();
	return {
		id: certId(issuer, serial, cert.fingerprint256),
		names: certNames(cert),
		issuer,
		serial,
		notBefore: new Date(cert.validFrom).toISOString(),
		notAfter: new Date(cert.validTo).toISOString(),
		spkiSha256: spkiSha256(cert),
		link
	};
}

async function get(fetchFn: Fetch, url: string, headers: Record<string, string> = {}): Promise<Response> {
	const res = await fetchFn(url, { headers: { accept: 'application/json', ...headers }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), redirect: 'error' });
	if (!res.ok) throw new Error(`${new URL(url).host} answered ${res.status}`);
	return res;
}

interface CertSpotterIssuance {
	id: string;
	cert_sha256: string;
	pubkey_sha256: string;
	dns_names?: string[];
	issuer?: { name?: string; friendly_name?: string };
	not_before: string;
	not_after: string;
	cert_der?: string;
}

/**
 * SSLMate's Cert Spotter API (https://sslmate.com/help/reference/ct_search_api_v1): one search for the
 * app name with its subdomains and the wildcards that match it, which include `*.m.<GATEWAY host>`.
 */
export function certSpotter(opts: { fetch?: Fetch; base?: string; apiKey?: string } = {}): CtMonitor {
	const fetchFn = opts.fetch ?? globalThis.fetch;
	const base = opts.base ?? 'https://api.certspotter.com';
	const headers: Record<string, string> = opts.apiKey ? { authorization: `Bearer ${opts.apiKey}` } : {};
	return {
		name: 'certspotter',
		async search(names, cursor) {
			const certificates: CtCertificate[] = [];
			let after = cursor;
			for (let page = 0; page < MAX_PAGES; page++) {
				const q = new URLSearchParams({ domain: appName(names), include_subdomains: 'true', match_wildcards: 'true' });
				for (const e of ['dns_names', 'issuer', 'cert_der']) q.append('expand', e);
				if (after) q.set('after', after);
				const list = (await (await get(fetchFn, `${base}/v1/issuances?${q}`, headers)).json()) as CertSpotterIssuance[];
				if (!Array.isArray(list)) throw new Error('certspotter answered something other than a list');
				if (!list.length) break;
				for (const i of list) certificates.push(fromCertSpotter(i));
				after = String(list[list.length - 1]!.id);
			}
			return { certificates, cursor: after };
		}
	};
}

function fromCertSpotter(i: CertSpotterIssuance): CtCertificate {
	const link = `https://crt.sh/?sha256=${encodeURIComponent(i.cert_sha256)}`;
	if (i.cert_der) {
		const cert = readCertificate(Buffer.from(i.cert_der, 'base64'), link);
		// The names a monitor lists come from both SANs and CN; keep every one it gave.
		return { ...cert, names: [...new Set([...cert.names, ...(i.dns_names ?? []).map((n) => n.toLowerCase())])] };
	}
	const issuer = i.issuer?.name ?? i.issuer?.friendly_name ?? '';
	return {
		id: certId(issuer, '', i.cert_sha256),
		names: (i.dns_names ?? []).map((n) => n.toLowerCase()),
		issuer,
		serial: '',
		notBefore: i.not_before,
		notAfter: i.not_after,
		spkiSha256: i.pubkey_sha256,
		link
	};
}

interface CrtShEntry {
	id: number;
}

/**
 * crt.sh, the fallback: its JSON names no keys, so each certificate it hasn't returned before is
 * downloaded and read here. Three searches: the app name, names under it, and the domain wildcard.
 */
export function crtSh(opts: { fetch?: Fetch; base?: string } = {}): CtMonitor {
	const fetchFn = opts.fetch ?? globalThis.fetch;
	const base = opts.base ?? 'https://crt.sh';
	return {
		name: 'crt.sh',
		async search(names, cursor) {
			const app = appName(names);
			const since = Number(cursor ?? 0) || 0;
			const ids = new Set<number>();
			for (const q of [app, `%.${app}`, `*.${names.domain.toLowerCase()}`]) {
				const list = (await (await get(fetchFn, `${base}/?${new URLSearchParams({ q, output: 'json' })}`)).json()) as CrtShEntry[];
				if (!Array.isArray(list)) throw new Error('crt.sh answered something other than a list');
				for (const e of list) if (Number.isSafeInteger(e.id) && e.id > since) ids.add(e.id);
			}
			const certificates: CtCertificate[] = [];
			let last = since;
			for (const id of [...ids].sort((a, b) => a - b)) {
				const pem = await (await get(fetchFn, `${base}/?d=${id}`, { accept: 'application/x-pem-file' })).text();
				certificates.push(readCertificate(pem, `${base}/?id=${id}`));
				last = id;
			}
			return { certificates, cursor: last ? String(last) : cursor };
		}
	};
}

export interface CtWatchOptions {
	names: OriginNames;
	/** The keys this machine made for its names (§12.8), as kept now. */
	ownKeys: () => OwnKey[];
	/** Cert Spotter first, crt.sh when it fails. */
	monitors: CtMonitor[];
	state?: CtState;
	onState?: (state: CtState) => void;
	/** Alarms the user acknowledged here, by id: no longer logged. */
	acknowledged?: () => Iterable<string>;
	log?: (line: string) => void;
	now?: () => number;
	everyMs?: number;
}

/** What to show wherever the machine shows its pairing: unacknowledged alarms, and a warning when no monitor answers. */
export function ctReport(state: CtState | undefined, acknowledged: Iterable<string> = [], now = Date.now()): { alarms: CtAlarm[]; warning?: string } {
	const acked = new Set(acknowledged);
	const alarms = (state?.alarms ?? []).filter((a) => !acked.has(a.id));
	const failing = state?.failingSince;
	if (failing === undefined || now - failing < CT_WARN_MS) return { alarms };
	const hours = Math.floor((now - failing) / 3_600_000);
	return { alarms, warning: `no CT monitor has answered for ${hours} h${state?.lastError ? ` (${state.lastError})` : ''}; certificates for this machine's names are not being checked` };
}

export function describeAlarm(a: CtAlarm): string {
	const what = a.why === 'domain' ? 'a certificate for the whole machine domain' : 'a certificate with a key this machine did not make';
	return `${what}: ${a.names.join(', ')}; issuer ${a.issuer}; serial ${a.serial || 'unknown'}; valid ${a.notBefore} to ${a.notAfter}; ${a.link} [${a.id}]`;
}

export class CtWatch {
	private state: CtState;
	private timer?: NodeJS.Timeout;
	private nextAt = 0;
	private running?: Promise<void>;
	private stopped = true;
	private readonly now: () => number;
	private readonly log: (line: string) => void;

	constructor(private readonly opts: CtWatchOptions) {
		this.state = structuredClone(opts.state ?? { alarms: [], cursors: {} });
		this.now = opts.now ?? Date.now;
		this.log = opts.log ?? (() => {});
	}

	get current(): CtState {
		return structuredClone(this.state);
	}

	/** Searches now, then at least every 6 hours. */
	start() {
		this.stopped = false;
		this.schedule(0);
	}

	stop() {
		this.stopped = true;
		clearTimeout(this.timer);
		this.timer = undefined;
	}

	/** A certificate was just issued: search again soon, sooner than the next regular search. */
	checkSoon(delayMs = CT_AFTER_ISSUE_MS) {
		if (!this.stopped && this.now() + delayMs < this.nextAt) this.schedule(delayMs);
	}

	private schedule(delayMs: number) {
		clearTimeout(this.timer);
		this.nextAt = this.now() + delayMs;
		this.timer = setTimeout(() => {
			void this.check().finally(() => {
				if (!this.stopped) this.schedule(this.opts.everyMs ?? CT_SEARCH_MS);
			});
		}, delayMs);
		this.timer.unref();
	}

	/** One search: the first monitor that answers, judged against the machine's own keys. */
	check(): Promise<void> {
		this.running ??= this.search().finally(() => (this.running = undefined));
		return this.running;
	}

	private async search() {
		const names = this.opts.names;
		const errors: string[] = [];
		let found: { monitor: string; certificates: CtCertificate[]; cursor?: string } | undefined;
		for (const m of this.opts.monitors) {
			try {
				found = { monitor: m.name, ...(await m.search(names, this.state.cursors[m.name])) };
				break;
			} catch (err) {
				errors.push(`${m.name}: ${(err as Error).message}`);
			}
		}
		const now = this.now();
		this.state.lastSearchAt = now;
		if (found) {
			const own = new Set(this.opts.ownKeys().map((k) => k.spkiSha256));
			for (const cert of found.certificates) this.judge(cert, own, now);
			if (found.cursor) this.state.cursors[found.monitor] = found.cursor;
			this.state.lastOkAt = now;
			this.state.failingSince = undefined;
			this.state.lastError = undefined;
		} else {
			this.state.failingSince ??= now;
			this.state.lastError = errors.join('; ').slice(0, 300);
			this.log(`CT search failed: ${this.state.lastError}`);
		}
		const report = ctReport(this.state, this.opts.acknowledged?.() ?? [], now);
		if (report.alarms.length) this.log(`CT ALARM: ${report.alarms.length} certificate(s) for this machine's names that it did not ask for are unacknowledged; whc-connector status lists them`);
		if (report.warning) this.log(`CT warning: ${report.warning}`);
		this.opts.onState?.(this.current);
	}

	private judge(cert: CtCertificate, own: Set<string>, now: number) {
		const names = this.opts.names;
		if (!cert.names.some((n) => coversMachine(n, names))) return;
		const domainWildcard = cert.names.includes(`*.${names.domain.toLowerCase()}`);
		if (!domainWildcard && own.has(cert.spkiSha256)) return;
		if (this.state.alarms.some((a) => a.id === cert.id)) return;
		const alarm: CtAlarm = { ...cert, raisedAt: now, why: domainWildcard ? 'domain' : 'key' };
		this.state.alarms.push(alarm);
		this.log(`CT ALARM: ${describeAlarm(alarm)}`);
	}
}
