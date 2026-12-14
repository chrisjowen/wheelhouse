import crypto from 'node:crypto';

/** AWS's us-east-1 RSA certificate for the base64 signature (1024-bit key).
 * https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/regions-certs.html
 */
const US_EAST_1_RSA_CERTIFICATE = `-----BEGIN CERTIFICATE-----
MIIDITCCAoqgAwIBAgIUE1y2NIKCU+Rg4uu4u32koG9QEYIwDQYJKoZIhvcNAQEL
BQAwXDELMAkGA1UEBhMCVVMxGTAXBgNVBAgTEFdhc2hpbmd0b24gU3RhdGUxEDAO
BgNVBAcTB1NlYXR0bGUxIDAeBgNVBAoTF0FtYXpvbiBXZWIgU2VydmljZXMgTExD
MB4XDTI0MDQyOTE3MzQwMVoXDTI5MDQyODE3MzQwMVowXDELMAkGA1UEBhMCVVMx
GTAXBgNVBAgTEFdhc2hpbmd0b24gU3RhdGUxEDAOBgNVBAcTB1NlYXR0bGUxIDAe
BgNVBAoTF0FtYXpvbiBXZWIgU2VydmljZXMgTExDMIGfMA0GCSqGSIb3DQEBAQUA
A4GNADCBiQKBgQCHvRjf/0kStpJ248khtIaN8qkDN3tkw4VjvA9nvPl2anJO+eIB
UqPfQG09kZlwpWpmyO8bGB2RWqWxCwuB/dcnIob6w420k9WY5C0IIGtDRNauN3ku
vGXkw3HEnF0EjYr0pcyWUvByWY4KswZV42X7Y7XSS13hOIcL6NLA+H94/QIDAQAB
o4HfMIHcMAsGA1UdDwQEAwIHgDAdBgNVHQ4EFgQUJdbMCBXKtvCcWdwUUizvtUF2
UTgwgZkGA1UdIwSBkTCBjoAUJdbMCBXKtvCcWdwUUizvtUF2UTihYKReMFwxCzAJ
BgNVBAYTAlVTMRkwFwYDVQQIExBXYXNoaW5ndG9uIFN0YXRlMRAwDgYDVQQHEwdT
ZWF0dGxlMSAwHgYDVQQKExdBbWF6b24gV2ViIFNlcnZpY2VzIExMQ4IUE1y2NIKC
U+Rg4uu4u32koG9QEYIwEgYDVR0TAQH/BAgwBgEB/wIBADANBgkqhkiG9w0BAQsF
AAOBgQAlxSmwcWnhT4uAeSinJuz+1BTcKhVSWb5jT8pYjQb8ZoZkXXRGb09mvYeU
NeqOBr27rvRAnaQ/9LUQf72+SahDFuS4CMI8nwowytqbmwquqFr4dxA/SDADyRiF
ea1UoMuNHTY49J/1vPomqsVn7mugTp+TbjqCfOJTpu0temHcFA==
-----END CERTIFICATE-----`;

export interface AwsInstanceIdentity {
	accountId: string;
	instanceId: string;
	region: string;
	imageId: string;
}

export interface AwsInstanceIdentityProof {
	document: string;
	signature: string;
}

export const AWS_INSTANCE_IDENTITY_SIGNATURE_PATH = '/latest/dynamic/instance-identity/signature';

export function awsInstanceIdentityKey(certificate: string | Buffer): crypto.KeyObject {
	const key = new crypto.X509Certificate(certificate).publicKey;
	if (key.asymmetricKeyType !== 'rsa') throw new Error('Instance identity verification requires an RSA certificate');
	return key;
}

const usEastKey = awsInstanceIdentityKey(US_EAST_1_RSA_CERTIFICATE);

/** Verify the AWS RSA signature and bind the document to this configured instance and account. */
export function verifyAwsInstanceIdentity(
	proof: AwsInstanceIdentityProof,
	expected: { accountId: string; instanceId: string; region: string; imageId: string },
	verificationKey = expected.region === 'us-east-1' ? usEastKey : undefined
): AwsInstanceIdentity | undefined {
	if (!verificationKey || !proof || typeof proof.document !== 'string' || proof.document.length > 16_384 || typeof proof.signature !== 'string' || proof.signature.length > 1024) return undefined;
	let identity: Record<string, unknown>;
	try {
		identity = JSON.parse(proof.document);
	} catch {
		return undefined;
	}
	if (
		!identity || typeof identity !== 'object' ||
		typeof identity.accountId !== 'string' ||
		typeof identity.instanceId !== 'string' ||
		typeof identity.region !== 'string' ||
		typeof identity.imageId !== 'string' ||
		identity.accountId !== expected.accountId ||
		identity.instanceId !== expected.instanceId ||
		identity.region !== expected.region ||
		identity.imageId !== expected.imageId
	) return undefined;
	if (!verifyRsaIdentitySignature(proof.document, proof.signature, verificationKey)) return undefined;
	return { accountId: identity.accountId, instanceId: identity.instanceId, region: identity.region, imageId: identity.imageId };
}

/** Verify the raw base64 SHA-256/RSA signature returned by IMDS's `signature` endpoint. */
export function verifyRsaIdentitySignature(document: string, encodedSignature: string, key: crypto.KeyObject): boolean {
	if (key.asymmetricKeyType !== 'rsa' || !key.asymmetricKeyDetails?.modulusLength) return false;
	// IMDS returns MIME-style line-wrapped base64; only ASCII whitespace is ignorable.
	const canonicalSignature = encodedSignature.replace(/[ \t\r\n]/g, '');
	const signature = Buffer.from(canonicalSignature, 'base64');
	if (signature.length !== Math.ceil(key.asymmetricKeyDetails!.modulusLength! / 8) || signature.toString('base64') !== canonicalSignature) return false;
	return crypto.verify('sha256', Buffer.from(document, 'utf8'), key, signature);
}
