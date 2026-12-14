// Just enough DER for a machine's origin certificate (protocol.md §12.2): build and check the
// PKCS#10 request a connector sends, and read what a returned certificate says about its names and
// its embedded signed certificate timestamps. Node reads certificates but not requests, and its
// X509Certificate has no view of SCTs.
import crypto, { X509Certificate } from 'node:crypto';

const OID = {
	ecdsaWithSha256: '1.2.840.10045.4.3.2',
	extensionRequest: '1.2.840.113549.1.9.14',
	subjectAltName: '2.5.29.17',
	commonName: '2.5.4.3',
	/** RFC 6962 §3.3: the SignedCertificateTimestampList embedded in a certificate. */
	embeddedScts: '1.3.6.1.4.1.11129.2.4.2'
};
/** The extended key usage a TLS server certificate needs. */
export const SERVER_AUTH = '1.3.6.1.5.5.7.3.1';

// ---- reading ----

interface Tlv {
	tag: number;
	/** The whole element, header included: what a signature covers. */
	raw: Buffer;
	value: Buffer;
}

/** One DER element at `at`; throws on anything this reader doesn't take (high tags, indefinite lengths). */
function read(buf: Buffer, at = 0): Tlv & { end: number } {
	if (at + 2 > buf.length) throw new Error('truncated DER');
	const tag = buf[at]!;
	if ((tag & 0x1f) === 0x1f) throw new Error('unsupported DER tag');
	let len = buf[at + 1]!;
	let head = 2;
	if (len & 0x80) {
		const n = len & 0x7f;
		if (n === 0 || n > 4 || at + 2 + n > buf.length) throw new Error('bad DER length');
		len = 0;
		for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i]!;
		if (len < 0x80) throw new Error('non-minimal DER length');
		head += n;
	}
	const end = at + head + len;
	if (end > buf.length) throw new Error('truncated DER');
	return { tag, raw: buf.subarray(at, end), value: buf.subarray(at + head, end), end };
}

/** The elements inside a constructed one, which must fill it exactly. */
function children(value: Buffer): Tlv[] {
	const out: Tlv[] = [];
	for (let at = 0; at < value.length; ) {
		const t = read(value, at);
		out.push(t);
		at = t.end;
	}
	return out;
}

/** Reads exactly one element filling `buf`. */
function only(buf: Buffer): Tlv {
	const t = read(buf);
	if (t.end !== buf.length) throw new Error('trailing DER');
	return t;
}

function decodeOid(value: Buffer): string {
	if (!value.length) throw new Error('empty OID');
	const parts: number[] = [];
	let n = 0;
	for (const byte of value) {
		n = n * 128 + (byte & 0x7f);
		if (!(byte & 0x80)) {
			parts.push(n);
			n = 0;
		}
	}
	const first = parts.shift()!;
	return [Math.min(2, Math.floor(first / 40)), first - Math.min(2, Math.floor(first / 40)) * 40, ...parts].join('.');
}

/** The DNS names of a GeneralNames; throws on any other kind of name, which a machine never asks for. */
function dnsNames(generalNames: Buffer): string[] {
	return children(only(generalNames).value).map((n) => {
		if (n.tag !== 0x82) throw new Error('only DNS names are allowed');
		return n.value.toString('latin1');
	});
}

/** Extensions (a SEQUENCE OF Extension) by OID; a repeated extension is refused. */
function extensions(seq: Tlv): Map<string, Buffer> {
	const out = new Map<string, Buffer>();
	for (const ext of children(seq.value)) {
		const parts = children(ext.value);
		const oid = decodeOid(parts[0]!.value);
		const value = parts.at(-1)!;
		if (value.tag !== 0x04) throw new Error('bad extension');
		if (out.has(oid)) throw new Error('repeated extension');
		out.set(oid, value.value);
	}
	return out;
}

export interface CertificateRequest {
	/** The request's own public key, which its signature verified against. */
	publicKey: crypto.KeyObject;
	/** The DNS names it asks for, in its order. */
	names: string[];
}

/**
 * Parses a PKCS#10 request, checks its signature with its own key (proof the requester holds it),
 * and returns that key and the DNS names it asks for. Throws when it isn't a well-formed,
 * self-signed ECDSA-SHA256 request whose only names are DNS names.
 */
export function parseCertificateRequest(der: Buffer): CertificateRequest {
	const [info, alg, sig] = children(only(der).value);
	if (!info || !alg || !sig || sig.tag !== 0x03) throw new Error('not a certificate request');
	if (decodeOid(children(alg.value)[0]!.value) !== OID.ecdsaWithSha256) throw new Error('the request must be signed with ECDSA SHA-256');
	const [version, subject, spki, attributes] = children(info.value);
	if (!version || version.value.length !== 1 || version.value[0] !== 0 || !subject || !spki) throw new Error('not a certificate request');
	const publicKey = crypto.createPublicKey({ key: spki.raw, format: 'der', type: 'spki' });
	if (sig.value[0] !== 0 || !crypto.verify('sha256', info.raw, publicKey, sig.value.subarray(1))) throw new Error('the request signature is invalid');
	let names: string[] = [];
	if (attributes) {
		if (attributes.tag !== 0xa0) throw new Error('not a certificate request');
		for (const attr of children(attributes.value)) {
			const [type, values] = children(attr.value);
			if (decodeOid(type!.value) !== OID.extensionRequest) throw new Error('unsupported request attribute');
			const exts = extensions(only(values!.value));
			for (const oid of exts.keys()) if (oid !== OID.subjectAltName) throw new Error('unsupported requested extension');
			names = dnsNames(exts.get(OID.subjectAltName)!);
		}
	}
	// A subject, if any, may only repeat one of those names as its common name.
	for (const rdn of children(subject.value)) {
		for (const atv of children(rdn.value)) {
			const [type, value] = children(atv.value);
			if (decodeOid(type!.value) !== OID.commonName || !names.includes(value!.value.toString('latin1'))) throw new Error('unsupported request subject');
		}
	}
	return { publicKey, names };
}

/** The tbsCertificate's extensions of a certificate. */
function certificateExtensions(cert: X509Certificate) {
	const [tbs] = children(only(cert.raw).value);
	const ext = children(tbs!.value).find((t) => t.tag === 0xa3);
	return ext ? extensions(only(ext.value)) : new Map<string, Buffer>();
}

/** The DNS names in a certificate's subject alternative names (none when it has none). */
export function certificateDnsNames(cert: X509Certificate): string[] {
	const san = certificateExtensions(cert).get(OID.subjectAltName);
	return san ? dnsNames(san) : [];
}

/**
 * How many signed certificate timestamps a certificate embeds (RFC 6962 §3.3): its
 * SignedCertificateTimestampList, a TLS-encoded list inside an OCTET STRING. A malformed list counts as none.
 */
export function embeddedSctCount(cert: X509Certificate): number {
	const ext = certificateExtensions(cert).get(OID.embeddedScts);
	if (!ext) return 0;
	try {
		const list = only(ext);
		if (list.tag !== 0x04 || list.value.length < 2) return 0;
		const body = list.value;
		if (body.readUInt16BE(0) !== body.length - 2) return 0;
		let count = 0;
		for (let at = 2; at < body.length; count++) {
			if (at + 2 > body.length) return 0;
			const len = body.readUInt16BE(at);
			if (len === 0 || at + 2 + len > body.length) return 0;
			at += 2 + len;
		}
		return count;
	} catch {
		return 0;
	}
}

// ---- writing ----

function length(n: number): Buffer {
	if (n < 0x80) return Buffer.from([n]);
	const bytes: number[] = [];
	for (let v = n; v > 0; v = Math.floor(v / 256)) bytes.unshift(v & 0xff);
	return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag: number, ...content: Buffer[]): Buffer {
	const body = Buffer.concat(content);
	return Buffer.concat([Buffer.from([tag]), length(body.length), body]);
}

function encodeOid(oid: string): Buffer {
	const [a, b, ...rest] = oid.split('.').map(Number);
	const out = [a! * 40 + b!];
	for (const n of rest) {
		const chunk = [n & 0x7f];
		for (let v = Math.floor(n / 128); v > 0; v = Math.floor(v / 128)) chunk.unshift((v & 0x7f) | 0x80);
		out.push(...chunk);
	}
	return der(0x06, Buffer.from(out));
}

/**
 * A PKCS#10 request for exactly `names` (as DNS subject alternative names, with an empty subject),
 * signed with `privateKey`, an ECDSA P-256 key. DER.
 */
export function createCertificateRequest(privateKey: crypto.KeyObject, names: string[]): Buffer {
	const spki = crypto.createPublicKey(privateKey).export({ format: 'der', type: 'spki' });
	const san = der(0x30, encodeOid(OID.subjectAltName), der(0x04, der(0x30, ...names.map((n) => der(0x82, Buffer.from(n, 'latin1'))))));
	const attributes = der(0xa0, der(0x30, encodeOid(OID.extensionRequest), der(0x31, der(0x30, san))));
	const info = der(0x30, der(0x02, Buffer.from([0])), der(0x30), spki, attributes);
	const sig = crypto.sign('sha256', info, privateKey);
	return der(0x30, info, der(0x30, encodeOid(OID.ecdsaWithSha256)), der(0x03, Buffer.from([0]), sig));
}

// ---- PEM ----

export function toPem(label: string, der: Buffer): string {
	return `-----BEGIN ${label}-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END ${label}-----\n`;
}

/** The DER of the one PEM block of type `label` that `pem` holds; undefined when it holds anything else. */
export function fromPem(label: string, pem: string): Buffer | undefined {
	const m = new RegExp(`^\\s*-----BEGIN ${label}-----\\r?\\n([A-Za-z0-9+/=\\r\\n]+)-----END ${label}-----\\s*$`).exec(pem);
	return m ? Buffer.from(m[1]!.replace(/\s+/g, ''), 'base64') : undefined;
}

/** Every certificate in a PEM chain, in order. */
export function pemCertificates(pem: string): X509Certificate[] {
	return [...pem.matchAll(/-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g)].map((m) => new X509Certificate(m[0]));
}

/** SHA-256 of a key's SubjectPublicKeyInfo, hex: what names one key across certificates (protocol.md §12.8). */
export function spkiSha256(key: crypto.KeyObject): string {
	const pub = key.type === 'public' ? key : crypto.createPublicKey(key);
	return crypto.createHash('sha256').update(pub.export({ format: 'der', type: 'spki' })).digest('hex');
}

/** The key is ECDSA on P-256. */
export function isP256(key: crypto.KeyObject): boolean {
	return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
}
