import { decide } from '$lib/server/decide';
import { DECLINED_ON_PHONE } from '$lib/phone';
import type { RequestHandler } from './$types';

/**
 * Take a decision from the simple phone view (lib/phone.ts, lib/server/decide.ts):
 * `{ cardId, action: "approve" | "decline", pick?, note? }` with an Idempotency-Key
 * header, as the TV's. A decision that needs a passkey is taken here: through
 * Wheelhouse Cloud, on a machine with pinned passkeys, approving it needs the
 * captain's passkey (lib/server/stepup.ts); elsewhere the page asks for a hold.
 */
export const POST: RequestHandler = ({ request }) =>
	decide(request, { route: '/api/phone/decide', passkey: 'ask', declined: DECLINED_ON_PHONE });
