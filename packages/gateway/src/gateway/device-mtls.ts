import type { IncomingMessage, ServerResponse } from 'node:http';
import { json, readJson } from '../api.js';
import { verify } from '../protocol.js';
import { mtlsRevokeMessage } from './mtls.js';
import type { GatewayRuntime } from './runtime.js';

/**
 * Headless revocation of a paired device's own native certificates, authorized by its device key.
 * Issuance is not served here: enrollment and rotation require the passkey-confirmed product flow.
 */
export async function handleDeviceMtls(gateway: GatewayRuntime, req: IncomingMessage, res: ServerResponse, path: string, ip: string): Promise<boolean> {
	if (req.method !== 'POST' || path !== '/v1/mtls/revoke') return false;
	const authority = gateway.mtlsAuthority;
	if (!authority) {
		json(res, 404, { error: 'Native mTLS is not enabled on this Gateway.' });
		return true;
	}
	let body: Record<string, unknown>;
	try {
		const parsed = await readJson(req);
		if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
		body = parsed as Record<string, unknown>;
	} catch {
		json(res, 400, { error: 'invalid_request', message: 'expected a JSON object' });
		return true;
	}
	const deviceId = typeof body.deviceId === 'string' && /^[0-9a-f-]{36}$/i.test(body.deviceId) ? body.deviceId : '';
	const device = deviceId ? await gateway.store.getDevice(deviceId) : undefined;
	if (!device || device.revoked_at) {
		json(res, 401, { error: 'unauthorized' });
		return true;
	}
	const serial = typeof body.serial === 'string' && body.serial.length <= 128 ? body.serial : '';
	const signature = typeof body.deviceSignature === 'string' ? body.deviceSignature : '';
	if (!serial || !verify(device.public_key, mtlsRevokeMessage(device.id, serial), signature)) {
		json(res, 401, { error: 'unauthorized' });
		return true;
	}
	const record = await authority.certificate(serial);
	if (!record || record.deviceId !== device.id) {
		json(res, 404, { error: 'not_found' });
		return true;
	}
	await authority.revoke(record.serial, record.userId);
	gateway.revokeMtls(record.serial);
	await gateway.store.audit('mtls.certificate_revoked', { userId: device.user_id, deviceId: device.id, ip, detail: { serial: record.serial } });
	json(res, 200, { revoked: true, serial: record.serial });
	return true;
}
