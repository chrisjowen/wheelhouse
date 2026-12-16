import { decide } from '$lib/server/decide';
import { DECLINED } from '$lib/tv';
import type { RequestHandler } from './$types';

/**
 * Take a decision from the TV (lib/server/decide.ts): `{ cardId, action: "approve" |
 * "decline", pick?, note? }` with an Idempotency-Key header. A decision that needs a
 * passkey (the vault, a secret, anything destructive) is never taken here, whoever
 * asks: `403 {"error":"needs_phone"}`, which the TV turns into Send to my phone
 * (wheelhouse-cloud docs/screens.md).
 */
export const POST: RequestHandler = ({ request }) =>
	decide(request, { route: '/api/tv/decide', passkey: 'refuse', declined: DECLINED });
