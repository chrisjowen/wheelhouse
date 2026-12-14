// Certificates for machine-terminated origins (protocol.md §12.2): a connector with `sealed-origin`
// sends a request for its own names, signed with a key it keeps, and the gateway orders the
// certificate with ACME DNS-01 and hands back only the chain.
import type { AcmeClient, DnsAdapter } from '../gateway/acme.js';
import { scopedDns } from '../gateway/dns.js';
import { certRequestMessage, verify } from '../protocol.js';
import type { Store } from '../store.js';
import { fromPem, isP256, parseCertificateRequest, pemCertificates, spkiSha256, certificateDnsNames } from '../x509.js';
import type { DeviceLink, OriginHooks } from './hub.js';

/** `cert.request`s a device may make (protocol.md §12.10). */
export const CERT_REQUESTS = 5;
export const CERT_REQUEST_WINDOW_MS = 7 * 24 * 60 * 60_000;
const MAX_CSR = 16 * 1024;

/** Orders a certificate for exactly `names`, from the machine's DER request. */
export interface CertificateAuthority {
	issue(order: { label: string; names: string[]; csr: Buffer }): Promise<string>;
}

/** A public CA through ACME DNS-01, writing only the one machine's `_acme-challenge` TXT record. */
export class AcmeAuthority implements CertificateAuthority {
	constructor(
		private readonly acme: AcmeClient,
		private readonly dns: DnsAdapter,
		/** `m.<GATEWAY host>`. */
		private readonly machineDomain: string
	) {}

	issue({ label, names, csr }: { label: string; names: string[]; csr: Buffer }): Promise<string> {
		const only = `_acme-challenge.${label}.${this.machineDomain}`;
		const check = (name: string) => {
			if (name !== only) throw new Error(`refusing to write DNS for another name: ${name}`);
		};
		const dns = scopedDns(this.machineDomain, {
			present: async (name, values) => (check(name), this.dns.present(name, values)),
			cleanup: async (name, values) => (check(name), this.dns.cleanup(name, values))
		});
		return this.acme.order(names, csr, dns);
	}
}

/** The two names a machine's certificate covers (protocol.md §12.1). */
export function originNames(label: string, machineDomain: string): [string, string] {
	return [`${label}.${machineDomain}`, `*.${label}.${machineDomain}`];
}

export class OriginCertificates implements OriginHooks {
	/** `m.<GATEWAY host>`. */
	readonly domain: string;
	private readonly busy = new Set<string>();

	constructor(
		private readonly store: Store,
		private readonly authority: CertificateAuthority,
		gatewayHost: string,
		/** The device's owner may have a sealed origin (`remotes.sealed`). */
		private readonly entitled: (userId: string) => Promise<boolean>,
		private readonly log: (line: string) => void = (line) => console.error(line)
	) {
		this.domain = `m.${gatewayHost.toLowerCase()}`;
	}

	label(deviceId: string): Promise<string> {
		return this.store.machineLabel(deviceId);
	}

	/** Answers one `cert.request` with a `cert.issued`. */
	async certRequest(link: DeviceLink, msg: Record<string, unknown>): Promise<void> {
		const ref = typeof msg.ref === 'string' && /^[0-9a-f-]{36}$/.test(msg.ref) ? msg.ref : undefined;
		if (!ref) return;
		const device = link.device;
		const refuse = (reason: string) => link.send({ t: 'cert.issued', ref, ok: false, reason: reason.slice(0, 200) });
		if (this.busy.has(device.id)) return refuse('a certificate is already being issued for this machine');
		this.busy.add(device.id);
		try {
			const csr = typeof msg.csr === 'string' && msg.csr.length <= MAX_CSR ? fromPem('CERTIFICATE REQUEST', msg.csr) : undefined;
			if (!csr) return refuse('malformed certificate request');
			if (typeof msg.sig !== 'string' || !verify(device.public_key, certRequestMessage(device.id, csr), msg.sig)) return refuse('the device key did not sign this request');
			let request;
			try {
				request = parseCertificateRequest(csr);
			} catch (err) {
				return refuse((err as Error).message);
			}
			if (!isP256(request.publicKey)) return refuse('the key must be ECDSA P-256');
			const label = link.origin?.label ?? (await this.label(device.id));
			const names = originNames(label, this.domain);
			if (request.names.length !== 2 || !names.every((n) => request.names.includes(n))) return refuse(`the request must name exactly ${names.join(' and ')}`);
			if (!(await this.entitled(device.user_id))) return refuse('sealed remotes are not available to this machine’s owner');
			if ((await this.store.countCertRequests(device.id, Date.now() - CERT_REQUEST_WINDOW_MS)) >= CERT_REQUESTS) return refuse('rate_limited');
			const id = await this.store.recordCertRequest(device.id);
			let chain: string;
			try {
				chain = await this.authority.issue({ label, names, csr });
			} catch (err) {
				this.log(`origin certificates: could not issue for ${device.id}: ${(err as Error).message}`);
				return refuse('the certificate authority did not issue a certificate; try again later');
			}
			const leaf = pemCertificates(chain)[0];
			if (!leaf) return refuse('the certificate authority returned no certificate');
			const issued = {
				serial: leaf.serialNumber.toLowerCase(),
				names: certificateDnsNames(leaf),
				notBefore: Date.parse(leaf.validFrom),
				notAfter: Date.parse(leaf.validTo),
				spkiSha256: spkiSha256(leaf.publicKey)
			};
			await this.store.certIssued(id, issued);
			await this.store.audit('device.cert_issued', { userId: device.user_id, deviceId: device.id, ip: link.ip, detail: { ...issued } }).catch(() => {});
			link.send({ t: 'cert.issued', ref, ok: true, chain });
		} finally {
			this.busy.delete(device.id);
		}
	}
}
