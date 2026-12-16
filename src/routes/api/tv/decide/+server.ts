import { json } from '@sveltejs/kit';
import { NO_STORE, readJson } from '$lib/server/http';
import { currentInbox, getRuntime } from '$lib/server/runtime';
import { DECLINED, needsPasskey } from '$lib/tv';
import type { RequestHandler } from './$types';

/**
 * Take a decision from the TV: `{ cardId, action: "approve" | "decline", pick?, note? }`
 * with an Idempotency-Key header. Approve answers the card as the inbox's Approve does
 * (with `pick`, the option chosen on a one-call question); decline asks Firstmate to
 * change course, with the captain's note or one that says so. A decision that needs a
 * passkey (the vault, a secret, anything destructive) is never taken here, whoever
 * asks: `403 {"error":"needs_phone"}`, which the TV turns into Send to my phone
 * (wheelhouse-cloud docs/screens.md). It goes to Firstmate like any answer, through
 * the inbox (lib/server/inbox), and shares nothing else with /api/inbox.
 */
export const POST: RequestHandler = async ({ request }) => {
	const runtime = await getRuntime();
	if (!runtime.configured)
		return json({ message: runtime.error }, { status: 503, headers: NO_STORE });
	const read = await readJson(request, 8 * 1024);
	if (!read.ok) return read.response;
	const { cardId, action, pick, note } = read.body;
	if (typeof cardId !== 'string' || (action !== 'approve' && action !== 'decline')) {
		return json(
			{ message: 'Name the card, and approve or decline it.' },
			{ status: 400, headers: NO_STORE }
		);
	}
	const card = (await currentInbox()).cards.find((c) => c.id === cardId);
	if (!card)
		return json(
			{ message: 'That decision is no longer open.' },
			{ status: 404, headers: NO_STORE }
		);
	if (needsPasskey(card)) {
		return json(
			{
				error: 'needs_phone',
				message: 'This decision needs your passkey: finish it on your phone.'
			},
			{ status: 403, headers: NO_STORE }
		);
	}
	const words = typeof note === 'string' ? note.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
	const call = card.choices?.calls.length === 1 ? card.choices.calls[0] : null;
	if (
		pick !== undefined &&
		(action !== 'approve' || typeof pick !== 'string' || !call?.options.some((o) => o.id === pick))
	) {
		return json(
			{ message: 'That option is not one of this question’s.' },
			{ status: 400, headers: NO_STORE }
		);
	}
	const r = await runtime.inbox.answer(request.headers.get('idempotency-key'), {
		cardId,
		...(action === 'approve'
			? {
					choice: 'approve',
					...(pick && call ? { picks: { [call.id]: pick } } : {}),
					...(words ? { note: words } : {})
				}
			: { choice: 'fix', note: words || DECLINED })
	});
	if (!r.ok) return json({ message: r.error }, { status: r.status, headers: NO_STORE });
	return json(
		{ replay: !r.created, delivery: r.message.delivery },
		{ status: r.created ? 201 : 200, headers: NO_STORE }
	);
};
