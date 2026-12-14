import type { AwsInstanceIdentityProof } from '../hosted/aws-identity.js';
import { AWS_INSTANCE_IDENTITY_SIGNATURE_PATH } from '../hosted/aws-identity.js';

export type MetadataRequest = (method: string, resource: string, token?: string) => Promise<string>;

/** Fetch the IMDSv2 identity document and its matching raw RSA signature. */
export async function awsIdentityProof(request: MetadataRequest): Promise<AwsInstanceIdentityProof> {
	const token = (await request('PUT', '/latest/api/token')).trim();
	if (!token) throw new Error('EC2 metadata returned no IMDSv2 token');
	const [document, signature] = await Promise.all([
		request('GET', '/latest/dynamic/instance-identity/document', token),
		request('GET', AWS_INSTANCE_IDENTITY_SIGNATURE_PATH, token)
	]);
	return { document, signature: signature.trim() };
}
