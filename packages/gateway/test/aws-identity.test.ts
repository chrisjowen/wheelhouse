import { generateKeyPairSync, sign } from 'node:crypto';
import { awsIdentityProof } from '../src/connector/aws-identity.js';
import { describe, expect, it } from 'vitest';
import {
	AWS_INSTANCE_IDENTITY_SIGNATURE_PATH,
	verifyAwsInstanceIdentity,
	verifyRsaIdentitySignature,
	type AwsInstanceIdentity
} from '../src/hosted/aws-identity.js';

describe('AWS instance identity attestations', () => {
	it('fetches the raw signature and document with the IMDSv2 token', async () => {
		const calls: unknown[] = [];
		const proof = await awsIdentityProof(async (method, resource, token) => {
			calls.push([method, resource, token]);
			return method === 'PUT' ? 'token\n' : resource.endsWith('/document') ? '{}' : 'signature\n';
		});
		expect(calls).toEqual([
			['PUT', '/latest/api/token', undefined],
			['GET', '/latest/dynamic/instance-identity/document', 'token'],
			['GET', AWS_INSTANCE_IDENTITY_SIGNATURE_PATH, 'token']
		]);
		expect(AWS_INSTANCE_IDENTITY_SIGNATURE_PATH).toBe('/latest/dynamic/instance-identity/signature');
		expect(proof).toEqual({ document: '{}', signature: 'signature' });
	});

	it.each([1024, 2048])('verifies a base64 SHA-256/RSA-%i signature and binds it to the expected instance', (modulusLength) => {
		const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength });
		const identity: AwsInstanceIdentity = {
			accountId: '123456789012',
			instanceId: 'i-0123456789abcdef0',
			region: 'us-east-1',
			imageId: 'ami-0123456789abcdef0'
		};
		const document = JSON.stringify(identity);
		const proof = { document, signature: sign('sha256', Buffer.from(document), privateKey).toString('base64') };
		const expected = { ...identity };

		expect(verifyRsaIdentitySignature(document, proof.signature, publicKey)).toBe(true);
		expect(verifyAwsInstanceIdentity(proof, expected, publicKey)).toEqual(identity);
		// IMDS wraps its 128-byte RSA signature across base64 lines.
		const wrapped = proof.signature.match(/.{1,64}/g)!.join('\n');
		expect(verifyAwsInstanceIdentity({ ...proof, signature: wrapped }, expected, publicKey)).toEqual(identity);
		expect(verifyAwsInstanceIdentity({ ...proof, signature: `${proof.signature}!` }, expected, publicKey)).toBeUndefined();
		expect(verifyRsaIdentitySignature(`${document} `, proof.signature, publicKey)).toBe(false);
		expect(verifyAwsInstanceIdentity(proof, { ...expected, accountId: '111111111111' }, publicKey)).toBeUndefined();
		expect(verifyAwsInstanceIdentity(proof, { ...expected, instanceId: 'i-00000000000000000' }, publicKey)).toBeUndefined();
		expect(verifyAwsInstanceIdentity(proof, { ...expected, imageId: 'ami-00000000000000000' }, publicKey)).toBeUndefined();
		expect(verifyAwsInstanceIdentity(proof, { ...expected, region: 'eu-west-1' }, publicKey)).toBeUndefined();
		const regionalIdentity = { ...expected, region: 'eu-west-1' };
		const regionalDocument = JSON.stringify(regionalIdentity);
		const regionalProof = { document: regionalDocument, signature: sign('sha256', Buffer.from(regionalDocument), privateKey).toString('base64') };
		expect(verifyAwsInstanceIdentity(regionalProof, regionalIdentity)).toBeUndefined();
		expect(verifyAwsInstanceIdentity(regionalProof, regionalIdentity, publicKey)).toEqual(regionalIdentity);
	});

	it('rejects the CMS/PKCS7-form signature format at the raw signature verifier', () => {
		const { publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
		expect(verifyRsaIdentitySignature('{}', '-----BEGIN PKCS7-----\nAAAA\n-----END PKCS7-----', publicKey)).toBe(false);
	});
});
