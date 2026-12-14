// The machine's Certificate Transparency watch (protocol.md §12.8): a certificate for its names whose
// key it didn't make raises an alarm; its own keys stay quiet; a monitor out for a day is a warning.
import crypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	CT_WARN_MS,
	CtWatch,
	OWN_KEY_KEEP_MS,
	addOwnKey,
	certSpotter,
	coversMachine,
	crtSh,
	ctReport,
	ownKeyCertified,
	ownKeysKept,
	readCertificate,
	spkiSha256,
	type CtCertificate,
	type CtMonitor,
	type CtState,
	type OwnKey
} from '../src/connector/ct-watch.js';

const names = { label: 'abcdefghijklmnopqrst', domain: 'm.gateway.example.net' };
const app = 'abcdefghijklmnopqrst.m.gateway.example.net';

// ---- a minimal X.509 (DER) writer, so tests read real certificates without a CA ----

function tlv(tag: number, ...parts: Buffer[]): Buffer {
	const body = Buffer.concat(parts);
	const n = body.length;
	const len = n < 0x80 ? Buffer.from([n]) : n < 0x100 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 0xff]);
	return Buffer.concat([Buffer.from([tag]), len, body]);
}
const seq = (...p: Buffer[]) => tlv(0x30, ...p);
function oid(dotted: string): Buffer {
	const [a, b, ...rest] = dotted.split('.').map(Number);
	const bytes = [a! * 40 + b!];
	for (const v of rest) {
		const out = [v & 0x7f];
		for (let x = v >> 7; x; x >>= 7) out.unshift((x & 0x7f) | 0x80);
		bytes.push(...out);
	}
	return tlv(0x06, Buffer.from(bytes));
}
const name = (cn: string) => seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(cn)))));
const utc = (d: Date) => tlv(0x17, Buffer.from(d.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
/** A positive INTEGER's minimal DER content. */
function integer(n: number): Buffer {
	const hex = n.toString(16);
	const b = Buffer.from(hex.length % 2 ? `0${hex}` : hex, 'hex');
	return b[0]! & 0x80 ? Buffer.concat([Buffer.from([0]), b]) : b;
}
const ecdsaSha256 = seq(oid('1.2.840.10045.4.3.2'));

const issuerKey = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;

function certificate(o: { key: crypto.KeyObject; names: string[]; serial: number; issuer?: string; notAfter?: Date }): Buffer {
	const sans = seq(...o.names.map((n) => tlv(0x82, Buffer.from(n))));
	const tbs = seq(
		tlv(0xa0, tlv(0x02, Buffer.from([2]))),
		tlv(0x02, integer(o.serial)),
		ecdsaSha256,
		name(o.issuer ?? 'Example Test CA'),
		seq(utc(new Date('2026-11-01T00:00:00Z')), utc(o.notAfter ?? new Date('2027-01-30T00:00:00Z'))),
		name(o.names[0]!),
		crypto.createPublicKey(o.key).export({ type: 'spki', format: 'der' }),
		tlv(0xa3, seq(seq(oid('2.5.29.17'), tlv(0x04, sans))))
	);
	return seq(tbs, ecdsaSha256, tlv(0x03, Buffer.from([0]), crypto.sign('sha256', tbs, { key: issuerKey, dsaEncoding: 'der' })));
}

const newKey = () => crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey;
const ownKey = newKey();
const attackerKey = newKey();
const own: OwnKey[] = [{ spkiSha256: spkiSha256(ownKey), madeAt: Date.parse('2026-11-01T00:00:00Z') }];

const cert = (key: crypto.KeyObject, serial: number, certNames = [app, `*.${app}`], issuer?: string) =>
	readCertificate(certificate({ key, names: certNames, serial, issuer }), `https://crt.sh/?id=${serial}`);

/** A monitor that answers what the test hands it, or fails. */
function fakeMonitor(name: string, answers: (CtCertificate[] | Error)[]): CtMonitor & { calls: (string | undefined)[] } {
	const calls: (string | undefined)[] = [];
	return {
		name,
		calls,
		async search(_names, cursor) {
			calls.push(cursor);
			const a = answers.shift() ?? [];
			if (a instanceof Error) throw a;
			return { certificates: a, cursor: `${name}-${calls.length}` };
		}
	};
}

function watch(monitors: CtMonitor[], extra: Partial<ConstructorParameters<typeof CtWatch>[0]> = {}) {
	const lines: string[] = [];
	let now = Date.parse('2026-11-28T00:00:00Z');
	const w = new CtWatch({ names, ownKeys: () => own, monitors, log: (l) => lines.push(l), now: () => now, ...extra });
	return { w, lines, advance: (ms: number) => (now += ms), now: () => now };
}

afterEach(() => vi.useRealTimers());

describe('which names are the machine’s', () => {
	it('covers the app name, names under its label and the machine domain wildcard, nothing else', () => {
		expect(coversMachine(app, names)).toBe(true);
		expect(coversMachine(`*.${app}`, names)).toBe(true);
		expect(coversMachine(`P5173.${app.toUpperCase()}`, names)).toBe(true);
		expect(coversMachine('*.m.gateway.example.net', names)).toBe(true);
		expect(coversMachine('otherlabelotherlabel.m.gateway.example.net', names)).toBe(false);
		expect(coversMachine(`x${app}`, names)).toBe(false);
		expect(coversMachine('*.gateway.example.net', names)).toBe(false);
	});
});

describe('the CT watch', () => {
	it('stays quiet for certificates with its own keys', async () => {
		const { w, lines } = watch([fakeMonitor('certspotter', [[cert(ownKey, 1), cert(ownKey, 2, [`p5173.${app}`])]])]);
		await w.check();
		expect(w.current.alarms).toEqual([]);
		expect(w.current.lastOkAt).toBeDefined();
		expect(lines.filter((l) => l.includes('ALARM'))).toEqual([]);
	});

	it('raises an alarm for its app name with a key it did not make, with names, issuer, serial, validity and a link', async () => {
		const states: CtState[] = [];
		const { w, lines } = watch([fakeMonitor('certspotter', [[cert(ownKey, 1), cert(attackerKey, 0x0bad, [app], 'Rogue CA')]])], { onState: (s) => states.push(s) });
		await w.check();
		const [alarm] = w.current.alarms;
		expect(w.current.alarms).toHaveLength(1);
		expect(alarm).toMatchObject({
			why: 'key',
			names: [app],
			issuer: 'CN=Rogue CA',
			serial: '0bad',
			notBefore: '2026-11-01T00:00:00.000Z',
			notAfter: '2027-01-30T00:00:00.000Z',
			spkiSha256: spkiSha256(attackerKey),
			link: 'https://crt.sh/?id=2989'
		});
		expect(lines.some((l) => l.startsWith('CT ALARM: a certificate with a key this machine did not make') && l.includes('serial 0bad') && l.includes('Rogue CA'))).toBe(true);
		expect(states.at(-1)?.alarms).toHaveLength(1);
	});

	it('raises an alarm for a wildcard or preview name under its label with a foreign key', async () => {
		const { w } = watch([fakeMonitor('certspotter', [[cert(attackerKey, 10, [`*.${app}`]), cert(attackerKey, 11, [`p8080.${app}`])]])]);
		await w.check();
		expect(w.current.alarms.map((a) => a.serial)).toEqual(['0a', '0b']);
	});

	it('always raises an alarm for a certificate covering the whole machine domain, even with its own key', async () => {
		const { w } = watch([fakeMonitor('certspotter', [[cert(ownKey, 20, ['*.m.gateway.example.net'])]])]);
		await w.check();
		expect(w.current.alarms).toMatchObject([{ why: 'domain', names: ['*.m.gateway.example.net'] }]);
	});

	it('ignores certificates for names that are not its own', async () => {
		const { w } = watch([fakeMonitor('certspotter', [[cert(attackerKey, 30, ['otherlabelotherlabel.m.gateway.example.net']), cert(attackerKey, 31, ['*.gateway.example.net'])]])]);
		await w.check();
		expect(w.current.alarms).toEqual([]);
	});

	it('keeps one alarm for a certificate and its precertificate, across searches, until acknowledged', async () => {
		const acked = new Set<string>();
		const rogue = cert(attackerKey, 40, [app]);
		const { w, lines } = watch([fakeMonitor('certspotter', [[rogue], [{ ...rogue, link: 'https://crt.sh/?id=99' }], []])], { acknowledged: () => acked });
		await w.check();
		await w.check();
		expect(w.current.alarms).toHaveLength(1);
		// Unacknowledged: every search says so in the log.
		expect(lines.filter((l) => l.includes('are unacknowledged'))).toHaveLength(2);
		expect(ctReport(w.current, acked).alarms).toHaveLength(1);
		acked.add(rogue.id);
		lines.length = 0;
		await w.check();
		expect(lines.filter((l) => l.includes('ALARM'))).toEqual([]);
		expect(ctReport(w.current, acked).alarms).toEqual([]);
		// The record stays: acknowledging only stops showing it.
		expect(w.current.alarms).toHaveLength(1);
	});

	it('carries on from each monitor’s cursor, kept across restarts', async () => {
		const m = fakeMonitor('certspotter', [[], []]);
		const first = watch([m]);
		await first.w.check();
		const second = watch([m], { state: first.w.current });
		await second.w.check();
		expect(m.calls).toEqual([undefined, 'certspotter-1']);
	});

	it('falls back to crt.sh when Cert Spotter fails, and warns only after 24 hours with no monitor', async () => {
		const spotter = fakeMonitor('certspotter', [new Error('certspotter answered 429'), new Error('down'), new Error('down'), []]);
		const fallback = fakeMonitor('crt.sh', [[cert(attackerKey, 50, [app])], new Error('crt.sh answered 502'), new Error('crt.sh answered 502')]);
		const { w, lines, advance, now } = watch([spotter, fallback]);
		await w.check();
		expect(w.current.alarms).toHaveLength(1);
		expect(w.current.failingSince).toBeUndefined();

		advance(1000);
		await w.check();
		const since = w.current.failingSince;
		expect(since).toBe(now());
		expect(ctReport(w.current, [], now()).warning).toBeUndefined();
		expect(lines.some((l) => l.startsWith('CT search failed: certspotter: down; crt.sh: crt.sh answered 502'))).toBe(true);

		advance(CT_WARN_MS);
		await w.check();
		expect(w.current.failingSince).toBe(since);
		const report = ctReport(w.current, [], now());
		expect(report.warning).toMatch(/^no CT monitor has answered for 24 h/);
		// A warning, not an alarm.
		expect(report.alarms).toHaveLength(1);
		expect(lines.some((l) => l.startsWith('CT warning: no CT monitor'))).toBe(true);

		await w.check();
		expect(w.current.failingSince).toBeUndefined();
		expect(ctReport(w.current, [], now()).warning).toBeUndefined();
	});

	it('searches at start, at least every 6 hours, and soon after a certificate is issued', async () => {
		vi.useFakeTimers();
		const m = fakeMonitor('certspotter', []);
		const w = new CtWatch({ names, ownKeys: () => own, monitors: [m] });
		w.start();
		await vi.advanceTimersByTimeAsync(0);
		expect(m.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(6 * 3_600_000 - 1);
		expect(m.calls).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(m.calls).toHaveLength(2);
		w.checkSoon(60_000);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(m.calls).toHaveLength(3);
		w.stop();
		await vi.advanceTimersByTimeAsync(7 * 3_600_000);
		expect(m.calls).toHaveLength(3);
	});
});

describe('the keys it calls its own', () => {
	it('keeps a key from its CSR until 30 days after its last certificate expires', () => {
		const t0 = Date.parse('2026-11-01T00:00:00Z');
		const expiry = t0 + 90 * 86_400_000;
		let keys = addOwnKey([], 'aa', t0);
		expect(addOwnKey(keys, 'aa', t0 + 1)).toBe(keys);
		keys = ownKeyCertified(keys, 'aa', expiry);
		expect(ownKeysKept(keys, expiry + OWN_KEY_KEEP_MS - 1)).toHaveLength(1);
		expect(ownKeysKept(keys, expiry + OWN_KEY_KEEP_MS)).toEqual([]);
		// A key never certified is kept 30 days from its CSR.
		expect(ownKeysKept(addOwnKey([], 'bb', t0), t0 + OWN_KEY_KEEP_MS - 1)).toHaveLength(1);
		expect(ownKeysKept(addOwnKey([], 'bb', t0), t0 + OWN_KEY_KEEP_MS)).toEqual([]);
	});

	it('hashes the SubjectPublicKeyInfo the same from the key and from its certificate', () => {
		const x = new crypto.X509Certificate(certificate({ key: ownKey, names: [app], serial: 1 }));
		expect(spkiSha256(x)).toBe(spkiSha256(ownKey));
		expect(spkiSha256(crypto.createPublicKey(ownKey))).toBe(spkiSha256(ownKey));
	});
});

/** A fetch that answers from a table of paths, recording what was asked. */
function fakeFetch(answer: (url: URL) => { status?: number; body: unknown } | undefined) {
	const asked: URL[] = [];
	const fn = (async (input: string | URL | Request) => {
		const url = new URL(String(input));
		asked.push(url);
		const a = answer(url);
		if (!a) return new Response('not found', { status: 404 });
		return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200 });
	}) as typeof globalThis.fetch;
	return { fn, asked };
}

describe('Cert Spotter', () => {
	it('searches the app name with subdomains and matching wildcards, pages from its cursor, and reads keys from the certificate', async () => {
		const der = certificate({ key: attackerKey, names: [app], serial: 0x77 });
		const pages: Record<string, unknown[]> = {
			'7': [
				{
					id: '8',
					cert_sha256: 'cc'.repeat(32),
					pubkey_sha256: 'ignored-when-the-certificate-is-given',
					dns_names: [app],
					issuer: { name: 'CN=Example Test CA' },
					not_before: '2026-11-01T00:00:00Z',
					not_after: '2027-01-30T00:00:00Z',
					cert_der: der.toString('base64')
				},
				{
					id: '9',
					cert_sha256: 'dd'.repeat(32),
					pubkey_sha256: spkiSha256(ownKey),
					dns_names: [`*.${app}`],
					issuer: { name: 'CN=Other CA' },
					not_before: '2026-11-02T00:00:00Z',
					not_after: '2027-01-31T00:00:00Z'
				}
			],
			'9': []
		};
		const { fn, asked } = fakeFetch((u) => (u.pathname === '/v1/issuances' ? { body: pages[u.searchParams.get('after') ?? ''] } : undefined));
		const r = await certSpotter({ fetch: fn, base: 'https://certspotter.test' }).search(names, '7');
		expect(asked[0]!.searchParams.get('domain')).toBe(app);
		expect(asked[0]!.searchParams.get('include_subdomains')).toBe('true');
		expect(asked[0]!.searchParams.get('match_wildcards')).toBe('true');
		expect(asked[0]!.searchParams.getAll('expand')).toEqual(['dns_names', 'issuer', 'cert_der']);
		expect(asked.map((u) => u.searchParams.get('after'))).toEqual(['7', '9']);
		expect(r.cursor).toBe('9');
		expect(r.certificates).toMatchObject([
			{ serial: '77', spkiSha256: spkiSha256(attackerKey), names: [app], link: `https://crt.sh/?sha256=${'cc'.repeat(32)}` },
			{ serial: '', spkiSha256: spkiSha256(ownKey), names: [`*.${app}`], issuer: 'CN=Other CA' }
		]);
	});

	it('fails on an error answer, so the watch falls back', async () => {
		const { fn } = fakeFetch(() => ({ status: 429, body: { code: 'rate_limited' } }));
		await expect(certSpotter({ fetch: fn, base: 'https://certspotter.test' }).search(names)).rejects.toThrow('certspotter.test answered 429');
	});
});

describe('crt.sh', () => {
	it('searches the app name, names under it and the domain wildcard, and downloads only certificates it has not seen', async () => {
		const pems: Record<string, string> = {
			'101': new crypto.X509Certificate(certificate({ key: attackerKey, names: [app], serial: 101 })).toString(),
			'102': new crypto.X509Certificate(certificate({ key: ownKey, names: ['*.m.gateway.example.net'], serial: 102 })).toString()
		};
		const lists: Record<string, unknown[]> = { [app]: [{ id: 100 }, { id: 101 }], [`%.${app}`]: [{ id: 101 }], '*.m.gateway.example.net': [{ id: 102 }] };
		const { fn, asked } = fakeFetch((u) => {
			const d = u.searchParams.get('d');
			if (d) return pems[d] ? { body: pems[d] } : undefined;
			return { body: lists[u.searchParams.get('q')!] ?? [] };
		});
		const r = await crtSh({ fetch: fn, base: 'https://crtsh.test' }).search(names, '100');
		expect(asked.filter((u) => u.searchParams.get('q')).map((u) => Object.fromEntries(u.searchParams))).toEqual([
			{ q: app, output: 'json' },
			{ q: `%.${app}`, output: 'json' },
			{ q: '*.m.gateway.example.net', output: 'json' }
		]);
		expect(asked.filter((u) => u.searchParams.get('d')).map((u) => u.searchParams.get('d'))).toEqual(['101', '102']);
		expect(r.cursor).toBe('102');
		expect(r.certificates).toMatchObject([
			{ serial: '65', spkiSha256: spkiSha256(attackerKey), link: 'https://crtsh.test/?id=101' },
			{ serial: '66', names: ['*.m.gateway.example.net'] }
		]);

		// Through the watch: the foreign key and the domain wildcard both alarm.
		const { w } = watch([crtSh({ fetch: fn, base: 'https://crtsh.test' })], { state: { alarms: [], cursors: { 'crt.sh': '100' } } });
		await w.check();
		expect(w.current.alarms.map((a) => a.why)).toEqual(['key', 'domain']);
	});
});
